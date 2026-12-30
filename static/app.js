(() => {
  "use strict";

  document.title = "coopad";

  const {
    drawingBounds,
    sanitizeDrawing,
    cloneDrawing,
    mergeDrawingThreeWay,
    createDiagramController,
  } = window.CoopadDiagrams;
  const CoopadLock = window.CoopadLock;
  const {
    MSG_STATE,
    MSG_PEERS,
    MSG_ACK,
    MSG_ERROR,
    MSG_CONFLICT,
    MSG_STATE_AUTH,
    MIN_PASSPHRASE_LEN,
    LOCK_KDF,
    LOCK_ITER,
    ICONS,
    toB64Url,
    fromB64Url,
    randomB64Url,
    formatTs,
    extractLockMeta,
    derivePassphraseKey,
    deriveScopedKeys,
    buildSaveFrame,
    createToastController,
    copyOrShareUrl: sharedCopyOrShareUrl,
    bindBackdropClose,
  } = CoopadLock;
  const CoopadAscii = window.CoopadAscii || null;
  const CoopadMarkdown = window.CoopadMarkdown || null;
  const CoopadMermaid = window.CoopadMermaid || null;
  const CoopadPdf = window.CoopadPdf || null;

  const DEBOUNCE_MS = 60;
  const HIGHLIGHT_HOLD_MS = 3000;
  const HIGHLIGHT_FADE_MS = 1000;
  const HIGHLIGHT_TICK_MS = 100;

  const stage = document.getElementById("stage");
  const docSizer = document.getElementById("doc-sizer");
  const docSurface = document.getElementById("doc-surface");
  const zoomPill = document.getElementById("zoom-pill");
  const mdZoomPill = document.getElementById("md-zoom-pill");
  const editor = document.getElementById("editor");
  const backdrop = document.getElementById("backdrop");
  const backdropInner = document.getElementById("backdrop-inner");
  const colOverlay = document.getElementById("col-overlay");
  const colBox = document.getElementById("col-box");
  const drawSvg = document.getElementById("draw-svg");
  const drawWorld = document.getElementById("draw-world");
  const drawBar = document.getElementById("draw-bar");
  const drawToolsEl = document.getElementById("draw-tools");
  const asciiBar = document.getElementById("ascii-bar");
  const asciiToolsEl = document.getElementById("ascii-tools");
  const asciiBtn = document.getElementById("ascii-btn");
  const textBtn = document.getElementById("text-btn");
  const aboutDatesEl = document.getElementById("about-dates");
  const statusWrap = document.getElementById("status-wrap");
  const statusEl = document.getElementById("status");
  const peersEl = document.getElementById("peers");
  const peersWrap = document.getElementById("peers-wrap");
  const banner = document.getElementById("banner");
  const toastEl = document.getElementById("toast");
  const lockBtn = document.getElementById("lock-btn");
  const lockDialog = document.getElementById("lock-dialog");
  const lockTitle = document.getElementById("lock-title");
  const lockClose = document.getElementById("lock-close");
  const lockDesc = document.getElementById("lock-desc");
  const lockForm = document.getElementById("lock-form");
  const lockPassWrap = document.getElementById("lock-pass-wrap");
  const lockPassInput = document.getElementById("lock-pass");
  const lockGenBtn = document.getElementById("lock-gen");
  const lockCopyBtn = document.getElementById("lock-copy");
  const lockEyeBtn = document.getElementById("lock-eye");
  const lockCountEl = document.getElementById("lock-count");
  const lockConfirmWrap = document.getElementById("lock-confirm-wrap");
  const lockConfirmInput = document.getElementById("lock-confirm");
  const lockErrEl = document.getElementById("lock-err");
  const lockActionsSet = document.getElementById("lock-actions-set");
  const lockCancelBtn = document.getElementById("lock-cancel-btn");
  const lockSubmitBtn = document.getElementById("lock-submit-btn");
  const lockActionsUnlock = document.getElementById("lock-actions-unlock");
  const lockUnlockCancelBtn = document.getElementById("lock-unlock-cancel-btn");
  const lockUnlockBtn = document.getElementById("lock-unlock-btn");
  const lockActionsManage = document.getElementById("lock-actions-manage");
  const lockManageCancelBtn = document.getElementById("lock-manage-cancel-btn");
  const lockRemoveBtn = document.getElementById("lock-remove-btn");
  const drawBtn = document.getElementById("draw-btn");
  const themeBtn = document.getElementById("theme-btn");
  const themeColorMeta = document.getElementById("theme-color");
  const saveWrap = document.getElementById("save-wrap");
  const saveBtn = document.getElementById("save-btn");
  const saveMdBtn = document.getElementById("save-md-btn");
  const savePdfBtn = document.getElementById("save-pdf-btn");
  const mdBtn = document.getElementById("md-btn");
  const diagramBtn = document.getElementById("diagram-btn");
  const diagramDialog = document.getElementById("diagram-dialog");
  const diagCloseBtn = document.getElementById("diag-close");
  const diagInsertBtn = document.getElementById("diag-insert-btn");
  const diagTabFlow = document.getElementById("diag-tab-flow");
  const diagTabSeq = document.getElementById("diag-tab-seq");
  const diagDirWrap = document.getElementById("diag-dir-wrap");
  const diagDirLr = document.getElementById("diag-dir-lr");
  const diagDirTd = document.getElementById("diag-dir-td");
  const diagLivePreview = document.getElementById("diag-live-preview");
  const diagPreviewResizeHandle = document.getElementById("diag-preview-resize-handle");
  const diagFlowEditor = document.getElementById("diag-flow-editor");
  const diagSeqEditor = document.getElementById("diag-seq-editor");
  const diagNodesList = document.getElementById("diag-nodes-list");
  const diagEdgesList = document.getElementById("diag-edges-list");
  const diagStepsList = document.getElementById("diag-steps-list");
  const diagAddNodeBtn = document.getElementById("diag-add-node");
  const diagAddEdgeBtn = document.getElementById("diag-add-edge");
  const diagAddStepBtn = document.getElementById("diag-add-step");
  const mdPreview = document.getElementById("md-preview");
  const mdPreviewScroll = document.getElementById("md-preview-scroll");
  const mdPreviewBody = document.getElementById("md-preview-body");
  const mdResizeHandle = document.getElementById("md-resize-handle");
  const copyWrap = document.getElementById("copy-wrap");
  const copyBtn = document.getElementById("copy-btn");
  const copyEditBtn = document.getElementById("copy-edit-btn");
  const copyViewBtn = document.getElementById("copy-view-btn");
  const wrapBtn = document.getElementById("wrap-btn");
  const newBtn = document.getElementById("new-btn");
  const aboutBtn = document.getElementById("about-btn");
  const menuWrap = document.getElementById("menu-wrap");
  const menuBtn = document.getElementById("menu-btn");
  const mMdBtn = document.getElementById("m-md-btn");
  const mMdLabel = document.getElementById("m-md-label");
  const mDiagramBtn = document.getElementById("m-diagram-btn");
  const mWrapBtn = document.getElementById("m-wrap-btn");
  const mWrapLabel = document.getElementById("m-wrap-label");
  const mLockBtn = document.getElementById("m-lock-btn");
  const mLockIcon = document.getElementById("m-lock-icon");
  const mLockLabel = document.getElementById("m-lock-label");
  const mSaveMdBtn = document.getElementById("m-save-md-btn");
  const mSavePdfBtn = document.getElementById("m-save-pdf-btn");
  const mShareRow = document.getElementById("m-share-row");
  const mCopyEditBtn = document.getElementById("m-copy-edit-btn");
  const mCopyViewBtn = document.getElementById("m-copy-view-btn");
  const mShareSingleBtn = document.getElementById("m-share-single-btn");
  const mNewBtn = document.getElementById("m-new-btn");
  const mThemeBtn = document.getElementById("m-theme-btn");
  const mThemeIcon = document.getElementById("m-theme-icon");
  const mThemeLabel = document.getElementById("m-theme-label");
  const mAboutBtn = document.getElementById("m-about-btn");
  const aboutDialog = document.getElementById("about-dialog");
  const aboutClose = document.getElementById("about-close");

  const enc = new TextEncoder();
  const dec = new TextDecoder();

  const isPileMode = /^\/pile(?:\/.*)?$/.test(location.pathname);

  let padId = "";
  let activePadKeyB64 = "";
  let readKeyB64 = "";
  let writeToken = null;
  let readOnly = false;
  let canShareReadOnly = false;
  let noPadSelected = false;
  let padIdBytes = null;
  let padIdLockBytes = null;
  let cryptoKey = null;
  let lockState = null;
  let parentLockState = null;
  let awaitingPassphrase = false;
  let pendingLockedFrame = null;
  let lastSyncedLockSalt = "";
  let inFlightLockSalt = null;
  let lockDialogMode = "set";
  let lockBusy = false;

  let ws = null;
  let connected = false;
  let hasDisconnected = false;
  let initialized = false;
  let locked = false;
  let dirty = false;
  let inFlight = false;
  let inFlightText = null;
  let inFlightDrawing = null;
  let inFlightDrawingJson = null;
  let lastSyncedText = "";
  let drawing = { strokes: [] };
  let drawingJson = '{"strokes":[]}';
  let lastSyncedDrawing = { strokes: [] };
  let lastSyncedDrawingJson = '{"strokes":[]}';
  let serverVersion = 0;
  let createdAtSec = 0;
  let updatedAtSec = 0;
  let saveTimer = null;
  let reconnectTimer = null;
  let reconnectDelay = 500;

  let pileCreatedAtSec = 0;
  let pileUpdatedAtSec = 0;

  function renderAboutDates() {
    const lines = [];
    if (pileCreatedAtSec > 0) {
      lines.push("<strong>Pile created:</strong> " + formatTs(pileCreatedAtSec));
      lines.push("<strong>Pile updated:</strong> " + formatTs(pileUpdatedAtSec || pileCreatedAtSec));
    }
    if (createdAtSec > 0) {
      lines.push("<strong>Pad created:</strong> " + formatTs(createdAtSec));
      lines.push("<strong>Pad updated:</strong> " + formatTs(updatedAtSec || createdAtSec));
    }
    if (lines.length) {
      aboutDatesEl.innerHTML = lines.join("<br>");
      aboutDatesEl.hidden = false;
    } else {
      aboutDatesEl.textContent = "";
      aboutDatesEl.hidden = true;
    }
  }

  function updatePadDates(created, updated) {
    if (created > 0) createdAtSec = created;
    if (updated > 0) updatedAtSec = updated;
    renderAboutDates();
  }

  function updatePileDates(created, updated) {
    if (created > 0) pileCreatedAtSec = created;
    if (updated > 0) pileUpdatedAtSec = updated;
    renderAboutDates();
  }
  updatePadDates(0, 0);

  const WRAP_KEY = "coopad-wrap";
  function activeWrap() {
    try { return localStorage.getItem(WRAP_KEY) !== "off"; } catch (_) { return true; }
  }
  function applyWrap(on) {
    editor.setAttribute("wrap", on ? "soft" : "off");
    editor.classList.toggle("wrap", on);
    backdropInner.classList.toggle("wrap", on);
    if (wrapBtn) {
      wrapBtn.classList.toggle("active", on);
      wrapBtn.setAttribute("aria-pressed", String(on));
      const label = on ? "Disable word wrap" : "Enable word wrap";
      wrapBtn.title = label;
      wrapBtn.setAttribute("aria-label", label);
    }
    if (mWrapBtn) {
      mWrapBtn.classList.toggle("active", on);
      mWrapBtn.setAttribute("aria-checked", String(on));
    }
    if (mWrapLabel) {
      mWrapLabel.textContent = on ? "Word wrap: On" : "Word wrap: Off";
    }
    syncDocSize();
    renderColSel();
  }
  function toggleWrap() {
    const next = !editor.classList.contains("wrap");
    if (next && diagramCtrl.isAsciiToolActive()) {
      diagramCtrl.pauseDrawingForText();
    }
    try { localStorage.setItem(WRAP_KEY, next ? "on" : "off"); } catch (_) {}
    applyWrap(next);
  }
  if (wrapBtn) {
    wrapBtn.addEventListener("click", () => {
      toggleWrap();
      wrapBtn.blur();
    });
  }

  const THEME_KEY = "coopad-theme";
  const mediaDark = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  function activeTheme() {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      if (saved === "light" || saved === "dark") return saved;
    } catch (_) {}
    return mediaDark && mediaDark.matches ? "dark" : "light";
  }

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    if (themeColorMeta) themeColorMeta.content = theme === "dark" ? "#1c1a17" : "#f2eee7";
    const label = theme === "dark" ? "Light theme" : "Dark theme";
    const icon = theme === "dark" ? ICONS.SUN : ICONS.MOON;
    themeBtn.innerHTML = icon;
    themeBtn.title = "Switch to " + label.toLowerCase();
    themeBtn.setAttribute("aria-label", themeBtn.title);
    if (mThemeIcon) mThemeIcon.innerHTML = icon;
    if (mThemeLabel) mThemeLabel.textContent = label;
    if (CoopadMermaid) {
      if (mdPreview && !mdPreview.hidden && mdPreviewBody) {
        CoopadMermaid.hydrateMermaidBlocks(mdPreviewBody, theme);
      }
      if (diagramDialog && diagramDialog.open) {
        updateDiagramLivePreview();
      }
    }
  }
  themeBtn.addEventListener("click", () => {
    const next = activeTheme() === "dark" ? "light" : "dark";
    try { localStorage.setItem(THEME_KEY, next); } catch (_) {}
    applyTheme(next);
    themeBtn.blur();
  });
  if (mediaDark) {
    mediaDark.addEventListener("change", () => {
      try { if (!localStorage.getItem(THEME_KEY)) applyTheme(activeTheme()); } catch (_) {}
    });
  }
  applyTheme(activeTheme());

  const showToast = createToastController(toastEl, 2000);

  function showBanner(msg) {
    banner.textContent = msg;
    banner.classList.add("show");
  }
  function hideBanner() {
    banner.classList.remove("show");
  }

  function setStatus(text) {
    if (text) {
      statusEl.textContent = text;
      statusWrap.classList.add("show");
    } else {
      statusEl.textContent = "";
      statusWrap.classList.remove("show");
    }
  }
  function refreshStatus() {
    if (noPadSelected) {
      setStatus("");
    } else if (locked || awaitingPassphrase) {
      setStatus("Locked");
    } else if (!connected && (hasDisconnected || navigator.onLine === false)) {
      setStatus("Offline");
    } else {
      setStatus("");
    }
  }

  function isViewBlocked() {
    return noPadSelected || locked || awaitingPassphrase;
  }

  function isEditorBlocked() {
    return noPadSelected || locked || awaitingPassphrase || readOnly;
  }

  function currentLockSalt() {
    return lockState ? lockState.saltB64 : "";
  }

  function updateLockBtn() {
    const isProtected = Boolean(lockState || awaitingPassphrase);
    const icon = isProtected ? ICONS.LOCK_CLOSED : ICONS.LOCK_OPEN;
    lockBtn.innerHTML = icon;
    lockBtn.classList.toggle("active", isProtected);
    lockBtn.setAttribute("aria-pressed", String(isProtected));
    const label = awaitingPassphrase
      ? "Pad is locked — enter passphrase"
      : lockState
      ? "Pad is locked with passphrase"
      : "Lock pad with passphrase";
    lockBtn.title = label;
    lockBtn.setAttribute("aria-label", label);
    if (mLockBtn) {
      mLockBtn.classList.toggle("active", isProtected);
      if (mLockIcon) mLockIcon.innerHTML = icon;
      if (mLockLabel) {
        mLockLabel.textContent = awaitingPassphrase
          ? "Unlock pad"
          : lockState
          ? "Manage lock"
          : "Lock pad";
      }
    }
  }

  function updateMobileShareMenu() {
    if (!mShareRow || !mShareSingleBtn) return;
    const split = Boolean(canShareReadOnly && !readOnly);
    mShareRow.hidden = !split;
    mShareSingleBtn.hidden = split;
  }

  function derivePadKeys(keyStr) {
    return deriveScopedKeys("pad", keyStr);
  }

  function parsePadBody(obj) {
    if (obj && typeof obj.b === "string") {
      return { text: obj.b, drawing: sanitizeDrawing(obj.d) };
    }
    throw new Error("unsupported payload format");
  }

  async function encryptPayload(text, dr, activeLock = lockState) {
    const iv = new Uint8Array(12);
    crypto.getRandomValues(iv);
    const clean = dr ? sanitizeDrawing(dr) : { strokes: [] };
    const body = clean.strokes.length ? { b: text, d: clean } : { b: text };
    let env = body;
    if (activeLock && activeLock.key && activeLock.saltB64) {
      const innerIv = new Uint8Array(12);
      crypto.getRandomValues(innerIv);
      const innerCt = new Uint8Array(
        await crypto.subtle.encrypt(
          { name: "AES-GCM", iv: innerIv, additionalData: padIdLockBytes },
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
        { name: "AES-GCM", iv, additionalData: padIdBytes },
        cryptoKey,
        payload
      )
    );
    const out = new Uint8Array(12 + ct.length);
    out.set(iv, 0);
    out.set(ct, 12);
    return out;
  }

  async function decryptLockedEnvelope(lockMeta, key) {
    const innerIv = fromB64Url(lockMeta.iv);
    const innerCt = fromB64Url(lockMeta.ct);
    if (innerIv.length !== 12 || innerCt.length < 16) {
      throw new Error("invalid locked envelope");
    }
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: innerIv, additionalData: padIdLockBytes },
      key,
      innerCt
    );
    return parsePadBody(JSON.parse(dec.decode(plain)));
  }

  async function decryptPayload(bytes, activeLock = lockState) {
    if (bytes.length === 0) return { text: "", drawing: { strokes: [] } };
    if (bytes.length < 28) throw new Error("ciphertext truncated");
    const iv = bytes.subarray(0, 12);
    const ct = bytes.subarray(12);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: padIdBytes },
      cryptoKey,
      ct
    );
    const parsed = JSON.parse(dec.decode(plain));
    const lockMeta = extractLockMeta(parsed);
    if (lockMeta) {
      if (activeLock && activeLock.key && activeLock.saltB64 === lockMeta.salt && activeLock.iter === lockMeta.iter) {
        try {
          const decInner = await decryptLockedEnvelope(lockMeta, activeLock.key);
          return { text: decInner.text, drawing: decInner.drawing, lockMeta };
        } catch (_) {
          // Passphrase mismatch; fall through to request passphrase.
        }
      }
      return { lockedEnvelope: lockMeta };
    }
    return parsePadBody(parsed);
  }

  function diffBounds(a, b) {
    const isHigh = (c) => c >= 0xd800 && c <= 0xdbff;
    const isLow = (c) => c >= 0xdc00 && c <= 0xdfff;
    const minLen = Math.min(a.length, b.length);
    let prefix = 0;
    while (prefix < minLen && a.charCodeAt(prefix) === b.charCodeAt(prefix)) prefix++;
    if (
      prefix > 0 &&
      isHigh(a.charCodeAt(prefix - 1)) &&
      ((prefix < a.length && isLow(a.charCodeAt(prefix))) ||
        (prefix < b.length && isLow(b.charCodeAt(prefix))))
    ) {
      prefix--;
    }
    let suffix = 0;
    const maxSuf = minLen - prefix;
    while (
      suffix < maxSuf &&
      a.charCodeAt(a.length - 1 - suffix) === b.charCodeAt(b.length - 1 - suffix)
    ) {
      suffix++;
    }
    if (
      suffix > 0 &&
      isLow(a.charCodeAt(a.length - suffix)) &&
      ((a.length - suffix > 0 && isHigh(a.charCodeAt(a.length - suffix - 1))) ||
        (b.length - suffix > 0 && isHigh(b.charCodeAt(b.length - suffix - 1))))
    ) {
      suffix--;
    }
    return [prefix, suffix];
  }

  function adjustPos(pos, prefix, oldEnd, newEnd, delta) {
    if (pos <= prefix) return pos;
    if (pos >= oldEnd) return pos + delta;
    return newEnd;
  }

  let lastEditorText = "";
  let remoteHighlights = [];
  let highlightTick = null;

  function shiftHighlights(list, oldText, newText) {
    if (!list.length || oldText === newText) return list;
    const [prefix, suffix] = diffBounds(oldText, newText);
    const oldEnd = oldText.length - suffix;
    const newEnd = newText.length - suffix;
    const delta = newText.length - oldText.length;
    const out = [];
    for (const h of list) {
      let s = h.start;
      let e = h.end;
      if (e <= prefix) {
        // Strictly before edit.
      } else if (s >= oldEnd) {
        s += delta;
        e += delta;
      } else {
        if (s > prefix && s < oldEnd) s = newEnd;
        else if (s >= oldEnd) s += delta;
        if (e > prefix && e < oldEnd) e = prefix;
        else if (e >= oldEnd) e += delta;
      }
      if (e > s && s >= 0 && e <= newText.length) {
        out.push({ start: s, end: e, remainingMs: h.remainingMs, fading: h.fading });
      }
    }
    return out;
  }

  function addRemoteHighlight(oldText, newText) {
    remoteHighlights = shiftHighlights(remoteHighlights, oldText, newText);
    const [prefix, suffix] = diffBounds(oldText, newText);
    const insEnd = newText.length - suffix;
    if (insEnd > prefix) {
      const cleaned = [];
      for (const h of remoteHighlights) {
        if (h.end <= prefix || h.start >= insEnd) {
          cleaned.push(h);
        } else {
          if (h.start < prefix) cleaned.push({ ...h, end: prefix });
          if (h.end > insEnd) cleaned.push({ ...h, start: insEnd });
        }
      }
      cleaned.push({ start: prefix, end: insEnd, remainingMs: HIGHLIGHT_HOLD_MS, fading: false });
      cleaned.sort((a, b) => a.start - b.start);
      if (cleaned.length > 60) cleaned.splice(0, cleaned.length - 60);
      remoteHighlights = cleaned;
      ensureHighlightTimer();
    }
    renderHighlights();
  }

  function syncBackdropScroll() {
    if (!remoteHighlights.length) return;
    backdropInner.style.width = "max-content";
  }

  const MIN_ZOOM = 0.25;
  const MAX_ZOOM = 2.5;
  let docScale = 1;
  let docSurfaceW = 0;
  let docSurfaceH = 0;
  let docOverflowW = false;
  let docOverflowH = false;
  let pinchState = null;

  function applyDocScale() {
    const isDefault = Math.abs(docScale - 1) < 0.005;
    const isWrap = editor.classList.contains("wrap");
    document.documentElement.style.setProperty("--editor-scale", isDefault ? "1" : String(docScale));
    docSurface.style.transform = isDefault ? "" : "scale(" + docScale + ")";
    if (docSurfaceW > 0 && docSurfaceH > 0) {
      if (isDefault) {
        docSurface.style.width = docOverflowW ? docSurfaceW + "px" : "";
        docSurface.style.height = docOverflowH ? docSurfaceH + "px" : "";
        docSizer.style.width = docOverflowW ? docSurfaceW + "px" : "";
        docSizer.style.height = docOverflowH ? docSurfaceH + "px" : "";
      } else {
        docSurface.style.width = docSurfaceW + "px";
        docSurface.style.height = docSurfaceH + "px";
        docSizer.style.width = (isWrap && !docOverflowW ? Math.floor(docSurfaceW * docScale) : Math.ceil(docSurfaceW * docScale)) + "px";
        docSizer.style.height = Math.ceil(docSurfaceH * docScale) + "px";
      }
    }
    zoomPill.classList.toggle("show", !isDefault);
    if (!isDefault) zoomPill.textContent = Math.round(docScale * 100) + "%";
  }

  let mdScale = 1;
  let lastZoomTarget = "editor";

  function applyMdScale() {
    const isDefault = Math.abs(mdScale - 1) < 0.005;
    document.documentElement.style.setProperty("--md-scale", isDefault ? "1" : String(mdScale));
    if (mdZoomPill) {
      mdZoomPill.classList.toggle("show", !isDefault);
      if (!isDefault) mdZoomPill.textContent = Math.round(mdScale * 100) + "%";
    }
  }

  function syncDocSize() {
    const prevLeft = stage.scrollLeft;
    const prevTop = stage.scrollTop;
    const isDefault = Math.abs(docScale - 1) < 0.005;
    document.documentElement.style.setProperty("--editor-scale", isDefault ? "1" : String(docScale));
    const vw = stage.clientWidth || window.innerWidth || 1024;
    const vh = stage.clientHeight || window.innerHeight || 768;
    const drawB = drawingBounds(drawing);

    const hasText = editor.value.length > 0;
    const isWrap = editor.classList.contains("wrap");
    const baseW = isWrap ? Math.max(64, Math.floor(vw / docScale)) : vw;
    const baseH = Math.max(64, Math.floor(vh / docScale));
    let textW = baseW;
    if (hasText && !isWrap) {
      editor.style.width = "1px";
      textW = Math.max(baseW, editor.scrollWidth);
      editor.style.width = "";
    }
    if (asciiPreviewState) {
      textW = Math.max(textW, backdropInner.scrollWidth);
    }
    const neededW = Math.max(textW, drawB.maxX);
    docOverflowW = neededW > baseW;
    docSurfaceW = Math.max(baseW, neededW);

    let textH = baseH;
    if (hasText) {
      editor.style.width = docSurfaceW + "px";
      editor.style.height = "1px";
      textH = Math.max(baseH, editor.scrollHeight);
      editor.style.height = "";
      editor.style.width = "";
    }
    if (asciiPreviewState) {
      textH = Math.max(textH, backdropInner.scrollHeight);
    }
    const neededH = Math.max(textH, drawB.maxY);
    docOverflowH = neededH > baseH;
    docSurfaceH = Math.max(baseH, neededH);

    applyDocScale();

    if (stage.scrollLeft !== prevLeft) stage.scrollLeft = prevLeft;
    if (stage.scrollTop !== prevTop) stage.scrollTop = prevTop;
    syncBackdropScroll();
    scheduleMarkdownRender();
  }

  function renderHighlights() {
    if (!remoteHighlights.length && !asciiPreviewState) {
      backdrop.classList.remove("show");
      editor.classList.remove("has-highlights");
      backdropInner.textContent = "";
      return;
    }
    const text = asciiPreviewState ? asciiPreviewState.previewText : editor.value;
    const frag = document.createDocumentFragment();
    let cursor = 0;
    for (const h of remoteHighlights) {
      const s = Math.max(cursor, Math.min(h.start, text.length));
      const e = Math.max(s, Math.min(h.end, text.length));
      if (s > cursor) frag.appendChild(document.createTextNode(text.slice(cursor, s)));
      if (e > s) {
        const span = document.createElement("span");
        span.className = "remote-add";
        if (h.remainingMs < HIGHLIGHT_FADE_MS) {
          const pct = Math.max(0, Math.min(100, Math.round((h.remainingMs / HIGHLIGHT_FADE_MS) * 100)));
          span.style.color = "color-mix(in srgb, var(--remote-fg) " + pct + "%, var(--fg))";
          span.style.background = "color-mix(in srgb, var(--remote-bg) " + pct + "%, transparent)";
        }
        span.textContent = text.slice(s, e);
        frag.appendChild(span);
      }
      cursor = e;
    }
    if (cursor < text.length) frag.appendChild(document.createTextNode(text.slice(cursor)));
    if (text.endsWith("\n")) frag.appendChild(document.createTextNode("\n"));

    backdropInner.textContent = "";
    backdropInner.appendChild(frag);
    editor.classList.add("has-highlights");
    backdrop.classList.add("show");
    syncBackdropScroll();
  }

  function ensureHighlightTimer() {
    if (highlightTick) return;
    highlightTick = setInterval(() => {
      if (!remoteHighlights.length) {
        clearInterval(highlightTick);
        highlightTick = null;
        renderHighlights();
        return;
      }
      if (!document.hasFocus() || document.hidden) return;
      let needsRender = false;
      const next = [];
      for (const h of remoteHighlights) {
        h.remainingMs -= HIGHLIGHT_TICK_MS;
        if (h.remainingMs <= 0) {
          needsRender = true;
          continue;
        }
        if (h.remainingMs < HIGHLIGHT_FADE_MS) {
          h.fading = true;
          needsRender = true;
        }
        next.push(h);
      }
      remoteHighlights = next;
      if (needsRender) renderHighlights();
      if (!remoteHighlights.length) {
        clearInterval(highlightTick);
        highlightTick = null;
      }
    }, HIGHLIGHT_TICK_MS);
  }

  function applyTextPreservingCursor(newText, highlightAdded) {
    const oldText = editor.value;
    if (oldText === newText) return;
    const start = editor.selectionStart;
    const end = editor.selectionEnd;
    const scrollTop = stage.scrollTop;
    const scrollLeft = stage.scrollLeft;
    const [prefix, suffix] = diffBounds(oldText, newText);
    const oldEnd = oldText.length - suffix;
    const newEnd = newText.length - suffix;
    const delta = newText.length - oldText.length;

    editor.value = newText;
    syncDocSize();
    editor.setSelectionRange(
      adjustPos(start, prefix, oldEnd, newEnd, delta),
      adjustPos(end, prefix, oldEnd, newEnd, delta)
    );
    stage.scrollTop = scrollTop;
    stage.scrollLeft = scrollLeft;
    lastEditorText = newText;
    if (highlightAdded) {
      addRemoteHighlight(oldText, newText);
    } else if (remoteHighlights.length) {
      remoteHighlights = shiftHighlights(remoteHighlights, oldText, newText);
      renderHighlights();
    }
  }

  function mergeThreeWay(base, local, remote) {
    if (local === base) return remote;
    if (remote === base) return local;
    if (local === remote) return local;

    const [lPre, lSuf] = diffBounds(base, local);
    const lStart = lPre;
    const lEnd = base.length - lSuf;
    const lIns = local.slice(lPre, local.length - lSuf);

    const [rPre, rSuf] = diffBounds(base, remote);
    const rStart = rPre;
    const rEnd = base.length - rSuf;
    const rIns = remote.slice(rPre, remote.length - rSuf);

    if (lEnd <= rStart) {
      return base.slice(0, lStart) + lIns + base.slice(lEnd, rStart) + rIns + base.slice(rEnd);
    }
    if (rEnd <= lStart) {
      return base.slice(0, rStart) + rIns + base.slice(rEnd, lStart) + lIns + base.slice(lEnd);
    }
    if (lStart === lEnd && rStart === rEnd && lStart === rStart) {
      return base.slice(0, lStart) + rIns + lIns + base.slice(lEnd);
    }
    return remote;
  }

  let asciiPreviewState = null;
  let suppressFocusPause = false;

  function committedEditorText() {
    return asciiPreviewState ? asciiPreviewState.baseText : editor.value;
  }

  function refreshDrawingJson() {
    drawingJson = JSON.stringify(drawing);
  }

  function hasUnsyncedChanges() {
    return (
      committedEditorText() !== lastSyncedText ||
      drawingJson !== lastSyncedDrawingJson ||
      currentLockSalt() !== lastSyncedLockSalt
    );
  }

  let saveWaiters = [];

  function resolveAllSaveWaiters() {
    if (!saveWaiters.length) return;
    const list = saveWaiters;
    saveWaiters = [];
    for (const fn of list) fn();
  }

  function checkSaveSettled() {
    if (!saveWaiters.length) return;
    if (isEditorBlocked() || !connected || !initialized || !ws || ws.readyState !== WebSocket.OPEN) {
      resolveAllSaveWaiters();
      return;
    }
    if (!inFlight && !dirty && !hasUnsyncedChanges()) {
      resolveAllSaveWaiters();
    }
  }

  function scheduleSave(immediate) {
    if (isEditorBlocked()) return;
    dirty = true;
    refreshStatus();
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (!connected || !initialized) return;
    if (immediate) flushSave();
    else saveTimer = setTimeout(flushSave, DEBOUNCE_MS);
  }

  async function flushSave() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (isEditorBlocked() || !connected || !initialized || !ws || ws.readyState !== WebSocket.OPEN) {
      refreshStatus();
      checkSaveSettled();
      return;
    }
    if (inFlight) return;
    const snapshot = committedEditorText();
    const lockSaltSnap = currentLockSalt();
    const lockSnap = lockState;
    if (
      snapshot === lastSyncedText &&
      drawingJson === lastSyncedDrawingJson &&
      lockSaltSnap === lastSyncedLockSalt &&
      !dirty
    ) {
      refreshStatus();
      checkSaveSettled();
      return;
    }

    const drawSnap = cloneDrawing(drawing);
    const drawSnapJson = JSON.stringify(drawSnap);
    drawingJson = drawSnapJson;
    inFlight = true;
    inFlightText = snapshot;
    inFlightDrawing = drawSnap;
    inFlightDrawingJson = drawSnapJson;
    inFlightLockSalt = lockSaltSnap;
    dirty = false;
    refreshStatus();

    try {
      const ct = await encryptPayload(snapshot, drawSnap, lockSnap);
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        inFlight = false;
        inFlightText = null;
        inFlightDrawing = null;
        inFlightDrawingJson = null;
        inFlightLockSalt = null;
        dirty = true;
        refreshStatus();
        resolveAllSaveWaiters();
        return;
      }
      ws.send(buildSaveFrame(serverVersion, writeToken, ct));
    } catch (err) {
      inFlight = false;
      inFlightText = null;
      inFlightDrawing = null;
      inFlightDrawingJson = null;
      inFlightLockSalt = null;
      dirty = true;
      showBanner("Encryption error: " + err.message);
      refreshStatus();
      resolveAllSaveWaiters();
    }
  }

  async function drainPendingSave() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (!padId || isEditorBlocked() || !connected || !initialized || !ws || ws.readyState !== WebSocket.OPEN) {
      return;
    }
    if (!inFlight && (dirty || hasUnsyncedChanges())) {
      await flushSave();
    }
    if (!inFlight && !dirty && !hasUnsyncedChanges()) {
      return;
    }
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, 1500);
      saveWaiters.push(finish);
      checkSaveSettled();
    });
  }

  function updatePeers(peers) {
    peersEl.textContent = String(peers);
    const label = peers + " online";
    peersWrap.title = label;
    peersWrap.setAttribute("aria-label", label);
  }

  function cloneHighlightList(list) {
    return list.map((h) => ({
      start: h.start,
      end: h.end,
      remainingMs: h.remainingMs,
      fading: h.fading,
    }));
  }

  function onAsciiPreview(baseText, previewText) {
    if (!asciiPreviewState) {
      asciiPreviewState = {
        baseText,
        previewText,
        baseHighlights: cloneHighlightList(remoteHighlights),
      };
    } else {
      asciiPreviewState.previewText = previewText;
    }
    const prevLeft = stage.scrollLeft;
    const prevTop = stage.scrollTop;
    if (asciiPreviewState.baseHighlights.length) {
      remoteHighlights = shiftHighlights(
        cloneHighlightList(asciiPreviewState.baseHighlights),
        asciiPreviewState.baseText,
        previewText
      );
    } else {
      remoteHighlights = [];
    }
    renderHighlights();
    syncDocSize();
    if (stage.scrollLeft !== prevLeft) stage.scrollLeft = prevLeft;
    if (stage.scrollTop !== prevTop) stage.scrollTop = prevTop;
  }

  function onAsciiCancel() {
    if (!asciiPreviewState) return;
    const prevLeft = stage.scrollLeft;
    const prevTop = stage.scrollTop;
    remoteHighlights = asciiPreviewState.baseHighlights;
    asciiPreviewState = null;
    renderHighlights();
    syncDocSize();
    if (stage.scrollLeft !== prevLeft) stage.scrollLeft = prevLeft;
    if (stage.scrollTop !== prevTop) stage.scrollTop = prevTop;
  }

  function onAsciiCommit(baseText, finalText) {
    const prevLeft = stage.scrollLeft;
    const prevTop = stage.scrollTop;
    const wasFocused = document.activeElement === editor;
    if (asciiPreviewState) {
      remoteHighlights = asciiPreviewState.baseHighlights;
      asciiPreviewState = null;
    }
    const curr = editor.value;
    if (finalText === curr) {
      renderHighlights();
      syncDocSize();
      if (stage.scrollLeft !== prevLeft) stage.scrollLeft = prevLeft;
      if (stage.scrollTop !== prevTop) stage.scrollTop = prevTop;
      return false;
    }
    const [prefix, suffix] = diffBounds(curr, finalText);
    const ins = finalText.slice(prefix, finalText.length - suffix);
    const caret = prefix + ins.length;
    suppressFocusPause = true;
    try {
      replaceRange(prefix, curr.length - suffix, ins, caret, caret);
      if (!wasFocused) editor.blur();
    } finally {
      suppressFocusPause = false;
    }
    renderHighlights();
    if (stage.scrollLeft !== prevLeft) stage.scrollLeft = prevLeft;
    if (stage.scrollTop !== prevTop) stage.scrollTop = prevTop;
    return true;
  }

  function runNativeEditorCommand(cmd) {
    if (isEditorBlocked()) return false;
    if (asciiPreviewState) onAsciiCancel();
    clearColSel();
    const prevLeft = stage.scrollLeft;
    const prevTop = stage.scrollTop;
    const wasFocused = document.activeElement === editor;
    const before = editor.value;
    suppressFocusPause = true;
    try {
      editor.focus();
      document.execCommand(cmd);
      if (!wasFocused) editor.blur();
    } catch (_) {
      return false;
    } finally {
      suppressFocusPause = false;
    }
    const after = editor.value;
    if (after !== lastEditorText) {
      if (remoteHighlights.length) {
        remoteHighlights = shiftHighlights(remoteHighlights, lastEditorText, after);
        renderHighlights();
      }
      lastEditorText = after;
      syncDocSize();
      scheduleSave(false);
    }
    if (stage.scrollLeft !== prevLeft) stage.scrollLeft = prevLeft;
    if (stage.scrollTop !== prevTop) stage.scrollTop = prevTop;
    return after !== before;
  }

  function onUndoAscii() {
    return runNativeEditorCommand("undo");
  }

  function onRedoAscii() {
    return runNativeEditorCommand("redo");
  }

  const diagramCtrl = createDiagramController({
    stage,
    docSurface,
    editor,
    drawSvg,
    drawWorld,
    drawBar,
    drawToolsEl,
    drawBtn,
    asciiBar,
    asciiToolsEl,
    asciiBtn,
    textBtn,
    randomId: (prefix) => prefix + "_" + randomB64Url(6),
    isLocked: () => isEditorBlocked(),
    getDrawing: () => drawing,
    onMutated: () => {
      refreshDrawingJson();
      scheduleSave(false);
    },
    onLayoutChange: () => {
      syncDocSize();
    },
    getScale: () => docScale,
    isPinching: () => Boolean(pinchState),
    getText: () => committedEditorText(),
    onAsciiPreview,
    onAsciiCommit,
    onAsciiCancel,
    onUndoAscii,
    onRedoAscii,
    getCellFromPoint: (clientX, clientY) => clientPointToCell(clientX, clientY),
    getInitialAreaRect: () => {
      if (!colSel) return null;
      const r = normalizedColSel(colSel);
      if (r.right <= r.left) return null;
      colSel = null;
      colDragging = false;
      colAreaDrag = null;
      return r;
    },
    setAreaOverlay: (rectOrNull, state) => setAreaOverlay(rectOrNull, state),
  });

  function touchDist(t0, t1) {
    return Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
  }

  stage.addEventListener("touchstart", (e) => {
    if (e.touches.length === 2) {
      e.preventDefault();
      diagramCtrl.cancelActiveAction();
      const sRect = stage.getBoundingClientRect();
      const t0 = e.touches[0];
      const t1 = e.touches[1];
      const dist = Math.max(10, touchDist(t0, t1));
      const midX = (t0.clientX + t1.clientX) / 2 - sRect.left;
      const midY = (t0.clientY + t1.clientY) / 2 - sRect.top;
      pinchState = {
        startDist: dist,
        startScale: docScale,
        docX: (stage.scrollLeft + midX) / docScale,
        docY: (stage.scrollTop + midY) / docScale,
      };
    }
  }, { passive: false });

  stage.addEventListener("touchmove", (e) => {
    if (!pinchState || e.touches.length !== 2) return;
    e.preventDefault();
    const sRect = stage.getBoundingClientRect();
    const t0 = e.touches[0];
    const t1 = e.touches[1];
    const dist = Math.max(10, touchDist(t0, t1));
    const midX = (t0.clientX + t1.clientX) / 2 - sRect.left;
    const midY = (t0.clientY + t1.clientY) / 2 - sRect.top;
    docScale = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, pinchState.startScale * (dist / pinchState.startDist)));
    if (editor.classList.contains("wrap")) syncDocSize();
    else applyDocScale();
    stage.scrollLeft = editor.classList.contains("wrap") ? 0 : Math.max(0, pinchState.docX * docScale - midX);
    stage.scrollTop = Math.max(0, pinchState.docY * docScale - midY);
  }, { passive: false });

  function endPinch(e) {
    if (!pinchState || e.touches.length >= 2) return;
    if (Math.abs(docScale - 1) < 0.04) {
      docScale = 1;
      syncDocSize();
    }
    pinchState = null;
  }
  stage.addEventListener("touchend", endPinch);
  stage.addEventListener("touchcancel", endPinch);

  function zoomMdAt(nextScale, viewY) {
    let clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextScale));
    if (Math.abs(clamped - 1) < 0.025) clamped = 1;
    const anchorLine =
      mdPreviewScroll && mdOpen
        ? getPreviewSourceLineAt(mdPreviewScroll.scrollTop + viewY)
        : null;
    mdScale = clamped;
    applyMdScale();
    if (mdPreviewScroll && mdOpen && anchorLine !== null) {
      const target = getPreviewTopForSourceLine(anchorLine) - viewY;
      const maxPrev = Math.max(0, mdPreviewScroll.scrollHeight - mdPreviewScroll.clientHeight);
      lockScrollSync("editor");
      mdPreviewScroll.scrollTop = Math.max(0, Math.min(maxPrev, Math.round(target)));
    }
  }

  if (mdPreview) {
    mdPreview.addEventListener("pointerdown", () => { lastZoomTarget = "preview"; });
    mdPreview.addEventListener("pointerenter", () => { lastZoomTarget = "preview"; });
  }
  stage.addEventListener("pointerdown", () => { lastZoomTarget = "editor"; });
  stage.addEventListener("pointerenter", () => { lastZoomTarget = "editor"; });
  editor.addEventListener("focus", () => { lastZoomTarget = "editor"; });

  if (mdPreviewScroll) {
    let mdPinchState = null;
    mdPreviewScroll.addEventListener("touchstart", (e) => {
      if (e.touches.length === 2) {
        e.preventDefault();
        lastZoomTarget = "preview";
        const r = mdPreviewScroll.getBoundingClientRect();
        const t0 = e.touches[0];
        const t1 = e.touches[1];
        const dist = Math.max(10, touchDist(t0, t1));
        const midY = (t0.clientY + t1.clientY) / 2 - r.top;
        mdPinchState = {
          startDist: dist,
          startScale: mdScale,
          anchorLine: getPreviewSourceLineAt(mdPreviewScroll.scrollTop + midY),
        };
      }
    }, { passive: false });

    mdPreviewScroll.addEventListener("touchmove", (e) => {
      if (!mdPinchState || e.touches.length !== 2) return;
      e.preventDefault();
      const r = mdPreviewScroll.getBoundingClientRect();
      const t0 = e.touches[0];
      const t1 = e.touches[1];
      const dist = Math.max(10, touchDist(t0, t1));
      const midY = (t0.clientY + t1.clientY) / 2 - r.top;
      mdScale = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, mdPinchState.startScale * (dist / mdPinchState.startDist)));
      applyMdScale();
      const target = getPreviewTopForSourceLine(mdPinchState.anchorLine) - midY;
      const maxPrev = Math.max(0, mdPreviewScroll.scrollHeight - mdPreviewScroll.clientHeight);
      lockScrollSync("editor");
      mdPreviewScroll.scrollTop = Math.max(0, Math.min(maxPrev, Math.round(target)));
    }, { passive: false });

    const endMdPinch = (e) => {
      if (!mdPinchState || e.touches.length >= 2) return;
      if (Math.abs(mdScale - 1) < 0.04) {
        mdScale = 1;
        applyMdScale();
      }
      mdPinchState = null;
    };
    mdPreviewScroll.addEventListener("touchend", endMdPinch);
    mdPreviewScroll.addEventListener("touchcancel", endMdPinch);
  }

  function zoomAt(nextScale, viewX, viewY) {
    let clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextScale));
    if (Math.abs(clamped - 1) < 0.025) clamped = 1;
    const prevScale = docScale;
    const isWrap = editor.classList.contains("wrap");
    const anchorLine = isWrap ? scrollTopToSourceLine(stage.scrollTop + viewY) : null;
    const docX = (stage.scrollLeft + viewX) / prevScale;
    const docY = (stage.scrollTop + viewY) / prevScale;
    docScale = clamped;
    if (isWrap) syncDocSize();
    else applyDocScale();
    if (isWrap && anchorLine !== null) {
      stage.scrollLeft = 0;
      const maxStage = Math.max(0, stage.scrollHeight - stage.clientHeight);
      const nextTop = sourceLineToScrollTop(anchorLine) - viewY;
      lockScrollSync("preview");
      stage.scrollTop = Math.max(0, Math.min(maxStage, Math.round(nextTop)));
    } else {
      stage.scrollLeft = Math.max(0, docX * docScale - viewX);
      stage.scrollTop = Math.max(0, docY * docScale - viewY);
    }
  }

  zoomPill.addEventListener("click", () => {
    zoomAt(1, stage.clientWidth / 2, stage.clientHeight / 2);
  });

  if (mdZoomPill) {
    mdZoomPill.addEventListener("click", () => {
      zoomMdAt(1, mdPreviewScroll ? mdPreviewScroll.clientHeight / 2 : window.innerHeight / 2);
    });
  }

  window.addEventListener("wheel", (e) => {
    if ((!e.ctrlKey && !e.metaKey) || aboutDialog.open || lockDialog.open) return;
    e.preventDefault();
    const delta = Math.max(-120, Math.min(120, e.deltaY));
    const factor = Math.exp(-delta * 0.0015);
    const overPreview = Boolean(
      mdOpen && mdPreview && e.target instanceof Node && mdPreview.contains(e.target)
    );
    if (overPreview) {
      lastZoomTarget = "preview";
      const r = mdPreviewScroll ? mdPreviewScroll.getBoundingClientRect() : mdPreview.getBoundingClientRect();
      zoomMdAt(mdScale * factor, e.clientY - r.top);
      return;
    }
    lastZoomTarget = "editor";
    const sRect = stage.getBoundingClientRect();
    zoomAt(docScale * factor, e.clientX - sRect.left, e.clientY - sRect.top);
  }, { passive: false });

  const DEFAULT_PLACEHOLDER = editor.placeholder;

  function enterPassphraseLockView(version, peers, env) {
    serverVersion = version;
    initialized = true;
    awaitingPassphrase = true;
    lockState = null;
    pendingLockedFrame = { version, peers, env };
    dirty = false;
    inFlight = false;
    inFlightText = null;
    inFlightDrawing = null;
    inFlightDrawingJson = null;
    inFlightLockSalt = null;
    editor.value = "";
    editor.placeholder = "";
    editor.disabled = true;
    lastEditorText = "";
    lastSyncedText = "";
    drawing = { strokes: [] };
    drawingJson = '{"strokes":[]}';
    lastSyncedDrawing = { strokes: [] };
    lastSyncedDrawingJson = '{"strokes":[]}';
    remoteHighlights = [];
    renderHighlights();
    diagramCtrl.cancelActiveAction();
    diagramCtrl.render();
    syncDocSize();
    updateLockBtn();
    refreshStatus();
    resolveAllSaveWaiters();
    openLockDialog("unlock");
  }

  async function handleStateFrame(version, peers, ctBytes) {
    updatePeers(peers);
    let remote;
    try {
      remote = await decryptPayload(ctBytes);
    } catch (_) {
      locked = true;
      editor.disabled = true;
      diagramCtrl.cancelActiveAction();
      diagramCtrl.render();
      showBanner("Decryption failed: the encryption key in this URL is invalid or corrupted.");
      refreshStatus();
      resolveAllSaveWaiters();
      return;
    }

    if (remote.lockedEnvelope) {
      if (!isPileMode && window.CoopadLock && typeof window.CoopadLock.requestParentLock === "function") {
        const busLock = await window.CoopadLock.requestParentLock({
          kind: "pad",
          id: padId,
          saltB64: remote.lockedEnvelope.salt,
        });
        if (busLock && busLock.key && busLock.saltB64 === remote.lockedEnvelope.salt && busLock.iter === remote.lockedEnvelope.iter) {
          try {
            const decInner = await decryptLockedEnvelope(remote.lockedEnvelope, busLock.key);
            lockState = busLock;
            remote = { text: decInner.text, drawing: decInner.drawing, lockMeta: remote.lockedEnvelope };
          } catch (_) {}
        }
      }
      if (remote.lockedEnvelope) {
        hideBanner();
        enterPassphraseLockView(version, peers, remote.lockedEnvelope);
        return;
      }
    }

    const inheritNow = Boolean(!remote.lockMeta && parentLockState && !readOnly && !initialized);
    if (remote.lockMeta) {
      lastSyncedLockSalt = remote.lockMeta.salt;
      updateLockBtn();
    } else if (inheritNow) {
      lockState = parentLockState;
      lastSyncedLockSalt = "";
      updateLockBtn();
    } else if (lockState && !inFlight && !dirty) {
      lockState = null;
      lastSyncedLockSalt = "";
      updateLockBtn();
    } else if (!remote.lockMeta) {
      lastSyncedLockSalt = "";
    }

    if (awaitingPassphrase) {
      awaitingPassphrase = false;
      pendingLockedFrame = null;
      editor.placeholder = DEFAULT_PLACEHOLDER;
      editor.disabled = false;
      if (lockDialog.open && lockDialogMode === "unlock") lockDialog.close();
      updateLockBtn();
      diagramCtrl.render();
    }

    const remoteText = remote.text;
    const remoteDrawing = remote.drawing;
    const remoteDrawJson = JSON.stringify(remoteDrawing);

    hideBanner();
    serverVersion = version;
    const wasInit = !initialized;
    initialized = true;

    if (asciiPreviewState) {
      diagramCtrl.cancelActiveAction();
      if (asciiPreviewState) onAsciiCancel();
    }
    if (colAreaDrag) {
      if (colAreaDrag.lifted) onAsciiCancel();
      colAreaDrag = null;
      renderColSel();
    }

    const local = editor.value;
    let needResave = false;

    if (wasInit && !dirty && !inFlight) {
      lastSyncedText = remoteText;
      lastSyncedDrawing = cloneDrawing(remoteDrawing);
      lastSyncedDrawingJson = remoteDrawJson;
      drawing = cloneDrawing(remoteDrawing);
      drawingJson = remoteDrawJson;
      applyTextPreservingCursor(remoteText, false);
      diagramCtrl.render();
      maybeAutoOpenMobilePreview();
      // Eagerly persist version 1 (registering write_hash) on new editable pads in a pile
      // so read-only pile viewers cannot claim write ownership before the owner types.
      const eagerInitWriteHash = Boolean(isPileMode && version === 0 && writeToken && !readOnly);
      if (inheritNow || eagerInitWriteHash) {
        dirty = true;
        needResave = true;
      }
    } else if (local === remoteText && drawingJson === remoteDrawJson) {
      lastSyncedText = remoteText;
      lastSyncedDrawing = cloneDrawing(remoteDrawing);
      lastSyncedDrawingJson = remoteDrawJson;
      if (!inFlight) dirty = false;
    } else if (!dirty && !inFlight) {
      lastSyncedText = remoteText;
      lastSyncedDrawing = cloneDrawing(remoteDrawing);
      lastSyncedDrawingJson = remoteDrawJson;
      if (local !== remoteText) applyTextPreservingCursor(remoteText, true);
      if (drawingJson !== remoteDrawJson) {
        drawing = cloneDrawing(remoteDrawing);
        drawingJson = remoteDrawJson;
        diagramCtrl.render();
      }
    } else {
      const mergedText = mergeThreeWay(lastSyncedText, local, remoteText);
      const mergedDraw = mergeDrawingThreeWay(lastSyncedDrawing, drawing, remoteDrawing);
      const mergedDrawJson = JSON.stringify(mergedDraw);
      lastSyncedText = remoteText;
      lastSyncedDrawing = cloneDrawing(remoteDrawing);
      lastSyncedDrawingJson = remoteDrawJson;
      if (mergedText !== local) applyTextPreservingCursor(mergedText, true);
      if (mergedDrawJson !== drawingJson) {
        drawing = mergedDraw;
        drawingJson = mergedDrawJson;
        diagramCtrl.render();
      }
      if (mergedText !== remoteText || mergedDrawJson !== remoteDrawJson) {
        needResave = true;
      }
    }

    if (needResave) {
      dirty = true;
      if (!inFlight) scheduleSave(false);
    }

    if (dirty && !inFlight && hasUnsyncedChanges()) {
      flushSave();
    } else {
      if (!inFlight && !hasUnsyncedChanges()) dirty = false;
      refreshStatus();
      checkSaveSettled();
    }
  }

  let connectSeq = 0;

  function scheduleReconnect() {
    if (locked || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 1.7, 10000);
  }

  async function connect() {
    if (locked) return;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    const seq = ++connectSeq;
    if (ws) {
      try {
        ws.onclose = null;
        ws.close();
      } catch (_) {}
      ws = null;
    }

    let ticket = "";
    try {
      const resp = await fetch("/session/" + padId, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "X-Coopad-Client": "1" },
      });
      if (seq !== connectSeq || locked) return;
      if (resp.status === 403) {
        connected = false;
        hasDisconnected = true;
        refreshStatus();
        showBanner("Browser session expired — reload the page to reconnect.");
        return;
      }
      if (!resp.ok) {
        connected = false;
        hasDisconnected = true;
        refreshStatus();
        scheduleReconnect();
        return;
      }
      ticket = (await resp.text()).trim();
      if (!ticket || seq !== connectSeq || locked) return;
    } catch (_) {
      if (seq !== connectSeq || locked) return;
      connected = false;
      hasDisconnected = true;
      refreshStatus();
      scheduleReconnect();
      return;
    }

    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const sock = new WebSocket(
      proto + "//" + location.host + "/ws/" + padId + "?t=" + encodeURIComponent(ticket)
    );
    sock.binaryType = "arraybuffer";
    ws = sock;

    sock.onopen = () => {
      if (ws !== sock) return;
      connected = true;
      hasDisconnected = false;
      initialized = false;
      reconnectDelay = 500;
      refreshStatus();
    };

    sock.onmessage = async (ev) => {
      if (ws !== sock || !(ev.data instanceof ArrayBuffer)) return;
      const buf = new Uint8Array(ev.data);
      if (buf.length < 1) return;
      const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      const kind = buf[0];

      if (kind === MSG_STATE && buf.length >= 29) {
        const version = Number(view.getBigUint64(1, false));
        const peers = view.getUint32(9, false);
        const created = Number(view.getBigUint64(13, false));
        const updated = Number(view.getBigUint64(21, false));
        updatePadDates(created, updated);
        await handleStateFrame(version, peers, buf.subarray(29));
      } else if (kind === MSG_CONFLICT && buf.length >= 29) {
        const version = Number(view.getBigUint64(1, false));
        const peers = view.getUint32(9, false);
        const created = Number(view.getBigUint64(13, false));
        const updated = Number(view.getBigUint64(21, false));
        updatePadDates(created, updated);
        inFlight = false;
        inFlightText = null;
        inFlightDrawing = null;
        inFlightDrawingJson = null;
        inFlightLockSalt = null;
        dirty = true;
        await handleStateFrame(version, peers, buf.subarray(29));
      } else if (kind === MSG_PEERS && buf.length >= 5) {
        updatePeers(view.getUint32(1, false));
      } else if (kind === MSG_ACK && buf.length >= 25) {
        serverVersion = Number(view.getBigUint64(1, false));
        const created = Number(view.getBigUint64(9, false));
        const updated = Number(view.getBigUint64(17, false));
        updatePadDates(created, updated);
        if (inFlightText !== null) lastSyncedText = inFlightText;
        if (inFlightDrawing !== null) {
          lastSyncedDrawing = inFlightDrawing;
          lastSyncedDrawingJson = inFlightDrawingJson;
        }
        if (inFlightLockSalt !== null) lastSyncedLockSalt = inFlightLockSalt;
        inFlight = false;
        inFlightText = null;
        inFlightDrawing = null;
        inFlightDrawingJson = null;
        inFlightLockSalt = null;
        if (hasUnsyncedChanges()) {
          dirty = true;
          flushSave();
        } else {
          dirty = false;
          refreshStatus();
          checkSaveSettled();
        }
      } else if (kind === MSG_ERROR) {
        const msg = dec.decode(buf.subarray(1));
        inFlight = false;
        inFlightText = null;
        inFlightDrawing = null;
        inFlightDrawingJson = null;
        inFlightLockSalt = null;
        dirty = hasUnsyncedChanges();
        showBanner("Server: " + msg);
        refreshStatus();
        resolveAllSaveWaiters();
      }
    };

    sock.onclose = () => {
      if (ws !== sock) return;
      ws = null;
      connected = false;
      hasDisconnected = true;
      initialized = false;
      if (inFlight) {
        inFlight = false;
        inFlightText = null;
        inFlightDrawing = null;
        inFlightDrawingJson = null;
        inFlightLockSalt = null;
        dirty = true;
      }
      refreshStatus();
      resolveAllSaveWaiters();
      scheduleReconnect();
    };
    sock.onerror = () => {};
  }

  function replaceRange(start, end, text, newSelStart, newSelEnd) {
    const prev = editor.value;
    editor.focus();
    editor.setSelectionRange(start, end);
    let ok = false;
    try { ok = document.execCommand("insertText", false, text); } catch (_) { ok = false; }
    if (!ok) editor.setRangeText(text, start, end, "end");
    editor.setSelectionRange(newSelStart, newSelEnd);
    const curr = editor.value;
    if (remoteHighlights.length && curr !== prev) {
      remoteHighlights = shiftHighlights(remoteHighlights, prev, curr);
      renderHighlights();
    }
    lastEditorText = curr;
    syncDocSize();
    scheduleSave(false);
  }

  function lineBounds(val, start, end) {
    const ls = val.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
    let le = val.indexOf("\n", end > start && val[end - 1] === "\n" ? end - 1 : end);
    if (le === -1) le = val.length;
    return [ls, le];
  }

  // Column selection (Shift+Alt+Arrows or Alt+Drag).
  let colSel = null;
  let colDragging = false;
  let cachedMetrics = null;

  function getEditorMetrics() {
    const cs = getComputedStyle(editor);
    const key = cs.font + "|" + cs.lineHeight + "|" + cs.paddingLeft + "|" + cs.paddingTop;
    if (cachedMetrics && cachedMetrics.key === key) return cachedMetrics;
    const probe = document.createElement("span");
    probe.style.cssText =
      "position:fixed;visibility:hidden;white-space:pre;font:" + cs.font + ";letter-spacing:" + cs.letterSpacing;
    probe.textContent = "MMMMMMMMMM";
    document.body.appendChild(probe);
    const charW = probe.getBoundingClientRect().width / 10 || 9;
    probe.remove();
    const lineH = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.65 || 24.75;
    cachedMetrics = {
      key,
      charW,
      lineH,
      padL: parseFloat(cs.paddingLeft) || 0,
      padT: parseFloat(cs.paddingTop) || 0,
    };
    return cachedMetrics;
  }

  function posToLineCol(val, pos) {
    const lines = val.slice(0, pos).split("\n");
    return { line: lines.length - 1, col: lines[lines.length - 1].length };
  }

  function lineColToPos(val, line, col) {
    const lines = val.split("\n");
    const r = Math.max(0, Math.min(line, lines.length - 1));
    let offset = 0;
    for (let i = 0; i < r; i++) offset += lines[i].length + 1;
    return offset + Math.min(Math.max(0, col), lines[r].length);
  }

  function normalizedColSel(sel) {
    return {
      top: Math.min(sel.anchorLine, sel.focusLine),
      bottom: Math.max(sel.anchorLine, sel.focusLine),
      left: Math.min(sel.anchorCol, sel.focusCol),
      right: Math.max(sel.anchorCol, sel.focusCol),
    };
  }

  function applyColumnEdit(val, sel, mode, text) {
    const { top, bottom, left, right } = normalizedColSel(sel);
    const lines = val.split("\n");
    const clampedTop = Math.max(0, Math.min(top, lines.length - 1));
    const clampedBottom = Math.max(clampedTop, Math.min(bottom, lines.length - 1));
    const count = clampedBottom - clampedTop + 1;
    let nextCol = left;

    if (mode === "insert") {
      const insertLines = text.split("\n");
      const perLine = insertLines.length > 1;
      for (let i = 0; i < count; i++) {
        const idx = clampedTop + i;
        const ins = perLine ? (insertLines[i] ?? "") : text;
        let l = lines[idx];
        if (l.length < left) l += " ".repeat(left - l.length);
        lines[idx] = l.slice(0, left) + ins + l.slice(Math.min(right, l.length));
      }
      nextCol = left + (perLine ? 0 : text.length);
    } else if (mode === "backspace") {
      const delStart = left < right ? left : Math.max(0, left - 1);
      const delEnd = left < right ? right : left;
      for (let i = 0; i < count; i++) {
        const idx = clampedTop + i;
        const l = lines[idx];
        if (l.length > delStart) lines[idx] = l.slice(0, delStart) + l.slice(Math.min(delEnd, l.length));
      }
      nextCol = delStart;
    } else if (mode === "delete") {
      const delEnd = left < right ? right : left + 1;
      for (let i = 0; i < count; i++) {
        const idx = clampedTop + i;
        const l = lines[idx];
        if (l.length > left) lines[idx] = l.slice(0, left) + l.slice(Math.min(delEnd, l.length));
      }
      nextCol = left;
    }

    return {
      value: lines.join("\n"),
      sel: { anchorLine: clampedTop, focusLine: clampedBottom, anchorCol: nextCol, focusCol: nextCol },
    };
  }

  function extractColumnText(val, sel) {
    const { top, bottom, left, right } = normalizedColSel(sel);
    const lines = val.split("\n");
    const out = [];
    for (let r = top; r <= Math.min(bottom, lines.length - 1); r++) out.push(lines[r].slice(left, right));
    return out.join("\n");
  }

  let areaOverlayState = null;
  let colAreaDrag = null;

  function renderColSel() {
    let rect = null;
    let isAreaMove = false;
    let isAreaLifting = false;
    if (areaOverlayState && areaOverlayState.active && areaOverlayState.rect) {
      rect = areaOverlayState.rect;
      isAreaMove = true;
      isAreaLifting = Boolean(areaOverlayState.lifting);
    } else if (colSel) {
      rect = colAreaDrag && colAreaDrag.movedRect ? colAreaDrag.movedRect : normalizedColSel(colSel);
      if (colAreaDrag && colAreaDrag.lifted) {
        isAreaMove = true;
        isAreaLifting = true;
      }
    }
    if (!rect) {
      colBox.classList.remove("caret", "area-move", "area-lifting");
      colOverlay.classList.remove("show");
      return;
    }
    const { top, bottom, left, right } = rect;
    const m = getEditorMetrics();
    colBox.style.left = (m.padL + left * m.charW) + "px";
    colBox.style.top = (m.padT + top * m.lineH) + "px";
    colBox.style.height = ((bottom - top + 1) * m.lineH) + "px";
    colBox.style.width = Math.max(2, (right - left) * m.charW) + "px";
    colBox.classList.toggle("caret", !isAreaMove && left === right);
    colBox.classList.toggle("area-move", isAreaMove);
    colBox.classList.toggle("area-lifting", isAreaLifting);
    colOverlay.classList.add("show");
  }

  function setAreaOverlay(rectOrNull, state) {
    if (rectOrNull && state && state.active) {
      areaOverlayState = {
        rect: rectOrNull,
        active: true,
        lifting: Boolean(state.lifting),
      };
    } else {
      areaOverlayState = null;
    }
    renderColSel();
  }

  function clearColSel() {
    if (!colSel && !colAreaDrag) return;
    colSel = null;
    colDragging = false;
    colAreaDrag = null;
    renderColSel();
  }

  function clientPointToLineCol(clientX, clientY, allowBeyondBottom = false) {
    const m = getEditorMetrics();
    const rect = editor.getBoundingClientRect();
    const rawLine = Math.floor(((clientY - rect.top) / docScale - m.padT) / m.lineH);
    const rawCol = Math.round(((clientX - rect.left) / docScale - m.padL) / m.charW);
    if (allowBeyondBottom) {
      return { line: Math.max(0, Math.min(2000, rawLine)), col: Math.max(0, Math.min(2000, rawCol)) };
    }
    const lines = editor.value.split("\n");
    return { line: Math.max(0, Math.min(rawLine, lines.length - 1)), col: Math.max(0, rawCol) };
  }

  function clientPointToCell(clientX, clientY) {
    const m = getEditorMetrics();
    const rect = editor.getBoundingClientRect();
    const rawRow = Math.floor(((clientY - rect.top) / docScale - m.padT) / m.lineH);
    const rawCol = Math.floor(((clientX - rect.left) / docScale - m.padL) / m.charW);
    const row = Math.max(0, Math.min(2000, rawRow));
    const col = Math.max(0, Math.min(2000, rawCol));
    return {
      row,
      col,
      docX: m.padL + (Math.max(0, col) + 2) * m.charW,
      docY: m.padT + (Math.max(0, row) + 2) * m.lineH,
    };
  }

  function maybeAutoScrollStage(docX, docY, clientX, clientY) {
    const needW = Math.ceil(docX + 64);
    const needH = Math.ceil(docY + 96);
    let expanded = false;
    if (needW > docSurface.clientWidth) {
      docSurface.style.width = needW + "px";
      expanded = true;
    }
    if (needH > docSurface.clientHeight) {
      docSurface.style.height = needH + "px";
      expanded = true;
    }
    if (expanded) syncDocSize();
    const sRect = stage.getBoundingClientRect();
    const edge = 28;
    if (clientX > sRect.right - edge) stage.scrollLeft += Math.min(24, clientX - (sRect.right - edge));
    else if (clientX < sRect.left + edge && stage.scrollLeft > 0) stage.scrollLeft -= Math.min(24, (sRect.left + edge) - clientX);
    if (clientY > sRect.bottom - edge) stage.scrollTop += Math.min(24, clientY - (sRect.bottom - edge));
    else if (clientY < sRect.top + edge && stage.scrollTop > 0) stage.scrollTop -= Math.min(24, (sRect.top + edge) - clientY);
  }

  window.addEventListener("resize", () => {
    cachedMetrics = null;
    syncDocSize();
    renderColSel();
  });
  if (typeof ResizeObserver === "function") {
    new ResizeObserver(() => {
      cachedMetrics = null;
      syncDocSize();
      renderColSel();
    }).observe(stage);
  }
  editor.addEventListener("focus", () => {
    if (!suppressFocusPause) {
      diagramCtrl.pauseDrawingForText();
    }
  });

  editor.addEventListener("mousedown", (e) => {
    if (isEditorBlocked()) return;
    if (e.altKey && e.button === 0) {
      e.preventDefault();
      editor.focus();
      const pt = clientPointToLineCol(e.clientX, e.clientY);
      colSel = { anchorLine: pt.line, anchorCol: pt.col, focusLine: pt.line, focusCol: pt.col };
      colDragging = true;
      colAreaDrag = null;
      const pos = lineColToPos(editor.value, pt.line, pt.col);
      editor.setSelectionRange(pos, pos);
      renderColSel();
    } else if (e.button === 0 && !e.altKey && colSel && CoopadAscii && !diagramCtrl.isAsciiToolActive()) {
      const norm = normalizedColSel(colSel);
      const cell = clientPointToCell(e.clientX, e.clientY);
      if (
        norm.right > norm.left &&
        cell.row >= norm.top &&
        cell.row <= norm.bottom &&
        cell.col >= norm.left &&
        cell.col < norm.right
      ) {
        e.preventDefault();
        const clickPt = clientPointToLineCol(e.clientX, e.clientY);
        colAreaDrag = {
          startRow: cell.row,
          startCol: cell.col,
          lastRow: cell.row,
          lastCol: cell.col,
          clickLine: clickPt.line,
          clickCol: clickPt.col,
          origRect: norm,
          movedRect: norm,
          baseText: editor.value,
          previewText: editor.value,
          lifted: null,
        };
      } else {
        clearColSel();
      }
    } else {
      clearColSel();
    }
  });
  window.addEventListener("mousemove", (e) => {
    if (colAreaDrag) {
      const cell = clientPointToCell(e.clientX, e.clientY);
      maybeAutoScrollStage(cell.docX, cell.docY, e.clientX, e.clientY);
      if (cell.row === colAreaDrag.lastRow && cell.col === colAreaDrag.lastCol) return;
      colAreaDrag.lastRow = cell.row;
      colAreaDrag.lastCol = cell.col;
      if (!colAreaDrag.lifted) {
        colAreaDrag.lifted = CoopadAscii.liftArea(colAreaDrag.baseText, colAreaDrag.origRect);
        if (!colAreaDrag.lifted) {
          colAreaDrag = null;
          clearColSel();
          return;
        }
      }
      const moved = CoopadAscii.moveArea(
        colAreaDrag.lifted,
        cell.row - colAreaDrag.startRow,
        cell.col - colAreaDrag.startCol
      );
      if (!moved) return;
      colAreaDrag.movedRect = moved.rect;
      colAreaDrag.previewText = moved.text;
      onAsciiPreview(colAreaDrag.baseText, moved.text);
      renderColSel();
      return;
    }
    if (!colDragging || !colSel) return;
    const pt = clientPointToLineCol(e.clientX, e.clientY);
    colSel.focusLine = pt.line;
    colSel.focusCol = pt.col;
    renderColSel();
  });
  window.addEventListener("mouseup", () => {
    colDragging = false;
    if (!colAreaDrag) return;
    const drag = colAreaDrag;
    colAreaDrag = null;
    if (!drag.lifted) {
      clearColSel();
      editor.focus();
      const pos = lineColToPos(editor.value, drag.clickLine, drag.clickCol);
      editor.setSelectionRange(pos, pos);
      return;
    }
    const nextRect = drag.movedRect;
    onAsciiCommit(drag.baseText, drag.previewText);
    colSel = {
      anchorLine: nextRect.top,
      anchorCol: nextRect.left,
      focusLine: nextRect.bottom,
      focusCol: nextRect.right,
    };
    const pos = lineColToPos(editor.value, nextRect.bottom, nextRect.right);
    editor.setSelectionRange(pos, pos);
    renderColSel();
  });

  editor.addEventListener("paste", (e) => {
    if (!colSel || isEditorBlocked()) return;
    const text = e.clipboardData ? e.clipboardData.getData("text/plain") : "";
    e.preventDefault();
    const res = applyColumnEdit(editor.value, colSel, "insert", text);
    const pos = lineColToPos(res.value, res.sel.focusLine, res.sel.focusCol);
    replaceRange(0, editor.value.length, res.value, pos, pos);
    colSel = res.sel;
    renderColSel();
  });

  editor.addEventListener("input", () => {
    clearColSel();
    const curr = editor.value;
    if (remoteHighlights.length && curr !== lastEditorText) {
      remoteHighlights = shiftHighlights(remoteHighlights, lastEditorText, curr);
      renderHighlights();
    }
    lastEditorText = curr;
    syncDocSize();
    scheduleSave(false);
  });

  editor.addEventListener("keydown", (e) => {
    if (isEditorBlocked() || diagramCtrl.isAsciiToolActive()) return;
    if (colAreaDrag && e.key === "Escape") {
      e.preventDefault();
      if (colAreaDrag.lifted) onAsciiCancel();
      colAreaDrag = null;
      clearColSel();
      return;
    }
    const mod = e.ctrlKey || e.metaKey;
    const val = editor.value;
    const start = editor.selectionStart;
    const end = editor.selectionEnd;

    if (
      e.shiftKey && e.altKey && !mod &&
      (e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "ArrowLeft" || e.key === "ArrowRight")
    ) {
      e.preventDefault();
      const lines = val.split("\n");
      if (!colSel) {
        const pt = posToLineCol(val, start);
        colSel = { anchorLine: pt.line, anchorCol: pt.col, focusLine: pt.line, focusCol: pt.col };
      }
      if (e.key === "ArrowUp") colSel.focusLine = Math.max(0, colSel.focusLine - 1);
      else if (e.key === "ArrowDown") colSel.focusLine = Math.min(lines.length - 1, colSel.focusLine + 1);
      else if (e.key === "ArrowLeft") colSel.focusCol = Math.max(0, colSel.focusCol - 1);
      else if (e.key === "ArrowRight") colSel.focusCol += 1;
      const pos = lineColToPos(val, colSel.focusLine, colSel.focusCol);
      editor.setSelectionRange(pos, pos);
      renderColSel();
      return;
    }

    if (colSel) {
      if (e.key === "Escape") { e.preventDefault(); clearColSel(); return; }
      if (mod && !e.shiftKey && !e.altKey && (e.key.toLowerCase() === "c" || e.key.toLowerCase() === "x")) {
        e.preventDefault();
        const blockText = extractColumnText(val, colSel);
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(blockText).catch(() => {});
        if (e.key.toLowerCase() === "x") {
          const res = applyColumnEdit(val, colSel, "delete", "");
          const pos = lineColToPos(res.value, res.sel.focusLine, res.sel.focusCol);
          replaceRange(0, val.length, res.value, pos, pos);
          colSel = res.sel;
          renderColSel();
        }
        return;
      }
      if (e.key === "Backspace" && !mod && !e.altKey) {
        e.preventDefault();
        const res = applyColumnEdit(val, colSel, "backspace", "");
        const pos = lineColToPos(res.value, res.sel.focusLine, res.sel.focusCol);
        replaceRange(0, val.length, res.value, pos, pos);
        colSel = res.sel;
        renderColSel();
        return;
      }
      if (e.key === "Delete" && !mod && !e.altKey) {
        e.preventDefault();
        const res = applyColumnEdit(val, colSel, "delete", "");
        const pos = lineColToPos(res.value, res.sel.focusLine, res.sel.focusCol);
        replaceRange(0, val.length, res.value, pos, pos);
        colSel = res.sel;
        renderColSel();
        return;
      }
      if (e.key === "Tab" && !mod && !e.altKey) {
        e.preventDefault();
        const res = applyColumnEdit(val, colSel, "insert", "   ");
        const pos = lineColToPos(res.value, res.sel.focusLine, res.sel.focusCol);
        replaceRange(0, val.length, res.value, pos, pos);
        colSel = res.sel;
        renderColSel();
        return;
      }
      if (e.key.length === 1 && !mod && !e.altKey) {
        e.preventDefault();
        const res = applyColumnEdit(val, colSel, "insert", e.key);
        const pos = lineColToPos(res.value, res.sel.focusLine, res.sel.focusCol);
        replaceRange(0, val.length, res.value, pos, pos);
        colSel = res.sel;
        renderColSel();
        return;
      }
      if (e.key === "ArrowUp" || e.key === "ArrowDown" || e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "Enter") {
        clearColSel();
      }
    }

    if (e.key === "Tab" && !mod && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      replaceRange(start, end, "   ", start + 3, start + 3);
      return;
    }

    if (mod && e.shiftKey && !e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      const [ls, le] = lineBounds(val, start, end);
      const block = val.slice(ls, le);
      if (e.key === "ArrowUp") {
        if (ls === 0) return;
        const prevStart = val.lastIndexOf("\n", ls - 2) + 1;
        const prevLine = val.slice(prevStart, ls - 1);
        const shift = prevLine.length + 1;
        replaceRange(prevStart, le, block + "\n" + prevLine, start - shift, end - shift);
      } else {
        if (le >= val.length) return;
        let nextEnd = val.indexOf("\n", le + 1);
        if (nextEnd === -1) nextEnd = val.length;
        const nextLine = val.slice(le + 1, nextEnd);
        const shift = nextLine.length + 1;
        replaceRange(ls, nextEnd, nextLine + "\n" + block, start + shift, end + shift);
      }
      return;
    }

    if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === "d") {
      e.preventDefault();
      if (start !== end) {
        const sel = val.slice(start, end);
        replaceRange(end, end, sel, end, end + sel.length);
      } else {
        const [ls, le] = lineBounds(val, start, end);
        const line = val.slice(ls, le);
        const shift = line.length + 1;
        replaceRange(le, le, "\n" + line, start + shift, end + shift);
      }
      return;
    }
  });

  window.addEventListener("online", () => {
    if (!connected && !locked) connect();
  });
  window.addEventListener("offline", () => {
    connected = false;
    hasDisconnected = true;
    refreshStatus();
  });

  async function saveDocumentAsMd() {
    const filename = (padId ? "coopad-" + padId.slice(0, 8) : "coopad") + ".md";
    const text = editor.value;
    if (typeof window.showSaveFilePicker === "function") {
      try {
        const handle = await window.showSaveFilePicker({
          suggestedName: filename,
          types: [{ description: "Markdown file", accept: { "text/markdown": [".md"] } }],
        });
        const writable = await handle.createWritable();
        await writable.write(text);
        await writable.close();
        return;
      } catch (err) {
        if (err && err.name === "AbortError") return;
      }
    }
    const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function setSaveMenuOpen(open) {
    saveWrap.classList.toggle("open", open);
    saveBtn.classList.toggle("active", open);
    saveBtn.setAttribute("aria-expanded", String(open));
  }

  function setCopyMenuOpen(open) {
    copyWrap.classList.toggle("open", open);
    copyBtn.classList.toggle("active", open);
    copyBtn.setAttribute("aria-expanded", String(open));
  }

  function setMobileMenuOpen(open) {
    if (!menuWrap || !menuBtn) return;
    menuWrap.classList.toggle("open", open);
    menuBtn.classList.toggle("active", open);
    menuBtn.setAttribute("aria-expanded", String(open));
  }

  if (menuBtn) {
    menuBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setSaveMenuOpen(false);
      setCopyMenuOpen(false);
      setMobileMenuOpen(!menuWrap.classList.contains("open"));
      menuBtn.blur();
    });
  }
  if (mMdBtn) {
    mMdBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setMobileMenuOpen(false);
      mMdBtn.blur();
      if (isViewBlocked()) return;
      setMarkdownOpen(!mdOpen);
    });
  }
  if (mDiagramBtn) {
    mDiagramBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setMobileMenuOpen(false);
      mDiagramBtn.blur();
      openDiagramBuilder();
    });
  }
  if (mWrapBtn) {
    mWrapBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setMobileMenuOpen(false);
      toggleWrap();
    });
  }
  if (mLockBtn) {
    mLockBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setMobileMenuOpen(false);
      lockBtn.click();
    });
  }
  if (mSaveMdBtn) {
    mSaveMdBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setMobileMenuOpen(false);
      if (hasUnsyncedChanges() || dirty) scheduleSave(true);
      saveDocumentAsMd();
    });
  }
  if (mSavePdfBtn) {
    mSavePdfBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setMobileMenuOpen(false);
      if (hasUnsyncedChanges() || dirty) scheduleSave(true);
      saveDocumentAsPdf();
    });
  }
  if (mCopyEditBtn) {
    mCopyEditBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setMobileMenuOpen(false);
      sharePadLink("edit");
    });
  }
  if (mCopyViewBtn) {
    mCopyViewBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setMobileMenuOpen(false);
      sharePadLink("view");
    });
  }
  if (mShareSingleBtn) {
    mShareSingleBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setMobileMenuOpen(false);
      sharePadLink();
    });
  }
  if (mNewBtn) {
    mNewBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setMobileMenuOpen(false);
      openNewPad();
    });
  }
  if (mThemeBtn) {
    mThemeBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setMobileMenuOpen(false);
      const next = activeTheme() === "dark" ? "light" : "dark";
      try { localStorage.setItem(THEME_KEY, next); } catch (_) {}
      applyTheme(next);
    });
  }
  if (mAboutBtn) {
    mAboutBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      setMobileMenuOpen(false);
      aboutBtn.click();
    });
  }

  saveBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    setCopyMenuOpen(false);
    setSaveMenuOpen(!saveWrap.classList.contains("open"));
    saveBtn.blur();
  });
  saveMdBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    setSaveMenuOpen(false);
    if (hasUnsyncedChanges() || dirty) scheduleSave(true);
    saveDocumentAsMd();
  });
  savePdfBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    setSaveMenuOpen(false);
    if (hasUnsyncedChanges() || dirty) scheduleSave(true);
    saveDocumentAsPdf();
  });
  window.addEventListener("pointerdown", (ev) => {
    if (saveWrap.classList.contains("open") && !saveWrap.contains(ev.target)) {
      setSaveMenuOpen(false);
    }
    if (copyWrap.classList.contains("open") && !copyWrap.contains(ev.target)) {
      setCopyMenuOpen(false);
    }
    if (menuWrap && menuWrap.classList.contains("open") && !menuWrap.contains(ev.target)) {
      setMobileMenuOpen(false);
    }
  });

  function copyOrSharePadUrl(shareUrl, copiedMsg) {
    return sharedCopyOrShareUrl({
      url: shareUrl,
      title: "coopad",
      copiedMsg: copiedMsg || "Pad link copied",
      showToast,
      anchorEl: copyBtn,
      promptLabel: "Copy this private pad URL:",
    });
  }

  async function sharePadLink(mode) {
    if (isViewBlocked() || !padId || !activePadKeyB64) return;
    if (mode === "view" && canShareReadOnly && readKeyB64) {
      if (serverVersion === 0 && !readOnly && writeToken) {
        if (!connected || !initialized || !ws || ws.readyState !== WebSocket.OPEN) {
          showBanner("Connect online before sharing a view-only link.");
          return;
        }
        dirty = true;
        await drainPendingSave();
        if (serverVersion === 0) {
          showBanner("Could not initialize read-only protection — try again.");
          return;
        }
      }
      const viewUrl = location.origin + "/" + padId + "#r." + readKeyB64;
      await copyOrSharePadUrl(viewUrl, "View-only link copied");
      return;
    }
    // Always construct share URLs from the stored activePadKeyB64 rather than location.href
    // so accidental hash changes can never corrupt shared links.
    const shareUrl = location.origin + "/" + padId + "#" + activePadKeyB64;
    const msg = readOnly
      ? "View-only link copied"
      : canShareReadOnly
      ? "Edit link copied"
      : "Pad link copied";
    await copyOrSharePadUrl(shareUrl, msg);
  }

  copyBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    setSaveMenuOpen(false);
    copyBtn.blur();
    if (canShareReadOnly && !readOnly) {
      setCopyMenuOpen(!copyWrap.classList.contains("open"));
    } else {
      sharePadLink();
    }
  });
  copyEditBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    setCopyMenuOpen(false);
    sharePadLink("edit");
  });
  copyViewBtn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    setCopyMenuOpen(false);
    sharePadLink("view");
  });

  function openNewPad() {
    window.open("/", "_blank", "noopener");
  }
  newBtn.addEventListener("click", openNewPad);

  // Live Markdown preview pane (local UI state, remembered in localStorage)
  const MD_OPEN_KEY = "coopad-md-open";
  const MD_W_KEY = "coopad-md-w";
  const MD_DESKTOP_BP = 768;
  const MD_MIN_W = 240;
  const MD_MIN_EDITOR_W = 240;
  const mediaCoarse = window.matchMedia ? window.matchMedia("(hover: none) and (pointer: coarse)") : null;
  function isMdSplitMode() {
    return window.innerWidth >= MD_DESKTOP_BP && !(mediaCoarse && mediaCoarse.matches);
  }
  let mdOpen = false;
  let mdPreferredOpen = false;
  let mdPendingMobileAutoOpen = false;
  let mdPreferredW = null;
  let mdRenderRaf = 0;
  let mdRenderTimer = null;
  let lastRenderedMdText = null;
  let mdScrollLock = null;
  let mdScrollLockTimer = null;
  let mdSyncRaf = 0;
  let cachedMdMetrics = null;
  let cachedPreviewBlocks = null;
  let mdSavedCursor = null;
  let mdPreviewUserScrolled = false;
  let mdInitialPreviewScrollTop = 0;
  let mdEditorInteracted = false;

  try {
    mdPreferredOpen = localStorage.getItem(MD_OPEN_KEY) === "1";
  } catch (_) {}

  function ensureMarkdownRenderedForPrint() {
    if (!mdPreviewBody || !CoopadMarkdown || isViewBlocked()) return;
    const text = editor.value;
    if (text !== lastRenderedMdText) {
      lastRenderedMdText = text;
      mdPreviewBody.innerHTML = CoopadMarkdown.renderMarkdown(text);
    }
    if (CoopadMermaid) {
      CoopadMermaid.hydrateMermaidBlocks(mdPreviewBody, "light");
    }
  }

  async function saveDocumentAsPdf() {
    if (isViewBlocked() || !CoopadMarkdown || !CoopadPdf) return;
    const baseName = padId ? "coopad-" + padId.slice(0, 8) : "coopad";
    const filename = baseName + ".pdf";
    let fileHandle = null;
    if (typeof window.showSaveFilePicker === "function") {
      try {
        fileHandle = await window.showSaveFilePicker({
          suggestedName: filename,
          types: [{ description: "PDF document", accept: { "application/pdf": [".pdf"] } }],
        });
      } catch (err) {
        if (err && err.name === "AbortError") return;
      }
    }

    const temp = document.createElement("div");
    temp.className = "md-body";
    temp.style.cssText =
      "position:fixed;left:-99999px;top:0;width:720px;visibility:hidden;pointer-events:none;";
    temp.innerHTML = CoopadMarkdown.renderMarkdown(editor.value);
    document.body.appendChild(temp);
    let pdfBytes;
    try {
      if (CoopadMermaid) {
        try {
          await CoopadMermaid.hydrateMermaidBlocks(temp, "light");
        } catch (_) {}
      }
      pdfBytes = await CoopadPdf.generatePdfFromElement(temp, { title: baseName });
    } finally {
      temp.remove();
    }

    if (fileHandle) {
      const writable = await fileHandle.createWritable();
      await writable.write(pdfBytes);
      await writable.close();
      return;
    }
    const blob = new Blob([pdfBytes], { type: "application/pdf" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  window.addEventListener("beforeprint", ensureMarkdownRenderedForPrint);

  function getPileDrawerWidth() {
    if (!isPileMode || window.innerWidth < MD_DESKTOP_BP || document.body.classList.contains("pile-drawer-collapsed")) return 0;
    const raw = getComputedStyle(document.documentElement).getPropertyValue("--pile-drawer-w");
    const parsed = parseFloat(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 290;
  }

  function clampMarkdownWidth(w) {
    const avail = window.innerWidth - getPileDrawerWidth();
    const maxW = Math.max(MD_MIN_W, avail - MD_MIN_EDITOR_W);
    const minW = Math.min(MD_MIN_W, maxW);
    return Math.round(Math.max(minW, Math.min(maxW, w)));
  }

  function applyMarkdownWidth(w, persist) {
    if (!isMdSplitMode()) return;
    const target = Number.isFinite(w) ? w : Math.round((window.innerWidth - getPileDrawerWidth()) * 0.46);
    const clamped = clampMarkdownWidth(target);
    document.documentElement.style.setProperty("--md-preview-w", clamped + "px");
    if (persist) {
      mdPreferredW = clamped;
      try {
        localStorage.setItem(MD_W_KEY, String(clamped));
      } catch (_) {}
    }
  }

  try {
    const savedMdW = parseInt(localStorage.getItem(MD_W_KEY) || "", 10);
    if (Number.isFinite(savedMdW) && savedMdW >= MD_MIN_W) {
      mdPreferredW = savedMdW;
    }
  } catch (_) {}

  function renderMarkdownNow() {
    mdRenderRaf = 0;
    if (mdRenderTimer) {
      clearTimeout(mdRenderTimer);
      mdRenderTimer = null;
    }
    if (!mdOpen || !mdPreviewBody || !CoopadMarkdown || isViewBlocked()) return;
    const text = editor.value;
    if (text === lastRenderedMdText) return;
    lastRenderedMdText = text;
    mdPreviewBody.innerHTML = CoopadMarkdown.renderMarkdown(text);
    if (CoopadMermaid) {
      CoopadMermaid.hydrateMermaidBlocks(mdPreviewBody, activeTheme());
    }
  }

  function scheduleMarkdownRender() {
    if (!mdOpen || !mdPreviewBody || !CoopadMarkdown) return;
    if (isViewBlocked()) {
      if (lastRenderedMdText !== "") {
        lastRenderedMdText = "";
        mdPreviewBody.innerHTML = "";
      }
      return;
    }
    const text = editor.value;
    if (text === lastRenderedMdText) return;
    if (text.length > 32768) {
      if (mdRenderTimer) clearTimeout(mdRenderTimer);
      mdRenderTimer = setTimeout(() => {
        mdRenderTimer = null;
        if (!mdRenderRaf) mdRenderRaf = requestAnimationFrame(renderMarkdownNow);
      }, 60);
    } else if (!mdRenderRaf) {
      mdRenderRaf = requestAnimationFrame(renderMarkdownNow);
    }
  }

  function countWrappedRows(line, cpl) {
    const len = line.length;
    if (len <= cpl) return 1;
    let rows = 0;
    let pos = 0;
    while (pos < len) {
      rows++;
      const end = pos + cpl;
      if (end >= len) break;
      let sp = -1;
      for (let j = end; j > pos; j--) {
        const ch = line.charCodeAt(j);
        if (ch === 32 || ch === 9) {
          sp = j;
          break;
        }
      }
      pos = sp > pos ? sp + 1 : end;
    }
    return rows;
  }

  function getMdScrollMetrics() {
    const isWrap = editor.classList.contains("wrap");
    const editorW =
      editor.clientWidth || docSurfaceW || Math.max(64, Math.floor((stage.clientWidth || 320) / docScale));
    const editorSH = editor.scrollHeight;
    const stageH = stage.clientHeight || 0;
    const cacheKey =
      (isWrap ? "1" : "0") + "|" + docScale + "|" + editorW + "|" + editorSH + "|" + stageH + "|" + editor.value.length;
    if (cachedMdMetrics && cachedMdMetrics.key === cacheKey && cachedMdMetrics.val === editor.value) {
      return cachedMdMetrics.data;
    }
    const cs = getComputedStyle(editor);
    const m = getEditorMetrics();
    const padTopUnscaled = m.padT || parseFloat(cs.paddingTop) || 28;
    const padBottomUnscaled = parseFloat(cs.paddingBottom) || 96;
    const padLeft = m.padL || parseFloat(cs.paddingLeft) || 32;
    const padRight = parseFloat(cs.paddingRight) || 32;
    const lineHUnscaled = m.lineH || parseFloat(cs.lineHeight) || 24.75;
    const padTop = padTopUnscaled * docScale;
    const lineH = lineHUnscaled * docScale;
    const lines = editor.value.split("\n");
    const totalLines = Math.max(1, lines.length);
    let charsPerLine = 0;
    let lineRows = null;
    let rowScale = 1;
    if (isWrap) {
      const availW = Math.max(m.charW, editorW - padLeft - padRight);
      charsPerLine = Math.max(1, Math.floor(availW / m.charW));
      lineRows = new Array(lines.length);
      let estTotal = 0;
      for (let i = 0; i < lines.length; i++) {
        const r = countWrappedRows(lines[i], charsPerLine);
        lineRows[i] = r;
        estTotal += r;
      }
      const baseH = Math.max(64, Math.floor(stageH / docScale));
      if (estTotal > 0 && editorSH > baseH + 2) {
        const actualTotal = (editorSH - padTopUnscaled - padBottomUnscaled) / lineHUnscaled;
        if (actualTotal > 0) {
          rowScale = actualTotal / estTotal;
        }
      }
    }
    const data = { padTop, lineH, lines, totalLines, isWrap, lineRows, rowScale };
    cachedMdMetrics = { key: cacheKey, val: editor.value, data };
    return data;
  }

  function scrollTopToSourceLine(scrollTop, metrics) {
    const m = metrics || getMdScrollMetrics();
    const targetVisual = Math.max(0, (scrollTop - m.padTop) / m.lineH);
    if (!m.isWrap || !m.lineRows) {
      return Math.min(m.totalLines, targetVisual);
    }
    const scaledTarget = targetVisual / m.rowScale;
    let visual = 0;
    for (let i = 0; i < m.lineRows.length; i++) {
      const rows = m.lineRows[i];
      if (visual + rows > scaledTarget) {
        return i + (scaledTarget - visual) / rows;
      }
      visual += rows;
    }
    return m.totalLines;
  }

  function sourceLineToScrollTop(sourceLine, metrics) {
    const m = metrics || getMdScrollMetrics();
    const clampedLine = Math.max(0, Math.min(m.totalLines, sourceLine));
    if (!m.isWrap || !m.lineRows) {
      return m.padTop + clampedLine * m.lineH;
    }
    const whole = Math.floor(clampedLine);
    const frac = clampedLine - whole;
    let visual = 0;
    for (let i = 0; i < whole && i < m.lineRows.length; i++) {
      visual += m.lineRows[i];
    }
    if (frac > 0 && whole < m.lineRows.length) {
      visual += frac * m.lineRows[whole];
    }
    return m.padTop + visual * m.rowScale * m.lineH;
  }

  function lineToCharOffset(text, lineIndex) {
    if (lineIndex <= 0) return 0;
    let idx = 0;
    let line = 0;
    while (line < lineIndex && idx < text.length) {
      const nl = text.indexOf("\n", idx);
      if (nl === -1) return text.length;
      idx = nl + 1;
      line++;
    }
    return Math.min(idx, text.length);
  }

  function getPreviewSourceLineAt(scrollY) {
    if (!mdPreviewScroll) return 0;
    const prevTop = Math.max(0, scrollY);
    if (prevTop <= 1) return 0;
    const maxPrev = mdPreviewScroll.scrollHeight - mdPreviewScroll.clientHeight;
    const { totalLines } = getMdScrollMetrics();
    const blocks = getPreviewBlocks();
    if (blocks.length >= 2) {
      let prev = { line: 0, top: 0 };
      let next = { line: totalLines, top: mdPreviewScroll.scrollHeight };
      for (let i = 0; i < blocks.length; i++) {
        if (blocks[i].top <= prevTop) {
          prev = blocks[i];
        } else {
          next = blocks[i];
          break;
        }
      }
      const span = Math.max(1, next.top - prev.top);
      const ratio = Math.max(0, Math.min(1, (prevTop - prev.top) / span));
      return Math.max(0, Math.min(totalLines - 1, prev.line + ratio * (next.line - prev.line)));
    }
    if (maxPrev > 0) {
      return Math.max(0, Math.min(totalLines - 1, (prevTop / maxPrev) * (totalLines - 1)));
    }
    return 0;
  }

  function getPreviewTopSourceLine() {
    return mdPreviewScroll ? getPreviewSourceLineAt(mdPreviewScroll.scrollTop) : 0;
  }

  function getPreviewTopForSourceLine(curLine) {
    if (!mdPreviewScroll) return 0;
    const blocks = getPreviewBlocks();
    const { totalLines } = getMdScrollMetrics();
    if (blocks.length >= 2) {
      let prev = { line: 0, top: 0 };
      let next = { line: totalLines, top: mdPreviewScroll.scrollHeight };
      for (let i = 0; i < blocks.length; i++) {
        if (blocks[i].line <= curLine) {
          prev = blocks[i];
        } else {
          next = blocks[i];
          break;
        }
      }
      const span = Math.max(1, next.line - prev.line);
      const ratio = Math.max(0, Math.min(1, (curLine - prev.line) / span));
      return prev.top + ratio * (next.top - prev.top);
    }
    const maxPrev = Math.max(0, mdPreviewScroll.scrollHeight - mdPreviewScroll.clientHeight);
    return totalLines > 1 ? (curLine / (totalLines - 1)) * maxPrev : 0;
  }

  function getPreviewBlocks() {
    if (!mdPreviewBody || !mdPreviewScroll) return [];
    const cacheKey =
      mdScale +
      "|" +
      mdPreviewScroll.clientWidth +
      "|" +
      mdPreviewScroll.scrollHeight +
      "|" +
      mdPreviewBody.childElementCount;
    if (cachedPreviewBlocks && cachedPreviewBlocks.key === cacheKey) {
      return cachedPreviewBlocks.blocks;
    }
    const nodes = mdPreviewBody.querySelectorAll(":scope > [data-line]");
    const scrollRect = mdPreviewScroll.getBoundingClientRect();
    const scrollTop = mdPreviewScroll.scrollTop;
    const padTop = parseFloat(getComputedStyle(mdPreviewScroll).paddingTop) || 0;
    const out = [];
    for (let i = 0; i < nodes.length; i++) {
      const line = parseInt(nodes[i].getAttribute("data-line") || "", 10);
      if (Number.isFinite(line)) {
        const top = Math.max(0, nodes[i].getBoundingClientRect().top - scrollRect.top + scrollTop - padTop);
        out.push({ line, top });
      }
    }
    cachedPreviewBlocks = { key: cacheKey, blocks: out };
    return out;
  }

  function lockScrollSync(source) {
    mdScrollLock = source;
    if (mdScrollLockTimer) clearTimeout(mdScrollLockTimer);
    mdScrollLockTimer = setTimeout(() => {
      mdScrollLock = null;
      mdScrollLockTimer = null;
    }, 80);
  }

  function syncPreviewScrollFromEditorNow() {
    mdSyncRaf = 0;
    if (!mdOpen || !mdPreviewScroll || mdScrollLock === "preview") return;
    const maxStage = stage.scrollHeight - stage.clientHeight;
    const maxPrev = mdPreviewScroll.scrollHeight - mdPreviewScroll.clientHeight;
    if (maxPrev <= 0) return;
    if (stage.scrollTop <= 1) {
      lockScrollSync("editor");
      mdPreviewScroll.scrollTop = 0;
      return;
    }
    if (maxStage > 0 && stage.scrollTop >= maxStage - 2) {
      lockScrollSync("editor");
      mdPreviewScroll.scrollTop = maxPrev;
      return;
    }
    const metrics = getMdScrollMetrics();
    const curLine = scrollTopToSourceLine(stage.scrollTop, metrics);
    const maxLine = maxStage > 0 ? Math.max(1, scrollTopToSourceLine(maxStage, metrics)) : metrics.totalLines;
    const blocks = getPreviewBlocks();
    let targetTop;
    if (blocks.length >= 2) {
      let prev = { line: 0, top: 0 };
      let next = { line: maxLine, top: maxPrev };
      for (let i = 0; i < blocks.length; i++) {
        if (blocks[i].line <= curLine) {
          prev = blocks[i];
        } else {
          next = blocks[i];
          break;
        }
      }
      if (next.line > maxLine) {
        next = { line: maxLine, top: maxPrev };
      }
      const prevTop = Math.min(maxPrev, prev.top);
      const nextTop = Math.min(maxPrev, next.top);
      const span = Math.max(1, next.line - prev.line);
      const ratio = Math.max(0, Math.min(1, (curLine - prev.line) / span));
      targetTop = prevTop + ratio * Math.max(0, nextTop - prevTop);
    } else if (maxStage > 0) {
      targetTop = (stage.scrollTop / maxStage) * maxPrev;
    } else {
      targetTop = 0;
    }
    lockScrollSync("editor");
    mdPreviewScroll.scrollTop = Math.max(0, Math.min(maxPrev, targetTop));
  }

  function syncPreviewScrollFromEditor() {
    if (!mdOpen || !mdPreviewScroll || mdScrollLock === "preview") return;
    if (!mdSyncRaf) {
      mdSyncRaf = requestAnimationFrame(syncPreviewScrollFromEditorNow);
    }
  }

  function onPreviewScroll() {
    if (!mdOpen || !mdPreviewScroll || mdScrollLock === "editor") return;
    if (Math.abs(mdPreviewScroll.scrollTop - mdInitialPreviewScrollTop) > 4) {
      mdPreviewUserScrolled = true;
    }
  }

  function setMarkdownOpen(open, persist = true) {
    if (!mdPreview || !mdBtn) return;
    const next = Boolean(open && !noPadSelected);
    const wasOpen = mdOpen;
    let wasScrolled = false;
    let previewTargetLine = null;

    if (next && !wasOpen) {
      mdSavedCursor = {
        start: editor.selectionStart || 0,
        end: editor.selectionEnd || 0,
        scrollTop: stage.scrollTop,
      };
      mdPreviewUserScrolled = false;
      mdEditorInteracted = false;
    } else if (!next && wasOpen) {
      wasScrolled = mdPreviewUserScrolled;
      if (wasScrolled) {
        previewTargetLine = getPreviewTopSourceLine();
      }
    }

    mdOpen = next;
    if (persist) {
      mdPendingMobileAutoOpen = false;
      mdPreferredOpen = Boolean(open);
      try {
        localStorage.setItem(MD_OPEN_KEY, mdPreferredOpen ? "1" : "0");
      } catch (_) {}
    }
    mdPreview.hidden = !next;
    document.body.classList.toggle("md-open", next);
    mdBtn.classList.toggle("active", next);
    mdBtn.setAttribute("aria-pressed", String(next));
    if (mMdBtn) {
      mMdBtn.classList.toggle("active", next);
      mMdBtn.setAttribute("aria-pressed", String(next));
    }
    if (mMdLabel) {
      mMdLabel.textContent = next ? "Hide preview" : "Show preview";
    }
    if (next) {
      applyMarkdownWidth(mdPreferredW, false);
      lastRenderedMdText = null;
      renderMarkdownNow();
      syncDocSize();
      requestAnimationFrame(() => {
        syncPreviewScrollFromEditor();
        mdInitialPreviewScrollTop = mdPreviewScroll ? mdPreviewScroll.scrollTop : 0;
      });
    } else {
      syncDocSize();
      if (wasOpen && !isEditorBlocked()) {
        const focusEditor = isMdSplitMode();
        const maxStage = Math.max(0, stage.scrollHeight - stage.clientHeight);
        if (wasScrolled && previewTargetLine !== null) {
          const offset = lineToCharOffset(editor.value, Math.round(previewTargetLine));
          const targetTop = Math.max(0, Math.min(maxStage, Math.round(sourceLineToScrollTop(previewTargetLine))));
          if (focusEditor) {
            editor.focus({ preventScroll: true });
            editor.setSelectionRange(offset, offset);
          }
          stage.scrollTop = targetTop;
        } else if (mdSavedCursor && !mdEditorInteracted) {
          const start = Math.min(mdSavedCursor.start, editor.value.length);
          const end = Math.min(mdSavedCursor.end, editor.value.length);
          const targetTop = Math.max(0, Math.min(maxStage, mdSavedCursor.scrollTop));
          if (focusEditor) {
            editor.focus({ preventScroll: true });
            editor.setSelectionRange(start, end);
          }
          stage.scrollTop = targetTop;
        }
      }
      mdSavedCursor = null;
      mdPreviewUserScrolled = false;
      mdEditorInteracted = false;
    }
  }

  function prepareMarkdownForOpenedPad() {
    if (isMdSplitMode()) {
      mdPendingMobileAutoOpen = false;
      if (mdPreferredOpen && !mdOpen) setMarkdownOpen(true, false);
    } else {
      if (mdOpen) setMarkdownOpen(false, false);
      mdPendingMobileAutoOpen = Boolean(mdPreferredOpen);
    }
  }

  function maybeAutoOpenMobilePreview() {
    if (!mdPendingMobileAutoOpen) return;
    mdPendingMobileAutoOpen = false;
    if (
      !isMdSplitMode() &&
      mdPreferredOpen &&
      !mdOpen &&
      !isViewBlocked() &&
      editor.value.trim().length > 0
    ) {
      setMarkdownOpen(true, false);
    }
  }

  if (mdBtn) {
    mdBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (isViewBlocked()) return;
      mdBtn.blur();
      setMarkdownOpen(!mdOpen);
    });
  }

  editor.addEventListener("pointerdown", () => {
    if (mdOpen) {
      mdEditorInteracted = true;
      mdPreviewUserScrolled = false;
    }
  });
  editor.addEventListener("keydown", () => {
    if (mdOpen) {
      mdEditorInteracted = true;
      mdPreviewUserScrolled = false;
    }
  });

  function slugifyHeadingText(text) {
    return String(text || "")
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .replace(/\s+/g, "-");
  }

  if (mdPreviewBody) {
    // Intercept in-document #anchor clicks inside Markdown preview so they scroll the preview
    // pane instead of overwriting the E2EE #key fragment in the browser URL bar.
    mdPreviewBody.addEventListener("click", (ev) => {
      const link = ev.target && ev.target.closest ? ev.target.closest('a[href^="#"]') : null;
      if (!link) return;
      ev.preventDefault();
      let targetSlug = "";
      try {
        targetSlug = decodeURIComponent(link.getAttribute("href").slice(1)).trim().toLowerCase();
      } catch (_) {
        targetSlug = link.getAttribute("href").slice(1).trim().toLowerCase();
      }
      if (!targetSlug || !mdPreviewScroll) return;
      const seen = new Map();
      const headings = mdPreviewBody.querySelectorAll("h1, h2, h3, h4, h5, h6");
      for (const h of headings) {
        const base = slugifyHeadingText(h.textContent);
        if (!base) continue;
        const n = seen.get(base) || 0;
        seen.set(base, n + 1);
        const slug = n === 0 ? base : base + "-" + n;
        if (slug === targetSlug) {
          mdPreviewUserScrolled = true;
          mdPreviewScroll.scrollTo({ top: Math.max(0, h.offsetTop - 16), behavior: "smooth" });
          break;
        }
      }
    });
  }

  if (stage && mdPreviewScroll) {
    stage.addEventListener("scroll", syncPreviewScrollFromEditor, { passive: true });
    mdPreviewScroll.addEventListener("scroll", onPreviewScroll, { passive: true });
  }

  if (mdResizeHandle && mdPreview) {
    let resizingMd = false;
    let mdStartX = 0;
    let mdStartW = 0;
    mdResizeHandle.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0 || !isMdSplitMode()) return;
      ev.preventDefault();
      resizingMd = true;
      mdStartX = ev.clientX;
      mdStartW = mdPreview.getBoundingClientRect().width;
      mdResizeHandle.classList.add("active");
      document.body.classList.add("md-resizing");
      try { mdResizeHandle.setPointerCapture(ev.pointerId); } catch (_) {}
    });
    mdResizeHandle.addEventListener("pointermove", (ev) => {
      if (!resizingMd) return;
      const dx = mdStartX - ev.clientX;
      applyMarkdownWidth(mdStartW + dx, false);
      syncDocSize();
    });
    function endMdResize(ev) {
      if (!resizingMd) return;
      resizingMd = false;
      mdResizeHandle.classList.remove("active");
      document.body.classList.remove("md-resizing");
      try { mdResizeHandle.releasePointerCapture(ev.pointerId); } catch (_) {}
      applyMarkdownWidth(mdPreview.getBoundingClientRect().width, true);
      syncDocSize();
    }
    mdResizeHandle.addEventListener("pointerup", endMdResize);
    mdResizeHandle.addEventListener("pointercancel", endMdResize);
    mdResizeHandle.addEventListener("dblclick", () => {
      applyMarkdownWidth(null, true);
      syncDocSize();
    });
  }

  window.addEventListener("resize", () => {
    if (mdOpen && isMdSplitMode()) {
      applyMarkdownWidth(mdPreferredW, false);
    }
    if (diagramDialog && diagramDialog.open) {
      clampSavedDiagramPreviewHeight();
    }
  });

  // Visual Mermaid Diagram Builder (Form-based, outputs standard ```mermaid blocks)
  let diagType = "flowchart";
  let diagFlowDir = "LR";
  let diagNodes = [];
  let diagEdges = [];
  let diagSteps = [];
  let diagNodeSeq = 1;
  let diagEditRange = null;

  function resetDiagramBuilderDefaults() {
    diagType = "flowchart";
    diagFlowDir = "LR";
    diagNodeSeq = 4;
    diagNodes = [
      { id: "A", label: "Client", shape: "round" },
      { id: "B", label: "Server", shape: "rect" },
      { id: "C", label: "Database", shape: "cylinder" },
    ];
    diagEdges = [
      { from: "A", to: "B", label: "HTTP", connector: "arrow" },
      { from: "B", to: "C", label: "SQL", connector: "arrow" },
    ];
    diagSteps = [
      { from: "User", to: "Server", text: "Request", dashed: false },
      { from: "Server", to: "User", text: "Response", dashed: true },
    ];
  }

  function findMermaidBlockAtCursor(text, pos) {
    const lines = text.split("\n");
    let offset = 0;
    let curLine = 0;
    for (let i = 0; i < lines.length; i++) {
      const end = offset + lines[i].length;
      if (pos >= offset && pos <= end) {
        curLine = i;
        break;
      }
      offset = end + 1;
    }

    let openLine = -1;
    let fenceChar = "`";
    let fenceLen = 3;
    for (let i = curLine; i >= 0; i--) {
      const openM = /^ {0,3}(`{3,}|~{3,})\s*mermaid\s*$/i.exec(lines[i]);
      if (openM) {
        openLine = i;
        fenceChar = openM[1][0];
        fenceLen = openM[1].length;
        break;
      }
      if (i < curLine && /^ {0,3}(`{3,}|~{3,})\s*$/.test(lines[i])) {
        return null;
      }
    }
    if (openLine === -1) return null;

    let closeLine = -1;
    for (let i = openLine + 1; i < lines.length; i++) {
      const cm = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(lines[i]);
      if (cm && cm[1][0] === fenceChar && cm[1].length >= fenceLen) {
        closeLine = i;
        break;
      }
    }
    if (closeLine === -1 || curLine > closeLine) return null;

    let startIdx = 0;
    for (let i = 0; i < openLine; i++) startIdx += lines[i].length + 1;
    let endIdx = startIdx;
    for (let i = openLine; i <= closeLine; i++) {
      endIdx += lines[i].length + (i < closeLine ? 1 : 0);
    }
    return {
      start: startIdx,
      end: endIdx,
      code: lines.slice(openLine + 1, closeLine).join("\n"),
    };
  }

  function buildCurrentMermaidCode() {
    if (!CoopadMermaid) return "";
    if (diagType === "sequence") {
      return CoopadMermaid.generateSequence({ steps: diagSteps });
    }
    return CoopadMermaid.generateFlowchart({
      dir: diagFlowDir,
      nodes: diagNodes,
      edges: diagEdges,
    });
  }

  let diagPreviewSeq = 0;

  function updateDiagramLivePreview() {
    if (!diagLivePreview || !CoopadMermaid) return;
    const seq = ++diagPreviewSeq;
    const hasContent =
      diagType === "sequence"
        ? diagSteps.some((s) => String(s.from || "").trim() && String(s.to || "").trim())
        : diagNodes.length > 0;
    if (!hasContent) {
      diagLivePreview.textContent = "Add at least one box or step to preview.";
      return;
    }
    const code = buildCurrentMermaidCode();
    const theme = activeTheme();
    const cached = CoopadMermaid.getCachedSvg(code, theme);
    if (cached) {
      diagLivePreview.innerHTML = cached;
      return;
    }
    if (!diagLivePreview.querySelector("svg")) {
      diagLivePreview.textContent = "Loading diagram preview...";
    }
    CoopadMermaid.renderMermaidAsync(code, theme).then((res) => {
      if (seq !== diagPreviewSeq) return;
      if (res && res.ok && res.svg) {
        diagLivePreview.innerHTML = res.svg;
      } else {
        diagLivePreview.textContent = "Unable to preview diagram.";
      }
    });
  }

  function renderDiagramBuilderUi() {
    if (!diagramDialog) return;
    const isFlow = diagType === "flowchart";
    diagTabFlow.classList.toggle("active", isFlow);
    diagTabFlow.setAttribute("aria-selected", String(isFlow));
    diagTabSeq.classList.toggle("active", !isFlow);
    diagTabSeq.setAttribute("aria-selected", String(!isFlow));
    diagDirWrap.hidden = !isFlow;
    diagFlowEditor.hidden = !isFlow;
    diagSeqEditor.hidden = isFlow;

    diagDirLr.classList.toggle("active", diagFlowDir === "LR");
    diagDirLr.setAttribute("aria-pressed", String(diagFlowDir === "LR"));
    diagDirTd.classList.toggle("active", diagFlowDir === "TD");
    diagDirTd.setAttribute("aria-pressed", String(diagFlowDir === "TD"));

    diagInsertBtn.textContent = diagEditRange ? "Update diagram" : "Insert diagram";

    if (isFlow) {
      diagNodesList.textContent = "";
      diagNodes.forEach((node, idx) => {
        const row = document.createElement("div");
        row.className = "diag-row diag-row-node";

        const labelInp = document.createElement("input");
        labelInp.type = "text";
        labelInp.value = node.label;
        labelInp.placeholder = "Box label";
        labelInp.setAttribute("aria-label", "Box label");
        labelInp.addEventListener("input", () => {
          node.label = labelInp.value;
          updateDiagramEdgeSelects();
          updateDiagramLivePreview();
        });

        const shapeSel = document.createElement("select");
        shapeSel.className = "diag-shape-sel";
        shapeSel.setAttribute("aria-label", "Box shape");
        for (const [val, txt] of [
          ["rect", "Box"],
          ["round", "Rounded"],
          ["diamond", "Decision"],
          ["cylinder", "Database"],
          ["stadium", "Pill"],
        ]) {
          const opt = document.createElement("option");
          opt.value = val;
          opt.textContent = txt;
          if (node.shape === val) opt.selected = true;
          shapeSel.appendChild(opt);
        }
        shapeSel.addEventListener("change", () => {
          node.shape = shapeSel.value;
          updateDiagramLivePreview();
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "diag-del-btn";
        delBtn.innerHTML = "&times;";
        delBtn.title = "Remove box";
        delBtn.setAttribute("aria-label", "Remove box");
        delBtn.addEventListener("click", () => {
          const removedId = node.id;
          diagNodes.splice(idx, 1);
          diagEdges = diagEdges.filter((e) => e.from !== removedId && e.to !== removedId);
          renderDiagramBuilderUi();
        });

        row.append(labelInp, shapeSel, delBtn);
        diagNodesList.appendChild(row);
      });

      renderDiagramEdgesList();
    } else {
      diagStepsList.textContent = "";
      diagSteps.forEach((step, idx) => {
        const row = document.createElement("div");
        row.className = "diag-row diag-row-step";

        const fromInp = document.createElement("input");
        fromInp.type = "text";
        fromInp.value = step.from;
        fromInp.placeholder = "From";
        fromInp.setAttribute("aria-label", "From participant");
        fromInp.addEventListener("input", () => {
          step.from = fromInp.value;
          updateDiagramLivePreview();
        });

        const styleSel = document.createElement("select");
        styleSel.className = "diag-style-sel";
        styleSel.setAttribute("aria-label", "Arrow style");
        for (const [val, txt] of [
          ["solid", "→"],
          ["dashed", "⇢"],
        ]) {
          const opt = document.createElement("option");
          opt.value = val;
          opt.textContent = txt;
          if ((step.dashed ? "dashed" : "solid") === val) opt.selected = true;
          styleSel.appendChild(opt);
        }
        styleSel.addEventListener("change", () => {
          step.dashed = styleSel.value === "dashed";
          updateDiagramLivePreview();
        });

        const toInp = document.createElement("input");
        toInp.type = "text";
        toInp.value = step.to;
        toInp.placeholder = "To";
        toInp.setAttribute("aria-label", "To participant");
        toInp.addEventListener("input", () => {
          step.to = toInp.value;
          updateDiagramLivePreview();
        });

        const msgInp = document.createElement("input");
        msgInp.type = "text";
        msgInp.className = "diag-step-msg";
        msgInp.value = step.text;
        msgInp.placeholder = "Message";
        msgInp.setAttribute("aria-label", "Message");
        msgInp.addEventListener("input", () => {
          step.text = msgInp.value;
          updateDiagramLivePreview();
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "diag-del-btn";
        delBtn.innerHTML = "&times;";
        delBtn.title = "Remove step";
        delBtn.setAttribute("aria-label", "Remove step");
        delBtn.addEventListener("click", () => {
          diagSteps.splice(idx, 1);
          renderDiagramBuilderUi();
        });

        row.append(fromInp, styleSel, toInp, msgInp, delBtn);
        diagStepsList.appendChild(row);
      });
    }

    updateDiagramLivePreview();
  }

  function updateDiagramEdgeSelects() {
    if (!diagEdgesList) return;
    const selects = diagEdgesList.querySelectorAll("select[data-node-sel]");
    selects.forEach((sel) => {
      const cur = sel.value;
      sel.textContent = "";
      for (const n of diagNodes) {
        const opt = document.createElement("option");
        opt.value = n.id;
        opt.textContent = n.label || n.id;
        if (n.id === cur) opt.selected = true;
        sel.appendChild(opt);
      }
    });
  }

  function renderDiagramEdgesList() {
    diagEdgesList.textContent = "";
    diagEdges.forEach((edge, idx) => {
      const row = document.createElement("div");
      row.className = "diag-row diag-row-edge";

      const fromSel = document.createElement("select");
      fromSel.setAttribute("data-node-sel", "from");
      fromSel.setAttribute("aria-label", "From box");
      for (const n of diagNodes) {
        const opt = document.createElement("option");
        opt.value = n.id;
        opt.textContent = n.label || n.id;
        if (n.id === edge.from) opt.selected = true;
        fromSel.appendChild(opt);
      }
      fromSel.addEventListener("change", () => {
        edge.from = fromSel.value;
        updateDiagramLivePreview();
      });

      const connSel = document.createElement("select");
      connSel.className = "diag-style-sel";
      connSel.setAttribute("aria-label", "Line type");
      for (const [val, txt, title] of [
        ["arrow", "→", "Arrow"],
        ["line", "—", "Line"],
        ["dashed-arrow", "⇢", "Dashed arrow"],
        ["dashed-line", "┄", "Dashed line"],
        ["both-arrows", "↔", "Both arrows"],
      ]) {
        const opt = document.createElement("option");
        opt.value = val;
        opt.textContent = txt;
        opt.title = title;
        if ((edge.connector || "arrow") === val) opt.selected = true;
        connSel.appendChild(opt);
      }
      connSel.addEventListener("change", () => {
        edge.connector = connSel.value;
        updateDiagramLivePreview();
      });

      const toSel = document.createElement("select");
      toSel.setAttribute("data-node-sel", "to");
      toSel.setAttribute("aria-label", "To box");
      for (const n of diagNodes) {
        const opt = document.createElement("option");
        opt.value = n.id;
        opt.textContent = n.label || n.id;
        if (n.id === edge.to) opt.selected = true;
        toSel.appendChild(opt);
      }
      toSel.addEventListener("change", () => {
        edge.to = toSel.value;
        updateDiagramLivePreview();
      });

      const lblInp = document.createElement("input");
      lblInp.type = "text";
      lblInp.className = "diag-edge-label";
      lblInp.value = edge.label || "";
      lblInp.placeholder = "Label (optional)";
      lblInp.setAttribute("aria-label", "Line label");
      lblInp.addEventListener("input", () => {
        edge.label = lblInp.value;
        updateDiagramLivePreview();
      });

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "diag-del-btn";
      delBtn.innerHTML = "&times;";
      delBtn.title = "Remove line";
      delBtn.setAttribute("aria-label", "Remove line");
      delBtn.addEventListener("click", () => {
        diagEdges.splice(idx, 1);
        renderDiagramBuilderUi();
      });

      row.append(fromSel, connSel, toSel, lblInp, delBtn);
      diagEdgesList.appendChild(row);
    });
  }

  function openDiagramBuilder() {
    if (!diagramDialog || !CoopadMermaid || isEditorBlocked()) return;
    resetDiagramBuilderDefaults();
    diagEditRange = null;

    const existing = findMermaidBlockAtCursor(editor.value, editor.selectionStart || 0);
    if (existing) {
      const parsedFlow = CoopadMermaid.parseFlowchart(existing.code);
      if (parsedFlow && parsedFlow.nodes.length) {
        diagType = "flowchart";
        diagFlowDir = parsedFlow.dir === "TD" ? "TD" : "LR";
        diagNodes = parsedFlow.nodes.map((n) => ({
          id: n.id,
          label: n.label,
          shape: n.shape || "rect",
        }));
        diagEdges = parsedFlow.edges.map((e) => ({
          from: e.from,
          to: e.to,
          label: e.label || "",
          connector:
            e.arrowStart && e.arrowEnd
              ? "both-arrows"
              : !e.arrowEnd && e.style === "dashed"
              ? "dashed-line"
              : !e.arrowEnd
              ? "line"
              : e.style === "dashed"
              ? "dashed-arrow"
              : "arrow",
        }));
        diagNodeSeq = diagNodes.length + 1;
        diagEditRange = { start: existing.start, end: existing.end };
      } else {
        const parsedSeq = CoopadMermaid.parseSequence(existing.code);
        if (parsedSeq && parsedSeq.steps.length) {
          diagType = "sequence";
          diagSteps = parsedSeq.steps
            .filter((s) => s.kind === "msg")
            .map((s) => ({
              from: s.from,
              to: s.to,
              text: s.text || "",
              dashed: Boolean(s.dashed),
            }));
          if (!diagSteps.length) {
            diagSteps = [{ from: "User", to: "Server", text: "Request", dashed: false }];
          }
          diagEditRange = { start: existing.start, end: existing.end };
        }
      }
    }

    renderDiagramBuilderUi();
    clampSavedDiagramPreviewHeight();
    if (!diagramDialog.open) diagramDialog.showModal();
  }

  function commitDiagramBuilder() {
    if (!diagramDialog || isEditorBlocked()) return;
    const code = buildCurrentMermaidCode().trim();
    if (!code) {
      diagramDialog.close();
      return;
    }
    const block = "```mermaid\n" + code + "\n```";
    const val = editor.value;
    if (diagEditRange) {
      const pos = diagEditRange.start + block.length;
      replaceRange(diagEditRange.start, diagEditRange.end, block, pos, pos);
    } else {
      const selStart = editor.selectionStart || 0;
      const selEnd = editor.selectionEnd || selStart;
      const needBefore = selStart > 0 && val[selStart - 1] !== "\n" ? "\n\n" : selStart > 1 && val[selStart - 2] !== "\n" ? "\n" : "";
      const needAfter = selEnd < val.length && val[selEnd] !== "\n" ? "\n\n" : "\n";
      const insertText = needBefore + block + needAfter;
      const pos = selStart + insertText.length;
      replaceRange(selStart, selEnd, insertText, pos, pos);
    }
    diagramDialog.close();
    if (!mdOpen && isMdSplitMode()) {
      setMarkdownOpen(true);
    } else {
      scheduleMarkdownRender();
    }
  }

  if (diagramBtn) {
    diagramBtn.addEventListener("click", () => {
      diagramBtn.blur();
      openDiagramBuilder();
    });
  }
  const DIAG_PREVIEW_H_KEY = "coopad-diag-preview-h";
  function getDiagPreviewBounds() {
    const minH = window.innerWidth <= 600 ? 68 : 84;
    const maxH = Math.max(minH, window.innerHeight - 280);
    return { minH, maxH };
  }
  function applyDiagPreviewHeight(px, persist) {
    if (!diagLivePreview) return;
    if (px == null) {
      diagLivePreview.style.height = "";
      diagLivePreview.classList.remove("resized");
      if (persist) {
        try { localStorage.removeItem(DIAG_PREVIEW_H_KEY); } catch (_) {}
      }
      return;
    }
    const { minH, maxH } = getDiagPreviewBounds();
    const clamped = Math.round(Math.max(minH, Math.min(maxH, px)));
    diagLivePreview.style.height = clamped + "px";
    diagLivePreview.classList.add("resized");
    if (persist) {
      try { localStorage.setItem(DIAG_PREVIEW_H_KEY, String(clamped)); } catch (_) {}
    }
  }
  function clampSavedDiagramPreviewHeight() {
    if (!diagLivePreview) return;
    let saved = null;
    try {
      const raw = parseFloat(localStorage.getItem(DIAG_PREVIEW_H_KEY) || "");
      if (Number.isFinite(raw)) saved = raw;
    } catch (_) {}
    if (saved != null) {
      applyDiagPreviewHeight(saved, false);
    } else if (diagLivePreview.classList.contains("resized")) {
      const cur = parseFloat(diagLivePreview.style.height);
      if (Number.isFinite(cur)) applyDiagPreviewHeight(cur, false);
    }
  }
  if (diagPreviewResizeHandle && diagLivePreview) {
    let resizingDiagPreview = false;
    let diagResizeStartY = 0;
    let diagResizeStartH = 0;
    diagPreviewResizeHandle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      resizingDiagPreview = true;
      diagResizeStartY = e.clientY;
      diagResizeStartH = diagLivePreview.getBoundingClientRect().height || 140;
      document.body.classList.add("diag-preview-resizing");
      diagPreviewResizeHandle.classList.add("active");
      if (diagPreviewResizeHandle.setPointerCapture) {
        try { diagPreviewResizeHandle.setPointerCapture(e.pointerId); } catch (_) {}
      }
    });
    diagPreviewResizeHandle.addEventListener("pointermove", (e) => {
      if (!resizingDiagPreview) return;
      applyDiagPreviewHeight(diagResizeStartH + (e.clientY - diagResizeStartY), false);
    });
    function stopDiagPreviewResize() {
      if (!resizingDiagPreview) return;
      resizingDiagPreview = false;
      document.body.classList.remove("diag-preview-resizing");
      diagPreviewResizeHandle.classList.remove("active");
      const cur = parseFloat(diagLivePreview.style.height);
      if (Number.isFinite(cur)) applyDiagPreviewHeight(cur, true);
    }
    diagPreviewResizeHandle.addEventListener("pointerup", stopDiagPreviewResize);
    diagPreviewResizeHandle.addEventListener("pointercancel", stopDiagPreviewResize);
    diagPreviewResizeHandle.addEventListener("dblclick", () => applyDiagPreviewHeight(null, true));
  }
  if (diagCloseBtn) diagCloseBtn.addEventListener("click", () => diagramDialog.close());
  if (diagInsertBtn) diagInsertBtn.addEventListener("click", commitDiagramBuilder);
  if (diagramDialog) {
    diagramDialog.addEventListener("click", (e) => {
      if (e.target === diagramDialog) diagramDialog.close();
    });
  }
  if (diagTabFlow) {
    diagTabFlow.addEventListener("click", () => {
      diagType = "flowchart";
      renderDiagramBuilderUi();
    });
  }
  if (diagTabSeq) {
    diagTabSeq.addEventListener("click", () => {
      diagType = "sequence";
      renderDiagramBuilderUi();
    });
  }
  if (diagDirLr) {
    diagDirLr.addEventListener("click", () => {
      diagFlowDir = "LR";
      renderDiagramBuilderUi();
    });
  }
  if (diagDirTd) {
    diagDirTd.addEventListener("click", () => {
      diagFlowDir = "TD";
      renderDiagramBuilderUi();
    });
  }
  if (diagAddNodeBtn) {
    diagAddNodeBtn.addEventListener("click", () => {
      let id = "N" + diagNodeSeq++;
      while (diagNodes.some((n) => n.id === id)) id = "N" + diagNodeSeq++;
      diagNodes.push({ id, label: "Step " + diagNodes.length, shape: "rect" });
      renderDiagramBuilderUi();
      if (diagNodesList.lastElementChild) {
        diagNodesList.lastElementChild.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    });
  }
  if (diagAddEdgeBtn) {
    diagAddEdgeBtn.addEventListener("click", () => {
      if (!diagNodes.length) {
        diagNodes.push({ id: "A", label: "Start", shape: "round" });
      }
      const lastEdge = diagEdges[diagEdges.length - 1];
      let from = diagNodes[Math.max(0, diagNodes.length - 2)].id;
      let to = diagNodes[diagNodes.length - 1].id;
      if (lastEdge && diagNodes.some((n) => n.id === lastEdge.to)) {
        from = lastEdge.to;
        const fromIdx = diagNodes.findIndex((n) => n.id === from);
        to = diagNodes[(fromIdx + 1) % diagNodes.length].id;
      }
      diagEdges.push({ from, to, label: "", connector: "arrow" });
      renderDiagramBuilderUi();
      if (diagEdgesList.lastElementChild) {
        diagEdgesList.lastElementChild.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    });
  }
  if (diagAddStepBtn) {
    diagAddStepBtn.addEventListener("click", () => {
      const last = diagSteps[diagSteps.length - 1];
      diagSteps.push({
        from: last ? last.to : "User",
        to: last ? last.from : "Server",
        text: "Next step",
        dashed: false,
      });
      renderDiagramBuilderUi();
      if (diagStepsList.lastElementChild) {
        diagStepsList.lastElementChild.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    });
  }

  window.addEventListener("keydown", (e) => {
    const dialogOpen = aboutDialog.open || lockDialog.open || Boolean(diagramDialog && diagramDialog.open);
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !dialogOpen) {
      if (!e.shiftKey && (e.key.toLowerCase() === "s" || e.code === "KeyS")) {
        e.preventDefault();
        if (!isViewBlocked()) {
          setSaveMenuOpen(false);
          if (!readOnly && (hasUnsyncedChanges() || dirty)) scheduleSave(true);
          saveDocumentAsMd();
        }
        return;
      }
      if (e.key === "+" || e.key === "=" || e.code === "NumpadAdd") {
        e.preventDefault();
        if (mdOpen && (lastZoomTarget === "preview" || !isMdSplitMode())) {
          zoomMdAt(Math.round((mdScale + 0.1) * 10) / 10, mdPreviewScroll ? mdPreviewScroll.clientHeight / 2 : window.innerHeight / 2);
        } else {
          zoomAt(Math.round((docScale + 0.1) * 10) / 10, stage.clientWidth / 2, stage.clientHeight / 2);
        }
        return;
      }
      if (e.key === "-" || e.key === "_" || e.code === "NumpadSubtract") {
        e.preventDefault();
        if (mdOpen && (lastZoomTarget === "preview" || !isMdSplitMode())) {
          zoomMdAt(Math.round((mdScale - 0.1) * 10) / 10, mdPreviewScroll ? mdPreviewScroll.clientHeight / 2 : window.innerHeight / 2);
        } else {
          zoomAt(Math.round((docScale - 0.1) * 10) / 10, stage.clientWidth / 2, stage.clientHeight / 2);
        }
        return;
      }
      if (e.key === "0" || e.code === "Digit0" || e.code === "Numpad0") {
        e.preventDefault();
        if (mdOpen && (lastZoomTarget === "preview" || !isMdSplitMode())) {
          zoomMdAt(1, mdPreviewScroll ? mdPreviewScroll.clientHeight / 2 : window.innerHeight / 2);
        } else {
          zoomAt(1, stage.clientWidth / 2, stage.clientHeight / 2);
        }
        return;
      }
    }
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !dialogOpen) {
      const k = e.key.toLowerCase();
      if (k === "n" || e.code === "KeyN") { e.preventDefault(); openNewPad(); return; }
      if (k === "s" || e.code === "KeyS") {
        e.preventDefault();
        if (!isViewBlocked()) sharePadLink();
        return;
      }
      if (k === "m" || e.code === "KeyM") {
        e.preventDefault();
        if (!isViewBlocked()) setMarkdownOpen(!mdOpen);
        return;
      }
      if (k === "d" || e.code === "KeyD") {
        e.preventDefault();
        if (!isEditorBlocked()) openDiagramBuilder();
        return;
      }
      if (k === "p" || e.code === "KeyP") {
        e.preventDefault();
        if (!isViewBlocked()) {
          setSaveMenuOpen(false);
          if (!readOnly && (hasUnsyncedChanges() || dirty)) scheduleSave(true);
          saveDocumentAsPdf();
        }
        return;
      }
    }
    if (
      e.key === "Escape" &&
      (saveWrap.classList.contains("open") ||
        copyWrap.classList.contains("open") ||
        (menuWrap && menuWrap.classList.contains("open")))
    ) {
      setSaveMenuOpen(false);
      setCopyMenuOpen(false);
      setMobileMenuOpen(false);
      return;
    }
    if (e.key === "Escape" && colAreaDrag && !dialogOpen) {
      e.preventDefault();
      if (colAreaDrag.lifted) onAsciiCancel();
      colAreaDrag = null;
      clearColSel();
      return;
    }
    if ((document.activeElement !== editor || diagramCtrl.isModeActive()) && !dialogOpen) {
      diagramCtrl.handleKeydown(e);
    }
  });

  function setPassVisibility(show) {
    const type = show ? "text" : "password";
    lockPassInput.type = type;
    lockConfirmInput.type = type;
    lockEyeBtn.innerHTML = show ? ICONS.EYE_OFF : ICONS.EYE;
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
    const blockUnlockClose = isUnlock && !isPileMode;

    lockClose.hidden = blockUnlockClose;
    lockDialog.setAttribute("closedby", blockUnlockClose ? "none" : "closerequest");
    lockPassWrap.hidden = isManage;
    if (lockGenBtn) lockGenBtn.hidden = !isSet;
    if (lockCopyBtn) lockCopyBtn.hidden = !isSet;
    lockConfirmWrap.hidden = !isSet;
    lockCountEl.hidden = !isSet;
    lockActionsSet.hidden = !isSet;
    lockActionsUnlock.hidden = !isUnlock;
    if (lockUnlockCancelBtn) lockUnlockCancelBtn.hidden = !isPileMode;
    lockActionsManage.hidden = !isManage;

    if (isSet) {
      lockTitle.textContent = "Lock pad with passphrase";
      lockDesc.textContent =
        "Already protected by its private URL — add a passphrase for an extra layer of security.";
      lockPassInput.placeholder = "At least " + MIN_PASSPHRASE_LEN + " characters";
      lockSubmitBtn.textContent = "Lock pad";
    } else if (isUnlock) {
      lockTitle.textContent = "Passphrase required";
      lockDesc.textContent =
        "This pad is locked with a passphrase. Enter it below to unlock.";
      lockPassInput.placeholder = "Enter passphrase";
      lockUnlockBtn.textContent = "Unlock";
    } else {
      lockTitle.textContent = "Pad is locked";
      lockDesc.textContent =
        "This pad is locked with a passphrase. Do you want to remove it?";
    }

    updateLockFormState();
    if (!lockDialog.open) lockDialog.showModal();
    if (!isManage) lockPassInput.focus();
  }

  function cancelPadUnlockInPile() {
    if (!isPileMode || !awaitingPassphrase || lockBusy) return;
    closePadInPile("No pad selected. Select a pad from the pile drawer or create a new one.");
    if (window.CoopadEditor && typeof window.CoopadEditor.onUnlockCancel === "function") {
      window.CoopadEditor.onUnlockCancel();
    }
  }

  lockBtn.addEventListener("click", () => {
    if (locked) return;
    lockBtn.blur();
    if (awaitingPassphrase) openLockDialog("unlock");
    else if (lockState) openLockDialog("manage");
    else openLockDialog("set");
  });
  lockClose.addEventListener("click", () => {
    if (lockBusy) return;
    if (awaitingPassphrase) {
      if (isPileMode) cancelPadUnlockInPile();
      return;
    }
    lockDialog.close();
  });
  lockCancelBtn.addEventListener("click", () => {
    if (!lockBusy) lockDialog.close();
  });
  if (lockUnlockCancelBtn) {
    lockUnlockCancelBtn.addEventListener("click", () => {
      cancelPadUnlockInPile();
    });
  }
  lockManageCancelBtn.addEventListener("click", () => {
    if (!lockBusy) lockDialog.close();
  });
  lockDialog.addEventListener("cancel", (e) => {
    if (lockBusy || (awaitingPassphrase && !isPileMode)) {
      e.preventDefault();
      return;
    }
    if (awaitingPassphrase && isPileMode) {
      e.preventDefault();
      cancelPadUnlockInPile();
    }
  });
  lockDialog.addEventListener("close", () => {
    if (awaitingPassphrase && !isPileMode && !lockDialog.open) {
      lockDialog.showModal();
      lockPassInput.focus();
    }
  });
  bindBackdropClose(lockDialog, () => {
    if (!lockBusy) {
      if (awaitingPassphrase) {
        if (isPileMode) cancelPadUnlockInPile();
      } else {
        lockDialog.close();
      }
    }
  });
  lockEyeBtn.addEventListener("click", () => {
    setPassVisibility(lockPassInput.type === "password");
  });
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

  lockForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (lockBusy) return;

    if (lockDialogMode === "set") {
      const pass = lockPassInput.value;
      if (pass.length < MIN_PASSPHRASE_LEN) {
        lockErrEl.textContent = "Passphrase must be at least " + MIN_PASSPHRASE_LEN + " characters.";
        return;
      }
      if (pass !== lockConfirmInput.value) {
        lockErrEl.textContent = "Passphrases do not match.";
        return;
      }
      lockBusy = true;
      lockErrEl.textContent = "";
      lockSubmitBtn.textContent = "Locking...";
      updateLockFormState();
      try {
        const saltBytes = new Uint8Array(16);
        crypto.getRandomValues(saltBytes);
        const key = await derivePassphraseKey(pass, saltBytes, LOCK_ITER);
        lockState = { key, saltB64: toB64Url(saltBytes), iter: LOCK_ITER };
        lockPassInput.value = "";
        lockConfirmInput.value = "";
        updateLockBtn();
        lockDialog.close();
        scheduleSave(true);
      } catch (err) {
        lockErrEl.textContent = "Could not derive key: " + err.message;
      } finally {
        lockBusy = false;
        lockSubmitBtn.textContent = "Lock pad";
        updateLockFormState();
      }
    } else if (lockDialogMode === "unlock") {
      const pass = lockPassInput.value;
      if (!pass || !pendingLockedFrame) return;
      lockBusy = true;
      lockErrEl.textContent = "";
      lockUnlockBtn.textContent = "Unlocking...";
      updateLockFormState();
      try {
        const env = pendingLockedFrame.env;
        const saltBytes = fromB64Url(env.salt);
        const key = await derivePassphraseKey(pass, saltBytes, env.iter);
        const decInner = await decryptLockedEnvelope(env, key);
        lockState = { key, saltB64: env.salt, iter: env.iter };
        lastSyncedLockSalt = env.salt;
        awaitingPassphrase = false;
        pendingLockedFrame = null;
        lockPassInput.value = "";
        editor.placeholder = DEFAULT_PLACEHOLDER;
        editor.disabled = false;
        lastSyncedText = decInner.text;
        lastSyncedDrawing = cloneDrawing(decInner.drawing);
        lastSyncedDrawingJson = JSON.stringify(decInner.drawing);
        drawing = cloneDrawing(decInner.drawing);
        drawingJson = lastSyncedDrawingJson;
        applyTextPreservingCursor(decInner.text, false);
        diagramCtrl.render();
        updateLockBtn();
        refreshStatus();
        lockDialog.close();
        maybeAutoOpenMobilePreview();
        if (!mdOpen) editor.focus();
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

  lockRemoveBtn.addEventListener("click", () => {
    if (!lockState || lockBusy) return;
    lockState = null;
    updateLockBtn();
    lockDialog.close();
    scheduleSave(true);
  });

  aboutBtn.addEventListener("click", () => aboutDialog.showModal());
  aboutClose.addEventListener("click", () => aboutDialog.close());
  bindBackdropClose(aboutDialog, () => aboutDialog.close());

  let padSwitchSeq = 0;

  function teardownCurrentPad() {
    connectSeq++;
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (ws) {
      try {
        ws.onclose = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.close();
      } catch (_) {}
      ws = null;
    }
    lockState = null;
    parentLockState = null;
    awaitingPassphrase = false;
    pendingLockedFrame = null;
    lastSyncedLockSalt = "";
    mdPendingMobileAutoOpen = false;
    if (lockDialog.open) lockDialog.close();
    if (asciiPreviewState) {
      asciiPreviewState = null;
    }
    areaOverlayState = null;
    setSaveMenuOpen(false);
    clearColSel();
    connected = false;
    hasDisconnected = false;
    initialized = false;
    dirty = false;
    inFlight = false;
    inFlightText = null;
    inFlightDrawing = null;
    inFlightDrawingJson = null;
    inFlightLockSalt = null;
    resolveAllSaveWaiters();
    serverVersion = 0;
    createdAtSec = 0;
    updatedAtSec = 0;
    reconnectDelay = 500;
    editor.value = "";
    lastEditorText = "";
    lastSyncedText = "";
    drawing = { strokes: [] };
    drawingJson = '{"strokes":[]}';
    lastSyncedDrawing = { strokes: [] };
    lastSyncedDrawingJson = '{"strokes":[]}';
    remoteHighlights = [];
    renderHighlights();
    diagramCtrl.resetSession();
    updatePadDates(0, 0);
    updatePeers(1);
    docScale = 1;
    stage.scrollLeft = 0;
    stage.scrollTop = 0;
    syncDocSize();
    hideBanner();
  }

  async function closePadInPile(placeholderText) {
    const swSeq = ++padSwitchSeq;
    if (padId && !isEditorBlocked() && (inFlight || dirty || hasUnsyncedChanges() || saveTimer)) {
      await drainPendingSave();
    }
    if (swSeq !== padSwitchSeq) return false;
    teardownCurrentPad();
    padId = "";
    activePadKeyB64 = "";
    readKeyB64 = "";
    writeToken = null;
    readOnly = false;
    canShareReadOnly = false;
    padIdBytes = null;
    padIdLockBytes = null;
    cryptoKey = null;
    noPadSelected = true;
    locked = false;
    setCopyMenuOpen(false);
    setMobileMenuOpen(false);
    if (mdOpen) setMarkdownOpen(false, false);
    document.body.classList.remove("read-only");
    document.body.classList.add("pile-no-pad");
    editor.readOnly = false;
    editor.disabled = true;
    editor.placeholder = placeholderText || "No pad selected. Create a new pad or paste a coopad URL in the pile drawer.";
    diagramCtrl.render();
    updateLockBtn();
    updateMobileShareMenu();
    refreshStatus();
    return true;
  }

  async function openPadInPile(nextId, nextKeyB64, parentLock = null) {
    if (!/^[A-Za-z0-9_-]{16,32}$/.test(nextId)) {
      throw new Error("invalid pad id");
    }
    const derived = await derivePadKeys(nextKeyB64);
    const swSeq = ++padSwitchSeq;
    if (padId && !isEditorBlocked() && (inFlight || dirty || hasUnsyncedChanges() || saveTimer)) {
      await drainPendingSave();
    }
    if (swSeq !== padSwitchSeq) return false;
    teardownCurrentPad();
    parentLockState = parentLock && parentLock.key && parentLock.saltB64 ? parentLock : null;
    if (parentLockState) {
      lockState = parentLockState;
    }
    noPadSelected = false;
    locked = false;
    setCopyMenuOpen(false);
    setMobileMenuOpen(false);
    document.body.classList.remove("pile-no-pad");
    padId = nextId;
    activePadKeyB64 = nextKeyB64;
    readKeyB64 = derived.readKeyB64;
    writeToken = derived.writeToken;
    readOnly = derived.readOnly;
    canShareReadOnly = derived.canShareReadOnly;
    padIdBytes = enc.encode(padId);
    padIdLockBytes = enc.encode(padId + "|lock");
    cryptoKey = derived.key;
    document.body.classList.toggle("read-only", readOnly);
    editor.readOnly = readOnly;
    editor.disabled = false;
    editor.placeholder = readOnly ? "This pad is empty (view only)." : DEFAULT_PLACEHOLDER;
    if (readOnly) diagramCtrl.cancelActiveAction();
    diagramCtrl.render();
    updateLockBtn();
    updateMobileShareMenu();
    refreshStatus();
    prepareMarkdownForOpenedPad();
    connect();
    return true;
  }

  async function applyParentLockInPile(targetLock, prevLock = null) {
    parentLockState = targetLock && targetLock.key && targetLock.saltB64 ? targetLock : null;
    if (noPadSelected || locked || readOnly || !padId) return { status: "skipped" };

    if (parentLockState) {
      if (awaitingPassphrase && pendingLockedFrame) {
        const env = pendingLockedFrame.env;
        if (env.salt === parentLockState.saltB64 && env.iter === parentLockState.iter) {
          try {
            const decInner = await decryptLockedEnvelope(env, parentLockState.key);
            lockState = parentLockState;
            lastSyncedLockSalt = env.salt;
            awaitingPassphrase = false;
            pendingLockedFrame = null;
            editor.placeholder = DEFAULT_PLACEHOLDER;
            editor.disabled = false;
            lastSyncedText = decInner.text;
            lastSyncedDrawing = cloneDrawing(decInner.drawing);
            lastSyncedDrawingJson = JSON.stringify(decInner.drawing);
            drawing = cloneDrawing(decInner.drawing);
            drawingJson = lastSyncedDrawingJson;
            applyTextPreservingCursor(decInner.text, false);
            diagramCtrl.render();
            updateLockBtn();
            refreshStatus();
            if (lockDialog.open && lockDialogMode === "unlock") lockDialog.close();
            maybeAutoOpenMobilePreview();
          } catch (_) {}
        }
        return { status: "skipped" };
      }
      if (lockState && (lockState.saltB64 !== parentLockState.saltB64 || lockState.iter !== parentLockState.iter)) {
        return { status: "custom-locked" };
      }
      if (lockState && lockState.saltB64 === parentLockState.saltB64 && lockState.iter === parentLockState.iter && lastSyncedLockSalt === parentLockState.saltB64) {
        return { status: "skipped" };
      }
      lockState = parentLockState;
      updateLockBtn();
      dirty = true;
      scheduleSave(true);
      await drainPendingSave();
      return { status: "updated" };
    }

    // Unlocking parent: only remove if pad's lock matches prevLock.
    if (
      prevLock &&
      lockState &&
      lockState.saltB64 === prevLock.saltB64 &&
      lockState.iter === prevLock.iter
    ) {
      lockState = null;
      updateLockBtn();
      dirty = true;
      scheduleSave(true);
      await drainPendingSave();
      return { status: "updated" };
    }
    return { status: "skipped" };
  }

  window.CoopadEditor = {
    isPileMode,
    openPad: openPadInPile,
    closePad: closePadInPile,
    applyParentLock: applyParentLockInPile,
    getActivePadId: () => padId,
    setPileDates: updatePileDates,
    syncLayout: () => {
      if (mdOpen && isMdSplitMode()) {
        applyMarkdownWidth(mdPreferredW, false);
      }
      syncDocSize();
    },
    showToast,
    randomB64Url,
    toB64Url,
    fromB64Url,
    derivePadKeys,
  };

  async function init() {
    if (navigator.webdriver) {
      locked = true;
      editor.disabled = true;
      diagramCtrl.render();
      showBanner("Automated browsers are not supported.");
      refreshStatus();
      return;
    }
    if (!window.crypto || !window.crypto.subtle) {
      locked = true;
      editor.disabled = true;
      diagramCtrl.render();
      showBanner("Web Crypto API requires HTTPS or localhost. Open via HTTPS to enable end-to-end encryption.");
      refreshStatus();
      return;
    }

    if (isPileMode) {
      document.body.classList.add("pile-mode");
      await closePadInPile("No pad selected. Create a new pad or paste a coopad URL in the pile drawer.");
      return;
    }

    let pathId = location.pathname.replace(/^\/+|\/+$/g, "");
    let keyB64 = location.hash.startsWith("#") ? location.hash.slice(1) : "";

    if (!pathId) {
      pathId = randomB64Url(16);
      keyB64 = "e." + randomB64Url(32);
      history.replaceState(null, "", "/" + pathId + "#" + keyB64);
    }

    if (!/^[A-Za-z0-9_-]{16,32}$/.test(pathId)) {
      locked = true;
      editor.disabled = true;
      diagramCtrl.render();
      showBanner("Invalid pad URL.");
      refreshStatus();
      return;
    }

    try {
      const derived = await derivePadKeys(keyB64);
      cryptoKey = derived.key;
      readOnly = derived.readOnly;
      canShareReadOnly = derived.canShareReadOnly;
      readKeyB64 = derived.readKeyB64;
      writeToken = derived.writeToken;
    } catch (_) {
      locked = true;
      editor.disabled = true;
      diagramCtrl.render();
      showBanner("Missing or invalid encryption key in URL (#key). Cannot decrypt or edit this pad.");
      refreshStatus();
      return;
    }

    padId = pathId;
    activePadKeyB64 = keyB64;
    // Restore canonical #key immediately if any external or accidental hash navigation occurs.
    window.addEventListener("hashchange", () => {
      if (!isPileMode && padId && activePadKeyB64 && location.hash !== "#" + activePadKeyB64) {
        history.replaceState(null, "", "/" + padId + "#" + activePadKeyB64);
      }
    });
    updateMobileShareMenu();
    padIdBytes = enc.encode(padId);
    padIdLockBytes = enc.encode(padId + "|lock");
    document.body.classList.toggle("read-only", readOnly);
    editor.readOnly = readOnly;
    if (readOnly) {
      editor.placeholder = "This pad is empty (view only).";
      diagramCtrl.cancelActiveAction();
    }
    diagramCtrl.render();
    updateLockBtn();
    prepareMarkdownForOpenedPad();
    if (document.visibilityState === "prerender") {
      document.addEventListener(
        "visibilitychange",
        function onVis() {
          if (document.visibilityState !== "prerender") {
            document.removeEventListener("visibilitychange", onVis);
            connect();
          }
        }
      );
    } else {
      connect();
    }
  }

  diagramCtrl.exitDrawMode();
  applyWrap(activeWrap());
  init();
})();
