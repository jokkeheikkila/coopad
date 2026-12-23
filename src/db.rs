use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{backup::Backup, params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};

pub const DEFAULT_MAX_DB_BYTES: u64 = 4 * 1024 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StoreTable {
    Pads,
    Piles,
    Boxes,
}

#[derive(Clone)]
pub struct Db {
    conn: Arc<Mutex<Connection>>,
    session_secret: [u8; 32],
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PadRecord {
    pub version: u64,
    pub created_at: u64,
    pub updated_at: u64,
    pub ciphertext: Vec<u8>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum SaveOutcome {
    Saved {
        version: u64,
        created_at: u64,
        updated_at: u64,
    },
    Conflict {
        current_version: u64,
        created_at: u64,
        updated_at: u64,
        ciphertext: Vec<u8>,
    },
    Forbidden,
}

#[derive(Debug)]
pub enum DbError {
    Sqlite(rusqlite::Error),
    Join(tokio::task::JoinError),
    Io(std::io::Error),
    StorageFull,
}

impl std::fmt::Display for DbError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Sqlite(e) => write!(f, "sqlite error: {e}"),
            Self::Join(e) => write!(f, "blocking task error: {e}"),
            Self::Io(e) => write!(f, "io error: {e}"),
            Self::StorageFull => write!(f, "database storage limit reached"),
        }
    }
}

impl std::error::Error for DbError {}

impl From<rusqlite::Error> for DbError {
    fn from(err: rusqlite::Error) -> Self {
        if let rusqlite::Error::SqliteFailure(ffi_err, _) = &err {
            if ffi_err.code == rusqlite::ErrorCode::DiskFull {
                return Self::StorageFull;
            }
        }
        Self::Sqlite(err)
    }
}

impl From<tokio::task::JoinError> for DbError {
    fn from(err: tokio::task::JoinError) -> Self {
        Self::Join(err)
    }
}

impl From<std::io::Error> for DbError {
    fn from(err: std::io::Error) -> Self {
        Self::Io(err)
    }
}

impl Db {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, DbError> {
        Self::open_with_max_bytes(path, DEFAULT_MAX_DB_BYTES)
    }

    pub fn open_with_max_bytes(path: impl AsRef<Path>, max_db_bytes: u64) -> Result<Self, DbError> {
        let path = path.as_ref().to_path_buf();
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }

        let conn = Connection::open(&path)?;
        // Pragmas tuned for Litestream WAL replication and low RAM footprint (~2 MB page cache).
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA busy_timeout = 5000;
            PRAGMA cache_size = -2000;
            PRAGMA temp_store = MEMORY;

            CREATE TABLE IF NOT EXISTS pads (
                id               TEXT PRIMARY KEY,
                version          INTEGER NOT NULL,
                ciphertext       BLOB NOT NULL,
                created_at       INTEGER NOT NULL,
                updated_at       INTEGER NOT NULL,
                last_accessed_at INTEGER NOT NULL,
                write_hash       BLOB
            ) WITHOUT ROWID;

            CREATE TABLE IF NOT EXISTS piles (
                id               TEXT PRIMARY KEY,
                version          INTEGER NOT NULL,
                ciphertext       BLOB NOT NULL,
                created_at       INTEGER NOT NULL,
                updated_at       INTEGER NOT NULL,
                last_accessed_at INTEGER NOT NULL,
                write_hash       BLOB
            ) WITHOUT ROWID;

            CREATE TABLE IF NOT EXISTS boxes (
                id               TEXT PRIMARY KEY,
                version          INTEGER NOT NULL,
                ciphertext       BLOB NOT NULL,
                created_at       INTEGER NOT NULL,
                updated_at       INTEGER NOT NULL,
                last_accessed_at INTEGER NOT NULL,
                write_hash       BLOB
            ) WITHOUT ROWID;

