(() => {
  "use strict";

  const MSG_STATE = 0x01;
  const MSG_PEERS = 0x02;
  const MSG_ACK = 0x03;
  const MSG_ERROR = 0x04;
  const MSG_CONFLICT = 0x05;
  const DEBOUNCE_MS = 120;
  const DESKTOP_BP = 768;
  const MAX_PAD_TITLE_LEN = 50;
  const DEFAULT_DRAWER_W = 280;
  const MIN_DRAWER_W = 220;
  const MAX_DRAWER_W = 700;
  const DRAWER_W_KEY = "coopad_pile_w";
  const MIN_PASSPHRASE_LEN = 20;
  const LOCK_KDF = "pbkdf2-sha256";
  const LOCK_ITER = 600000;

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

  function isValidKeyB64(keyB64) {
    if (typeof keyB64 !== "string" || !/^[A-Za-z0-9_-]{43,44}$/.test(keyB64)) {
      return false;
    }
    try {
      return fromB64Url(keyB64).length === 32;
    } catch (_) {
      return false;
    }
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

  function filterPads(pads, query) {
    const q = typeof query === "string" ? query.trim().toLowerCase() : "";
    if (!q) return pads;
    return pads.filter((item) => {
      const label = (item.t || item.id.slice(0, 10)).toLowerCase();
      return label.includes(q) || item.id.toLowerCase().includes(q);
    });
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

  async function encryptPilePayload(pile, key, pileId, activeLock = null) {
    const iv = new Uint8Array(12);
    crypto.getRandomValues(iv);
    const clean = sanitizePile(pile);
    const body = { pads: clean.pads };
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

  async function decryptLockedPileEnvelope(lockMeta, passKey, pileId) {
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
    return sanitizePile(JSON.parse(dec.decode(plain)));
  }

  async function decryptPilePayload(bytes, key, pileId, activeLock = null) {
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
          const decInner = await decryptLockedPileEnvelope(lockMeta, activeLock.key, pileId);
          return { pads: decInner.pads, lockMeta };
        } catch (_) {
          // Passphrase mismatch; fall through to request passphrase.
        }
      }
      return { lockedEnvelope: lockMeta };
    }
    return sanitizePile(parsed);
  }

  const exportsObj = {
    parseCoopadUrl,
    sanitizePile,
    reorderPads,
    filterPads,
    mergePileThreeWay,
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
  let searchQuery = "";
  let draggedPadId = "";
  let lastRemoved = null;
  let undoTimer = null;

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
      '<div class="pile-search-wrap">' +
        '<svg class="pile-search-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>' +
        '<input type="text" id="pile-search-input" autocomplete="off" spellcheck="false" placeholder="Search pads..." aria-label="Search pads">' +
        '<button type="button" id="pile-search-clear" class="pile-search-clear" title="Clear search" aria-label="Clear search" hidden>&times;</button>' +
      '</div>' +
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
        '<span id="pile-add-err" class="pile-add-err" role="alert"></span>' +
        '<button type="submit" class="pile-add-submit">Add</button>' +
      '</div>' +
    '</form>' +
    '<div id="pile-list" class="pile-list" role="list"></div>' +
    '<div id="pile-undo-bar" class="pile-undo-bar" role="status" aria-live="polite" hidden>' +
      '<span id="pile-undo-msg" class="pile-undo-msg"></span>' +
      '<button type="button" id="pile-undo-btn" class="pile-undo-btn">Undo</button>' +
    '</div>' +
    '<div class="pile-foot">' +
      '<div id="pile-bar" role="toolbar" aria-label="Pile tools">' +
        '<button type="button" class="bar-btn" id="pile-lock-btn" title="Lock pile with passphrase" aria-label="Lock pile with passphrase" aria-pressed="false">' +
          '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>' +
        '</button>' +
        '<button type="button" class="bar-btn" id="pile-copy-btn" title="Copy pile share link" aria-label="Copy pile share link">' +
          '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>' +
        '</button>' +
        '<button type="button" class="bar-btn" id="pile-new-pile-btn" title="Open a new empty pile" aria-label="Open a new empty pile">' +
          '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.6 18.5H3.2A1.2 1.2 0 0 1 2 17.3V2.7A1.2 1.2 0 0 1 3.2 1.5H11l1.7 1.7"/><g transform="translate(8.5 4.2) rotate(16 6.5 8.5)"><path d="M1.2 0h7.6L13 4.2v11.6a1.2 1.2 0 0 1-1.2 1.2H1.2A1.2 1.2 0 0 1 0 15.8V1.2A1.2 1.2 0 0 1 1.2 0z"/><polyline points="8.8 0 8.8 4.2 13 4.2"/><line x1="6.5" y1="8.7" x2="6.5" y2="13.3"/><line x1="4.2" y1="11" x2="8.8" y2="11"/></g></svg>' +
        '</button>' +
      '</div>' +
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
            '<button type="button" class="bar-btn lock-eye" id="pile-lock-eye" title="Show passphrase" aria-label="Show passphrase" aria-pressed="false">' +
              '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>' +
            '</button>' +
          '</div>' +
          '<div class="lock-hint" id="pile-lock-count"></div>' +
        '</div>' +
        '<div class="lock-field" id="pile-lock-confirm-wrap">' +
          '<label for="pile-lock-confirm">Confirm passphrase</label>' +
          '<input type="password" id="pile-lock-confirm" autocomplete="off" spellcheck="false" placeholder="Re-enter passphrase">' +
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

  const dockEl = document.getElementById("dock");
  if (dockEl) dockEl.insertBefore(mobileOpenBtn, dockEl.firstChild);
  else document.body.appendChild(mobileOpenBtn);
  document.body.appendChild(drawer);
  document.body.appendChild(pileLockDialog);

  const mobileCountEl = document.getElementById("pile-mobile-count");
  const resizeHandle = document.getElementById("pile-resize-handle");
  const searchInput = document.getElementById("pile-search-input");
  const searchClearBtn = document.getElementById("pile-search-clear");
  const pileStatusEl = document.getElementById("pile-status");
  const addForm = document.getElementById("pile-add-form");
  const addInput = document.getElementById("pile-add-input");
  const addErrEl = document.getElementById("pile-add-err");
  const listEl = document.getElementById("pile-list");
  const undoBar = document.getElementById("pile-undo-bar");
  const undoMsgEl = document.getElementById("pile-undo-msg");
  const undoBtn = document.getElementById("pile-undo-btn");
  const pileBarEl = document.getElementById("pile-bar");
  const newPadBtn = document.getElementById("pile-new-pad-btn");
  const addUrlBtn = document.getElementById("pile-add-url-btn");
  const pileLockBtn = document.getElementById("pile-lock-btn");
  const copyPileBtn = document.getElementById("pile-copy-btn");
  const newPileBtn = document.getElementById("pile-new-pile-btn");

  const pileLockTitle = document.getElementById("pile-lock-title");
  const pileLockClose = document.getElementById("pile-lock-close");
  const pileLockDesc = document.getElementById("pile-lock-desc");
  const pileLockForm = document.getElementById("pile-lock-form");
  const pileLockPassWrap = document.getElementById("pile-lock-pass-wrap");
  const pileLockPassInput = document.getElementById("pile-lock-pass");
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

  const PILE_COPY_ICON = copyPileBtn.innerHTML;
  const UNLOCK_ICON =
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>';
  const LOCK_ICON =
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>';
  const EYE_ICON = pileLockEyeBtn.innerHTML;
  const EYE_OFF_ICON =
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" y1="2" x2="22" y2="22"/></svg>';
  const CHECK_ICON =
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--ok)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';
  const GRIP_ICON =
    '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="9" cy="6" r="1.8"/><circle cx="15" cy="6" r="1.8"/><circle cx="9" cy="12" r="1.8"/><circle cx="15" cy="12" r="1.8"/><circle cx="9" cy="18" r="1.8"/><circle cx="15" cy="18" r="1.8"/></svg>';
  const EDIT_ICON =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>';
  const DEL_ICON =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

  let copyPileTimer = null;

  function isPileBlocked() {
    return pileLocked || pileAwaitingPassphrase;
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
      if (pileLockConfirmInput.value.length > 0 && !matches) {
        pileLockErrEl.textContent = "Passphrases do not match.";
      } else if (pileLockErrEl.textContent === "Passphrases do not match.") {
        pileLockErrEl.textContent = "";
      }
    } else if (pileLockDialogMode === "unlock") {
      pileLockUnlockBtn.disabled = pileLockBusy || pileLockPassInput.value.length === 0;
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
    pileLockConfirmWrap.hidden = !isSet;
    pileLockCountEl.hidden = !isSet;
    pileLockActionsSet.hidden = !isSet;
    pileLockActionsUnlock.hidden = !isUnlock;
    pileLockActionsManage.hidden = !isManage;

    if (isSet) {
      pileLockTitle.textContent = "Lock pile with passphrase";
      pileLockDesc.textContent =
        "Already protected by its private URL — add a passphrase for an extra layer of security.";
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
        "This pile is locked with a passphrase. Do you want to remove it?";
    }

    updatePileLockFormState();
    if (!pileLockDialog.open) pileLockDialog.showModal();
    if (!isManage) pileLockPassInput.focus();
  }

  pileLockBtn.addEventListener("click", () => {
    if (pileLocked) return;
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
        pileLockState = { key, saltB64: toB64Url(saltBytes), iter: LOCK_ITER };
        pileLockPassInput.value = "";
        pileLockConfirmInput.value = "";
        updatePileLockBtn();
        pileLockDialog.close();
        schedulePileSave(true);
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
        const decInner = await decryptLockedPileEnvelope(env, key, pileId);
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

  pileLockRemoveBtn.addEventListener("click", () => {
    if (!pileLockState || pileLockBusy) return;
    pileLockState = null;
    updatePileLockBtn();
    pileLockDialog.close();
    schedulePileSave(true);
  });

  function showBanner(msg) {
    if (!banner) return;
    banner.textContent = msg;
    banner.classList.add("show");
  }

  function minDrawerWidth() {
    const barW = pileBarEl ? Math.ceil(pileBarEl.getBoundingClientRect().width) + 28 : 0;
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

  function setSearchQuery(raw) {
    searchInput.value = raw;
    searchQuery = raw.trim().toLowerCase();
    searchClearBtn.hidden = !raw;
    renderPileList();
  }

  searchInput.addEventListener("input", () => {
    searchQuery = searchInput.value.trim().toLowerCase();
    searchClearBtn.hidden = !searchInput.value;
    renderPileList();
  });
  searchInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && searchInput.value) {
      e.preventDefault();
      setSearchQuery("");
    }
  });
  searchClearBtn.addEventListener("click", () => {
    setSearchQuery("");
    searchInput.focus();
  });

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
      empty.textContent = "No pads yet. Create a new pad or paste an existing coopad URL.";
      listEl.appendChild(empty);
      return;
    }

    const visiblePads = filterPads(pileData.pads, searchQuery);
    if (visiblePads.length === 0) {
      const empty = document.createElement("div");
      empty.className = "pile-empty";
      empty.textContent = "No matching pads.";
      listEl.appendChild(empty);
      return;
    }

    const canDrag = !searchQuery && !editingPadId && !isPileBlocked() && pileData.pads.length > 1;

    for (const item of visiblePads) {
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
        removePad(item.id);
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
      const opened = await editorApi.openPad(item.id, item.k);
      if (opened === false || seq !== selectSeq) return;
    } catch (err) {
      if (seq !== selectSeq) return;
      showBanner("Could not open pad: " + err.message);
    }
  }

  function clearUndoRemove() {
    if (undoTimer) {
      clearTimeout(undoTimer);
      undoTimer = null;
    }
    lastRemoved = null;
    undoBar.hidden = true;
    undoMsgEl.textContent = "";
  }

  function showUndoRemove(item, index, wasActive) {
    if (undoTimer) {
      clearTimeout(undoTimer);
      undoTimer = null;
    }
    lastRemoved = {
      item: { id: item.id, k: item.k, t: item.t },
      index,
      wasActive,
    };
    const label = item.t || item.id.slice(0, 10);
    undoMsgEl.textContent = "Removed " + label;
    undoBar.hidden = false;
    undoTimer = setTimeout(clearUndoRemove, 8000);
  }

  async function undoRemovePad() {
    if (isPileBlocked() || !lastRemoved) return;
    const { item, index, wasActive } = lastRemoved;
    clearUndoRemove();
    if (!pileData.pads.some((p) => p.id === item.id)) {
      const insertAt = Math.max(0, Math.min(index, pileData.pads.length));
      pileData.pads.splice(insertAt, 0, item);
      refreshPileJson();
      schedulePileSave(true);
    }
    renderPileList();
    if (wasActive && !activePadId) {
      await selectPad(item.id);
    }
  }

  undoBtn.addEventListener("click", () => {
    undoRemovePad();
  });

  async function removePad(id) {
    if (isPileBlocked()) return;
    const idx = pileData.pads.findIndex((p) => p.id === id);
    if (idx === -1) return;
    const [removed] = pileData.pads.splice(idx, 1);
    const wasActive = activePadId === id;
    refreshPileJson();
    schedulePileSave(true);
    showUndoRemove(removed, idx, wasActive);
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
    const k = randomB64Url(32);
    pileData.pads.unshift({ id, k, t: "" });
    refreshPileJson();
    schedulePileSave(true);
    setAddFormOpen(false);
    if (searchQuery) setSearchQuery("");
    if (window.innerWidth < DESKTOP_BP) setMobileDrawerOpen(false);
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
      if (searchQuery) setSearchQuery("");
      if (window.innerWidth < DESKTOP_BP) setMobileDrawerOpen(false);
      await selectPad(existing.id);
      return;
    }
    pileData.pads.unshift({ id: parsed.id, k: parsed.k, t: "" });
    refreshPileJson();
    schedulePileSave(true);
    setAddFormOpen(false);
    if (searchQuery) setSearchQuery("");
    if (window.innerWidth < DESKTOP_BP) setMobileDrawerOpen(false);
    await selectPad(parsed.id);
  });

  addInput.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      setAddFormOpen(false);
    }
  });

  copyPileBtn.addEventListener("click", async () => {
    const shareUrl = location.href;
    const isTouchDevice =
      (window.matchMedia && window.matchMedia("(pointer: coarse)").matches) ||
      /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || "");
    if (isTouchDevice && typeof navigator.share === "function") {
      try {
        await navigator.share({ title: "coopad pile", url: shareUrl });
        return;
      } catch (err) {
        if (err && err.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
      copyPileBtn.innerHTML = CHECK_ICON;
      copyPileBtn.title = "Pile link copied!";
      if (copyPileTimer) clearTimeout(copyPileTimer);
      copyPileTimer = setTimeout(() => {
        copyPileBtn.innerHTML = PILE_COPY_ICON;
        copyPileBtn.title = "Copy pile share link";
        copyPileTimer = null;
      }, 1400);
    } catch (_) {
      prompt("Copy this private pile URL:", shareUrl);
    }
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
      const ct = await encryptPilePayload(snap, pileKey, pileId, lockSnap);
      if (!pileWs || pileWs.readyState !== WebSocket.OPEN) {
        pileInFlight = false;
        pileInFlightSnap = null;
        pileInFlightJson = null;
        pileInFlightLockSalt = "";
        pileDirty = true;
        return;
      }
      const frame = new Uint8Array(9 + ct.length);
      frame[0] = MSG_STATE;
      new DataView(frame.buffer).setBigUint64(1, BigInt(pileVersion), false);
      frame.set(ct, 9);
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
    clearUndoRemove();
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
      remote = await decryptPilePayload(ctBytes, pileKey, pileId, pileLockState);
    } catch (_) {
      pileLocked = true;
      showBanner("Decryption failed: the pile encryption key in this URL is invalid or corrupted.");
      return;
    }

    pileVersion = version;
    const wasInit = !pileInitialized;
    pileInitialized = true;

    if (remote.lockedEnvelope) {
      enterPilePassphraseLockView(version, remote.lockedEnvelope);
      return;
    }

    if (remote.lockMeta) {
      pileLastSyncedLockSalt = remote.lockMeta.salt;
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
        const ct = buf.slice(29);
        await handlePileStateFrame(version, ct);
      } else if (type === MSG_PEERS && buf.length >= 5) {
        // Pile peer count currently tracked silently.
      } else if (type === MSG_ACK && buf.length >= 25) {
        pileVersion = Number(view.getBigUint64(1, false));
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
      keyB64 = randomB64Url(32);
      history.replaceState(null, "", "/pile/" + pathId + "#" + keyB64);
    }

    if (!isValidId(pathId)) {
      pileLocked = true;
      showBanner("Invalid pile URL.");
      return;
    }

    try {
      const keyBytes = fromB64Url(keyB64);
      if (keyBytes.length !== 32) throw new Error("wrong key length");
      pileKey = await crypto.subtle.importKey(
        "raw",
        keyBytes,
        { name: "AES-GCM" },
        false,
        ["encrypt", "decrypt"]
      );
    } catch (_) {
      pileLocked = true;
      showBanner("Missing or invalid encryption key in pile URL (#key).");
      return;
    }

    pileId = pathId;
    renderPileList();
    connectPile();
  }

  initPile();
})();
