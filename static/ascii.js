(() => {
  "use strict";

  const STYLES = Object.freeze(["unicode", "ascii"]);

  const UP = 1;
  const RIGHT = 2;
  const DOWN = 4;
  const LEFT = 8;

  const MASK_TO_UNICODE = Object.freeze([
    " ", // 0
    "│", // 1: UP
    "─", // 2: RIGHT
    "└", // 3: UP | RIGHT
    "│", // 4: DOWN
    "│", // 5: UP | DOWN
    "┌", // 6: RIGHT | DOWN
    "├", // 7: UP | RIGHT | DOWN
    "─", // 8: LEFT
    "┘", // 9: UP | LEFT
    "─", // 10: RIGHT | LEFT
    "┴", // 11: UP | RIGHT | LEFT
    "┐", // 12: DOWN | LEFT
    "┤", // 13: UP | DOWN | LEFT
    "┬", // 14: RIGHT | DOWN | LEFT
    "┼", // 15: UP | RIGHT | DOWN | LEFT
  ]);

  const UNICODE_TO_MASK = Object.freeze({
    "─": 10,
    "│": 5,
    "┌": 6,
    "┐": 12,
    "└": 3,
    "┘": 9,
    "├": 7,
    "┤": 13,
    "┬": 14,
    "┴": 11,
    "┼": 15,
  });

  const ASCII_TO_MASK = Object.freeze({
    "-": 10,
    "|": 5,
    "+": 15,
  });

  const ARROWHEADS = Object.freeze({
    unicode: Object.freeze({ right: "►", left: "◄", up: "▲", down: "▼" }),
    ascii: Object.freeze({ right: ">", left: "<", up: "^", down: "v" }),
  });

  const hasOwn = Object.prototype.hasOwnProperty;

  function normalizeText(text) {
    return String(text == null ? "" : text).replace(/\r\n/g, "\n");
  }

  function normalizeStyle(style) {
    if (style && typeof style === "object") {
      return style.style === "ascii" ? "ascii" : "unicode";
    }
    return style === "ascii" ? "ascii" : "unicode";
  }

  function textToGrid(text) {
    return normalizeText(text)
      .split("\n")
      .map((line) => Array.from(line));
  }

  function gridToText(grid, touchedRows) {
    if (!Array.isArray(grid) || grid.length === 0) return "";
    const trimAll = touchedRows === "all";
    let touchedSet = null;
    if (!trimAll && touchedRows != null) {
      touchedSet = touchedRows instanceof Set ? touchedRows : new Set(touchedRows);
    }
    const lines = new Array(grid.length);
    for (let r = 0; r < grid.length; r++) {
      const row = grid[r] || [];
      if (trimAll || (touchedSet && touchedSet.has(r))) {
        let end = row.length;
        while (end > 0 && row[end - 1] === " ") {
          end--;
        }
        lines[r] = end === row.length ? row.join("") : row.slice(0, end).join("");
      } else {
        lines[r] = row.join("");
      }
    }
    return lines.join("\n");
  }

  function codePointLength(str) {
    return Array.from(String(str == null ? "" : str)).length;
  }

  function codePointColToUtf16(line, col) {
    const s = String(line == null ? "" : line);
    const target = Math.max(0, Math.trunc(Number(col) || 0));
    if (target === 0) return 0;
    let utf16 = 0;
    let idx = 0;
    for (const cp of s) {
      if (idx >= target) return utf16;
      utf16 += cp.length;
      idx++;
    }
    return s.length;
  }

  function utf16ToCodePointCol(line, utf16Idx) {
    const s = String(line == null ? "" : line);
    const target = Math.max(0, Math.min(s.length, Math.trunc(Number(utf16Idx) || 0)));
    let utf16 = 0;
    let col = 0;
    for (const cp of s) {
      if (utf16 >= target || utf16 + cp.length > target) break;
      utf16 += cp.length;
      col++;
    }
    return col;
  }

  function ensureCell(grid, r, c) {
    while (grid.length <= r) {
      grid.push([]);
    }
    const row = grid[r];
    while (row.length <= c) {
      row.push(" ");
    }
    return row;
  }

  function setCell(grid, touchedRows, r, c, ch) {
    const row = ensureCell(grid, r, c);
    row[c] = ch;
    touchedRows.add(r);
  }

  function maskToAscii(mask) {
    const hasV = Boolean(mask & (UP | DOWN));
    const hasH = Boolean(mask & (LEFT | RIGHT));
    if (hasV && hasH) return "+";
    if (hasV) return "|";
    if (hasH) return "-";
    return " ";
  }

  function existingMaskForStyle(ch, style) {
    if (!ch) return 0;
    if (style === "ascii") {
      return hasOwn.call(ASCII_TO_MASK, ch) ? ASCII_TO_MASK[ch] : 0;
    }
    return hasOwn.call(UNICODE_TO_MASK, ch) ? UNICODE_TO_MASK[ch] : 0;
  }

  function addMaskCell(maskRows, r, c, bits) {
    if (!bits) return;
    let rowMap = maskRows.get(r);
    if (!rowMap) {
      rowMap = new Map();
      maskRows.set(r, rowMap);
    }
    rowMap.set(c, (rowMap.get(c) || 0) | bits);
  }

  function addOrthogonalSegment(maskRows, r1, c1, r2, c2) {
    if (r1 === r2 && c1 === c2) return;
    if (r1 === r2) {
      const minC = Math.min(c1, c2);
      const maxC = Math.max(c1, c2);
      for (let c = minC; c < maxC; c++) {
        addMaskCell(maskRows, r1, c, RIGHT);
        addMaskCell(maskRows, r1, c + 1, LEFT);
      }
    } else if (c1 === c2) {
      const minR = Math.min(r1, r2);
      const maxR = Math.max(r1, r2);
      for (let r = minR; r < maxR; r++) {
        addMaskCell(maskRows, r, c1, DOWN);
        addMaskCell(maskRows, r + 1, c1, UP);
      }
    }
  }

  function applyMasksToGrid(grid, touchedRows, maskRows, style) {
    for (const [r, rowMap] of maskRows.entries()) {
      touchedRows.add(r);
      for (const [c, addedMask] of rowMap.entries()) {
        const row = ensureCell(grid, r, c);
        const existing = existingMaskForStyle(row[c], style);
        const combined = existing | addedMask;
        row[c] = style === "ascii" ? maskToAscii(combined) : MASK_TO_UNICODE[combined];
      }
    }
  }

  function drawBox(text, r1, c1, r2, c2, style = "unicode") {
    const normText = normalizeText(text);
    const ir1 = Math.trunc(Number(r1) || 0);
    const ic1 = Math.trunc(Number(c1) || 0);
    const ir2 = Math.trunc(Number(r2) || 0);
    const ic2 = Math.trunc(Number(c2) || 0);

    const top = Math.max(0, Math.min(ir1, ir2));
    const bottom = Math.max(0, Math.max(ir1, ir2));
    const left = Math.max(0, Math.min(ic1, ic2));
    const right = Math.max(0, Math.max(ic1, ic2));

    if (bottom - top < 1 || right - left < 1) {
      return normText;
    }

    const st = normalizeStyle(style);
    const grid = textToGrid(normText);
    const touchedRows = new Set();
    const maskRows = new Map();

    addOrthogonalSegment(maskRows, top, left, top, right);
    addOrthogonalSegment(maskRows, bottom, left, bottom, right);
    addOrthogonalSegment(maskRows, top, left, bottom, left);
    addOrthogonalSegment(maskRows, top, right, bottom, right);

    applyMasksToGrid(grid, touchedRows, maskRows, st);
    for (let r = top; r <= bottom; r++) {
      touchedRows.add(r);
    }

    return gridToText(grid, touchedRows);
  }

  function getAnyBoxMask(ch) {
    if (!ch) return 0;
    if (hasOwn.call(UNICODE_TO_MASK, ch)) return UNICODE_TO_MASK[ch];
    if (hasOwn.call(ASCII_TO_MASK, ch)) return ASCII_TO_MASK[ch];
    return 0;
  }

  function isPerpendicularWall(ch, stepR, stepC) {
    const m = getAnyBoxMask(ch);
    if (m === 0) return false;
    if (stepR === 0 && stepC !== 0) {
      return Boolean(m & (UP | DOWN));
    }
    if (stepC === 0 && stepR !== 0) {
      return Boolean(m & (LEFT | RIGHT));
    }
    return stepR !== 0 && stepC !== 0;
  }

  function arrowheadForStep(stepR, stepC, style) {
    const arrows = ARROWHEADS[style];
    if (stepR === 0 && stepC > 0) return arrows.right;
    if (stepR === 0 && stepC < 0) return arrows.left;
    if (stepC === 0 && stepR > 0) return arrows.down;
    if (stepC === 0 && stepR < 0) return arrows.up;
    return stepC > 0 ? arrows.right : arrows.left;
  }

  function drawConnector(text, r1, c1, r2, c2, styleOrOpts, withArrow) {
    const normText = normalizeText(text);
    const sr = Math.max(0, Math.trunc(Number(r1) || 0));
    const sc = Math.max(0, Math.trunc(Number(c1) || 0));
    const tr = Math.max(0, Math.trunc(Number(r2) || 0));
    const tc = Math.max(0, Math.trunc(Number(c2) || 0));

    if (sr === tr && sc === tc) {
      return normText;
    }

    const st = normalizeStyle(styleOrOpts);
    const grid = textToGrid(normText);
    const touchedRows = new Set();
    const maskRows = new Map();

    const dr = tr - sr;
    const dc = tc - sc;
    const adr = Math.abs(dr);
    const adc = Math.abs(dc);

    let endR = tr;
    let endC = tc;
    let isDiagonal = false;
    let diagSteps = 0;

    if (adr === 0 || adc / adr > 2.4142) {
      endR = sr;
      endC = tc;
    } else if (adc === 0 || adr / adc > 2.4142) {
      endR = tr;
      endC = sc;
    } else {
      isDiagonal = true;
      const signR = Math.sign(dr);
      const signC = Math.sign(dc);
      let steps = Math.max(1, Math.round((adr + adc) / 2));
      if (signR < 0) steps = Math.min(steps, sr);
      if (signC < 0) steps = Math.min(steps, sc);
      diagSteps = Math.max(1, steps);
      endR = sr + signR * diagSteps;
      endC = sc + signC * diagSteps;
    }

    const stepR = Math.sign(endR - sr);
    const stepC = Math.sign(endC - sc);

    if (isDiagonal) {
      const diagChar = stepR === stepC ? "\\" : "/";
      if (withArrow) {
        const endCh = endR < grid.length && endC < grid[endR].length ? grid[endR][endC] : " ";
        const stop = isPerpendicularWall(endCh, stepR, stepC);
        const lastDiagIdx = stop ? diagSteps - 2 : diagSteps - 1;
        const tipIdx = stop ? diagSteps - 1 : diagSteps;
        for (let i = 0; i <= lastDiagIdx; i++) {
          setCell(grid, touchedRows, sr + stepR * i, sc + stepC * i, diagChar);
        }
        setCell(
          grid,
          touchedRows,
          sr + stepR * tipIdx,
          sc + stepC * tipIdx,
          arrowheadForStep(stepR, stepC, st)
        );
      } else {
        for (let i = 0; i <= diagSteps; i++) {
          setCell(grid, touchedRows, sr + stepR * i, sc + stepC * i, diagChar);
        }
      }
      return gridToText(grid, touchedRows);
    }

    // Single orthogonal segment (sr, sc) -> (endR, endC)
    if (withArrow) {
      const endCh = endR < grid.length && endC < grid[endR].length ? grid[endR][endC] : " ";
      const stop = isPerpendicularWall(endCh, stepR, stepC);
      const tipR = stop ? endR - stepR : endR;
      const tipC = stop ? endC - stepC : endC;

      addOrthogonalSegment(maskRows, sr, sc, tipR, tipC);
      applyMasksToGrid(grid, touchedRows, maskRows, st);
      setCell(grid, touchedRows, tipR, tipC, arrowheadForStep(stepR, stepC, st));
    } else {
      addOrthogonalSegment(maskRows, sr, sc, endR, endC);
      applyMasksToGrid(grid, touchedRows, maskRows, st);
    }

    return gridToText(grid, touchedRows);
  }

  function drawLine(text, r1, c1, r2, c2, styleOrOpts) {
    return drawConnector(text, r1, c1, r2, c2, styleOrOpts, false);
  }

  function drawArrow(text, r1, c1, r2, c2, styleOrOpts) {
    return drawConnector(text, r1, c1, r2, c2, styleOrOpts, true);
  }

  function normalizeRect(rect) {
    if (!rect || typeof rect !== "object") {
      return { top: 0, bottom: 0, left: 0, right: 0 };
    }
    const rawTop = rect.top !== undefined ? rect.top : rect.anchorLine;
    const rawBottom = rect.bottom !== undefined ? rect.bottom : rect.focusLine;
    const rawLeft = rect.left !== undefined ? rect.left : rect.anchorCol;
    const rawRight = rect.right !== undefined ? rect.right : rect.focusCol;

    const r1 = Math.max(0, Math.trunc(Number(rawTop) || 0));
    const r2 = Math.max(0, Math.trunc(Number(rawBottom) || 0));
    const c1 = Math.max(0, Math.trunc(Number(rawLeft) || 0));
    const c2 = Math.max(0, Math.trunc(Number(rawRight) || 0));

    return {
      top: Math.min(r1, r2),
      bottom: Math.max(r1, r2),
      left: Math.min(c1, c2),
      right: Math.max(c1, c2),
    };
  }

  function liftArea(text, rect) {
    const normRect = normalizeRect(rect);
    const { top, bottom, left, right } = normRect;
    if (right <= left || bottom < top) {
      return null;
    }

    const baseGrid = textToGrid(text);
    const width = right - left;
    const height = bottom - top + 1;
    const block = new Array(height);

    for (let i = 0; i < height; i++) {
      const r = top + i;
      const srcRow = r < baseGrid.length ? baseGrid[r] : null;
      const blockRow = new Array(width);
      for (let j = 0; j < width; j++) {
        const c = left + j;
        blockRow[j] = srcRow && c < srcRow.length ? srcRow[c] : " ";
      }
      block[i] = blockRow;
    }

    const vacatedRows = [];
    const maxExistingRow = Math.min(bottom, baseGrid.length - 1);
    for (let r = top; r <= maxExistingRow; r++) {
      vacatedRows.push(r);
      const row = baseGrid[r];
      const maxCol = Math.min(right, row.length);
      for (let c = left; c < maxCol; c++) {
        row[c] = " ";
      }
    }

    return {
      baseGrid,
      block,
      rect: normRect,
      width,
      height,
      vacatedRows,
    };
  }

  function moveArea(lifted, dRow, dCol) {
    if (!lifted || !lifted.rect || !Array.isArray(lifted.baseGrid) || !Array.isArray(lifted.block)) {
      return null;
    }

    const clampedDRow = Math.max(-lifted.rect.top, Math.trunc(Number(dRow) || 0)) + 0;
    const clampedDCol = Math.max(-lifted.rect.left, Math.trunc(Number(dCol) || 0)) + 0;

    const nextRect = {
      top: lifted.rect.top + clampedDRow,
      bottom: lifted.rect.top + clampedDRow + lifted.height - 1,
      left: lifted.rect.left + clampedDCol,
      right: lifted.rect.left + clampedDCol + lifted.width,
    };

    const grid = lifted.baseGrid.map((row) => row.slice());
    const touchedRows = new Set(lifted.vacatedRows || []);

    while (grid.length <= nextRect.bottom) {
      touchedRows.add(grid.length);
      grid.push([]);
    }

    for (let r = nextRect.top; r <= nextRect.bottom; r++) {
      touchedRows.add(r);
    }

    for (let r = 0; r < lifted.height; r++) {
      const blockRow = lifted.block[r];
      const targetRowIdx = nextRect.top + r;
      for (let c = 0; c < lifted.width; c++) {
        const ch = blockRow[c];
        if (ch !== " ") {
          const targetColIdx = nextRect.left + c;
          const row = ensureCell(grid, targetRowIdx, targetColIdx);
          row[targetColIdx] = ch;
        }
      }
    }

    return {
      text: gridToText(grid, touchedRows),
      rect: nextRect,
      dRow: clampedDRow,
      dCol: clampedDCol,
    };
  }

  function clearArea(text, rect) {
    const normText = normalizeText(text);
    const { top, bottom, left, right } = normalizeRect(rect);
    if (right <= left || bottom < top) {
      return normText;
    }

    const grid = textToGrid(normText);
    if (top >= grid.length) {
      return normText;
    }

    const touchedRows = new Set();
    const maxRow = Math.min(bottom, grid.length - 1);
    for (let r = top; r <= maxRow; r++) {
      touchedRows.add(r);
      const row = grid[r];
      const maxCol = Math.min(right, row.length);
      for (let c = left; c < maxCol; c++) {
        row[c] = " ";
      }
    }

    return gridToText(grid, touchedRows);
  }

  const api = {
    STYLES,
    UP,
    RIGHT,
    DOWN,
    LEFT,
    MASK_TO_UNICODE,
    UNICODE_TO_MASK,
    ASCII_TO_MASK,
    ARROWHEADS,
    textToGrid,
    gridToText,
    codePointLength,
    codePointColToUtf16,
    utf16ToCodePointCol,
    drawBox,
    drawLine,
    drawArrow,
    isPerpendicularWall,
    normalizeRect,
    liftArea,
    moveArea,
    clearArea,
  };

  const root = typeof window !== "undefined" && window ? window : globalThis;
  root.CoopadAscii = api;
  if (typeof globalThis !== "undefined" && globalThis) {
    globalThis.CoopadAscii = api;
  }
})();
