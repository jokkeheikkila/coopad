pub mod db;
pub mod guard;
pub mod hub;

use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, Path, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use bytes::{BufMut, Bytes, BytesMut};
use tokio::sync::broadcast;

use crate::db::{Db, DbError, SaveOutcome, StoreTable};
use crate::guard::{
    build_nav_set_cookie, is_https_request, is_link_preview_bot, mint_ws_ticket, unix_now,
    validate_document_navigation, validate_session_handshake, validate_static_asset,
    validate_ws_handshake,
};
use crate::hub::{BroadcastMsg, ConnectionGuard, Hub, TokenBucket};

pub const MSG_STATE: u8 = 0x01;
pub const MSG_PEERS: u8 = 0x02;
pub const MSG_ACK: u8 = 0x03;
pub const MSG_ERROR: u8 = 0x04;
pub const MSG_CONFLICT: u8 = 0x05;
pub const MSG_STATE_AUTH: u8 = 0x06;
pub const WRITE_TOKEN_BYTES: usize = 32;

/// Minimum valid AES-256-GCM payload: 12-byte IV + 16-byte authentication tag.
pub const MIN_CIPHERTEXT_BYTES: usize = 28;
pub const DEFAULT_MAX_PAD_BYTES: usize = 256 * 1024;
pub const DEFAULT_MAX_CONNS_PER_IP: usize = 20;

const INDEX_HTML: &str = include_str!("../static/index.html");
const BOX_HTML: &str = include_str!("../static/box.html");
const STYLE_CSS: &str = include_str!("../static/style.css");
const LOCK_JS: &str = include_str!("../static/lock.js");
const ASCII_JS: &str = include_str!("../static/ascii.js");
const DIAGRAMS_JS: &str = include_str!("../static/diagrams.js");
const MERMAID_JS: &str = include_str!("../static/mermaid.js");
const MERMAID_VENDOR_JS_GZ: &[u8] = include_bytes!("../static/mermaid.min.js.gz");
const MARKDOWN_JS: &str = include_str!("../static/markdown.js");
const PDF_JS: &str = include_str!("../static/pdf.js");
const APP_JS: &str = include_str!("../static/app.js");
const PILE_JS: &str = include_str!("../static/pile.js");
const BOX_JS: &str = include_str!("../static/box.js");
const FAVICON_SVG: &str = include_str!("../static/favicon.svg");
const PILE_FAVICON_SVG: &str = include_str!("../static/pile-favicon.svg");
const BOX_FAVICON_SVG: &str = include_str!("../static/box-favicon.svg");
const MANIFEST_JSON: &str = include_str!("../static/manifest.webmanifest");
const ROBOTS_TXT: &str = "\
User-agent: SkypeUriPreview\nAllow: /\n\n\
User-agent: *\nDisallow: /\n\n\
User-agent: GPTBot\nDisallow: /\n\n\
User-agent: ChatGPT-User\nDisallow: /\n\n\
User-agent: OAI-SearchBot\nDisallow: /\n\n\
User-agent: ClaudeBot\nDisallow: /\n\n\
User-agent: CCBot\nDisallow: /\n\n\
User-agent: Google-Extended\nDisallow: /\n\n\
User-agent: Bytespider\nDisallow: /\n";
const X_ROBOTS_ALL: &str = "noindex, nofollow, noarchive, nosnippet, noimageindex";
const PREVIEW_INDEX_HTML: &str = "\
<!DOCTYPE html>\n\
<html lang=\"en\">\n\
<head>\n\
<meta charset=\"utf-8\">\n\
<meta name=\"robots\" content=\"noindex, nofollow, noarchive\">\n\
<meta name=\"description\" content=\"Secure co-op pad for writing.\">\n\
<meta property=\"og:type\" content=\"website\">\n\
<meta property=\"og:site_name\" content=\"coopad\">\n\
<meta property=\"og:title\" content=\"coopad\">\n\
<meta property=\"og:description\" content=\"Secure co-op pad for writing.\">\n\
<meta name=\"theme-color\" content=\"#f2eee7\">\n\
<title>coopad</title>\n\
</head>\n\
<body></body>\n\
</html>\n";
const PREVIEW_PAD_HTML: &str = "\
<!DOCTYPE html>\n\
<html lang=\"en\">\n\
<head>\n\
<meta charset=\"utf-8\">\n\
<meta name=\"robots\" content=\"noindex, nofollow, noarchive\">\n\
<meta name=\"description\" content=\"Secure co-op pad for writing.\">\n\
<meta property=\"og:type\" content=\"website\">\n\
<meta property=\"og:description\" content=\"Secure co-op pad for writing.\">\n\
<meta name=\"theme-color\" content=\"#f2eee7\">\n\
</head>\n\
<body></body>\n\
</html>\n";
const PERMISSIONS_POLICY: &str =
    "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()";
