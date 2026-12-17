use std::net::SocketAddr;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use coopad::db::{backup_database, Db, SaveOutcome};
use coopad::{
    build_router, is_valid_pad_id, AppState, MSG_ACK, MSG_CONFLICT, MSG_ERROR, MSG_PEERS,
    MSG_STATE,
};
use futures_util::{SinkExt, StreamExt};
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::Message;

fn make_save_frame(expected_version: u64, payload: &[u8]) -> Vec<u8> {
    let mut frame = Vec::with_capacity(9 + payload.len());
    frame.push(MSG_STATE);
    frame.extend_from_slice(&expected_version.to_be_bytes());
    frame.extend_from_slice(payload);
    frame
}

fn temp_db_path(label: &str) -> std::path::PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    std::env::temp_dir().join(format!("coopad-test-{label}-{nanos}.db"))
}

async fn spawn_server(max_pad_bytes: usize, max_conns_per_ip: usize) -> (SocketAddr, AppState, std::path::PathBuf) {
    let db_path = temp_db_path("ws");
    let db = Db::open(&db_path).expect("open db");
    let state = AppState::new(db, max_pad_bytes, max_conns_per_ip);
    let app = build_router(state.clone());

    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().expect("local_addr");
    tokio::spawn(async move {
        axum::serve(
            listener,
            app.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await
        .unwrap();
    });

    (addr, state, db_path)
}

async fn recv_bin<S>(ws: &mut S) -> Vec<u8>
where
    S: StreamExt<Item = Result<Message, tokio_tungstenite::tungstenite::Error>> + Unpin,
{
    loop {
        let msg = tokio::time::timeout(Duration::from_secs(3), ws.next())
            .await
            .expect("timed out waiting for ws frame")
            .expect("stream ended")
            .expect("ws error");
        if let Message::Binary(data) = msg {
            return data.to_vec();
        }
    }
}

#[test]
fn validates_pad_ids_strictly() {
    assert!(is_valid_pad_id("abcdefghijklmnop"));
    assert!(is_valid_pad_id("A1b2C3d4E5f6G7h8_-9012"));
    assert!(is_valid_pad_id("0123456789abcdef0123456789abcdef"));

    assert!(!is_valid_pad_id("short"));
    assert!(!is_valid_pad_id("0123456789abcdef0123456789abcdefX"));
    assert!(!is_valid_pad_id("../etc/passwd123456"));
    assert!(!is_valid_pad_id("abc def ghij klmn"));
    assert!(!is_valid_pad_id("abcdefghijklmnop!"));
}

#[tokio::test]
async fn sqlite_persistence_and_online_backup() {
    let db_path = temp_db_path("persist");
    let backup_path = temp_db_path("backup");
    let pad_id = "PersistTestPad0001".to_string();
    let payload1 = vec![0xAA; 64];
    let payload2 = vec![0xBB; 80];

    {
        let db = Db::open(&db_path).expect("open db");
        assert!(db.load_pad(pad_id.clone()).await.unwrap().is_none());

        let v1 = db.save_pad(pad_id.clone(), 0, payload1.clone()).await.unwrap();
        let created1 = match v1 {
            SaveOutcome::Saved { version, created_at, updated_at } => {
                assert_eq!(version, 1);
                assert!(created_at > 0);
                assert_eq!(created_at, updated_at);
                created_at
            }
            other => panic!("expected Saved, got {other:?}"),
        };
        let conflict = db.save_pad(pad_id.clone(), 0, payload2.clone()).await.unwrap();
        assert!(matches!(
            conflict,
            SaveOutcome::Conflict { current_version: 1, ref ciphertext, .. } if ciphertext == &payload1
        ));
        let v2 = db.save_pad(pad_id.clone(), 1, payload2.clone()).await.unwrap();
        match v2 {
            SaveOutcome::Saved { version, created_at, updated_at } => {
                assert_eq!(version, 2);
                assert_eq!(created_at, created1);
                assert!(updated_at >= created1);
            }
            other => panic!("expected Saved, got {other:?}"),
        }

        backup_database(&db_path, &backup_path).expect("online backup");
    }

    // Reopen original DB and verify data persisted and load_pad updates last_accessed_at.
    let reopened = Db::open(&db_path).expect("reopen db");
    let loaded = reopened.load_pad(pad_id.clone()).await.unwrap().unwrap();
    assert_eq!(loaded.version, 2);
    assert_eq!(loaded.ciphertext, payload2);
    assert!(loaded.created_at > 0);

    // Open backup DB and verify identical contents.
    let restored = Db::open(&backup_path).expect("open backup");
    let loaded_backup = restored.load_pad(pad_id.clone()).await.unwrap().unwrap();
    assert_eq!(loaded_backup.version, 2);
    assert_eq!(loaded_backup.ciphertext, payload2);

    // Verify created_at, updated_at, and last_accessed_at are populated.
    let conn = rusqlite::Connection::open(&db_path).expect("raw sqlite");
    let (created_at, updated_at, last_accessed_at): (i64, i64, i64) = conn
        .query_row(
            "SELECT created_at, updated_at, last_accessed_at FROM pads WHERE id = ?1",
            [&pad_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .expect("timestamps");
    assert!(created_at > 0);
    assert!(updated_at >= created_at);
    assert!(last_accessed_at >= updated_at);
    drop(conn);

    // Verify save_pad on an existing pad does NOT overwrite last_accessed_at,
    // while load_pad DOES update it.
    {
        let c = rusqlite::Connection::open(&db_path).expect("raw sqlite");
        c.execute(
            "UPDATE pads SET last_accessed_at = 1600000000 WHERE id = ?1",
            [&pad_id],
        )
        .unwrap();
    }
    let _ = reopened
        .save_pad(pad_id.clone(), 2, vec![0xCC; 64])
        .await
        .unwrap();
    {
        let c = rusqlite::Connection::open(&db_path).expect("raw sqlite");
        let acc_after_save: i64 = c
            .query_row(
                "SELECT last_accessed_at FROM pads WHERE id = ?1",
                [&pad_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(acc_after_save, 1600000000);
    }
    let _ = reopened.load_pad(pad_id.clone()).await.unwrap().unwrap();
    {
        let c = rusqlite::Connection::open(&db_path).expect("raw sqlite");
        let acc_after_open: i64 = c
            .query_row(
                "SELECT last_accessed_at FROM pads WHERE id = ?1",
                [&pad_id],
                |r| r.get(0),
            )
            .unwrap();
        assert!(acc_after_open > 1600000000);
    }

    // Verify automatic migration on a legacy DB missing created_at and last_accessed_at.
    let legacy_path = temp_db_path("legacy");
    {
        let c = rusqlite::Connection::open(&legacy_path).expect("create legacy");
        c.execute_batch(
            "CREATE TABLE pads (id TEXT PRIMARY KEY, version INTEGER NOT NULL, ciphertext BLOB NOT NULL, updated_at INTEGER NOT NULL) WITHOUT ROWID;
             INSERT INTO pads (id, version, ciphertext, updated_at) VALUES ('LegacyPad00000001', 3, X'010203', 1700000000);",
        )
        .unwrap();
    }
    let _migrated = Db::open(&legacy_path).expect("migrate legacy db");
    let c = rusqlite::Connection::open(&legacy_path).expect("check migrated");
    let (leg_created, leg_updated, leg_accessed): (i64, i64, i64) = c
        .query_row(
            "SELECT created_at, updated_at, last_accessed_at FROM pads WHERE id = 'LegacyPad00000001'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap();
    assert_eq!(leg_created, 1700000000);
    assert_eq!(leg_updated, 1700000000);
    assert_eq!(leg_accessed, 1700000000);
    drop(c);

    let _ = std::fs::remove_file(&legacy_path);
    let _ = std::fs::remove_file(format!("{}-wal", legacy_path.display()));
    let _ = std::fs::remove_file(format!("{}-shm", legacy_path.display()));
    let _ = std::fs::remove_file(&db_path);
    let _ = std::fs::remove_file(format!("{}-wal", db_path.display()));
    let _ = std::fs::remove_file(format!("{}-shm", db_path.display()));
    let _ = std::fs::remove_file(&backup_path);
    let _ = std::fs::remove_file(format!("{}-wal", backup_path.display()));
    let _ = std::fs::remove_file(format!("{}-shm", backup_path.display()));
}

#[tokio::test]
async fn websocket_realtime_relay_persistence_and_room_eviction() {
    let (addr, state, db_path) = spawn_server(1024, 10).await;
    let pad_id = "RelayTestPad1234567890";
    let url = format!("ws://{addr}/ws/{pad_id}");

    // Client A connects to brand-new pad.
    let (mut ws_a, _) = tokio_tungstenite::connect_async(&url).await.expect("connect A");
    let init_a = recv_bin(&mut ws_a).await;
    assert_eq!(init_a[0], MSG_STATE);
    assert_eq!(u64::from_be_bytes(init_a[1..9].try_into().unwrap()), 0);
    assert_eq!(u32::from_be_bytes(init_a[9..13].try_into().unwrap()), 1);
    assert!(init_a[29..].is_empty());

    // Client B connects to same pad.
    let (mut ws_b, _) = tokio_tungstenite::connect_async(&url).await.expect("connect B");
    let peers_a = recv_bin(&mut ws_a).await;
    assert_eq!(peers_a[0], MSG_PEERS);
    assert_eq!(u32::from_be_bytes(peers_a[1..5].try_into().unwrap()), 2);

    let init_b = recv_bin(&mut ws_b).await;
    assert_eq!(init_b[0], MSG_STATE);
    assert_eq!(u32::from_be_bytes(init_b[9..13].try_into().unwrap()), 2);

    // Client A sends encrypted payload with expected_version = 0.
    let ciphertext = vec![0x42u8; 64];
    ws_a.send(Message::Binary(make_save_frame(0, &ciphertext).into()))
        .await
        .unwrap();

    // Client A receives ACK(version=1).
    let ack_a = recv_bin(&mut ws_a).await;
    assert_eq!(ack_a[0], MSG_ACK);
    assert_eq!(u64::from_be_bytes(ack_a[1..9].try_into().unwrap()), 1);

    // Client B receives UPDATE(version=1, peers=2, exact ciphertext).
    let upd_b = recv_bin(&mut ws_b).await;
    assert_eq!(upd_b[0], MSG_STATE);
    assert_eq!(u64::from_be_bytes(upd_b[1..9].try_into().unwrap()), 1);
    assert_eq!(u32::from_be_bytes(upd_b[9..13].try_into().unwrap()), 2);
    assert_eq!(&upd_b[29..], ciphertext.as_slice());

    // Oversized payload is rejected cleanly without modifying stored version.
    let huge = vec![0xFFu8; 1500];
    ws_a.send(Message::Binary(make_save_frame(1, &huge).into()))
        .await
        .unwrap();
    let err_a = recv_bin(&mut ws_a).await;
    assert_eq!(err_a[0], MSG_ERROR);

    // Client C connects and immediately receives persisted version=1 ciphertext.
    let (mut ws_c, _) = tokio_tungstenite::connect_async(&url).await.expect("connect C");
    let init_c = recv_bin(&mut ws_c).await;
    assert_eq!(init_c[0], MSG_STATE);
    assert_eq!(u64::from_be_bytes(init_c[1..9].try_into().unwrap()), 1);
    assert_eq!(&init_c[29..], ciphertext.as_slice());

    // Disconnect all clients and confirm room is evicted from RAM.
    let _ = ws_a.close(None).await;
    let _ = ws_b.close(None).await;
    let _ = ws_c.close(None).await;
    drop((ws_a, ws_b, ws_c));

    for _ in 0..40 {
        if state.hub.active_room_count() == 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert_eq!(state.hub.active_room_count(), 0);

    let _ = std::fs::remove_file(&db_path);
    let _ = std::fs::remove_file(format!("{}-wal", db_path.display()));
    let _ = std::fs::remove_file(format!("{}-shm", db_path.display()));
}

#[tokio::test]
async fn enforces_per_ip_connection_limit() {
    let (addr, _state, db_path) = spawn_server(1024, 2).await;
    let url = format!("ws://{addr}/ws/LimitTestPad12345678");

    let (mut ws1, _) = tokio_tungstenite::connect_async(&url).await.expect("ws1");
    let (mut ws2, _) = tokio_tungstenite::connect_async(&url).await.expect("ws2");

    let third = tokio_tungstenite::connect_async(&url).await;
    assert!(third.is_err(), "3rd connection from same IP should be rejected");

    let _ = ws1.close(None).await;
    let _ = ws2.close(None).await;
    let _ = std::fs::remove_file(&db_path);
    let _ = std::fs::remove_file(format!("{}-wal", db_path.display()));
    let _ = std::fs::remove_file(format!("{}-shm", db_path.display()));
}

#[tokio::test]
async fn special_characters_and_binary_edge_payloads_roundtrip() {
    let (addr, _state, db_path) = spawn_server(256 * 1024, 10).await;
    let pad_id = "SpecialCharsPad00001";
    let url = format!("ws://{addr}/ws/{pad_id}");

    let (mut ws_a, _) = tokio_tungstenite::connect_async(&url).await.expect("connect A");
    let _ = recv_bin(&mut ws_a).await; // INIT
    let (mut ws_b, _) = tokio_tungstenite::connect_async(&url).await.expect("connect B");
    let _ = recv_bin(&mut ws_a).await; // PEERS(2)
    let _ = recv_bin(&mut ws_b).await; // INIT

    // Simulate an encrypted payload containing arbitrary binary bytes (0x00..=0xFF)
    // alongside raw UTF-8 special characters (Finnish, emoji ZWJ, CJK, RTL, SQLi, controls).
    let special_utf8 = "ÄäÖöÅå 🚀🔥👨‍👩‍👧‍👦 日本語 العربية עברית '; DROP TABLE pads; -- <script>alert(1)</script>\r\n\t\0\\\"'`";
    let mut payload = vec![0x00u8, 0xFF, 0x0A, 0x0D, 0x7F, 0x80, 0xFE, 0x01, 0x02, 0x03, 0x04, 0x05];
    payload.extend_from_slice(special_utf8.as_bytes());
    payload.extend_from_slice(&[0xDE, 0xAD, 0xBE, 0xEF, 0x00, 0x00, 0xFF, 0xFF, 1, 2, 3, 4, 5, 6, 7, 8]);

    ws_a.send(Message::Binary(make_save_frame(0, &payload).into()))
        .await
        .unwrap();

    let ack = recv_bin(&mut ws_a).await;
    assert_eq!(ack[0], MSG_ACK);
    assert_eq!(u64::from_be_bytes(ack[1..9].try_into().unwrap()), 1);

    let upd = recv_bin(&mut ws_b).await;
    assert_eq!(upd[0], MSG_STATE);
    assert_eq!(&upd[29..], payload.as_slice());

    // Reconnect a fresh client to verify SQLite stored the exact bytes.
    let (mut ws_c, _) = tokio_tungstenite::connect_async(&url).await.expect("connect C");
    let init_c = recv_bin(&mut ws_c).await;
    assert_eq!(init_c[0], MSG_STATE);
    assert_eq!(&init_c[29..], payload.as_slice());

    let _ = ws_a.close(None).await;
    let _ = ws_b.close(None).await;
    let _ = ws_c.close(None).await;
    let _ = std::fs::remove_file(&db_path);
    let _ = std::fs::remove_file(format!("{}-wal", db_path.display()));
    let _ = std::fs::remove_file(format!("{}-shm", db_path.display()));
}

#[tokio::test]
async fn large_add_remove_and_error_handling() {
    let max_bytes = 256 * 1024;
    let (addr, _state, db_path) = spawn_server(max_bytes, 10).await;
    let pad_id = "LargePayloadPad00001";
    let url = format!("ws://{addr}/ws/{pad_id}");

    let (mut ws_a, _) = tokio_tungstenite::connect_async(&url).await.expect("connect A");
    let _ = recv_bin(&mut ws_a).await; // INIT
    let (mut ws_b, _) = tokio_tungstenite::connect_async(&url).await.expect("connect B");
    let _ = recv_bin(&mut ws_a).await; // PEERS(2)
    let _ = recv_bin(&mut ws_b).await; // INIT

    // 1. Large addition right at the 256 KiB limit succeeds.
    let max_payload = vec![0x5Au8; max_bytes];
    ws_a.send(Message::Binary(make_save_frame(0, &max_payload).into()))
        .await
        .unwrap();

    let ack1 = recv_bin(&mut ws_a).await;
    assert_eq!(ack1[0], MSG_ACK);
    assert_eq!(u64::from_be_bytes(ack1[1..9].try_into().unwrap()), 1);

    let upd1 = recv_bin(&mut ws_b).await;
    assert_eq!(upd1[0], MSG_STATE);
    assert_eq!(upd1[29..].len(), max_bytes);

    // 2. Oversized addition (max_bytes + 1) returns MSG_ERROR and keeps connection & data intact.
    let over_payload = vec![0xEEu8; max_bytes + 1];
    ws_a.send(Message::Binary(make_save_frame(1, &over_payload).into()))
        .await
        .unwrap();
    let err_over = recv_bin(&mut ws_a).await;
    assert_eq!(err_over[0], MSG_ERROR);
    assert!(std::str::from_utf8(&err_over[1..]).unwrap().contains("size limit"));

    // 3. Malformed frames (empty, unknown opcode, truncated < 28 bytes) return MSG_ERROR cleanly.
    ws_a.send(Message::Binary(Vec::new().into())).await.unwrap();
    assert_eq!(recv_bin(&mut ws_a).await[0], MSG_ERROR);

    ws_a.send(Message::Binary(vec![0x99, 1, 2, 3, 4, 5, 6, 7, 8].into()))
        .await
        .unwrap();
    assert_eq!(recv_bin(&mut ws_a).await[0], MSG_ERROR);

    ws_a.send(Message::Binary(make_save_frame(1, &[0x11; 10]).into()))
        .await
        .unwrap();
    let err_short = recv_bin(&mut ws_a).await;
    assert_eq!(err_short[0], MSG_ERROR);
    assert!(std::str::from_utf8(&err_short[1..]).unwrap().contains("too short"));

    // 4. Large deletion (shrinking from 256 KiB down to minimal 52-byte empty-note ciphertext).
    let empty_note_ct = vec![0x33u8; 52];
    ws_a.send(Message::Binary(make_save_frame(1, &empty_note_ct).into()))
        .await
        .unwrap();

    let ack2 = recv_bin(&mut ws_a).await;
    assert_eq!(ack2[0], MSG_ACK);
    assert_eq!(u64::from_be_bytes(ack2[1..9].try_into().unwrap()), 2);

    let upd2 = recv_bin(&mut ws_b).await;
    assert_eq!(upd2[0], MSG_STATE);
    assert_eq!(u64::from_be_bytes(upd2[1..9].try_into().unwrap()), 2);
    assert_eq!(&upd2[29..], empty_note_ct.as_slice());

    let _ = ws_a.close(None).await;
    let _ = ws_b.close(None).await;
    let _ = std::fs::remove_file(&db_path);
    let _ = std::fs::remove_file(format!("{}-wal", db_path.display()));
    let _ = std::fs::remove_file(format!("{}-shm", db_path.display()));
}

#[tokio::test]
async fn ten_concurrent_users_updating_simultaneously() {
    const NUM_USERS: usize = 10;
    const UPDATES_PER_USER: usize = 5;
    const TOTAL_UPDATES: u64 = (NUM_USERS * UPDATES_PER_USER) as u64;

    let (addr, state, db_path) = spawn_server(256 * 1024, 25).await;
    let pad_id = "TenUsersStressPad001";
    let url = format!("ws://{addr}/ws/{pad_id}");

    // Connect all 10 users first so they are all active in the room simultaneously.
    let mut clients = Vec::with_capacity(NUM_USERS);
    for _ in 0..NUM_USERS {
        let (mut ws, _) = tokio_tungstenite::connect_async(&url).await.expect("connect");
        // Consume initial INIT frame.
        let init = recv_bin(&mut ws).await;
        assert_eq!(init[0], MSG_STATE);
        clients.push(ws);
    }

    // Barrier ensures all 10 tasks start writing at the exact same instant.
    let barrier = std::sync::Arc::new(tokio::sync::Barrier::new(NUM_USERS));
    let mut handles = Vec::with_capacity(NUM_USERS);

    for (user_idx, mut ws) in clients.into_iter().enumerate() {
        let b = std::sync::Arc::clone(&barrier);
        handles.push(tokio::spawn(async move {
            b.wait().await;
            let mut acked_versions = Vec::with_capacity(UPDATES_PER_USER);
            let mut known_version: u64 = 0;

            for step in 0..UPDATES_PER_USER {
                let mut payload = vec![0u8; 64];
                payload[0] = user_idx as u8;
                payload[1] = step as u8;

                // Optimistic locking loop: retry with the latest server version on MSG_CONFLICT.
                loop {
                    ws.send(Message::Binary(make_save_frame(known_version, &payload).into()))
                        .await
                        .expect("send");

                    let mut committed = false;
                    loop {
                        let msg = recv_bin(&mut ws).await;
                        match msg[0] {
                            MSG_ACK => {
                                let ver = u64::from_be_bytes(msg[1..9].try_into().unwrap());
                                known_version = ver;
                                acked_versions.push(ver);
                                committed = true;
                                break;
                            }
                            MSG_CONFLICT => {
                                known_version = u64::from_be_bytes(msg[1..9].try_into().unwrap());
                                break;
                            }
                            MSG_STATE | MSG_PEERS => continue,
                            MSG_ERROR => {
                                let err = String::from_utf8_lossy(&msg[1..]);
                                panic!("user {user_idx} got unexpected error: {err}");
                            }
                            other => panic!("unexpected opcode {other}"),
                        }
                    }
                    if committed {
                        break;
                    }
                }
            }

            let _ = ws.close(None).await;
            acked_versions
        }));
    }

    let mut all_versions = Vec::with_capacity(TOTAL_UPDATES as usize);
    for h in handles {
        let versions = h.await.expect("user task panicked");
        assert_eq!(versions.len(), UPDATES_PER_USER);
        all_versions.extend(versions);
    }

    // Every single one of the 50 concurrent writes must have received a unique monotonic version 1..=50.
    all_versions.sort_unstable();
    let expected: Vec<u64> = (1..=TOTAL_UPDATES).collect();
    assert_eq!(all_versions, expected);

    // Wait for all 10 sockets to finish closing and verify room is evicted from RAM.
    for _ in 0..60 {
        if state.hub.active_room_count() == 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert_eq!(state.hub.active_room_count(), 0);

    // 11th client joins and must immediately see version == 50 persisted in SQLite.
    let (mut ws_check, _) = tokio_tungstenite::connect_async(&url).await.expect("connect check");
    let init_check = recv_bin(&mut ws_check).await;
    assert_eq!(init_check[0], MSG_STATE);
    assert_eq!(u64::from_be_bytes(init_check[1..9].try_into().unwrap()), TOTAL_UPDATES);
    assert_eq!(init_check[29..].len(), 64);
    let _ = ws_check.close(None).await;

    let _ = std::fs::remove_file(&db_path);
    let _ = std::fs::remove_file(format!("{}-wal", db_path.display()));
    let _ = std::fs::remove_file(format!("{}-shm", db_path.display()));
}

#[tokio::test]
async fn optimistic_locking_rejects_stale_overwrite() {
    let (addr, _state, db_path) = spawn_server(256 * 1024, 10).await;
    let pad_id = "OptLockConflict00001";
    let url = format!("ws://{addr}/ws/{pad_id}");

    let (mut ws_a, _) = tokio_tungstenite::connect_async(&url).await.expect("connect A");
    let _ = recv_bin(&mut ws_a).await; // INIT(0)
    let (mut ws_b, _) = tokio_tungstenite::connect_async(&url).await.expect("connect B");
    let _ = recv_bin(&mut ws_a).await; // PEERS(2)
    let _ = recv_bin(&mut ws_b).await; // INIT(0)

    // Client A writes first with expected_version = 0 -> wins!
    let ct_a = vec![0xAAu8; 64];
    ws_a.send(Message::Binary(make_save_frame(0, &ct_a).into()))
        .await
        .unwrap();
    let ack_a = recv_bin(&mut ws_a).await;
    assert_eq!(ack_a[0], MSG_ACK);
    assert_eq!(u64::from_be_bytes(ack_a[1..9].try_into().unwrap()), 1);

    // Client B ignores/misses A's broadcast and sends stale expected_version = 0.
    let ct_b = vec![0xBBu8; 64];
    ws_b.send(Message::Binary(make_save_frame(0, &ct_b).into()))
        .await
        .unwrap();

    // Client B must receive MSG_CONFLICT carrying version=1 and Client A's winning ciphertext.
    let mut got_conflict = false;
    for _ in 0..4 {
        let msg = recv_bin(&mut ws_b).await;
        if msg[0] == MSG_CONFLICT {
            assert_eq!(u64::from_be_bytes(msg[1..9].try_into().unwrap()), 1);
            assert_eq!(&msg[29..], ct_a.as_slice());
            got_conflict = true;
            break;
        }
    }
    assert!(got_conflict, "Client B must receive MSG_CONFLICT on stale write");

    // Client B retries with expected_version = 1 -> succeeds as version 2!
    ws_b.send(Message::Binary(make_save_frame(1, &ct_b).into()))
        .await
        .unwrap();
    let mut got_ack = false;
    for _ in 0..4 {
        let msg = recv_bin(&mut ws_b).await;
        if msg[0] == MSG_ACK {
            assert_eq!(u64::from_be_bytes(msg[1..9].try_into().unwrap()), 2);
            got_ack = true;
            break;
        }
    }
    assert!(got_ack, "Client B must receive MSG_ACK(2) on retry");

    let _ = ws_a.close(None).await;
    let _ = ws_b.close(None).await;
    let _ = std::fs::remove_file(&db_path);
    let _ = std::fs::remove_file(format!("{}-wal", db_path.display()));
    let _ = std::fs::remove_file(format!("{}-shm", db_path.display()));
}

#[tokio::test]
async fn open_graph_meta_tags_include_pad_id_without_og_url() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;

    async fn http_get(addr: SocketAddr, path: &str) -> String {
        let mut stream = TcpStream::connect(addr).await.expect("connect");
        let req = format!("GET {path} HTTP/1.1\r\nHost: coopad.net\r\nConnection: close\r\n\r\n");
        stream.write_all(req.as_bytes()).await.unwrap();
        let mut resp = String::new();
        stream.read_to_string(&mut resp).await.unwrap();
        resp
    }

    let (addr, _state, db_path) = spawn_server(256 * 1024, 10).await;

    let root = http_get(addr, "/").await;
    assert!(root.contains(r#"<meta property="og:site_name" content="coopad">"#));
    assert!(root.contains(r#"<meta property="og:title" content="coopad">"#));
    assert!(root.contains(r#"<meta property="og:description" content="Secure co-op pad for writing and drawing.">"#));
    assert!(root.contains("<title>coopad</title>"));
    assert!(!root.contains(r#"property="og:url""#));
    assert!(!root.contains(r#"property="og:image""#));

    let pad_id = "AbCdEf1234567890_xYz";
    let pad = http_get(addr, &format!("/{pad_id}")).await;
    assert!(pad.contains(r#"<meta property="og:description" content="Secure co-op pad for writing and drawing.">"#));
    assert!(!pad.contains(r#"property="og:site_name""#));
    assert!(!pad.contains(r#"property="og:title""#));
    assert!(!pad.contains("<title>"));
    assert!(!pad.contains(r#"property="og:url""#));
    assert!(!pad.contains(r#"property="og:image""#));

    let _ = std::fs::remove_file(&db_path);
    let _ = std::fs::remove_file(format!("{}-wal", db_path.display()));
    let _ = std::fs::remove_file(format!("{}-shm", db_path.display()));
}



