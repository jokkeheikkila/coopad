use std::time::{SystemTime, UNIX_EPOCH};

use axum::http::{header, HeaderMap};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;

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

pub fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

const K256: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

fn sha256_compress(state: &mut [u32; 8], block: &[u8; 64]) {
    let mut w = [0u32; 64];
    for (i, word) in w.iter_mut().take(16).enumerate() {
        let off = i * 4;
        *word = u32::from_be_bytes([block[off], block[off + 1], block[off + 2], block[off + 3]]);
    }
    for i in 16..64 {
        let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
        let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16]
            .wrapping_add(s0)
            .wrapping_add(w[i - 7])
            .wrapping_add(s1);
    }

    let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = *state;
    for i in 0..64 {
        let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
        let ch = (e & f) ^ ((!e) & g);
        let temp1 = h
            .wrapping_add(s1)
            .wrapping_add(ch)
            .wrapping_add(K256[i])
            .wrapping_add(w[i]);
        let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
        let maj = (a & b) ^ (a & c) ^ (b & c);
        let temp2 = s0.wrapping_add(maj);

        h = g;
        g = f;
        f = e;
        e = d.wrapping_add(temp1);
        d = c;
        c = b;
        b = a;
        a = temp1.wrapping_add(temp2);
    }

    state[0] = state[0].wrapping_add(a);
    state[1] = state[1].wrapping_add(b);
    state[2] = state[2].wrapping_add(c);
    state[3] = state[3].wrapping_add(d);
    state[4] = state[4].wrapping_add(e);
    state[5] = state[5].wrapping_add(f);
    state[6] = state[6].wrapping_add(g);
    state[7] = state[7].wrapping_add(h);
}

/// FIPS 180-4 SHA-256 over a sequence of byte slices (zero external crate dependencies).
pub fn sha256_chunks(chunks: &[&[u8]]) -> [u8; 32] {
    let mut state: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];
    let mut buf = [0u8; 64];
    let mut buf_len = 0usize;
    let mut total_len = 0u64;

    for chunk in chunks {
        total_len = total_len.saturating_add(chunk.len() as u64);
        let mut slice = *chunk;
        if buf_len > 0 && buf_len + slice.len() >= 64 {
            let take = 64 - buf_len;
            buf[buf_len..64].copy_from_slice(&slice[..take]);
            sha256_compress(&mut state, &buf);
            buf_len = 0;
            slice = &slice[take..];
        }
        while slice.len() >= 64 {
            let block: &[u8; 64] = slice[..64].try_into().expect("64-byte block");
            sha256_compress(&mut state, block);
            slice = &slice[64..];
        }
        if !slice.is_empty() {
            buf[buf_len..buf_len + slice.len()].copy_from_slice(slice);
            buf_len += slice.len();
        }
    }

    buf[buf_len] = 0x80;
    buf_len += 1;
    if buf_len > 56 {
        buf[buf_len..64].fill(0);
        sha256_compress(&mut state, &buf);
        buf_len = 0;
    }
    buf[buf_len..56].fill(0);
    buf[56..64].copy_from_slice(&(total_len * 8).to_be_bytes());
    sha256_compress(&mut state, &buf);

    let mut out = [0u8; 32];
    for (i, word) in state.iter().enumerate() {
        out[i * 4..(i + 1) * 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

pub fn sha256(data: &[u8]) -> [u8; 32] {
    sha256_chunks(&[data])
}

pub fn hmac_sha256(key: &[u8; 32], chunks: &[&[u8]]) -> [u8; 32] {
    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5cu8; 64];
    for i in 0..32 {
        ipad[i] ^= key[i];
        opad[i] ^= key[i];
    }

    let mut inner_chunks = Vec::with_capacity(1 + chunks.len());
    inner_chunks.push(ipad.as_slice());
    inner_chunks.extend_from_slice(chunks);
    let inner_hash = sha256_chunks(&inner_chunks);

    sha256_chunks(&[&opad, &inner_hash])
}

fn ua_fingerprint(ua: &str, secret: &[u8; 32]) -> [u8; 16] {
    let mac = hmac_sha256(secret, &[b"ua|", ua.as_bytes()]);
    let mut out = [0u8; 16];
    out.copy_from_slice(&mac[..16]);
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
        if let Some(proto_val) = headers.get_all("x-forwarded-proto").iter().next_back() {
            if let Ok(proto) = proto_val.to_str() {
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
    }
    headers
        .get(header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|o| o.trim().starts_with("https://"))
}

pub fn build_nav_set_cookie(ua: &str, secret: &[u8; 32], now: u64, secure: bool) -> String {
    let fp = ua_fingerprint(ua, secret);
    let ts_bytes = now.to_be_bytes();
    let mac = hmac_sha256(secret, &[b"nav|", &ts_bytes, &fp]);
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
    let expected = hmac_sha256(secret, &[b"nav|", &issued.to_be_bytes(), &fp]);
    ct_eq(&sig_bytes, &expected)
}

pub fn mint_ws_ticket(pad_id: &str, ua: &str, secret: &[u8; 32], now: u64) -> String {
    let exp = now.saturating_add(WS_TICKET_TTL_SECS);
    let fp = ua_fingerprint(ua, secret);
    let mac = hmac_sha256(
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
    let expected = hmac_sha256(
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

#[cfg(test)]
mod tests {
    use super::{hmac_sha256, sha256, sha256_chunks};

    fn hex_to_32(hex: &str) -> [u8; 32] {
        assert_eq!(hex.len(), 64);
        let mut out = [0u8; 32];
        for i in 0..32 {
            out[i] = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).unwrap();
        }
        out
    }

    #[test]
    fn sha256_matches_fips_180_4_vectors() {
        assert_eq!(
            sha256(b""),
            hex_to_32("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
        );
        assert_eq!(
            sha256(b"abc"),
            hex_to_32("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        );
        assert_eq!(
            sha256_chunks(&[b"abcdbcdecdefdefgefghfghighij", b"hijkijkljklmklmnlmnomnopnopq"]),
            hex_to_32("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1")
        );
    }

    #[test]
    fn hmac_sha256_matches_rfc_4231_vector() {
        // RFC 4231 Test Case 1 (20-byte key 0x0b zero-padded to 64 bytes in HMAC == 32-byte key with trailing zeros)
        let mut key = [0u8; 32];
        key[..20].fill(0x0b);
        assert_eq!(
            hmac_sha256(&key, &[b"Hi ", b"There"]),
            hex_to_32("b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7")
        );
    }
}
