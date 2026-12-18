use std::time::{SystemTime, UNIX_EPOCH};

use axum::http::{header, HeaderMap};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use sha1::{Digest, Sha1};

pub const NAV_COOKIE_NAME: &str = "coopad_nav";
pub const NAV_COOKIE_MAX_AGE_SECS: u64 = 30 * 24 * 60 * 60;
pub const WS_TICKET_TTL_SECS: u64 = 60;

/// Substrings that identify crawlers, AI scrapers, link-preview bots, headless/automation
/// tools, and non-browser HTTP libraries.
const BLOCKED_UA_SUBSTRINGS: &[&str] = &[
    "http://",
    "https://",
    "compatible;",
    "headless",
    "phantomjs",
    "puppeteer",
    "playwright",
    "selenium",
    "webdriver",
    "cypress",
    "electron/",
    "slimerjs",
    "nightmare",
    "jsdom",
    "zombie",
    "spider",
    "crawl",
    "slurp",
    "scrape",
    "archiver",
    "validator",
    "curl",
    "wget",
    "python",
    "aiohttp",
    "httpx",
    "urllib",
    "go-http",
    "java/",
    "okhttp",
    "apache-httpclient",
    "axios",
    "node-fetch",
    "undici",
    "deno",
    "bun/",
    "libwww",
    "ruby",
    "perl",
    "php/",
    "postman",
    "insomnia",
    "httpie",
    "restsharp",
    "reqwest",
    "hyper/",
    "tungstenite",
    "googlebot",
    "adsbot",
    "mediapartners-google",
    "apis-google",
    "google-inspectiontool",
    "googleother",
    "bingbot",
    "bingpreview",
    "msnbot",
    "adidxbot",
    "yandex",
    "baiduspider",
    "duckduck",
    "sogou",
    "exabot",
    "ahrefs",
    "semrush",
    "mj12bot",
    "dotbot",
    "rogerbot",
    "petalbot",
    "bytespider",
    "gptbot",
    "chatgpt",
    "oai-searchbot",
    "claudebot",
    "claude-web",
    "anthropic",
    "ccbot",
    "perplexity",
    "cohere-ai",
    "omgili",
    "applebot",
    "facebookexternalhit",
    "facebookcatalog",
    "meta-externalagent",
    "meta-externalfetcher",
    "twitterbot",
    "discordbot",
    "telegrambot",
    "slackbot",
    "slack-imgproxy",
    "linkedinbot",
    "pinterest",
    "redditbot",
    "embedly",
    "vkshare",
    "skypeuripreview",
    "microsoftpreview",
    "microsoft-teams",
    "whatsapp/",
    "bitlybot",
    "uptimerobot",
    "pingdom",
    "statuscake",
    "datadog",
    "newrelic",
];

/// Substrings identifying messaging/social link-preview unfurlers that receive
/// a minimal static Open Graph metadata response (without cookies or app access).
const LINK_PREVIEW_UA_SUBSTRINGS: &[&str] = &[
    "discordbot",
    "skypeuripreview",
    "microsoftpreview",
    "microsoft-teams",
    "whatsapp/",
    "slackbot-linkexpanding",
    "telegrambot",
    "facebookexternalhit",
    "meta-externalfetcher",
    "twitterbot",
    "linkedinbot",
    "viber",
];

/// Returns `true` if the request comes from a recognized messaging/social link-preview
/// unfurler (Discord, Microsoft Teams, WhatsApp, Signal, Slack, Telegram, iMessage, etc.).
pub fn is_link_preview_bot(headers: &HeaderMap) -> bool {
    let Some(ua) = headers.get(header::USER_AGENT).and_then(|v| v.to_str().ok()) else {
        return false;
    };
    let ua = ua.trim();
    if ua.is_empty() || ua.len() > 512 {
        return false;
    }
    let lower = ua.to_ascii_lowercase();
    LINK_PREVIEW_UA_SUBSTRINGS
        .iter()
        .any(|pat| lower.contains(pat))
}

pub fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn hmac_sha1(key: &[u8; 32], chunks: &[&[u8]]) -> [u8; 20] {
    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5cu8; 64];
    for i in 0..32 {
        ipad[i] ^= key[i];
        opad[i] ^= key[i];
    }

    let mut inner = Sha1::new();
    inner.update(ipad);
    for chunk in chunks {
        inner.update(chunk);
    }
    let inner_hash = inner.finalize();

    let mut outer = Sha1::new();
    outer.update(opad);
    outer.update(inner_hash);
    outer.finalize().into()
}

