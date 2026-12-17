use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{backup::Backup, params, Connection, OptionalExtension, TransactionBehavior};

#[derive(Clone)]
pub struct Db {
    conn: Arc<Mutex<Connection>>,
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
}

#[derive(Debug)]
pub enum DbError {
    Sqlite(rusqlite::Error),
    Join(tokio::task::JoinError),
    Io(std::io::Error),
}

impl std::fmt::Display for DbError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Sqlite(e) => write!(f, "sqlite error: {e}"),
            Self::Join(e) => write!(f, "blocking task error: {e}"),
            Self::Io(e) => write!(f, "io error: {e}"),
        }
    }
}

impl std::error::Error for DbError {}

impl From<rusqlite::Error> for DbError {
    fn from(err: rusqlite::Error) -> Self {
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
                last_accessed_at INTEGER NOT NULL
            ) WITHOUT ROWID;
            ",
        )?;

        // Idempotent migrations for databases created before newer timestamp columns existed.
        let mut has_created_at = false;
        let mut has_last_accessed_at = false;
        {
            let mut stmt = conn.prepare("PRAGMA table_info(pads)")?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                let name: String = row.get(1)?;
                if name == "created_at" {
                    has_created_at = true;
                } else if name == "last_accessed_at" {
                    has_last_accessed_at = true;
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

        Ok(Self {
            conn: Arc::new(Mutex::new(conn)),
        })
    }

    pub async fn load_pad(&self, id: String) -> Result<Option<PadRecord>, DbError> {
        let conn = Arc::clone(&self.conn);
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs() as i64;

        tokio::task::spawn_blocking(move || {
            let guard = conn.lock().expect("sqlite mutex poisoned");
            let mut stmt = guard.prepare_cached(
                "UPDATE pads
                 SET last_accessed_at = ?2
                 WHERE id = ?1
                 RETURNING version, created_at, updated_at, ciphertext",
            )?;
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
        let conn = Arc::clone(&self.conn);
        let now_u64 = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let now = now_u64 as i64;

        tokio::task::spawn_blocking(move || {
            let mut guard = conn.lock().expect("sqlite mutex poisoned");
            let tx = guard.transaction_with_behavior(TransactionBehavior::Immediate)?;
            let existing: Option<PadRecord> = {
                let mut stmt = tx.prepare_cached(
                    "SELECT version, created_at, updated_at, ciphertext FROM pads WHERE id = ?1",
                )?;
                stmt.query_row(params![&id], |r| {
                    let version: i64 = r.get(0)?;
                    let created_at: i64 = r.get(1)?;
                    let updated_at: i64 = r.get(2)?;
                    let ct: Vec<u8> = r.get(3)?;
                    Ok(PadRecord {
                        version: version as u64,
                        created_at: created_at.max(0) as u64,
                        updated_at: updated_at.max(0) as u64,
                        ciphertext: ct,
                    })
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
                        let mut stmt = tx.prepare_cached(
                            "INSERT INTO pads (id, version, ciphertext, created_at, updated_at, last_accessed_at)
                             VALUES (?1, 1, ?2, ?3, ?3, ?3)",
                        )?;
                        stmt.execute(params![&id, ciphertext, now])?;
                        SaveOutcome::Saved {
                            version: 1,
                            created_at: now_u64,
                            updated_at: now_u64,
                        }
                    }
                }
                Some(rec) => {
                    if rec.version != expected_version {
                        SaveOutcome::Conflict {
                            current_version: rec.version,
                            created_at: rec.created_at,
                            updated_at: rec.updated_at,
                            ciphertext: rec.ciphertext,
                        }
                    } else {
                        let new_version = rec.version + 1;
                        let mut stmt = tx.prepare_cached(
                            "UPDATE pads
                             SET version = ?2, ciphertext = ?3, updated_at = ?4
                             WHERE id = ?1",
                        )?;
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