            CREATE TABLE IF NOT EXISTS server_meta (
                key   TEXT PRIMARY KEY,
                value BLOB NOT NULL
            ) WITHOUT ROWID;
            ",
        )?;

        if max_db_bytes > 0 {
            let page_size: i64 = conn.query_row("PRAGMA page_size", [], |r| r.get(0))?;
            let ps = (page_size.max(512)) as u64;
            let max_pages = (max_db_bytes / ps).max(64);
            conn.pragma_update(None, "max_page_count", max_pages)?;
        }

        // Idempotent migrations for databases created before newer columns existed.
        let mut has_created_at = false;
        let mut has_last_accessed_at = false;
        let mut pads_has_write_hash = false;
        {
            let mut stmt = conn.prepare("PRAGMA table_info(pads)")?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                let name: String = row.get(1)?;
                if name == "created_at" {
                    has_created_at = true;
                } else if name == "last_accessed_at" {
                    has_last_accessed_at = true;
                } else if name == "write_hash" {
                    pads_has_write_hash = true;
                }
            }
        }
        let mut piles_has_write_hash = false;
        {
            let mut stmt = conn.prepare("PRAGMA table_info(piles)")?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                let name: String = row.get(1)?;
                if name == "write_hash" {
                    piles_has_write_hash = true;
                }
            }
        }
        if !has_created_at {
            conn.execute_batch(
                "
                ALTER TABLE pads ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
                UPDATE pads SET created_at = updated_at WHERE created_at = 0;
                ",
            )?;
        }
        if !has_last_accessed_at {
            conn.execute_batch(
                "
                ALTER TABLE pads ADD COLUMN last_accessed_at INTEGER NOT NULL DEFAULT 0;
                UPDATE pads SET last_accessed_at = updated_at WHERE last_accessed_at = 0;
                ",
            )?;
        }
        if !pads_has_write_hash {
            conn.execute_batch("ALTER TABLE pads ADD COLUMN write_hash BLOB;")?;
        }
        if !piles_has_write_hash {
            conn.execute_batch("ALTER TABLE piles ADD COLUMN write_hash BLOB;")?;
        }

        let existing_secret: Option<Vec<u8>> = conn
            .query_row(
                "SELECT value FROM server_meta WHERE key = 'session_secret'",
                [],
                |r| r.get(0),
            )
            .optional()?;
        let session_secret = match existing_secret.and_then(|v| <[u8; 32]>::try_from(v).ok()) {
            Some(secret) => secret,
            None => {
                let mut secret = [0u8; 32];
                getrandom::fill(&mut secret).map_err(|e| {
                    std::io::Error::other(format!("getrandom failed: {e}"))
                })?;
                conn.execute(
                    "INSERT OR REPLACE INTO server_meta (key, value) VALUES ('session_secret', ?1)",
                    params![secret.as_slice()],
                )?;
                secret
            }
        };

        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
            session_secret,
        })
    }

    pub fn session_secret(&self) -> &[u8; 32] {
        &self.session_secret
    }

    pub async fn load_pad(&self, id: String) -> Result<Option<PadRecord>, DbError> {
        self.load_record(StoreTable::Pads, id).await
    }

    pub async fn load_pile(&self, id: String) -> Result<Option<PadRecord>, DbError> {
        self.load_record(StoreTable::Piles, id).await
    }

    pub async fn load_box(&self, id: String) -> Result<Option<PadRecord>, DbError> {
        self.load_record(StoreTable::Boxes, id).await
    }

    pub async fn load_record(
        &self,
        table: StoreTable,
        id: String,
    ) -> Result<Option<PadRecord>, DbError> {
        let conn = Arc::clone(&self.conn);
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs() as i64;
        let sql = match table {
            StoreTable::Pads => {
                "UPDATE pads
                 SET last_accessed_at = ?2
                 WHERE id = ?1
                 RETURNING version, created_at, updated_at, ciphertext"
            }
            StoreTable::Piles => {
                "UPDATE piles
                 SET last_accessed_at = ?2
                 WHERE id = ?1
                 RETURNING version, created_at, updated_at, ciphertext"
            }
            StoreTable::Boxes => {
                "UPDATE boxes
                 SET last_accessed_at = ?2
                 WHERE id = ?1
                 RETURNING version, created_at, updated_at, ciphertext"
            }
        };

        tokio::task::spawn_blocking(move || {
            let guard = conn.lock().expect("sqlite mutex poisoned");
            let mut stmt = guard.prepare_cached(sql)?;
            let row = stmt
                .query_row(params![&id, now], |r| {
                    let version: i64 = r.get(0)?;
                    let created_at: i64 = r.get(1)?;
                    let updated_at: i64 = r.get(2)?;
                    let ciphertext: Vec<u8> = r.get(3)?;
                    Ok(PadRecord {
                        version: version as u64,
                        created_at: created_at.max(0) as u64,
                        updated_at: updated_at.max(0) as u64,
                        ciphertext,
                    })
                })
                .optional()?;
            Ok(row)
        })
        .await?
    }

    /// Atomically saves `ciphertext` only if the stored version equals `expected_version`.
    /// Returns `SaveOutcome::Conflict` with the winning server state if another writer committed first.
    pub async fn save_pad(
        &self,
        id: String,
        expected_version: u64,
        ciphertext: Vec<u8>,
    ) -> Result<SaveOutcome, DbError> {
        self.save_record(StoreTable::Pads, id, expected_version, ciphertext, None)
            .await
    }

    pub async fn save_pile(
        &self,
        id: String,
        expected_version: u64,
        ciphertext: Vec<u8>,
    ) -> Result<SaveOutcome, DbError> {
        self.save_record(StoreTable::Piles, id, expected_version, ciphertext, None)
            .await
    }

    pub async fn save_box(
        &self,
        id: String,
        expected_version: u64,
        ciphertext: Vec<u8>,
    ) -> Result<SaveOutcome, DbError> {
        self.save_record(StoreTable::Boxes, id, expected_version, ciphertext, None)
            .await
    }

    pub async fn save_record(
        &self,
        table: StoreTable,
        id: String,
        expected_version: u64,
        ciphertext: Vec<u8>,
        write_hash: Option<[u8; 20]>,
    ) -> Result<SaveOutcome, DbError> {
        let conn = Arc::clone(&self.conn);
        let now_u64 = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let now = now_u64 as i64;
        let (select_sql, insert_sql, update_sql) = match table {
            StoreTable::Pads => (
                "SELECT version, created_at, updated_at, ciphertext, write_hash FROM pads WHERE id = ?1",
                "INSERT INTO pads (id, version, ciphertext, created_at, updated_at, last_accessed_at, write_hash)
                 VALUES (?1, 1, ?2, ?3, ?3, ?3, ?4)",
                "UPDATE pads
                 SET version = ?2, ciphertext = ?3, updated_at = ?4
                 WHERE id = ?1",
            ),
            StoreTable::Piles => (
                "SELECT version, created_at, updated_at, ciphertext, write_hash FROM piles WHERE id = ?1",
                "INSERT INTO piles (id, version, ciphertext, created_at, updated_at, last_accessed_at, write_hash)
                 VALUES (?1, 1, ?2, ?3, ?3, ?3, ?4)",
                "UPDATE piles
                 SET version = ?2, ciphertext = ?3, updated_at = ?4
                 WHERE id = ?1",
            ),
            StoreTable::Boxes => (
                "SELECT version, created_at, updated_at, ciphertext, write_hash FROM boxes WHERE id = ?1",
                "INSERT INTO boxes (id, version, ciphertext, created_at, updated_at, last_accessed_at, write_hash)
                 VALUES (?1, 1, ?2, ?3, ?3, ?3, ?4)",
                "UPDATE boxes
                 SET version = ?2, ciphertext = ?3, updated_at = ?4
                 WHERE id = ?1",
            ),
        };

        tokio::task::spawn_blocking(move || {
            let mut guard = conn.lock().expect("sqlite mutex poisoned");
            let tx = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let existing: Option<(PadRecord, Option<Vec<u8>>)> = {
                let mut stmt = tx.prepare_cached(select_sql)?;
                stmt.query_row(params![&id], |r| {
                    let version: i64 = r.get(0)?;
                    let created_at: i64 = r.get(1)?;
                    let updated_at: i64 = r.get(2)?;
                    let ct: Vec<u8> = r.get(3)?;
                    let wh: Option<Vec<u8>> = r.get(4)?;
                    Ok((
                        PadRecord {
                            version: version as u64,
                            created_at: created_at.max(0) as u64,
                            updated_at: updated_at.max(0) as u64,
                            ciphertext: ct,
                        },
                        wh,
                    ))
                })
                .optional()?
            };

            let outcome = match existing {
                None => {
                    if expected_version != 0 {
                        SaveOutcome::Conflict {
                            current_version: 0,
                            created_at: 0,
                            updated_at: 0,
                            ciphertext: Vec::new(),
                        }
                    } else {
                        let mut stmt = tx.prepare_cached(insert_sql)?;
                        let wh_slice: Option<&[u8]> = write_hash.as_ref().map(|h| h.as_slice());
                        stmt.execute(params![&id, ciphertext, now, wh_slice])?;
                        SaveOutcome::Saved {
                            version: 1,
                            created_at: now_u64,
                            updated_at: now_u64,
                        }
                    }
                }
                Some((rec, stored_wh)) => {
                    if let Some(expected_wh) = stored_wh {
                        let authorized = match write_hash {
                            Some(ref provided) if expected_wh.len() == provided.len() => {
                                let mut diff = 0u8;
                                for (a, b) in expected_wh.iter().zip(provided.iter()) {
                                    diff |= a ^ b;
                                }
                                diff == 0
                            }
                            _ => false,
                        };
                        if !authorized {
                            return Ok(SaveOutcome::Forbidden);
                        }
                    }
                    if rec.version != expected_version {
                        SaveOutcome::Conflict {
                            current_version: rec.version,
                            created_at: rec.created_at,
                            updated_at: rec.updated_at,
                            ciphertext: rec.ciphertext,
                        }
                    } else {
                        let new_version = rec.version + 1;
                        let mut stmt = tx.prepare_cached(update_sql)?;
                        stmt.execute(params![&id, new_version as i64, ciphertext, now])?;
                        SaveOutcome::Saved {
                            version: new_version,
                            created_at: rec.created_at,
                            updated_at: now_u64,
                        }
                    }
                }
            };
            tx.commit()?;
            Ok(outcome)
        })
        .await?
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DbStats {
    pub pad_count: u64,
    pub pile_count: u64,
    pub pile_total_ciphertext_bytes: u64,
    pub box_count: u64,
    pub box_total_ciphertext_bytes: u64,
    pub total_ciphertext_bytes: u64,
    pub avg_ciphertext_bytes: u64,
    pub min_ciphertext_bytes: u64,
    pub max_ciphertext_bytes: u64,
    pub updated_24h: u64,
    pub updated_7d: u64,
    pub updated_30d: u64,
    pub accessed_24h: u64,
    pub accessed_7d: u64,
    pub accessed_30d: u64,
    pub db_file_bytes: u64,
    pub wal_file_bytes: u64,
    pub allocated_bytes: u64,
    pub freelist_bytes: u64,
}

/// Reads aggregate database statistics using a read-only WAL-safe connection
/// without blocking active writers.
pub fn database_stats(path: &Path) -> Result<DbStats, DbError> {
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    conn.busy_timeout(Duration::from_millis(5000))?;
    let _ = conn.pragma_update(None, "cache_size", -2000);

    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;
    let cut_24h = now - 86_400;
    let cut_7d = now - 7 * 86_400;
    let cut_30d = now - 30 * 86_400;

    let (
        pad_count,
        total_bytes,
        avg_bytes,
        min_bytes,
        max_bytes,
        updated_24h,
        updated_7d,
        updated_30d,
        accessed_24h,
        accessed_7d,
        accessed_30d,
    ): (i64, i64, f64, i64, i64, i64, i64, i64, i64, i64, i64) = conn.query_row(
        "SELECT
            COUNT(*),
            COALESCE(SUM(length(ciphertext)), 0),
            COALESCE(AVG(length(ciphertext)), 0.0),
            COALESCE(MIN(length(ciphertext)), 0),
            COALESCE(MAX(length(ciphertext)), 0),
            COALESCE(SUM(CASE WHEN updated_at >= ?1 THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN updated_at >= ?2 THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN updated_at >= ?3 THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN last_accessed_at >= ?1 THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN last_accessed_at >= ?2 THEN 1 ELSE 0 END), 0),
            COALESCE(SUM(CASE WHEN last_accessed_at >= ?3 THEN 1 ELSE 0 END), 0)
         FROM pads",
        params![cut_24h, cut_7d, cut_30d],
        |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
                r.get(7)?,
                r.get(8)?,
                r.get(9)?,
                r.get(10)?,
            ))
        },
    )?;

    let has_piles_table: bool = conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'piles'",
            [],
            |_| Ok(true),
        )
        .optional()?
        .unwrap_or(false);
    let (pile_count, pile_total_bytes): (i64, i64) = if has_piles_table {
        conn.query_row(
            "SELECT COUNT(*), COALESCE(SUM(length(ciphertext)), 0) FROM piles",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?
    } else {
        (0, 0)
    };

    let has_boxes_table: bool = conn
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'boxes'",
            [],
            |_| Ok(true),
        )
        .optional()?
        .unwrap_or(false);
    let (box_count, box_total_bytes): (i64, i64) = if has_boxes_table {
        conn.query_row(
            "SELECT COUNT(*), COALESCE(SUM(length(ciphertext)), 0) FROM boxes",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?
    } else {
        (0, 0)
    };

    let page_size: i64 = conn.query_row("PRAGMA page_size", [], |r| r.get(0))?;
    let page_count: i64 = conn.query_row("PRAGMA page_count", [], |r| r.get(0))?;
    let freelist_count: i64 = conn.query_row("PRAGMA freelist_count", [], |r| r.get(0))?;

    let db_file_bytes = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let wal_path = Path::new(&format!("{}-wal", path.display())).to_path_buf();
    let wal_file_bytes = std::fs::metadata(&wal_path).map(|m| m.len()).unwrap_or(0);

    let ps = page_size.max(0) as u64;
    Ok(DbStats {
        pad_count: pad_count.max(0) as u64,
        pile_count: pile_count.max(0) as u64,
        pile_total_ciphertext_bytes: pile_total_bytes.max(0) as u64,
        box_count: box_count.max(0) as u64,
        box_total_ciphertext_bytes: box_total_bytes.max(0) as u64,
        total_ciphertext_bytes: total_bytes.max(0) as u64,
        avg_ciphertext_bytes: avg_bytes.max(0.0).round() as u64,
        min_ciphertext_bytes: min_bytes.max(0) as u64,
        max_ciphertext_bytes: max_bytes.max(0) as u64,
        updated_24h: updated_24h.max(0) as u64,
        updated_7d: updated_7d.max(0) as u64,
        updated_30d: updated_30d.max(0) as u64,
        accessed_24h: accessed_24h.max(0) as u64,
        accessed_7d: accessed_7d.max(0) as u64,
        accessed_30d: accessed_30d.max(0) as u64,
        db_file_bytes,
        wal_file_bytes,
        allocated_bytes: ps.saturating_mul(page_count.max(0) as u64),
        freelist_bytes: ps.saturating_mul(freelist_count.max(0) as u64),
    })
}

/// Performs a WAL-safe online SQLite backup from `src` to `dst`.
pub fn backup_database(src: &Path, dst: &Path) -> Result<(), DbError> {
    if let Some(parent) = dst.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent)?;
        }
    }

    let src_conn = Connection::open(src)?;
    src_conn.busy_timeout(Duration::from_millis(5000))?;

    let mut dst_conn = Connection::open(dst)?;
    dst_conn.busy_timeout(Duration::from_millis(5000))?;

    let backup = Backup::new(&src_conn, &mut dst_conn)?;
    backup.run_to_completion(100, Duration::from_millis(10), None)?;
    Ok(())
}