const CSP_HEADER: &str = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const SVG_CSP_HEADER: &str = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
const HSTS_HEADER: &str = "max-age=63072000; includeSubDomains";

static PAD_HTML: OnceLock<String> = OnceLock::new();
static PILE_INDEX_HTML: OnceLock<String> = OnceLock::new();
static PILE_ITEM_HTML: OnceLock<String> = OnceLock::new();
static BOX_ITEM_HTML: OnceLock<String> = OnceLock::new();

fn pad_html() -> &'static str {
    PAD_HTML.get_or_init(|| {
        INDEX_HTML
            .lines()
            .filter(|line| {
                let t = line.trim();
                t != "<meta property=\"og:site_name\" content=\"coopad\">"
                    && t != "<meta property=\"og:title\" content=\"coopad\">"
                    && t != "<title>coopad</title>"
            })
            .collect::<Vec<_>>()
            .join("\n")
            + "\n"
    })
}

fn pile_html(is_pile_item: bool) -> &'static str {
    if is_pile_item {
        PILE_ITEM_HTML.get_or_init(|| {
            pad_html()
                .replace(
                    "<link rel=\"icon\" type=\"image/svg+xml\" href=\"/favicon.svg\">",
                    "<link rel=\"icon\" type=\"image/svg+xml\" href=\"/pile-favicon.svg\">",
                )
                .replace(
                    "<script defer src=\"/app.js\"></script>",
                    "<script defer src=\"/app.js\"></script>\n<script defer src=\"/pile.js\"></script>",
                )
        })
    } else {
        PILE_INDEX_HTML.get_or_init(|| {
            INDEX_HTML
                .replace(
                    "<link rel=\"icon\" type=\"image/svg+xml\" href=\"/favicon.svg\">",
                    "<link rel=\"icon\" type=\"image/svg+xml\" href=\"/pile-favicon.svg\">",
                )
                .replace("<title>coopad</title>", "<title>coopad/pile</title>")
                .replace(
                    "<script defer src=\"/app.js\"></script>",
                    "<script defer src=\"/app.js\"></script>\n<script defer src=\"/pile.js\"></script>",
                )
        })
    }
}

fn box_html(is_box_item: bool) -> &'static str {
    if is_box_item {
        BOX_ITEM_HTML.get_or_init(|| {
            BOX_HTML
                .lines()
                .filter(|line| {
                    let t = line.trim();
                    t != "<meta property=\"og:site_name\" content=\"coopad\">"
                        && t != "<meta property=\"og:title\" content=\"coopad/box\">"
                        && t != "<title>coopad/box</title>"
                })
                .collect::<Vec<_>>()
                .join("\n")
                + "\n"
        })
    } else {
        BOX_HTML
    }
}

#[derive(Clone)]
pub struct AppState {
    pub db: Db,
    pub hub: Arc<Hub>,
    pub max_pad_bytes: usize,
    pub max_saves_per_sec: f64,
    pub trust_proxy: bool,
}

impl AppState {
    pub fn new(db: Db, max_pad_bytes: usize, max_conns_per_ip: usize) -> Self {
        Self {
            db,
            hub: Arc::new(Hub::new(max_conns_per_ip)),
            max_pad_bytes,
            max_saves_per_sec: 20.0,
            trust_proxy: false,
        }
    }

    pub fn with_trust_proxy(mut self, trust_proxy: bool) -> Self {
        self.trust_proxy = trust_proxy;
        self
    }
}

