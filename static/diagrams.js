(() => {
  "use strict";

  const initialAscii =
    (typeof window !== "undefined" && window && window.CoopadAscii) ||
    (typeof globalThis !== "undefined" && globalThis.CoopadAscii) ||
    null;
  function getAscii() {
    return (
      (typeof window !== "undefined" && window && window.CoopadAscii) ||
      (typeof globalThis !== "undefined" && globalThis.CoopadAscii) ||
      initialAscii
    );
  }

  const SVG_NS = "http://www.w3.org/2000/svg";
  const STROKE_COLORS = ["default", "red", "blue", "green"];
  const STROKE_COLOR_SET = new Set(STROKE_COLORS);
  const COLOR_TOOLS = new Set(["pen"]);
  const ASCII_TOOLS = new Set(["ascii-box", "ascii-line", "ascii-arrow", "ascii-move"]);

  function simplifyPoints(pts, epsilon) {
    if (!Array.isArray(pts) || pts.length <= 2) return Array.isArray(pts) ? pts.slice() : [];
    const epsSq = epsilon * epsilon;
    function perpDistSq(p, a, b) {
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const lenSq = dx * dx + dy * dy;
      if (lenSq === 0) {
        const ex = p[0] - a[0];
        const ey = p[1] - a[1];
        return ex * ex + ey * ey;
      }
      const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq));
      const px = a[0] + t * dx;
      const py = a[1] + t * dy;
      const ex = p[0] - px;
      const ey = p[1] - py;
      return ex * ex + ey * ey;
    }
    function rdp(start, end, out) {
      let maxDist = 0;
      let maxIdx = start;
      const a = pts[start];
      const b = pts[end];
      for (let i = start + 1; i < end; i++) {
        const d = perpDistSq(pts[i], a, b);
        if (d > maxDist) {
          maxDist = d;
          maxIdx = i;
        }
      }
      if (maxDist > epsSq && maxIdx !== start) {
        rdp(start, maxIdx, out);
        rdp(maxIdx, end, out);
      } else {
        out.push(b);
      }
    }
    const result = [pts[0]];
    rdp(0, pts.length - 1, result);
    return result;
  }

  function strokePathD(stroke) {
    const pts = stroke && stroke.pts;
    if (!Array.isArray(pts) || pts.length < 2) return "";
    if (stroke.kind !== "pen" || pts.length === 2) {
      const last = pts[pts.length - 1];
      return "M" + pts[0][0] + " " + pts[0][1] + "L" + last[0] + " " + last[1];
    }
    let d = "M" + pts[0][0] + " " + pts[0][1];
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i][0] + pts[i + 1][0]) / 2;
      const my = (pts[i][1] + pts[i + 1][1]) / 2;
      d += "Q" + pts[i][0] + " " + pts[i][1] + " " + mx.toFixed(1) + " " + my.toFixed(1);
    }
    const last = pts[pts.length - 1];
    d += "L" + last[0] + " " + last[1];
    return d;
  }

  function sanitizeDrawing(raw) {
    const strokes = [];
    const strokeIds = new Set();

    if (raw && typeof raw === "object" && Array.isArray(raw.strokes)) {
      for (const s of raw.strokes) {
        if (!s || typeof s !== "object" || typeof s.id !== "string" || !s.id || strokeIds.has(s.id)) continue;
        if (strokes.length >= 500) break;
        if (!Array.isArray(s.pts) || s.pts.length < 2) continue;
        const kind = s.kind === "line" || s.kind === "arrow" ? s.kind : "pen";
        const color = STROKE_COLOR_SET.has(s.color) ? s.color : "default";
        const pts = [];
        for (const p of s.pts) {
          if (!Array.isArray(p) || p.length < 2) continue;
          if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) continue;
          pts.push([
            Math.max(0, Math.min(20000, Math.round(p[0]))),
            Math.max(0, Math.min(20000, Math.round(p[1]))),
          ]);
          if (pts.length >= 400) break;
        }
        if (pts.length < 2) continue;
        const finalPts = kind === "pen" ? pts : [pts[0], pts[pts.length - 1]];
        strokeIds.add(s.id);
        strokes.push({ id: s.id, kind, color, pts: finalPts });
      }
    }
    return { strokes };
  }

  function cloneStroke(s) {
    return {
      id: s.id,
      kind: s.kind,
      color: s.color,
      pts: s.pts.map(([x, y]) => [x, y]),
    };
  }

  function applyUndoEntry(dr, entry) {
    if (!dr || !entry) return false;
    if (!Array.isArray(dr.strokes)) dr.strokes = [];
    if (entry.kind === "add") {
      const before = dr.strokes.length;
      dr.strokes = dr.strokes.filter((s) => s.id !== entry.id);
      return dr.strokes.length !== before;
    }
    if (entry.kind === "delete") {
      let added = false;
      for (const s of entry.strokes || []) {
        if (dr.strokes.length >= 500) break;
        if (!dr.strokes.some((x) => x.id === s.id)) {
          dr.strokes.push(cloneStroke(s));
          added = true;
        }
      }
      return added;
    }
    if (entry.kind === "move") {
      const target = dr.strokes.find((s) => s.id === entry.id);
      if (!target || !Array.isArray(entry.origPts) || entry.origPts.length < 2) return false;
      target.pts = entry.origPts.map(([x, y]) => [x, y]);
      return true;
    }
    return false;
  }

  function cloneDrawing(dr) {
    return sanitizeDrawing(JSON.parse(JSON.stringify(dr || { strokes: [] })));
  }

  function mergeByIdThreeWay(baseArr, localArr, remoteArr) {
    const bMap = new Map((baseArr || []).map((x) => [x.id, JSON.stringify(x)]));
    const lMap = new Map((localArr || []).map((x) => [x.id, x]));
    const rMap = new Map((remoteArr || []).map((x) => [x.id, x]));
    const order = [];
    const seen = new Set();
    for (const x of remoteArr || []) if (!seen.has(x.id)) { seen.add(x.id); order.push(x.id); }
    for (const x of localArr || []) if (!seen.has(x.id)) { seen.add(x.id); order.push(x.id); }
    const out = [];
    for (const id of order) {
      const bStr = bMap.get(id);
      const lObj = lMap.get(id);
      const rObj = rMap.get(id);
      const lStr = lObj ? JSON.stringify(lObj) : null;
      const rStr = rObj ? JSON.stringify(rObj) : null;
      if (bStr === undefined) {
        if (rObj) out.push(rObj);
        else if (lObj) out.push(lObj);
      } else if (!lObj && !rObj) {
        // Both deleted.
      } else if (!lObj) {
        if (rStr !== bStr) out.push(rObj);
      } else if (!rObj) {
        if (lStr !== bStr) out.push(lObj);
      } else if (rStr === bStr) {
        out.push(lObj);
      } else {
        out.push(rObj);
      }
    }
    return out;
  }

  function mergeDrawingThreeWay(baseDr, localDr, remoteDr) {
    const b = sanitizeDrawing(baseDr);
    const l = sanitizeDrawing(localDr);
    const r = sanitizeDrawing(remoteDr);
    const bJson = JSON.stringify(b);
    const lJson = JSON.stringify(l);
    const rJson = JSON.stringify(r);
    if (lJson === bJson) return cloneDrawing(r);
    if (rJson === bJson) return cloneDrawing(l);
    if (lJson === rJson) return cloneDrawing(l);
    return sanitizeDrawing({
      strokes: mergeByIdThreeWay(b.strokes, l.strokes, r.strokes),
    });
  }

  function drawingBounds(dr) {
    let maxX = 0;
    let maxY = 0;
    if (!dr || typeof dr !== "object") return { maxX, maxY };
    for (const s of dr.strokes || []) {
      for (const p of s.pts || []) {
        if (p[0] > maxX) maxX = p[0];
        if (p[1] > maxY) maxY = p[1];
      }
    }
    return {
      maxX: maxX > 0 ? Math.ceil(maxX + 48) : 0,
      maxY: maxY > 0 ? Math.ceil(maxY + 96) : 0,
    };
  }

  const SVG_TOOL_DEFS = [
    { id: "pen", title: "Freehand line (drag to draw, click again for colors)", svg: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 16c2.5-8 5.5-8 8 0s5.5 8 10-8"/></svg>' },
    { id: "eraser", title: "Eraser (click or drag over lines to remove)", svg: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20H7L3 16a1.5 1.5 0 0 1 0-2.1l9.9-9.9a1.5 1.5 0 0 1 2.1 0l6 6a1.5 1.5 0 0 1 0 2.1L14 19"/><path d="M6 11l7 7"/></svg>' },
  ];
  const SVG_TOOLS = new Set(SVG_TOOL_DEFS.map((t) => t.id));

  const ASCII_BOX_SVG = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="5" width="16" height="14" rx="1"/></svg>';
  const ASCII_LINE_STRAIGHT_SVG = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 6v12h14"/></svg>';
  const ASCII_ARROW_STRAIGHT_SVG = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 5v12h14"/><polyline points="14 12 19 17 14 22"/></svg>';
  const ASCII_MOVE_SVG = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3"/><path d="M12 8v8M8 12h8"/></svg>';
  const UNDO_SVG = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>';

  const MINI_LINE_STRAIGHT_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 6v12h14"/></svg>';
  const MINI_ARROW_STRAIGHT_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 5v12h14"/><polyline points="14 12 19 17 14 22"/></svg>';

  const COLOR_DEFS = [
    { id: "default", title: "Default (text color)" },
    { id: "red", title: "Red" },
    { id: "blue", title: "Blue" },
    { id: "green", title: "Green" },
  ];

  const CONNECTOR_DEFS = [
    { id: "line", title: "Straight or L-shaped line", html: MINI_LINE_STRAIGHT_SVG + "<span>Line</span>" },
    { id: "arrow", title: "Straight or L-shaped arrow", html: MINI_ARROW_STRAIGHT_SVG + "<span>Arrow</span>" },
  ];

  function createDiagramController(opts) {
    const {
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
      randomId,
      isLocked,
      getDrawing,
      onMutated,
      onLayoutChange,
    } = opts;

    const DRAW_OPEN_KEY = "coopad-draw-open";
    const ASCII_OPEN_KEY = "coopad-ascii-open";
    const DRAW_TOOL_KEY = "coopad-draw-tool";
    const DRAW_COLOR_KEY = "coopad-draw-color";
    const ASCII_CONNECTOR_KEY = "coopad-ascii-connector";
    const VALID_TOOL_IDS = new Set([...SVG_TOOLS, ...ASCII_TOOLS]);

    function loadDrawOpen() {
      try { return localStorage.getItem(DRAW_OPEN_KEY) === "on"; } catch (_) { return false; }
    }
    function saveDrawOpen(on) {
      try { localStorage.setItem(DRAW_OPEN_KEY, on ? "on" : "off"); } catch (_) {}
    }
    function loadAsciiOpen() {
      try { return localStorage.getItem(ASCII_OPEN_KEY) === "on"; } catch (_) { return false; }
    }
    function saveAsciiOpen(on) {
      try { localStorage.setItem(ASCII_OPEN_KEY, on ? "on" : "off"); } catch (_) {}
    }
    function loadDrawTool() {
      try {
        const v = localStorage.getItem(DRAW_TOOL_KEY) || "";
        return VALID_TOOL_IDS.has(v) ? v : null;
      } catch (_) {
        return null;
      }
    }
    function saveDrawTool(tool) {
      if (ASCII_TOOLS.has(tool)) lastAsciiTool = tool;
      else if (SVG_TOOLS.has(tool)) lastSvgTool = tool;
      try { localStorage.setItem(DRAW_TOOL_KEY, tool || ""); } catch (_) {}
    }
    function loadDrawColor() {
      try {
        const v = localStorage.getItem(DRAW_COLOR_KEY) || "";
        return STROKE_COLOR_SET.has(v) ? v : "default";
      } catch (_) {
        return "default";
      }
    }
    function saveDrawColor(color) {
      try { localStorage.setItem(DRAW_COLOR_KEY, color || "default"); } catch (_) {}
    }
    function loadAsciiConnector(fallbackTool) {
      try {
        const v = localStorage.getItem(ASCII_CONNECTOR_KEY) || "";
        if (v === "arrow" || v === "line") return v;
      } catch (_) {}
      return fallbackTool === "ascii-arrow" ? "arrow" : "line";
    }
    function saveAsciiConnector(kind) {
      try { localStorage.setItem(ASCII_CONNECTOR_KEY, kind === "arrow" ? "arrow" : "line"); } catch (_) {}
    }

    const savedTool = loadDrawTool();
    let lastAsciiTool = ASCII_TOOLS.has(savedTool) ? savedTool : "ascii-box";
    let lastSvgTool = SVG_TOOLS.has(savedTool) ? savedTool : "pen";
    let asciiOpen = loadAsciiOpen();
    let drawOpen = loadDrawOpen();
    if (asciiOpen) {
      drawOpen = false;
    } else if (drawOpen && ASCII_TOOLS.has(savedTool)) {
      asciiOpen = true;
      drawOpen = false;
    }
    let drawTool = null;
    if (asciiOpen) {
      drawTool = ASCII_TOOLS.has(savedTool) ? savedTool : null;
    } else if (drawOpen) {
      drawTool = SVG_TOOLS.has(savedTool) ? savedTool : null;
    }
    let drawColor = loadDrawColor();
    let connectorKind = loadAsciiConnector(savedTool);
    if (drawTool === "ascii-line") connectorKind = "line";
    else if (drawTool === "ascii-arrow") connectorKind = "arrow";
    let openPickerTool = null;
    let selectedStrokeId = null;
    let activeDrawAction = null;
    let areaSession = null;
    let overlayShown = false;
    let pendingDrawRender = false;
    let shiftHeld = false;
    const activeTouchPointers = new Set();
    let multiTouchBlocked = false;

    function isTouchBlocked(ev) {
      if (ev.pointerType !== "touch") return false;
      return !ev.isPrimary || activeTouchPointers.size > 1 || multiTouchBlocked;
    }

    function releaseTouchPointer(ev) {
      if (ev.pointerType === "touch") {
        activeTouchPointers.delete(ev.pointerId);
        if (activeTouchPointers.size === 0) multiTouchBlocked = false;
      }
    }

    function isAsciiToolActive() {
      return Boolean(asciiOpen && !isLocked() && ASCII_TOOLS.has(drawTool));
    }

    function isModeActive() {
      return Boolean(!isLocked() && (drawOpen || asciiOpen));
    }

    function isCellInRect(row, col, rect) {
      return Boolean(
        rect &&
          rect.right > rect.left &&
          row >= rect.top &&
          row <= rect.bottom &&
          col >= rect.left &&
          col < rect.right
      );
    }

    function hideAreaOverlayIfShown() {
      drawSvg.classList.remove("ascii-move-hover", "ascii-move-dragging");
      if (overlayShown) {
        overlayShown = false;
        if (opts.setAreaOverlay) opts.setAreaOverlay(null, { active: false, lifting: false });
      }
    }

    function syncAreaOverlay() {
      if (asciiOpen && !isLocked() && drawTool === "ascii-move" && areaSession && areaSession.rect) {
        overlayShown = true;
        if (opts.setAreaOverlay) {
          opts.setAreaOverlay(areaSession.rect, {
            active: true,
            lifting: Boolean(areaSession.lifted),
          });
        }
      } else {
        hideAreaOverlayIfShown();
      }
    }

    const MAX_UNDO = 100;
    const undoStack = [];
    let undoBtn = null;
    let asciiUndoBtn = null;

    function pushUndo(entry) {
      undoStack.push(entry);
      if (undoStack.length > MAX_UNDO) undoStack.shift();
    }

    function commitAreaLift() {
      if (!areaSession || !areaSession.lifted) return false;
      const { baseText, previewText } = areaSession;
      areaSession.lifted = null;
      areaSession.baseText = null;
      areaSession.previewText = null;
      areaSession.dRow = 0;
      areaSession.dCol = 0;
      let committed = false;
      if (typeof baseText === "string" && typeof previewText === "string" && previewText !== baseText) {
        committed = opts.onAsciiCommit ? Boolean(opts.onAsciiCommit(baseText, previewText)) : false;
      } else if (opts.onAsciiCancel) {
        opts.onAsciiCancel();
      }
      syncAreaOverlay();
      renderToolbar();
      return committed;
    }

    function cancelAreaLift() {
      if (!areaSession || !areaSession.lifted) return;
      const origRect = areaSession.lifted.rect;
      areaSession.lifted = null;
      areaSession.baseText = null;
      areaSession.previewText = null;
      areaSession.dRow = 0;
      areaSession.dCol = 0;
      areaSession.rect = origRect;
      if (opts.onAsciiCancel) opts.onAsciiCancel();
    }

    function clearAreaSession(commitPending) {
      if (!areaSession) {
        hideAreaOverlayIfShown();
        return;
      }
      if (areaSession.lifted) {
        if (commitPending) {
          commitAreaLift();
        } else if (opts.onAsciiCancel) {
          opts.onAsciiCancel();
        }
      }
      areaSession = null;
      hideAreaOverlayIfShown();
    }

    function adoptInitialAreaIfAny() {
      if (areaSession || isLocked() || !asciiOpen || drawTool !== "ascii-move") return;
      const initRect = opts.getInitialAreaRect ? opts.getInitialAreaRect() : null;
      if (initRect && initRect.right > initRect.left && initRect.bottom >= initRect.top) {
        areaSession = {
          rect: {
            top: initRect.top,
            bottom: initRect.bottom,
            left: initRect.left,
            right: initRect.right,
          },
          lifted: null,
          baseText: null,
          previewText: null,
          dRow: 0,
          dCol: 0,
        };
        syncAreaOverlay();
      }
    }

    function undoAsciiAction() {
      if (isLocked()) return false;
      openPickerTool = null;
      if (areaSession && areaSession.lifted) {
        cancelAreaLift();
        syncAreaOverlay();
        renderToolbar();
        return true;
      }
      const ok = opts.onUndoAscii ? Boolean(opts.onUndoAscii()) : false;
      if (ok && areaSession) {
        clearAreaSession(false);
      }
      renderToolbar();
      return ok;
    }

    function redoAsciiAction() {
      if (isLocked()) return false;
      openPickerTool = null;
      if (areaSession && areaSession.lifted) return false;
      const ok = opts.onRedoAscii ? Boolean(opts.onRedoAscii()) : false;
      if (ok && areaSession) {
        clearAreaSession(false);
      }
      renderToolbar();
      return ok;
    }

    function undoLastAction() {
      if (isLocked()) return false;
      openPickerTool = null;
      if (!undoStack.length) return false;
      const dr = getDrawing();
      let applied = false;
      while (undoStack.length) {
        const entry = undoStack.pop();
        if (applyUndoEntry(dr, entry)) {
          if (entry.kind === "add" && selectedStrokeId === entry.id) {
            selectedStrokeId = null;
          }
          applied = true;
          break;
        }
      }
      renderToolbar();
      if (applied) {
        renderSvgOnly();
        onMutated();
      }
      return applied;
    }

    function maybeExpandForPoint(x, y, clientX, clientY) {
      if (!stage || !docSurface || !stage.getBoundingClientRect) return;
      const needW = Math.ceil(x + 64);
      const needH = Math.ceil(y + 96);
      let expanded = false;
      if (needW > docSurface.clientWidth) {
        docSurface.style.width = needW + "px";
        expanded = true;
      }
      if (needH > docSurface.clientHeight) {
        docSurface.style.height = needH + "px";
        expanded = true;
      }
      if (expanded && onLayoutChange) onLayoutChange();
      const sRect = stage.getBoundingClientRect();
      const edge = 28;
      if (clientX > sRect.right - edge) stage.scrollLeft += Math.min(24, clientX - (sRect.right - edge));
      else if (clientX < sRect.left + edge && stage.scrollLeft > 0) stage.scrollLeft -= Math.min(24, (sRect.left + edge) - clientX);
      if (clientY > sRect.bottom - edge) stage.scrollTop += Math.min(24, clientY - (sRect.bottom - edge));
      else if (clientY < sRect.top + edge && stage.scrollTop > 0) stage.scrollTop -= Math.min(24, (sRect.top + edge) - clientY);
    }

    function clientToDocPoint(clientX, clientY) {
      const rect = drawSvg.getBoundingClientRect ? drawSvg.getBoundingClientRect() : { left: 0, top: 0 };
      const scale = opts.getScale ? opts.getScale() : 1;
      return {
        x: (clientX - rect.left) / scale,
        y: (clientY - rect.top) / scale,
      };
    }

    function readCellFromPoint(clientX, clientY) {
      if (opts.getCellFromPoint) return opts.getCellFromPoint(clientX, clientY);
      const pt = clientToDocPoint(clientX, clientY);
      const row = Math.max(0, Math.min(2000, Math.floor(pt.y / 24)));
      const col = Math.max(0, Math.min(2000, Math.floor(pt.x / 9)));
      return { row, col, docX: (col + 2) * 9, docY: (row + 2) * 24 };
    }

    function cancelPointerAction() {
      if (!activeDrawAction) return;
      const act = activeDrawAction;
      activeDrawAction = null;
      if (act.kind === "draw-stroke") {
        if (act.previewG) act.previewG.remove();
      } else if (act.kind === "drag-stroke" && act.changed) {
        act.stroke.pts = act.origPts.map(([x, y]) => [x, y]);
        renderSvgOnly();
      } else if (act.kind === "erase" && act.erased && act.erased.length) {
        const dr = getDrawing();
        if (!Array.isArray(dr.strokes)) dr.strokes = [];
        for (const s of act.erased) {
          if (!dr.strokes.some((x) => x.id === s.id)) dr.strokes.push(s);
        }
        renderSvgOnly();
      } else if (act.kind === "ascii-shape") {
        if (opts.onAsciiCancel) opts.onAsciiCancel();
      } else if (act.kind === "ascii-area-drag") {
        drawSvg.classList.remove("ascii-move-dragging");
        cancelAreaLift();
        syncAreaOverlay();
        renderToolbar();
      } else if (act.kind === "ascii-area-select") {
        clearAreaSession(false);
      }
    }

    function cancelActiveAction() {
      if (activeDrawAction) {
        cancelPointerAction();
      }
      if (areaSession && areaSession.lifted) {
        cancelAreaLift();
        syncAreaOverlay();
        renderToolbar();
      }
    }

    function deleteStroke(id, skipMutate) {
      const dr = getDrawing();
      const strokes = dr.strokes || [];
      const target = strokes.find((s) => s.id === id);
      if (!target) return null;
      const removed = cloneStroke(target);
      dr.strokes = strokes.filter((s) => s.id !== id);
      if (selectedStrokeId === id) selectedStrokeId = null;
      if (!skipMutate) pushUndo({ kind: "delete", strokes: [removed] });
      renderSvgOnly();
      renderToolbar();
      if (!skipMutate) onMutated();
      return removed;
    }

    const toolButtons = new Map();
    const toolWraps = new Map();
    const colorSwatchButtons = [];
    const connectorButtons = [];
    let renderedConnectorKind = "arrow";

    function createSepEl() {
      const sep = document.createElement("span");
      sep.className = "sep";
      sep.textContent = "·";
      return sep;
    }

    function createUndoButton(titleText, onClick) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "diag-btn";
      b.title = titleText;
      b.setAttribute("aria-label", titleText);
      b.innerHTML = UNDO_SVG;
      b.addEventListener("click", (ev) => {
        if (ev.stopPropagation) ev.stopPropagation();
        onClick();
      });
      return b;
    }

    function appendSvgToolButton(td) {
      const hasColor = COLOR_TOOLS.has(td.id);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "diag-btn";
      btn.title = td.title;
      btn.setAttribute("aria-label", td.title);
      btn.innerHTML = td.svg;
      btn.addEventListener("click", (ev) => {
        if (ev.stopPropagation) ev.stopPropagation();
        cancelPointerAction();
        if (areaSession) clearAreaSession(true);
        if (hasColor) {
          if (drawTool !== td.id) {
            drawTool = td.id;
            openPickerTool = td.id;
          } else {
            openPickerTool = openPickerTool === td.id ? null : td.id;
          }
        } else {
          openPickerTool = null;
          drawTool = drawTool === td.id ? null : td.id;
        }
        saveDrawTool(drawTool);
        renderToolbar();
        renderSvgOnly();
      });
      toolButtons.set(td.id, btn);

      if (hasColor) {
        const wrap = document.createElement("span");
        wrap.className = "diag-tool-wrap";
        wrap.appendChild(btn);

        const pop = document.createElement("div");
        pop.className = "color-popover";
        pop.setAttribute("role", "group");
        pop.setAttribute("aria-label", "Line color");
        for (const cd of COLOR_DEFS) {
          const sw = document.createElement("button");
          sw.type = "button";
          sw.className = "color-swatch";
          sw.dataset.color = cd.id;
          sw.title = cd.title;
          sw.setAttribute("aria-label", cd.title);
          const dot = document.createElement("span");
          dot.className = "swatch-dot";
          sw.appendChild(dot);
          sw.addEventListener("click", (ev) => {
            if (ev.stopPropagation) ev.stopPropagation();
            if (areaSession) clearAreaSession(true);
            drawColor = cd.id;
            drawTool = td.id;
            openPickerTool = null;
            saveDrawColor(drawColor);
            saveDrawTool(drawTool);
            renderToolbar();
          });
          pop.appendChild(sw);
          colorSwatchButtons.push(sw);
        }
        wrap.appendChild(pop);
        drawToolsEl.appendChild(wrap);
        toolWraps.set(td.id, wrap);
      } else {
        drawToolsEl.appendChild(btn);
      }
    }

    function appendAsciiPlainButton(id, title, svg) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "diag-btn";
      btn.title = title;
      btn.setAttribute("aria-label", title);
      btn.innerHTML = svg;
      btn.addEventListener("click", (ev) => {
        if (ev.stopPropagation) ev.stopPropagation();
        const prevTool = drawTool;
        cancelPointerAction();
        if (prevTool === "ascii-move") {
          clearAreaSession(true);
        }
        openPickerTool = null;
        drawTool = drawTool === id ? null : id;
        selectedStrokeId = null;
        saveDrawTool(drawTool);
        if (drawTool === "ascii-move" && prevTool !== "ascii-move") {
          adoptInitialAreaIfAny();
        }
        renderToolbar();
        renderSvgOnly();
      });
      toolButtons.set(id, btn);
      asciiToolsEl.appendChild(btn);
    }

    function appendAsciiConnectorButton() {
      const title = "Text line or arrow (drag on grid to draw, click again for line/arrow)";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "diag-btn";
      btn.title = title;
      btn.setAttribute("aria-label", title);
      renderedConnectorKind = connectorKind;
      btn.innerHTML = connectorKind === "line" ? ASCII_LINE_STRAIGHT_SVG : ASCII_ARROW_STRAIGHT_SVG;
      btn.addEventListener("click", (ev) => {
        if (ev.stopPropagation) ev.stopPropagation();
        const prevTool = drawTool;
        cancelPointerAction();
        if (prevTool === "ascii-move") {
          clearAreaSession(true);
        }
        const isActive = drawTool === "ascii-arrow" || drawTool === "ascii-line";
        if (!isActive) {
          drawTool = "ascii-" + connectorKind;
          openPickerTool = "ascii-connector";
        } else {
          openPickerTool = openPickerTool === "ascii-connector" ? null : "ascii-connector";
        }
        selectedStrokeId = null;
        saveDrawTool(drawTool);
        renderToolbar();
        renderSvgOnly();
      });
      toolButtons.set("ascii-connector", btn);

      const wrap = document.createElement("span");
      wrap.className = "diag-tool-wrap";
      wrap.appendChild(btn);

      const pop = document.createElement("div");
      pop.className = "ascii-popover";
      pop.setAttribute("role", "group");
      pop.setAttribute("aria-label", "Connector type");
      for (const cd of CONNECTOR_DEFS) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "ascii-pop-btn";
        b.dataset.connector = cd.id;
        b.title = cd.title;
        b.setAttribute("aria-label", cd.title);
        b.innerHTML = cd.html;
        b.addEventListener("click", (ev) => {
          if (ev.stopPropagation) ev.stopPropagation();
          cancelPointerAction();
          if (drawTool === "ascii-move") {
            clearAreaSession(true);
          }
          connectorKind = cd.id;
          drawTool = "ascii-" + connectorKind;
          openPickerTool = null;
          selectedStrokeId = null;
          saveAsciiConnector(connectorKind);
          saveDrawTool(drawTool);
          renderToolbar();
          renderSvgOnly();
        });
        pop.appendChild(b);
        connectorButtons.push(b);
      }
      wrap.appendChild(pop);
      asciiToolsEl.appendChild(wrap);
      toolWraps.set("ascii-connector", wrap);
    }

    function initToolbar() {
      drawToolsEl.textContent = "";
      if (asciiToolsEl) asciiToolsEl.textContent = "";
      toolButtons.clear();
      toolWraps.clear();
      colorSwatchButtons.length = 0;
      connectorButtons.length = 0;
      undoBtn = null;
      asciiUndoBtn = null;
      renderedConnectorKind = connectorKind;

      for (const td of SVG_TOOL_DEFS) {
        appendSvgToolButton(td);
      }
      undoBtn = createUndoButton("Undo last drawing action (Ctrl+Z)", undoLastAction);
      drawToolsEl.appendChild(undoBtn);
      drawToolsEl.appendChild(createSepEl());

      if (asciiToolsEl) {
        appendAsciiPlainButton("ascii-box", "Text box (drag on grid to draw)", ASCII_BOX_SVG);
        appendAsciiConnectorButton();
        appendAsciiPlainButton(
          "ascii-move",
          "Select & move text area (drag to select, drag inside or press Arrows to move, Enter to apply, Esc to cancel)",
          ASCII_MOVE_SVG
        );
        asciiUndoBtn = createUndoButton("Undo last text or diagram edit (Ctrl+Z)", undoAsciiAction);
        asciiToolsEl.appendChild(asciiUndoBtn);
        asciiToolsEl.appendChild(createSepEl());
      }
    }

    function strokeColorVar(color) {
      return "var(--stroke-" + (STROKE_COLOR_SET.has(color) ? color : "default") + ")";
    }

    function renderToolbar() {
      const blocked = isLocked();
      const effectiveDrawOpen = drawOpen && !blocked;
      const effectiveAsciiOpen = asciiOpen && !blocked;
      const anyOpen = effectiveDrawOpen || effectiveAsciiOpen;
      const isDrawingTool = effectiveDrawOpen && COLOR_TOOLS.has(drawTool);
      const isEraser = effectiveDrawOpen && drawTool === "eraser";
      const isAsciiTool = effectiveAsciiOpen && ASCII_TOOLS.has(drawTool);
      const isAsciiMove = effectiveAsciiOpen && drawTool === "ascii-move";

      drawBtn.classList.toggle("active", effectiveDrawOpen);
      drawBtn.setAttribute("aria-pressed", String(effectiveDrawOpen));
      drawBar.classList.toggle("open", effectiveDrawOpen);
      if (asciiBtn) {
        asciiBtn.classList.toggle("active", effectiveAsciiOpen);
        asciiBtn.setAttribute("aria-pressed", String(effectiveAsciiOpen));
      }
      if (asciiBar) {
        asciiBar.classList.toggle("open", effectiveAsciiOpen);
      }
      if (textBtn) {
        const textActive = !blocked && !effectiveDrawOpen && !effectiveAsciiOpen;
        textBtn.classList.toggle("active", textActive);
        textBtn.setAttribute("aria-pressed", String(textActive));
      }
      drawSvg.classList.toggle("draw-open", effectiveDrawOpen);
      drawSvg.classList.toggle("placing", isDrawingTool || isEraser || isAsciiTool);
      drawSvg.classList.toggle("tool-draw", isDrawingTool);
      drawSvg.classList.toggle("tool-eraser", isEraser);
      drawSvg.classList.toggle("tool-ascii", isAsciiTool);
      drawSvg.classList.toggle("tool-ascii-move", isAsciiMove);
      drawSvg.classList.toggle("shift-held", effectiveDrawOpen && shiftHeld);
      if (!isAsciiMove) {
        hideAreaOverlayIfShown();
      }
      if (isAsciiTool && opts.onEnsureNoWrap) {
        opts.onEnsureNoWrap();
      }

      const connBtn = toolButtons.get("ascii-connector");
      if (connBtn && renderedConnectorKind !== connectorKind) {
        renderedConnectorKind = connectorKind;
        connBtn.innerHTML = connectorKind === "line" ? ASCII_LINE_STRAIGHT_SVG : ASCII_ARROW_STRAIGHT_SVG;
      }

      for (const [id, btn] of toolButtons) {
        let active = false;
        if (id === "ascii-connector") {
          active = effectiveAsciiOpen && (drawTool === "ascii-arrow" || drawTool === "ascii-line");
        } else if (ASCII_TOOLS.has(id)) {
          active = effectiveAsciiOpen && drawTool === id;
        } else {
          active = effectiveDrawOpen && drawTool === id;
        }
        btn.classList.toggle("active", active);
        btn.setAttribute("aria-pressed", String(active));
        if (COLOR_TOOLS.has(id)) {
          btn.style.color = active ? strokeColorVar(drawColor) : "";
        }
      }
      for (const [id, wrap] of toolWraps) {
        const barOpen = id === "ascii-connector" ? effectiveAsciiOpen : effectiveDrawOpen;
        wrap.classList.toggle("picker-open", anyOpen && barOpen && openPickerTool === id);
      }
      for (const sw of colorSwatchButtons) {
        const active = sw.dataset.color === drawColor;
        sw.classList.toggle("active", active);
        sw.setAttribute("aria-pressed", String(active));
      }
      for (const cb of connectorButtons) {
        const active = cb.dataset.connector === connectorKind;
        cb.classList.toggle("active", active);
        cb.setAttribute("aria-pressed", String(active));
      }
      if (undoBtn) undoBtn.disabled = blocked || undoStack.length === 0;
      if (asciiUndoBtn) asciiUndoBtn.disabled = blocked;
    }

    function createArrowHeadEl(p1, p2, colorVar, strokeWidth) {
      const ang = Math.atan2(p2[1] - p1[1], p2[0] - p1[0]);
      const len = 10;
      const a1x = p2[0] - len * Math.cos(ang - 0.48);
      const a1y = p2[1] - len * Math.sin(ang - 0.48);
      const a2x = p2[0] - len * Math.cos(ang + 0.48);
      const a2y = p2[1] - len * Math.sin(ang + 0.48);
      const head = document.createElementNS(SVG_NS, "polyline");
      head.setAttribute("class", "head");
      head.setAttribute("points", a1x.toFixed(1) + "," + a1y.toFixed(1) + " " + p2[0] + "," + p2[1] + " " + a2x.toFixed(1) + "," + a2y.toFixed(1));
      head.setAttribute("fill", "none");
      head.setAttribute("stroke", colorVar);
      head.setAttribute("stroke-width", String(strokeWidth));
      head.setAttribute("stroke-linecap", "round");
      head.setAttribute("stroke-linejoin", "round");
      return head;
    }

    function startNewStroke(ev) {
      if (isLocked() || ev.button !== 0 || !drawOpen) return;
      if (isTouchBlocked(ev) || activeDrawAction) return;
      if (opts.isPinching && opts.isPinching()) return;
      if (!COLOR_TOOLS.has(drawTool)) return;
      if (ev.preventDefault) ev.preventDefault();
      if (ev.stopPropagation) ev.stopPropagation();
      editor.blur();
      if (openPickerTool) {
        openPickerTool = null;
        renderToolbar();
      }
      const pt = clientToDocPoint(ev.clientX, ev.clientY);
      const sx = Math.max(0, Math.round(pt.x));
      const sy = Math.max(0, Math.round(pt.y));
      selectedStrokeId = null;
      activeDrawAction = {
        kind: "draw-stroke",
        pointerId: ev.pointerId,
        strokeKind: drawTool,
        color: drawColor,
        pts: [[sx, sy]],
        previewG: null,
      };
      renderSvgOnly();
      updatePreviewStroke(activeDrawAction);
    }

    function startAsciiPointerDown(ev) {
      if (isLocked() || ev.button !== 0 || !asciiOpen) return;
      if (isTouchBlocked(ev) || activeDrawAction) return;
      if (opts.isPinching && opts.isPinching()) return;
      const ascii = getAscii();
      if (!ascii) return;
      if (ev.preventDefault) ev.preventDefault();
      if (ev.stopPropagation) ev.stopPropagation();
      editor.blur();
      if (openPickerTool) {
        openPickerTool = null;
        renderToolbar();
      }
      selectedStrokeId = null;
      const cell = readCellFromPoint(ev.clientX, ev.clientY);

      if (drawTool === "ascii-move") {
        if (areaSession && areaSession.rect && isCellInRect(cell.row, cell.col, areaSession.rect)) {
          if (!areaSession.lifted) {
            const baseText = opts.getText ? String(opts.getText()) : "";
            const lifted = ascii.liftArea(baseText, areaSession.rect);
            if (!lifted) return;
            areaSession.lifted = lifted;
            areaSession.baseText = baseText;
            areaSession.previewText = baseText;
            areaSession.dRow = 0;
            areaSession.dCol = 0;
          }
          drawSvg.classList.add("ascii-move-dragging");
          syncAreaOverlay();
          renderToolbar();
          activeDrawAction = {
            kind: "ascii-area-drag",
            pointerId: ev.pointerId,
            startRow: cell.row,
            startCol: cell.col,
            lastRow: cell.row,
            lastCol: cell.col,
            startDRow: areaSession.dRow,
            startDCol: areaSession.dCol,
          };
        } else {
          if (areaSession && areaSession.lifted) {
            commitAreaLift();
          }
          const rect = {
            top: cell.row,
            bottom: cell.row,
            left: cell.col,
            right: cell.col + 1,
          };
          areaSession = {
            rect,
            lifted: null,
            baseText: null,
            previewText: null,
            dRow: 0,
            dCol: 0,
          };
          drawSvg.classList.remove("ascii-move-hover", "ascii-move-dragging");
          syncAreaOverlay();
          renderToolbar();
          activeDrawAction = {
            kind: "ascii-area-select",
            pointerId: ev.pointerId,
            anchorRow: cell.row,
            anchorCol: cell.col,
            lastRow: cell.row,
            lastCol: cell.col,
          };
        }
        return;
      }

      if (areaSession) {
        clearAreaSession(true);
      }
      const baseText = opts.getText ? String(opts.getText()) : "";
      activeDrawAction = {
        kind: "ascii-shape",
        tool: drawTool,
        pointerId: ev.pointerId,
        baseText,
        previewText: baseText,
        r1: cell.row,
        c1: cell.col,
        r2: cell.row,
        c2: cell.col,
        startX: ev.clientX,
        startY: ev.clientY,
        elbow: null,
      };
    }

    function updatePreviewStroke(act) {
      if (!act.previewG) {
        const g = document.createElementNS(SVG_NS, "g");
        g.setAttribute("class", "diag-stroke-preview");
        const path = document.createElementNS(SVG_NS, "path");
        path.setAttribute("fill", "none");
        path.setAttribute("stroke", strokeColorVar(act.color));
        path.setAttribute("stroke-width", "2.1");
        path.setAttribute("stroke-linecap", "round");
        path.setAttribute("stroke-linejoin", "round");
        g.appendChild(path);
        drawWorld.appendChild(g);
        act.previewG = g;
      }
      const path = act.previewG.querySelector("path");
      const oldHead = act.previewG.querySelector("polyline.head");
      if (oldHead) oldHead.remove();
      if (act.pts.length >= 2) {
        path.setAttribute("d", strokePathD({ kind: act.strokeKind, pts: act.pts }));
        if (act.strokeKind === "arrow") {
          const p1 = act.pts[0];
          const p2 = act.pts[act.pts.length - 1];
          if (Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) >= 4) {
            act.previewG.appendChild(createArrowHeadEl(p1, p2, strokeColorVar(act.color), 2.1));
          }
        }
      }
    }

    function renderSvgOnly() {
      const dr = getDrawing();
      while (drawWorld.firstChild) drawWorld.removeChild(drawWorld.firstChild);

      for (const s of dr.strokes || []) {
        const dStr = strokePathD(s);
        if (!dStr) continue;
        const g = document.createElementNS(SVG_NS, "g");
        const isSel = !isLocked() && selectedStrokeId === s.id;
        const cVar = strokeColorVar(s.color);
        g.setAttribute("class", "diag-stroke" + (isSel ? " selected" : ""));
        g.setAttribute("data-id", s.id);
        g.setAttribute("data-color", s.color || "default");

        const hit = document.createElementNS(SVG_NS, "path");
        hit.setAttribute("class", "hit");
        hit.setAttribute("d", dStr);
        hit.setAttribute("fill", "none");
        g.appendChild(hit);

        const vis = document.createElementNS(SVG_NS, "path");
        vis.setAttribute("class", "vis");
        vis.setAttribute("d", dStr);
        vis.setAttribute("fill", "none");
        vis.setAttribute("stroke", cVar);
        vis.setAttribute("stroke-linecap", "round");
        vis.setAttribute("stroke-linejoin", "round");
        g.appendChild(vis);

        if (s.kind === "arrow" && s.pts.length >= 2) {
          const p1 = s.pts[0];
          const p2 = s.pts[s.pts.length - 1];
          g.appendChild(createArrowHeadEl(p1, p2, cVar, isSel ? 2.8 : 2.1));
        }

        g.addEventListener("pointerdown", (ev) => {
          if (isLocked() || ev.button !== 0 || isTouchBlocked(ev) || activeDrawAction) return;
          if (asciiOpen || ASCII_TOOLS.has(drawTool)) return;
          if (drawOpen && drawTool === "eraser") {
            if (ev.stopPropagation) ev.stopPropagation();
            if (ev.preventDefault) ev.preventDefault();
            editor.blur();
            const removed = deleteStroke(s.id, true);
            activeDrawAction = {
              kind: "erase",
              pointerId: ev.pointerId,
              changed: Boolean(removed),
              erased: removed ? [removed] : [],
            };
            return;
          }
          if (ev.shiftKey || (drawOpen && !drawTool)) {
            if (ev.stopPropagation) ev.stopPropagation();
            if (ev.preventDefault) ev.preventDefault();
            editor.blur();
            if (!drawOpen) {
              drawOpen = true;
              saveDrawOpen(true);
            }
            openPickerTool = null;
            selectedStrokeId = s.id;
            renderToolbar();
            renderSvgOnly();
            const pt = clientToDocPoint(ev.clientX, ev.clientY);
            activeDrawAction = {
              kind: "drag-stroke",
              pointerId: ev.pointerId,
              stroke: s,
              startX: pt.x,
              startY: pt.y,
              origPts: s.pts.map(([px, py]) => [px, py]),
              changed: false,
            };
            return;
          }
          if (drawOpen && COLOR_TOOLS.has(drawTool)) {
            startNewStroke(ev);
          }
        });

        drawWorld.appendChild(g);
      }
      if (onLayoutChange) onLayoutChange();
    }

    function render() {
      if (activeDrawAction) {
        pendingDrawRender = true;
        return;
      }
      renderToolbar();
      renderSvgOnly();
    }

    function toggleDrawMode() {
      if (isLocked()) return;
      if (drawOpen) {
        exitDrawMode();
      } else {
        cancelPointerAction();
        if (areaSession) clearAreaSession(true);
        if (asciiOpen) {
          asciiOpen = false;
          saveAsciiOpen(false);
        }
        openPickerTool = null;
        drawOpen = true;
        saveDrawOpen(true);
        if (!SVG_TOOLS.has(drawTool)) {
          drawTool = lastSvgTool;
        }
        saveDrawTool(drawTool);
        editor.blur();
        render();
      }
    }

    function toggleAsciiMode() {
      if (isLocked()) return;
      if (asciiOpen) {
        exitDrawMode();
      } else {
        cancelPointerAction();
        if (drawOpen) {
          drawOpen = false;
          saveDrawOpen(false);
        }
        selectedStrokeId = null;
        openPickerTool = null;
        asciiOpen = true;
        saveAsciiOpen(true);
        if (!ASCII_TOOLS.has(drawTool)) {
          drawTool = lastAsciiTool;
        }
        saveDrawTool(drawTool);
        editor.blur();
        if (drawTool === "ascii-move") {
          adoptInitialAreaIfAny();
        }
        render();
      }
    }

    function pauseDrawingForText() {
      cancelPointerAction();
      if (areaSession) clearAreaSession(true);
      if (!drawTool && !selectedStrokeId && !openPickerTool) return;
      drawTool = null;
      saveDrawTool(null);
      openPickerTool = null;
      selectedStrokeId = null;
      render();
    }

    function exitDrawMode() {
      cancelPointerAction();
      if (areaSession) clearAreaSession(true);
      if (!drawOpen && !asciiOpen && !drawTool && !selectedStrokeId && !openPickerTool) return;
      drawOpen = false;
      asciiOpen = false;
      saveDrawOpen(false);
      saveAsciiOpen(false);
      drawTool = null;
      saveDrawTool(null);
      openPickerTool = null;
      selectedStrokeId = null;
      render();
    }

    function resetSession() {
      cancelActiveAction();
      clearAreaSession(false);
      undoStack.length = 0;
      pendingDrawRender = false;
      openPickerTool = null;
      selectedStrokeId = null;
      render();
    }

    function handleKeydown(e) {
      if (isLocked()) return false;
      const mod = Boolean(e.ctrlKey || e.metaKey);
      const key = e.key || "";
      if (mod && !e.altKey && !e.shiftKey && (key.toLowerCase() === "z" || e.code === "KeyZ")) {
        if (asciiOpen) {
          if (e.preventDefault) e.preventDefault();
          undoAsciiAction();
          return true;
        }
        if (drawOpen) {
          if (e.preventDefault) e.preventDefault();
          if (undoStack.length) undoLastAction();
          return true;
        }
      }
      if ((asciiOpen || drawOpen) && mod && !e.altKey && ((e.shiftKey && (key.toLowerCase() === "z" || e.code === "KeyZ")) || (!e.shiftKey && (key.toLowerCase() === "y" || e.code === "KeyY")))) {
        if (e.preventDefault) e.preventDefault();
        if (asciiOpen) redoAsciiAction();
        return true;
      }

      if (asciiOpen && drawTool === "ascii-move" && areaSession && areaSession.rect && !activeDrawAction) {
        if (!mod && !e.altKey && (key === "ArrowUp" || key === "ArrowDown" || key === "ArrowLeft" || key === "ArrowRight")) {
          const ascii = getAscii();
          if (!ascii) return false;
          if (e.preventDefault) e.preventDefault();
          if (!areaSession.lifted) {
            const baseText = opts.getText ? String(opts.getText()) : "";
            const lifted = ascii.liftArea(baseText, areaSession.rect);
            if (!lifted) return true;
            areaSession.lifted = lifted;
            areaSession.baseText = baseText;
            areaSession.previewText = baseText;
            areaSession.dRow = 0;
            areaSession.dCol = 0;
          }
          let stepR = 0;
          let stepC = 0;
          if (key === "ArrowUp") stepR = -1;
          else if (key === "ArrowDown") stepR = 1;
          else if (key === "ArrowLeft") stepC = -1;
          else if (key === "ArrowRight") stepC = 1;
          const moved = ascii.moveArea(areaSession.lifted, areaSession.dRow + stepR, areaSession.dCol + stepC);
          if (moved) {
            areaSession.rect = moved.rect;
            areaSession.dRow = moved.dRow;
            areaSession.dCol = moved.dCol;
            areaSession.previewText = moved.text;
            if (opts.onAsciiPreview) opts.onAsciiPreview(areaSession.baseText, moved.text);
            syncAreaOverlay();
            renderToolbar();
          }
          return true;
        }
        if (!mod && !e.altKey && key === "Enter") {
          if (e.preventDefault) e.preventDefault();
          if (areaSession.lifted) {
            commitAreaLift();
          }
          clearAreaSession(false);
          renderToolbar();
          return true;
        }
        if (!mod && !e.altKey && (key === "Delete" || key === "Backspace")) {
          const ascii = getAscii();
          if (!ascii) return false;
          if (e.preventDefault) e.preventDefault();
          if (areaSession.lifted) {
            commitAreaLift();
          }
          const rectToClear = areaSession.rect;
          const before = opts.getText ? String(opts.getText()) : "";
          const after = ascii.clearArea(before, rectToClear);
          if (after !== before && opts.onAsciiCommit) {
            opts.onAsciiCommit(before, after);
          }
          clearAreaSession(false);
          renderToolbar();
          return true;
        }
      }

      if (!mod && !e.altKey && selectedStrokeId && (key === "Delete" || key === "Backspace")) {
        if (e.preventDefault) e.preventDefault();
        deleteStroke(selectedStrokeId);
        return true;
      }

      if (key === "Escape") {
        if (activeDrawAction) {
          if (e.preventDefault) e.preventDefault();
          cancelPointerAction();
          return true;
        }
        if (openPickerTool) {
          if (e.preventDefault) e.preventDefault();
          openPickerTool = null;
          renderToolbar();
          return true;
        }
        if (areaSession) {
          if (e.preventDefault) e.preventDefault();
          clearAreaSession(false);
          renderToolbar();
          return true;
        }
        if (drawOpen || asciiOpen || selectedStrokeId) {
          exitDrawMode();
          return true;
        }
      }
      return false;
    }

    drawSvg.addEventListener("pointerdown", (ev) => {
      if (isLocked() || ev.button !== 0 || (!drawOpen && !asciiOpen)) return;
      if (isTouchBlocked(ev) || activeDrawAction) return;
      if (asciiOpen && ASCII_TOOLS.has(drawTool)) {
        startAsciiPointerDown(ev);
        return;
      }
      if (!drawOpen) return;
      if (ev.target && ev.target !== drawSvg) return;
      if (COLOR_TOOLS.has(drawTool)) {
        startNewStroke(ev);
      } else if (drawTool === "eraser") {
        if (ev.preventDefault) ev.preventDefault();
        if (ev.stopPropagation) ev.stopPropagation();
        editor.blur();
        activeDrawAction = { kind: "erase", pointerId: ev.pointerId, changed: false, erased: [] };
      } else if (selectedStrokeId) {
        selectedStrokeId = null;
        render();
      }
    });

    drawSvg.addEventListener("pointermove", (ev) => {
      if (activeDrawAction || !asciiOpen || isLocked() || drawTool !== "ascii-move") return;
      if (!areaSession || !areaSession.rect) {
        drawSvg.classList.remove("ascii-move-hover");
        return;
      }
      const cell = readCellFromPoint(ev.clientX, ev.clientY);
      drawSvg.classList.toggle("ascii-move-hover", isCellInRect(cell.row, cell.col, areaSession.rect));
    });

    drawSvg.addEventListener("pointerleave", () => {
      drawSvg.classList.remove("ascii-move-hover");
    });

    window.addEventListener("pointerdown", (ev) => {
      if (ev.pointerType === "touch") {
        activeTouchPointers.add(ev.pointerId);
        if (activeTouchPointers.size > 1 || !ev.isPrimary) {
          multiTouchBlocked = true;
          cancelPointerAction();
        }
      }
    }, { capture: true });

    window.addEventListener("touchstart", (ev) => {
      if (ev.touches.length > 1) {
        multiTouchBlocked = true;
        cancelPointerAction();
      }
    }, { capture: true, passive: true });

    function handleTouchEndClear(ev) {
      if (ev.touches.length === 0) {
        activeTouchPointers.clear();
        multiTouchBlocked = false;
      }
    }
    window.addEventListener("touchend", handleTouchEndClear, { passive: true });
    window.addEventListener("touchcancel", handleTouchEndClear, { passive: true });

    window.addEventListener("pointermove", (ev) => {
      if (!activeDrawAction) return;
      const act = activeDrawAction;
      if (ev.pointerId !== act.pointerId) return;
      if (ev.pointerType === "touch" && (activeTouchPointers.size > 1 || multiTouchBlocked)) {
        cancelPointerAction();
        return;
      }
      if (act.kind === "ascii-shape") {
        const dx = Math.abs(ev.clientX - act.startX);
        const dy = Math.abs(ev.clientY - act.startY);
        if (act.elbow === null && Math.max(dx, dy) >= 10) {
          act.elbow = dx >= dy ? "hv" : "vh";
        }
        const cell = readCellFromPoint(ev.clientX, ev.clientY);
        maybeExpandForPoint(cell.docX, cell.docY, ev.clientX, ev.clientY);
        const r2 = cell.row;
        const c2 = cell.col;
        if (r2 === act.r1 && c2 === act.c1 && Math.max(dx, dy) < 10) {
          act.elbow = null;
        }
        if (r2 === act.r2 && c2 === act.c2) return;
        act.r2 = r2;
        act.c2 = c2;
        const ascii = getAscii();
        if (!ascii) return;
        let nextText = act.baseText;
        if (act.tool === "ascii-box") {
          nextText = ascii.drawBox(act.baseText, act.r1, act.c1, r2, c2, "ascii");
        } else if (act.tool === "ascii-line") {
          nextText = ascii.drawLine(act.baseText, act.r1, act.c1, r2, c2, { style: "ascii", elbow: act.elbow || "auto" });
        } else if (act.tool === "ascii-arrow") {
          nextText = ascii.drawArrow(act.baseText, act.r1, act.c1, r2, c2, { style: "ascii", elbow: act.elbow || "auto" });
        }
        act.previewText = nextText;
        if (opts.onAsciiPreview) opts.onAsciiPreview(act.baseText, nextText);
        return;
      }
      if (act.kind === "ascii-area-select") {
        const cell = readCellFromPoint(ev.clientX, ev.clientY);
        maybeExpandForPoint(cell.docX, cell.docY, ev.clientX, ev.clientY);
        if (cell.row === act.lastRow && cell.col === act.lastCol) return;
        act.lastRow = cell.row;
        act.lastCol = cell.col;
        const rect = {
          top: Math.min(act.anchorRow, cell.row),
          bottom: Math.max(act.anchorRow, cell.row),
          left: Math.min(act.anchorCol, cell.col),
          right: Math.max(act.anchorCol, cell.col) + 1,
        };
        areaSession = {
          rect,
          lifted: null,
          baseText: null,
          previewText: null,
          dRow: 0,
          dCol: 0,
        };
        syncAreaOverlay();
        return;
      }
      if (act.kind === "ascii-area-drag") {
        const cell = readCellFromPoint(ev.clientX, ev.clientY);
        maybeExpandForPoint(cell.docX, cell.docY, ev.clientX, ev.clientY);
        if (cell.row === act.lastRow && cell.col === act.lastCol) return;
        act.lastRow = cell.row;
        act.lastCol = cell.col;
        if (!areaSession || !areaSession.lifted) return;
        const ascii = getAscii();
        if (!ascii) return;
        const rawDRow = act.startDRow + (cell.row - act.startRow);
        const rawDCol = act.startDCol + (cell.col - act.startCol);
        const moved = ascii.moveArea(areaSession.lifted, rawDRow, rawDCol);
        if (!moved) return;
        areaSession.rect = moved.rect;
        areaSession.dRow = moved.dRow;
        areaSession.dCol = moved.dCol;
        areaSession.previewText = moved.text;
        if (opts.onAsciiPreview) opts.onAsciiPreview(areaSession.baseText, moved.text);
        syncAreaOverlay();
        return;
      }
      if (act.kind === "draw-stroke") {
        const pt = clientToDocPoint(ev.clientX, ev.clientY);
        let nx = Math.max(0, Math.min(20000, Math.round(pt.x)));
        let ny = Math.max(0, Math.min(20000, Math.round(pt.y)));
        maybeExpandForPoint(nx, ny, ev.clientX, ev.clientY);
        if (act.strokeKind === "pen") {
          const last = act.pts[act.pts.length - 1];
          if (Math.hypot(nx - last[0], ny - last[1]) >= 3 && act.pts.length < 2000) {
            act.pts.push([nx, ny]);
            updatePreviewStroke(act);
          }
        } else {
          const p0 = act.pts[0];
          if (ev.shiftKey) {
            const dx = nx - p0[0];
            const dy = ny - p0[1];
            const len = Math.hypot(dx, dy);
            if (len > 0) {
              const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
              nx = Math.max(0, Math.min(20000, Math.round(p0[0] + len * Math.cos(ang))));
              ny = Math.max(0, Math.min(20000, Math.round(p0[1] + len * Math.sin(ang))));
            }
          }
          act.pts = [p0, [nx, ny]];
          updatePreviewStroke(act);
        }
      } else if (act.kind === "drag-stroke") {
        const pt = clientToDocPoint(ev.clientX, ev.clientY);
        let dx = Math.round(pt.x - act.startX);
        let dy = Math.round(pt.y - act.startY);
        for (const [ox, oy] of act.origPts) {
          dx = Math.max(4 - ox, Math.min(20000 - ox, dx));
          dy = Math.max(4 - oy, Math.min(20000 - oy, dy));
        }
        let movedAny = false;
        let maxMovedX = 0;
        let maxMovedY = 0;
        for (let i = 0; i < act.origPts.length; i++) {
          const nx = act.origPts[i][0] + dx;
          const ny = act.origPts[i][1] + dy;
          if (nx > maxMovedX) maxMovedX = nx;
          if (ny > maxMovedY) maxMovedY = ny;
          if (nx !== act.stroke.pts[i][0] || ny !== act.stroke.pts[i][1]) {
            act.stroke.pts[i] = [nx, ny];
            movedAny = true;
          }
        }
        if (movedAny) {
          maybeExpandForPoint(maxMovedX, maxMovedY, ev.clientX, ev.clientY);
          act.changed = true;
          renderSvgOnly();
        }
      } else if (act.kind === "erase") {
        const el = document.elementFromPoint(ev.clientX, ev.clientY);
        const stG = el && el.closest ? el.closest(".diag-stroke") : null;
        if (stG && stG.dataset && stG.dataset.id) {
          const removed = deleteStroke(stG.dataset.id, true);
          if (removed) {
            act.changed = true;
            act.erased.push(removed);
          }
        }
      }
    });

    window.addEventListener("pointerup", (ev) => {
      releaseTouchPointer(ev);
      if (!activeDrawAction || ev.pointerId !== activeDrawAction.pointerId) return;
      const act = activeDrawAction;
      activeDrawAction = null;
      if (act.kind === "ascii-shape") {
        if (act.previewText !== act.baseText) {
          if (opts.onAsciiCommit) opts.onAsciiCommit(act.baseText, act.previewText);
        } else if (opts.onAsciiCancel) {
          opts.onAsciiCancel();
        }
        pendingDrawRender = false;
        render();
        return;
      }
      if (act.kind === "ascii-area-select") {
        const cell = readCellFromPoint(ev.clientX, ev.clientY);
        drawSvg.classList.toggle("ascii-move-hover", Boolean(areaSession && isCellInRect(cell.row, cell.col, areaSession.rect)));
        if (pendingDrawRender) {
          pendingDrawRender = false;
          render();
        }
        return;
      }
      if (act.kind === "ascii-area-drag") {
        drawSvg.classList.remove("ascii-move-dragging");
        syncAreaOverlay();
        renderToolbar();
        const cell = readCellFromPoint(ev.clientX, ev.clientY);
        drawSvg.classList.toggle("ascii-move-hover", Boolean(areaSession && isCellInRect(cell.row, cell.col, areaSession.rect)));
        if (pendingDrawRender) {
          pendingDrawRender = false;
          render();
        }
        return;
      }
      if (act.kind === "draw-stroke") {
        if (act.previewG) act.previewG.remove();
        let pts = act.pts;
        if (act.strokeKind === "pen") {
          pts = simplifyPoints(pts, 2.0);
        }
        let valid = false;
        if (pts.length >= 2) {
          let totalLen = 0;
          for (let i = 1; i < pts.length; i++) {
            totalLen += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
          }
          valid = totalLen >= 4;
        }
        if (valid) {
          const dr = getDrawing();
          if (!Array.isArray(dr.strokes)) dr.strokes = [];
          const stroke = {
            id: randomId("s"),
            kind: act.strokeKind,
            color: act.color,
            pts: pts.slice(0, 400),
          };
          dr.strokes.push(stroke);
          pushUndo({ kind: "add", id: stroke.id });
          selectedStrokeId = stroke.id;
          onMutated();
        }
        pendingDrawRender = false;
        render();
      } else {
        if (act.changed) {
          if (act.kind === "drag-stroke") {
            pushUndo({
              kind: "move",
              id: act.stroke.id,
              origPts: act.origPts.map(([x, y]) => [x, y]),
            });
          } else if (act.kind === "erase" && act.erased && act.erased.length) {
            pushUndo({ kind: "delete", strokes: act.erased });
          }
          renderToolbar();
          onMutated();
        }
        if (pendingDrawRender) {
          pendingDrawRender = false;
          render();
        }
      }
    });

    window.addEventListener("pointercancel", (ev) => {
      releaseTouchPointer(ev);
      if (activeDrawAction && ev.pointerId === activeDrawAction.pointerId) {
        cancelPointerAction();
      }
    });

    window.addEventListener("keydown", (ev) => {
      if (ev.key === "Shift" && !shiftHeld) {
        shiftHeld = true;
        if (drawOpen && !isLocked()) drawSvg.classList.add("shift-held");
      }
    });
    window.addEventListener("keyup", (ev) => {
      if (ev.key === "Shift" && shiftHeld) {
        shiftHeld = false;
        drawSvg.classList.remove("shift-held");
      }
    });
    window.addEventListener("blur", () => {
      activeTouchPointers.clear();
      multiTouchBlocked = false;
      cancelPointerAction();
      if (shiftHeld) {
        shiftHeld = false;
        drawSvg.classList.remove("shift-held");
      }
    });
    window.addEventListener("pointerdown", (ev) => {
      if (!openPickerTool) return;
      const inDrawBar = Boolean(drawBar && drawBar.contains && drawBar.contains(ev.target));
      const inAsciiBar = Boolean(asciiBar && asciiBar.contains && asciiBar.contains(ev.target));
      if (!inDrawBar && !inAsciiBar) {
        openPickerTool = null;
        renderToolbar();
      }
    });

    initToolbar();
    renderToolbar();
    drawBtn.addEventListener("click", toggleDrawMode);
    if (asciiBtn) asciiBtn.addEventListener("click", toggleAsciiMode);
    if (textBtn) {
      textBtn.addEventListener("click", () => {
        if (isLocked()) return;
        exitDrawMode();
        if (editor && editor.focus) editor.focus();
      });
    }

    return {
      render,
      toggleDrawMode,
      toggleAsciiMode,
      pauseDrawingForText,
      exitDrawMode,
      cancelActiveAction,
      resetSession,
      handleKeydown,
      undoLastAction,
      undoAsciiAction,
      isAsciiToolActive,
      isModeActive,
    };
  }

  const root = typeof window !== "undefined" && window ? window : globalThis;
  root.CoopadDiagrams = {
    STROKE_COLORS,
    simplifyPoints,
    strokePathD,
    drawingBounds,
    sanitizeDrawing,
    cloneDrawing,
    applyUndoEntry,
    mergeDrawingThreeWay,
    createDiagramController,
  };
})();
