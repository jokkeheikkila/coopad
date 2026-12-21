(() => {
  "use strict";

  const MSG_STATE = 0x01;
  const MSG_PEERS = 0x02;
  const MSG_ACK = 0x03;
  const MSG_ERROR = 0x04;
  const MSG_CONFLICT = 0x05;
  const DEBOUNCE_MS = 120;
  const DESKTOP_BP = 768;
  const MAX_PAD_TITLE_LEN = 60;
  const DEFAULT_DRAWER_W = 280;
  const MIN_DRAWER_W = 248;
  const DRAWER_W_KEY = "coopad_pile_w";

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

  function mergePileThreeWay(base, local, remote) {
    const b = sanitizePile(base);
    const l = sanitizePile(local);
    const r = sanitizePile(remote);

    const baseMap = new Map(b.pads.map((p) => [p.id, p]));
    const localMap = new Map(l.pads.map((p) => [p.id, p]));
    const merged = [];
    const seen = new Set();

    for (const rp of r.pads) {
      const bp = baseMap.get(rp.id);
      const lp = localMap.get(rp.id);
      // If it existed in base and was removed locally, honor the local deletion.
      if (bp && !lp) continue;
      const t = lp && (!bp || lp.t !== bp.t) ? lp.t : rp.t;
      merged.push({ id: rp.id, k: rp.k, t });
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

  async function encryptPilePayload(pile, key, pileId) {
    const iv = new Uint8Array(12);
    crypto.getRandomValues(iv);
    const clean = sanitizePile(pile);
    const payload = enc.encode(JSON.stringify({ pads: clean.pads }));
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

  async function decryptPilePayload(bytes, key, pileId) {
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
    return sanitizePile(JSON.parse(dec.decode(plain)));
  }

  const exportsObj = {
    parseCoopadUrl,
    sanitizePile,
    mergePileThreeWay,
    encryptPilePayload,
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
  let lastRemoved = null;
  let undoTimer = null;

  // Build drawer DOM
  const backdropEl = document.createElement("div");
  backdropEl.id = "pile-backdrop";

  const togglePill = document.createElement("button");
  togglePill.type = "button";
  togglePill.id = "pile-toggle-pill";
  togglePill.title = "Open pile drawer";
  togglePill.setAttribute("aria-label", "Open pile drawer");
  togglePill.innerHTML =
    '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>' +
    '<span id="pile-toggle-count">0</span>';

  const drawer = document.createElement("aside");
  drawer.id = "pile-drawer";
  drawer.setAttribute("aria-label", "Pile pads");
  drawer.innerHTML =
    '<div id="pile-resize-handle" class="pile-resize-handle" aria-hidden="true"></div>' +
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
        '<button type="button" class="bar-btn" id="pile-new-pad-btn" title="New pad in pile" aria-label="New pad in pile">' +
          '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>' +
        '</button>' +
        '<button type="button" class="bar-btn" id="pile-add-url-btn" title="Add existing pad URL" aria-label="Add existing pad URL" aria-pressed="false">' +
          '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>' +
        '</button>' +
        '<button type="button" class="bar-btn" id="pile-copy-btn" title="Copy pile share link" aria-label="Copy pile share link">' +
          '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>' +
        '</button>' +
        '<button type="button" class="bar-btn" id="pile-new-pile-btn" title="Open a new empty pile" aria-label="Open a new empty pile">' +
          '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="10 3 2 7 10 11 18 7 10 3"/><polyline points="2 11.5 10 15.5 18 11.5"/><polyline points="2 16 10 20 13 18.5"/><line x1="18" y1="15" x2="18" y2="21"/><line x1="15" y1="18" x2="21" y2="18"/></svg>' +
        '</button>' +
        '<span class="sep">·</span>' +
        '<button type="button" class="bar-btn" id="pile-close-btn" title="Collapse pile drawer" aria-label="Collapse pile drawer">' +
          '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>' +
        '</button>' +
      '</div>' +
    '</div>';

  document.body.appendChild(backdropEl);
  document.body.appendChild(togglePill);
  document.body.appendChild(drawer);

  const toggleCountEl = document.getElementById("pile-toggle-count");
  const resizeHandle = document.getElementById("pile-resize-handle");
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
  const copyPileBtn = document.getElementById("pile-copy-btn");
  const newPileBtn = document.getElementById("pile-new-pile-btn");
  const closeDrawerBtn = document.getElementById("pile-close-btn");

  const PILE_COPY_ICON = copyPileBtn.innerHTML;
  const CHECK_ICON =
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--ok)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';
  const EDIT_ICON =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>';
  const DEL_ICON =
    '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

  let copyPileTimer = null;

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
    const maxW = Math.max(minW, Math.floor(window.innerWidth * 0.5));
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

  function setDrawerOpen(open) {
    document.body.classList.toggle("pile-drawer-open", open);
    drawer.setAttribute("aria-hidden", String(!open));
    if (editorApi.syncLayout) editorApi.syncLayout();
  }

  setDrawerOpen(window.innerWidth >= DESKTOP_BP);

  togglePill.addEventListener("click", () => setDrawerOpen(true));
  closeDrawerBtn.addEventListener("click", () => setDrawerOpen(false));
  backdropEl.addEventListener("click", () => setDrawerOpen(false));

  function refreshPileJson() {
    pileDataJson = JSON.stringify(pileData);
  }

  function renderPileList() {
    toggleCountEl.textContent = String(pileData.pads.length);

    listEl.innerHTML = "";
    if (pileData.pads.length === 0) {
      const empty = document.createElement("div");
      empty.className = "pile-empty";
      empty.textContent = "No pads yet. Click + to create one or paste an existing coopad URL.";
      listEl.appendChild(empty);
      return;
    }

    for (const item of pileData.pads) {
      const row = document.createElement("div");
      row.className = "pile-item" + (item.id === activePadId ? " active" : "");
      row.setAttribute("role", "listitem");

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
        selectPad(item.id);
        if (window.innerWidth < DESKTOP_BP) setDrawerOpen(false);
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
    if (pileLocked || !lastRemoved) return;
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
    if (pileLocked) return;
    const id = randomB64Url(16);
    const k = randomB64Url(32);
    pileData.pads.push({ id, k, t: "" });
    refreshPileJson();
    schedulePileSave(true);
    setAddFormOpen(false);
    await selectPad(id);
    if (window.innerWidth < DESKTOP_BP) setDrawerOpen(false);
  });

  addUrlBtn.addEventListener("click", () => {
    setAddFormOpen(addForm.hidden);
  });

  addForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (pileLocked) return;
    const parsed = parseCoopadUrl(addInput.value);
    if (!parsed) {
      addErrEl.textContent = "Invalid coopad URL (must include #key).";
      addInput.focus();
      return;
    }
    const existing = pileData.pads.find((p) => p.id === parsed.id);
    if (existing) {
      setAddFormOpen(false);
      await selectPad(existing.id);
      return;
    }
    pileData.pads.push({ id: parsed.id, k: parsed.k, t: "" });
    refreshPileJson();
    schedulePileSave(true);
    setAddFormOpen(false);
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
    if (pileLocked) return;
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
    if (pileLocked || !pileConnected || !pileInitialized || !pileWs || pileWs.readyState !== WebSocket.OPEN) {
      return;
    }
    if (pileInFlight) return;
    if (pileDataJson === lastSyncedPileJson && !pileDirty) return;

    const snap = clonePile(pileData);
    const snapJson = JSON.stringify(snap);
    pileInFlight = true;
    pileInFlightSnap = snap;
    pileInFlightJson = snapJson;
    pileDirty = false;

    try {
      const ct = await encryptPilePayload(snap, pileKey, pileId);
      if (!pileWs || pileWs.readyState !== WebSocket.OPEN) {
        pileInFlight = false;
        pileInFlightSnap = null;
        pileInFlightJson = null;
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
      pileDirty = true;
      showBanner("Pile encryption error: " + err.message);
    }
  }

  async function handlePileStateFrame(version, ctBytes) {
    let remote;
    try {
      remote = await decryptPilePayload(ctBytes, pileKey, pileId);
    } catch (_) {
      pileLocked = true;
      showBanner("Decryption failed: the pile encryption key in this URL is invalid or corrupted.");
      return;
    }

    const remoteJson = JSON.stringify(remote);
    pileVersion = version;
    const wasInit = !pileInitialized;
    pileInitialized = true;

    let needResave = false;
    if (wasInit && !pileDirty && !pileInFlight) {
      pileData = clonePile(remote);
      pileDataJson = remoteJson;
      lastSyncedPile = clonePile(remote);
      lastSyncedPileJson = remoteJson;
    } else if (pileDataJson === remoteJson) {
      lastSyncedPile = clonePile(remote);
      lastSyncedPileJson = remoteJson;
      if (!pileInFlight) pileDirty = false;
    } else if (!pileDirty && !pileInFlight) {
      pileData = clonePile(remote);
      pileDataJson = remoteJson;
      lastSyncedPile = clonePile(remote);
      lastSyncedPileJson = remoteJson;
    } else {
      const merged = mergePileThreeWay(lastSyncedPile, pileData, remote);
      const mergedJson = JSON.stringify(merged);
      lastSyncedPile = clonePile(remote);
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
    if (pileDirty && !pileInFlight && pileDataJson !== lastSyncedPileJson) {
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
      if (pileDataJson !== lastSyncedPileJson) pileDirty = true;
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
        }
        pileInFlight = false;
        pileInFlightSnap = null;
        pileInFlightJson = null;
        if (pileDirty || pileDataJson !== lastSyncedPileJson) {
          flushPileSave();
        }
      } else if (type === MSG_CONFLICT && buf.length >= 29) {
        const version = Number(view.getBigUint64(1, false));
        const ct = buf.slice(29);
        pileInFlight = false;
        pileInFlightSnap = null;
        pileInFlightJson = null;
        pileDirty = true;
        await handlePileStateFrame(version, ct);
      } else if (type === MSG_ERROR) {
        pileInFlight = false;
        pileInFlightSnap = null;
        pileInFlightJson = null;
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