pub fn build_router(state: AppState) -> Router {
    Router::new()
        .route("/", get(serve_index))
        .route("/pile", get(serve_pile_index))
        .route("/pile/", get(serve_pile_index))
        .route("/pile/session/{pile_id}", post(create_pile_session))
        .route("/pile/ws/{pile_id}", get(ws_pile_handler))
        .route("/pile/{pile_id}", get(serve_pile))
        .route("/box", get(serve_box_index))
        .route("/box/", get(serve_box_index))
        .route("/box/session/{box_id}", post(create_box_session))
        .route("/box/ws/{box_id}", get(ws_box_handler))
        .route("/box/{box_id}", get(serve_box))
        .route("/health", get(health))
        .route("/robots.txt", get(serve_robots))
        .route("/style.css", get(serve_style_css))
        .route("/lock.js", get(serve_lock_js))
        .route("/ascii.js", get(serve_ascii_js))
        .route("/diagrams.js", get(serve_diagrams_js))
        .route("/mermaid.js", get(serve_mermaid_js))
        .route("/mermaid.min.js", get(serve_mermaid_vendor_js))
        .route("/markdown.js", get(serve_markdown_js))
        .route("/pdf.js", get(serve_pdf_js))
        .route("/app.js", get(serve_app_js))
        .route("/pile.js", get(serve_pile_js))
        .route("/box.js", get(serve_box_js))
        .route("/favicon.svg", get(serve_favicon_svg))
        .route("/pile-favicon.svg", get(serve_pile_favicon_svg))
        .route("/box-favicon.svg", get(serve_box_favicon_svg))
        .route("/favicon.ico", get(serve_favicon))
        .route("/manifest.webmanifest", get(serve_manifest))
        .route("/session/{pad_id}", post(create_session))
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

fn forbidden_response() -> Response {
    (
        StatusCode::FORBIDDEN,
        [
            (header::CONTENT_TYPE, "text/plain; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::HeaderName::from_static("x-robots-tag"), X_ROBOTS_ALL),
        ],
        "browser access required",
    )
        .into_response()
}

async fn health() -> &'static str {
    "ok"
}

async fn serve_robots() -> impl IntoResponse {
    (
        [
            (header::CONTENT_TYPE, "text/plain; charset=utf-8"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::HeaderName::from_static("x-robots-tag"), X_ROBOTS_ALL),
        ],
        ROBOTS_TXT,
    )
}

fn asset_response(headers: &HeaderMap, content_type: &'static str, cache: &'static str, body: &'static str) -> Response {
    if !validate_static_asset(headers) {
        return forbidden_response();
    }
    let mut resp = (
        [
            (header::CONTENT_TYPE, content_type),
            (header::CACHE_CONTROL, cache),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::HeaderName::from_static("x-robots-tag"), X_ROBOTS_ALL),
        ],
        body,
    )
        .into_response();
    if content_type.starts_with("image/svg+xml") {
        resp.headers_mut().insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static(SVG_CSP_HEADER),
        );
    }
    resp
}

async fn serve_manifest(headers: HeaderMap) -> Response {
    asset_response(
        &headers,
        "application/manifest+json; charset=utf-8",
        "no-cache",
        MANIFEST_JSON,
    )
}

async fn serve_style_css(headers: HeaderMap) -> Response {
    asset_response(&headers, "text/css; charset=utf-8", "no-cache", STYLE_CSS)
}

async fn serve_lock_js(headers: HeaderMap) -> Response {
    asset_response(
        &headers,
        "application/javascript; charset=utf-8",
        "no-cache",
        LOCK_JS,
    )
}

async fn serve_ascii_js(headers: HeaderMap) -> Response {
    asset_response(
        &headers,
        "application/javascript; charset=utf-8",
        "no-cache",
        ASCII_JS,
    )
}

async fn serve_diagrams_js(headers: HeaderMap) -> Response {
    asset_response(
        &headers,
        "application/javascript; charset=utf-8",
        "no-cache",
        DIAGRAMS_JS,
    )
}

async fn serve_mermaid_js(headers: HeaderMap) -> Response {
    asset_response(
        &headers,
        "application/javascript; charset=utf-8",
        "no-cache",
        MERMAID_JS,
    )
}

async fn serve_mermaid_vendor_js(headers: HeaderMap) -> Response {
    if !validate_static_asset(&headers) {
        return forbidden_response();
    }
    (
        [
            (header::CONTENT_TYPE, "application/javascript; charset=utf-8"),
            (header::CONTENT_ENCODING, "gzip"),
            (header::VARY, "Accept-Encoding"),
            (header::CACHE_CONTROL, "public, max-age=31536000, immutable"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::HeaderName::from_static("x-robots-tag"), X_ROBOTS_ALL),
        ],
        MERMAID_VENDOR_JS_GZ,
    )
        .into_response()
}

async fn serve_markdown_js(headers: HeaderMap) -> Response {
    asset_response(
        &headers,
        "application/javascript; charset=utf-8",
        "no-cache",
        MARKDOWN_JS,
    )
}

async fn serve_pdf_js(headers: HeaderMap) -> Response {
    asset_response(
        &headers,
        "application/javascript; charset=utf-8",
        "no-cache",
        PDF_JS,
    )
}

