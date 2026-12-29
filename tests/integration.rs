use std::net::{IpAddr, SocketAddr};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::http::{HeaderMap, HeaderValue};
use coopad::db::{backup_database, database_stats, Db, SaveOutcome};
use coopad::{
    build_router, extract_client_ip, is_valid_pad_id, AppState, MSG_ACK, MSG_CONFLICT, MSG_ERROR,
    MSG_PEERS, MSG_STATE, MSG_STATE_AUTH,
};
use futures_util::{SinkExt, StreamExt};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;

const BROWSER_UA: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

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

async fn raw_http(addr: SocketAddr, req: &str) -> String {
    let mut stream = TcpStream::connect(addr).await.expect("connect");
    stream.write_all(req.as_bytes()).await.unwrap();
    let mut resp = String::new();
    stream.read_to_string(&mut resp).await.unwrap();
    resp
}

fn split_http_response(resp: &str) -> (&str, &str) {
    resp.split_once("\r\n\r\n").expect("valid http response")
}

fn parse_nav_cookie(headers: &str) -> String {
    for line in headers.lines() {
        let lower = line.to_ascii_lowercase();
        if lower.starts_with("set-cookie:") {
            let val = line.split_once(':').unwrap().1.trim();
            return val.split(';').next().unwrap().trim().to_string();
        }
    }
    panic!("missing Set-Cookie header in:\n{headers}");
}

async fn browser_connect(
    addr: SocketAddr,
    pad_id: &str,
) -> Result<
    (
        tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<TcpStream>>,
        tokio_tungstenite::tungstenite::handshake::client::Response,
    ),
    tokio_tungstenite::tungstenite::Error,