fn ua_fingerprint(ua: &str, secret: &[u8; 32]) -> [u8; 8] {
    let mac = hmac_sha1(secret, &[b"ua|", ua.as_bytes()]);
    let mut out = [0u8; 8];
    out.copy_from_slice(&mac[..8]);
    out
}

/// Returns the trimmed `User-Agent` if it looks like a real interactive web browser
/// and does not match any crawler, scraper, headless framework, or CLI client signature.
pub fn human_browser_ua(headers: &HeaderMap) -> Option<&str> {
    let ua = headers.get(header::USER_AGENT)?.to_str().ok()?.trim();
    if !(32..=512).contains(&ua.len()) {
        return None;
    }
    if !ua.starts_with("Mozilla/5.0 (") {
        return None;
    }
    if !ua.contains("AppleWebKit/") && !ua.contains("Gecko/") {
        return None;
    }

    let lower = ua.to_ascii_lowercase();
    if BLOCKED_UA_SUBSTRINGS.iter().any(|pat| lower.contains(pat)) {
        return None;
    }

    // Catch generic `*bot` tokens (e.g. `foobot/1.0`) without blocking Android `CUBOT` phones.
    for token in lower.split(|c: char| !c.is_ascii_alphanumeric()) {
        if token.ends_with("bot") && token != "cubot" {
            return None;
        }
    }

    Some(ua)
}

fn header_str<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name)?.to_str().ok().map(str::trim)
}

/// Validates top-level HTML document navigation (`GET /` and `GET /{pad_id}`).
pub fn validate_document_navigation(headers: &HeaderMap) -> Option<&str> {
    let ua = human_browser_ua(headers)?;

    let accept = headers.get(header::ACCEPT)?.to_str().ok()?;
    if !accept.contains("text/html") && !accept.contains("application/xhtml+xml") {
        return None;
    }

    if let Some(mode) = header_str(headers, "sec-fetch-mode") {
        if mode != "navigate" {
            return None;
        }
    }
    if let Some(dest) = header_str(headers, "sec-fetch-dest") {
        if dest != "document" {
            return None;
        }
    }
    if headers.contains_key("x-requested-with") {
        return None;
    }

    Some(ua)
}

/// Validates subresource requests (`/app.js`, `/diagrams.js`, `/style.css`, `/favicon.svg`, `/manifest.webmanifest`).
pub fn validate_static_asset(headers: &HeaderMap) -> bool {
    if human_browser_ua(headers).is_none() {
        return false;
    }
    if let Some(site) = header_str(headers, "sec-fetch-site") {
        if site != "same-origin" && site != "none" {
            return false;
        }
    }
    true
}

/// Checks that `Origin` is present and matches `Host` (`http://<host>` or `https://<host>`).
pub fn origin_matches_host(headers: &HeaderMap) -> bool {
    let Some(origin) = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok()).map(str::trim) else {
        return false;
    };
    let Some(host) = headers.get(header::HOST).and_then(|v| v.to_str().ok()).map(str::trim) else {
        return false;
    };
    if host.is_empty() {
        return false;
    }
    let rest = if let Some(r) = origin.strip_prefix("https://") {
        r
    } else if let Some(r) = origin.strip_prefix("http://") {
        r
    } else {
        return false;
    };
    rest.eq_ignore_ascii_case(host)
}

pub fn is_https_request(headers: &HeaderMap, trust_proxy: bool) -> bool {
    if trust_proxy {
        if let Some(proto) = header_str(headers, "x-forwarded-proto") {
            if proto
                .rsplit(',')
                .next()
                .map(str::trim)
                .is_some_and(|p| p.eq_ignore_ascii_case("https"))
            {
                return true;
            }
        }
    }
    headers
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|o| o.trim().starts_with("https://"))
}

pub fn build_nav_set_cookie(ua: &str, secret: &[u8; 32], now: u64, secure: bool) -> String {
    let fp = ua_fingerprint(ua, secret);
    let ts_bytes = now.to_be_bytes();
    let mac = hmac_sha1(secret, &[b"nav|", &ts_bytes, &fp]);
    let sig = URL_SAFE_NO_PAD.encode(mac);
    let secure_attr = if secure { "; Secure" } else { "" };
    format!(
        "{NAV_COOKIE_NAME}={now}.{sig}; Path=/; Max-Age={NAV_COOKIE_MAX_AGE_SECS}; HttpOnly; SameSite=Strict{secure_attr}"
    )
}