async fn serve_app_js(headers: HeaderMap) -> Response {
    asset_response(
        &headers,
        "application/javascript; charset=utf-8",
        "no-cache",
        APP_JS,
    )
}

async fn serve_pile_js(headers: HeaderMap) -> Response {
    asset_response(
        &headers,
        "application/javascript; charset=utf-8",
        "no-cache",
        PILE_JS,
    )
}

async fn serve_box_js(headers: HeaderMap) -> Response {
    asset_response(
        &headers,
        "application/javascript; charset=utf-8",
        "no-cache",
        BOX_JS,
    )
}

async fn serve_favicon_svg(headers: HeaderMap) -> Response {
    asset_response(
        &headers,
        "image/svg+xml; charset=utf-8",
        "public, max-age=86400",
        FAVICON_SVG,
    )
}

async fn serve_pile_favicon_svg(headers: HeaderMap) -> Response {
    asset_response(
        &headers,
        "image/svg+xml; charset=utf-8",
        "public, max-age=86400",
        PILE_FAVICON_SVG,
    )
}

async fn serve_box_favicon_svg(headers: HeaderMap) -> Response {
    asset_response(
        &headers,
        "image/svg+xml; charset=utf-8",
        "public, max-age=86400",
        BOX_FAVICON_SVG,
    )
}

async fn serve_favicon(headers: HeaderMap) -> Response {
    if !validate_static_asset(&headers) {
        return forbidden_response();
    }
    StatusCode::NO_CONTENT.into_response()
}

fn preview_html_response(is_pad: bool) -> Response {
    let body = if is_pad {
        PREVIEW_PAD_HTML
    } else {
        PREVIEW_INDEX_HTML
    };
    (
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
            (header::REFERRER_POLICY, "no-referrer"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::X_FRAME_OPTIONS, "DENY"),
            (
                header::HeaderName::from_static("x-robots-tag"),
                "noindex, nofollow, noarchive",
            ),
        ],
        body,
    )
        .into_response()
}

fn html_response(headers: &HeaderMap, state: &AppState, is_pad: bool, body: &'static str) -> Response {
    if is_link_preview_bot(headers) {
        return preview_html_response(is_pad);
    }
    let Some(ua) = validate_document_navigation(headers) else {
        return forbidden_response();
    };
    let secure = is_https_request(headers, state.trust_proxy);
    let cookie = build_nav_set_cookie(ua, state.db.session_secret(), unix_now(), secure);

    let mut resp = (
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
            (header::REFERRER_POLICY, "no-referrer"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::X_FRAME_OPTIONS, "DENY"),
            (header::CONTENT_SECURITY_POLICY, CSP_HEADER),
            (
                header::HeaderName::from_static("permissions-policy"),
                PERMISSIONS_POLICY,
            ),
            (header::HeaderName::from_static("x-robots-tag"), X_ROBOTS_ALL),
        ],
        body,
    )
        .into_response();

    if secure {
        resp.headers_mut().insert(
            header::STRICT_TRANSPORT_SECURITY,
            HeaderValue::from_static(HSTS_HEADER),
        );
    }
    if let Ok(val) = HeaderValue::from_str(&cookie) {
        resp.headers_mut().insert(header::SET_COOKIE, val);
    }
    resp
}

async fn serve_index(headers: HeaderMap, State(state): State<AppState>) -> Response {
    html_response(&headers, &state, false, INDEX_HTML)
}

async fn serve_pad(
    Path(pad_id): Path<String>,
    headers: HeaderMap,
    State(state): State<AppState>,
) -> Response {
    if !is_valid_pad_id(&pad_id) {
        return StatusCode::NOT_FOUND.into_response();
    }
    html_response(&headers, &state, true, pad_html())
}

async fn serve_pile_index(headers: HeaderMap, State(state): State<AppState>) -> Response {
    html_response(&headers, &state, false, pile_html(false))
}

async fn serve_pile(
    Path(pile_id): Path<String>,
    headers: HeaderMap,
    State(state): State<AppState>,
) -> Response {
    if !is_valid_pad_id(&pile_id) {
        return StatusCode::NOT_FOUND.into_response();
    }
    html_response(&headers, &state, true, pile_html(true))
}

async fn serve_box_index(headers: HeaderMap, State(state): State<AppState>) -> Response {
    html_response(&headers, &state, false, box_html(false))
}

