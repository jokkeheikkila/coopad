(() => {
  "use strict";

  let svgIdSeq = 0;
  const MAX_FLOW_NODES = 150;
  const MAX_FLOW_EDGES = 300;
  const MAX_SEQ_PARTICIPANTS = 60;
  const MAX_SEQ_STEPS = 250;
  const MAX_MERMAID_SOURCE_CHARS = 32768;
  const MERMAID_SCRIPT_URL = "/mermaid.min.js?v=11.17.2";
  const MAX_CACHE_ENTRIES = 64;

  const svgCache = new Map();
  let mermaidLoadPromise = null;
  let initializedTheme = null;
  let renderQueue = Promise.resolve();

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

  // ---------- Flowchart Parser & Generator (for visual Diagram Builder) ----------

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

  // ---------- Sequence Diagram Parser & Generator (for visual Diagram Builder) ----------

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

  // ---------- Official Mermaid.js Lazy Loader & Themed Renderer ----------

  function getActiveTheme() {
    if (typeof document !== "undefined" && document.documentElement) {
      return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    }
    return "light";
  }

  function getMermaidConfig(theme) {
    const dark = theme === "dark";
    return {
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
      htmlLabels: true,
      theme: "base",
      fontFamily: "ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
      flowchart: {
        htmlLabels: true,
        useMaxWidth: true,
      },
      sequence: {
        useMaxWidth: true,
      },
      themeVariables: dark
        ? {
            darkMode: true,
            background: "transparent",
            fontFamily: "ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
            fontSize: "14px",
            primaryColor: "#1c1a17",
            primaryTextColor: "#c7c1b7",
            primaryBorderColor: "#a59dd0",
            lineColor: "#9c968c",
            secondaryColor: "#26231f",
            secondaryTextColor: "#c7c1b7",
            secondaryBorderColor: "#c1bae6",
            tertiaryColor: "#2b2823",
            tertiaryTextColor: "#c7c1b7",
            tertiaryBorderColor: "#4a453e",
            edgeLabelBackground: "#26231f",
            clusterBkg: "#23201c",
            clusterBorder: "#4a453e",
            noteBkgColor: "#2c2838",
            noteTextColor: "#c7c1b7",
            noteBorderColor: "#a59dd0",
            actorBkg: "#1c1a17",
            actorBorder: "#a59dd0",
            actorTextColor: "#c7c1b7",
            actorLineColor: "#4a453e",
            signalColor: "#c7c1b7",
            signalTextColor: "#c7c1b7",
            labelBoxBkgColor: "#26231f",
            labelBoxBorderColor: "#4a453e",
            labelTextColor: "#c7c1b7",
            loopTextColor: "#c7c1b7",
            activationBorderColor: "#a59dd0",
            activationBkgColor: "#2c2838",
          }
        : {
            darkMode: false,
            background: "transparent",
            fontFamily: "ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
            fontSize: "14px",
            primaryColor: "#f2eee7",
            primaryTextColor: "#4d4a44",
            primaryBorderColor: "#635b8c",
            lineColor: "#78736a",
            secondaryColor: "#e8e3da",
            secondaryTextColor: "#4d4a44",
            secondaryBorderColor: "#8b83b5",
            tertiaryColor: "#ebe6dd",
            tertiaryTextColor: "#4d4a44",
            tertiaryBorderColor: "#b8b2a7",
            edgeLabelBackground: "#e8e3da",
            clusterBkg: "#eae5dc",
            clusterBorder: "#c5bfb4",
            noteBkgColor: "#e5e0ee",
            noteTextColor: "#4d4a44",
            noteBorderColor: "#8b83b5",
            actorBkg: "#f2eee7",
            actorBorder: "#635b8c",
            actorTextColor: "#4d4a44",
            actorLineColor: "#b8b2a7",
            signalColor: "#4d4a44",
            signalTextColor: "#4d4a44",
            labelBoxBkgColor: "#e8e3da",
            labelBoxBorderColor: "#c5bfb4",
            labelTextColor: "#4d4a44",
            loopTextColor: "#4d4a44",
            activationBorderColor: "#635b8c",
            activationBkgColor: "#e5e0ee",
          },
    };
  }

  function cacheKey(code, theme) {
    return (theme || getActiveTheme()) + "\u0000" + code;
  }

  function getCachedSvg(code, theme) {
    const trimmed = String(code || "").trim();
    if (!trimmed) return null;
    const key = cacheKey(trimmed, theme);
    if (!svgCache.has(key)) return null;
    const val = svgCache.get(key);
    svgCache.delete(key);
    svgCache.set(key, val);
    return val;
  }

  function setCachedSvg(code, theme, svg) {
    const key = cacheKey(code, theme);
    if (svgCache.has(key)) svgCache.delete(key);
    svgCache.set(key, svg);
    if (svgCache.size > MAX_CACHE_ENTRIES) {
      const oldest = svgCache.keys().next().value;
      if (oldest !== undefined) svgCache.delete(oldest);
    }
  }

  function clearCache() {
    svgCache.clear();
  }

  function loadMermaid() {
    if (typeof window !== "undefined" && window.mermaid && typeof window.mermaid.render === "function") {
      return Promise.resolve(window.mermaid);
    }
    if (mermaidLoadPromise) return mermaidLoadPromise;
    if (typeof document === "undefined") {
      return Promise.reject(new Error("Mermaid requires a browser environment"));
    }
    mermaidLoadPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = MERMAID_SCRIPT_URL;
      script.async = true;
      script.onload = () => {
        if (window.mermaid && typeof window.mermaid.render === "function") {
          resolve(window.mermaid);
        } else {
          mermaidLoadPromise = null;
          reject(new Error("Mermaid bundle did not initialize"));
        }
      };
      script.onerror = () => {
        mermaidLoadPromise = null;
        reject(new Error("Failed to load Mermaid"));
      };
      (document.head || document.documentElement).appendChild(script);
    });
    return mermaidLoadPromise;
  }

  const BLOCKED_SVG_TAGS = new Set([
    "script",
    "iframe",
    "object",
    "embed",
    "applet",
    "form",
    "input",
    "button",
    "textarea",
    "select",
    "meta",
    "link",
    "base",
    "audio",
    "video",
    "source",
    "img",
    "image",
    "animate",
    "set",
    "handler",
    "noscript",
    "template",
    "math",
    "malignmark",
    "mglyph",
  ]);

  function sanitizeCssText(css) {
    return String(css || "")
      .replace(/@import\b[^;]*;?/gi, "")
      .replace(/url\(\s*(['"]?)(?!#)(?:[^)]*)\1\s*\)/gi, "none")
      .replace(/expression\s*\([^)]*\)/gi, "none")
      .replace(/</g, "\\3c ");
  }

  function sanitizeMermaidSvg(rawSvg) {
    const str = String(rawSvg || "");
    if (!str.trim()) return "";
    if (typeof DOMParser !== "undefined") {
      try {
        // Parse as text/html (not image/svg+xml) because Mermaid emits HTML5 inside
        // <foreignObject> (e.g. unclosed <br> tags and HTML entities like &nbsp;)
        // which fail strict XML parsing with <parsererror>.
        const doc = new DOMParser().parseFromString(str, "text/html");
        const root = doc.body ? doc.body.querySelector("svg") : null;
        if (!root || root.tagName.toLowerCase() !== "svg") {
          return "";
        }
        const all = [root, ...Array.from(root.querySelectorAll("*"))];
        for (const el of all) {
          if (!el.parentNode && el !== root) continue;
          const tag = el.localName ? el.localName.toLowerCase() : el.tagName.toLowerCase();
          if (BLOCKED_SVG_TAGS.has(tag)) {
            el.remove();
            continue;
          }
          if (tag === "style") {
            el.textContent = sanitizeCssText(el.textContent || "");
          }
          for (const attr of Array.from(el.attributes)) {
            const name = attr.name.toLowerCase();
            const val = attr.value || "";
            if (name.startsWith("on") || name === "srcdoc" || name === "formaction") {
              el.removeAttribute(attr.name);
              continue;
            }
            if (name === "style") {
              el.setAttribute(attr.name, sanitizeCssText(val));
              continue;
            }
            if (name === "href" || name === "xlink:href" || name === "src") {
              const t = val.trim();
              const isHash = t.startsWith("#") && t.length > 1 && !/[\s\u0000-\u0020]/.test(t);
              const isSafeExternal =
                tag === "a" &&
                /^(https?:\/\/|mailto:)/i.test(t) &&
                !/[\s\u0000-\u0020]/.test(t);
              if (!isHash && !isSafeExternal) {
                el.removeAttribute(attr.name);
              } else if (tag === "a" && isSafeExternal) {
                el.setAttribute("rel", "noopener noreferrer");
                el.setAttribute("target", "_blank");
              }
            }
          }
        }
        if (typeof root.outerHTML === "string") {
          return root.outerHTML;
        }
        if (typeof XMLSerializer !== "undefined") {
          return new XMLSerializer().serializeToString(root);
        }
        return "";
      } catch (_) {
        return "";
      }
    }
    // Fallback for non-DOM environments (e.g. Node tests)
    return str
      .replace(/<\s*(script|iframe|object|embed|img|image|form|meta|link|base)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
      .replace(/<\s*(script|iframe|object|embed|img|image|form|meta|link|base)\b[^>]*\/?>/gi, "")
      .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
      .replace(/\s+(?:xlink:)?href\s*=\s*(?:"\s*(?:javascript|data|vbscript):[^"]*"|'\s*(?:javascript|data|vbscript):[^']*')/gi, "");
  }

  function isOversized(code) {
    return String(code || "").length > MAX_MERMAID_SOURCE_CHARS;
  }

  function renderMermaidAsync(code, theme) {
    const trimmed = String(code || "").trim();
    if (!trimmed) {
      return Promise.resolve({ ok: false, error: "Empty diagram", svg: "" });
    }
    if (isOversized(trimmed)) {
      return Promise.resolve({ ok: false, error: "Diagram exceeds size limit", svg: "" });
    }
    const targetTheme = theme === "dark" || theme === "light" ? theme : getActiveTheme();
    const cached = getCachedSvg(trimmed, targetTheme);
    if (cached) {
      return Promise.resolve({ ok: true, svg: cached, error: "" });
    }

    const job = renderQueue.then(async () => {
      const hit = getCachedSvg(trimmed, targetTheme);
      if (hit) return { ok: true, svg: hit, error: "" };
      try {
        const mm = await loadMermaid();
        if (initializedTheme !== targetTheme) {
          mm.initialize(getMermaidConfig(targetTheme));
          initializedTheme = targetTheme;
        }
        const id = "coopad-mm-" + ++svgIdSeq;
        const result = await mm.render(id, trimmed);
        const rawSvg = result && typeof result.svg === "string" ? result.svg : "";
        const svg = sanitizeMermaidSvg(rawSvg);
        if (!svg) {
          return { ok: false, error: "Empty render output", svg: "" };
        }
        setCachedSvg(trimmed, targetTheme, svg);
        return { ok: true, svg, error: "" };
      } catch (err) {
        const msg = err && err.message ? String(err.message) : "Invalid Mermaid syntax";
        return { ok: false, error: msg, svg: "" };
      }
    });

    renderQueue = job.catch(() => {});
    return job;
  }

  async function hydrateMermaidBlocks(container, theme) {
    if (!container || typeof container.querySelectorAll !== "function") return;
    const blocks = container.querySelectorAll(".md-mermaid[data-mermaid-src]");
    if (!blocks.length) return;
    const targetTheme = theme === "dark" || theme === "light" ? theme : getActiveTheme();
    const tasks = [];

    for (const el of blocks) {
      const code = el.dataset.mermaidSrc || "";
      if (!code.trim() || isOversized(code)) continue;
      if (el.dataset.mermaidTheme === targetTheme && !el.classList.contains("md-mermaid-pending")) {
        continue;
      }

      const cached = getCachedSvg(code, targetTheme);
      if (cached) {
        el.innerHTML = cached;
        el.classList.remove("md-mermaid-pending", "md-mermaid-error");
        el.dataset.mermaidTheme = targetTheme;
        continue;
      }

      const token = String(++svgIdSeq);
      el.dataset.mermaidToken = token;
      tasks.push(
        renderMermaidAsync(code, targetTheme).then((res) => {
          if (!el.isConnected || el.dataset.mermaidToken !== token) return;
          if (res && res.ok && res.svg) {
            el.innerHTML = res.svg;
            el.classList.remove("md-mermaid-pending", "md-mermaid-error");
            el.dataset.mermaidTheme = targetTheme;
          } else {
            el.classList.remove("md-mermaid-pending");
            el.classList.add("md-mermaid-error");
          }
        })
      );
    }

    if (tasks.length) {
      await Promise.all(tasks);
    }
  }

  window.CoopadMermaid = {
    MAX_FLOW_NODES,
    MAX_FLOW_EDGES,
    MAX_SEQ_PARTICIPANTS,
    MAX_SEQ_STEPS,
    MAX_MERMAID_SOURCE_CHARS,
    parseFlowchart,
    generateFlowchart,
    parseSequence,
    generateSequence,
    getActiveTheme,
    getCachedSvg,
    clearCache,
    loadMermaid,
    sanitizeMermaidSvg,
    renderMermaidAsync,
    hydrateMermaidBlocks,
  };
})();
