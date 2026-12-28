(() => {
  "use strict";

  const MSG_STATE = 0x01;
  const MSG_PEERS = 0x02;
  const MSG_ACK = 0x03;
  const MSG_ERROR = 0x04;
  const MSG_CONFLICT = 0x05;
  const MSG_STATE_AUTH = 0x06;
  const DEBOUNCE_MS = 120;
  const DESKTOP_BP = 768;
  const MAX_PAD_TITLE_LEN = 50;
  const DEFAULT_DRAWER_W = 290;
  const MIN_DRAWER_W = 260;
  const MAX_DRAWER_W = 700;
  const DRAWER_W_KEY = "coopad_pile_w";
  const MIN_PASSPHRASE_LEN = 20;
  const LOCK_KDF = "pbkdf2-sha256";
  const LOCK_ITER = 600000;
  const REMOVE_HOLD_MS = 900;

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

  function isValidKeyB64(keyStr) {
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

  async function derivePadReadKeyB64(padKeyStr) {
    if (typeof padKeyStr !== "string") return "";
    if (padKeyStr.startsWith("e.")) {
      const seedBytes = fromB64Url(padKeyStr.slice(2));
      if (seedBytes.length !== 32) return "";
      const readKeyBytes = await sha256Labeled("coopad:read:", seedBytes);
      return "r." + toB64Url(readKeyBytes);
    }
    if (padKeyStr.startsWith("r.") && isValidRawKeyB64(padKeyStr.slice(2))) {
      return padKeyStr;
    }
    // Legacy raw pad keys have no server-enforced read-only key; never leak them to view-only piles.
    return "";
  }

  async function derivePileKeys(keyStr) {
    if (typeof keyStr !== "string" || !keyStr) throw new Error("missing key");
    if (keyStr.startsWith("e.")) {
      const seedBytes = fromB64Url(keyStr.slice(2));
      if (seedBytes.length !== 32) throw new Error("wrong key length");
      const readKeyBytes = await sha256Labeled("coopad:pile-read:", seedBytes);
      const editKeyBytes = await sha256Labeled("coopad:pile-edit:", seedBytes);
      const tokenBytes = await sha256Labeled("coopad:pile-write:", seedBytes);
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

  function parseCoopadUrl(raw) {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;

    let pathPart = "";
    let hashPart = "";
    if (/^https?:\/\//i.test(trimmed)) {
      try {
        const u = new URL(trimmed);
        pathPart = u.pathname.replace(/^\/+|\/+$/g, "");
        hashPart = u.hash.startsWith("#") ? u.hash.slice(1) : "";
      } catch (_) {
        return null;
      }
    } else {
      const idx = trimmed.indexOf("#");
      if (idx === -1) return null;
      pathPart = trimmed.slice(0, idx).replace(/^\/+|\/+$/g, "");
      hashPart = trimmed.slice(idx + 1).trim();
    }

    if (!isValidId(pathPart) || !isValidKeyB64(hashPart)) return null;
    return { id: pathPart, k: hashPart };
  }

  function sanitizePile(obj) {
    const rawPads = obj && Array.isArray(obj.pads) ? obj.pads : [];
    const seen = new Set();
    const pads = [];
    for (const item of rawPads) {
      if (!item || typeof item !== "object") continue;
      if (!isValidId(item.id) || !isValidKeyB64(item.k)) continue;
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      const t = typeof item.t === "string" ? item.t.slice(0, MAX_PAD_TITLE_LEN) : "";
      pads.push({ id: item.id, k: item.k, t });
    }
    return { pads };
  }

  function clonePile(pile) {
    return {
      pads: pile.pads.map((p) => ({ id: p.id, k: p.k, t: p.t })),
    };
  }

  function reorderPads(pads, fromId, toId, after) {
    if (!Array.isArray(pads) || !fromId || !toId || fromId === toId) return null;
    const fromIdx = pads.findIndex((p) => p.id === fromId);
    const toIdx = pads.findIndex((p) => p.id === toId);
    if (fromIdx === -1 || toIdx === -1) return null;
    const next = pads.slice();
    const [moved] = next.splice(fromIdx, 1);
    let insertIdx = next.findIndex((p) => p.id === toId);
    if (insertIdx === -1) return null;
    if (after) insertIdx += 1;
    if (insertIdx === fromIdx) return null;
    next.splice(insertIdx, 0, moved);
    return next;
  }

  function mergePileThreeWay(base, local, remote) {
    const b = sanitizePile(base);
    const l = sanitizePile(local);
    const r = sanitizePile(remote);

    const baseMap = new Map(b.pads.map((p) => [p.id, p]));
    const localMap = new Map(l.pads.map((p) => [p.id, p]));
    const remoteMap = new Map(r.pads.map((p) => [p.id, p]));

    const surviving = new Set();
    for (const bp of b.pads) {
      if (localMap.has(bp.id) && remoteMap.has(bp.id)) {
        surviving.add(bp.id);
      }
    }
    const baseOrder = b.pads.filter((p) => surviving.has(p.id)).map((p) => p.id);
    const localOrder = l.pads.filter((p) => surviving.has(p.id)).map((p) => p.id);
    const remoteOrder = r.pads.filter((p) => surviving.has(p.id)).map((p) => p.id);
    const localReordered = localOrder.some((id, i) => id !== baseOrder[i]);
    const remoteReordered = remoteOrder.some((id, i) => id !== baseOrder[i]);

    const mergeItem = (id) => {
      const bp = baseMap.get(id);
      const lp = localMap.get(id);
      const rp = remoteMap.get(id);
      const t = lp && (!bp || lp.t !== bp.t) ? lp.t : rp.t;
      return { id: rp.id, k: rp.k, t };
    };

    const merged = [];
    const seen = new Set();

    if (localReordered && !remoteReordered) {
      for (const id of localOrder) {
        merged.push(mergeItem(id));
        seen.add(id);
      }
    }

    for (const rp of r.pads) {
      if (seen.has(rp.id)) continue;
      const bp = baseMap.get(rp.id);
      const lp = localMap.get(rp.id);
      // If it existed in base and was removed locally, honor the local deletion.
      if (bp && !lp) continue;
      merged.push(mergeItem(rp.id));
      seen.add(rp.id);
    }

    for (const lp of l.pads) {
      if (seen.has(lp.id)) continue;
      // Newly added locally (not in base, not in remote).
      if (!baseMap.has(lp.id)) {
        merged.push({ id: lp.id, k: lp.k, t: lp.t });
        seen.add(lp.id);
      }
    }

    return { pads: merged };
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

  async function encryptPilePayload(pile, key, pileId, activeLock = null, editKey = null) {
    const iv = new Uint8Array(12);
    crypto.getRandomValues(iv);
    const clean = sanitizePile(pile);
    let body;
    if (editKey) {
      const viewPads = [];
      const editKeys = {};
      for (const p of clean.pads) {
        const rk = await derivePadReadKeyB64(p.k);
        viewPads.push({ id: p.id, rk, t: p.t });
        if (!p.k.startsWith("r.")) {
          editKeys[p.id] = p.k;
        }
      }
      const editIv = new Uint8Array(12);
      crypto.getRandomValues(editIv);
      const editCt = new Uint8Array(
        await crypto.subtle.encrypt(
          { name: "AES-GCM", iv: editIv, additionalData: enc.encode("pile-edit|" + pileId) },
          editKey,
          enc.encode(JSON.stringify({ keys: editKeys }))
        )
      );
      body = {
        v: 2,
        pads: viewPads,
        editBox: { iv: toB64Url(editIv), ct: toB64Url(editCt) },
      };
    } else {
      body = { pads: clean.pads };
    }
    let env = body;
    if (activeLock && activeLock.key && activeLock.saltB64) {
      const innerIv = new Uint8Array(12);
      crypto.getRandomValues(innerIv);
      const innerCt = new Uint8Array(
        await crypto.subtle.encrypt(
          { name: "AES-GCM", iv: innerIv, additionalData: enc.encode("pile-lock|" + pileId) },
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
        { name: "AES-GCM", iv, additionalData: enc.encode("pile|" + pileId) },
        key,
        payload
      )
    );
    const out = new Uint8Array(12 + ct.length);
    out.set(iv, 0);
    out.set(ct, 12);
    return out;
  }

  async function unpackPileBody(parsed, pileId, editKey = null) {
    if (parsed && parsed.v === 2 && Array.isArray(parsed.pads)) {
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
            { name: "AES-GCM", iv: editIv, additionalData: enc.encode("pile-edit|" + pileId) },
            editKey,
            editCt
          );
          const editObj = JSON.parse(dec.decode(editPlain));
          if (editObj && editObj.keys && typeof editObj.keys === "object") {
            editKeys = editObj.keys;
          }
        }
      }
      const pads = [];
      for (const vp of parsed.pads) {
        if (!vp || typeof vp !== "object") continue;
        const fromEdit = editKeys && typeof editKeys[vp.id] === "string" ? editKeys[vp.id] : "";
        const k = fromEdit || (typeof vp.rk === "string" ? vp.rk : "");
        if (!isValidId(vp.id) || !isValidKeyB64(k)) continue;
        const t = typeof vp.t === "string" ? vp.t.slice(0, MAX_PAD_TITLE_LEN) : "";
        pads.push({ id: vp.id, k, t });
      }
      return sanitizePile({ pads });
    }
    return sanitizePile(parsed);
  }

  async function decryptLockedPileEnvelope(lockMeta, passKey, pileId, editKey = null) {
    const innerIv = fromB64Url(lockMeta.iv);
    const innerCt = fromB64Url(lockMeta.ct);
    if (innerIv.length !== 12 || innerCt.length < 16) {
      throw new Error("invalid locked envelope");
    }
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: innerIv, additionalData: enc.encode("pile-lock|" + pileId) },
      passKey,
      innerCt
    );
    return unpackPileBody(JSON.parse(dec.decode(plain)), pileId, editKey);
  }

  async function decryptPilePayload(bytes, key, pileId, activeLock = null, editKey = null) {
    if (!bytes || bytes.length === 0) {
      return { pads: [] };
    }
    if (bytes.length < 28) {
      throw new Error("ciphertext too short");
    }
    const iv = bytes.slice(0, 12);
    const ct = bytes.slice(12);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: enc.encode("pile|" + pileId) },
      key,
      ct
    );
    const parsed = JSON.parse(dec.decode(plain));
    const lockMeta = extractLockMeta(parsed);
    if (lockMeta) {
      if (
        activeLock &&
        activeLock.key &&
        activeLock.saltB64 === lockMeta.salt &&
        activeLock.iter === lockMeta.iter
      ) {
        try {
          const decInner = await decryptLockedPileEnvelope(lockMeta, activeLock.key, pileId, editKey);
          return { pads: decInner.pads, lockMeta };
        } catch (_) {
          // Passphrase mismatch; fall through to request passphrase.
        }
      }
      return { lockedEnvelope: lockMeta };
    }
    return unpackPileBody(parsed, pileId, editKey);
  }

  const exportsObj = {
    parseCoopadUrl,
    sanitizePile,
    reorderPads,
    mergePileThreeWay,
    derivePadReadKeyB64,
    derivePileKeys,
    derivePassphraseKey,
    encryptPilePayload,
    decryptLockedPileEnvelope,
    decryptPilePayload,
  };
  if (typeof globalThis !== "undefined") {
    globalThis.CoopadPile = exportsObj;
  }
  if (typeof document === "undefined" || typeof window === "undefined") {
    return;
  }
  if (!window.CoopadEditor || !window.CoopadEditor.isPileMode) {
    return;
  }

  const editorApi = window.CoopadEditor;
  const banner = document.getElementById("banner");
  document.title = "coopad/pile";

  let pileId = "";
  let pileKey = null;
  let pileEditKey = null;
  let pileReadKeyB64 = "";
  let pileWriteToken = null;
  let pileReadOnly = false;
  let pileCanShareReadOnly = false;
  let pileWs = null;
  let pileConnected = false;
  let pileInitialized = false;
  let pileLocked = false;
  let pileDirty = false;
  let pileInFlight = false;
  let pileInFlightSnap = null;
  let pileInFlightJson = null;
  let pileInFlightLockSalt = "";
  let pileLockState = null;
  let pileLastSyncedLockSalt = "";
  let pileAwaitingPassphrase = false;
  let pilePendingLockedFrame = null;
  let pileLockDialogMode = "set";
  let pileLockBusy = false;
  let pileVersion = 0;
  let pileSaveTimer = null;
  let pileReconnectTimer = null;
  let pileReconnectDelay = 500;
  let pileConnectSeq = 0;

  let pileData = { pads: [] };
  let pileDataJson = JSON.stringify(pileData);
  let lastSyncedPile = { pads: [] };
  let lastSyncedPileJson = pileDataJson;
  let activePadId = "";
  let editingPadId = "";
  let draggedPadId = "";
  let pendingRemovePadId = "";

  // Build mobile open-drawer pill (visible only on narrow screens when viewing a pad)
  const mobileOpenBtn = document.createElement("button");
  mobileOpenBtn.type = "button";
  mobileOpenBtn.id = "pile-mobile-open-btn";
  mobileOpenBtn.title = "Show pile";
  mobileOpenBtn.setAttribute("aria-label", "Show pile");
  mobileOpenBtn.innerHTML =
    '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.6 18.5H3.2A1.2 1.2 0 0 1 2 17.3V2.7A1.2 1.2 0 0 1 3.2 1.5H11l1.7 1.7"/><g transform="translate(8.5 4.2) rotate(16 6.5 8.5)"><path d="M1.2 0h7.6L13 4.2v11.6a1.2 1.2 0 0 1-1.2 1.2H1.2A1.2 1.2 0 0 1 0 15.8V1.2A1.2 1.2 0 0 1 1.2 0z"/><polyline points="8.8 0 8.8 4.2 13 4.2"/></g></svg>' +
    '<span id="pile-mobile-count">0</span>';

  // Build drawer DOM
  const drawer = document.createElement("aside");
  drawer.id = "pile-drawer";
  drawer.setAttribute("aria-label", "Pile pads");
  drawer.innerHTML =
    '<div id="pile-resize-handle" class="pile-resize-handle" aria-hidden="true"></div>' +
    '<div class="pile-top">' +
      '<div class="pile-top-actions" role="toolbar" aria-label="Add pads">' +
        '<button type="button" class="bar-btn" id="pile-new-pad-btn" title="New pad in pile" aria-label="New pad in pile">' +
          '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="12" y1="18" x2="12" y2="12"/><line x1="9" y1="15" x2="15" y2="15"/></svg>' +
        '</button>' +
        '<button type="button" class="bar-btn" id="pile-add-url-btn" title="Add existing pad URL" aria-label="Add existing pad URL" aria-pressed="false">' +
          '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>' +
        '</button>' +
      '</div>' +
    '</div>' +
    '<div id="pile-status" class="pile-status" aria-live="polite" hidden></div>' +
    '<form id="pile-add-form" class="pile-add-form" hidden>' +
      '<input type="text" id="pile-add-input" autocomplete="off" spellcheck="false" placeholder="Paste coopad URL..." aria-label="Paste coopad URL">' +
      '<div class="pile-add-row">' +
        '<button type="submit" class="pile-add-submit">Add</button>' +
        '<span id="pile-add-err" class="pile-add-err" role="alert"></span>' +
      '</div>' +
    '</form>' +
    '<div id="pile-list" class="pile-list" role="list"></div>' +
    '<div id="pile-bar" role="toolbar" aria-label="Pile tools">' +
      '<span class="pile-ro-badge" id="pile-ro-badge" hidden>View only</span>' +
      '<button type="button" class="bar-btn bar-desktop-only" id="pile-new-pile-btn" title="Open a new empty pile" aria-label="Open a new empty pile">' +
        '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.6 18.5H3.2A1.2 1.2 0 0 1 2 17.3V2.7A1.2 1.2 0 0 1 3.2 1.5H11l1.7 1.7"/><g transform="translate(8.5 4.2) rotate(16 6.5 8.5)"><path d="M1.2 0h7.6L13 4.2v11.6a1.2 1.2 0 0 1-1.2 1.2H1.2A1.2 1.2 0 0 1 0 15.8V1.2A1.2 1.2 0 0 1 1.2 0z"/><polyline points="8.8 0 8.8 4.2 13 4.2"/><line x1="6.5" y1="8.7" x2="6.5" y2="13.3"/><line x1="4.2" y1="11" x2="8.8" y2="11"/></g></svg>' +
      '</button>' +
      '<button type="button" class="bar-btn bar-desktop-only" id="pile-lock-btn" title="Lock pile with passphrase" aria-label="Lock pile with passphrase" aria-pressed="false">' +
        '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>' +
      '</button>' +
      '<span class="bar-tool-wrap bar-desktop-only" id="pile-copy-wrap">' +
        '<button type="button" class="bar-btn" id="pile-copy-btn" title="Copy pile share link" aria-label="Copy pile share link" aria-expanded="false">' +
          '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>' +
        '</button>' +
        '<div class="bar-popover" role="menu" aria-label="Share pile access">' +
          '<button type="button" class="bar-pop-btn" id="pile-copy-edit-btn" role="menuitem">Edit</button>' +
          '<button type="button" class="bar-pop-btn" id="pile-copy-view-btn" role="menuitem">View</button>' +
        '</div>' +
      '</span>' +
      '<button type="button" class="bar-btn bar-desktop-only" id="pile-theme-btn" title="Toggle theme" aria-label="Toggle theme"></button>' +
      '<button type="button" class="bar-btn bar-desktop-only" id="pile-about-btn" title="About & shortcuts" aria-label="About & shortcuts">?</button>' +
      '<span class="bar-tool-wrap" id="pile-menu-wrap">' +
        '<button type="button" class="bar-btn" id="pile-menu-btn" title="Pile menu" aria-label="Pile menu" aria-expanded="false">' +
          '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="4" y1="7" x2="20" y2="7"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="17" x2="20" y2="17"/></svg>' +
        '</button>' +
        '<div id="pile-mobile-menu" role="menu" aria-label="Pile menu">' +
          '<button type="button" class="mobile-menu-item" id="pm-new-pile-btn" role="menuitem"><span class="mobile-menu-icon"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.6 18.5H3.2A1.2 1.2 0 0 1 2 17.3V2.7A1.2 1.2 0 0 1 3.2 1.5H11l1.7 1.7"/><g transform="translate(8.5 4.2) rotate(16 6.5 8.5)"><path d="M1.2 0h7.6L13 4.2v11.6a1.2 1.2 0 0 1-1.2 1.2H1.2A1.2 1.2 0 0 1 0 15.8V1.2A1.2 1.2 0 0 1 1.2 0z"/><polyline points="8.8 0 8.8 4.2 13 4.2"/><line x1="6.5" y1="8.7" x2="6.5" y2="13.3"/><line x1="4.2" y1="11" x2="8.8" y2="11"/></g></svg></span><span>New pile</span></button>' +
          '<button type="button" class="mobile-menu-item" id="pm-lock-btn" role="menuitem"><span class="mobile-menu-icon" id="pm-lock-icon"></span><span id="pm-lock-label">Lock pile</span></button>' +
          '<div class="mobile-menu-row" id="pm-share-row">' +
            '<span class="mobile-menu-row-label"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg><span>Share</span></span>' +
            '<span class="mobile-menu-pills">' +
              '<button type="button" class="mobile-pill-btn" id="pm-copy-edit-btn" role="menuitem">Edit</button>' +
              '<button type="button" class="mobile-pill-btn" id="pm-copy-view-btn" role="menuitem">View</button>' +
            '</span>' +
          '</div>' +
          '<button type="button" class="mobile-menu-item" id="pm-share-single-btn" role="menuitem" hidden><span class="mobile-menu-icon"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg></span><span>Share pile</span></button>' +
          '<div class="mobile-menu-sep" aria-hidden="true"></div>' +
          '<button type="button" class="mobile-menu-item" id="pm-theme-btn" role="menuitem"><span class="mobile-menu-icon" id="pm-theme-icon"></span><span id="pm-theme-label">Dark theme</span></button>' +
          '<button type="button" class="mobile-menu-item" id="pm-about-btn" role="menuitem"><span class="mobile-menu-icon mobile-menu-q" aria-hidden="true">?</span><span>About</span></button>' +
        '</div>' +
      '</span>' +
    '</div>';

  const pileLockDialog = document.createElement("dialog");
  pileLockDialog.id = "pile-lock-dialog";
  pileLockDialog.setAttribute("aria-labelledby", "pile-lock-title");
  pileLockDialog.innerHTML =
    '<div class="dlg-inner">' +
      '<div class="dlg-head">' +
        '<h2 id="pile-lock-title">Lock pile</h2>' +
        '<button type="button" class="dlg-close" id="pile-lock-close" aria-label="Close">&times;</button>' +
      '</div>' +
      '<p id="pile-lock-desc"></p>' +
      '<form id="pile-lock-form" novalidate>' +
        '<div class="lock-field" id="pile-lock-pass-wrap">' +
          '<label for="pile-lock-pass" id="pile-lock-pass-label">Passphrase</label>' +
          '<div class="lock-input-row">' +
            '<input type="password" id="pile-lock-pass" autocomplete="off" spellcheck="false" placeholder="Enter at least 20 characters">' +
            '<button type="button" class="bar-btn lock-eye" id="pile-lock-gen" title="Generate random passphrase" aria-label="Generate random passphrase">' +
              '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.2" fill="currentColor" stroke="none"/><circle cx="15.5" cy="8.5" r="1.2" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="8.5" cy="15.5" r="1.2" fill="currentColor" stroke="none"/><circle cx="15.5" cy="15.5" r="1.2" fill="currentColor" stroke="none"/></svg>' +
            '</button>' +
            '<button type="button" class="bar-btn lock-eye" id="pile-lock-copy" title="Copy passphrase" aria-label="Copy passphrase">' +
              '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>' +
            '</button>' +
            '<button type="button" class="bar-btn lock-eye" id="pile-lock-eye" title="Show passphrase" aria-label="Show passphrase" aria-pressed="false">' +
              '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>' +
            '</button>' +
          '</div>' +
          '<div class="lock-hint" id="pile-lock-count"></div>' +
        '</div>' +
        '<div class="lock-field" id="pile-lock-confirm-wrap">' +
          '<label for="pile-lock-confirm">Confirm passphrase</label>' +
          '<div class="lock-input-row">' +
            '<input type="password" id="pile-lock-confirm" autocomplete="off" spellcheck="false" placeholder="Re-enter passphrase">' +
            '<span class="lock-row-spacer" aria-hidden="true"></span>' +
          '</div>' +
        '</div>' +
        '<p class="lock-err" id="pile-lock-err" role="alert"></p>' +
        '<div class="lock-actions" id="pile-lock-actions-set">' +
          '<button type="button" class="dlg-btn" id="pile-lock-cancel-btn">Cancel</button>' +
          '<button type="submit" class="dlg-btn primary" id="pile-lock-submit-btn">Lock pile</button>' +
        '</div>' +
        '<div class="lock-actions" id="pile-lock-actions-unlock" hidden>' +
          '<button type="submit" class="dlg-btn primary" id="pile-lock-unlock-btn">Unlock</button>' +
        '</div>' +
        '<div class="lock-actions" id="pile-lock-actions-manage" hidden>' +
          '<button type="button" class="dlg-btn" id="pile-lock-manage-cancel-btn">Cancel</button>' +
          '<button type="button" class="dlg-btn danger" id="pile-lock-remove-btn">Remove passphrase</button>' +
        '</div>' +
      '</form>' +
    '</div>';

  const pileRemoveDialog = document.createElement("dialog");
  pileRemoveDialog.id = "pile-remove-dialog";
  pileRemoveDialog.setAttribute("aria-labelledby", "pile-remove-title");
  pileRemoveDialog.innerHTML =
    '<div class="dlg-inner">' +
      '<div class="dlg-head">' +
        '<h2 id="pile-remove-title">Remove pad from pile</h2>' +
        '<button type="button" class="dlg-close" id="pile-remove-close" aria-label="Close">&times;</button>' +
      '</div>' +
      '<p id="pile-remove-desc">The pad itself won\'t be deleted, but removing it from this pile cannot be undone.</p>' +
      '<div class="lock-actions">' +
        '<button type="button" class="dlg-btn" id="pile-remove-cancel-btn">Cancel</button>' +
        '<button type="button" class="dlg-btn danger hold-btn" id="pile-remove-confirm-btn"><span>Hold to remove</span></button>' +
      '</div>' +
    '</div>';

  const dockEl = document.getElementById("dock");
  if (dockEl) dockEl.insertBefore(mobileOpenBtn, dockEl.firstChild);
  else document.body.appendChild(mobileOpenBtn);
  document.body.appendChild(drawer);
  document.body.appendChild(pileLockDialog);
  document.body.appendChild(pileRemoveDialog);

  const mobileCountEl = document.getElementById("pile-mobile-count");
  const resizeHandle = document.getElementById("pile-resize-handle");
  const pileStatusEl = document.getElementById("pile-status");
  const addForm = document.getElementById("pile-add-form");
  const addInput = document.getElementById("pile-add-input");
  const addErrEl = document.getElementById("pile-add-err");
  const listEl = document.getElementById("pile-list");
  const pileBarEl = document.getElementById("pile-bar");
  const pileRoBadgeEl = document.getElementById("pile-ro-badge");
  const newPadBtn = document.getElementById("pile-new-pad-btn");
  const addUrlBtn = document.getElementById("pile-add-url-btn");
  const pileLockBtn = document.getElementById("pile-lock-btn");
  const pileCopyWrap = document.getElementById("pile-copy-wrap");
  const copyPileBtn = document.getElementById("pile-copy-btn");
  const copyPileEditBtn = document.getElementById("pile-copy-edit-btn");
  const copyPileViewBtn = document.getElementById("pile-copy-view-btn");
  const newPileBtn = document.getElementById("pile-new-pile-btn");
  const pileThemeBtn = document.getElementById("pile-theme-btn");
  const pileAboutBtn = document.getElementById("pile-about-btn");
  const pileMenuWrap = document.getElementById("pile-menu-wrap");
  const pileMenuBtn = document.getElementById("pile-menu-btn");
  const pmNewPileBtn = document.getElementById("pm-new-pile-btn");
  const pmLockBtn = document.getElementById("pm-lock-btn");
  const pmLockIcon = document.getElementById("pm-lock-icon");
  const pmLockLabel = document.getElementById("pm-lock-label");
  const pmShareRow = document.getElementById("pm-share-row");
  const pmCopyEditBtn = document.getElementById("pm-copy-edit-btn");
  const pmCopyViewBtn = document.getElementById("pm-copy-view-btn");
  const pmShareSingleBtn = document.getElementById("pm-share-single-btn");
  const pmThemeBtn = document.getElementById("pm-theme-btn");
  const pmThemeIcon = document.getElementById("pm-theme-icon");
  const pmThemeLabel = document.getElementById("pm-theme-label");
  const pmAboutBtn = document.getElementById("pm-about-btn");
  const pileRemoveClose = document.getElementById("pile-remove-close");
  const pileRemoveCancelBtn = document.getElementById("pile-remove-cancel-btn");
  const pileRemoveConfirmBtn = document.getElementById("pile-remove-confirm-btn");

  const pileLockTitle = document.getElementById("pile-lock-title");
  const pileLockClose = document.getElementById("pile-lock-close");
  const pileLockDesc = document.getElementById("pile-lock-desc");
  const pileLockForm = document.getElementById("pile-lock-form");
  const pileLockPassWrap = document.getElementById("pile-lock-pass-wrap");
  const pileLockPassInput = document.getElementById("pile-lock-pass");
  const pileLockGenBtn = document.getElementById("pile-lock-gen");
  const pileLockCopyBtn = document.getElementById("pile-lock-copy");
  const pileLockEyeBtn = document.getElementById("pile-lock-eye");
  const pileLockCountEl = document.getElementById("pile-lock-count");
  const pileLockConfirmWrap = document.getElementById("pile-lock-confirm-wrap");
  const pileLockConfirmInput = document.getElementById("pile-lock-confirm");
  const pileLockErrEl = document.getElementById("pile-lock-err");
  const pileLockActionsSet = document.getElementById("pile-lock-actions-set");
  const pileLockCancelBtn = document.getElementById("pile-lock-cancel-btn");
  const pileLockSubmitBtn = document.getElementById("pile-lock-submit-btn");
  const pileLockActionsUnlock = document.getElementById("pile-lock-actions-unlock");
  const pileLockUnlockBtn = document.getElementById("pile-lock-unlock-btn");
  const pileLockActionsManage = document.getElementById("pile-lock-actions-manage");
  const pileLockManageCancelBtn = document.getElementById("pile-lock-manage-cancel-btn");
  const pileLockRemoveBtn = document.getElementById("pile-lock-remove-btn");

  const UNLOCK_ICON =
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>';
  const LOCK_ICON =
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>';
  const SUN_ICON =
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>';
  const MOON_ICON =
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
  const EYE_ICON = pileLockEyeBtn.innerHTML;
  const EYE_OFF_ICON =
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" y1="2" x2="22" y2="22"/></svg>';
  const GRIP_ICON =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="9" cy="6" r="1.8"/><circle cx="15" cy="6" r="1.8"/><circle cx="9" cy="12" r="1.8"/><circle cx="15" cy="12" r="1.8"/><circle cx="9" cy="18" r="1.8"/><circle cx="15" cy="18" r="1.8"/></svg>';
  const EDIT_ICON =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>';
  const DEL_ICON =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

  function isPileBlocked() {
    return pileLocked || pileAwaitingPassphrase || pileReadOnly;
  }

  function currentPileLockSalt() {
    return pileLockState ? pileLockState.saltB64 : "";
  }

  function updatePileLockBtn() {
    const isProtected = Boolean(pileLockState || pileAwaitingPassphrase);
    pileLockBtn.innerHTML = isProtected ? LOCK_ICON : UNLOCK_ICON;
    pileLockBtn.classList.toggle("active", isProtected);
    pileLockBtn.setAttribute("aria-pressed", String(isProtected));
    const label = pileAwaitingPassphrase
      ? "Pile is locked — enter passphrase"
      : pileLockState
      ? "Pile is locked with passphrase"
      : "Lock pile with passphrase";
    pileLockBtn.title = label;
    pileLockBtn.setAttribute("aria-label", label);
    if (pmLockBtn) {
      pmLockBtn.classList.toggle("active", isProtected);
      if (pmLockIcon) pmLockIcon.innerHTML = isProtected ? LOCK_ICON : UNLOCK_ICON;
      if (pmLockLabel) {
        pmLockLabel.textContent = pileAwaitingPassphrase
          ? "Unlock pile"
          : pileLockState
          ? "Manage lock"
          : "Lock pile";
      }
    }
  }

  function updatePileMobileShareMenu() {
    if (!pmShareRow || !pmShareSingleBtn) return;
    const split = Boolean(pileCanShareReadOnly && !pileReadOnly);
    pmShareRow.hidden = !split;
    pmShareSingleBtn.hidden = split;
  }

  function setPilePassVisibility(show) {
    const type = show ? "text" : "password";
    pileLockPassInput.type = type;
    pileLockConfirmInput.type = type;
    pileLockEyeBtn.innerHTML = show ? EYE_OFF_ICON : EYE_ICON;
    pileLockEyeBtn.setAttribute("aria-pressed", String(show));
    pileLockEyeBtn.title = show ? "Hide passphrase" : "Show passphrase";
    pileLockEyeBtn.setAttribute("aria-label", pileLockEyeBtn.title);
  }

  function updatePileLockFormState() {
    if (pileLockDialogMode === "set") {
      const len = pileLockPassInput.value.length;
      const okLen = len >= MIN_PASSPHRASE_LEN;
      pileLockCountEl.textContent = okLen
        ? len + " characters (ready)"
        : len + " / " + MIN_PASSPHRASE_LEN + " characters minimum";
      pileLockCountEl.classList.toggle("ok", okLen);
      const matches = pileLockPassInput.value === pileLockConfirmInput.value;
      pileLockSubmitBtn.disabled = pileLockBusy || !okLen || !matches;
      if (pileLockCopyBtn) pileLockCopyBtn.disabled = len === 0;
      if (pileLockConfirmInput.value.length > 0 && !matches) {
        pileLockErrEl.textContent = "Passphrases do not match.";
      } else if (pileLockErrEl.textContent === "Passphrases do not match.") {
        pileLockErrEl.textContent = "";
      }
    } else if (pileLockDialogMode === "unlock") {
      pileLockUnlockBtn.disabled = pileLockBusy || pileLockPassInput.value.length === 0;
    } else {
      pileLockRemoveBtn.disabled = pileLockBusy;
      pileLockManageCancelBtn.disabled = pileLockBusy;
    }
  }

  function openPileLockDialog(mode) {
    pileLockDialogMode = mode;
    pileLockBusy = false;
    pileLockErrEl.textContent = "";
    pileLockPassInput.value = "";
    pileLockConfirmInput.value = "";
    setPilePassVisibility(false);

    const isSet = mode === "set";
    const isUnlock = mode === "unlock";
    const isManage = mode === "manage";

    pileLockClose.hidden = isUnlock;
    pileLockDialog.setAttribute("closedby", isUnlock ? "none" : "closerequest");
    pileLockPassWrap.hidden = isManage;
    if (pileLockGenBtn) pileLockGenBtn.hidden = !isSet;
    if (pileLockCopyBtn) pileLockCopyBtn.hidden = !isSet;
    pileLockConfirmWrap.hidden = !isSet;
    pileLockCountEl.hidden = !isSet;
    pileLockActionsSet.hidden = !isSet;
    pileLockActionsUnlock.hidden = !isUnlock;
    pileLockActionsManage.hidden = !isManage;

    if (isSet) {
      pileLockTitle.textContent = "Lock pile with passphrase";
      pileLockDesc.textContent =
        "Locks this pile and all editable pads inside it. Pads with their own passphrase are kept as-is.";
      pileLockPassInput.placeholder = "At least " + MIN_PASSPHRASE_LEN + " characters";
      pileLockSubmitBtn.textContent = "Lock pile";
    } else if (isUnlock) {
      pileLockTitle.textContent = "Passphrase required";
      pileLockDesc.textContent =
        "This pile is locked with a passphrase. Enter it below to unlock.";
      pileLockPassInput.placeholder = "Enter passphrase";
      pileLockUnlockBtn.textContent = "Unlock";
    } else {
      pileLockTitle.textContent = "Pile is locked";
      pileLockDesc.textContent =
        "Remove this passphrase from the pile and pads that inherited it? Pads with their own passphrase stay locked.";
      pileLockRemoveBtn.textContent = "Remove passphrase";
    }

    updatePileLockFormState();
    if (!pileLockDialog.open) pileLockDialog.showModal();
    if (!isManage) pileLockPassInput.focus();
  }

  pileLockBtn.addEventListener("click", () => {
    if (pileLocked || (pileReadOnly && !pileAwaitingPassphrase)) return;
    pileLockBtn.blur();
    if (pileAwaitingPassphrase) openPileLockDialog("unlock");
    else if (pileLockState) openPileLockDialog("manage");
    else openPileLockDialog("set");
  });
  pileLockClose.addEventListener("click", () => {
    if (!pileAwaitingPassphrase && !pileLockBusy) pileLockDialog.close();
  });
  pileLockCancelBtn.addEventListener("click", () => {
    if (!pileLockBusy) pileLockDialog.close();
  });
  pileLockManageCancelBtn.addEventListener("click", () => {
    if (!pileLockBusy) pileLockDialog.close();
  });
  pileLockDialog.addEventListener("cancel", (e) => {
    if (pileAwaitingPassphrase || pileLockBusy) e.preventDefault();
  });
  pileLockDialog.addEventListener("close", () => {
    if (pileAwaitingPassphrase && !pileLockDialog.open) {
      pileLockDialog.showModal();
      pileLockPassInput.focus();
    }
  });
  let pileLockBackdropDown = false;
  pileLockDialog.addEventListener("pointerdown", (e) => {
    pileLockBackdropDown = e.target === pileLockDialog;
  });
  pileLockDialog.addEventListener("click", (e) => {
    if (pileLockBackdropDown && e.target === pileLockDialog && !pileAwaitingPassphrase && !pileLockBusy) {
      pileLockDialog.close();
    }
    pileLockBackdropDown = false;
  });
  pileLockEyeBtn.addEventListener("click", () => {
    setPilePassVisibility(pileLockPassInput.type === "password");
  });
  pileLockPassInput.addEventListener("input", updatePileLockFormState);
  pileLockConfirmInput.addEventListener("input", updatePileLockFormState);
  if (window.CoopadLock && typeof window.CoopadLock.bindPassphraseGenerator === "function") {
    window.CoopadLock.bindPassphraseGenerator({
      genBtn: pileLockGenBtn,
      copyBtn: pileLockCopyBtn,
      passInput: pileLockPassInput,
      confirmInput: pileLockConfirmInput,
      setVisibility: setPilePassVisibility,
      onUpdate: updatePileLockFormState,
    });
  }

  if (window.CoopadLock && typeof window.CoopadLock.registerParentResponder === "function") {
    window.CoopadLock.registerParentResponder((msg) => {
      if (!pileLockState || !pileInitialized || pileAwaitingPassphrase) return null;
      if (msg.kind === "pad") {
        const owns = Boolean(msg.id && pileData.pads.some((p) => p.id === msg.id));
        const sameSalt = Boolean(msg.saltB64 && msg.saltB64 === pileLockState.saltB64);
        if (owns || sameSalt) return pileLockState;
      }
      return null;
    });
  }

  pileLockForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (pileLockBusy) return;

    if (pileLockDialogMode === "set") {
      const pass = pileLockPassInput.value;
      if (pass.length < MIN_PASSPHRASE_LEN) {
        pileLockErrEl.textContent = "Passphrase must be at least " + MIN_PASSPHRASE_LEN + " characters.";
        return;
      }
      if (pass !== pileLockConfirmInput.value) {
        pileLockErrEl.textContent = "Passphrases do not match.";
        return;
      }
      pileLockBusy = true;
      pileLockErrEl.textContent = "";
      pileLockSubmitBtn.textContent = "Locking...";
      updatePileLockFormState();
      try {
        const saltBytes = new Uint8Array(16);
        crypto.getRandomValues(saltBytes);
        const key = await derivePassphraseKey(pass, saltBytes, LOCK_ITER);
        const nextLock = { key, saltB64: toB64Url(saltBytes), iter: LOCK_ITER };
        pileLockState = nextLock;
        pileLockPassInput.value = "";
        pileLockConfirmInput.value = "";
        updatePileLockBtn();
        schedulePileSave(true);

        let updatedPads = 0;
        let failedPads = 0;
        if (typeof editorApi.applyParentLock === "function") {
          const curRes = await editorApi.applyParentLock(nextLock, null);
          if (curRes && curRes.status === "updated") updatedPads++;
        }
        if (window.CoopadLock && typeof window.CoopadLock.cascadeLockToPads === "function") {
          const res = await window.CoopadLock.cascadeLockToPads({
            pads: pileData.pads,
            skipPadId: activePadId,
            targetLock: nextLock,
            onProgress: ({ done, total }) => {
              if (total > 0 && done < total) {
                pileLockSubmitBtn.textContent = "Locking pads " + (done + 1) + "/" + total + "...";
              }
            },
          });
          updatedPads += res.updated;
          failedPads += res.failed;
        }
        pileLockDialog.close();
        const msg = failedPads > 0
          ? "Pile locked (" + updatedPads + " pads updated, " + failedPads + " failed)"
          : updatedPads > 0
          ? "Pile & " + updatedPads + (updatedPads === 1 ? " pad locked" : " pads locked")
          : "Pile locked";
        editorApi.showToast(msg, pileLockBtn);
      } catch (err) {
        pileLockErrEl.textContent = "Could not derive key: " + err.message;
      } finally {
        pileLockBusy = false;
        pileLockSubmitBtn.textContent = "Lock pile";
        updatePileLockFormState();
      }
    } else if (pileLockDialogMode === "unlock") {
      const pass = pileLockPassInput.value;
      if (!pass || !pilePendingLockedFrame) return;
      pileLockBusy = true;
      pileLockErrEl.textContent = "";
      pileLockUnlockBtn.textContent = "Unlocking...";
      updatePileLockFormState();
      try {
        const env = pilePendingLockedFrame.env;
        const saltBytes = fromB64Url(env.salt);
        const key = await derivePassphraseKey(pass, saltBytes, env.iter);
        const decInner = await decryptLockedPileEnvelope(env, key, pileId, pileEditKey);
        pileLockState = { key, saltB64: env.salt, iter: env.iter };
        pileLastSyncedLockSalt = env.salt;
        pileAwaitingPassphrase = false;
        pilePendingLockedFrame = null;
        pileLockPassInput.value = "";
        pileData = clonePile(decInner);
        pileDataJson = JSON.stringify(pileData);
        lastSyncedPile = clonePile(decInner);
        lastSyncedPileJson = pileDataJson;
        updatePileLockBtn();
        pileLockDialog.close();
        renderPileList();
        editorApi.closePad("No pad selected. Select a pad from the pile drawer or create a new one.");
      } catch (_) {
        pileLockErrEl.textContent = "Incorrect passphrase.";
        pileLockPassInput.select();
      } finally {
        pileLockBusy = false;
        pileLockUnlockBtn.textContent = "Unlock";
        updatePileLockFormState();
      }
    }
  });

  pileLockRemoveBtn.addEventListener("click", async () => {
    if (!pileLockState || pileLockBusy) return;
    const prevLock = pileLockState;
    pileLockBusy = true;
    pileLockRemoveBtn.textContent = "Removing...";
    updatePileLockFormState();
    try {
      pileLockState = null;
      updatePileLockBtn();
      schedulePileSave(true);

      let updatedPads = 0;
      let failedPads = 0;
      if (typeof editorApi.applyParentLock === "function") {
        const curRes = await editorApi.applyParentLock(null, prevLock);
        if (curRes && curRes.status === "updated") updatedPads++;
      }
      if (window.CoopadLock && typeof window.CoopadLock.cascadeLockToPads === "function") {
        const res = await window.CoopadLock.cascadeLockToPads({
          pads: pileData.pads,
          skipPadId: activePadId,
          targetLock: null,
          prevLock,
          onProgress: ({ done, total }) => {
            if (total > 0 && done < total) {
              pileLockRemoveBtn.textContent = "Unlocking pads " + (done + 1) + "/" + total + "...";
            }
          },
        });
        updatedPads += res.updated;
        failedPads += res.failed;
      }
      pileLockDialog.close();
      const msg = failedPads > 0
        ? "Pile unlocked (" + updatedPads + " pads updated, " + failedPads + " failed)"
        : updatedPads > 0
        ? "Pile & " + updatedPads + (updatedPads === 1 ? " pad unlocked" : " pads unlocked")
        : "Passphrase removed";
      editorApi.showToast(msg, pileLockBtn);
    } finally {
      pileLockBusy = false;
      pileLockRemoveBtn.textContent = "Remove passphrase";
      updatePileLockFormState();
    }
  });

  function showBanner(msg) {
    if (!banner) return;
    banner.textContent = msg;
    banner.classList.add("show");
  }

  function minDrawerWidth() {
    const barW = pileBarEl ? Math.ceil(pileBarEl.getBoundingClientRect().width) + 48 : 0;
    return Math.max(MIN_DRAWER_W, barW);
  }

  function clampDrawerWidth(w) {
    const minW = minDrawerWidth();
    const maxW = Math.max(minW, Math.min(MAX_DRAWER_W, Math.floor(window.innerWidth * 0.5)));
    return Math.round(Math.max(minW, Math.min(maxW, w)));
  }

  let drawerPreferredW = DEFAULT_DRAWER_W;

  function applyDrawerWidth(w, persist) {
    const clamped = clampDrawerWidth(w);
    document.documentElement.style.setProperty("--pile-drawer-w", clamped + "px");
    if (persist) {
      drawerPreferredW = clamped;
      try {
        localStorage.setItem(DRAWER_W_KEY, String(clamped));
      } catch (_) {}
    }
    if (editorApi.syncLayout) editorApi.syncLayout();
  }

  try {
    const savedW = parseInt(localStorage.getItem(DRAWER_W_KEY) || "", 10);
    if (Number.isFinite(savedW) && savedW >= MIN_DRAWER_W) {
      drawerPreferredW = savedW;
      applyDrawerWidth(savedW, false);
    }
  } catch (_) {}

  window.addEventListener("resize", () => {
    if (window.innerWidth >= DESKTOP_BP) {
      applyDrawerWidth(drawerPreferredW, false);
    }
  });

  let resizingDrawer = false;
  let resizeStartX = 0;
  let resizeStartW = DEFAULT_DRAWER_W;

  resizeHandle.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || window.innerWidth < DESKTOP_BP) return;
    e.preventDefault();
    resizingDrawer = true;
    resizeStartX = e.clientX;
    resizeStartW = drawer.getBoundingClientRect().width || DEFAULT_DRAWER_W;
    document.body.classList.add("pile-resizing");
    resizeHandle.classList.add("active");
    if (resizeHandle.setPointerCapture) {
      try {
        resizeHandle.setPointerCapture(e.pointerId);
      } catch (_) {}
    }
  });
  resizeHandle.addEventListener("pointermove", (e) => {
    if (!resizingDrawer) return;
    const nextW = resizeStartW + (resizeStartX - e.clientX);
    applyDrawerWidth(nextW, false);
  });
  function stopDrawerResize() {
    if (!resizingDrawer) return;
    resizingDrawer = false;
    document.body.classList.remove("pile-resizing");
    resizeHandle.classList.remove("active");
    const curW = drawer.getBoundingClientRect().width || DEFAULT_DRAWER_W;
    applyDrawerWidth(curW, true);
  }
  resizeHandle.addEventListener("pointerup", stopDrawerResize);
  resizeHandle.addEventListener("pointercancel", stopDrawerResize);
  resizeHandle.addEventListener("dblclick", () => {
    applyDrawerWidth(DEFAULT_DRAWER_W, true);
  });

  function setMobileDrawerOpen(open) {
    document.body.classList.toggle("pile-mobile-drawer", open);
    if (editorApi.syncLayout) editorApi.syncLayout();
  }

  setMobileDrawerOpen(true);

  mobileOpenBtn.addEventListener("click", () => setMobileDrawerOpen(true));

  editorApi.onUnlockCancel = () => {
    selectSeq++;
    activePadId = "";
    if (window.innerWidth < DESKTOP_BP) setMobileDrawerOpen(true);
    renderPileList();
  };

  if (editorApi.syncLayout) editorApi.syncLayout();

  function clearDropIndicators() {
    for (const el of listEl.querySelectorAll(".pile-item.drop-before, .pile-item.drop-after, .pile-item.dragging")) {
      el.classList.remove("drop-before", "drop-after", "dragging");
    }
  }

  function refreshPileJson() {
    pileDataJson = JSON.stringify(pileData);
  }

  function renderPileList() {
    mobileCountEl.textContent = String(pileData.pads.length);
    listEl.innerHTML = "";
    if (pileAwaitingPassphrase) {
      const empty = document.createElement("div");
      empty.className = "pile-empty";
      empty.textContent = "Pile is locked — enter passphrase to unlock.";
      listEl.appendChild(empty);
      return;
    }
    if (pileData.pads.length === 0) {
      const empty = document.createElement("div");
      empty.className = "pile-empty";
      empty.textContent = pileReadOnly
        ? "No pads in this pile yet."
        : "No pads yet. Create a new pad or paste an existing coopad URL.";
      listEl.appendChild(empty);
      return;
    }

    const canDrag = !editingPadId && !isPileBlocked() && pileData.pads.length > 1;

    for (const item of pileData.pads) {
      const row = document.createElement("div");
      row.className = "pile-item" + (item.id === activePadId ? " active" : "");
      row.setAttribute("role", "listitem");
      row.dataset.padId = item.id;

      if (editingPadId === item.id) {
        const input = document.createElement("input");
        input.type = "text";
        input.className = "pile-rename-input";
        input.maxLength = MAX_PAD_TITLE_LEN;
        input.value = item.t;
        input.placeholder = item.id.slice(0, 10);
        input.setAttribute("aria-label", "Pad title");

        let finished = false;
        const commit = (save) => {
          if (finished) return;
          finished = true;
          editingPadId = "";
          if (save) {
            const nextTitle = input.value.trim().slice(0, MAX_PAD_TITLE_LEN);
            if (nextTitle !== item.t) {
              item.t = nextTitle;
              refreshPileJson();
              schedulePileSave(true);
            }
          }
          renderPileList();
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
        row.appendChild(input);
        listEl.appendChild(row);
        setTimeout(() => {
          input.focus();
          input.select();
        }, 0);
        continue;
      }

      if (canDrag) {
        row.draggable = true;
        row.classList.add("draggable");
        const grip = document.createElement("span");
        grip.className = "pile-drag-handle";
        grip.title = "Drag to reorder";
        grip.setAttribute("aria-hidden", "true");
        grip.innerHTML = GRIP_ICON;
        row.appendChild(grip);

        row.addEventListener("dragstart", (e) => {
          draggedPadId = item.id;
          row.classList.add("dragging");
          if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", item.id);
          }
        });
        row.addEventListener("dragover", (e) => {
          if (!draggedPadId || draggedPadId === item.id) return;
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
          const rect = row.getBoundingClientRect();
          const after = e.clientY >= rect.top + rect.height / 2;
          for (const el of listEl.querySelectorAll(".pile-item.drop-before, .pile-item.drop-after")) {
            if (el !== row) el.classList.remove("drop-before", "drop-after");
          }
          row.classList.toggle("drop-before", !after);
          row.classList.toggle("drop-after", after);
        });
        row.addEventListener("dragleave", () => {
          row.classList.remove("drop-before", "drop-after");
        });
        row.addEventListener("drop", (e) => {
          e.preventDefault();
          const fromId = draggedPadId || (e.dataTransfer ? e.dataTransfer.getData("text/plain") : "");
          const rect = row.getBoundingClientRect();
          const after = e.clientY >= rect.top + rect.height / 2;
          draggedPadId = "";
          clearDropIndicators();
          const reordered = reorderPads(pileData.pads, fromId, item.id, after);
          if (reordered) {
            pileData.pads = reordered;
            refreshPileJson();
            schedulePileSave(true);
            renderPileList();
          }
        });
        row.addEventListener("dragend", () => {
          draggedPadId = "";
          clearDropIndicators();
        });
      }

      const mainBtn = document.createElement("button");
      mainBtn.type = "button";
      mainBtn.className = "pile-item-btn";
      if (item.t) {
        mainBtn.textContent = item.t;
        mainBtn.title = item.t + " (" + item.id + ")";
      } else {
        mainBtn.textContent = item.id.slice(0, 10);
        mainBtn.classList.add("untitled");
        mainBtn.title = item.id;
      }
      mainBtn.addEventListener("click", () => {
        if (window.innerWidth < DESKTOP_BP) setMobileDrawerOpen(false);
        selectPad(item.id);
      });
      mainBtn.addEventListener("dblclick", (e) => {
        if (isPileBlocked()) return;
        e.preventDefault();
        editingPadId = item.id;
        renderPileList();
      });

      const actions = document.createElement("span");
      actions.className = "pile-item-actions";

      const renameBtn = document.createElement("button");
      renameBtn.type = "button";
      renameBtn.className = "pile-act-btn";
      renameBtn.title = "Rename pad in pile";
      renameBtn.setAttribute("aria-label", "Rename pad in pile");
      renameBtn.innerHTML = EDIT_ICON;
      renameBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        editingPadId = item.id;
        renderPileList();
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "pile-act-btn danger";
      delBtn.title = "Remove from pile";
      delBtn.setAttribute("aria-label", "Remove from pile");
      delBtn.innerHTML = DEL_ICON;
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        confirmRemovePad(item.id);
      });

      actions.appendChild(renameBtn);
      actions.appendChild(delBtn);

      row.appendChild(mainBtn);
      row.appendChild(actions);
      listEl.appendChild(row);
    }
  }

  let selectSeq = 0;

  async function selectPad(id) {
    const item = pileData.pads.find((p) => p.id === id);
    if (!item) return;
    if (activePadId === item.id && editorApi.getActivePadId() === item.id) return;
    const seq = ++selectSeq;
    activePadId = item.id;
    renderPileList();
    try {
      const opened = await editorApi.openPad(item.id, item.k, pileLockState);
      if (opened === false || seq !== selectSeq) return;
    } catch (err) {
      if (seq !== selectSeq) return;
      showBanner("Could not open pad: " + err.message);
    }
  }

  let removeHoldTimer = null;

  function cancelRemoveHold() {
    if (removeHoldTimer) {
      clearTimeout(removeHoldTimer);
      removeHoldTimer = null;
    }
    pileRemoveConfirmBtn.classList.remove("holding");
  }

  function startRemoveHold() {
    if (!pendingRemovePadId || removeHoldTimer) return;
    pileRemoveConfirmBtn.classList.add("holding");
    removeHoldTimer = setTimeout(() => {
      removeHoldTimer = null;
      const id = pendingRemovePadId;
      closeRemoveDialog();
      if (id) removePad(id);
    }, REMOVE_HOLD_MS);
  }

  function closeRemoveDialog() {
    cancelRemoveHold();
    pendingRemovePadId = "";
    if (pileRemoveDialog.open) pileRemoveDialog.close();
  }

  function confirmRemovePad(id) {
    if (isPileBlocked()) return;
    if (!pileData.pads.some((p) => p.id === id)) return;
    cancelRemoveHold();
    pendingRemovePadId = id;
    if (!pileRemoveDialog.open) pileRemoveDialog.showModal();
    pileRemoveCancelBtn.focus();
  }

  pileRemoveClose.addEventListener("click", closeRemoveDialog);
  pileRemoveCancelBtn.addEventListener("click", closeRemoveDialog);
  pileRemoveDialog.addEventListener("close", () => {
    cancelRemoveHold();
    pendingRemovePadId = "";
  });
  let pileRemoveBackdropDown = false;
  pileRemoveDialog.addEventListener("pointerdown", (e) => {
    pileRemoveBackdropDown = e.target === pileRemoveDialog;
  });
  pileRemoveDialog.addEventListener("click", (e) => {
    if (pileRemoveBackdropDown && e.target === pileRemoveDialog) {
      closeRemoveDialog();
    }
    pileRemoveBackdropDown = false;
  });
  pileRemoveConfirmBtn.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    startRemoveHold();
  });
  pileRemoveConfirmBtn.addEventListener("pointerup", cancelRemoveHold);
  pileRemoveConfirmBtn.addEventListener("pointerleave", cancelRemoveHold);
  pileRemoveConfirmBtn.addEventListener("pointercancel", cancelRemoveHold);
  pileRemoveConfirmBtn.addEventListener("blur", cancelRemoveHold);
  pileRemoveConfirmBtn.addEventListener("contextmenu", (e) => e.preventDefault());
  pileRemoveConfirmBtn.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (!e.repeat) startRemoveHold();
    }
  });
  pileRemoveConfirmBtn.addEventListener("keyup", (e) => {
    if (e.key === "Enter" || e.key === " ") cancelRemoveHold();
  });
  window.addEventListener("pointerup", cancelRemoveHold);
  window.addEventListener("pointercancel", cancelRemoveHold);

  async function removePad(id) {
    if (isPileBlocked()) return;
    const idx = pileData.pads.findIndex((p) => p.id === id);
    if (idx === -1) return;
    pileData.pads.splice(idx, 1);
    const wasActive = activePadId === id;
    refreshPileJson();
    schedulePileSave(true);
    if (wasActive) {
      selectSeq++;
      activePadId = "";
      if (window.innerWidth < DESKTOP_BP) setMobileDrawerOpen(true);
      renderPileList();
      await editorApi.closePad(
        "No pad selected. Create a new pad or paste a coopad URL in the pile drawer."
      );
      return;
    }
    renderPileList();
  }

  function setAddFormOpen(open) {
    addForm.hidden = !open;
    addUrlBtn.classList.toggle("active", open);
    addUrlBtn.setAttribute("aria-pressed", String(open));
    addErrEl.textContent = "";
    if (open) {
      addInput.value = "";
      addInput.focus();
    }
  }

  newPadBtn.addEventListener("click", async () => {
    if (isPileBlocked()) return;
    const id = randomB64Url(16);
    const k = "e." + randomB64Url(32);
    pileData.pads.unshift({ id, k, t: "" });
    refreshPileJson();
    schedulePileSave(true);
    setAddFormOpen(false);
    editingPadId = id;
    await selectPad(id);
  });

  addUrlBtn.addEventListener("click", () => {
    if (isPileBlocked()) return;
    setAddFormOpen(addForm.hidden);
  });

  addForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (isPileBlocked()) return;
    const parsed = parseCoopadUrl(addInput.value);
    if (!parsed) {
      addErrEl.textContent = "Invalid coopad URL (must include #key).";
      addInput.focus();
      return;
    }
    const existing = pileData.pads.find((p) => p.id === parsed.id);
    if (existing) {
      setAddFormOpen(false);
      if (window.innerWidth < DESKTOP_BP) setMobileDrawerOpen(false);
      await selectPad(existing.id);
      return;
    }
    pileData.pads.unshift({ id: parsed.id, k: parsed.k, t: "" });
    refreshPileJson();
    schedulePileSave(true);
    setAddFormOpen(false);
    if (window.innerWidth < DESKTOP_BP) setMobileDrawerOpen(false);
    await selectPad(parsed.id);
  });

  addInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      setAddFormOpen(false);
    }
  });

  function setPileCopyMenuOpen(open) {
    pileCopyWrap.classList.toggle("open", open);
    copyPileBtn.classList.toggle("active", open);
    copyPileBtn.setAttribute("aria-expanded", String(open));
  }

  function updatePileMobileTheme() {
    const isDark = document.documentElement.dataset.theme === "dark";
    const label = isDark ? "Light theme" : "Dark theme";
    const icon = isDark ? SUN_ICON : MOON_ICON;
    if (pileThemeBtn) {
      pileThemeBtn.innerHTML = icon;
      pileThemeBtn.title = "Switch to " + label.toLowerCase();
      pileThemeBtn.setAttribute("aria-label", pileThemeBtn.title);
    }
    if (pmThemeIcon) pmThemeIcon.innerHTML = icon;
    if (pmThemeLabel) pmThemeLabel.textContent = label;
  }

  if (typeof MutationObserver === "function") {
    new MutationObserver(updatePileMobileTheme).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
  }
  if (pileThemeBtn) {
    pileThemeBtn.addEventListener("click", () => {
      const themeBtnEl = document.getElementById("theme-btn");
      if (themeBtnEl) themeBtnEl.click();
      pileThemeBtn.blur();
    });
  }
  if (pileAboutBtn) {
    pileAboutBtn.addEventListener("click", () => {
      const aboutBtnEl = document.getElementById("about-btn");
      if (aboutBtnEl) aboutBtnEl.click();
      pileAboutBtn.blur();
    });
  }

  function setPileMobileMenuOpen(open) {
    if (!pileMenuWrap || !pileMenuBtn) return;
    if (open) updatePileMobileTheme();
    pileMenuWrap.classList.toggle("open", open);
    pileMenuBtn.classList.toggle("active", open);
    pileMenuBtn.setAttribute("aria-expanded", String(open));
  }

  if (pileMenuBtn) {
    pileMenuBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setPileCopyMenuOpen(false);
      setPileMobileMenuOpen(!pileMenuWrap.classList.contains("open"));
      pileMenuBtn.blur();
    });
  }
  if (pmNewPileBtn) {
    pmNewPileBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setPileMobileMenuOpen(false);
      window.open("/pile", "_blank", "noopener");
    });
  }
  if (pmLockBtn) {
    pmLockBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setPileMobileMenuOpen(false);
      pileLockBtn.click();
    });
  }
  if (pmCopyEditBtn) {
    pmCopyEditBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setPileMobileMenuOpen(false);
      sharePileLink("edit");
    });
  }
  if (pmCopyViewBtn) {
    pmCopyViewBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setPileMobileMenuOpen(false);
      sharePileLink("view");
    });
  }
  if (pmShareSingleBtn) {
    pmShareSingleBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setPileMobileMenuOpen(false);
      sharePileLink();
    });
  }
  if (pmThemeBtn) {
    pmThemeBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setPileMobileMenuOpen(false);
      const themeBtnEl = document.getElementById("theme-btn");
      if (themeBtnEl) themeBtnEl.click();
      updatePileMobileTheme();
    });
  }
  if (pmAboutBtn) {
    pmAboutBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setPileMobileMenuOpen(false);
      const aboutBtnEl = document.getElementById("about-btn");
      if (aboutBtnEl) aboutBtnEl.click();
    });
  }

  window.addEventListener("pointerdown", (ev) => {
    if (pileCopyWrap.classList.contains("open") && !pileCopyWrap.contains(ev.target)) {
      setPileCopyMenuOpen(false);
    }
    if (pileMenuWrap && pileMenuWrap.classList.contains("open") && !pileMenuWrap.contains(ev.target)) {
      setPileMobileMenuOpen(false);
    }
  });
  window.addEventListener("keydown", (ev) => {
    if (
      ev.key === "Escape" &&
      (pileCopyWrap.classList.contains("open") || (pileMenuWrap && pileMenuWrap.classList.contains("open")))
    ) {
      setPileCopyMenuOpen(false);
      setPileMobileMenuOpen(false);
    }
  });

  async function copyOrSharePileUrl(shareUrl, copiedMsg) {
    const isTouchDevice =
      (window.matchMedia && window.matchMedia("(pointer: coarse)").matches) ||
      /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || "");
    if (isTouchDevice && typeof navigator.share === "function") {
      try {
        await navigator.share({ title: "coopad pile", url: shareUrl });
        if (copiedMsg && editorApi.showToast) editorApi.showToast(copiedMsg, copyPileBtn);
        return;
      } catch (err) {
        if (err && err.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
      if (editorApi.showToast) editorApi.showToast(copiedMsg || "Pile link copied", copyPileBtn);
    } catch (_) {
      prompt("Copy this private pile URL:", shareUrl);
    }
  }

  async function sharePileLink(mode) {
    if (mode === "view" && pileCanShareReadOnly && pileReadKeyB64) {
      if (pileVersion === 0 && !pileReadOnly && pileWriteToken && pileConnected && pileInitialized) {
        pileDirty = true;
        await flushPileSave();
      }
      const viewUrl = location.origin + "/pile/" + pileId + "#r." + pileReadKeyB64;
      await copyOrSharePileUrl(viewUrl, "View-only pile link copied");
      return;
    }
    const msg = pileReadOnly
      ? "View-only pile link copied"
      : pileCanShareReadOnly
      ? "Pile edit link copied"
      : "Pile link copied";
    await copyOrSharePileUrl(location.href, msg);
  }

  copyPileBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    copyPileBtn.blur();
    if (pileCanShareReadOnly && !pileReadOnly) {
      setPileCopyMenuOpen(!pileCopyWrap.classList.contains("open"));
    } else {
      sharePileLink();
    }
  });
  copyPileEditBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    setPileCopyMenuOpen(false);
    sharePileLink("edit");
  });
  copyPileViewBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    setPileCopyMenuOpen(false);
    sharePileLink("view");
  });

  newPileBtn.addEventListener("click", () => {
    window.open("/pile", "_blank", "noopener");
  });

  function setPileStatus(text) {
    pileStatusEl.textContent = text;
    pileStatusEl.hidden = !text;
  }

  function schedulePileSave(immediate) {
    if (isPileBlocked()) return;
    pileDirty = true;
    if (pileSaveTimer) {
      clearTimeout(pileSaveTimer);
      pileSaveTimer = null;
    }
    if (!pileConnected || !pileInitialized) return;
    if (immediate) flushPileSave();
    else pileSaveTimer = setTimeout(flushPileSave, DEBOUNCE_MS);
  }

  async function flushPileSave() {
    if (pileSaveTimer) {
      clearTimeout(pileSaveTimer);
      pileSaveTimer = null;
    }
    if (isPileBlocked() || !pileConnected || !pileInitialized || !pileWs || pileWs.readyState !== WebSocket.OPEN) {
      return;
    }
    if (pileInFlight) return;
    const lockSaltSnap = currentPileLockSalt();
    const lockSnap = pileLockState;
    if (pileDataJson === lastSyncedPileJson && lockSaltSnap === pileLastSyncedLockSalt && !pileDirty) return;

    const snap = clonePile(pileData);
    const snapJson = JSON.stringify(snap);
    pileInFlight = true;
    pileInFlightSnap = snap;
    pileInFlightJson = snapJson;
    pileInFlightLockSalt = lockSaltSnap;
    pileDirty = false;

    try {
      const ct = await encryptPilePayload(snap, pileKey, pileId, lockSnap, pileEditKey);
      if (!pileWs || pileWs.readyState !== WebSocket.OPEN) {
        pileInFlight = false;
        pileInFlightSnap = null;
        pileInFlightJson = null;
        pileInFlightLockSalt = "";
        pileDirty = true;
        return;
      }
      let frame;
      if (pileWriteToken) {
        frame = new Uint8Array(9 + pileWriteToken.length + ct.length);
        frame[0] = MSG_STATE_AUTH;
        new DataView(frame.buffer).setBigUint64(1, BigInt(pileVersion), false);
        frame.set(pileWriteToken, 9);
        frame.set(ct, 9 + pileWriteToken.length);
      } else {
        frame = new Uint8Array(9 + ct.length);
        frame[0] = MSG_STATE;
        new DataView(frame.buffer).setBigUint64(1, BigInt(pileVersion), false);
        frame.set(ct, 9);
      }
      pileWs.send(frame);
    } catch (err) {
      pileInFlight = false;
      pileInFlightSnap = null;
      pileInFlightJson = null;
      pileInFlightLockSalt = "";
      pileDirty = true;
      showBanner("Pile encryption error: " + err.message);
    }
  }

  function enterPilePassphraseLockView(version, env) {
    pileAwaitingPassphrase = true;
    pilePendingLockedFrame = { version, env };
    pileLockState = null;
    pileLastSyncedLockSalt = env.salt;
    pileDirty = false;
    pileInFlight = false;
    pileInFlightSnap = null;
    pileInFlightJson = null;
    pileInFlightLockSalt = "";
    if (pileSaveTimer) {
      clearTimeout(pileSaveTimer);
      pileSaveTimer = null;
    }
    closeRemoveDialog();
    setAddFormOpen(false);
    editingPadId = "";
    selectSeq++;
    activePadId = "";
    pileData = { pads: [] };
    pileDataJson = JSON.stringify(pileData);
    lastSyncedPile = { pads: [] };
    lastSyncedPileJson = pileDataJson;
    updatePileLockBtn();
    setMobileDrawerOpen(true);
    renderPileList();
    editorApi.closePad("This pile is locked with a passphrase.");
    openPileLockDialog("unlock");
  }

  async function handlePileStateFrame(version, ctBytes) {
    let remote;
    try {
      remote = await decryptPilePayload(ctBytes, pileKey, pileId, pileLockState, pileEditKey);
    } catch (_) {
      pileLocked = true;
      showBanner("Decryption failed: the pile encryption key in this URL is invalid or corrupted.");
      return;
    }

    pileVersion = version;
    const wasInit = !pileInitialized;
    pileInitialized = true;

    if (remote.lockedEnvelope) {
      if (window.CoopadLock && typeof window.CoopadLock.requestParentLock === "function") {
        const busLock = await window.CoopadLock.requestParentLock({
          kind: "pile",
          id: pileId,
          saltB64: remote.lockedEnvelope.salt,
        });
        if (
          busLock &&
          busLock.key &&
          busLock.saltB64 === remote.lockedEnvelope.salt &&
          busLock.iter === remote.lockedEnvelope.iter
        ) {
          try {
            const decInner = await decryptLockedPileEnvelope(
              remote.lockedEnvelope,
              busLock.key,
              pileId,
              pileEditKey
            );
            pileLockState = busLock;
            remote = { pads: decInner.pads, lockMeta: remote.lockedEnvelope };
          } catch (_) {}
        }
      }
      if (remote.lockedEnvelope) {
        enterPilePassphraseLockView(version, remote.lockedEnvelope);
        return;
      }
    }

    let inheritedFromBox = false;
    if (remote.lockMeta) {
      pileLastSyncedLockSalt = remote.lockMeta.salt;
      updatePileLockBtn();
    } else if (wasInit && !pileReadOnly && window.CoopadLock && typeof window.CoopadLock.requestParentLock === "function") {
      const boxLock = await window.CoopadLock.requestParentLock({
        kind: "pile",
        id: pileId,
        saltB64: "",
      });
      if (boxLock && boxLock.key && boxLock.saltB64 && boxLock.iter) {
        pileLockState = boxLock;
        pileLastSyncedLockSalt = "";
        inheritedFromBox = true;
        updatePileLockBtn();
      } else {
        pileLastSyncedLockSalt = "";
      }
    } else if (pileLockState && !pileInFlight && !pileDirty) {
      pileLockState = null;
      pileLastSyncedLockSalt = "";
      updatePileLockBtn();
    } else if (!remote.lockMeta) {
      pileLastSyncedLockSalt = "";
    }

    if (pileAwaitingPassphrase) {
      pileAwaitingPassphrase = false;
      pilePendingLockedFrame = null;
      updatePileLockBtn();
      if (pileLockDialog.open && pileLockDialogMode === "unlock") pileLockDialog.close();
      editorApi.closePad("No pad selected. Select a pad from the pile drawer or create a new one.");
    }

    const remoteClean = { pads: remote.pads };
    const remoteJson = JSON.stringify(remoteClean);

    let needResave = false;
    if (wasInit && !pileDirty && !pileInFlight) {
      pileData = clonePile(remoteClean);
      pileDataJson = remoteJson;
      lastSyncedPile = clonePile(remoteClean);
      lastSyncedPileJson = remoteJson;
    } else if (pileDataJson === remoteJson) {
      lastSyncedPile = clonePile(remoteClean);
      lastSyncedPileJson = remoteJson;
      if (!pileInFlight && currentPileLockSalt() === pileLastSyncedLockSalt) pileDirty = false;
    } else if (!pileDirty && !pileInFlight) {
      pileData = clonePile(remoteClean);
      pileDataJson = remoteJson;
      lastSyncedPile = clonePile(remoteClean);
      lastSyncedPileJson = remoteJson;
    } else {
      const merged = mergePileThreeWay(lastSyncedPile, pileData, remoteClean);
      const mergedJson = JSON.stringify(merged);
      lastSyncedPile = clonePile(remoteClean);
      lastSyncedPileJson = remoteJson;
      pileData = merged;
      pileDataJson = mergedJson;
      if (mergedJson !== remoteJson) {
        needResave = true;
      }
    }

    if (activePadId && !pileData.pads.some((p) => p.id === activePadId)) {
      selectSeq++;
      activePadId = "";
      editorApi.closePad("Selected pad was removed from this pile.");
    }

    renderPileList();

    if (inheritedFromBox) {
      pileDirty = true;
      needResave = true;
    }

    if (needResave) {
      pileDirty = true;
      if (!pileInFlight) schedulePileSave(false);
    }
    if (
      pileDirty &&
      !pileInFlight &&
      (pileDataJson !== lastSyncedPileJson || currentPileLockSalt() !== pileLastSyncedLockSalt)
    ) {
      flushPileSave();
    }
  }

  function schedulePileReconnect() {
    if (pileLocked || pileReconnectTimer) return;
    pileReconnectTimer = setTimeout(() => {
      pileReconnectTimer = null;
      connectPile();
    }, pileReconnectDelay);
    pileReconnectDelay = Math.min(pileReconnectDelay * 1.7, 10000);
  }

  async function connectPile() {
    if (pileLocked) return;
    if (pileReconnectTimer) {
      clearTimeout(pileReconnectTimer);
      pileReconnectTimer = null;
    }
    const seq = ++pileConnectSeq;
    if (pileWs) {
      try {
        pileWs.onclose = null;
        pileWs.close();
      } catch (_) {}
      pileWs = null;
    }

    let ticket = "";
    try {
      const resp = await fetch("/pile/session/" + pileId, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "X-Coopad-Client": "1" },
      });
      if (seq !== pileConnectSeq || pileLocked) return;
      if (resp.status === 403) {
        pileConnected = false;
        setPileStatus("Offline");
        showBanner("Browser session expired — reload the page to reconnect.");
        return;
      }
      if (!resp.ok) {
        pileConnected = false;
        setPileStatus("Offline");
        schedulePileReconnect();
        return;
      }
      ticket = (await resp.text()).trim();
      if (!ticket || seq !== pileConnectSeq || pileLocked) return;
    } catch (_) {
      if (seq !== pileConnectSeq || pileLocked) return;
      pileConnected = false;
      setPileStatus("Offline");
      schedulePileReconnect();
      return;
    }

    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const sock = new WebSocket(
      proto + "//" + location.host + "/pile/ws/" + pileId + "?t=" + encodeURIComponent(ticket)
    );
    sock.binaryType = "arraybuffer";
    pileWs = sock;

    sock.onopen = () => {
      if (seq !== pileConnectSeq) return;
      pileConnected = true;
      pileReconnectDelay = 500;
      setPileStatus("");
    };

    sock.onclose = () => {
      if (seq !== pileConnectSeq) return;
      pileConnected = false;
      pileInFlight = false;
      pileInFlightSnap = null;
      pileInFlightJson = null;
      pileInFlightLockSalt = "";
      if (pileDataJson !== lastSyncedPileJson || currentPileLockSalt() !== pileLastSyncedLockSalt) {
        pileDirty = true;
      }
      setPileStatus("Offline");
      schedulePileReconnect();
    };

    sock.onmessage = async (ev) => {
      if (seq !== pileConnectSeq || !(ev.data instanceof ArrayBuffer)) return;
      const buf = new Uint8Array(ev.data);
      if (buf.length < 1) return;
      const type = buf[0];
      const view = new DataView(ev.data);

      if (type === MSG_STATE && buf.length >= 29) {
        const version = Number(view.getBigUint64(1, false));
        const created = Number(view.getBigUint64(13, false));
        const updated = Number(view.getBigUint64(21, false));
        if (editorApi.setPileDates) editorApi.setPileDates(created, updated);
        const ct = buf.slice(29);
        await handlePileStateFrame(version, ct);
      } else if (type === MSG_PEERS && buf.length >= 5) {
        // Pile peer count currently tracked silently.
      } else if (type === MSG_ACK && buf.length >= 25) {
        pileVersion = Number(view.getBigUint64(1, false));
        const created = Number(view.getBigUint64(9, false));
        const updated = Number(view.getBigUint64(17, false));
        if (editorApi.setPileDates) editorApi.setPileDates(created, updated);
        if (pileInFlightSnap) {
          lastSyncedPile = pileInFlightSnap;
          lastSyncedPileJson = pileInFlightJson;
          pileLastSyncedLockSalt = pileInFlightLockSalt;
        }
        pileInFlight = false;
        pileInFlightSnap = null;
        pileInFlightJson = null;
        pileInFlightLockSalt = "";
        if (pileDirty || pileDataJson !== lastSyncedPileJson || currentPileLockSalt() !== pileLastSyncedLockSalt) {
          flushPileSave();
        }
      } else if (type === MSG_CONFLICT && buf.length >= 29) {
        const version = Number(view.getBigUint64(1, false));
        const created = Number(view.getBigUint64(13, false));
        const updated = Number(view.getBigUint64(21, false));
        if (editorApi.setPileDates) editorApi.setPileDates(created, updated);
        const ct = buf.slice(29);
        pileInFlight = false;
        pileInFlightSnap = null;
        pileInFlightJson = null;
        pileInFlightLockSalt = "";
        pileDirty = true;
        await handlePileStateFrame(version, ct);
      } else if (type === MSG_ERROR) {
        pileInFlight = false;
        pileInFlightSnap = null;
        pileInFlightJson = null;
        pileInFlightLockSalt = "";
        showBanner("Pile error: " + dec.decode(buf.slice(1)));
      }
    };
  }

  async function initPile() {
    if (navigator.webdriver || !window.crypto || !window.crypto.subtle) {
      pileLocked = true;
      return;
    }

    const parts = location.pathname.replace(/^\/+|\/+$/g, "").split("/");
    let pathId = parts[0] === "pile" ? parts[1] || "" : "";
    let keyB64 = location.hash.startsWith("#") ? location.hash.slice(1) : "";

    if (!pathId) {
      pathId = randomB64Url(16);
      keyB64 = "e." + randomB64Url(32);
      history.replaceState(null, "", "/pile/" + pathId + "#" + keyB64);
    }

    if (!isValidId(pathId)) {
      pileLocked = true;
      showBanner("Invalid pile URL.");
      return;
    }

    try {
      const derived = await derivePileKeys(keyB64);
      pileKey = derived.readKey;
      pileEditKey = derived.editKey;
      pileReadKeyB64 = derived.readKeyB64;
      pileWriteToken = derived.writeToken;
      pileReadOnly = derived.readOnly;
      pileCanShareReadOnly = derived.canShareReadOnly;
    } catch (_) {
      pileLocked = true;
      showBanner("Missing or invalid encryption key in pile URL (#key).");
      return;
    }

    pileId = pathId;
    document.body.classList.toggle("pile-read-only", pileReadOnly);
    if (pileRoBadgeEl) pileRoBadgeEl.hidden = !pileReadOnly;
    if (window.innerWidth >= DESKTOP_BP) applyDrawerWidth(drawerPreferredW, false);
    updatePileLockBtn();
    updatePileMobileShareMenu();
    updatePileMobileTheme();
    if (pileReadOnly) {
      editorApi.closePad("Select a pad from the pile drawer to view it.");
    }
    renderPileList();
    connectPile();
  }

  initPile();
})();