> {
    let nav_req = format!(
        "GET /{pad_id} HTTP/1.1\r\nHost: {addr}\r\nUser-Agent: {BROWSER_UA}\r\nAccept: text/html,application/xhtml+xml\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\nConnection: close\r\n\r\n"
    );
    let nav_resp = raw_http(addr, &nav_req).await;
    let (nav_headers, _) = split_http_response(&nav_resp);
    assert!(
        nav_headers.starts_with("HTTP/1.1 200"),
        "unexpected nav response: {nav_headers}"
    );
    let cookie = parse_nav_cookie(nav_headers);

    let sess_req = format!(
        "POST /session/{pad_id} HTTP/1.1\r\nHost: {addr}\r\nOrigin: http://{addr}\r\nUser-Agent: {BROWSER_UA}\r\nCookie: {cookie}\r\nX-Coopad-Client: 1\r\nSec-Fetch-Site: same-origin\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    );
    let sess_resp = raw_http(addr, &sess_req).await;
    let (sess_headers, sess_body) = split_http_response(&sess_resp);
    assert!(
        sess_headers.starts_with("HTTP/1.1 200"),
        "unexpected session response: {sess_headers}"
    );
    let ticket = sess_body.trim();

    let ws_url = format!("ws://{addr}/ws/{pad_id}?t={ticket}");
    let mut req = ws_url.into_client_request().unwrap();
    req.headers_mut()
        .insert("User-Agent", BROWSER_UA.parse().unwrap());
    req.headers_mut()
        .insert("Origin", format!("http://{addr}").parse().unwrap());
    req.headers_mut().insert("Cookie", cookie.parse().unwrap());
    req.headers_mut()
        .insert("Sec-Fetch-Site", "same-origin".parse().unwrap());
    req.headers_mut()
        .insert("Sec-Fetch-Mode", "websocket".parse().unwrap());

    tokio_tungstenite::connect_async(req).await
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

    // Client A connects to brand-new pad.
    let (mut ws_a, _) = browser_connect(addr, pad_id).await.expect("connect A");
    let init_a = recv_bin(&mut ws_a).await;
    assert_eq!(init_a[0], MSG_STATE);
    assert_eq!(u64::from_be_bytes(init_a[1..9].try_into().unwrap()), 0);
    assert_eq!(u32::from_be_bytes(init_a[9..13].try_into().unwrap()), 1);
    assert!(init_a[29..].is_empty());

    // Client B connects to same pad.
    let (mut ws_b, _) = browser_connect(addr, pad_id).await.expect("connect B");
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
    let (mut ws_c, _) = browser_connect(addr, pad_id).await.expect("connect C");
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
    let pad_id = "LimitTestPad12345678";

    let (mut ws1, _) = browser_connect(addr, pad_id).await.expect("ws1");
    let (mut ws2, _) = browser_connect(addr, pad_id).await.expect("ws2");

    let third = browser_connect(addr, pad_id).await;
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

    let (mut ws_a, _) = browser_connect(addr, pad_id).await.expect("connect A");
    let _ = recv_bin(&mut ws_a).await; // INIT
    let (mut ws_b, _) = browser_connect(addr, pad_id).await.expect("connect B");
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
    let (mut ws_c, _) = browser_connect(addr, pad_id).await.expect("connect C");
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

    let (mut ws_a, _) = browser_connect(addr, pad_id).await.expect("connect A");
    let _ = recv_bin(&mut ws_a).await; // INIT
    let (mut ws_b, _) = browser_connect(addr, pad_id).await.expect("connect B");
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

    // Connect all 10 users first so they are all active in the room simultaneously.
    let mut clients = Vec::with_capacity(NUM_USERS);
    for _ in 0..NUM_USERS {
        let (mut ws, _) = browser_connect(addr, pad_id).await.expect("connect");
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
                                if err == "rate limit exceeded" {
                                    tokio::time::sleep(Duration::from_millis(25)).await;
                                    break;
                                }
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
    let (mut ws_check, _) = browser_connect(addr, pad_id).await.expect("connect check");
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

    let (mut ws_a, _) = browser_connect(addr, pad_id).await.expect("connect A");
    let _ = recv_bin(&mut ws_a).await; // INIT(0)
    let (mut ws_b, _) = browser_connect(addr, pad_id).await.expect("connect B");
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
async fn open_graph_meta_tags_omit_title_on_pad_urls_and_exclude_og_url() {
    async fn browser_get(addr: SocketAddr, path: &str) -> String {
        let req = format!(
            "GET {path} HTTP/1.1\r\nHost: coopad.net\r\nUser-Agent: {BROWSER_UA}\r\nAccept: text/html,application/xhtml+xml\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\nConnection: close\r\n\r\n"
        );
        raw_http(addr, &req).await
    }

    let (addr, _state, db_path) = spawn_server(256 * 1024, 10).await;

    let root = browser_get(addr, "/").await;
    assert!(root.starts_with("HTTP/1.1 200"));
    assert!(root.contains(r#"<meta property="og:site_name" content="coopad">"#));
    assert!(root.contains(r#"<meta property="og:title" content="coopad">"#));
    assert!(root.contains(r#"<meta property="og:description" content="Secure co-op pad for writing.">"#));
    assert!(root.contains("<title>coopad</title>"));
    assert!(!root.contains(r#"property="og:url""#));
    assert!(!root.contains(r#"property="og:image""#));

    let pad_id = "AbCdEf1234567890_xYz";
    let pad = browser_get(addr, &format!("/{pad_id}")).await;
    assert!(pad.starts_with("HTTP/1.1 200"));
    assert!(pad.contains(r#"<meta property="og:description" content="Secure co-op pad for writing.">"#));
    assert!(!pad.contains(r#"property="og:site_name""#));
    assert!(!pad.contains(r#"property="og:title""#));
    assert!(!pad.contains("<title>"));
    assert!(!pad.contains(r#"property="og:url""#));
    assert!(!pad.contains(r#"property="og:image""#));

    let _ = std::fs::remove_file(&db_path);
    let _ = std::fs::remove_file(format!("{}-wal", db_path.display()));
    let _ = std::fs::remove_file(format!("{}-shm", db_path.display()));
}

#[tokio::test]
async fn blocks_crawlers_bots_cli_clients_and_headless_browsers() {
    let (addr, _state, db_path) = spawn_server(256 * 1024, 10).await;

    // /robots.txt remains open so crawlers read Disallow: /
    let robots = raw_http(
        addr,
        "GET /robots.txt HTTP/1.1\r\nHost: coopad.net\r\nUser-Agent: Googlebot/2.1 (+http://www.google.com/bot.html)\r\nConnection: close\r\n\r\n",
    )
    .await;
    assert!(robots.starts_with("HTTP/1.1 200"));
    assert!(robots.contains("Disallow: /"));

    let blocked_uas = [
        "curl/8.5.0",
        "Wget/1.21.4",
        "python-requests/2.31.0",
        "Go-http-client/2.0",
        "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
        "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)",
        "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)",
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36",
        "Mozilla/5.0 (X11; Linux x86_64) Playwright/1.48 AppleWebKit/537.36",
    ];

    for ua in blocked_uas {
        let resp = raw_http(
            addr,
            &format!(
                "GET / HTTP/1.1\r\nHost: coopad.net\r\nUser-Agent: {ua}\r\nAccept: text/html\r\nConnection: close\r\n\r\n"
            ),
        )
        .await;
        assert!(
            resp.starts_with("HTTP/1.1 403"),
            "expected 403 for UA '{ua}', got: {}",
            resp.lines().next().unwrap_or("")
        );

        let asset_resp = raw_http(
            addr,
            &format!("GET /app.js HTTP/1.1\r\nHost: coopad.net\r\nUser-Agent: {ua}\r\nConnection: close\r\n\r\n"),
        )
        .await;
        assert!(asset_resp.starts_with("HTTP/1.1 403"));
    }

    // Messaging link-preview bots receive minimal static OG metadata without cookies or app access.
    let preview_uas = [
        "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)",
        "Mozilla/5.0 (Windows NT 6.1; WOW64) SkypeUriPreview Preview/0.5",
        "WhatsApp/2.24.6.77 A",
        "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)",
        "TelegramBot (like TwitterBot)",
        "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)",
    ];
    let pad_id = "AbCdEf1234567890_xYz";
    for ua in preview_uas {
        let root_resp = raw_http(
            addr,
            &format!(
                "GET / HTTP/1.1\r\nHost: coopad.net\r\nUser-Agent: {ua}\r\nAccept: */*\r\nConnection: close\r\n\r\n"
            ),
        )
        .await;
        let (root_hdrs, root_body) = split_http_response(&root_resp);
        assert!(
            root_hdrs.starts_with("HTTP/1.1 200"),
            "expected 200 preview on / for '{ua}', got: {}",
            root_hdrs.lines().next().unwrap_or("")
        );
        assert!(!root_hdrs.to_ascii_lowercase().contains("set-cookie:"));
        assert!(root_body.contains(r#"<meta property="og:title" content="coopad">"#));
        assert!(root_body.contains(r#"<meta property="og:description" content="Secure co-op pad for writing.">"#));
        assert!(!root_body.contains("<script"));

        let pad_resp = raw_http(
            addr,
            &format!(
                "GET /{pad_id} HTTP/1.1\r\nHost: coopad.net\r\nUser-Agent: {ua}\r\nAccept: */*\r\nConnection: close\r\n\r\n"
            ),
        )
        .await;
        let (pad_hdrs, pad_body) = split_http_response(&pad_resp);
        assert!(
            pad_hdrs.starts_with("HTTP/1.1 200"),
            "expected 200 preview on /{pad_id} for '{ua}', got: {}",
            pad_hdrs.lines().next().unwrap_or("")
        );
        assert!(!pad_hdrs.to_ascii_lowercase().contains("set-cookie:"));
        assert!(pad_body.contains(r#"<meta property="og:description" content="Secure co-op pad for writing.">"#));
        assert!(!pad_body.contains(r#"property="og:title""#));
        assert!(!pad_body.contains("<title>"));
        assert!(!pad_body.contains("<script"));

        let asset_resp = raw_http(
            addr,
            &format!("GET /app.js HTTP/1.1\r\nHost: coopad.net\r\nUser-Agent: {ua}\r\nConnection: close\r\n\r\n"),
        )
        .await;
        assert!(
            asset_resp.starts_with("HTTP/1.1 403"),
            "preview bot '{ua}' must still be blocked from /app.js"
        );
    }

    // Spoofed browser UA without Accept: text/html (e.g. curl -A) is blocked.
    let no_html_accept = raw_http(
        addr,
        &format!(
            "GET / HTTP/1.1\r\nHost: coopad.net\r\nUser-Agent: {BROWSER_UA}\r\nAccept: */*\r\nConnection: close\r\n\r\n"
        ),
    )
    .await;
    assert!(no_html_accept.starts_with("HTTP/1.1 403"));

    // Programmatic fetch() or iframe navigation to document endpoint is blocked.
    let fetch_nav = raw_http(
        addr,
        &format!(
            "GET /AbCdEf1234567890_xYz HTTP/1.1\r\nHost: coopad.net\r\nUser-Agent: {BROWSER_UA}\r\nAccept: text/html\r\nSec-Fetch-Mode: cors\r\nConnection: close\r\n\r\n"
        ),
    )
    .await;
    assert!(fetch_nav.starts_with("HTTP/1.1 403"));

    let iframe_nav = raw_http(
        addr,
        &format!(
            "GET /AbCdEf1234567890_xYz HTTP/1.1\r\nHost: coopad.net\r\nUser-Agent: {BROWSER_UA}\r\nAccept: text/html\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: iframe\r\nConnection: close\r\n\r\n"
        ),
    )
    .await;
    assert!(iframe_nav.starts_with("HTTP/1.1 403"));

    // Real desktop and mobile human browsers succeed.
    let real_browsers = [
        BROWSER_UA,
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
        "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
        "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
    ];
    for ua in real_browsers {
        let ok_resp = raw_http(
            addr,
            &format!(
                "GET / HTTP/1.1\r\nHost: coopad.net\r\nUser-Agent: {ua}\r\nAccept: text/html,application/xhtml+xml\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\nConnection: close\r\n\r\n"
            ),
        )
        .await;
        assert!(
            ok_resp.starts_with("HTTP/1.1 200"),
            "real browser UA should succeed: {ua}"
        );
    }

    let _ = std::fs::remove_file(&db_path);
    let _ = std::fs::remove_file(format!("{}-wal", db_path.display()));
    let _ = std::fs::remove_file(format!("{}-shm", db_path.display()));
}

#[tokio::test]
async fn blocks_browserless_websocket_and_cross_origin_hijacking() {
    let (addr, _state, db_path) = spawn_server(1024, 10).await;
    let pad_id = "BrowserlessBlock0001";

    // 1. Direct WebSocket dial without browser session ticket fails.
    let direct_url = format!("ws://{addr}/ws/{pad_id}");
    assert!(tokio_tungstenite::connect_async(&direct_url).await.is_err());

    // 2. Spoofed UA + Origin without prior HTML navigation cookie fails POST /session.
    let no_cookie_sess = raw_http(
        addr,
        &format!(
            "POST /session/{pad_id} HTTP/1.1\r\nHost: {addr}\r\nOrigin: http://{addr}\r\nUser-Agent: {BROWSER_UA}\r\nX-Coopad-Client: 1\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        ),
    )
    .await;
    assert!(no_cookie_sess.starts_with("HTTP/1.1 403"));

    // Obtain a legitimate navigation cookie + ticket for pad_id.
    let nav_resp = raw_http(
        addr,
        &format!(
            "GET /{pad_id} HTTP/1.1\r\nHost: {addr}\r\nUser-Agent: {BROWSER_UA}\r\nAccept: text/html\r\nConnection: close\r\n\r\n"
        ),
    )
    .await;
    let cookie = parse_nav_cookie(split_http_response(&nav_resp).0);

    // 3. POST /session without X-Coopad-Client header or with cross-site Origin fails.
    let missing_hdr = raw_http(
        addr,
        &format!(
            "POST /session/{pad_id} HTTP/1.1\r\nHost: {addr}\r\nOrigin: http://{addr}\r\nUser-Agent: {BROWSER_UA}\r\nCookie: {cookie}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        ),
    )
    .await;
    assert!(missing_hdr.starts_with("HTTP/1.1 403"));

    let evil_origin_sess = raw_http(
        addr,
        &format!(
            "POST /session/{pad_id} HTTP/1.1\r\nHost: {addr}\r\nOrigin: https://evil.example\r\nUser-Agent: {BROWSER_UA}\r\nCookie: {cookie}\r\nX-Coopad-Client: 1\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        ),
    )
    .await;
    assert!(evil_origin_sess.starts_with("HTTP/1.1 403"));

    let sess_resp = raw_http(
        addr,
        &format!(
            "POST /session/{pad_id} HTTP/1.1\r\nHost: {addr}\r\nOrigin: http://{addr}\r\nUser-Agent: {BROWSER_UA}\r\nCookie: {cookie}\r\nX-Coopad-Client: 1\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        ),
    )
    .await;
    let ticket = split_http_response(&sess_resp).1.trim().to_string();

    // 4. WebSocket upgrade with cross-site Origin fails even with valid cookie + ticket.
    let mut evil_ws = format!("ws://{addr}/ws/{pad_id}?t={ticket}")
        .into_client_request()
        .unwrap();
    evil_ws
        .headers_mut()
        .insert("User-Agent", BROWSER_UA.parse().unwrap());
    evil_ws
        .headers_mut()
        .insert("Origin", "https://evil.example".parse().unwrap());
    evil_ws
        .headers_mut()
        .insert("Cookie", cookie.parse().unwrap());
    assert!(tokio_tungstenite::connect_async(evil_ws).await.is_err());

    // 5. Ticket minted for pad_id cannot be replayed against a different pad.
    let mut wrong_pad_ws = format!("ws://{addr}/ws/DifferentPadId000002?t={ticket}")
        .into_client_request()
        .unwrap();
    wrong_pad_ws
        .headers_mut()
        .insert("User-Agent", BROWSER_UA.parse().unwrap());
    wrong_pad_ws
        .headers_mut()
        .insert("Origin", format!("http://{addr}").parse().unwrap());
    wrong_pad_ws
        .headers_mut()
        .insert("Cookie", cookie.parse().unwrap());
    assert!(tokio_tungstenite::connect_async(wrong_pad_ws).await.is_err());

    let _ = std::fs::remove_file(&db_path);
    let _ = std::fs::remove_file(format!("{}-wal", db_path.display()));
    let _ = std::fs::remove_file(format!("{}-shm", db_path.display()));
}

#[tokio::test]
async fn enforces_new_pad_creation_rate_limit_and_proxy_ip_extraction() {
    // 1. Verify X-Forwarded-For spoofing protection & raw-byte rightmost parsing.
    let direct_peer: SocketAddr = "198.51.100.7:54321".parse().unwrap();
    let mut headers = HeaderMap::new();
    headers.insert("x-forwarded-for", HeaderValue::from_static("203.0.113.9"));
    assert_eq!(
        extract_client_ip(&headers, direct_peer, false),
        "198.51.100.7".parse::<IpAddr>().unwrap(),
        "must ignore X-Forwarded-For when trust_proxy is false"
    );

    let mut non_utf8 = vec![0xFF, 0xFE, b',', b' '];
    non_utf8.extend_from_slice(b"203.0.113.42");
    headers.insert(
        "x-forwarded-for",
        HeaderValue::from_bytes(&non_utf8).unwrap(),
    );
    assert_eq!(
        extract_client_ip(&headers, direct_peer, true),
        "203.0.113.42".parse::<IpAddr>().unwrap(),
        "must extract rightmost proxy IP even when client injects non-UTF-8 prefix"
    );

    // 2. Verify per-IP new-pad creation burst cap prevents rapid pad flooding.
    let (addr, _state, db_path) = spawn_server(1024, 30).await;
    let payload = vec![0x55u8; 48];
    let mut hit_create_limit = false;

    for idx in 0..20 {
        let pad_id = format!("FloodCreatePad{idx:06}");
        let (mut ws, _) = browser_connect(addr, &pad_id).await.expect("connect");
        let _ = recv_bin(&mut ws).await; // INIT
        ws.send(Message::Binary(make_save_frame(0, &payload).into()))
            .await
            .unwrap();
        let reply = recv_bin(&mut ws).await;
        let _ = ws.close(None).await;
        if reply[0] == MSG_ERROR {
            let msg = std::str::from_utf8(&reply[1..]).unwrap();
            assert!(msg.contains("new pad rate limit"), "unexpected error: {msg}");
            hit_create_limit = true;
            break;
        }
    }
    assert!(hit_create_limit, "rapid new-pad creation from one IP must be throttled");

    let _ = std::fs::remove_file(&db_path);
    let _ = std::fs::remove_file(format!("{}-wal", db_path.display()));
    let _ = std::fs::remove_file(format!("{}-shm", db_path.display()));
}

#[tokio::test]
async fn database_stats_reports_counts_and_sizes() {
    let db_path = temp_db_path("stats");
    let db = Db::open(&db_path).expect("open db");

    let empty = database_stats(&db_path).expect("empty stats");
    assert_eq!(empty.pad_count, 0);
    assert_eq!(empty.total_ciphertext_bytes, 0);
    assert_eq!(empty.avg_ciphertext_bytes, 0);
    assert_eq!(empty.max_ciphertext_bytes, 0);

    db.save_pad("StatsPad0000000001".to_string(), 0, vec![0xAA; 100])
        .await
        .unwrap();
    db.save_pad("StatsPad0000000002".to_string(), 0, vec![0xBB; 300])
        .await
        .unwrap();
    db.save_pad("StatsPad0000000003".to_string(), 0, vec![0xCC; 500])
        .await
        .unwrap();

    let stats = database_stats(&db_path).expect("populated stats");
    assert_eq!(stats.pad_count, 3);
    assert_eq!(stats.pile_count, 0);
    assert_eq!(stats.total_ciphertext_bytes, 900);
    assert_eq!(stats.avg_ciphertext_bytes, 300);
    assert_eq!(stats.min_ciphertext_bytes, 100);
    assert_eq!(stats.max_ciphertext_bytes, 500);
    assert_eq!(stats.updated_24h, 3);
    assert_eq!(stats.accessed_24h, 3);
    assert!(stats.allocated_bytes > 0);

    drop(db);
    let _ = std::fs::remove_file(&db_path);
    let _ = std::fs::remove_file(format!("{}-wal", db_path.display()));
    let _ = std::fs::remove_file(format!("{}-shm", db_path.display()));
}

#[tokio::test]
async fn pile_routing_session_isolation_and_ws_relay() {
    let (addr, state, db_path) = spawn_server(1024, 10).await;
    let pile_id = "PileTestRoom1234567890";

    // Regular `/` must NOT include pile.js; `/pile` and `/pile/{id}` MUST include it.
    let home_req = format!(
        "GET / HTTP/1.1\r\nHost: {addr}\r\nUser-Agent: {BROWSER_UA}\r\nAccept: text/html\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\nConnection: close\r\n\r\n"
    );
    let home_resp = raw_http(addr, &home_req).await;
    let (_, home_body) = split_http_response(&home_resp);
    assert!(!home_body.contains("/pile.js"));

    let pile_idx_req = format!(
        "GET /pile HTTP/1.1\r\nHost: {addr}\r\nUser-Agent: {BROWSER_UA}\r\nAccept: text/html\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\nConnection: close\r\n\r\n"
    );
    let pile_idx_resp = raw_http(addr, &pile_idx_req).await;
    let (pile_idx_headers, pile_idx_body) = split_http_response(&pile_idx_resp);
    assert!(pile_idx_headers.starts_with("HTTP/1.1 200"));
    assert!(pile_idx_body.contains("/pile.js"));
    assert!(pile_idx_body.contains("/pile-favicon.svg"));
    assert!(pile_idx_body.contains("<title>coopad/pile</title>"));

    let fav_req = format!(
        "GET /pile-favicon.svg HTTP/1.1\r\nHost: {addr}\r\nUser-Agent: {BROWSER_UA}\r\nSec-Fetch-Site: same-origin\r\nConnection: close\r\n\r\n"
    );
    let fav_resp = raw_http(addr, &fav_req).await;
    let (fav_headers, fav_body) = split_http_response(&fav_resp);
    assert!(fav_headers.starts_with("HTTP/1.1 200"));
    assert!(fav_headers.to_ascii_lowercase().contains("image/svg+xml"));
    assert!(fav_body.contains("<svg"));

    // Invalid pile ID returns 404.
    let bad_req = format!(
        "GET /pile/short HTTP/1.1\r\nHost: {addr}\r\nUser-Agent: {BROWSER_UA}\r\nAccept: text/html\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\nConnection: close\r\n\r\n"
    );
    let bad_resp = raw_http(addr, &bad_req).await;
    let (bad_headers, _) = split_http_response(&bad_resp);
    assert!(bad_headers.starts_with("HTTP/1.1 404"));

    // Navigate to `/pile/{pile_id}` and mint a pile session ticket.
    let nav_req = format!(
        "GET /pile/{pile_id} HTTP/1.1\r\nHost: {addr}\r\nUser-Agent: {BROWSER_UA}\r\nAccept: text/html\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\nConnection: close\r\n\r\n"
    );
    let nav_resp = raw_http(addr, &nav_req).await;
    let (nav_headers, nav_body) = split_http_response(&nav_resp);
    assert!(nav_headers.starts_with("HTTP/1.1 200"));
    assert!(nav_body.contains("/pile.js"));
    let cookie = parse_nav_cookie(nav_headers);

    let sess_req = format!(
        "POST /pile/session/{pile_id} HTTP/1.1\r\nHost: {addr}\r\nOrigin: http://{addr}\r\nUser-Agent: {BROWSER_UA}\r\nCookie: {cookie}\r\nX-Coopad-Client: 1\r\nSec-Fetch-Site: same-origin\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    );
    let sess_resp = raw_http(addr, &sess_req).await;
    let (sess_headers, sess_body) = split_http_response(&sess_resp);
    assert!(sess_headers.starts_with("HTTP/1.1 200"));
    let pile_ticket = sess_body.trim().to_string();

    // Pile ticket must NOT work on regular `/ws/{pile_id}`.
    let bad_ws_url = format!("ws://{addr}/ws/{pile_id}?t={pile_ticket}");
    let mut bad_ws_req = bad_ws_url.into_client_request().unwrap();
    bad_ws_req.headers_mut().insert("User-Agent", BROWSER_UA.parse().unwrap());
    bad_ws_req.headers_mut().insert("Origin", format!("http://{addr}").parse().unwrap());
    bad_ws_req.headers_mut().insert("Cookie", cookie.parse().unwrap());
    bad_ws_req.headers_mut().insert("Sec-Fetch-Site", "same-origin".parse().unwrap());
    bad_ws_req.headers_mut().insert("Sec-Fetch-Mode", "websocket".parse().unwrap());
    assert!(tokio_tungstenite::connect_async(bad_ws_req).await.is_err());

    // Connect two clients to `/pile/ws/{pile_id}` and verify live relay + `piles` table persistence.
    let connect_pile_ws = |ticket: String, cookie: String| async move {
        let ws_url = format!("ws://{addr}/pile/ws/{pile_id}?t={ticket}");
        let mut req = ws_url.into_client_request().unwrap();
        req.headers_mut().insert("User-Agent", BROWSER_UA.parse().unwrap());
        req.headers_mut().insert("Origin", format!("http://{addr}").parse().unwrap());
        req.headers_mut().insert("Cookie", cookie.parse().unwrap());
        req.headers_mut().insert("Sec-Fetch-Site", "same-origin".parse().unwrap());
        req.headers_mut().insert("Sec-Fetch-Mode", "websocket".parse().unwrap());
        tokio_tungstenite::connect_async(req).await.expect("connect pile ws")
    };

    let (mut ws_a, _) = connect_pile_ws(pile_ticket.clone(), cookie.clone()).await;
    let init_a = recv_bin(&mut ws_a).await;
    assert_eq!(init_a[0], MSG_STATE);
    assert_eq!(u64::from_be_bytes(init_a[1..9].try_into().unwrap()), 0);

    let (mut ws_b, _) = connect_pile_ws(pile_ticket, cookie).await;
    let _ = recv_bin(&mut ws_a).await; // PEERS
    let init_b = recv_bin(&mut ws_b).await;
    assert_eq!(init_b[0], MSG_STATE);

    let payload = vec![0x42u8; 64];
    ws_a.send(Message::Binary(make_save_frame(0, &payload).into()))
        .await
        .unwrap();
    let ack = recv_bin(&mut ws_a).await;
    assert_eq!(ack[0], MSG_ACK);
    let relay_b = recv_bin(&mut ws_b).await;
    assert_eq!(relay_b[0], MSG_STATE);
    assert_eq!(&relay_b[29..], payload.as_slice());

    let _ = ws_a.close(None).await;
    let _ = ws_b.close(None).await;

    // Must be stored in `piles` table, NOT `pads`.
    assert!(state.db.load_pad(pile_id.to_string()).await.unwrap().is_none());
    let rec = state.db.load_pile(pile_id.to_string()).await.unwrap().expect("pile persisted");
    assert_eq!(rec.version, 1);
    assert_eq!(rec.ciphertext, payload);

    let stats = database_stats(&db_path).expect("stats with pile");
    assert_eq!(stats.pad_count, 0);
    assert_eq!(stats.pile_count, 1);
    assert_eq!(stats.pile_total_ciphertext_bytes, 64);

    let _ = std::fs::remove_file(&db_path);
    let _ = std::fs::remove_file(format!("{}-wal", db_path.display()));
    let _ = std::fs::remove_file(format!("{}-shm", db_path.display()));
}

#[tokio::test]
async fn write_token_enforces_read_only_on_pads_and_piles() {
    let (addr, state, db_path) = spawn_server(256 * 1024, 32).await;
    let pad_id = "ReadOnlyPad1234567890";
    let token = [0xABu8; 32];
    let wrong_token = [0xCDu8; 32];

    let make_auth_frame = |expected_version: u64, tok: &[u8; 32], ct: &[u8]| -> Vec<u8> {
        let mut frame = Vec::with_capacity(9 + 32 + ct.len());
        frame.push(MSG_STATE_AUTH);
        frame.extend_from_slice(&expected_version.to_be_bytes());
        frame.extend_from_slice(tok);
        frame.extend_from_slice(ct);
        frame
    };

    let (mut writer, _) = browser_connect(addr, pad_id).await.unwrap();
    let init_w = recv_bin(&mut writer).await;
    assert_eq!(init_w[0], MSG_STATE);
    assert_eq!(u64::from_be_bytes(init_w[1..9].try_into().unwrap()), 0);

    let (mut reader, _) = browser_connect(addr, pad_id).await.unwrap();
    let _ = recv_bin(&mut writer).await; // PEERS
    let init_r = recv_bin(&mut reader).await;
    assert_eq!(init_r[0], MSG_STATE);

    // 1. Writer saves initial version with MSG_STATE_AUTH, registering write_hash.
    let v1_ct = vec![0x11u8; 48];
    writer
        .send(Message::Binary(make_auth_frame(0, &token, &v1_ct).into()))
        .await
        .unwrap();
    let ack1 = recv_bin(&mut writer).await;
    assert_eq!(ack1[0], MSG_ACK);
    assert_eq!(u64::from_be_bytes(ack1[1..9].try_into().unwrap()), 1);
    let broadcast1 = recv_bin(&mut reader).await;
    assert_eq!(broadcast1[0], MSG_STATE);
    assert_eq!(&broadcast1[29..], v1_ct.as_slice());

    // 2. Reader attempting an unauthenticated MSG_STATE write must be rejected.
    let bad_ct = vec![0x99u8; 48];
    reader
        .send(Message::Binary(make_save_frame(1, &bad_ct).into()))
        .await
        .unwrap();
    let err1 = recv_bin(&mut reader).await;
    assert_eq!(err1[0], MSG_ERROR);
    assert!(std::str::from_utf8(&err1[1..]).unwrap().contains("read-only"));

    // 3. Reader attempting MSG_STATE_AUTH with wrong token must be rejected.
    reader
        .send(Message::Binary(make_auth_frame(1, &wrong_token, &bad_ct).into()))
        .await
        .unwrap();
    let err2 = recv_bin(&mut reader).await;
    assert_eq!(err2[0], MSG_ERROR);
    assert!(std::str::from_utf8(&err2[1..]).unwrap().contains("read-only"));

    // 4. Writer with valid token can still save v2 and reader receives it live.
    let v2_ct = vec![0x22u8; 48];
    writer
        .send(Message::Binary(make_auth_frame(1, &token, &v2_ct).into()))
        .await
        .unwrap();
    let ack2 = recv_bin(&mut writer).await;
    assert_eq!(ack2[0], MSG_ACK);
    assert_eq!(u64::from_be_bytes(ack2[1..9].try_into().unwrap()), 2);
    let broadcast2 = recv_bin(&mut reader).await;
    assert_eq!(broadcast2[0], MSG_STATE);
    assert_eq!(&broadcast2[29..], v2_ct.as_slice());

    let rec = state.db.load_pad(pad_id.to_string()).await.unwrap().unwrap();
    assert_eq!(rec.version, 2);
    assert_eq!(rec.ciphertext, v2_ct);

    let _ = writer.close(None).await;
    let _ = reader.close(None).await;

    let _ = std::fs::remove_file(&db_path);
    let _ = std::fs::remove_file(format!("{}-wal", db_path.display()));
    let _ = std::fs::remove_file(format!("{}-shm", db_path.display()));
}

#[tokio::test]
async fn box_routing_session_isolation_and_ws_relay() {
    let (addr, state, db_path) = spawn_server(256 * 1024, 32).await;
    let box_id = "BoxTestRoom1234567890";

    // Regular `/` and `/pile` must NOT include box.js or box-favicon.svg.
    let home_req = format!(
        "GET / HTTP/1.1\r\nHost: {addr}\r\nUser-Agent: {BROWSER_UA}\r\nAccept: text/html\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\nConnection: close\r\n\r\n"
    );
    let home_resp = raw_http(addr, &home_req).await;
    let (_, home_body) = split_http_response(&home_resp);
    assert!(!home_body.contains("/box.js"));
    assert!(!home_body.contains("/box-favicon.svg"));

    let pile_req = format!(
        "GET /pile HTTP/1.1\r\nHost: {addr}\r\nUser-Agent: {BROWSER_UA}\r\nAccept: text/html\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\nConnection: close\r\n\r\n"
    );
    let pile_resp = raw_http(addr, &pile_req).await;
    let (_, pile_body) = split_http_response(&pile_resp);
    assert!(!pile_body.contains("/box.js"));

    // `/box` serves dedicated lightweight box.html with title `coopad/box` and zero pad/pile JS.
    let box_idx_req = format!(
        "GET /box HTTP/1.1\r\nHost: {addr}\r\nUser-Agent: {BROWSER_UA}\r\nAccept: text/html\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\nConnection: close\r\n\r\n"
    );
    let box_idx_resp = raw_http(addr, &box_idx_req).await;
    let (box_idx_headers, box_idx_body) = split_http_response(&box_idx_resp);
    assert!(box_idx_headers.starts_with("HTTP/1.1 200"));
    assert!(box_idx_body.contains("/box.js"));
    assert!(box_idx_body.contains("/box-favicon.svg"));
    assert!(box_idx_body.contains("<title>coopad/box</title>"));
    assert!(!box_idx_body.contains("/app.js"));
    assert!(!box_idx_body.contains("/pile.js"));

    let fav_req = format!(
        "GET /box-favicon.svg HTTP/1.1\r\nHost: {addr}\r\nUser-Agent: {BROWSER_UA}\r\nSec-Fetch-Site: same-origin\r\nConnection: close\r\n\r\n"
    );
    let fav_resp = raw_http(addr, &fav_req).await;
    let (fav_headers, fav_body) = split_http_response(&fav_resp);
    assert!(fav_headers.starts_with("HTTP/1.1 200"));
    assert!(fav_body.contains("<svg"));

    // Invalid box ID returns 404.
    let bad_req = format!(
        "GET /box/short HTTP/1.1\r\nHost: {addr}\r\nUser-Agent: {BROWSER_UA}\r\nAccept: text/html\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\nConnection: close\r\n\r\n"
    );
    let bad_resp = raw_http(addr, &bad_req).await;
    assert!(bad_resp.starts_with("HTTP/1.1 404"));

    // `/box/{box_id}` omits `<title>` and OG title/site_name for privacy and sets nav cookie.
    let nav_req = format!(
        "GET /box/{box_id} HTTP/1.1\r\nHost: {addr}\r\nUser-Agent: {BROWSER_UA}\r\nAccept: text/html\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\nConnection: close\r\n\r\n"
    );
    let nav_resp = raw_http(addr, &nav_req).await;
    let (nav_headers, nav_body) = split_http_response(&nav_resp);
    assert!(nav_headers.starts_with("HTTP/1.1 200"));
    assert!(nav_body.contains("/box.js"));
    assert!(!nav_body.contains("<title>"));
    assert!(!nav_body.contains("og:title"));
    let cookie = parse_nav_cookie(nav_headers);

    // Mint box session ticket.
    let sess_req = format!(
        "POST /box/session/{box_id} HTTP/1.1\r\nHost: {addr}\r\nOrigin: http://{addr}\r\nUser-Agent: {BROWSER_UA}\r\nCookie: {cookie}\r\nX-Coopad-Client: 1\r\nSec-Fetch-Site: same-origin\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    );
    let sess_resp = raw_http(addr, &sess_req).await;
    let (sess_headers, sess_body) = split_http_response(&sess_resp);
    assert!(sess_headers.starts_with("HTTP/1.1 200"));
    let box_ticket = sess_body.trim().to_string();

    // Box ticket must NOT work on `/ws/{box_id}` or `/pile/ws/{box_id}`.
    for bad_path in [format!("/ws/{box_id}"), format!("/pile/ws/{box_id}")] {
        let bad_ws_url = format!("ws://{addr}{bad_path}?t={box_ticket}");
        let mut bad_ws_req = bad_ws_url.into_client_request().unwrap();
        bad_ws_req.headers_mut().insert("User-Agent", BROWSER_UA.parse().unwrap());
        bad_ws_req.headers_mut().insert("Origin", format!("http://{addr}").parse().unwrap());
        bad_ws_req.headers_mut().insert("Cookie", cookie.parse().unwrap());
        let err = tokio_tungstenite::connect_async(bad_ws_req).await.unwrap_err();
        assert!(format!("{err:?}").contains("403"));
    }

    // Connect two clients to `/box/ws/{box_id}` and verify live relay + `boxes` table persistence.
    let connect_box_ws = |ticket: String, cookie: String| async move {
        let ws_url = format!("ws://{addr}/box/ws/{box_id}?t={ticket}");
        let mut req = ws_url.into_client_request().unwrap();
        req.headers_mut().insert("User-Agent", BROWSER_UA.parse().unwrap());
        req.headers_mut().insert("Origin", format!("http://{addr}").parse().unwrap());
        req.headers_mut().insert("Cookie", cookie.parse().unwrap());
        tokio_tungstenite::connect_async(req).await.expect("connect box ws")
    };

    let (mut ws_a, _) = connect_box_ws(box_ticket.clone(), cookie.clone()).await;
    let init_a = recv_bin(&mut ws_a).await;
    assert_eq!(init_a[0], MSG_STATE);
    assert_eq!(u64::from_be_bytes(init_a[1..9].try_into().unwrap()), 0);

    let (mut ws_b, _) = connect_box_ws(box_ticket, cookie).await;
    let _ = recv_bin(&mut ws_a).await; // PEERS
    let init_b = recv_bin(&mut ws_b).await;
    assert_eq!(init_b[0], MSG_STATE);

    let payload = vec![0x55u8; 72];
    ws_a.send(Message::Binary(make_save_frame(0, &payload).into()))
        .await
        .unwrap();
    let ack = recv_bin(&mut ws_a).await;
    assert_eq!(ack[0], MSG_ACK);
    let relay_b = recv_bin(&mut ws_b).await;
    assert_eq!(relay_b[0], MSG_STATE);
    assert_eq!(&relay_b[29..], payload.as_slice());

    let _ = ws_a.close(None).await;
    let _ = ws_b.close(None).await;

    // Must be stored in `boxes` table, NOT `pads` or `piles`.
    assert!(state.db.load_pad(box_id.to_string()).await.unwrap().is_none());
    assert!(state.db.load_pile(box_id.to_string()).await.unwrap().is_none());
    let rec = state.db.load_box(box_id.to_string()).await.unwrap().expect("box persisted");
    assert_eq!(rec.version, 1);
    assert_eq!(rec.ciphertext, payload);

    let stats = database_stats(&db_path).expect("stats with box");
    assert_eq!(stats.pad_count, 0);
    assert_eq!(stats.pile_count, 0);
    assert_eq!(stats.box_count, 1);
    assert_eq!(stats.box_total_ciphertext_bytes, 72);
    assert_eq!(stats.total_ciphertext_bytes, 72);

    let _ = std::fs::remove_file(&db_path);
    let _ = std::fs::remove_file(format!("{}-wal", db_path.display()));
    let _ = std::fs::remove_file(format!("{}-shm", db_path.display()));
}

#[tokio::test]
async fn security_hardening_ipv6_prefix_multi_xff_hsts_and_sha256_write_hash_migration() {
    use coopad::db::StoreTable;
    use coopad::hub::{normalize_ip_key, Hub};
    use sha1::{Digest, Sha1};

    // 1. IPv6 /64 prefix bucketing and IPv4-mapped IPv6 canonicalization.
    let v6_a: IpAddr = "2001:db8:abcd:1234::1".parse().unwrap();
    let v6_b: IpAddr = "2001:db8:abcd:1234:ffff:1111:2222:3333".parse().unwrap();
    let v6_other_subnet: IpAddr = "2001:db8:abcd:1235::1".parse().unwrap();
    assert_eq!(normalize_ip_key(v6_a), normalize_ip_key(v6_b));
    assert_ne!(normalize_ip_key(v6_a), normalize_ip_key(v6_other_subnet));

    let v4: IpAddr = "203.0.113.5".parse().unwrap();
    let v4_mapped: IpAddr = "::ffff:203.0.113.5".parse().unwrap();
    assert_eq!(normalize_ip_key(v4), normalize_ip_key(v4_mapped));

    let hub = Hub::new(1);
    assert!(hub.try_acquire_ip(v6_a));
    assert!(
        !hub.try_acquire_ip(v6_b),
        "second address in same IPv6 /64 subnet must share connection limit"
    );
    hub.release_ip(v6_b);
    assert!(hub.try_acquire_ip(v6_b));

    // 2. Multi-header X-Forwarded-For spoofing resistance: inspect final header line's rightmost IP.
    let proxy_peer: SocketAddr = "172.18.0.2:44300".parse().unwrap();
    let mut hdrs = HeaderMap::new();
    hdrs.append("x-forwarded-for", HeaderValue::from_static("198.51.100.99"));
    hdrs.append(
        "x-forwarded-for",
        HeaderValue::from_static("198.51.100.88, 203.0.113.77"),
    );
    assert_eq!(
        extract_client_ip(&hdrs, proxy_peer, true),
        "203.0.113.77".parse::<IpAddr>().unwrap(),
        "must ignore attacker-injected earlier X-Forwarded-For header lines"
    );

    // 3. HSTS + Secure cookie behind HTTPS reverse proxy, plus SVG CSP header.
    let db_path = temp_db_path("secharden");
    let db = Db::open(&db_path).expect("open db");
    let state = AppState::new(db.clone(), 4096, 10).with_trust_proxy(true);
    let app = build_router(state);
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(
            listener,
            app.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await
        .unwrap();
    });

    let https_nav = raw_http(
        addr,
        &format!(
            "GET / HTTP/1.1\r\nHost: coopad.net\r\nUser-Agent: {BROWSER_UA}\r\nAccept: text/html\r\nX-Forwarded-Proto: http\r\nX-Forwarded-Proto: https\r\nConnection: close\r\n\r\n"
        ),
    )
    .await;
    let (nav_hdrs, _) = split_http_response(&https_nav);
    let lower_hdrs = nav_hdrs.to_ascii_lowercase();
    assert!(lower_hdrs.contains("strict-transport-security: max-age=63072000; includesubdomains"));
    assert!(lower_hdrs.contains("; secure"), "HTTPS nav cookie must include Secure flag");

    let svg_resp = raw_http(
        addr,
        &format!(
            "GET /favicon.svg HTTP/1.1\r\nHost: coopad.net\r\nUser-Agent: {BROWSER_UA}\r\nSec-Fetch-Site: same-origin\r\nConnection: close\r\n\r\n"
        ),
    )
    .await;
    let (svg_hdrs, _) = split_http_response(&svg_resp);
    assert!(svg_hdrs
        .to_ascii_lowercase()
        .contains("content-security-policy: default-src 'none'"));

    // 4. Legacy 20-byte SHA-1 write_hash rows authenticate seamlessly and auto-upgrade to 32-byte SHA-256.
    let legacy_id = "LegacySha1Pad1234567".to_string();
    let token = [0x5Au8; 32];
    let wrong_token = [0xA5u8; 32];
    let legacy_sha1: [u8; 20] = Sha1::digest(token).into();
    {
        let raw_conn = rusqlite::Connection::open(&db_path).unwrap();
        raw_conn
            .execute(
                "INSERT INTO pads (id, version, ciphertext, created_at, updated_at, last_accessed_at, write_hash)
                 VALUES (?1, 1, ?2, 1700000000, 1700000000, 1700000000, ?3)",
                rusqlite::params![&legacy_id, vec![0x11u8; 36], legacy_sha1.as_slice()],
            )
            .unwrap();
    }

    // Wrong token is still rejected on legacy 20-byte SHA-1 row.
    let denied = db
        .save_record(StoreTable::Pads, legacy_id.clone(), 1, vec![0x22u8; 36], Some(wrong_token))
        .await
        .unwrap();
    assert_eq!(denied, SaveOutcome::Forbidden);

    // Correct token succeeds and transparently migrates stored write_hash from 20B SHA-1 to 32B SHA-256.
    let saved = db
        .save_record(StoreTable::Pads, legacy_id.clone(), 1, vec![0x33u8; 36], Some(token))
        .await
        .unwrap();
    assert!(matches!(saved, SaveOutcome::Saved { version: 2, .. }));
    {
        let raw_conn = rusqlite::Connection::open(&db_path).unwrap();
        let upgraded_wh: Vec<u8> = raw_conn
            .query_row(
                "SELECT write_hash FROM pads WHERE id = ?1",
                [&legacy_id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(upgraded_wh.len(), 32, "write_hash must upgrade in-place to 32-byte SHA-256");
    }

    // Subsequent saves verify against the upgraded 32-byte SHA-256 write_hash.
    let saved_again = db
        .save_record(StoreTable::Pads, legacy_id.clone(), 2, vec![0x44u8; 36], Some(token))
        .await
        .unwrap();
    assert!(matches!(saved_again, SaveOutcome::Saved { version: 3, .. }));

    drop(db);
    let _ = std::fs::remove_file(&db_path);
    let _ = std::fs::remove_file(format!("{}-wal", db_path.display()));
    let _ = std::fs::remove_file(format!("{}-shm", db_path.display()));
}



