(() => {
  "use strict";

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function sanitizeUrl(raw) {
    if (typeof raw !== "string") return "";
    const trimmed = raw.trim();
    if (!trimmed) return "";
    // Reject control characters and any internal ASCII/Unicode whitespace.
    if (/[\u0000-\u0020\u007F\s]/.test(trimmed)) return "";
    if (trimmed.startsWith("#")) return trimmed.length > 1 ? trimmed : "";
    const lower = trimmed.toLowerCase();
    if (
      lower.startsWith("https://") ||
      lower.startsWith("http://") ||
      lower.startsWith("mailto:")
    ) {
      return trimmed;
    }
    return "";
  }

  function expandTabs(line) {
    if (line.indexOf("\t") === -1) return line;
    let out = "";
    let col = 0;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === "\t") {
        const spaces = 4 - (col % 4);
        out += " ".repeat(spaces);
        col += spaces;
      } else {
        out += ch;
        col += 1;
      }
    }
    return out;
  }

  function countLeadingSpaces(line) {
    let n = 0;
    while (n < line.length && line[n] === " ") n++;
    return n;
  }

  function stripIndent(line, maxSpaces) {
    let i = 0;
    while (i < line.length && i < maxSpaces && line[i] === " ") i++;
    return line.slice(i);
  }

  function isBlank(line) {
    return /^\s*$/.test(line);
  }

  function isHr(line) {
    const trimmed = line.trim();
    if (trimmed.length < 3) return false;
    return /^(?:-\s*){3,}$/.test(trimmed) ||
      /^(?:\*\s*){3,}$/.test(trimmed) ||
      /^(?:_\s*){3,}$/.test(trimmed);
  }

  function matchFenceOpen(line) {
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!m) return null;
    const fence = m[1];
    const info = m[2].trim();
    // Backtick fence info string cannot contain backticks per CommonMark.
    if (fence[0] === "`" && info.indexOf("`") !== -1) return null;
    return { char: fence[0], len: fence.length, lang: info.split(/\s+/)[0] || "" };
  }

  function isFenceClose(line, fence) {
    const m = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
    return Boolean(m && m[1][0] === fence.char && m[1].length >= fence.len);
  }

  function stripClosingHashes(str) {
    let end = str.length;
    while (end > 0 && (str[end - 1] === " " || str[end - 1] === "\t")) end--;
    let hashStart = end;
    while (hashStart > 0 && str[hashStart - 1] === "#") hashStart--;
    if (hashStart < end) {
      if (hashStart === 0) return "";
      const prev = str[hashStart - 1];
      if (prev === " " || prev === "\t") {
        end = hashStart - 1;
        while (end > 0 && (str[end - 1] === " " || str[end - 1] === "\t")) end--;
        return str.slice(0, end);
      }
    }
    return str.slice(0, end);
  }

  function matchHeading(line) {
    const m = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|[ \t]*)$/.exec(line);
    if (!m) return null;
    const text = stripClosingHashes((m[2] || "").trim());
    return { level: m[1].length, text };
  }

  function matchBlockquote(line) {
    return /^ {0,3}>/.test(line);
  }

  function matchListItem(line) {
    const m = /^( *)([-*+]|(\d{1,9})([.)]))(?:[ \t]+(.*)|[ \t]*)$/.exec(line);
    if (!m) return null;
    const indent = m[1].length;
    const ordered = Boolean(m[3]);
    const marker = ordered ? m[4] : m[2];
    const start = ordered ? parseInt(m[3], 10) : 1;
    const rest = m[5] || "";
    const contentIndent = indent + m[2].length + 1;
    return { indent, ordered, marker, start, rest, contentIndent };
  }

  function splitTableRow(line) {
    let s = line.trim();
    if (s.startsWith("|")) s = s.slice(1);
    if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
    const cells = [];
    let cur = "";
    for (let i = 0; i < s.length; i++) {
      if (s[i] === "\\" && i + 1 < s.length && s[i + 1] === "|") {
        cur += "|";
        i++;
      } else if (s[i] === "|") {
        cells.push(cur.trim());
        cur = "";
      } else {
        cur += s[i];
      }
    }
    cells.push(cur.trim());
    return cells;
  }

  function parseTableAlignRow(line) {
    if (line.indexOf("|") === -1) return null;
    const rawCells = splitTableRow(line);
    if (!rawCells.length) return null;
    const aligns = [];
    for (const cell of rawCells) {
      if (!/^:?-{3,}:?$/.test(cell)) return null;
      const left = cell.startsWith(":");
      const right = cell.endsWith(":");
      if (left && right) aligns.push("center");
      else if (right) aligns.push("right");
      else if (left) aligns.push("left");
      else aligns.push("");
    }
    return aligns;
  }

  function isTableStart(lines, i) {
    if (i + 1 >= lines.length) return false;
    const header = lines[i];
    const delim = lines[i + 1];
    if (header.indexOf("|") === -1) return false;
    const aligns = parseTableAlignRow(delim);
    if (!aligns) return false;
    const headerCells = splitTableRow(header);
    return headerCells.length === aligns.length;
  }

  // Parse a balanced link destination starting after '(' at index `pos`.
  // Returns { url, title, endIndex } or null.
  function parseLinkDest(str, pos) {
    let i = pos;
    while (i < str.length && (str[i] === " " || str[i] === "\t")) i++;
    if (i >= str.length) return null;

    let url = "";
    if (str[i] === "<") {
      const close = str.indexOf(">", i + 1);
      if (close === -1) return null;
      url = str.slice(i + 1, close);
      i = close + 1;
    } else {
      let depth = 0;
      const start = i;
      while (i < str.length) {
        const ch = str[i];
        if (ch === "\\" && i + 1 < str.length) {
          i += 2;
          continue;
        }
        if (ch === "(") {
          depth++;
        } else if (ch === ")") {
          if (depth === 0) break;
          depth--;
        } else if (ch === " " || ch === "\t" || ch === "\n") {
          break;
        }
        i++;
      }
      url = str.slice(start, i);
    }

    while (i < str.length && (str[i] === " " || str[i] === "\t")) i++;

    let title = "";
    if (i < str.length && (str[i] === '"' || str[i] === "'")) {
      const quote = str[i];
      i++;
      const tStart = i;
      while (i < str.length && str[i] !== quote) {
        if (str[i] === "\\" && i + 1 < str.length) i += 2;
        else i++;
      }
      if (i >= str.length) return null;
      title = str.slice(tStart, i);
      i++;
      while (i < str.length && (str[i] === " " || str[i] === "\t")) i++;
    }

    if (i >= str.length || str[i] !== ")") return null;
    return { url, title, endIndex: i + 1 };
  }

  function findClosingBracket(str, openPos) {
    let depth = 0;
    for (let i = openPos; i < str.length; i++) {
      const ch = str[i];
      if (ch === "\\" && i + 1 < str.length) {
        i++;
        continue;
      }
      if (ch === "[") depth++;
      else if (ch === "]") {
        depth--;
        if (depth === 0) return i;
      }
    }
    return -1;
  }

  function parseInline(rawInput) {
    if (!rawInput) return "";
    // Strip NUL bytes up front so user input can never collide with \u0000idx\u0000 placeholders.
    const raw = String(rawInput).replace(/\u0000/g, "\uFFFD");
    const tokens = [];
    function stash(html) {
      const idx = tokens.length;
      tokens.push(html);
      return "\u0000" + idx + "\u0000";
    }

    // 1. Protect inline code spans first so nothing inside gets parsed.
    let s = "";
    let i = 0;
    while (i < raw.length) {
      if (raw[i] === "`") {
        let ticks = 0;
        while (i + ticks < raw.length && raw[i + ticks] === "`") ticks++;
        const delim = "`".repeat(ticks);
        let searchFrom = i + ticks;
        let found = -1;
        while (searchFrom < raw.length) {
          const pos = raw.indexOf(delim, searchFrom);
          if (pos === -1) break;
          // Must match exact backtick run length.
          const beforeOk = pos === 0 || raw[pos - 1] !== "`";
          const afterOk = pos + ticks >= raw.length || raw[pos + ticks] !== "`";
          if (beforeOk && afterOk) {
            found = pos;
            break;
          }
          searchFrom = pos + 1;
        }
        if (found !== -1) {
          let code = raw.slice(i + ticks, found);
          if (
            code.length >= 2 &&
            code[0] === " " &&
            code[code.length - 1] === " " &&
            !/^ +$/.test(code)
          ) {
            code = code.slice(1, -1);
          }
          s += stash("<code>" + escapeHtml(code) + "</code>");
          i = found + ticks;
          continue;
        }
        s += delim;
        i += ticks;
        continue;
      }
      s += raw[i];
      i++;
    }

    // 2. Protect backslash-escaped ASCII punctuation.
    s = s.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, (_, ch) =>
      stash(escapeHtml(ch))
    );

    // 3. Angle-bracket autolinks: <https://...> or <mailto:...>
    s = s.replace(/<((?:https?:\/\/|mailto:)[^\s<>]+)>/gi, (_, url) => {
      const safe = sanitizeUrl(url);
      if (!safe) return escapeHtml("<" + url + ">");
      const label = url.startsWith("mailto:") ? url.slice(7) : url;
      return stash(
        '<a href="' +
          escapeHtml(safe) +
          '" target="_blank" rel="noopener noreferrer">' +
          escapeHtml(label) +
          "</a>"
      );
    });

    // 4. Links & images: ![alt](url "title") and [label](url "title")
    let out = "";
    i = 0;
    while (i < s.length) {
      const isImg = s[i] === "!" && s[i + 1] === "[";
      if (isImg || s[i] === "[") {
        const bracketStart = isImg ? i + 1 : i;
        const closeBracket = findClosingBracket(s, bracketStart);
        if (closeBracket !== -1 && s[closeBracket + 1] === "(") {
          const dest = parseLinkDest(s, closeBracket + 2);
          if (dest) {
            const innerRaw = s.slice(bracketStart + 1, closeBracket);
            const safe = sanitizeUrl(dest.url);
            const cleanTitle = dest.title
              ? dest.title.replace(/[\u0000-\u001F\u007F]/g, "")
              : "";
            const titleAttr = cleanTitle
              ? ' title="' + escapeHtml(cleanTitle) + '"'
              : "";
            if (isImg) {
              const altText = innerRaw.trim() || dest.url.trim() || "image";
              if (safe) {
                out += stash(
                  '<a class="md-img-link" href="' +
                    escapeHtml(safe) +
                    '" target="_blank" rel="noopener noreferrer"' +
                    titleAttr +
                    ">[" +
                    escapeHtml("Image: " + altText) +
                    "]</a>"
                );
              } else {
                out += stash(
                  '<span class="md-img-link">[' +
                    escapeHtml("Image: " + altText) +
                    "]</span>"
                );
              }
            } else if (safe) {
              const isHash = safe.startsWith("#");
              const targetAttr = isHash
                ? ""
                : ' target="_blank" rel="noopener noreferrer"';
              const renderedLabel = formatInlineStyles(escapeHtml(innerRaw), tokens);
              out += stash(
                '<a href="' +
                  escapeHtml(safe) +
                  '"' +
                  targetAttr +
                  titleAttr +
                  ">" +
                  renderedLabel +
                  "</a>"
              );
            } else {
              out += escapeHtml(innerRaw);
            }
            i = dest.endIndex;
            continue;
          }
        }
      }
      out += s[i];
      i++;
    }
    s = out;

    // 5. Bare URL autolinks (http:// or https://)
    s = s.replace(/(^|[\s(>])(https?:\/\/[^\s<>\u0000]+)/g, (match, pre, url) => {
      let clean = url;
      let trail = "";
      // Strip trailing sentence punctuation and unbalanced closing parens/brackets.
      while (clean.length > 0) {
        const last = clean[clean.length - 1];
        if (/[.,;:!?]/.test(last)) {
          trail = last + trail;
          clean = clean.slice(0, -1);
          continue;
        }
        if (last === ")") {
          const opens = (clean.match(/\(/g) || []).length;
          const closes = (clean.match(/\)/g) || []).length;
          if (closes > opens) {
            trail = last + trail;
            clean = clean.slice(0, -1);
            continue;
          }
        }
        if (last === "]") {
          const opens = (clean.match(/\[/g) || []).length;
          const closes = (clean.match(/\]/g) || []).length;
          if (closes > opens) {
            trail = last + trail;
            clean = clean.slice(0, -1);
            continue;
          }
        }
        break;
      }
      const safe = sanitizeUrl(clean);
      if (!safe) return match;
      return (
        pre +
        stash(
          '<a href="' +
            escapeHtml(safe) +
            '" target="_blank" rel="noopener noreferrer">' +
            escapeHtml(clean) +
            "</a>"
        ) +
        trail
      );
    });

    // 6. Escape remaining raw HTML, then apply inline emphasis/strikethrough.
    s = escapeHtml(s);
    s = formatInlineStyles(s, tokens);
    return restoreTokens(s, tokens);
  }

  function formatInlineStyles(s, tokens) {
    // Bold + italic: ***text***
    s = s.replace(/\*\*\*(?=\S)([^*\n]+?\S|\S)\*\*\*/g, "<strong><em>$1</em></strong>");
    // Bold: **text** or word-bounded __text__
    s = s.replace(/\*\*(?=\S)([^*\n]+?\S|\S)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/(^|[^\w])__(?=\S)([^_\n]+?\S|\S)__(?=[^\w]|$)/g, "$1<strong>$2</strong>");
    // Italic: *text* or word-bounded _text_
    s = s.replace(/\*(?=\S)([^*\n]+?\S|\S)\*/g, "<em>$1</em>");
    s = s.replace(/(^|[^\w])_(?=\S)([^_\n]+?\S|\S)_(?=[^\w]|$)/g, "$1<em>$2</em>");
    // Strikethrough: ~~text~~
    s = s.replace(/~~(?=\S)([^~\n]+?\S|\S)~~/g, "<del>$1</del>");
    return tokens ? restoreTokens(s, tokens) : s;
  }

  function restoreTokens(s, tokens) {
    // At most two passes are needed (e.g. a link label containing an inline code span).
    // Because NUL bytes are stripped from raw input at entry, only genuine stash markers exist.
    for (let pass = 0; pass < 2 && s.indexOf("\u0000") !== -1; pass++) {
      s = s.replace(/\u0000(\d+)\u0000/g, (_, idx) => tokens[Number(idx)] || "");
    }
    return s;
  }

  function renderBlocks(rawLines, lineOffset, tagLine) {
    const lines = rawLines.map(expandTabs);
    const html = [];
    let i = 0;

    function lineAttr(startIdx) {
      return tagLine ? ' data-line="' + (lineOffset + startIdx) + '"' : "";
    }

    while (i < lines.length) {
      const line = lines[i];

      if (isBlank(line)) {
        i++;
        continue;
      }

      // 1. Fenced code block (``` or ~~~)
      const fence = matchFenceOpen(line);
      if (fence) {
        const start = i;
        i++;
        const codeLines = [];
        while (i < lines.length && !isFenceClose(lines[i], fence)) {
          codeLines.push(lines[i]);
          i++;
        }
        if (i < lines.length) i++; // consume closing fence
        const codeStr = codeLines.join("\n");
        if (
          fence.lang &&
          fence.lang.toLowerCase() === "mermaid" &&
          typeof window !== "undefined" &&
          window.CoopadMermaid
        ) {
          const maxChars = window.CoopadMermaid.MAX_MERMAID_SOURCE_CHARS || 32768;
          const trimmedCode = codeStr.trim();
          if (trimmedCode && codeStr.length <= maxChars) {
            const theme =
              typeof window.CoopadMermaid.getActiveTheme === "function"
                ? window.CoopadMermaid.getActiveTheme()
                : "light";
            const cachedSvg =
              typeof window.CoopadMermaid.getCachedSvg === "function"
                ? window.CoopadMermaid.getCachedSvg(trimmedCode, theme)
                : null;
            if (cachedSvg) {
              html.push(
                '<div class="md-mermaid"' +
                  lineAttr(start) +
                  ' data-mermaid-src="' +
                  escapeHtml(trimmedCode) +
                  '" data-mermaid-theme="' +
                  escapeHtml(theme) +
                  '">' +
                  cachedSvg +
                  "</div>"
              );
              continue;
            }
            html.push(
              '<div class="md-mermaid md-mermaid-pending"' +
                lineAttr(start) +
                ' data-mermaid-src="' +
                escapeHtml(trimmedCode) +
                '"><pre><span class="md-code-lang">mermaid</span><code class="language-mermaid">' +
                escapeHtml(codeStr) +
                "</code></pre></div>"
            );
            continue;
          }
        }
        const langClass = fence.lang
          ? ' class="language-' + escapeHtml(fence.lang) + '"'
          : "";
        const langBadge = fence.lang
          ? '<span class="md-code-lang">' + escapeHtml(fence.lang) + "</span>"
          : "";
        html.push(
          "<pre" +
            lineAttr(start) +
            ">" +
            langBadge +
            "<code" +
            langClass +
            ">" +
            escapeHtml(codeStr) +
            "</code></pre>"
        );
        continue;
      }

      // 2. Indented code block (4+ leading spaces, standard CommonMark)
      if (countLeadingSpaces(line) >= 4) {
        const start = i;
        const codeLines = [];
        while (i < lines.length) {
          if (isBlank(lines[i])) {
            codeLines.push("");
            i++;
          } else if (countLeadingSpaces(lines[i]) >= 4) {
            codeLines.push(lines[i].slice(4));
            i++;
          } else {
            break;
          }
        }
        while (codeLines.length && codeLines[codeLines.length - 1] === "") {
          codeLines.pop();
        }
        html.push(
          "<pre" +
            lineAttr(start) +
            "><code>" +
            escapeHtml(codeLines.join("\n")) +
            "</code></pre>"
        );
        continue;
      }

      // 3. ATX Heading
      const heading = matchHeading(line);
      if (heading) {
        html.push(
          "<h" +
            heading.level +
            lineAttr(i) +
            ">" +
            parseInline(heading.text) +
            "</h" +
            heading.level +
            ">"
        );
        i++;
        continue;
      }

      // 4. Horizontal rule
      if (isHr(line)) {
        html.push("<hr" + lineAttr(i) + ">");
        i++;
        continue;
      }

      // 5. Blockquote
      if (matchBlockquote(line)) {
        const start = i;
        const qLines = [];
        while (i < lines.length && matchBlockquote(lines[i])) {
          qLines.push(lines[i].replace(/^ {0,3}> ?/, ""));
          i++;
        }
        html.push(
          "<blockquote" +
            lineAttr(start) +
            ">" +
            renderBlocks(qLines, lineOffset + start, false) +
            "</blockquote>"
        );
        continue;
      }

      // 6. GFM Table
      if (isTableStart(lines, i)) {
        const start = i;
        const headers = splitTableRow(lines[i]);
        const aligns = parseTableAlignRow(lines[i + 1]);
        i += 2;
        const rows = [];
        while (i < lines.length && !isBlank(lines[i]) && lines[i].indexOf("|") !== -1) {
          if (
            matchFenceOpen(lines[i]) ||
            matchHeading(lines[i]) ||
            matchBlockquote(lines[i])
          ) {
            break;
          }
          rows.push(splitTableRow(lines[i]));
          i++;
        }
        const ths = headers
          .map((cell, idx) => {
            const cls = aligns[idx] ? ' class="md-align-' + aligns[idx] + '"' : "";
            return "<th" + cls + ">" + parseInline(cell) + "</th>";
          })
          .join("");
        const trs = rows
          .map((row) => {
            const tds = aligns
              .map((align, idx) => {
                const cls = align ? ' class="md-align-' + align + '"' : "";
                return "<td" + cls + ">" + parseInline(row[idx] || "") + "</td>";
              })
              .join("");
            return "<tr>" + tds + "</tr>";
          })
          .join("");
        html.push(
          '<div class="md-table-wrap"' +
            lineAttr(start) +
            "><table><thead><tr>" +
            ths +
            "</tr></thead>" +
            (trs ? "<tbody>" + trs + "</tbody>" : "") +
            "</table></div>"
        );
        continue;
      }

      // 7. Lists (ordered & unordered, nested, task lists)
      const listFirst = matchListItem(line);
      if (listFirst && listFirst.indent < 4) {
        const start = i;
        const res = parseList(lines, i, listFirst.indent, listFirst.ordered, listFirst.marker);
        i = res.nextIndex;
        const tag = listFirst.ordered ? "ol" : "ul";
        const startAttr =
          listFirst.ordered && listFirst.start !== 1
            ? ' start="' + listFirst.start + '"'
            : "";
        html.push(
          "<" + tag + startAttr + lineAttr(start) + ">" + res.itemsHtml + "</" + tag + ">"
        );
        continue;
      }

      // 8. Paragraph (single newline -> <br>)
      const start = i;
      const pLines = [];
      while (i < lines.length && !isBlank(lines[i])) {
        if (
          i > start &&
          (matchFenceOpen(lines[i]) ||
            matchHeading(lines[i]) ||
            isHr(lines[i]) ||
            matchBlockquote(lines[i]) ||
            isTableStart(lines, i) ||
            (matchListItem(lines[i]) && matchListItem(lines[i]).indent < 4))
        ) {
          break;
        }
        pLines.push(lines[i].replace(/  +$/, ""));
        i++;
      }
      const renderedLines = pLines.map((l) => parseInline(l));
      html.push("<p" + lineAttr(start) + ">" + renderedLines.join("<br>") + "</p>");
    }

    return html.join("\n");
  }

  function parseList(lines, startIdx, baseIndent, ordered, marker) {
    let i = startIdx;
    const items = [];

    while (i < lines.length) {
      if (isBlank(lines[i])) {
        // Peek ahead: if next non-blank line is another list item at same level
        // or indented continuation, keep going; otherwise end list.
        let j = i;
        while (j < lines.length && isBlank(lines[j])) j++;
        if (j >= lines.length) break;
        const nextItem = matchListItem(lines[j]);
        if (
          nextItem &&
          nextItem.indent === baseIndent &&
          nextItem.ordered === ordered &&
          nextItem.marker === marker
        ) {
          i = j;
          continue;
        }
        break;
      }

      const item = matchListItem(lines[i]);
      if (
        !item ||
        item.indent !== baseIndent ||
        item.ordered !== ordered ||
        item.marker !== marker
      ) {
        break;
      }

      const itemLines = [item.rest];
      const childIndent = item.contentIndent;
      i++;

      while (i < lines.length) {
        const cur = lines[i];
        if (isBlank(cur)) {
          // Check if the item continues indented after blank line.
          let j = i;
          while (j < lines.length && isBlank(lines[j])) j++;
          if (j < lines.length && countLeadingSpaces(lines[j]) >= childIndent) {
            itemLines.push("");
            i++;
            continue;
          }
          break;
        }
        const curItem = matchListItem(cur);
        if (curItem && curItem.indent <= baseIndent) {
          break;
        }
        if (countLeadingSpaces(cur) >= Math.min(childIndent, baseIndent + 2)) {
          const stripAmt = Math.min(childIndent, countLeadingSpaces(cur));
          itemLines.push(stripIndent(cur, stripAmt));
          i++;
        } else if (!curItem && !matchFenceOpen(cur) && !matchHeading(cur) && !isHr(cur) && !matchBlockquote(cur)) {
          // Lazy continuation line inside list item.
          itemLines.push(cur.trim());
          i++;
        } else {
          break;
        }
      }

      // Check for GFM task list prefix on the first line: [ ] / [x] / [X]
      let taskPrefix = "";
      let isTask = false;
      const taskMatch = /^\[([ xX])\](?:\s+(.*)|$)/.exec(itemLines[0]);
      if (taskMatch) {
        isTask = true;
        const checked = taskMatch[1].toLowerCase() === "x";
        taskPrefix =
          '<input type="checkbox" class="md-task-box" disabled' +
          (checked ? " checked" : "") +
          ">";
        itemLines[0] = taskMatch[2] || "";
      }

      // Render item contents: if single simple text line (no nested blocks), keep inline.
      const hasSubBlocks =
        itemLines.length > 1 &&
        itemLines.some(
          (l, idx) =>
            idx > 0 &&
            (isBlank(l) ||
              matchListItem(l) ||
              matchFenceOpen(l) ||
              matchBlockquote(l) ||
              matchHeading(l))
        );

      let innerHtml;
      if (hasSubBlocks) {
        // Keep first line inline with checkbox if followed directly by nested list.
        const firstBlockEnd = itemLines.findIndex(
          (l, idx) =>
            idx > 0 &&
            (isBlank(l) ||
              matchListItem(l) ||
              matchFenceOpen(l) ||
              matchBlockquote(l) ||
              matchHeading(l))
        );
        const headLines = itemLines.slice(0, firstBlockEnd).map((l) => parseInline(l)).join("<br>");
        const tailHtml = renderBlocks(itemLines.slice(firstBlockEnd), 0, false);
        innerHtml = taskPrefix + headLines + tailHtml;
      } else {
        innerHtml =
          taskPrefix +
          itemLines
            .map((l) => parseInline(l.replace(/  +$/, "")))
            .join("<br>");
      }

      items.push(
        "<li" + (isTask ? ' class="md-task"' : "") + ">" + innerHtml + "</li>"
      );
    }

    return { itemsHtml: items.join("\n"), nextIndex: i };
  }

  function renderMarkdown(text) {
    if (!text) return "";
    const normalized = String(text).replace(/\u0000/g, "\uFFFD").replace(/\r\n?/g, "\n");
    return renderBlocks(normalized.split("\n"), 0, true);
  }

  window.CoopadMarkdown = {
    escapeHtml,
    sanitizeUrl,
    renderMarkdown,
  };
})();