fn extract_cookie<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    for val in headers.get_all(header::COOKIE) {
        let Ok(s) = val.to_str() else { continue };
        for part in s.split(';') {
            let trimmed = part.trim();
            if let Some(rest) = trimmed.strip_prefix(name) {
                if let Some(v) = rest.strip_prefix('=') {
                    return Some(v);
                }
            }
        }
    }
    None
}

pub fn verify_nav_cookie(headers: &HeaderMap, ua: &str, secret: &[u8; 32], now: u64) -> bool {
    let Some(raw) = extract_cookie(headers, NAV_COOKIE_NAME) else {
        return false;
    };
    let Some((ts_str, sig_str)) = raw.split_once('.') else {
        return false;
    };
    let Ok(issued) = ts_str.parse::<u64>() else {
        return false;
    };
    if issued > now.saturating_add(60) || now.saturating_sub(issued) > NAV_COOKIE_MAX_AGE_SECS {
        return false;
    }
    let Ok(sig_bytes) = URL_SAFE_NO_PAD.decode(sig_str) else {
        return false;
    };
    let fp = ua_fingerprint(ua, secret);
    let expected = hmac_sha1(secret, &[b"nav|", &issued.to_be_bytes(), &fp]);
    ct_eq(&sig_bytes, &expected)
}

pub fn mint_ws_ticket(pad_id: &str, ua: &str, secret: &[u8; 32], now: u64) -> String {
    let exp = now.saturating_add(WS_TICKET_TTL_SECS);
    let fp = ua_fingerprint(ua, secret);
    let mac = hmac_sha1(
        secret,
        &[b"ws|", &exp.to_be_bytes(), pad_id.as_bytes(), b"|", &fp],
    );
    let sig = URL_SAFE_NO_PAD.encode(mac);
    format!("{exp}.{sig}")
}

pub fn verify_ws_ticket(
    ticket: &str,
    pad_id: &str,
    ua: &str,
    secret: &[u8; 32],
    now: u64,
) -> bool {
    let Some((exp_str, sig_str)) = ticket.split_once('.') else {
        return false;
    };
    let Ok(exp) = exp_str.parse::<u64>() else {
        return false;
    };
    if now > exp || exp > now.saturating_add(WS_TICKET_TTL_SECS + 60) {
        return false;
    }
    let Ok(sig_bytes) = URL_SAFE_NO_PAD.decode(sig_str) else {
        return false;
    };
    let fp = ua_fingerprint(ua, secret);
    let expected = hmac_sha1(
        secret,
        &[b"ws|", &exp.to_be_bytes(), pad_id.as_bytes(), b"|", &fp],
    );
    ct_eq(&sig_bytes, &expected)
}

/// Validates `POST /session/{pad_id}` handshake initiated by `app.js` inside a browser.
pub fn validate_session_handshake<'a>(
    headers: &'a HeaderMap,
    secret: &[u8; 32],
    now: u64,
) -> Option<&'a str> {
    let ua = human_browser_ua(headers)?;
    if !origin_matches_host(headers) {
        return None;
    }
    if header_str(headers, "x-coopad-client") != Some("1") {
        return None;
    }
    if let Some(site) = header_str(headers, "sec-fetch-site") {
        if site != "same-origin" {
            return None;
        }
    }
    if !verify_nav_cookie(headers, ua, secret, now) {
        return None;
    }
    Some(ua)
}

/// Validates `GET /ws/{pad_id}?t=<ticket>` WebSocket upgrade from a verified browser session.
pub fn validate_ws_handshake(
    headers: &HeaderMap,
    pad_id: &str,
    ticket: &str,
    secret: &[u8; 32],
    now: u64,
) -> bool {
    let Some(ua) = human_browser_ua(headers) else {
        return false;
    };
    if !origin_matches_host(headers) {
        return false;
    }
    if let Some(site) = header_str(headers, "sec-fetch-site") {
        if site != "same-origin" {
            return false;
        }
    }
    if let Some(mode) = header_str(headers, "sec-fetch-mode") {
        if mode != "websocket" {
            return false;
        }
    }
    if !verify_nav_cookie(headers, ua, secret, now) {
        return false;
    }
    verify_ws_ticket(ticket, pad_id, ua, secret, now)
}
