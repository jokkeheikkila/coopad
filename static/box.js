(() => {
  "use strict";

  const MSG_STATE = 0x01;
  const MSG_PEERS = 0x02;
  const MSG_ACK = 0x03;
  const MSG_ERROR = 0x04;
  const MSG_CONFLICT = 0x05;
  const MSG_STATE_AUTH = 0x06;
  const DEBOUNCE_MS = 120;
  const MAX_PILE_NAME_LEN = 50;
  const MAX_TAG_LEN = 30;
  const MAX_TAGS_PER_PILE = 20;
  const REMOVE_HOLD_MS = 900;
  const MIN_PASSPHRASE_LEN = 20;
  const LOCK_KDF = "pbkdf2-sha256";
  const LOCK_ITER = 600000;
  const THEME_KEY = "coopad-theme";
  const SPLIT_PCT_KEY = "coopad_box_split";
  const DEFAULT_SPLIT_PCT = 50;
  const MIN_SPLIT_PCT = 20;
  const MAX_SPLIT_PCT = 80;

  const enc = new TextEncoder();
  const dec = new TextDecoder();

  function toB64Url(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function fromB64Url(str) {
    const norm = str.replace(/-/g, "+").replace(/_/g, "/");
    const pad = norm.length % 4 ? "=".repeat(4 - (norm.length % 4)) : "";
    const bin = atob(norm + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function randomB64Url(numBytes) {
    const buf = new Uint8Array(numBytes);
    crypto.getRandomValues(buf);
    return toB64Url(buf);
  }

  function isValidId(id) {
    return typeof id === "string" && /^[A-Za-z0-9_-]{16,32}$/.test(id);
  }

  function isValidRawKeyB64(keyB64) {
    if (typeof keyB64 !== "string" || !/^[A-Za-z0-9_-]{43,44}$/.test(keyB64)) {
      return false;
    }
    try {
      return fromB64Url(keyB64).length === 32;
    } catch (_) {
      return false;
    }
  }

  function isValidPileKeyB64(keyStr) {
    if (typeof keyStr !== "string") return false;
    if (keyStr.startsWith("e.") || keyStr.startsWith("r.")) {
      return isValidRawKeyB64(keyStr.slice(2));
    }
    return isValidRawKeyB64(keyStr);
  }

  async function sha256Labeled(label, rawBytes) {
    const prefix = enc.encode(label);
    const data = new Uint8Array(prefix.length + rawBytes.length);
    data.set(prefix, 0);
    data.set(rawBytes, prefix.length);
    return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  }

  async function derivePileReadKeyB64(pileKeyStr) {
    if (typeof pileKeyStr !== "string") return "";
    if (pileKeyStr.startsWith("e.")) {
      const seedBytes = fromB64Url(pileKeyStr.slice(2));
      if (seedBytes.length !== 32) return "";
      const readKeyBytes = await sha256Labeled("coopad:pile-read:", seedBytes);
      return "r." + toB64Url(readKeyBytes);
    }
    if (pileKeyStr.startsWith("r.") && isValidRawKeyB64(pileKeyStr.slice(2))) {
      return pileKeyStr;
    }
    // Legacy raw pile keys have no server-enforced read-only key; never leak them to view-only boxes.
    return "";
  }

  async function deriveBoxKeys(keyStr) {
    if (typeof keyStr !== "string" || !keyStr) throw new Error("missing key");
    if (keyStr.startsWith("e.")) {
      const seedBytes = fromB64Url(keyStr.slice(2));
      if (seedBytes.length !== 32) throw new Error("wrong key length");
      const readKeyBytes = await sha256Labeled("coopad:box-read:", seedBytes);
      const editKeyBytes = await sha256Labeled("coopad:box-edit:", seedBytes);
      const tokenBytes = await sha256Labeled("coopad:box-write:", seedBytes);
      const readKey = await crypto.subtle.importKey(
        "raw",
        readKeyBytes,
        { name: "AES-GCM" },
        false,
        ["encrypt", "decrypt"]
      );
      const editKey = await crypto.subtle.importKey(
        "raw",
        editKeyBytes,
        { name: "AES-GCM" },
        false,
        ["encrypt", "decrypt"]
      );
      return {
        readKey,
        editKey,
        readKeyB64: toB64Url(readKeyBytes),
        writeToken: tokenBytes,
        readOnly: false,
        canShareReadOnly: true,
      };
    }
    if (keyStr.startsWith("r.")) {
      const rawKey = keyStr.slice(2);
      const readKeyBytes = fromB64Url(rawKey);
      if (readKeyBytes.length !== 32) throw new Error("wrong key length");
      const readKey = await crypto.subtle.importKey(
        "raw",
        readKeyBytes,
        { name: "AES-GCM" },
        false,
        ["decrypt"]
      );
      return {
        readKey,
        editKey: null,
        readKeyB64: rawKey,
        writeToken: null,
        readOnly: true,
        canShareReadOnly: false,
      };
    }
    const keyBytes = fromB64Url(keyStr);
    if (keyBytes.length !== 32) throw new Error("wrong key length");
    const readKey = await crypto.subtle.importKey(
      "raw",
      keyBytes,
      { name: "AES-GCM" },
      false,
      ["encrypt", "decrypt"]
    );
    return {
      readKey,
      editKey: null,
      readKeyB64: "",
      writeToken: null,
      readOnly: false,
      canShareReadOnly: false,
    };
  }

  function parsePileUrl(raw) {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;

    let pathPart = "";
    let hashPart = "";
    if (/^https?:\/\//i.test(trimmed)) {
      try {
        const u = new URL(trimmed);
        pathPart = u.pathname.replace(/^\/+|\/+$/g, "");
        hashPart = u.hash.startsWith("#") ? u.hash.slice(1).trim() : "";
      } catch (_) {
        return null;
      }
    } else {
      const idx = trimmed.indexOf("#");
      if (idx === -1) return null;
      pathPart = trimmed.slice(0, idx).replace(/^\/+|\/+$/g, "");
      hashPart = trimmed.slice(idx + 1).trim();
    }

    if (!pathPart.startsWith("pile/")) return null;
    const id = pathPart.slice("pile/".length);
    if (!isValidId(id) || !isValidPileKeyB64(hashPart)) return null;
    return { id, k: hashPart };
  }

  function normalizeTag(raw) {
    if (typeof raw !== "string") return "";
    return raw.trim().replace(/\s+/g, " ").slice(0, MAX_TAG_LEN);
  }

  function sanitizeTags(rawTags) {
    if (!Array.isArray(rawTags)) return [];
    const seen = new Set();
    const out = [];
    for (const t of rawTags) {
      const clean = normalizeTag(t);
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(clean);
      if (out.length >= MAX_TAGS_PER_PILE) break;
    }
    return out;
  }

  function parseTagsInput(raw) {
    if (typeof raw !== "string") return [];
    return sanitizeTags(raw.split(","));
  }

  function sanitizeBox(obj) {
    const rawPiles = obj && Array.isArray(obj.piles) ? obj.piles : [];
    const seen = new Set();
    const piles = [];
    for (const item of rawPiles) {
      if (!item || typeof item !== "object") continue;
      if (!isValidId(item.id) || !isValidPileKeyB64(item.k)) continue;
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      const n = typeof item.n === "string" ? item.n.trim().slice(0, MAX_PILE_NAME_LEN) : "";
      const tags = sanitizeTags(item.tags);
      const a = Boolean(item.a);
      piles.push({ id: item.id, k: item.k, n, tags, a });
    }
    return { piles };
  }

  function cloneBox(box) {
    return {
      piles: box.piles.map((p) => ({
        id: p.id,
        k: p.k,
        n: p.n,
        tags: p.tags.slice(),
        a: Boolean(p.a),
      })),
    };
  }

  function reorderPiles(piles, fromId, toId, after) {
    if (!Array.isArray(piles) || !fromId || !toId || fromId === toId) return null;
    const fromIdx = piles.findIndex((p) => p.id === fromId);
    const toIdx = piles.findIndex((p) => p.id === toId);
    if (fromIdx === -1 || toIdx === -1) return null;
    const next = piles.slice();
    const [moved] = next.splice(fromIdx, 1);
    let insertIdx = next.findIndex((p) => p.id === toId);
    if (insertIdx === -1) return null;
    if (after) insertIdx += 1;
    if (insertIdx === fromIdx) return null;
    next.splice(insertIdx, 0, moved);
    return next;
  }

  function mergeTagsThreeWay(baseTags, localTags, remoteTags) {
    const bSet = new Set(baseTags.map((t) => t.toLowerCase()));
    const lSet = new Set(localTags.map((t) => t.toLowerCase()));
    const out = [];
    const seen = new Set();

    for (const rt of remoteTags) {
      const k = rt.toLowerCase();
      if (bSet.has(k) && !lSet.has(k)) continue;
      if (!seen.has(k)) {
        seen.add(k);
        out.push(rt);
      }
    }
    for (const lt of localTags) {
      const k = lt.toLowerCase();
      if (!bSet.has(k) && !seen.has(k)) {
        seen.add(k);
        out.push(lt);
      }
    }
    return sanitizeTags(out);
  }

  function mergeBoxThreeWay(base, local, remote) {
    const b = sanitizeBox(base);
    const l = sanitizeBox(local);
    const r = sanitizeBox(remote);

    const baseMap = new Map(b.piles.map((p) => [p.id, p]));
    const localMap = new Map(l.piles.map((p) => [p.id, p]));
    const remoteMap = new Map(r.piles.map((p) => [p.id, p]));

    const surviving = new Set();
    for (const bp of b.piles) {
      if (localMap.has(bp.id) && remoteMap.has(bp.id)) {
        surviving.add(bp.id);
      }
    }
    const baseOrder = b.piles.filter((p) => surviving.has(p.id)).map((p) => p.id);
    const localOrder = l.piles.filter((p) => surviving.has(p.id)).map((p) => p.id);
    const remoteOrder = r.piles.filter((p) => surviving.has(p.id)).map((p) => p.id);
    const localReordered = localOrder.some((id, i) => id !== baseOrder[i]);
    const remoteReordered = remoteOrder.some((id, i) => id !== baseOrder[i]);

    const mergeItem = (id) => {
      const bp = baseMap.get(id);
      const lp = localMap.get(id);
      const rp = remoteMap.get(id);
      const n = lp && (!bp || lp.n !== bp.n) ? lp.n : rp.n;
      const a = lp && (!bp || lp.a !== bp.a) ? lp.a : rp.a;
      const tags = lp
        ? mergeTagsThreeWay(bp ? bp.tags : [], lp.tags, rp.tags)
        : rp.tags.slice();
      return { id: rp.id, k: rp.k, n, tags, a };
    };

    const merged = [];
    const seen = new Set();

    for (const lp of l.piles) {
      if (!baseMap.has(lp.id) && !remoteMap.has(lp.id)) {
        merged.push({
          id: lp.id,
          k: lp.k,
          n: lp.n,
          tags: lp.tags.slice(),
          a: lp.a,
        });
        seen.add(lp.id);
      }
    }

    if (localReordered && !remoteReordered) {
      for (const id of localOrder) {
        if (seen.has(id)) continue;
        merged.push(mergeItem(id));
        seen.add(id);
      }
    }

    for (const rp of r.piles) {
      if (seen.has(rp.id)) continue;
      const bp = baseMap.get(rp.id);
      const lp = localMap.get(rp.id);
      if (bp && !lp) continue;
      merged.push(mergeItem(rp.id));
      seen.add(rp.id);
    }

    return { piles: merged };
  }

  function renameTagInBox(box, oldTag, newTag) {
    const oldKey = normalizeTag(oldTag).toLowerCase();
    const cleanNew = normalizeTag(newTag);
    if (!oldKey || !cleanNew) return null;
    let changed = false;
    const next = cloneBox(box);
    for (const p of next.piles) {
      const replaced = p.tags.map((t) => {
        if (t.toLowerCase() === oldKey) {
          if (t !== cleanNew) changed = true;
          return cleanNew;
        }
        return t;
      });
      const deduped = sanitizeTags(replaced);
      if (deduped.length !== p.tags.length) changed = true;
      p.tags = deduped;
    }
    return changed ? next : null;
  }

  function deleteTagFromBox(box, targetTag) {
    const key = normalizeTag(targetTag).toLowerCase();
    if (!key) return null;
    let changed = false;
    const next = cloneBox(box);
    for (const p of next.piles) {
      const filtered = p.tags.filter((t) => t.toLowerCase() !== key);
      if (filtered.length !== p.tags.length) {
        p.tags = filtered;
        changed = true;
      }
    }
    return changed ? next : null;
  }

  async function derivePassphraseKey(passphrase, saltBytes, iter) {
    const baseKey = await crypto.subtle.importKey(
      "raw",
      enc.encode(passphrase),
      "PBKDF2",
      false,
      ["deriveKey"]
    );
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", salt: saltBytes, iterations: iter, hash: "SHA-256" },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
  }

  function extractLockMeta(obj) {
    const m = obj && obj.lock && typeof obj.lock === "object" ? obj.lock : null;
    if (
      m &&
      m.kdf === LOCK_KDF &&
      typeof m.salt === "string" &&
      typeof m.iv === "string" &&
      typeof m.ct === "string" &&
      Number.isInteger(m.iter) &&
      m.iter >= 100000 &&
      m.iter <= 5000000
    ) {
      return m;
    }
    return null;
  }

  async function encryptBoxPayload(box, key, boxId, activeLock = null, editKey = null) {
    const iv = new Uint8Array(12);
    crypto.getRandomValues(iv);
    const clean = sanitizeBox(box);
    let body;
    if (editKey) {
      const viewPiles = [];
      const editKeys = {};
      for (const p of clean.piles) {
        const rk = await derivePileReadKeyB64(p.k);
        viewPiles.push({ id: p.id, rk, n: p.n, tags: p.tags, a: p.a });
        if (!p.k.startsWith("r.")) {
          editKeys[p.id] = p.k;
        }
      }
      const editIv = new Uint8Array(12);
      crypto.getRandomValues(editIv);
      const editCt = new Uint8Array(
        await crypto.subtle.encrypt(
          { name: "AES-GCM", iv: editIv, additionalData: enc.encode("box-edit|" + boxId) },
          editKey,
          enc.encode(JSON.stringify({ keys: editKeys }))
        )
      );
      body = {
        v: 2,
        piles: viewPiles,
        editBox: { iv: toB64Url(editIv), ct: toB64Url(editCt) },
      };
    } else {
      body = { v: 1, piles: clean.piles };
    }
    let env = body;
    if (activeLock && activeLock.key && activeLock.saltB64) {
      const innerIv = new Uint8Array(12);
      crypto.getRandomValues(innerIv);
      const innerCt = new Uint8Array(
        await crypto.subtle.encrypt(
          { name: "AES-GCM", iv: innerIv, additionalData: enc.encode("box-lock|" + boxId) },
          activeLock.key,
          enc.encode(JSON.stringify(body))
        )
      );
      env = {
        lock: {
          kdf: LOCK_KDF,
          iter: activeLock.iter,
          salt: activeLock.saltB64,
          iv: toB64Url(innerIv),
          ct: toB64Url(innerCt),
        },
      };
    }
    const payload = enc.encode(JSON.stringify(env));
    const ct = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: enc.encode("box|" + boxId) },
        key,
        payload
      )
    );
    const out = new Uint8Array(12 + ct.length);
    out.set(iv, 0);
    out.set(ct, 12);
    return out;
  }

  async function unpackBoxBody(parsed, boxId, editKey = null) {
    if (parsed && parsed.v === 2 && Array.isArray(parsed.piles)) {
      let editKeys = null;
      if (
        editKey &&
        parsed.editBox &&
        typeof parsed.editBox.iv === "string" &&
        typeof parsed.editBox.ct === "string"
      ) {
        const editIv = fromB64Url(parsed.editBox.iv);
        const editCt = fromB64Url(parsed.editBox.ct);
        if (editIv.length === 12 && editCt.length >= 16) {
          const editPlain = await crypto.subtle.decrypt(
            { name: "AES-GCM", iv: editIv, additionalData: enc.encode("box-edit|" + boxId) },
            editKey,
            editCt
          );
          const editObj = JSON.parse(dec.decode(editPlain));
          if (editObj && editObj.keys && typeof editObj.keys === "object") {
            editKeys = editObj.keys;
          }
        }
      }
      const piles = [];
      for (const vp of parsed.piles) {
        if (!vp || typeof vp !== "object") continue;
        const fromEdit = editKeys && typeof editKeys[vp.id] === "string" ? editKeys[vp.id] : "";
        const k = fromEdit || (typeof vp.rk === "string" ? vp.rk : "");
        if (!isValidId(vp.id) || !isValidPileKeyB64(k)) continue;
        piles.push({ id: vp.id, k, n: vp.n, tags: vp.tags, a: vp.a });
      }
      return sanitizeBox({ piles });
    }
    return sanitizeBox(parsed);
  }

  async function decryptBoxPayload(bytes, key, boxId, editKey = null) {
    if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
      return { locked: false, lockMeta: null, box: { piles: [] } };
    }
    if (bytes.length < 28) throw new Error("ciphertext too short");
    const iv = bytes.subarray(0, 12);
    const ct = bytes.subarray(12);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: enc.encode("box|" + boxId) },
      key,
      ct
    );
    const parsed = JSON.parse(dec.decode(plain));
    const lockMeta = extractLockMeta(parsed);
    if (lockMeta) {
      return { locked: true, lockMeta, box: { piles: [] } };
    }
    return { locked: false, lockMeta: null, box: await unpackBoxBody(parsed, boxId, editKey) };
  }

  async function decryptLockedBox(lockMeta, passphrase, boxId, editKey = null) {
    const saltBytes = fromB64Url(lockMeta.salt);
    const iv = fromB64Url(lockMeta.iv);
    const ct = fromB64Url(lockMeta.ct);
    if (saltBytes.length < 16 || iv.length !== 12 || ct.length < 16) {
      throw new Error("corrupt lock metadata");
    }
    const passKey = await derivePassphraseKey(passphrase, saltBytes, lockMeta.iter);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: enc.encode("box-lock|" + boxId) },
      passKey,
      ct
    );
    const parsed = JSON.parse(dec.decode(plain));
    return {
      box: await unpackBoxBody(parsed, boxId, editKey),
      lock: { key: passKey, saltB64: lockMeta.salt, iter: lockMeta.iter },
    };
  }

  globalThis.CoopadBox = {
    toB64Url,
    fromB64Url,
    parsePileUrl,
    derivePileReadKeyB64,
    deriveBoxKeys,
    sanitizeTags,
    parseTagsInput,
    sanitizeBox,
    cloneBox,
    reorderPiles,
    mergeBoxThreeWay,
    renameTagInBox,
    deleteTagFromBox,
    derivePassphraseKey,
    encryptBoxPayload,
    decryptBoxPayload,
    decryptLockedBox,
  };

  if (typeof document === "undefined") return;

  // --- Browser UI ---
  const ICON_SUN = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>';
  const ICON_MOON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
  const ICON_LOCK_OPEN = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>';
  const ICON_LOCK_CLOSED = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>';
  const ICON_EYE = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
  const ICON_EYE_OFF = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" y1="2" x2="22" y2="22"/></svg>';
  const ICON_GRIP = '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="9" cy="6" r="1.8"/><circle cx="15" cy="6" r="1.8"/><circle cx="9" cy="12" r="1.8"/><circle cx="15" cy="12" r="1.8"/><circle cx="9" cy="18" r="1.8"/><circle cx="15" cy="18" r="1.8"/></svg>';
  const ICON_EDIT = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>';
  const ICON_TAG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>';
  const ICON_ARCHIVE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/></svg>';
  const ICON_UNARCHIVE = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>';
  const ICON_DEL = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

  const $ = (id) => document.getElementById(id);

  const bannerEl = $("banner");
  const toastEl = $("toast");
  const boxAppEl = $("box-app");
  const resizeHandleEl = $("box-resize-handle");
  const tabActiveEl = $("tab-active");
  const tabArchivedEl = $("tab-archived");
  const newPileBtn = $("new-pile-btn");
  const addPileToggle = $("add-pile-toggle");
  const addForm = $("box-add-form");
  const addUrlInput = $("box-add-url");
  const addErrEl = $("box-add-err");
  const pileListEl = $("box-pile-list");
  const filterSummaryEl = $("box-filter-summary");
  const clearTagsBtn = $("box-clear-tags");
  const tagsAreaEl = $("box-tags-area");

  const statusWrapEl = $("status-wrap");
  const statusEl = $("status");
  const roWrapEl = $("ro-wrap");
  const peersWrapEl = $("peers-wrap");
  const peersEl = $("peers");
  const newBoxBtn = $("new-box-btn");
  const lockBtn = $("lock-btn");
  const copyWrapEl = $("copy-wrap");
  const shareBtn = $("share-btn");
  const copyEditBtn = $("copy-edit-btn");
  const copyViewBtn = $("copy-view-btn");
  const themeBtn = $("theme-btn");
  const aboutBtn = $("about-btn");
  const menuWrapEl = $("menu-wrap");
  const menuBtn = $("menu-btn");
  const mNewBoxBtn = $("m-new-box-btn");
  const mLockBtn = $("m-lock-btn");
  const mLockIcon = $("m-lock-icon");
  const mLockLabel = $("m-lock-label");
  const mShareRow = $("m-share-row");
  const mCopyEditBtn = $("m-copy-edit-btn");
  const mCopyViewBtn = $("m-copy-view-btn");
  const mShareSingleBtn = $("m-share-single-btn");
  const mThemeBtn = $("m-theme-btn");
  const mThemeIcon = $("m-theme-icon");
  const mThemeLabel = $("m-theme-label");
  const mAboutBtn = $("m-about-btn");
  const themeColorMeta = $("theme-color");

  const lockDialog = $("lock-dialog");
  const lockTitle = $("lock-title");
  const lockDesc = $("lock-desc");
  const lockClose = $("lock-close");
  const lockForm = $("lock-form");
  const lockPassWrap = $("lock-pass-wrap");
  const lockPassInput = $("lock-pass");
  const lockGenBtn = $("lock-gen");
  const lockCopyBtn = $("lock-copy");
  const lockEyeBtn = $("lock-eye");
  const lockCountEl = $("lock-count");
  const lockConfirmWrap = $("lock-confirm-wrap");
  const lockConfirmInput = $("lock-confirm");
  const lockErrEl = $("lock-err");
  const lockActionsSet = $("lock-actions-set");
  const lockCancelBtn = $("lock-cancel-btn");
  const lockSubmitBtn = $("lock-submit-btn");
  const lockActionsUnlock = $("lock-actions-unlock");
  const lockUnlockBtn = $("lock-unlock-btn");
  const lockActionsManage = $("lock-actions-manage");
  const lockManageCancelBtn = $("lock-manage-cancel-btn");
  const lockRemoveBtn = $("lock-remove-btn");

  const removeDialog = $("box-remove-dialog");
  const removeCloseBtn = $("box-remove-close");
  const removeCancelBtn = $("box-remove-cancel-btn");
  const removeConfirmBtn = $("box-remove-confirm-btn");

  const aboutDialog = $("about-dialog");
  const aboutCloseBtn = $("about-close");
  const aboutDatesEl = $("about-dates");

  document.title = "coopad/box";

  // --- Theme ---
  function activeTheme() {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      if (saved === "dark" || saved === "light") return saved;
    } catch (_) {}
    return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    if (themeColorMeta) themeColorMeta.content = theme === "dark" ? "#1c1a17" : "#f2eee7";
    const icon = theme === "dark" ? ICON_SUN : ICON_MOON;
    if (themeBtn) {
      themeBtn.innerHTML = icon;
      const label = theme === "dark" ? "Switch to light theme" : "Switch to dark theme";
      themeBtn.title = label;
      themeBtn.setAttribute("aria-label", label);
    }
    if (mThemeIcon) mThemeIcon.innerHTML = icon;
    if (mThemeLabel) mThemeLabel.textContent = theme === "dark" ? "Light theme" : "Dark theme";
  }

  applyTheme(activeTheme());

  // --- Resizable Split ---
  function clampSplitPct(pct) {
    return Math.round(Math.max(MIN_SPLIT_PCT, Math.min(MAX_SPLIT_PCT, pct)) * 10) / 10;
  }

  function applySplitPct(pct, persist) {
    const clamped = clampSplitPct(pct);
    boxAppEl.style.setProperty("--box-top-pct", clamped + "%");
    if (persist) {
      try { localStorage.setItem(SPLIT_PCT_KEY, String(clamped)); } catch (_) {}
    }
  }

  try {
    const savedSplit = parseFloat(localStorage.getItem(SPLIT_PCT_KEY) || "");
    if (Number.isFinite(savedSplit)) applySplitPct(savedSplit, false);
  } catch (_) {}

  let resizingSplit = false;
  resizeHandleEl.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    resizingSplit = true;
    document.body.classList.add("box-resizing");
    resizeHandleEl.classList.add("active");
    if (resizeHandleEl.setPointerCapture) {
      try { resizeHandleEl.setPointerCapture(e.pointerId); } catch (_) {}
    }
  });
  resizeHandleEl.addEventListener("pointermove", (e) => {
    if (!resizingSplit) return;
    const rect = boxAppEl.getBoundingClientRect();
    if (rect.height <= 0) return;
    const pct = ((e.clientY - rect.top) / rect.height) * 100;
    applySplitPct(pct, false);
  });
  function stopSplitResize() {
    if (!resizingSplit) return;
    resizingSplit = false;
    document.body.classList.remove("box-resizing");
    resizeHandleEl.classList.remove("active");
    const cur = parseFloat(boxAppEl.style.getPropertyValue("--box-top-pct"));
    if (Number.isFinite(cur)) applySplitPct(cur, true);
  }
  resizeHandleEl.addEventListener("pointerup", stopSplitResize);
  resizeHandleEl.addEventListener("pointercancel", stopSplitResize);
  resizeHandleEl.addEventListener("dblclick", () => applySplitPct(DEFAULT_SPLIT_PCT, true));
  if (themeBtn) {
    themeBtn.addEventListener("click", () => {
      const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
      try { localStorage.setItem(THEME_KEY, next); } catch (_) {}
      applyTheme(next);
      themeBtn.blur();
    });
  }

  // --- About Dialog ---
  let createdAtSec = 0;
  let updatedAtSec = 0;

  function pad2(n) {
    return n < 10 ? "0" + n : String(n);
  }

  function formatTs(sec) {
    const d = new Date(sec * 1000);
    return (
      d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) +
      " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes())
    );
  }

  function updateBoxDates(created, updated) {
    if (created > 0) createdAtSec = created;
    if (updated > 0) updatedAtSec = updated;
    if (createdAtSec > 0) {
      const cStr = formatTs(createdAtSec);
      const uStr = formatTs(updatedAtSec || createdAtSec);
      aboutDatesEl.innerHTML =
        "<strong>Box created:</strong> " + cStr + "<br><strong>Box updated:</strong> " + uStr;
      aboutDatesEl.hidden = false;
    } else {
      aboutDatesEl.textContent = "";
      aboutDatesEl.hidden = true;
    }
  }
  updateBoxDates(0, 0);

  aboutBtn.addEventListener("click", () => {
    aboutBtn.blur();
    if (!aboutDialog.open) aboutDialog.showModal();
  });
  aboutCloseBtn.addEventListener("click", () => aboutDialog.close());
  let aboutBackdropDown = false;
  aboutDialog.addEventListener("pointerdown", (e) => {
    aboutBackdropDown = e.target === aboutDialog;
  });
  aboutDialog.addEventListener("click", (e) => {
    if (aboutBackdropDown && e.target === aboutDialog) aboutDialog.close();
    aboutBackdropDown = false;
  });

  // --- Toast & Banner ---
  const TOAST_CHECK_ICON = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--ok)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';
  let toastTimer = null;

  function showToast(msg, anchorEl) {
    if (!toastEl) return;
    toastEl.innerHTML = TOAST_CHECK_ICON;
    const span = document.createElement("span");
    span.textContent = msg;
    toastEl.appendChild(span);
    const pad = 12;
    const w = toastEl.offsetWidth;
    const h = toastEl.offsetHeight;
    let left = (window.innerWidth - w) / 2;
    let top = 16;
    if (anchorEl && anchorEl.getBoundingClientRect) {
      const r = anchorEl.getBoundingClientRect();
      if (r.width > 0 || r.height > 0) {
        left = r.left + r.width / 2 - w / 2;
        top = r.top - h - 14;
      }
    }
    left = Math.max(pad, Math.min(window.innerWidth - w - pad, left));
    top = Math.max(pad, Math.min(window.innerHeight - h - pad, top));
    toastEl.style.left = Math.round(left) + "px";
    toastEl.style.top = Math.round(top) + "px";
    toastEl.classList.add("show");
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.classList.remove("show");
      toastTimer = null;
    }, 1800);
  }

  function showBanner(msg) {
    if (!msg) {
      bannerEl.classList.remove("show");
      bannerEl.textContent = "";
      return;
    }
    bannerEl.textContent = msg;
    bannerEl.classList.add("show");
  }

  // --- State ---
  let boxId = "";
  let boxKeyB64 = "";
  let boxCryptoKey = null;
  let boxEditKey = null;
  let boxReadKeyB64 = "";
  let boxWriteToken = null;
  let boxReadOnly = false;
  let boxCanShareReadOnly = false;

  let boxData = { piles: [] };
  let lastSyncedData = { piles: [] };
  let serverVersion = 0;
  let dirty = false;
  let inFlight = false;
  let saveTimer = null;

  let ws = null;
  let connected = false;
  let reconnectDelay = 1000;
  let reconnectTimer = null;

  let isLockedRemote = false;
  let pendingLockMeta = null;
  let activeLock = null;
  let lockDialogMode = "set";
  let lockBusy = false;

  // UI view state
  let showArchived = false;
  const selectedTags = new Set();
  let editingNameId = null;
  let editingTagsId = null;
  let renamingTagKey = null;
  let dragFromId = null;
  let pendingRemovePileId = "";
  let activeTagSuggestEl = null;
  let repositionTagSuggest = null;

  function closeTagSuggest() {
    if (activeTagSuggestEl) {
      activeTagSuggestEl.remove();
      activeTagSuggestEl = null;
    }
    repositionTagSuggest = null;
  }

  pileListEl.addEventListener("scroll", () => {
    if (repositionTagSuggest) repositionTagSuggest();
  }, { passive: true });
  window.addEventListener("resize", () => {
    if (repositionTagSuggest) repositionTagSuggest();
  });

  function updateStatus() {
    let text = "";
    if (isLockedRemote && !activeLock) {
      text = "Locked";
    } else if (!connected) {
      text = "Offline";
    }
    statusEl.textContent = text;
    statusWrapEl.classList.toggle("show", Boolean(text));
  }

  function updatePeers(count) {
    const n = Math.max(1, Number(count) || 1);
    peersEl.textContent = String(n);
    const label = `${n} online`;
    peersWrapEl.title = label;
    peersWrapEl.setAttribute("aria-label", label);
  }

  function updateLockButton() {
    const locked = Boolean(activeLock || isLockedRemote);
    const icon = locked ? ICON_LOCK_CLOSED : ICON_LOCK_OPEN;
    lockBtn.innerHTML = icon;
    lockBtn.setAttribute("aria-pressed", locked ? "true" : "false");
    const label = locked ? "Manage box passphrase" : "Lock box with passphrase";
    lockBtn.title = label;
    lockBtn.setAttribute("aria-label", label);
    lockBtn.classList.toggle("active", locked);
    if (mLockIcon) mLockIcon.innerHTML = icon;
    if (mLockLabel) mLockLabel.textContent = locked ? "Manage passphrase" : "Lock box";
    if (mLockBtn) mLockBtn.classList.toggle("active", locked);
  }

  function isInteractive() {
    return !(isLockedRemote && !activeLock) && !boxReadOnly;
  }

  function isViewable() {
    return !(isLockedRemote && !activeLock);
  }

  // --- Hold-to-remove Dialog (matches Pile's remove pad confirmation) ---
  let removeHoldTimer = null;

  function cancelRemoveHold() {
    if (removeHoldTimer) {
      clearTimeout(removeHoldTimer);
      removeHoldTimer = null;
    }
    removeConfirmBtn.classList.remove("holding");
  }

  function startRemoveHold() {
    if (!pendingRemovePileId || removeHoldTimer) return;
    removeConfirmBtn.classList.add("holding");
    removeHoldTimer = setTimeout(() => {
      removeHoldTimer = null;
      const id = pendingRemovePileId;
      closeRemoveDialog();
      if (id) removePile(id);
    }, REMOVE_HOLD_MS);
  }

  function closeRemoveDialog() {
    cancelRemoveHold();
    pendingRemovePileId = "";
    if (removeDialog.open) removeDialog.close();
  }

  function confirmRemovePile(id) {
    if (!isInteractive()) return;
    const item = boxData.piles.find((p) => p.id === id);
    if (!item || !item.a) return; // Removing piles is only possible from Archived
    cancelRemoveHold();
    pendingRemovePileId = id;
    if (!removeDialog.open) removeDialog.showModal();
    removeCancelBtn.focus();
  }

  function removePile(id) {
    if (!isInteractive()) return;
    const idx = boxData.piles.findIndex((p) => p.id === id);
    if (idx === -1 || !boxData.piles[idx].a) return;
    boxData.piles.splice(idx, 1);
    markDirty();
    renderAll();
  }

  removeCloseBtn.addEventListener("click", closeRemoveDialog);
  removeCancelBtn.addEventListener("click", closeRemoveDialog);
  removeDialog.addEventListener("close", () => {
    cancelRemoveHold();
    pendingRemovePileId = "";
  });
  let removeBackdropDown = false;
  removeDialog.addEventListener("pointerdown", (e) => {
    removeBackdropDown = e.target === removeDialog;
  });
  removeDialog.addEventListener("click", (e) => {
    if (removeBackdropDown && e.target === removeDialog) closeRemoveDialog();
    removeBackdropDown = false;
  });
  removeConfirmBtn.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    startRemoveHold();
  });
  removeConfirmBtn.addEventListener("pointerup", cancelRemoveHold);
  removeConfirmBtn.addEventListener("pointerleave", cancelRemoveHold);
  removeConfirmBtn.addEventListener("pointercancel", cancelRemoveHold);
  removeConfirmBtn.addEventListener("blur", cancelRemoveHold);
  removeConfirmBtn.addEventListener("contextmenu", (e) => e.preventDefault());
  removeConfirmBtn.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (!e.repeat) startRemoveHold();
    }
  });
  removeConfirmBtn.addEventListener("keyup", (e) => {
    if (e.key === "Enter" || e.key === " ") cancelRemoveHold();
  });
  window.addEventListener("pointerup", cancelRemoveHold);
  window.addEventListener("pointercancel", cancelRemoveHold);

  // --- Filtering & Rendering ---
  function getVisiblePiles() {
    return boxData.piles.filter((p) => {
      if (Boolean(p.a) !== showArchived) return false;
      if (selectedTags.size > 0) {
        const pTags = new Set(p.tags.map((t) => t.toLowerCase()));
        for (const req of selectedTags) {
          if (!pTags.has(req)) return false;
        }
      }
      return true;
    });
  }

  function collectAllTags() {
    const map = new Map();
    for (const p of boxData.piles) {
      const inView = Boolean(p.a) === showArchived;
      for (const t of p.tags) {
        const key = t.toLowerCase();
        let entry = map.get(key);
        if (!entry) {
          entry = { key, label: t, count: 0, viewCount: 0 };
          map.set(key, entry);
        }
        entry.count += 1;
        if (inView) entry.viewCount += 1;
      }
    }
    return Array.from(map.values()).sort((a, b) =>
      a.label.localeCompare(b.label, undefined, { sensitivity: "base" })
    );
  }

  function clearDropMarkers() {
    pileListEl.querySelectorAll(".drop-before, .drop-after").forEach((el) => {
      el.classList.remove("drop-before", "drop-after");
    });
  }

  function renderPiles() {
    const activeCount = boxData.piles.filter((p) => !p.a).length;
    const archivedCount = boxData.piles.length - activeCount;
    tabActiveEl.textContent = `Active (${activeCount})`;
    tabArchivedEl.textContent = `Archived (${archivedCount})`;
    tabActiveEl.classList.toggle("active", !showArchived);
    tabArchivedEl.classList.toggle("active", showArchived);
    tabActiveEl.setAttribute("aria-selected", !showArchived ? "true" : "false");
    tabArchivedEl.setAttribute("aria-selected", showArchived ? "true" : "false");

    const viewable = isViewable();
    const editable = isInteractive();
    newPileBtn.disabled = !editable;
    addPileToggle.disabled = !editable;

    closeTagSuggest();
    pileListEl.textContent = "";

    if (!viewable) {
      const empty = document.createElement("div");
      empty.className = "pile-empty";
      empty.textContent = "Box is locked — enter passphrase to unlock.";
      pileListEl.appendChild(empty);
      return;
    }

    const visible = getVisiblePiles();
    if (visible.length === 0) {
      const empty = document.createElement("div");
      empty.className = "pile-empty";
      if (boxData.piles.length === 0) {
        empty.textContent = boxReadOnly
          ? "No piles in this box yet."
          : "No piles yet. Create a new pile or paste an existing pile URL.";
      } else if (selectedTags.size > 0) {
        empty.textContent = "No piles match the selected tags.";
      } else {
        empty.textContent = showArchived ? "No archived piles." : "No active piles.";
      }
      pileListEl.appendChild(empty);
      return;
    }

    const canDrag = editable && selectedTags.size === 0 && visible.length > 1;

    for (const pile of visible) {
      const row = document.createElement("div");
      row.className = "box-item";
      row.setAttribute("role", "listitem");
      row.dataset.id = pile.id;

      if (canDrag) {
        const handle = document.createElement("span");
        handle.className = "pile-drag-handle";
        handle.innerHTML = ICON_GRIP;
        handle.title = "Drag to reorder";
        handle.setAttribute("aria-hidden", "true");
        row.draggable = true;
        row.appendChild(handle);
      }

      const main = document.createElement("div");
      main.className = "box-item-main";

      if (editingNameId === pile.id) {
        const input = document.createElement("input");
        input.type = "text";
        input.className = "box-inline-input";
        input.maxLength = MAX_PILE_NAME_LEN;
        input.value = pile.n;
        input.placeholder = pile.id.slice(0, 10);
        input.setAttribute("aria-label", "Pile name");
        let committed = false;
        const commit = (save) => {
          if (committed) return;
          committed = true;
          editingNameId = null;
          if (save) {
            const nextName = input.value.trim().slice(0, MAX_PILE_NAME_LEN);
            if (nextName !== pile.n) {
              pile.n = nextName;
              markDirty();
            }
          }
          renderAll();
        };
        input.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit(true);
          } else if (e.key === "Escape") {
            e.preventDefault();
            commit(false);
          }
        });
        input.addEventListener("blur", () => commit(true));
        main.appendChild(input);
        setTimeout(() => {
          input.focus();
          input.select();
        }, 0);
      } else {
        const nameWrap = document.createElement("span");
        nameWrap.className = "box-item-name";
        const link = document.createElement("a");
        link.className = "box-item-link" + (pile.n ? "" : " untitled");
        link.href = `/pile/${pile.id}#${pile.k}`;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.textContent = pile.n || pile.id.slice(0, 10);
        link.title = pile.n ? `${pile.n} (${pile.id})` : pile.id;
        nameWrap.appendChild(link);

        if (editable) {
          const renameBtn = document.createElement("button");
          renameBtn.type = "button";
          renameBtn.className = "pile-act-btn box-inline-act-btn";
          renameBtn.innerHTML = ICON_EDIT;
          renameBtn.title = "Rename pile";
          renameBtn.setAttribute("aria-label", "Rename pile");
          renameBtn.addEventListener("mousedown", (e) => e.preventDefault());
          renameBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            editingTagsId = null;
            editingNameId = pile.id;
            renderPiles();
          });
          nameWrap.appendChild(renameBtn);
        }

        main.appendChild(nameWrap);
      }

      if (pile.tags.length > 0) {
        const tagsWrap = document.createElement("span");
        tagsWrap.className = "box-item-tags";
        for (const t of pile.tags) {
          const pill = document.createElement("span");
          pill.className =
            "box-mini-tag" +
            (selectedTags.has(t.toLowerCase()) ? " selected" : "") +
            (editable && editingNameId !== pile.id ? " has-remove" : "");

          const labelBtn = document.createElement("button");
          labelBtn.type = "button";
          labelBtn.className = "box-mini-tag-label";
          labelBtn.textContent = t;
          labelBtn.title = `Filter by "${t}"`;
          labelBtn.addEventListener("click", (e) => {
            e.preventDefault();
            toggleTagFilter(t.toLowerCase());
          });
          pill.appendChild(labelBtn);

          if (editable && editingNameId !== pile.id) {
            const delBtn = document.createElement("button");
            delBtn.type = "button";
            delBtn.className = "box-mini-tag-del";
            delBtn.innerHTML = "&times;";
            delBtn.title = `Remove tag "${t}"`;
            delBtn.setAttribute("aria-label", `Remove tag "${t}"`);
            delBtn.addEventListener("mousedown", (e) => e.preventDefault());
            delBtn.addEventListener("click", (e) => {
              e.stopPropagation();
              const targetKey = t.toLowerCase();
              const next = pile.tags.filter((x) => x.toLowerCase() !== targetKey);
              if (next.length !== pile.tags.length) {
                pile.tags = next;
                markDirty();
                renderAll();
              }
            });
            pill.appendChild(delBtn);
          }

          tagsWrap.appendChild(pill);
        }
        main.appendChild(tagsWrap);
      }

      if (editable && editingTagsId === pile.id && pile.tags.length < MAX_TAGS_PER_PILE) {
        const tagInput = document.createElement("input");
        tagInput.type = "text";
        tagInput.className = "box-tag-add-input";
        tagInput.maxLength = MAX_TAG_LEN;
        tagInput.placeholder = "Add tag...";
        tagInput.setAttribute("aria-label", "Add tag");
        tagInput.setAttribute("autocomplete", "off");

        const suggestEl = document.createElement("div");
        suggestEl.className = "box-tag-suggest";
        suggestEl.setAttribute("role", "listbox");
        suggestEl.hidden = true;
        document.body.appendChild(suggestEl);
        activeTagSuggestEl = suggestEl;

        const allBoxTags = collectAllTags();
        const canonicalByKey = new Map(allBoxTags.map((t) => [t.key, t.label]));
        const pileTagKeys = new Set(pile.tags.map((t) => t.toLowerCase()));
        let currentSuggestions = [];
        let activeIdx = -1;
        let finished = false;

        const positionSuggest = () => {
          if (suggestEl.hidden) return;
          const r = tagInput.getBoundingClientRect();
          const left = Math.max(8, Math.min(r.left, window.innerWidth - 180));
          suggestEl.style.left = left + "px";
          suggestEl.style.minWidth = Math.max(160, Math.round(r.width)) + "px";
          if (window.innerHeight - r.bottom < 160 && r.top > 180) {
            suggestEl.style.top = "auto";
            suggestEl.style.bottom = window.innerHeight - r.top + 4 + "px";
          } else {
            suggestEl.style.bottom = "auto";
            suggestEl.style.top = r.bottom + 4 + "px";
          }
        };
        repositionTagSuggest = positionSuggest;

        const addTagsToPile = (raw, keepOpen) => {
          if (finished) return;
          finished = true;
          const parsed = parseTagsInput(raw).map((t) => canonicalByKey.get(t.toLowerCase()) || t);
          const nextTags = sanitizeTags(pile.tags.concat(parsed));
          if (JSON.stringify(nextTags) !== JSON.stringify(pile.tags)) {
            pile.tags = nextTags;
            markDirty();
          }
          if (!keepOpen || pile.tags.length >= MAX_TAGS_PER_PILE) {
            editingTagsId = null;
          }
          closeTagSuggest();
          renderAll();
        };

        const closeAddTag = () => {
          if (finished) return;
          finished = true;
          editingTagsId = null;
          closeTagSuggest();
          renderAll();
        };

        const updateSuggestions = () => {
          const q = tagInput.value.trim().toLowerCase();
          const candidates = allBoxTags.filter((t) => !pileTagKeys.has(t.key));
          const filtered = q
            ? candidates.filter((t) => t.key.includes(q))
            : candidates.slice();
          filtered.sort((a, b) => {
            if (q) {
              const aPre = a.key.startsWith(q) ? 0 : 1;
              const bPre = b.key.startsWith(q) ? 0 : 1;
              if (aPre !== bPre) return aPre - bPre;
            }
            if (b.count !== a.count) return b.count - a.count;
            return a.label.localeCompare(b.label, undefined, { sensitivity: "base" });
          });
          currentSuggestions = filtered.slice(0, 12);
          activeIdx = -1;
          suggestEl.textContent = "";
          if (currentSuggestions.length === 0) {
            suggestEl.hidden = true;
            return;
          }
          currentSuggestions.forEach((item, idx) => {
            const opt = document.createElement("button");
            opt.type = "button";
            opt.className = "box-tag-suggest-item";
            opt.setAttribute("role", "option");
            const lbl = document.createElement("span");
            lbl.textContent = item.label;
            const cnt = document.createElement("span");
            cnt.className = "box-tag-suggest-count";
            cnt.textContent = String(item.count);
            opt.appendChild(lbl);
            opt.appendChild(cnt);
            opt.addEventListener("mousedown", (e) => e.preventDefault());
            opt.addEventListener("mouseenter", () => {
              activeIdx = idx;
              syncActiveOption();
            });
            opt.addEventListener("click", () => addTagsToPile(item.label, true));
            suggestEl.appendChild(opt);
          });
          suggestEl.hidden = false;
          positionSuggest();
        };

        const syncActiveOption = () => {
          const opts = suggestEl.querySelectorAll(".box-tag-suggest-item");
          opts.forEach((el, i) => el.classList.toggle("active", i === activeIdx));
          if (activeIdx >= 0 && opts[activeIdx]) {
            opts[activeIdx].scrollIntoView({ block: "nearest" });
          }
        };

        tagInput.addEventListener("input", updateSuggestions);
        tagInput.addEventListener("keydown", (e) => {
          if (e.key === "ArrowDown") {
            if (currentSuggestions.length > 0) {
              e.preventDefault();
              activeIdx = (activeIdx + 1) % currentSuggestions.length;
              syncActiveOption();
            }
          } else if (e.key === "ArrowUp") {
            if (currentSuggestions.length > 0) {
              e.preventDefault();
              activeIdx = activeIdx <= 0 ? currentSuggestions.length - 1 : activeIdx - 1;
              syncActiveOption();
            }
          } else if (e.key === "Enter") {
            e.preventDefault();
            if (activeIdx >= 0 && currentSuggestions[activeIdx]) {
              addTagsToPile(currentSuggestions[activeIdx].label, true);
            } else if (tagInput.value.trim()) {
              addTagsToPile(tagInput.value, true);
            } else {
              closeAddTag();
            }
          } else if (e.key === ",") {
            if (tagInput.value.trim()) {
              e.preventDefault();
              addTagsToPile(tagInput.value, true);
            }
          } else if (e.key === "Escape") {
            e.preventDefault();
            closeAddTag();
          }
        });
        tagInput.addEventListener("blur", () => {
          if (tagInput.value.trim()) {
            addTagsToPile(tagInput.value, false);
          } else {
            closeAddTag();
          }
        });

        main.appendChild(tagInput);
        setTimeout(() => {
          if (!tagInput.isConnected) return;
          tagInput.focus();
          updateSuggestions();
        }, 0);
      } else if (editable && editingNameId !== pile.id && pile.tags.length < MAX_TAGS_PER_PILE) {
        const tagBtn = document.createElement("button");
        tagBtn.type = "button";
        tagBtn.className = "pile-act-btn box-inline-act-btn";
        tagBtn.innerHTML = ICON_TAG;
        tagBtn.title = "Add tag";
        tagBtn.setAttribute("aria-label", "Add tag");
        tagBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          editingNameId = null;
          editingTagsId = pile.id;
          renderPiles();
        });
        main.appendChild(tagBtn);
      }

      row.appendChild(main);

      if (editable && editingNameId !== pile.id && editingTagsId !== pile.id) {
        const actions = document.createElement("div");
        actions.className = "box-item-actions";

        const archBtn = document.createElement("button");
        archBtn.type = "button";
        archBtn.className = "pile-act-btn";
        archBtn.innerHTML = pile.a ? ICON_UNARCHIVE : ICON_ARCHIVE;
        archBtn.title = pile.a ? "Unarchive pile" : "Archive pile";
        archBtn.setAttribute("aria-label", pile.a ? "Unarchive pile" : "Archive pile");
        archBtn.addEventListener("click", () => {
          pile.a = !pile.a;
          markDirty();
          renderAll();
        });
        actions.appendChild(archBtn);

        if (pile.a) {
          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.className = "pile-act-btn danger";
          delBtn.innerHTML = ICON_DEL;
          delBtn.title = "Remove from box";
          delBtn.setAttribute("aria-label", "Remove from box");
          delBtn.addEventListener("click", () => confirmRemovePile(pile.id));
          actions.appendChild(delBtn);
        }

        row.appendChild(actions);
      }

      if (canDrag) {
        row.addEventListener("dragstart", (e) => {
          if (editingNameId || editingTagsId) {
            e.preventDefault();
            return;
          }
          dragFromId = pile.id;
          row.classList.add("dragging");
          e.dataTransfer.effectAllowed = "move";
          try { e.dataTransfer.setData("text/plain", pile.id); } catch (_) {}
        });
        row.addEventListener("dragend", () => {
          dragFromId = null;
          row.classList.remove("dragging");
          clearDropMarkers();
        });
        row.addEventListener("dragover", (e) => {
          if (!dragFromId || dragFromId === pile.id) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
          clearDropMarkers();
          const rect = row.getBoundingClientRect();
          const after = e.clientY >= rect.top + rect.height / 2;
          row.classList.add(after ? "drop-after" : "drop-before");
        });
        row.addEventListener("drop", (e) => {
          if (!dragFromId || dragFromId === pile.id) return;
          e.preventDefault();
          const rect = row.getBoundingClientRect();
          const after = e.clientY >= rect.top + rect.height / 2;
          const reordered = reorderPiles(boxData.piles, dragFromId, pile.id, after);
          dragFromId = null;
          clearDropMarkers();
          if (reordered) {
            boxData.piles = reordered;
            markDirty();
            renderAll();
          }
        });
      }

      pileListEl.appendChild(row);
    }
  }

  function renderTags() {
    tagsAreaEl.textContent = "";

    const viewable = isViewable();
    const editable = isInteractive();
    if (!viewable) {
      filterSummaryEl.textContent = "";
      clearTagsBtn.hidden = true;
      return;
    }

    const tags = collectAllTags();
    const existingKeys = new Set(tags.map((t) => t.key));
    for (const k of Array.from(selectedTags)) {
      if (!existingKeys.has(k)) selectedTags.delete(k);
    }

    clearTagsBtn.hidden = selectedTags.size === 0;
    filterSummaryEl.textContent =
      selectedTags.size > 0
        ? `${selectedTags.size} filter${selectedTags.size === 1 ? "" : "s"} active`
        : tags.length > 0
        ? `${tags.length} tag${tags.length === 1 ? "" : "s"}`
        : "";

    for (const tag of tags) {
      const chip = document.createElement("div");
      const isSelected = selectedTags.has(tag.key);
      chip.className = "box-tag-chip" + (isSelected ? " selected" : "");

      if (renamingTagKey === tag.key) {
        const input = document.createElement("input");
        input.type = "text";
        input.className = "box-tag-rename-input";
        input.maxLength = MAX_TAG_LEN;
        input.value = tag.label;
        let committed = false;
        const commitRename = (save) => {
          if (committed) return;
          committed = true;
          renamingTagKey = null;
          if (save) {
            const nextLabel = normalizeTag(input.value);
            if (nextLabel && nextLabel !== tag.label) {
              const updated = renameTagInBox(boxData, tag.label, nextLabel);
              if (updated) {
                if (selectedTags.has(tag.key)) {
                  selectedTags.delete(tag.key);
                  selectedTags.add(nextLabel.toLowerCase());
                }
                boxData = updated;
                markDirty();
              }
            }
          }
          renderAll();
        };
        input.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commitRename(true);
          } else if (e.key === "Escape") {
            e.preventDefault();
            commitRename(false);
          }
        });
        input.addEventListener("blur", () => commitRename(true));
        chip.appendChild(input);
        setTimeout(() => {
          input.focus();
          input.select();
        }, 0);
      } else {
        const toggleBtn = document.createElement("button");
        toggleBtn.type = "button";
        toggleBtn.className = "box-tag-toggle";
        toggleBtn.setAttribute("aria-pressed", isSelected ? "true" : "false");
        toggleBtn.title = isSelected ? `Remove "${tag.label}" filter` : `Filter by "${tag.label}"`;

        const nameSpan = document.createElement("span");
        nameSpan.textContent = tag.label;
        const countSpan = document.createElement("span");
        countSpan.className = "box-tag-count";
        countSpan.textContent = String(tag.viewCount);
        countSpan.title = `${tag.viewCount} in ${showArchived ? "Archived" : "Active"} (${tag.count} total)`;

        toggleBtn.appendChild(nameSpan);
        toggleBtn.appendChild(countSpan);
        toggleBtn.addEventListener("click", () => toggleTagFilter(tag.key));
        chip.appendChild(toggleBtn);

        if (editable) {
          const editBtn = document.createElement("button");
          editBtn.type = "button";
          editBtn.className = "box-tag-btn";
          editBtn.innerHTML = ICON_EDIT;
          editBtn.title = `Rename tag "${tag.label}" across box`;
          editBtn.setAttribute("aria-label", `Rename tag ${tag.label}`);
          editBtn.addEventListener("click", () => {
            renamingTagKey = tag.key;
            renderTags();
          });
          chip.appendChild(editBtn);
        }
      }

      tagsAreaEl.appendChild(chip);
    }
  }

  function renderAll() {
    renderTags();
    renderPiles();
  }

  function toggleTagFilter(tagKey) {
    if (selectedTags.has(tagKey)) {
      selectedTags.delete(tagKey);
    } else {
      selectedTags.add(tagKey);
    }
    renderAll();
  }

  // --- Sync & Persistence ---
  function markDirty() {
    if (!isInteractive()) return;
    dirty = true;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void flushSave();
    }, DEBOUNCE_MS);
  }

  async function flushSave() {
    if (!connected || !ws || ws.readyState !== WebSocket.OPEN) return;
    if (!dirty || inFlight || !isInteractive()) return;

    inFlight = true;
    dirty = false;
    try {
      const ct = await encryptBoxPayload(boxData, boxCryptoKey, boxId, activeLock, boxEditKey);
      let frame;
      if (boxWriteToken) {
        frame = new Uint8Array(9 + boxWriteToken.length + ct.length);
        frame[0] = MSG_STATE_AUTH;
        new DataView(frame.buffer).setBigUint64(1, BigInt(serverVersion), false);
        frame.set(boxWriteToken, 9);
        frame.set(ct, 9 + boxWriteToken.length);
      } else {
        frame = new Uint8Array(9 + ct.length);
        frame[0] = MSG_STATE;
        new DataView(frame.buffer).setBigUint64(1, BigInt(serverVersion), false);
        frame.set(ct, 9);
      }
      ws.send(frame);
    } catch (err) {
      inFlight = false;
      dirty = true;
      showBanner("Encryption error: " + (err && err.message ? err.message : "unknown"));
    }
  }

  async function applyRemoteState(version, ctBytes, isConflict) {
    try {
      const res = await decryptBoxPayload(ctBytes, boxCryptoKey, boxId, boxEditKey);
      if (res.locked) {
        if (activeLock && activeLock.saltB64 === res.lockMeta.salt) {
          try {
            const iv = fromB64Url(res.lockMeta.iv);
            const ct = fromB64Url(res.lockMeta.ct);
            const plain = await crypto.subtle.decrypt(
              { name: "AES-GCM", iv, additionalData: enc.encode("box-lock|" + boxId) },
              activeLock.key,
              ct
            );
            const remoteBox = await unpackBoxBody(JSON.parse(dec.decode(plain)), boxId, boxEditKey);
            handleUnlockedRemote(version, remoteBox, isConflict);
            return;
          } catch (_) {
            activeLock = null;
          }
        }
        isLockedRemote = true;
        pendingLockMeta = res.lockMeta;
        serverVersion = version;
        inFlight = false;
        dirty = false;
        closeRemoveDialog();
        setAddFormOpen(false);
        updateStatus();
        updateLockButton();
        renderAll();
        openLockDialog("unlock");
        return;
      }

      isLockedRemote = false;
      pendingLockMeta = null;
      activeLock = null;
      handleUnlockedRemote(version, res.box, isConflict);
    } catch (_) {
      inFlight = false;
      showBanner("Unable to decrypt this box. Check that the full URL (including #key) is intact.");
    }
  }

  function handleUnlockedRemote(version, remoteBox, isConflict) {
    serverVersion = version;
    if (isConflict || dirty || inFlight) {
      const merged = mergeBoxThreeWay(lastSyncedData, boxData, remoteBox);
      lastSyncedData = cloneBox(remoteBox);
      boxData = merged;
      inFlight = false;
      dirty = true;
      updateStatus();
      updateLockButton();
      renderAll();
      void flushSave();
    } else {
      lastSyncedData = cloneBox(remoteBox);
      boxData = cloneBox(remoteBox);
      updateStatus();
      updateLockButton();
      renderAll();
    }
  }

  async function connectWs() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    try {
      const resp = await fetch(`/box/session/${encodeURIComponent(boxId)}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "X-Coopad-Client": "1" },
      });
      if (!resp.ok) {
        throw new Error(`session ${resp.status}`);
      }
      const ticket = (await resp.text()).trim();
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      const socket = new WebSocket(
        `${proto}//${location.host}/box/ws/${encodeURIComponent(boxId)}?t=${encodeURIComponent(ticket)}`
      );
      socket.binaryType = "arraybuffer";
      ws = socket;

      socket.addEventListener("open", () => {
        connected = true;
        reconnectDelay = 1000;
        showBanner("");
        updateStatus();
      });

      socket.addEventListener("message", (ev) => {
        if (!(ev.data instanceof ArrayBuffer)) return;
        const buf = new Uint8Array(ev.data);
        if (buf.length < 1) return;
        const kind = buf[0];
        const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

        if (kind === MSG_STATE && buf.length >= 29) {
          const ver = Number(dv.getBigUint64(1, false));
          const peers = dv.getUint32(9, false);
          const created = Number(dv.getBigUint64(13, false));
          const updated = Number(dv.getBigUint64(21, false));
          updatePeers(peers);
          updateBoxDates(created, updated);
          void applyRemoteState(ver, buf.subarray(29), false);
        } else if (kind === MSG_CONFLICT && buf.length >= 29) {
          const ver = Number(dv.getBigUint64(1, false));
          const peers = dv.getUint32(9, false);
          const created = Number(dv.getBigUint64(13, false));
          const updated = Number(dv.getBigUint64(21, false));
          updatePeers(peers);
          updateBoxDates(created, updated);
          void applyRemoteState(ver, buf.subarray(29), true);
        } else if (kind === MSG_PEERS && buf.length >= 5) {
          updatePeers(dv.getUint32(1, false));
        } else if (kind === MSG_ACK && buf.length >= 25) {
          serverVersion = Number(dv.getBigUint64(1, false));
          const created = Number(dv.getBigUint64(9, false));
          const updated = Number(dv.getBigUint64(17, false));
          updateBoxDates(created, updated);
          lastSyncedData = cloneBox(boxData);
          inFlight = false;
          if (dirty) void flushSave();
        } else if (kind === MSG_ERROR) {
          inFlight = false;
          const msg = dec.decode(buf.subarray(1));
          showBanner(msg || "Server error");
        }
      });

      socket.addEventListener("close", () => {
        if (ws !== socket) return;
        connected = false;
        inFlight = false;
        updateStatus();
        scheduleReconnect();
      });

      socket.addEventListener("error", () => {
        try { socket.close(); } catch (_) {}
      });
    } catch (_) {
      connected = false;
      updateStatus();
      scheduleReconnect();
    }
  }

  function scheduleReconnect() {
    if (reconnectTimer) return;
    const wait = reconnectDelay;
    reconnectDelay = Math.min(reconnectDelay * 1.7, 15000);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connectWs();
    }, wait);
  }

  // --- Lock Dialog (matches Pile) ---
  function setPassVisibility(show) {
    const type = show ? "text" : "password";
    lockPassInput.type = type;
    lockConfirmInput.type = type;
    lockEyeBtn.innerHTML = show ? ICON_EYE_OFF : ICON_EYE;
    lockEyeBtn.setAttribute("aria-pressed", String(show));
    lockEyeBtn.title = show ? "Hide passphrase" : "Show passphrase";
    lockEyeBtn.setAttribute("aria-label", lockEyeBtn.title);
  }

  function updateLockFormState() {
    if (lockDialogMode === "set") {
      const len = lockPassInput.value.length;
      const okLen = len >= MIN_PASSPHRASE_LEN;
      lockCountEl.textContent = okLen
        ? len + " characters (ready)"
        : len + " / " + MIN_PASSPHRASE_LEN + " characters minimum";
      lockCountEl.classList.toggle("ok", okLen);
      const matches = lockPassInput.value === lockConfirmInput.value;
      lockSubmitBtn.disabled = lockBusy || !okLen || !matches;
      if (lockCopyBtn) lockCopyBtn.disabled = len === 0;
      if (lockConfirmInput.value.length > 0 && !matches) {
        lockErrEl.textContent = "Passphrases do not match.";
      } else if (lockErrEl.textContent === "Passphrases do not match.") {
        lockErrEl.textContent = "";
      }
    } else if (lockDialogMode === "unlock") {
      lockUnlockBtn.disabled = lockBusy || lockPassInput.value.length === 0;
    } else {
      lockRemoveBtn.disabled = lockBusy;
      lockManageCancelBtn.disabled = lockBusy;
    }
  }

  function openLockDialog(mode) {
    lockDialogMode = mode;
    lockBusy = false;
    lockErrEl.textContent = "";
    lockPassInput.value = "";
    lockConfirmInput.value = "";
    setPassVisibility(false);

    const isSet = mode === "set";
    const isUnlock = mode === "unlock";
    const isManage = mode === "manage";

    lockClose.hidden = isUnlock;
    lockDialog.setAttribute("closedby", isUnlock ? "none" : "closerequest");
    lockPassWrap.hidden = isManage;
    if (lockGenBtn) lockGenBtn.hidden = !isSet;
    if (lockCopyBtn) lockCopyBtn.hidden = !isSet;
    lockConfirmWrap.hidden = !isSet;
    lockCountEl.hidden = !isSet;
    lockActionsSet.hidden = !isSet;
    lockActionsUnlock.hidden = !isUnlock;
    lockActionsManage.hidden = !isManage;

    if (isSet) {
      lockTitle.textContent = "Lock box with passphrase";
      lockDesc.textContent =
        "Locks this box and all editable piles and pads inside it. Items with their own passphrase are kept as-is.";
      lockPassInput.placeholder = "At least " + MIN_PASSPHRASE_LEN + " characters";
      lockSubmitBtn.textContent = "Lock box";
    } else if (isUnlock) {
      lockTitle.textContent = "Passphrase required";
      lockDesc.textContent =
        "This box is locked with a passphrase. Enter it below to unlock.";
      lockPassInput.placeholder = "Enter passphrase";
      lockUnlockBtn.textContent = "Unlock";
    } else {
      lockTitle.textContent = "Box is locked";
      lockDesc.textContent =
        "Remove this passphrase from the box and piles/pads that inherited it? Items with their own passphrase stay locked.";
      lockRemoveBtn.textContent = "Remove passphrase";
    }

    updateLockFormState();
    if (!lockDialog.open) lockDialog.showModal();
    if (!isManage) lockPassInput.focus();
  }

  lockPassInput.addEventListener("input", updateLockFormState);
  lockConfirmInput.addEventListener("input", updateLockFormState);
  if (window.CoopadLock && typeof window.CoopadLock.bindPassphraseGenerator === "function") {
    window.CoopadLock.bindPassphraseGenerator({
      genBtn: lockGenBtn,
      copyBtn: lockCopyBtn,
      passInput: lockPassInput,
      confirmInput: lockConfirmInput,
      setVisibility: setPassVisibility,
      onUpdate: updateLockFormState,
    });
  }
  if (window.CoopadLock && typeof window.CoopadLock.registerParentResponder === "function") {
    window.CoopadLock.registerParentResponder((msg) => {
      if (!activeLock || pendingLockMeta) return null;
      if (msg.kind === "pile") {
        const owns = Boolean(msg.id && boxData.piles.some((p) => p.id === msg.id));
        const sameSalt = Boolean(msg.saltB64 && msg.saltB64 === activeLock.saltB64);
        if (owns || sameSalt) return activeLock;
      } else if (msg.kind === "pad") {
        if (msg.saltB64 && msg.saltB64 === activeLock.saltB64) return activeLock;
      }
      return null;
    });
  }
  lockEyeBtn.addEventListener("click", () => {
    setPassVisibility(lockPassInput.type === "password");
  });

  lockClose.addEventListener("click", () => {
    if (lockDialogMode !== "unlock" && !lockBusy) lockDialog.close();
  });
  lockCancelBtn.addEventListener("click", () => {
    if (!lockBusy) lockDialog.close();
  });
  lockManageCancelBtn.addEventListener("click", () => {
    if (!lockBusy) lockDialog.close();
  });
  lockDialog.addEventListener("cancel", (e) => {
    if (lockDialogMode === "unlock" || lockBusy) e.preventDefault();
  });
  let lockBackdropDown = false;
  lockDialog.addEventListener("pointerdown", (e) => {
    lockBackdropDown = e.target === lockDialog;
  });
  lockDialog.addEventListener("click", (e) => {
    if (lockBackdropDown && e.target === lockDialog && lockDialogMode !== "unlock" && !lockBusy) {
      lockDialog.close();
    }
    lockBackdropDown = false;
  });

  lockForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (lockBusy) return;
    lockErrEl.textContent = "";
    const pass = lockPassInput.value;

    if (lockDialogMode === "set") {
      if (pass.length < MIN_PASSPHRASE_LEN) {
        lockErrEl.textContent = `Passphrase must be at least ${MIN_PASSPHRASE_LEN} characters.`;
        return;
      }
      if (pass !== lockConfirmInput.value) {
        lockErrEl.textContent = "Passphrases do not match.";
        return;
      }
      lockBusy = true;
      lockSubmitBtn.textContent = "Locking...";
      updateLockFormState();
      try {
        const saltBytes = new Uint8Array(16);
        crypto.getRandomValues(saltBytes);
        const passKey = await derivePassphraseKey(pass, saltBytes, LOCK_ITER);
        const nextLock = { key: passKey, saltB64: toB64Url(saltBytes), iter: LOCK_ITER };
        activeLock = nextLock;
        isLockedRemote = true;
        updateLockButton();
        updateStatus();
        markDirty();
        void flushSave();

        let summary = null;
        if (window.CoopadLock && typeof window.CoopadLock.cascadeLockToBox === "function") {
          summary = await window.CoopadLock.cascadeLockToBox({
            piles: boxData.piles,
            targetLock: nextLock,
            onProgress: ({ done, total }) => {
              if (total > 0 && done < total) {
                lockSubmitBtn.textContent = "Locking " + (done + 1) + "/" + total + "...";
              }
            },
          });
        }
        lockDialog.close();
        if (summary && (summary.pilesUpdated > 0 || summary.padsUpdated > 0 || summary.failed > 0)) {
          const parts = [];
          if (summary.pilesUpdated > 0) {
            parts.push(summary.pilesUpdated + (summary.pilesUpdated === 1 ? " pile" : " piles"));
          }
          if (summary.padsUpdated > 0) {
            parts.push(summary.padsUpdated + (summary.padsUpdated === 1 ? " pad" : " pads"));
          }
          const detail = parts.length ? parts.join(", ") + " locked" : "";
          const msg = summary.failed > 0
            ? "Box locked (" + (detail ? detail + ", " : "") + summary.failed + " failed)"
            : "Box locked (" + detail + ")";
          showToast(msg, lockBtn);
        } else {
          showToast("Box locked", lockBtn);
        }
      } catch (_) {
        lockErrEl.textContent = "Failed to derive passphrase key.";
      } finally {
        lockBusy = false;
        lockSubmitBtn.textContent = "Lock box";
        updateLockFormState();
      }
    } else if (lockDialogMode === "unlock") {
      if (!pass || !pendingLockMeta) {
        lockErrEl.textContent = "Enter the passphrase.";
        return;
      }
      lockBusy = true;
      lockUnlockBtn.textContent = "Unlocking...";
      updateLockFormState();
      try {
        const res = await decryptLockedBox(pendingLockMeta, pass, boxId, boxEditKey);
        activeLock = res.lock;
        isLockedRemote = true;
        pendingLockMeta = null;
        lastSyncedData = cloneBox(res.box);
        boxData = cloneBox(res.box);
        lockDialog.close();
        updateLockButton();
        updateStatus();
        renderAll();
      } catch (_) {
        lockErrEl.textContent = "Incorrect passphrase.";
        lockPassInput.select();
      } finally {
        lockBusy = false;
        lockUnlockBtn.textContent = "Unlock";
        updateLockFormState();
      }
    }
  });

  lockRemoveBtn.addEventListener("click", async () => {
    if (lockBusy || !activeLock) return;
    const prevLock = activeLock;
    lockBusy = true;
    lockRemoveBtn.textContent = "Removing...";
    updateLockFormState();
    try {
      activeLock = null;
      isLockedRemote = false;
      pendingLockMeta = null;
      updateLockButton();
      updateStatus();
      markDirty();
      void flushSave();

      let summary = null;
      if (window.CoopadLock && typeof window.CoopadLock.cascadeLockToBox === "function") {
        summary = await window.CoopadLock.cascadeLockToBox({
          piles: boxData.piles,
          targetLock: null,
          prevLock,
          onProgress: ({ done, total }) => {
            if (total > 0 && done < total) {
              lockRemoveBtn.textContent = "Unlocking " + (done + 1) + "/" + total + "...";
            }
          },
        });
      }
      lockDialog.close();
      if (summary && (summary.pilesUpdated > 0 || summary.padsUpdated > 0 || summary.failed > 0)) {
        const parts = [];
        if (summary.pilesUpdated > 0) {
          parts.push(summary.pilesUpdated + (summary.pilesUpdated === 1 ? " pile" : " piles"));
        }
        if (summary.padsUpdated > 0) {
          parts.push(summary.padsUpdated + (summary.padsUpdated === 1 ? " pad" : " pads"));
        }
        const detail = parts.length ? parts.join(", ") + " unlocked" : "";
        const msg = summary.failed > 0
          ? "Box unlocked (" + (detail ? detail + ", " : "") + summary.failed + " failed)"
          : "Box unlocked (" + detail + ")";
        showToast(msg, lockBtn);
      } else {
        showToast("Passphrase removed", lockBtn);
      }
    } finally {
      lockBusy = false;
      lockRemoveBtn.textContent = "Remove passphrase";
      updateLockFormState();
    }
  });

  // --- Controls ---
  tabActiveEl.addEventListener("click", () => {
    if (!showArchived) return;
    showArchived = false;
    renderAll();
  });

  tabArchivedEl.addEventListener("click", () => {
    if (showArchived) return;
    showArchived = true;
    renderAll();
  });

  clearTagsBtn.addEventListener("click", () => {
    selectedTags.clear();
    renderAll();
  });

  newPileBtn.addEventListener("click", () => {
    if (!isInteractive()) return;
    const newId = randomB64Url(16);
    const newKey = "e." + randomB64Url(32);
    const initialTags = [];
    if (selectedTags.size > 0) {
      const all = collectAllTags();
      const labelMap = new Map(all.map((t) => [t.key, t.label]));
      for (const k of selectedTags) {
        if (labelMap.has(k)) initialTags.push(labelMap.get(k));
      }
    }
    showArchived = false;
    setAddFormOpen(false);
    boxData.piles.unshift({ id: newId, k: newKey, n: "", tags: initialTags, a: false });
    editingTagsId = null;
    editingNameId = newId;
    markDirty();
    renderAll();
    if (activeLock && window.CoopadLock && typeof window.CoopadLock.cascadeSingleEntity === "function") {
      void window.CoopadLock.cascadeSingleEntity({
        kind: "pile",
        id: newId,
        k: newKey,
        targetLock: activeLock,
      }).catch(() => {});
    }
  });

  function setAddFormOpen(open) {
    addForm.hidden = !open;
    addPileToggle.classList.toggle("active", open);
    addPileToggle.setAttribute("aria-pressed", String(open));
    addErrEl.textContent = "";
    if (open) {
      addUrlInput.value = "";
      addUrlInput.focus();
    }
  }

  addPileToggle.addEventListener("click", () => {
    if (!isInteractive()) return;
    setAddFormOpen(addForm.hidden);
  });

  addUrlInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      setAddFormOpen(false);
    }
  });

  addForm.addEventListener("submit", (e) => {
    e.preventDefault();
    if (!isInteractive()) return;
    addErrEl.textContent = "";
    const parsed = parsePileUrl(addUrlInput.value);
    if (!parsed) {
      addErrEl.textContent = "Invalid pile URL (must include #key).";
      addUrlInput.focus();
      return;
    }
    const existing = boxData.piles.find((p) => p.id === parsed.id);
    if (existing) {
      addErrEl.textContent = "This pile is already in the box.";
      return;
    }
    showArchived = false;
    boxData.piles.unshift({ id: parsed.id, k: parsed.k, n: "", tags: [], a: false });
    setAddFormOpen(false);
    editingTagsId = null;
    editingNameId = parsed.id;
    markDirty();
    renderAll();
    if (
      activeLock &&
      !parsed.k.startsWith("r.") &&
      window.CoopadLock &&
      typeof window.CoopadLock.cascadeLockToBox === "function"
    ) {
      void window.CoopadLock.cascadeLockToBox({
        piles: [{ id: parsed.id, k: parsed.k }],
        targetLock: activeLock,
      }).catch(() => {});
    }
  });

  newBoxBtn.addEventListener("click", () => {
    window.open("/box", "_blank", "noopener");
  });

  lockBtn.addEventListener("click", () => {
    lockBtn.blur();
    if (boxReadOnly && !(isLockedRemote && !activeLock)) return;
    if (isLockedRemote && !activeLock) {
      openLockDialog("unlock");
    } else if (activeLock) {
      openLockDialog("manage");
    } else {
      openLockDialog("set");
    }
  });

  function setCopyMenuOpen(open) {
    copyWrapEl.classList.toggle("open", open);
    shareBtn.classList.toggle("active", open);
    shareBtn.setAttribute("aria-expanded", String(open));
  }

  function setBoxMenuOpen(open) {
    if (!menuWrapEl || !menuBtn) return;
    menuWrapEl.classList.toggle("open", open);
    menuBtn.classList.toggle("active", open);
    menuBtn.setAttribute("aria-expanded", String(open));
  }

  window.addEventListener("pointerdown", (ev) => {
    if (copyWrapEl.classList.contains("open") && !copyWrapEl.contains(ev.target)) {
      setCopyMenuOpen(false);
    }
    if (menuWrapEl && menuWrapEl.classList.contains("open") && !menuWrapEl.contains(ev.target)) {
      setBoxMenuOpen(false);
    }
  });
  window.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      if (copyWrapEl.classList.contains("open")) setCopyMenuOpen(false);
      if (menuWrapEl && menuWrapEl.classList.contains("open")) setBoxMenuOpen(false);
    }
  });

  async function copyOrShareBoxUrl(shareUrl, copiedMsg, anchorEl) {
    const anchor = anchorEl || shareBtn;
    const isTouchDevice =
      (window.matchMedia && window.matchMedia("(pointer: coarse)").matches) ||
      /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || "");
    if (isTouchDevice && typeof navigator.share === "function") {
      try {
        await navigator.share({ title: "coopad box", url: shareUrl });
        showToast(copiedMsg || "Box link copied", anchor);
        return;
      } catch (err) {
        if (err && err.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
      showToast(copiedMsg || "Box link copied", anchor);
    } catch (_) {
      prompt("Copy this private box URL:", shareUrl);
    }
  }

  async function shareBoxLink(mode, anchorEl) {
    if (mode === "view" && boxCanShareReadOnly && boxReadKeyB64) {
      if (serverVersion === 0 && !boxReadOnly && boxWriteToken && connected) {
        dirty = true;
        await flushSave();
      }
      const viewUrl = location.origin + "/box/" + boxId + "#r." + boxReadKeyB64;
      await copyOrShareBoxUrl(viewUrl, "View-only box link copied", anchorEl);
      return;
    }
    const msg = boxReadOnly
      ? "View-only box link copied"
      : boxCanShareReadOnly
      ? "Box edit link copied"
      : "Box link copied";
    await copyOrShareBoxUrl(location.href, msg, anchorEl);
  }

  shareBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    shareBtn.blur();
    if (boxCanShareReadOnly && !boxReadOnly) {
      setCopyMenuOpen(!copyWrapEl.classList.contains("open"));
    } else {
      void shareBoxLink();
    }
  });
  copyEditBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    setCopyMenuOpen(false);
    void shareBoxLink("edit");
  });
  copyViewBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    setCopyMenuOpen(false);
    void shareBoxLink("view");
  });

  if (menuBtn) {
    menuBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      menuBtn.blur();
      setBoxMenuOpen(!menuWrapEl.classList.contains("open"));
    });
  }
  if (mNewBoxBtn) {
    mNewBoxBtn.addEventListener("click", () => {
      setBoxMenuOpen(false);
      newBoxBtn.click();
    });
  }
  if (mLockBtn) {
    mLockBtn.addEventListener("click", () => {
      setBoxMenuOpen(false);
      lockBtn.click();
    });
  }
  if (mCopyEditBtn) {
    mCopyEditBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setBoxMenuOpen(false);
      void shareBoxLink("edit", menuBtn);
    });
  }
  if (mCopyViewBtn) {
    mCopyViewBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setBoxMenuOpen(false);
      void shareBoxLink("view", menuBtn);
    });
  }
  if (mShareSingleBtn) {
    mShareSingleBtn.addEventListener("click", () => {
      setBoxMenuOpen(false);
      void shareBoxLink(undefined, menuBtn);
    });
  }
  if (mThemeBtn) {
    mThemeBtn.addEventListener("click", () => {
      setBoxMenuOpen(false);
      themeBtn.click();
    });
  }
  if (mAboutBtn) {
    mAboutBtn.addEventListener("click", () => {
      setBoxMenuOpen(false);
      aboutBtn.click();
    });
  }

  // --- Bootstrap ---
  async function init() {
    if (!window.crypto || !window.crypto.subtle) {
      showBanner("Web Crypto API requires HTTPS or localhost.");
      return;
    }

    const path = location.pathname.replace(/^\/+|\/+$/g, "");
    const hash = location.hash.startsWith("#") ? location.hash.slice(1).trim() : "";

    if (path === "box") {
      boxId = randomB64Url(16);
      boxKeyB64 = "e." + randomB64Url(32);
      history.replaceState(null, "", `/box/${boxId}#${boxKeyB64}`);
    } else if (path.startsWith("box/")) {
      const candidateId = path.slice("box/".length);
      if (!isValidId(candidateId) || !isValidPileKeyB64(hash)) {
        showBanner("Invalid box URL or missing encryption key in #fragment.");
        return;
      }
      boxId = candidateId;
      boxKeyB64 = hash;
    } else {
      showBanner("Invalid box route.");
      return;
    }

    try {
      const derived = await deriveBoxKeys(boxKeyB64);
      boxCryptoKey = derived.readKey;
      boxEditKey = derived.editKey;
      boxReadKeyB64 = derived.readKeyB64;
      boxWriteToken = derived.writeToken;
      boxReadOnly = derived.readOnly;
      boxCanShareReadOnly = derived.canShareReadOnly;
    } catch (_) {
      showBanner("Invalid encryption key.");
      return;
    }

    document.body.classList.toggle("box-read-only", boxReadOnly);
    if (roWrapEl) roWrapEl.classList.toggle("show", boxReadOnly);
    const splitShare = boxCanShareReadOnly && !boxReadOnly;
    if (mShareRow) mShareRow.hidden = !splitShare;
    if (mShareSingleBtn) mShareSingleBtn.hidden = splitShare;
    updateLockButton();
    updateStatus();
    renderAll();
    void connectWs();
  }

  void init();
})();
