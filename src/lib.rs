pub mod db;
pub mod hub;

use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, Path, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use bytes::{BufMut, Bytes, BytesMut};
use tokio::sync::broadcast;

use crate::db::{Db, SaveOutcome};
use crate::hub::{BroadcastMsg, ConnectionGuard, Hub};

pub const MSG_STATE: u8 = 0x01;
pub const MSG_PEERS: u8 = 0x02;
pub const MSG_ACK: u8 = 0x03;
pub const MSG_ERROR: u8 = 0x04;
pub const MSG_CONFLICT: u8 = 0x05;

/// Minimum valid AES-256-GCM payload: 12-byte IV + 16-byte authentication tag.
pub const MIN_CIPHERTEXT_BYTES: usize = 28;
pub const DEFAULT_MAX_PAD_BYTES: usize = 256 * 1024;
pub const DEFAULT_MAX_CONNS_PER_IP: usize = 20;

const INDEX_HTML: &str = include_str!("../static/index.html");
const STYLE_CSS: &str = include_str!("../static/style.css");
const DIAGRAMS_JS: &str = include_str!("../static/diagrams.js");
const APP_JS: &str = include_str!("../static/app.js");
const FAVICON_SVG: &str = include_str!("../static/favicon.svg");
const MANIFEST_JSON: &str = include_str!("../static/manifest.webmanifest");
const ROBOTS_TXT: &str = "User-agent: *\nDisallow: /\n";
const CSP_HEADER: &str = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:; img-src 'self' data:; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

#[derive(Clone)]
pub struct AppState {
    pub db: Db,
    pub hub: Arc<Hub>,
    pub max_pad_bytes: usize,
    pub max_saves_per_sec: f64,
}

impl AppState {
    pub fn new(db: Db, max_pad_bytes: usize, max_conns_per_ip: usize) -> Self {
        Self {
            db,
            hub: Arc::new(Hub::new(max_conns_per_ip)),
            max_pad_bytes,
            max_saves_per_sec: 20.0,
        }
    }
}

pub fn build_router(state: AppState) -> Router {
    Router::new()
        .route("/", get(serve_index))
        .route("/health", get(health))
        .route("/robots.txt", get(serve_robots))
        .route("/style.css", get(serve_style_css))
        .route("/diagrams.js", get(serve_diagrams_js))
        .route("/app.js", get(serve_app_js))
        .route("/favicon.svg", get(serve_favicon_svg))
        .route("/favicon.ico", get(serve_favicon))
        .route("/manifest.webmanifest", get(serve_manifest))
        .route("/ws/{pad_id}", get(ws_handler))
        .route("/{pad_id}", get(serve_pad))
        .with_state(state)
}

/// Strict base64url pad ID validation: 16..=32 ASCII `[A-Za-z0-9_-]`.
pub fn is_valid_pad_id(id: &str) -> bool {
    let len = id.len();
    (16..=32).contains(&len)
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn encode_state(
    version: u64,
    peers: u32,
    created_at: u64,
    updated_at: u64,
    ciphertext: &[u8],
) -> Bytes {
    let mut buf = BytesMut::with_capacity(1 + 8 + 4 + 8 + 8 + ciphertext.len());
    buf.put_u8(MSG_STATE);
    buf.put_u64(version);
    buf.put_u32(peers);
    buf.put_u64(created_at);
    buf.put_u64(updated_at);
    buf.put_slice(ciphertext);
    buf.freeze()
}

pub fn encode_peers(peers: u32) -> Bytes {
    let mut buf = BytesMut::with_capacity(5);
    buf.put_u8(MSG_PEERS);
    buf.put_u32(peers);
    buf.freeze()
}

pub fn encode_ack(version: u64, created_at: u64, updated_at: u64) -> Bytes {
    let mut buf = BytesMut::with_capacity(1 + 8 + 8 + 8);
    buf.put_u8(MSG_ACK);
    buf.put_u64(version);
    buf.put_u64(created_at);
    buf.put_u64(updated_at);
    buf.freeze()
}

pub fn encode_error(msg: &str) -> Bytes {
    let mut buf = BytesMut::with_capacity(1 + msg.len());
    buf.put_u8(MSG_ERROR);
    buf.put_slice(msg.as_bytes());
    buf.freeze()
}

pub fn encode_conflict(
    version: u64,
    peers: u32,
    created_at: u64,
    updated_at: u64,
    ciphertext: &[u8],
) -> Bytes {
    let mut buf = BytesMut::with_capacity(1 + 8 + 4 + 8 + 8 + ciphertext.len());
    buf.put_u8(MSG_CONFLICT);
    buf.put_u64(version);
    buf.put_u32(peers);
    buf.put_u64(created_at);
    buf.put_u64(updated_at);
    buf.put_slice(ciphertext);
    buf.freeze()
}

async fn health() -> &'static str {
    "ok"
}

