(() => {
  "use strict";

  let svgIdSeq = 0;
  const MAX_FLOW_NODES = 150;
  const MAX_FLOW_EDGES = 300;
  const MAX_SEQ_PARTICIPANTS = 60;
  const MAX_SEQ_STEPS = 250;

  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function unquote(s) {
    const t = String(s || "").trim();
    if (
      (t.startsWith('"') && t.endsWith('"') && t.length >= 2) ||
      (t.startsWith("'") && t.endsWith("'") && t.length >= 2)
    ) {
      return t.slice(1, -1);
    }
    return t;
  }

  function sanitizeId(raw, fallback) {
    const clean = String(raw || "")
      .trim()
      .replace(/[^A-Za-z0-9_]/g, "_");
    if (!clean) return fallback || "N1";
    return /^[0-9]/.test(clean) ? "N_" + clean : clean;
  }

  function wrapLines(text, maxChars) {
    const rawLines = String(text || "").split(/<br\s*\/?>|\n/i);
    const out = [];
    for (const raw of rawLines) {
      const words = raw.trim().split(/\s+/).filter(Boolean);
      if (!words.length) {
        out.push("");
        continue;
      }
      let cur = "";
      for (const w of words) {
        if (!cur) {
          cur = w;
        } else if (cur.length + 1 + w.length <= maxChars) {
          cur += " " + w;
        } else {
          out.push(cur);
          cur = w;
        }
      }
      if (cur) out.push(cur);
    }
    return out.length ? out : [""];
  }

  function measureTextBox(lines, charW, lineH, padX, padY, minW, minH) {
    let maxLen = 0;
    for (const l of lines) {
      if (l.length > maxLen) maxLen = l.length;
    }
    const w = Math.max(minW, Math.ceil(maxLen * charW + padX * 2));
    const h = Math.max(minH, Math.ceil(lines.length * lineH + padY * 2));
    return { w, h };
  }

  // ---------- Flowchart Parser ----------

  function parseNodeToken(token) {
    const s = token.trim();
    if (!s) return null;
    // Match ID + optional shape/label:
    // A([stadium]), A[(db)], A((circle)), A[rect], A(round), A{diamond}, or bare A
    const patterns = [
      { re: /^([A-Za-z0-9_.-]+)\s*\(\[([\s\S]*)\]\)$/, shape: "stadium" },
      { re: /^([A-Za-z0-9_.-]+)\s*\[\(([\s\S]*)\)\]$/, shape: "cylinder" },
      { re: /^([A-Za-z0-9_.-]+)\s*\(\(([\s\S]*)\)\)$/, shape: "circle" },
      { re: /^([A-Za-z0-9_.-]+)\s*\[([\s\S]*)\]$/, shape: "rect" },
      { re: /^([A-Za-z0-9_.-]+)\s*\(([\s\S]*)\)$/, shape: "round" },
      { re: /^([A-Za-z0-9_.-]+)\s*\{([\s\S]*)\}$/, shape: "diamond" },
      { re: /^([A-Za-z0-9_.-]+)$/, shape: null },
    ];
    for (const p of patterns) {
      const m = p.re.exec(s);
      if (m) {
        return {
          id: m[1],
          label: p.shape ? unquote(m[2]) : m[1],
          shape: p.shape,
        };
      }
    }
    return null;
  }

  // Tokenize a flowchart statement into alternating node tokens and edge tokens.
  const EDGE_RE =
    /(<-->|<==>|<-.->|-->|==>|-\.->|---|===|-\.-)(?:\|([^|]*)\|)?|--\s+([^-\n]+?)\s+-->|-\.\s+([^\n]+?)\s+\.->/g;

  function parseFlowchart(code) {
    const lines = String(code || "")
      .replace(/\r\n?/g, "\n")
      .split("\n");
    let dir = "LR";
    let headerFound = false;
    const nodeMap = new Map();
    const nodes = [];
    const edges = [];

    let tooLarge = false;

    function upsertNode(tok) {
      if (!tok || !tok.id || tooLarge) return null;
      let existing = nodeMap.get(tok.id);
      if (!existing) {
        if (nodes.length >= MAX_FLOW_NODES) {
          tooLarge = true;
          return null;
        }
        existing = {
          id: tok.id,
          label: tok.label || tok.id,
          shape: tok.shape || "rect",
        };
        nodeMap.set(tok.id, existing);
        nodes.push(existing);
      } else {
        if (tok.shape) {
          existing.shape = tok.shape;
          existing.label = tok.label || existing.label;
        }
      }
      return existing;
    }

    for (const rawLine of lines) {
      const line = rawLine.replace(/%%.*$/, "").trim();
      if (!line) continue;
      if (!headerFound) {
        const hm = /^(?:flowchart|graph)\s+(LR|RL|TD|TB|BT)\b/i.exec(line);
        if (hm) {
          dir = hm[1].toUpperCase();
          if (dir === "TB") dir = "TD";
          headerFound = true;
          continue;
        }
        if (/^(?:flowchart|graph)\s*$/i.test(line)) {
          headerFound = true;
          continue;
        }
        return null;
      }
      // Skip unsupported directives cleanly (e.g., subgraph/end/classDef/style).
      if (/^(?:subgraph\b|end\b|classDef\b|class\b|style\b|linkStyle\b|direction\b)/i.test(line)) {
        continue;
      }

      // Split statement on ';' outside brackets if present.
      const stmts = line.split(/\s*;\s*/).filter(Boolean);
      for (const stmt of stmts) {
        EDGE_RE.lastIndex = 0;
        const matches = [];
        let m;
        while ((m = EDGE_RE.exec(stmt)) !== null) {
          matches.push({
            index: m.index,
            end: m.index + m[0].length,
            op: m[1] || (m[3] ? "-->" : "-.->"),
            label: (m[2] || m[3] || m[4] || "").trim(),
          });
        }

        if (!matches.length) {
          const single = parseNodeToken(stmt);
          if (single) upsertNode(single);
          continue;
        }

        const segments = [];
        let cursor = 0;
        for (const em of matches) {
          segments.push(stmt.slice(cursor, em.index).trim());
          cursor = em.end;
        }
        segments.push(stmt.slice(cursor).trim());

        for (let i = 0; i < matches.length; i++) {
          const fromParts = segments[i].split(/\s*&\s*/).filter(Boolean);
          const toParts = segments[i + 1].split(/\s*&\s*/).filter(Boolean);
          const em = matches[i];
          const style =
            em.op.includes(".")
              ? "dashed"
              : em.op.includes("=")
              ? "thick"
              : "solid";
          const arrowEnd = em.op.endsWith(">");
          const arrowStart = em.op.startsWith("<");
          for (const fp of fromParts) {
            const fn = upsertNode(parseNodeToken(fp));
            if (tooLarge) return null;
            if (!fn) continue;
            for (const tp of toParts) {
              const tn = upsertNode(parseNodeToken(tp));
              if (tooLarge) return null;
              if (!tn) continue;
              if (edges.length >= MAX_FLOW_EDGES) return null;
              edges.push({
                from: fn.id,
                to: tn.id,
                label: unquote(em.label),
                style,
                arrowStart,
                arrowEnd,
              });
            }
          }
        }
      }
    }

    if (tooLarge || !headerFound) return null;
    return { type: "flowchart", dir, nodes, edges };
  }

  function formatFlowNode(node) {
    const id = sanitizeId(node.id, "A");
    const rawLabel = String(node.label || id).replace(/"/g, "'").replace(/\r?\n/g, " ");
    const needsQuote = /[\[\](){}|<>]/.test(rawLabel);
    const label = needsQuote ? '"' + rawLabel + '"' : rawLabel;
    switch (node.shape) {
      case "round":
        return id + "(" + label + ")";
      case "stadium":
        return id + "([" + label + "])";
      case "diamond":
        return id + "{" + label + "}";
      case "circle":
        return id + "((" + label + "))";
      case "cylinder":
        return id + "[(" + label + ")]";
      default:
        return id + "[" + label + "]";
    }
  }

  function generateFlowchart(model) {
    const dir = model && model.dir === "TD" ? "TD" : "LR";
    const nodes = Array.isArray(model && model.nodes) ? model.nodes : [];
    const edges = Array.isArray(model && model.edges) ? model.edges : [];
    const lines = ["flowchart " + dir];
    const defined = new Set();
    const nodeById = new Map();
    for (const n of nodes) {
      const id = sanitizeId(n.id, "A");
      nodeById.set(id, { id, label: n.label || id, shape: n.shape || "rect" });
    }

    for (const e of edges) {
      const fromId = sanitizeId(e.from, "");
      const toId = sanitizeId(e.to, "");
      if (!fromId || !toId) continue;
      const fromNode = nodeById.get(fromId) || { id: fromId, label: fromId, shape: "rect" };
      const toNode = nodeById.get(toId) || { id: toId, label: toId, shape: "rect" };
      const fromStr = defined.has(fromId) ? fromId : (defined.add(fromId), formatFlowNode(fromNode));
      const toStr = defined.has(toId) ? toId : (defined.add(toId), formatFlowNode(toNode));
      let op = "-->";
      if (e.connector === "line" || (e.arrowEnd === false && !e.arrowStart && e.style !== "dashed")) {
        op = "---";
      } else if (e.connector === "dashed-line" || (e.arrowEnd === false && !e.arrowStart && e.style === "dashed")) {
        op = "-.-";
      } else if (e.connector === "dashed-arrow" || (e.style === "dashed" && e.arrowEnd !== false)) {
        op = "-.->";
      } else if (e.connector === "both-arrows" || (e.arrowStart && e.arrowEnd !== false)) {
        op = "<-->";
      }
      const lbl = String(e.label || "").trim().replace(/\|/g, "/");
      lines.push("  " + fromStr + " " + op + (lbl ? "|" + lbl + "|" : "") + " " + toStr);
    }

    for (const n of nodeById.values()) {
      if (!defined.has(n.id)) {
        lines.push("  " + formatFlowNode(n));
      }
    }

    return lines.join("\n");
  }

  // ---------- Flowchart Layout & SVG Renderer ----------

  function renderFlowchartSvg(graph) {
    const nodes = graph.nodes;
    const edges = graph.edges;
    if (!nodes.length) {
      return '<svg class="md-mermaid-svg" viewBox="0 0 240 60" role="img" aria-label="Empty diagram"><text x="120" y="34" text-anchor="middle" class="mm-muted">Empty flowchart</text></svg>';
    }

    const horizontal = graph.dir === "LR" || graph.dir === "RL";
    const reversed = graph.dir === "RL" || graph.dir === "BT";

    // Measure each node.
    const nodeInfo = new Map();
    for (const n of nodes) {
      const lines = wrapLines(n.label, n.shape === "diamond" ? 16 : 22);
      const box = measureTextBox(lines, 7.8, 17, 16, 10, 68, 38);
      let w = box.w;
      let h = box.h;
      if (n.shape === "diamond") {
        w = Math.max(84, Math.ceil(box.w * 1.38));
        h = Math.max(58, Math.ceil(box.h * 1.48));
      } else if (n.shape === "circle") {
        const d = Math.max(box.w, box.h, 54);
        w = d;
        h = d;
      } else if (n.shape === "cylinder") {
        h += 12;
      }
      nodeInfo.set(n.id, { ...n, lines, w, h, layer: 0, order: 0, x: 0, y: 0 });
    }

    // Assign layers via longest-path BFS (cycle-safe).
    const outAdj = new Map();
    const inDeg = new Map();
    for (const n of nodes) {
      outAdj.set(n.id, []);
      inDeg.set(n.id, 0);
    }
    for (const e of edges) {
      if (e.from === e.to) continue;
      if (outAdj.has(e.from) && inDeg.has(e.to)) {
        outAdj.get(e.from).push(e.to);
        inDeg.set(e.to, inDeg.get(e.to) + 1);
      }
    }

    const layerOf = new Map();
    const roots = nodes.filter((n) => inDeg.get(n.id) === 0).map((n) => n.id);
    if (!roots.length) roots.push(nodes[0].id);

    const queue = [];
    const visited = new Set();
    for (const r of roots) {
      layerOf.set(r, 0);
      visited.add(r);
      queue.push(r);
    }

    // Relax edges up to N times to approximate longest path without cycling forever.
    const maxIter = Math.max(1, nodes.length);
    for (let iter = 0; iter < maxIter; iter++) {
      let changed = false;
      for (const e of edges) {
        if (e.from === e.to) continue;
        const lf = layerOf.has(e.from) ? layerOf.get(e.from) : 0;
        if (!layerOf.has(e.from)) layerOf.set(e.from, lf);
        const curT = layerOf.has(e.to) ? layerOf.get(e.to) : -1;
        // Avoid pushing back-edges past nodes.length.
        if (lf + 1 > curT && lf + 1 < nodes.length) {
          layerOf.set(e.to, lf + 1);
          changed = true;
        }
      }
      if (!changed) break;
    }
    for (const n of nodes) {
      if (!layerOf.has(n.id)) layerOf.set(n.id, 0);
    }

    let maxLayer = 0;
    for (const lv of layerOf.values()) {
      if (lv > maxLayer) maxLayer = lv;
    }

    const layers = Array.from({ length: maxLayer + 1 }, () => []);
    for (const n of nodes) {
      const lv = reversed ? maxLayer - layerOf.get(n.id) : layerOf.get(n.id);
      const info = nodeInfo.get(n.id);
      info.layer = lv;
      layers[lv].push(info);
    }

    // Layout coordinates.
    const PAD = 24;
    const LAYER_GAP = horizontal ? 64 : 52;
    const NODE_GAP = horizontal ? 26 : 30;

    // Compute per-layer primary & secondary extents.
    const layerPrimary = layers.map((arr) =>
      arr.reduce((mx, n) => Math.max(mx, horizontal ? n.w : n.h), 0)
    );
    const layerSecondary = layers.map((arr) =>
      arr.reduce((sum, n) => sum + (horizontal ? n.h : n.w), 0) +
      Math.max(0, arr.length - 1) * NODE_GAP
    );
    const maxSecondary = Math.max(80, ...layerSecondary);

    let primaryPos = PAD;
    for (let lv = 0; lv < layers.length; lv++) {
      const arr = layers[lv];
      const secTotal = layerSecondary[lv];
      let secPos = PAD + Math.round((maxSecondary - secTotal) / 2);
      for (const n of arr) {
        if (horizontal) {
          n.x = primaryPos + Math.round((layerPrimary[lv] - n.w) / 2);
          n.y = secPos;
          secPos += n.h + NODE_GAP;
        } else {
          n.x = secPos;
          n.y = primaryPos + Math.round((layerPrimary[lv] - n.h) / 2);
          secPos += n.w + NODE_GAP;
        }
      }
      primaryPos += layerPrimary[lv] + LAYER_GAP;
    }

    const totalPrimary = primaryPos - LAYER_GAP + PAD;
    const totalSecondary = maxSecondary + PAD * 2;
    const svgW = Math.max(160, horizontal ? totalPrimary : totalSecondary);
    const svgH = Math.max(80, horizontal ? totalSecondary : totalPrimary);

    const markerId = "mm-arrow-" + ++svgIdSeq;
    const markerStartId = "mm-arrow-s-" + svgIdSeq;
    const parts = [];
    parts.push(
      '<svg class="md-mermaid-svg" viewBox="0 0 ' +
        svgW +
        " " +
        svgH +
        '" width="' +
        svgW +
        '" height="' +
        svgH +
        '" role="img" aria-label="Flowchart diagram">'
    );
    parts.push(
      "<defs>" +
        '<marker id="' +
        markerId +
        '" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">' +
        '<path d="M 0 1.2 L 9 5 L 0 8.8 z" class="mm-arrow"/>' +
        "</marker>" +
        '<marker id="' +
        markerStartId +
        '" viewBox="0 0 10 10" refX="1.5" refY="5" markerWidth="7" markerHeight="7" orient="auto">' +
        '<path d="M 10 1.2 L 1 5 L 10 8.8 z" class="mm-arrow"/>' +
        "</marker>" +
        "</defs>"
    );

    // Draw edges first so nodes sit cleanly on top.
    for (const e of edges) {
      const a = nodeInfo.get(e.from);
      const b = nodeInfo.get(e.to);
      if (!a || !b) continue;

      let d = "";
      let lx = 0;
      let ly = 0;

      if (a.id === b.id) {
        // Self-loop above node
        const cx = a.x + a.w / 2;
        const top = a.y;
        d =
          "M " +
          (cx - 10) +
          " " +
          top +
          " C " +
          (cx - 28) +
          " " +
          (top - 34) +
          ", " +
          (cx + 28) +
          " " +
          (top - 34) +
          ", " +
          (cx + 10) +
          " " +
          top;
        lx = cx;
        ly = top - 28;
      } else if (horizontal) {
        const forward = b.x >= a.x;
        const x1 = forward ? a.x + a.w : a.x;
        const y1 = a.y + a.h / 2;
        const x2 = forward ? b.x : b.x + b.w;
        const y2 = b.y + b.h / 2;
        if (forward && b.layer > a.layer) {
          const dx = Math.max(24, Math.abs(x2 - x1) * 0.45);
          d =
            "M " +
            x1 +
            " " +
            y1 +
            " C " +
            (x1 + dx) +
            " " +
            y1 +
            ", " +
            (x2 - dx) +
            " " +
            y2 +
            ", " +
            x2 +
            " " +
            y2;
          lx = (x1 + x2) / 2;
          ly = (y1 + y2) / 2;
        } else {
          // Back-edge or same-layer edge: curve gently above/below
          const bend = Math.min(a.y, b.y) - 24;
          const sx = a.x + a.w / 2;
          const sy = a.y;
          const ex = b.x + b.w / 2;
          const ey = b.y;
          d =
            "M " +
            sx +
            " " +
            sy +
            " C " +
            sx +
            " " +
            bend +
            ", " +
            ex +
            " " +
            bend +
            ", " +
            ex +
            " " +
            ey;
          lx = (sx + ex) / 2;
          ly = bend + 6;
        }
      } else {
        const forward = b.y >= a.y;
        const x1 = a.x + a.w / 2;
        const y1 = forward ? a.y + a.h : a.y;
        const x2 = b.x + b.w / 2;
        const y2 = forward ? b.y : b.y + b.h;
        if (forward && b.layer > a.layer) {
          const dy = Math.max(20, Math.abs(y2 - y1) * 0.45);
          d =
            "M " +
            x1 +
            " " +
            y1 +
            " C " +
            x1 +
            " " +
            (y1 + dy) +
            ", " +
            x2 +
            " " +
            (y2 - dy) +
            ", " +
            x2 +
            " " +
            y2;
          lx = (x1 + x2) / 2;
          ly = (y1 + y2) / 2;
        } else {
          const bend = Math.max(a.x + a.w, b.x + b.w) + 28;
          const sx = a.x + a.w;
          const sy = a.y + a.h / 2;
          const ex = b.x + b.w;
          const ey = b.y + b.h / 2;
          d =
            "M " +
            sx +
            " " +
            sy +
            " C " +
            bend +
            " " +
            sy +
            ", " +
            bend +
            " " +
            ey +
            ", " +
            ex +
            " " +
            ey;
          lx = bend - 6;
          ly = (sy + ey) / 2;
        }
      }

      const cls =
        "mm-edge" +
        (e.style === "dashed" ? " mm-dashed" : e.style === "thick" ? " mm-thick" : "");
      const mEnd = e.arrowEnd ? ' marker-end="url(#' + markerId + ')"' : "";
      const mStart = e.arrowStart ? ' marker-start="url(#' + markerStartId + ')"' : "";
      parts.push('<path class="' + cls + '" d="' + d + '"' + mStart + mEnd + "/>");

      if (e.label) {
        const lw = Math.max(22, Math.ceil(e.label.length * 6.8 + 12));
        const lh = 20;
        parts.push(
          '<rect class="mm-edge-bg" x="' +
            Math.round(lx - lw / 2) +
            '" y="' +
            Math.round(ly - lh / 2) +
            '" width="' +
            lw +
            '" height="' +
            lh +
            '" rx="4"/>' +
            '<text class="mm-edge-label" x="' +
            Math.round(lx) +
            '" y="' +
            Math.round(ly + 4) +
            '" text-anchor="middle">' +
            esc(e.label) +
            "</text>"
        );
      }
    }

    // Draw nodes.
    for (const n of nodeInfo.values()) {
      const cx = n.x + n.w / 2;
      const cy = n.y + n.h / 2;
      let shapeEl = "";
      if (n.shape === "diamond") {
        const pts =
          cx +
          "," +
          n.y +
          " " +
          (n.x + n.w) +
          "," +
          cy +
          " " +
          cx +
          "," +
          (n.y + n.h) +
          " " +
          n.x +
          "," +
          cy;
        shapeEl = '<polygon class="mm-node mm-node-diamond" points="' + pts + '"/>';
      } else if (n.shape === "circle") {
        shapeEl =
          '<circle class="mm-node" cx="' +
          cx +
          '" cy="' +
          cy +
          '" r="' +
          Math.round(n.w / 2) +
          '"/>';
      } else if (n.shape === "stadium") {
        shapeEl =
          '<rect class="mm-node" x="' +
          n.x +
          '" y="' +
          n.y +
          '" width="' +
          n.w +
          '" height="' +
          n.h +
          '" rx="' +
          Math.round(n.h / 2) +
          '"/>';
      } else if (n.shape === "round") {
        shapeEl =
          '<rect class="mm-node" x="' +
          n.x +
          '" y="' +
          n.y +
          '" width="' +
          n.w +
          '" height="' +
          n.h +
          '" rx="12"/>';
      } else if (n.shape === "cylinder") {
        const ry = 7;
        const rx = n.w / 2;
        const topY = n.y + ry;
        const botY = n.y + n.h - ry;
        shapeEl =
          '<path class="mm-node" d="M ' +
          n.x +
          " " +
          topY +
          " A " +
          rx +
          " " +
          ry +
          " 0 0 1 " +
          (n.x + n.w) +
          " " +
          topY +
          " L " +
          (n.x + n.w) +
          " " +
          botY +
          " A " +
          rx +
          " " +
          ry +
          " 0 0 1 " +
          n.x +
          " " +
          botY +
          ' Z"/>' +
          '<ellipse class="mm-node-cap" cx="' +
          cx +
          '" cy="' +
          topY +
          '" rx="' +
          rx +
          '" ry="' +
          ry +
          '"/>';
      } else {
        shapeEl =
          '<rect class="mm-node" x="' +
          n.x +
          '" y="' +
          n.y +
          '" width="' +
          n.w +
          '" height="' +
          n.h +
          '" rx="6"/>';
      }

      const lineH = 17;
      const startY = cy - ((n.lines.length - 1) * lineH) / 2 + 4.5 + (n.shape === "cylinder" ? 3 : 0);
      const tspans = n.lines
        .map(
          (l, idx) =>
            '<tspan x="' +
            cx +
            '" y="' +
            Math.round(startY + idx * lineH) +
            '">' +
            esc(l) +
            "</tspan>"
        )
        .join("");
      parts.push(
        '<g class="mm-node-g">' +
          shapeEl +
          '<text class="mm-node-label" text-anchor="middle">' +
          tspans +
          "</text></g>"
      );
    }

    parts.push("</svg>");
    return parts.join("");
  }

  // ---------- Sequence Diagram Parser & Renderer ----------

  function parseSequence(code) {
    const lines = String(code || "")
      .replace(/\r\n?/g, "\n")
      .split("\n");
    let headerFound = false;
    const partMap = new Map();
    const participants = [];
    const steps = [];

    let tooLarge = false;

    function ensurePart(id, label) {
      const cleanId = id.trim();
      if (!cleanId || tooLarge) return null;
      let p = partMap.get(cleanId);
      if (!p) {
        if (participants.length >= MAX_SEQ_PARTICIPANTS) {
          tooLarge = true;
          return null;
        }
        p = { id: cleanId, label: (label || cleanId).trim() };
        partMap.set(cleanId, p);
        participants.push(p);
      } else if (label) {
        p.label = label.trim();
      }
      return p;
    }

    for (const rawLine of lines) {
      const line = rawLine.replace(/%%.*$/, "").trim();
      if (!line) continue;
      if (!headerFound) {
        if (/^sequenceDiagram\b/i.test(line)) {
          headerFound = true;
          continue;
        }
        return null;
      }

      const pm = /^(?:participant|actor)\s+([^\s]+)(?:\s+as\s+(.+))?$/i.exec(line);
      if (pm) {
        ensurePart(pm[1], pm[2] || pm[1]);
        if (tooLarge) return null;
        continue;
      }

      const nm = /^Note\s+(left of|right of|over)\s+([^:]+):\s*(.*)$/i.exec(line);
      if (nm) {
        if (steps.length >= MAX_SEQ_STEPS) return null;
        const targets = nm[2].split(",").map((t) => t.trim()).filter(Boolean);
        for (const t of targets) {
          ensurePart(t);
          if (tooLarge) return null;
        }
        steps.push({
          kind: "note",
          pos: nm[1].toLowerCase(),
          targets,
          text: nm[3].trim(),
        });
        continue;
      }

      const mm = /^([^\s-]+)\s*(-->>|->>|-->|->|--x|-x)\s*([^\s:]+)\s*:\s*(.*)$/.exec(line);
      if (mm) {
        if (steps.length >= MAX_SEQ_STEPS) return null;
        const from = ensurePart(mm[1]);
        const to = ensurePart(mm[3]);
        if (tooLarge) return null;
        if (from && to) {
          steps.push({
            kind: "msg",
            from: from.id,
            to: to.id,
            arrow: mm[2],
            dashed: mm[2].startsWith("--"),
            text: mm[4].trim(),
          });
        }
      }
    }

    if (tooLarge || !headerFound) return null;
    return { type: "sequence", participants, steps };
  }

  function generateSequence(model) {
    const steps = Array.isArray(model && model.steps) ? model.steps : [];
    const lines = ["sequenceDiagram"];
    for (const st of steps) {
      const from = sanitizeId(st.from, "");
      const to = sanitizeId(st.to, "");
      if (!from || !to) continue;
      const arrow = st.dashed ? "-->>" : "->>";
      const text = String(st.text || "").trim().replace(/\r?\n/g, " ") || "message";
      lines.push("  " + from + arrow + to + ": " + text);
    }
    return lines.join("\n");
  }

  function renderSequenceSvg(seq) {
    const participants = seq.participants;
    const steps = seq.steps;
    if (!participants.length) {
      return '<svg class="md-mermaid-svg" viewBox="0 0 240 60" role="img" aria-label="Empty sequence diagram"><text x="120" y="34" text-anchor="middle" class="mm-muted">Empty sequence diagram</text></svg>';
    }

    const PAD_X = 24;
    const PAD_Y = 20;
    const BOX_H = 34;
    const STEP_H = 44;
    const COL_GAP = 36;

    const boxes = participants.map((p) => ({
      ...p,
      w: Math.max(82, Math.ceil(p.label.length * 8 + 26)),
      cx: 0,
    }));

    // Ensure enough column spacing for message labels between adjacent participants.
    const colPositions = [];
    let x = PAD_X;
    for (let i = 0; i < boxes.length; i++) {
      boxes[i].cx = x + boxes[i].w / 2;
      colPositions.push(boxes[i].cx);
      x += boxes[i].w + COL_GAP;
    }

    const partIdx = new Map();
    boxes.forEach((b, idx) => partIdx.set(b.id, idx));

    const svgW = Math.max(200, x - COL_GAP + PAD_X);
    const bodyTop = PAD_Y + BOX_H + 18;
    const bodyH = Math.max(40, steps.length * STEP_H + 14);
    const botBoxY = bodyTop + bodyH;
    const svgH = botBoxY + BOX_H + PAD_Y;

    const markerId = "mm-seq-" + ++svgIdSeq;
    const parts = [];
    parts.push(
      '<svg class="md-mermaid-svg" viewBox="0 0 ' +
        svgW +
        " " +
        svgH +
        '" width="' +
        svgW +
        '" height="' +
        svgH +
        '" role="img" aria-label="Sequence diagram">'
    );
    parts.push(
      "<defs>" +
        '<marker id="' +
        markerId +
        '" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto">' +
        '<path d="M 0 1.2 L 9 5 L 0 8.8 z" class="mm-arrow"/>' +
        "</marker>" +
        "</defs>"
    );

    // Lifelines
    for (const b of boxes) {
      parts.push(
        '<line class="mm-lifeline" x1="' +
          b.cx +
          '" y1="' +
          (PAD_Y + BOX_H) +
          '" x2="' +
          b.cx +
          '" y2="' +
          botBoxY +
          '"/>'
      );
    }

    // Top & bottom participant boxes
    for (const yPos of [PAD_Y, botBoxY]) {
      for (const b of boxes) {
        parts.push(
          '<rect class="mm-node" x="' +
            (b.cx - b.w / 2) +
            '" y="' +
            yPos +
            '" width="' +
            b.w +
            '" height="' +
            BOX_H +
            '" rx="6"/>' +
            '<text class="mm-node-label" x="' +
            b.cx +
            '" y="' +
            (yPos + BOX_H / 2 + 4.5) +
            '" text-anchor="middle">' +
            esc(b.label) +
            "</text>"
        );
      }
    }

    // Steps
    let y = bodyTop + 14;
    for (const st of steps) {
      if (st.kind === "note") {
        const idx = partIdx.get(st.targets[0]);
        if (idx == null) continue;
        const cx = boxes[idx].cx;
        const nw = Math.max(76, Math.ceil(st.text.length * 7 + 18));
        const nh = 26;
        parts.push(
          '<rect class="mm-note" x="' +
            Math.round(cx - nw / 2) +
            '" y="' +
            Math.round(y - nh / 2) +
            '" width="' +
            nw +
            '" height="' +
            nh +
            '" rx="4"/>' +
            '<text class="mm-edge-label" x="' +
            Math.round(cx) +
            '" y="' +
            Math.round(y + 4) +
            '" text-anchor="middle">' +
            esc(st.text) +
            "</text>"
        );
        y += STEP_H;
        continue;
      }

      const i1 = partIdx.get(st.from);
      const i2 = partIdx.get(st.to);
      if (i1 == null || i2 == null) continue;
      const x1 = boxes[i1].cx;
      const x2 = boxes[i2].cx;
      const cls = "mm-edge" + (st.dashed ? " mm-dashed" : "");

      if (i1 === i2) {
        const d =
          "M " +
          x1 +
          " " +
          (y - 6) +
          " L " +
          (x1 + 36) +
          " " +
          (y - 6) +
          " L " +
          (x1 + 36) +
          " " +
          (y + 12) +
          " L " +
          x1 +
          " " +
          (y + 12);
        parts.push(
          '<path class="' +
            cls +
            '" d="' +
            d +
            '" marker-end="url(#' +
            markerId +
            ')"/>' +
            '<text class="mm-edge-label" x="' +
            (x1 + 42) +
            '" y="' +
            (y + 6) +
            '" text-anchor="start">' +
            esc(st.text) +
            "</text>"
        );
      } else {
        const lx = (x1 + x2) / 2;
        parts.push(
          '<line class="' +
            cls +
            '" x1="' +
            x1 +
            '" y1="' +
            y +
            '" x2="' +
            x2 +
            '" y2="' +
            y +
            '" marker-end="url(#' +
            markerId +
            ')"/>' +
            '<text class="mm-edge-label" x="' +
            Math.round(lx) +
            '" y="' +
            (y - 7) +
            '" text-anchor="middle">' +
            esc(st.text) +
            "</text>"
        );
      }
      y += STEP_H;
    }

    parts.push("</svg>");
    return parts.join("");
  }

  // ---------- Unified Entry Point ----------

  function renderMermaidSvg(code) {
    const trimmed = String(code || "").trim();
    if (!trimmed) {
      return { ok: false, error: "Empty diagram", svg: "", type: null };
    }
    const flow = parseFlowchart(trimmed);
    if (flow) {
      return { ok: true, svg: renderFlowchartSvg(flow), error: "", type: "flowchart" };
    }
    const seq = parseSequence(trimmed);
    if (seq) {
      return { ok: true, svg: renderSequenceSvg(seq), error: "", type: "sequence" };
    }
    return {
      ok: false,
      error: "Supports flowchart (LR/TD) and sequenceDiagram",
      svg: "",
      type: null,
    };
  }

  window.CoopadMermaid = {
    MAX_FLOW_NODES,
    MAX_FLOW_EDGES,
    MAX_SEQ_PARTICIPANTS,
    MAX_SEQ_STEPS,
    parseFlowchart,
    generateFlowchart,
    parseSequence,
    generateSequence,
    renderMermaidSvg,
  };
})();
