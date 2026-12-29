(() => {
  "use strict";

  const CoopadLock =
    (typeof globalThis !== "undefined" && globalThis.CoopadLock) ||
    (typeof window !== "undefined" && window.CoopadLock);
  const {
    MSG_STATE,
    MSG_PEERS,
    MSG_ACK,
    MSG_ERROR,
    MSG_CONFLICT,
    MIN_PASSPHRASE_LEN,
    LOCK_ITER,
    ICONS,
    toB64Url,
    fromB64Url,
    randomB64Url,
    isValidId,
    isValidKeyB64: isValidPileKeyB64,
    formatTs,
    reorderById: reorderPiles,
    extractLockMeta,
    derivePassphraseKey,
    deriveChildReadKeyB64,
    deriveScopedKeys,
    aadForKind,
    encryptOuter,
    wrapWithLock,
    decryptEditKeysMap,
    buildSaveFrame,
    ensureEntityInitialized,
    createToastController,
    copyOrShareUrl: sharedCopyOrShareUrl,
    bindBackdropClose,
    bindHoldToConfirm,
  } = CoopadLock;

  const DEBOUNCE_MS = 120;
  const MAX_PILE_NAME_LEN = 50;
  const MAX_TAG_LEN = 30;
  const MAX_TAGS_PER_PILE = 20;
  const REMOVE_HOLD_MS = 900;
  const THEME_KEY = "coopad-theme";
  const SPLIT_PCT_KEY = "coopad_box_split";
  const DEFAULT_SPLIT_PCT = 50;
  const MIN_SPLIT_PCT = 20;
  const MAX_SPLIT_PCT = 80;

  const enc = new TextEncoder();
  const dec = new TextDecoder();

  function derivePileReadKeyB64(pileKeyStr) {
    return deriveChildReadKeyB64("pile", pileKeyStr);
  }

  function deriveBoxKeys(keyStr) {
    return deriveScopedKeys("box", keyStr);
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

  async function encryptBoxPayload(box, key, boxId, activeLock = null, editKey = null) {
    const clean = sanitizeBox(box);
    const aads = aadForKind("box", boxId);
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
          { name: "AES-GCM", iv: editIv, additionalData: aads.edit },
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
    const { env } = await wrapWithLock(body, activeLock, aads.lock);
    return encryptOuter(env, key, aads.outer);
  }

  async function unpackBoxBody(parsed, boxId, editKey = null) {
    if (parsed && parsed.v === 2 && Array.isArray(parsed.piles)) {
      const editKeys = await decryptEditKeysMap(parsed.editBox, editKey, aadForKind("box", boxId).edit);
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
  const ICON_SUN = ICONS.SUN;
  const ICON_MOON = ICONS.MOON;
  const ICON_LOCK_OPEN = ICONS.LOCK_OPEN;
  const ICON_LOCK_CLOSED = ICONS.LOCK_CLOSED;
  const ICON_EYE = ICONS.EYE;
  const ICON_EYE_OFF = ICONS.EYE_OFF;
  const ICON_GRIP = ICONS.GRIP;
  const ICON_EDIT = ICONS.EDIT;
  const ICON_TAG = ICONS.TAG;
  const ICON_ARCHIVE = ICONS.ARCHIVE;
  const ICON_UNARCHIVE = ICONS.UNARCHIVE;
  const ICON_DEL = ICONS.DEL;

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
  bindBackdropClose(aboutDialog, () => aboutDialog.close());

  // --- Toast & Banner ---
  const showToast = createToastController(toastEl, 1800);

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
  function removePile(id) {
    if (!isInteractive()) return;
    const idx = boxData.piles.findIndex((p) => p.id === id);
    if (idx === -1 || !boxData.piles[idx].a) return;
    boxData.piles.splice(idx, 1);
    markDirty();
    renderAll();
  }

  const removeConfirmCtrl = bindHoldToConfirm({
    dialogEl: removeDialog,
    closeBtn: removeCloseBtn,
    cancelBtn: removeCancelBtn,
    confirmBtn: removeConfirmBtn,
    holdMs: REMOVE_HOLD_MS,
    onConfirm: removePile,
  });

  function closeRemoveDialog() {
    removeConfirmCtrl.close();
  }

  function confirmRemovePile(id) {
    if (!isInteractive()) return;
    const item = boxData.piles.find((p) => p.id === id);
    if (!item || !item.a) return; // Removing piles is only possible from Archived
    removeConfirmCtrl.open(id);
  }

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
  let boxSaveWaiters = [];

  function resolveBoxSaveWaiters() {
    if (!boxSaveWaiters.length) return;
    const list = boxSaveWaiters;
    boxSaveWaiters = [];
    for (const fn of list) fn();
  }

  function checkBoxSaveSettled() {
    if (!boxSaveWaiters.length) return;
    if (!connected || !ws || ws.readyState !== WebSocket.OPEN || !isInteractive()) {
      resolveBoxSaveWaiters();
      return;
    }
    if (!inFlight && !dirty) {
      resolveBoxSaveWaiters();
    }
  }

  async function drainPendingBoxSave() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (!boxId || !connected || !ws || ws.readyState !== WebSocket.OPEN || !isInteractive()) {
      return;
    }
    if (!inFlight && dirty) {
      await flushSave();
    }
    if (!inFlight && !dirty) {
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
      boxSaveWaiters.push(finish);
      checkBoxSaveSettled();
    });
  }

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
    if (!connected || !ws || ws.readyState !== WebSocket.OPEN) {
      checkBoxSaveSettled();
      return;
    }
    if (!dirty || inFlight || !isInteractive()) {
      checkBoxSaveSettled();
      return;
    }

    inFlight = true;
    dirty = false;
    try {
      const ct = await encryptBoxPayload(boxData, boxCryptoKey, boxId, activeLock, boxEditKey);
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        inFlight = false;
        dirty = true;
        resolveBoxSaveWaiters();
        return;
      }
      ws.send(buildSaveFrame(serverVersion, boxWriteToken, ct));
    } catch (err) {
      inFlight = false;
      dirty = true;
      showBanner("Encryption error: " + (err && err.message ? err.message : "unknown"));
      resolveBoxSaveWaiters();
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
          else checkBoxSaveSettled();
        } else if (kind === MSG_ERROR) {
          inFlight = false;
          const msg = dec.decode(buf.subarray(1));
          showBanner(msg || "Server error");
          resolveBoxSaveWaiters();
        }
      });

      socket.addEventListener("close", () => {
        if (ws !== socket) return;
        connected = false;
        inFlight = false;
        updateStatus();
        resolveBoxSaveWaiters();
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
        // Only propagate lock to editable child piles, never read-only (#r.) references.
        const owns = Boolean(
          msg.id && boxData.piles.some((p) => p.id === msg.id && !p.k.startsWith("r."))
        );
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
  bindBackdropClose(lockDialog, () => {
    if (lockDialogMode !== "unlock" && !lockBusy) {
      lockDialog.close();
    }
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
    // Always register version 1 + write_hash on the server immediately (and apply activeLock if any)
    // so read-only box viewers cannot claim write ownership of an unopened child pile via TOFU.
    if (typeof ensureEntityInitialized === "function") {
      void ensureEntityInitialized({
        kind: "pile",
        id: newId,
        k: newKey,
        activeLock,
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

  function copyOrShareBoxUrl(shareUrl, copiedMsg, anchorEl) {
    return sharedCopyOrShareUrl({
      url: shareUrl,
      title: "coopad box",
      copiedMsg: copiedMsg || "Box link copied",
      showToast,
      anchorEl: anchorEl || shareBtn,
      promptLabel: "Copy this private box URL:",
    });
  }

  async function shareBoxLink(mode, anchorEl) {
    if (!boxId || !boxKeyB64) return;
    if (mode === "view" && boxCanShareReadOnly && boxReadKeyB64) {
      if (serverVersion === 0 && !boxReadOnly && boxWriteToken) {
        if (!connected || !ws || ws.readyState !== WebSocket.OPEN) {
          showBanner("Connect online before sharing a view-only box link.");
          return;
        }
        dirty = true;
        await drainPendingBoxSave();
        if (serverVersion === 0) {
          showBanner("Could not initialize read-only protection — try again.");
          return;
        }
      }
      const viewUrl = location.origin + "/box/" + boxId + "#r." + boxReadKeyB64;
      await copyOrShareBoxUrl(viewUrl, "View-only box link copied", anchorEl);
      return;
    }
    const shareUrl = location.origin + "/box/" + boxId + "#" + boxKeyB64;
    const msg = boxReadOnly
      ? "View-only box link copied"
      : boxCanShareReadOnly
      ? "Box edit link copied"
      : "Box link copied";
    await copyOrShareBoxUrl(shareUrl, msg, anchorEl);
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
    window.addEventListener("hashchange", () => {
      if (boxId && boxKeyB64 && location.hash !== "#" + boxKeyB64) {
        history.replaceState(null, "", `/box/${boxId}#${boxKeyB64}`);
      }
    });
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