async fn serve_box(
    Path(box_id): Path<String>,
    headers: HeaderMap,
    State(state): State<AppState>,
) -> Response {
    if !is_valid_pad_id(&box_id) {
        return StatusCode::NOT_FOUND.into_response();
    }
    html_response(&headers, &state, true, box_html(true))
}

pub fn extract_client_ip(headers: &HeaderMap, addr: SocketAddr, trust_proxy: bool) -> IpAddr {
    if trust_proxy {
        // Behind a single trusted reverse proxy, inspect the final X-Forwarded-For header line
        // and its rightmost comma-separated entry (appended by the proxy). Slice raw bytes from
        // the last comma so malformed UTF-8 in attacker-controlled prefixes cannot force a
        // fallback to the proxy container's own IP.
        if let Some(xff) = headers.get_all("x-forwarded-for").iter().next_back() {
            if let Some(last_part) = xff.as_bytes().rsplit(|&b| b == b',').next() {
                if let Ok(s) = std::str::from_utf8(last_part) {
                    if let Ok(ip) = s.trim().parse::<IpAddr>() {
                        return ip;
                    }
                }
            }
        }
    }
    addr.ip()
}

async fn create_session(
    Path(pad_id): Path<String>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    State(state): State<AppState>,
) -> Response {
    create_scoped_session(&pad_id, &pad_id, addr, &headers, &state)
}

async fn create_pile_session(
    Path(pile_id): Path<String>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    State(state): State<AppState>,
) -> Response {
    let scope = format!("pile:{pile_id}");
    create_scoped_session(&pile_id, &scope, addr, &headers, &state)
}

async fn create_box_session(
    Path(box_id): Path<String>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    State(state): State<AppState>,
) -> Response {
    let scope = format!("box:{box_id}");
    create_scoped_session(&box_id, &scope, addr, &headers, &state)
}