async fn serve_robots() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
        ROBOTS_TXT,
    )
}

async fn serve_manifest() -> impl IntoResponse {
    (
        [
            (header::CONTENT_TYPE, "application/manifest+json; charset=utf-8"),
            (header::CACHE_CONTROL, "no-cache"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        MANIFEST_JSON,
    )
}

async fn serve_style_css() -> impl IntoResponse {
    (
        [
            (header::CONTENT_TYPE, "text/css; charset=utf-8"),
            (header::CACHE_CONTROL, "no-cache"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        STYLE_CSS,
    )
}

async fn serve_diagrams_js() -> impl IntoResponse {
    (
        [
            (header::CONTENT_TYPE, "application/javascript; charset=utf-8"),
            (header::CACHE_CONTROL, "no-cache"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        DIAGRAMS_JS,
    )
}

async fn serve_app_js() -> impl IntoResponse {
    (
        [
            (header::CONTENT_TYPE, "application/javascript; charset=utf-8"),
            (header::CACHE_CONTROL, "no-cache"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        APP_JS,
    )
}

async fn serve_favicon_svg() -> impl IntoResponse {
    (
        [
            (header::CONTENT_TYPE, "image/svg+xml; charset=utf-8"),
            (header::CACHE_CONTROL, "public, max-age=86400"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        FAVICON_SVG,
    )
}

async fn serve_favicon() -> StatusCode {
    StatusCode::NO_CONTENT
}

fn html_response(is_pad: bool) -> Response {
    let body = if is_pad {
        INDEX_HTML
            .replace("<meta property=\"og:site_name\" content=\"coopad\">\n", "")
            .replace("<meta property=\"og:title\" content=\"coopad\">\n", "")
            .replace("<title>coopad</title>\n", "")
    } else {
        INDEX_HTML.to_owned()
    };
    (
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
            (header::REFERRER_POLICY, "no-referrer"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::X_FRAME_OPTIONS, "DENY"),
            (header::CONTENT_SECURITY_POLICY, CSP_HEADER),
            (
                header::HeaderName::from_static("x-robots-tag"),
                "noindex, nofollow, noarchive",
            ),
        ],
        body,
    )
        .into_response()
}

async fn serve_index() -> Response {
    html_response(false)
}

async fn serve_pad(Path(pad_id): Path<String>) -> Response {
    if !is_valid_pad_id(&pad_id) {
        return StatusCode::NOT_FOUND.into_response();
    }
    html_response(true)
}

fn extract_client_ip(headers: &HeaderMap, addr: SocketAddr) -> IpAddr {
    // Behind a single trusted reverse proxy, the rightmost X-Forwarded-For entry
    // is the direct peer address appended by the proxy.
    if let Some(xff) = headers.get("x-forwarded-for").and_then(|v| v.to_str().ok()) {
        if let Some(ip) = xff
            .rsplit(',')
            .map(str::trim)
            .find_map(|s| s.parse::<IpAddr>().ok())
        {
            return ip;
        }
    }
    addr.ip()
}

async fn ws_handler(
    ws: WebSocketUpgrade,
    Path(pad_id): Path<String>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    State(state): State<AppState>,
) -> Response {
    if !is_valid_pad_id(&pad_id) {
        return (StatusCode::BAD_REQUEST, "invalid pad id").into_response();
    }

    let client_ip = extract_client_ip(&headers, addr);
    if !state.hub.try_acquire_ip(client_ip) {
        return (StatusCode::TOO_MANY_REQUESTS, "too many connections").into_response();
    }

    let guard = ConnectionGuard::new(Arc::clone(&state.hub), client_ip);
    let max_frame = state.max_pad_bytes.saturating_add(1024);

    ws.max_message_size(max_frame)
        .max_frame_size(max_frame)
        .on_upgrade(move |socket| handle_socket(socket, pad_id, state, guard))
}

struct TokenBucket {
    tokens: f64,
    capacity: f64,
    refill_per_sec: f64,
    last: Instant,
}

impl TokenBucket {
    fn new(rate_per_sec: f64, burst: f64) -> Self {
        Self {
            tokens: burst,
            capacity: burst,
            refill_per_sec: rate_per_sec,
            last: Instant::now(),
        }
    }

    fn allow(&mut self) -> bool {
        let now = Instant::now();
        let elapsed = now.duration_since(self.last).as_secs_f64();
        self.last = now;
        self.tokens = (self.tokens + elapsed * self.refill_per_sec).min(self.capacity);
        if self.tokens >= 1.0 {
            self.tokens -= 1.0;
            true
        } else {
            false
        }
    }
}

async fn handle_socket(
    mut socket: WebSocket,
    pad_id: String,
    state: AppState,
    mut guard: ConnectionGuard,
) {
    let client_id = state.hub.next_client_id();
    let (room, peers) = guard.attach_room(pad_id.clone());
    if peers > 1 {
        room.broadcast(BroadcastMsg::Peers { peers });
    }
    let mut rx = room.subscribe();

    // Send initial encrypted snapshot (or version 0 + empty payload for a brand-new pad).
    let (init_version, init_created, init_updated, init_ciphertext) =
        match state.db.load_pad(pad_id.clone()).await {
            Ok(Some(rec)) => (rec.version, rec.created_at, rec.updated_at, rec.ciphertext),
            Ok(None) => (0, 0, 0, Vec::new()),
            Err(err) => {
                eprintln!("db load error for {pad_id}: {err}");
                let _ = socket
                    .send(Message::Binary(encode_error("storage read failed")))
                    .await;
                return;
            }
        };

    let init_frame = encode_state(
        init_version,
        room.peer_count(),
        init_created,
        init_updated,
        &init_ciphertext,
    );
    if socket.send(Message::Binary(init_frame)).await.is_err() {
        return;
    }

    let mut bucket = TokenBucket::new(state.max_saves_per_sec, state.max_saves_per_sec * 1.5);
    let mut ping_interval = tokio::time::interval(Duration::from_secs(30));
    ping_interval.tick().await; // consume immediate tick

    loop {
        tokio::select! {
            _ = ping_interval.tick() => {
                if socket.send(Message::Ping(Bytes::new())).await.is_err() {
                    break;
                }
            }
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(Message::Binary(data))) => {
                        if data.len() < 9 || data[0] != MSG_STATE {
                            let _ = socket.send(Message::Binary(encode_error("invalid message"))).await;
                            continue;
                        }
                        let expected_version =
                            u64::from_be_bytes(data[1..9].try_into().expect("8-byte version"));
                        let ciphertext = data.slice(9..);
                        if ciphertext.len() < MIN_CIPHERTEXT_BYTES {
                            let _ = socket.send(Message::Binary(encode_error("ciphertext too short"))).await;
                            continue;
                        }
                        if ciphertext.len() > state.max_pad_bytes {
                            let _ = socket.send(Message::Binary(encode_error("note exceeds size limit"))).await;
                            continue;
                        }
                        if !bucket.allow() {
                            let _ = socket.send(Message::Binary(encode_error("rate limit exceeded"))).await;
                            continue;
                        }

                        match state
                            .db
                            .save_pad(pad_id.clone(), expected_version, ciphertext.to_vec())
                            .await
                        {
                            Ok(SaveOutcome::Saved {
                                version,
                                created_at,
                                updated_at,
                            }) => {
                                if socket
                                    .send(Message::Binary(encode_ack(version, created_at, updated_at)))
                                    .await
                                    .is_err()
                                {
                                    break;
                                }
                                room.broadcast(BroadcastMsg::Update {
                                    sender_id: client_id,
                                    version,
                                    peers: room.peer_count(),
                                    created_at,
                                    updated_at,
                                    ciphertext,
                                });
                            }
                            Ok(SaveOutcome::Conflict {
                                current_version,
                                created_at,
                                updated_at,
                                ciphertext: current_ct,
                            }) => {
                                let frame = encode_conflict(
                                    current_version,
                                    room.peer_count(),
                                    created_at,
                                    updated_at,
                                    &current_ct,
                                );
                                if socket.send(Message::Binary(frame)).await.is_err() {
                                    break;
                                }
                            }
                            Err(err) => {
                                eprintln!("db save error for {pad_id}: {err}");
                                let _ = socket.send(Message::Binary(encode_error("storage write failed"))).await;
                            }
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Ok(_)) => {}
                    Some(Err(_)) => break,
                }
            }
            bcast = rx.recv() => {
                match bcast {
                    Ok(BroadcastMsg::Update {
                        sender_id,
                        version,
                        peers,
                        created_at,
                        updated_at,
                        ciphertext,
                    }) => {
                        if sender_id != client_id {
                            let frame =
                                encode_state(version, peers, created_at, updated_at, &ciphertext);
                            if socket.send(Message::Binary(frame)).await.is_err() {
                                break;
                            }
                        }
                    }
                    Ok(BroadcastMsg::Peers { peers }) => {
                        if socket.send(Message::Binary(encode_peers(peers))).await.is_err() {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        if let Ok(Some(rec)) = state.db.load_pad(pad_id.clone()).await {
                            let frame = encode_state(
                                rec.version,
                                room.peer_count(),
                                rec.created_at,
                                rec.updated_at,
                                &rec.ciphertext,
                            );
                            if socket.send(Message::Binary(frame)).await.is_err() {
                                break;
                            }
                        }
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        }
    }
}
