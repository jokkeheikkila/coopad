(() => {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const STROKE_COLORS = ["default", "red", "blue", "green"];
  const STROKE_COLOR_SET = new Set(STROKE_COLORS);
  const COLOR_TOOLS = new Set(["pen", "line", "arrow"]);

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

  const TOOL_DEFS = [
    { id: "select", title: "Select & move lines (click to select, drag to move, Delete to remove)", svg: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M5 3l14 9-6.5 1.8L9 20.5 5 3z"/></svg>' },
    { id: "pen", title: "Freehand line (drag to draw, click again for colors)", svg: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 16c2.5-8 5.5-8 8 0s5.5 8 10-8"/></svg>' },
    { id: "line", title: "Straight line (drag to draw, click again for colors)", svg: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="4" y1="20" x2="20" y2="4"/></svg>' },
    { id: "arrow", title: "Straight arrow (drag to draw, click again for colors)", svg: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="20" x2="20" y2="4"/><polyline points="11 4 20 4 20 13"/></svg>' },
    { id: "eraser", title: "Eraser (click or drag over lines to remove)", svg: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M20 20H7L3 16a1.5 1.5 0 0 1 0-2.1l9.9-9.9a1.5 1.5 0 0 1 2.1 0l6 6a1.5 1.5 0 0 1 0 2.1L14 19"/><path d="M6 11l7 7"/></svg>' },
  ];

  const COLOR_DEFS = [
    { id: "default", title: "Default (text color)" },
    { id: "red", title: "Red" },
    { id: "blue", title: "Blue" },
    { id: "green", title: "Green" },
  ];

  function createDiagramController(opts) {
    const { stage, docSurface, editor, drawSvg, drawWorld, drawBar, drawToolsEl, drawBtn, randomId, isLocked, getDrawing, onMutated, onLayoutChange } = opts;

    const DRAW_OPEN_KEY = "coopad-draw-open";
    const DRAW_TOOL_KEY = "coopad-draw-tool";
    const DRAW_COLOR_KEY = "coopad-draw-color";
    const VALID_TOOL_IDS = new Set(TOOL_DEFS.map((t) => t.id));
    function loadDrawOpen() {
      try { return localStorage.getItem(DRAW_OPEN_KEY) === "on"; } catch (_) { return false; }
    }
    function saveDrawOpen(on) {
      try { localStorage.setItem(DRAW_OPEN_KEY, on ? "on" : "off"); } catch (_) {}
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

    let drawOpen = loadDrawOpen();
    let drawTool = drawOpen ? loadDrawTool() : null;
    let drawColor = loadDrawColor();
    let colorPickerTool = null;
    let selectedStrokeId = null;
    let activeDrawAction = null;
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
    const MAX_UNDO = 100;
    const undoStack = [];
    let undoBtn = null;

    function pushUndo(entry) {
      undoStack.push(entry);
      if (undoStack.length > MAX_UNDO) undoStack.shift();
    }

    function undoLastAction() {
      if (isLocked() || !undoStack.length) return false;
      colorPickerTool = null;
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
      if (!stage || !docSurface) return;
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
      const rect = drawSvg.getBoundingClientRect();
      const scale = opts.getScale ? opts.getScale() : 1;
      return {
        x: (clientX - rect.left) / scale,
        y: (clientY - rect.top) / scale,
      };
    }

    function cancelActiveAction() {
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

    function initToolbar() {
      drawToolsEl.textContent = "";
      colorSwatchButtons.length = 0;
      for (const td of TOOL_DEFS) {
        if (td.id === "eraser") {
          undoBtn = document.createElement("button");
          undoBtn.type = "button";
          undoBtn.className = "diag-btn";
          undoBtn.title = "Undo last drawing action (Ctrl+Z)";
          undoBtn.setAttribute("aria-label", "Undo last drawing action");
          undoBtn.innerHTML = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14L4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>';
          undoBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            undoLastAction();
          });
          drawToolsEl.appendChild(undoBtn);
        }
        const hasColor = COLOR_TOOLS.has(td.id);
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "diag-btn";
        btn.title = td.title;
        btn.setAttribute("aria-label", td.title);
        btn.innerHTML = td.svg;
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          if (hasColor) {
            if (drawTool !== td.id) {
              drawTool = td.id;
              colorPickerTool = td.id;
            } else {
              colorPickerTool = colorPickerTool === td.id ? null : td.id;
            }
          } else {
            colorPickerTool = null;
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
              ev.stopPropagation();
              drawColor = cd.id;
              drawTool = td.id;
              colorPickerTool = null;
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

      const sep = document.createElement("span");
      sep.className = "sep";
      sep.textContent = "·";
      drawToolsEl.appendChild(sep);
    }

    function strokeColorVar(color) {
      return "var(--stroke-" + (STROKE_COLOR_SET.has(color) ? color : "default") + ")";
    }

    function renderToolbar() {
      const blocked = isLocked();
      const effectiveOpen = drawOpen && !blocked;
      drawBtn.classList.toggle("active", effectiveOpen);
      drawBtn.setAttribute("aria-pressed", String(effectiveOpen));
      drawBar.classList.toggle("open", effectiveOpen);
      drawSvg.classList.toggle("draw-open", effectiveOpen);
      const isDrawingTool = effectiveOpen && COLOR_TOOLS.has(drawTool);
      const isEraser = effectiveOpen && drawTool === "eraser";
      drawSvg.classList.toggle("placing", isDrawingTool || isEraser);
      drawSvg.classList.toggle("tool-draw", isDrawingTool);
      drawSvg.classList.toggle("tool-select", effectiveOpen && drawTool === "select");
      drawSvg.classList.toggle("tool-eraser", isEraser);
      drawSvg.classList.toggle("shift-held", effectiveOpen && shiftHeld);
      for (const [id, btn] of toolButtons) {
        const active = effectiveOpen && drawTool === id;
        btn.classList.toggle("active", active);
        if (COLOR_TOOLS.has(id)) {
          btn.style.color = active ? strokeColorVar(drawColor) : "";
        }
      }
      for (const [id, wrap] of toolWraps) {
        wrap.classList.toggle("picker-open", effectiveOpen && colorPickerTool === id);
      }
      for (const sw of colorSwatchButtons) {
        const active = sw.dataset.color === drawColor;
        sw.classList.toggle("active", active);
        sw.setAttribute("aria-pressed", String(active));
      }
      if (undoBtn) {
        undoBtn.disabled = blocked || undoStack.length === 0;
      }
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
      ev.preventDefault();
      ev.stopPropagation();
      editor.blur();
      if (colorPickerTool) {
        colorPickerTool = null;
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
          if (drawTool === "eraser") {
            ev.stopPropagation();
            ev.preventDefault();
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
          if (ev.shiftKey || !drawTool || drawTool === "select") {
            ev.stopPropagation();
            ev.preventDefault();
            editor.blur();
            drawOpen = true;
            colorPickerTool = null;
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
          if (COLOR_TOOLS.has(drawTool)) {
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
        drawOpen = true;
        saveDrawOpen(true);
        if (!drawTool) drawTool = "pen";
        saveDrawTool(drawTool);
        editor.blur();
        render();
      }
    }

    function pauseDrawingForText() {
      if (!drawTool && !selectedStrokeId && !colorPickerTool) return;
      drawTool = null;
      saveDrawTool(null);
      colorPickerTool = null;
      selectedStrokeId = null;
      render();
    }

    function exitDrawMode() {
      if (!drawOpen && !drawTool && !selectedStrokeId && !colorPickerTool) return;
      drawOpen = false;
      saveDrawOpen(false);
      drawTool = null;
      saveDrawTool(null);
      colorPickerTool = null;
      selectedStrokeId = null;
      render();
    }

    function resetSession() {
      cancelActiveAction();
      undoStack.length = 0;
      pendingDrawRender = false;
      colorPickerTool = null;
      selectedStrokeId = null;
      render();
    }

    function handleKeydown(e) {
      if (isLocked()) return false;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key.toLowerCase() === "z" || e.code === "KeyZ")) {
        if (undoStack.length) {
          e.preventDefault();
          undoLastAction();
          return true;
        }
      }
      if (selectedStrokeId && (e.key === "Delete" || e.key === "Backspace")) {
        e.preventDefault();
        deleteStroke(selectedStrokeId);
        return true;
      }
      if (e.key === "Escape" && (drawOpen || selectedStrokeId)) {
        exitDrawMode();
        return true;
      }
      return false;
    }

    drawSvg.addEventListener("pointerdown", (ev) => {
      if (isLocked() || ev.button !== 0 || ev.target !== drawSvg || !drawOpen) return;
      if (isTouchBlocked(ev) || activeDrawAction) return;
      if (COLOR_TOOLS.has(drawTool)) {
        startNewStroke(ev);
      } else if (drawTool === "eraser") {
        ev.preventDefault();
        ev.stopPropagation();
        editor.blur();
        activeDrawAction = { kind: "erase", pointerId: ev.pointerId, changed: false, erased: [] };
      } else if (selectedStrokeId) {
        selectedStrokeId = null;
        render();
      }
    });

    window.addEventListener("pointerdown", (ev) => {
      if (ev.pointerType === "touch") {
        activeTouchPointers.add(ev.pointerId);
        if (activeTouchPointers.size > 1 || !ev.isPrimary) {
          multiTouchBlocked = true;
          cancelActiveAction();
        }
      }
    }, { capture: true });

    window.addEventListener("touchstart", (ev) => {
      if (ev.touches.length > 1) {
        multiTouchBlocked = true;
        cancelActiveAction();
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
        cancelActiveAction();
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
        cancelActiveAction();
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
      cancelActiveAction();
      if (shiftHeld) {
        shiftHeld = false;
        drawSvg.classList.remove("shift-held");
      }
    });
    window.addEventListener("pointerdown", (ev) => {
      if (colorPickerTool && !drawBar.contains(ev.target)) {
        colorPickerTool = null;
        renderToolbar();
      }
    });

    initToolbar();
    renderToolbar();
    drawBtn.addEventListener("click", toggleDrawMode);

    return { render, toggleDrawMode, pauseDrawingForText, exitDrawMode, cancelActiveAction, resetSession, handleKeydown };
  }

  window.CoopadDiagrams = {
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