fn create_scoped_session(
    id: &str,
    ticket_scope: &str,
    addr: SocketAddr,
    headers: &HeaderMap,
    state: &AppState,
) -> Response {
    if !is_valid_pad_id(id) {
        return (StatusCode::BAD_REQUEST, "invalid id").into_response();
    }
    let now = unix_now();
    let Some(ua) = validate_session_handshake(headers, state.db.session_secret(), now) else {
        return forbidden_response();
    };
    let client_ip = extract_client_ip(headers, addr, state.trust_proxy);
    if !state.hub.allow_ip_session(client_ip) {
        return (StatusCode::TOO_MANY_REQUESTS, "rate limit exceeded").into_response();
    }

    let ticket = mint_ws_ticket(ticket_scope, ua, state.db.session_secret(), now);
    let secure = is_https_request(headers, state.trust_proxy);
    let cookie = build_nav_set_cookie(ua, state.db.session_secret(), now, secure);

    let mut resp = (
        [
            (header::CONTENT_TYPE, "text/plain; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::HeaderName::from_static("x-robots-tag"), X_ROBOTS_ALL),
        ],
        ticket,
    )
        .into_response();

    if secure {
        resp.headers_mut().insert(
            header::STRICT_TRANSPORT_SECURITY,
            HeaderValue::from_static(HSTS_HEADER),
        );
    }
    if let Ok(val) = HeaderValue::from_str(&cookie) {
        resp.headers_mut().insert(header::SET_COOKIE, val);
    }
    resp
}

fn extract_ticket_param(uri: &Uri) -> Option<&str> {
    let q = uri.query()?;
    q.split('&').find_map(|pair| pair.strip_prefix("t="))
}

async fn ws_handler(
    ws: WebSocketUpgrade,
    Path(pad_id): Path<String>,
    uri: Uri,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    State(state): State<AppState>,
) -> Response {
    ws_scoped_handler(ws, StoreTable::Pads, pad_id.clone(), pad_id, uri, addr, headers, state)
}

async fn ws_pile_handler(
    ws: WebSocketUpgrade,
    Path(pile_id): Path<String>,
    uri: Uri,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    State(state): State<AppState>,
) -> Response {
    let scope = format!("pile:{pile_id}");
    ws_scoped_handler(ws, StoreTable::Piles, pile_id, scope, uri, addr, headers, state)
}

async fn ws_box_handler(
    ws: WebSocketUpgrade,
    Path(box_id): Path<String>,
    uri: Uri,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    State(state): State<AppState>,
) -> Response {
    let scope = format!("box:{box_id}");
    ws_scoped_handler(ws, StoreTable::Boxes, box_id, scope, uri, addr, headers, state)
}

#[allow(clippy::too_many_arguments)]
fn ws_scoped_handler(
    ws: WebSocketUpgrade,
    table: StoreTable,
    record_id: String,
    scope: String,
    uri: Uri,
    addr: SocketAddr,
    headers: HeaderMap,
    state: AppState,
) -> Response {
    if !is_valid_pad_id(&record_id) {
        return (StatusCode::BAD_REQUEST, "invalid id").into_response();
    }

    let Some(ticket) = extract_ticket_param(&uri) else {
        return forbidden_response();
    };
    if !validate_ws_handshake(
        &headers,
        &scope,
        ticket,
        state.db.session_secret(),
        unix_now(),
    ) {
        return forbidden_response();
    }

    let client_ip = extract_client_ip(&headers, addr, state.trust_proxy);
    if !state.hub.try_acquire_ip(client_ip) {
        return (StatusCode::TOO_MANY_REQUESTS, "too many connections").into_response();
    }

    let guard = ConnectionGuard::new(Arc::clone(&state.hub), client_ip);
    let max_frame = state.max_pad_bytes.saturating_add(1024);

    ws.max_message_size(max_frame)
        .max_frame_size(max_frame)
        .on_upgrade(move |socket| handle_socket(socket, table, record_id, scope, client_ip, state, guard))
}

async fn handle_socket(
    mut socket: WebSocket,
    table: StoreTable,
    record_id: String,
    room_key: String,
    client_ip: IpAddr,
    state: AppState,
    mut guard: ConnectionGuard,
) {
    let client_id = state.hub.next_client_id();
    let (room, peers) = guard.attach_room(room_key);
    if peers > 1 {
        room.broadcast(BroadcastMsg::Peers { peers });
    }
    let mut rx = room.subscribe();

    // Send initial encrypted snapshot (or version 0 + empty payload for a brand-new record).
    let (init_version, init_created, init_updated, init_ciphertext) =
        match state.db.load_record(table, record_id.clone()).await {
            Ok(Some(rec)) => (rec.version, rec.created_at, rec.updated_at, rec.ciphertext),
            Ok(None) => (0, 0, 0, Vec::new()),
            Err(err) => {
                eprintln!("db load error for {record_id}: {err}");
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
                        let (expected_version, write_token, ciphertext) = if data.len() >= 9 && data[0] == MSG_STATE {
                            let ver = u64::from_be_bytes(data[1..9].try_into().expect("8-byte version"));
                            (ver, None, data.slice(9..))
                        } else if data.len() >= 9 + WRITE_TOKEN_BYTES && data[0] == MSG_STATE_AUTH {
                            let ver = u64::from_be_bytes(data[1..9].try_into().expect("8-byte version"));
                            let mut tok = [0u8; WRITE_TOKEN_BYTES];
                            tok.copy_from_slice(&data[9..9 + WRITE_TOKEN_BYTES]);
                            (ver, Some(tok), data.slice(9 + WRITE_TOKEN_BYTES..))
                        } else {
                            let _ = socket.send(Message::Binary(encode_error("invalid message"))).await;
                            continue;
                        };
                        if ciphertext.len() < MIN_CIPHERTEXT_BYTES {
                            let _ = socket.send(Message::Binary(encode_error("ciphertext too short"))).await;
                            continue;
                        }
                        if ciphertext.len() > state.max_pad_bytes {
                            let _ = socket.send(Message::Binary(encode_error("note exceeds size limit"))).await;
                            continue;
                        }
                        if !bucket.allow() || !state.hub.allow_ip_save(client_ip) {
                            let _ = socket.send(Message::Binary(encode_error("rate limit exceeded"))).await;
                            continue;
                        }
                        if expected_version == 0 && !state.hub.allow_ip_create(client_ip) {
                            let _ = socket.send(Message::Binary(encode_error("new pad rate limit exceeded"))).await;
                            continue;
                        }

                        match state
                            .db
                            .save_record(
                                table,
                                record_id.clone(),
                                expected_version,
                                ciphertext.to_vec(),
                                write_token,
                            )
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
                            Ok(SaveOutcome::Forbidden) => {
                                let _ = socket
                                    .send(Message::Binary(encode_error("read-only: write access denied")))
                                    .await;
                            }
                            Err(DbError::StorageFull) => {
                                eprintln!("db storage full on save for {record_id}");
                                let _ = socket.send(Message::Binary(encode_error("server storage capacity reached"))).await;
                            }
                            Err(err) => {
                                eprintln!("db save error for {record_id}: {err}");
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
                        if let Ok(Some(rec)) = state.db.load_record(table, record_id.clone()).await {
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
