(() => {
  "use strict";

  // A4 dimensions in PDF points (1 pt = 1/72 in)
  const PAGE_W = 595.28;
  const PAGE_H = 841.89;
  const MARGIN_X = 45;
  const MARGIN_TOP = 45;
  const MARGIN_BOTTOM = 45;
  const CONTENT_W = PAGE_W - MARGIN_X * 2;
  const MAX_CONTENT_H = PAGE_H - MARGIN_TOP - MARGIN_BOTTOM;

  // Color palette (RGB 0..1) matching light print theme
  const COL_TEXT = [0.122, 0.118, 0.106]; // #1f1e1b
  const COL_MUTED = [0.353, 0.341, 0.314]; // #5a5750
  const COL_BORDER = [0.831, 0.812, 0.776]; // #d4cfc6
  const COL_BOX_BG = [0.965, 0.957, 0.941]; // #f6f4f0
  const COL_BOX_BORDER = [0.867, 0.847, 0.812]; // #ddd8cf
  const COL_ACCENT = [0.388, 0.357, 0.549]; // #635b8c
  const COL_LINK = [0.306, 0.275, 0.459]; // #4e4675

  // Standard Helvetica AFM widths for ASCII 32..126 (in 1/1000 em)
  const HELV_WIDTHS = [
    278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
    1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
    667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
    333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
    556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
  ];

  // Windows-1252 (WinAnsi) mapping for 0x80..0x9F
  const WINANSI_MAP = new Map([
    [0x20ac, 0x80], // €
    [0x201a, 0x82], // ‚
    [0x0192, 0x83], // ƒ
    [0x201e, 0x84], // „
    [0x2026, 0x85], // …
    [0x2020, 0x86], // †
    [0x2021, 0x87], // ‡
    [0x02c6, 0x88], // ˆ
    [0x2030, 0x89], // ‰
    [0x0160, 0x8a], // Š
    [0x2039, 0x8b], // ‹
    [0x0152, 0x8c], // Œ
    [0x017d, 0x8e], // Ž
    [0x2018, 0x91], // ‘
    [0x2019, 0x92], // ’
    [0x201c, 0x93], // “
    [0x201d, 0x94], // ”
    [0x2022, 0x95], // •
    [0x2013, 0x96], // –
    [0x2014, 0x97], // —
    [0x02dc, 0x98], // ˜
    [0x2122, 0x99], // ™
    [0x0161, 0x9a], // š
    [0x203a, 0x9b], // ›
    [0x0153, 0x9c], // œ
    [0x017e, 0x9e], // ž
    [0x0178, 0x9f], // Ÿ
  ]);

  const UNICODE_FALLBACKS = new Map([
    ["\u2192", "->"],
    ["\u2190", "<-"],
    ["\u2194", "<->"],
    ["\u21d2", "=>"],
    ["\u21d0", "<="],
    ["\u21d4", "<=>"],
    ["\u2191", "^"],
    ["\u2193", "v"],
    ["\u2264", "<="],
    ["\u2265", ">="],
    ["\u2260", "!="],
    ["\u2248", "~"],
    ["\u2713", "[x]"],
    ["\u2714", "[x]"],
    ["\u2611", "[x]"],
    ["\u2717", "[ ]"],
    ["\u2718", "[ ]"],
    ["\u2610", "[ ]"],
    ["\u2212", "-"],
    ["\u2010", "-"],
    ["\u2011", "-"],
    ["\u00a0", " "],
  ]);

  function encodeWinAnsi(str) {
    const out = [];
    const s = String(str || "");
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      const code = s.charCodeAt(i);
      if (code === 0x200b || code === 0x200c || code === 0x200d || code === 0xfeff) {
        continue;
      }
      if (code >= 0x20 && code <= 0x7e) {
        out.push(code);
        continue;
      }
      if (code === 0x09) {
        out.push(0x20, 0x20, 0x20);
        continue;
      }
      const fb = UNICODE_FALLBACKS.get(ch);
      if (fb !== undefined) {
        for (let j = 0; j < fb.length; j++) out.push(fb.charCodeAt(j));
        continue;
      }
      if (code >= 0xa1 && code <= 0xff) {
        out.push(code);
        continue;
      }
      const mapped = WINANSI_MAP.get(code);
      if (mapped !== undefined) {
        out.push(mapped);
        continue;
      }
      // Handle surrogate pairs cleanly as single replacement
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) {
        i++;
      }
      out.push(0x3f); // '?'
    }
    return out;
  }

  function formatPdfString(bytes) {
    let out = "(";
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      if (b === 0x28) out += "\\(";
      else if (b === 0x29) out += "\\)";
      else if (b === 0x5c) out += "\\\\";
      else if (b < 0x20 || b >= 0x7f) {
        out += "\\" + b.toString(8).padStart(3, "0");
      } else {
        out += String.fromCharCode(b);
      }
    }
    out += ")";
    return out;
  }

  function formatPdfAsciiString(str) {
    const bytes = [];
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      if (c >= 0x20 && c <= 0x7e) bytes.push(c);
    }
    return formatPdfString(bytes);
  }

  function charWidthEm(byte, fontKey) {
    if (fontKey === "F5" || fontKey === "F6") return 600;
    let w = 556;
    if (byte >= 32 && byte <= 126) {
      w = HELV_WIDTHS[byte - 32];
    } else if (byte === 0x95) {
      w = 350; // bullet
    } else if (byte === 0x97 || byte === 0x85) {
      w = 1000; // em-dash, ellipsis
    } else if (byte >= 0xc0 && byte <= 0xdf) {
      w = 667; // uppercase accented Latin
    } else if (byte >= 0xe0 && byte <= 0xff) {
      w = 556; // lowercase accented Latin
    }
    if (fontKey === "F2" || fontKey === "F4") {
      w = Math.round(w * 1.04);
    }
    return w;
  }

  function measureBytes(bytes, fontKey, fontSize) {
    let sum = 0;
    for (let i = 0; i < bytes.length; i++) {
      sum += charWidthEm(bytes[i], fontKey);
    }
    return (sum * fontSize) / 1000;
  }

  function measureText(str, fontKey, fontSize) {
    return measureBytes(encodeWinAnsi(str), fontKey, fontSize);
  }

  function fontForStyle(style) {
    if (style.code) return style.bold ? "F6" : "F5";
    if (style.bold && style.italic) return "F4";
    if (style.bold) return "F2";
    if (style.italic) return "F3";
    return "F1";
  }

  function n(val) {
    return Number(val.toFixed(2)).toString();
  }

  function rgbFill(c) {
    return n(c[0]) + " " + n(c[1]) + " " + n(c[2]) + " rg";
  }

  function rgbStroke(c) {
    return n(c[0]) + " " + n(c[1]) + " " + n(c[2]) + " RG";
  }

  function strToLatin1Bytes(str) {
    const out = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) {
      out[i] = str.charCodeAt(i) & 0xff;
    }
    return out;
  }

  function concatUint8Arrays(chunks) {
    let total = 0;
    for (const c of chunks) total += c.length;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    return out;
  }

  // ---------- Low-level PDF Document Builder ----------

  class PdfBuilder {
    constructor(title) {
      this.title = title || "coopad";
      this.pages = [];
      this.images = []; // { name, width, height, jpegBytes }
      this.curPage = null;
      this.y = MARGIN_TOP;
      this.addPage();
    }

    addPage() {
      this.curPage = {
        cmds: [],
        annots: [], // { x1, y1, x2, y2, uri }
      };
      this.pages.push(this.curPage);
      this.y = MARGIN_TOP;
    }

    remainingH() {
      return PAGE_H - MARGIN_BOTTOM - this.y;
    }

    ensureSpace(neededH) {
      if (this.y > MARGIN_TOP && this.remainingH() < neededH) {
        this.addPage();
      }
    }

    pdfY(topY) {
      return PAGE_H - topY;
    }

    cmd(s) {
      this.curPage.cmds.push(s);
    }

    drawRect(x, topY, w, h, fillColor, strokeColor, lineWidth) {
      const py = this.pdfY(topY + h);
      this.cmd("q");
      if (fillColor) this.cmd(rgbFill(fillColor));
      if (strokeColor) {
        this.cmd(rgbStroke(strokeColor));
        this.cmd(n(lineWidth || 0.75) + " w");
      }
      this.cmd(n(x) + " " + n(py) + " " + n(w) + " " + n(h) + " re");
      if (fillColor && strokeColor) this.cmd("B");
      else if (fillColor) this.cmd("f");
      else if (strokeColor) this.cmd("S");
      this.cmd("Q");
    }

    drawLine(x1, topY1, x2, topY2, color, lineWidth) {
      this.cmd("q");
      this.cmd(rgbStroke(color));
      this.cmd(n(lineWidth || 0.75) + " w");
      this.cmd(n(x1) + " " + n(this.pdfY(topY1)) + " m " + n(x2) + " " + n(this.pdfY(topY2)) + " l S");
      this.cmd("Q");
    }

    drawTextBytes(bytes, x, baselineTopY, fontKey, fontSize, color) {
      if (!bytes.length) return;
      this.cmd(
        "BT " +
          rgbFill(color || COL_TEXT) +
          " /" +
          fontKey +
          " " +
          n(fontSize) +
          " Tf " +
          n(x) +
          " " +
          n(this.pdfY(baselineTopY)) +
          " Td " +
          formatPdfString(bytes) +
          " Tj ET"
      );
    }

    addLinkAnnot(x, topY, w, h, uri) {
      if (!uri || !/^(https?:\/\/|mailto:)/i.test(uri)) return;
      this.curPage.annots.push({
        x1: x,
        y1: this.pdfY(topY + h),
        x2: x + w,
        y2: this.pdfY(topY),
        uri,
      });
    }

    registerImage(jpegBytes, pxW, pxH) {
      const name = "Im" + (this.images.length + 1);
      this.images.push({ name, width: pxW, height: pxH, jpegBytes });
      return name;
    }

    drawImage(imgName, x, topY, drawW, drawH) {
      const py = this.pdfY(topY + drawH);
      this.cmd("q");
      this.cmd(n(drawW) + " 0 0 " + n(drawH) + " " + n(x) + " " + n(py) + " cm");
      this.cmd("/" + imgName + " Do");
      this.cmd("Q");
    }

    toUint8Array() {
      // Object numbering:
      // 1: Catalog
      // 2: Pages
      // 3..8: Fonts (F1..F6)
      // 9..: Image XObjects, then for each page: Content stream, Annots, Page dict
      // Last: Info dict
      const objects = []; // index 0 -> obj 1
      const addObj = (bodyChunks) => {
        objects.push(bodyChunks);
        return objects.length;
      };

      // Reserve slots 1..2 for Catalog and Pages
      objects.push(null); // 1: Catalog
      objects.push(null); // 2: Pages

      const fontSpecs = [
        ["F1", "Helvetica"],
        ["F2", "Helvetica-Bold"],
        ["F3", "Helvetica-Oblique"],
        ["F4", "Helvetica-BoldOblique"],
        ["F5", "Courier"],
        ["F6", "Courier-Bold"],
      ];
      const fontIds = {};
      for (const [key, baseFont] of fontSpecs) {
        fontIds[key] = addObj([
          strToLatin1Bytes(
            "<< /Type /Font /Subtype /Type1 /BaseFont /" +
              baseFont +
              " /Encoding /WinAnsiEncoding >>"
          ),
        ]);
      }

      const imageIds = {};
      for (const img of this.images) {
        const header =
          "<< /Type /XObject /Subtype /Image /Width " +
          img.width +
          " /Height " +
          img.height +
          " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length " +
          img.jpegBytes.length +
          " >>\nstream\n";
        imageIds[img.name] = addObj([
          strToLatin1Bytes(header),
          img.jpegBytes,
          strToLatin1Bytes("\nendstream"),
        ]);
      }

      const fontDictStr =
        "<< " +
        Object.entries(fontIds)
          .map(([k, id]) => "/" + k + " " + id + " 0 R")
          .join(" ") +
        " >>";
      const xobjDictStr = this.images.length
        ? " /XObject << " +
          Object.entries(imageIds)
            .map(([k, id]) => "/" + k + " " + id + " 0 R")
            .join(" ") +
          " >>"
        : "";

      const pageObjIds = [];
      for (const page of this.pages) {
        const streamStr = page.cmds.join("\n") + "\n";
        const streamBytes = strToLatin1Bytes(streamStr);
        const contentId = addObj([
          strToLatin1Bytes("<< /Length " + streamBytes.length + " >>\nstream\n"),
          streamBytes,
          strToLatin1Bytes("endstream"),
        ]);

        const annotIds = [];
        for (const a of page.annots) {
          annotIds.push(
            addObj([
              strToLatin1Bytes(
                "<< /Type /Annot /Subtype /Link /Rect [" +
                  n(a.x1) +
                  " " +
                  n(a.y1) +
                  " " +
                  n(a.x2) +
                  " " +
                  n(a.y2) +
                  "] /Border [0 0 0] /A << /Type /Action /S /URI /URI " +
                  formatPdfAsciiString(a.uri) +
                  " >> >>"
              ),
            ])
          );
        }

        const annotsStr = annotIds.length
          ? " /Annots [" + annotIds.map((id) => id + " 0 R").join(" ") + "]"
          : "";

        const pageId = addObj([
          strToLatin1Bytes(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " +
              n(PAGE_W) +
              " " +
              n(PAGE_H) +
              "] /Resources << /Font " +
              fontDictStr +
              xobjDictStr +
              " >> /Contents " +
              contentId +
              " 0 R" +
              annotsStr +
              " >>"
          ),
        ]);
        pageObjIds.push(pageId);
      }

      const infoId = addObj([
        strToLatin1Bytes(
          "<< /Title " +
            formatPdfString(encodeWinAnsi(this.title)) +
            " /Producer (coopad) >>"
        ),
      ]);

      objects[0] = [strToLatin1Bytes("<< /Type /Catalog /Pages 2 0 R >>")];
      objects[1] = [
        strToLatin1Bytes(
          "<< /Type /Pages /Kids [" +
            pageObjIds.map((id) => id + " 0 R").join(" ") +
            "] /Count " +
            pageObjIds.length +
            " >>"
        ),
      ];

      // Assemble full binary PDF with exact xref byte offsets
      const chunks = [];
      const headerBytes = new Uint8Array([
        0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, // %PDF-1.4\n
        0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a, // binary comment
      ]);
      chunks.push(headerBytes);
      let byteOffset = headerBytes.length;

      const offsets = [0]; // obj 0 free entry
      for (let i = 0; i < objects.length; i++) {
        offsets.push(byteOffset);
        const prefix = strToLatin1Bytes(i + 1 + " 0 obj\n");
        const suffix = strToLatin1Bytes("\nendobj\n");
        chunks.push(prefix);
        byteOffset += prefix.length;
        for (const part of objects[i]) {
          chunks.push(part);
          byteOffset += part.length;
        }
        chunks.push(suffix);
        byteOffset += suffix.length;
      }

      const xrefOffset = byteOffset;
      let xrefStr = "xref\n0 " + (objects.length + 1) + "\n";
      xrefStr += "0000000000 65535 f \n";
      for (let i = 1; i <= objects.length; i++) {
        xrefStr += String(offsets[i]).padStart(10, "0") + " 00000 n \n";
      }
      xrefStr +=
        "trailer\n<< /Size " +
        (objects.length + 1) +
        " /Root 1 0 R /Info " +
        infoId +
        " 0 R >>\nstartxref\n" +
        xrefOffset +
        "\n%%EOF\n";
      chunks.push(strToLatin1Bytes(xrefStr));

      return concatUint8Arrays(chunks);
    }
  }

  // ---------- Rich Inline Text Wrapping & Rendering ----------

  function tokenizeRuns(runs, baseSize, baseColor) {
    const tokens = [];
    for (const run of runs) {
      if (run.isBreak) {
        tokens.push({ isBreak: true });
        continue;
      }
      const text = String(run.text || "");
      if (!text) continue;
      const fontKey = fontForStyle(run);
      const fontSize = run.code ? baseSize * 0.88 : baseSize;
      const color = run.href ? COL_LINK : baseColor;
      const parts = text.split(/(\s+)/);
      for (const part of parts) {
        if (!part) continue;
        const isSpace = /^\s+$/.test(part);
        const norm = isSpace ? " " : part;
        const bytes = encodeWinAnsi(norm);
        const pad = run.code && !isSpace ? 2.2 : 0;
        const w = measureBytes(bytes, fontKey, fontSize) + pad * 2;
        tokens.push({
          text: norm,
          bytes,
          isSpace,
          fontKey,
          fontSize,
          color,
          code: Boolean(run.code),
          strike: Boolean(run.strike),
          href: run.href || "",
          pad,
          width: w,
        });
      }
    }
    return tokens;
  }

  function splitOversizedToken(tok, maxW) {
    const out = [];
    let cur = [];
    let curW = tok.pad * 2;
    for (let i = 0; i < tok.bytes.length; i++) {
      const b = tok.bytes[i];
      const cw = (charWidthEm(b, tok.fontKey) * tok.fontSize) / 1000;
      if (cur.length && curW + cw > maxW) {
        out.push({ ...tok, bytes: cur, width: curW });
        cur = [b];
        curW = tok.pad * 2 + cw;
      } else {
        cur.push(b);
        curW += cw;
      }
    }
    if (cur.length) {
      out.push({ ...tok, bytes: cur, width: curW });
    }
    return out;
  }

  function wrapRuns(runs, maxW, baseSize, baseColor) {
    const tokens = tokenizeRuns(runs, baseSize, baseColor);
    const lines = [];
    let curLine = [];
    let curW = 0;

    const pushLine = () => {
      while (curLine.length && curLine[curLine.length - 1].isSpace) {
        const dropped = curLine.pop();
        curW -= dropped.width;
      }
      lines.push({ tokens: curLine, width: Math.max(0, curW) });
      curLine = [];
      curW = 0;
    };

    for (const tok of tokens) {
      if (tok.isBreak) {
        pushLine();
        continue;
      }
      if (tok.isSpace && !curLine.length) continue;

      if (curLine.length && curW + tok.width > maxW) {
        pushLine();
        if (tok.isSpace) continue;
      }

      if (tok.width > maxW && !tok.isSpace) {
        const pieces = splitOversizedToken(tok, maxW);
        for (let i = 0; i < pieces.length; i++) {
          if (i > 0) pushLine();
          curLine.push(pieces[i]);
          curW += pieces[i].width;
        }
      } else {
        curLine.push(tok);
        curW += tok.width;
      }
    }

    if (curLine.length || !lines.length) {
      pushLine();
    }
    return lines;
  }

  function drawWrappedLine(pdf, line, x, topY, maxW, baseSize, align) {
    let cx = x;
    if (align === "center") cx = x + Math.max(0, (maxW - line.width) / 2);
    else if (align === "right") cx = x + Math.max(0, maxW - line.width);
    const baselineY = topY + baseSize * 0.84;

    for (const tok of line.tokens) {
      if (tok.code && !tok.isSpace) {
        pdf.drawRect(
          cx,
          topY + baseSize * 0.04,
          tok.width,
          baseSize * 1.06,
          COL_BOX_BG,
          COL_BOX_BORDER,
          0.4
        );
      }
      pdf.drawTextBytes(tok.bytes, cx + tok.pad, baselineY, tok.fontKey, tok.fontSize, tok.color);
      if (tok.href && !tok.isSpace) {
        pdf.drawLine(cx, baselineY + 1.4, cx + tok.width, baselineY + 1.4, COL_LINK, 0.5);
        pdf.addLinkAnnot(cx, topY, tok.width, baseSize * 1.15, tok.href);
      }
      if (tok.strike && !tok.isSpace) {
        const strikeY = baselineY - tok.fontSize * 0.3;
        pdf.drawLine(cx, strikeY, cx + tok.width, strikeY, tok.color, 0.6);
      }
      cx += tok.width;
    }
  }

  // ---------- Block Layout Engine ----------

  function renderBlocksToPdf(pdf, blocks, x, maxW, ctx) {
    const baseColor = ctx.muted ? COL_MUTED : COL_TEXT;

    for (let idx = 0; idx < blocks.length; idx++) {
      const b = blocks[idx];
      if (!b) continue;

      if (b.type === "heading") {
        const sizes = [20, 16, 13.5, 11.5, 10.5, 9.8];
        const size = sizes[Math.min(Math.max(b.level || 1, 1), 6) - 1];
        const lineH = size * 1.32;
        const boldRuns = (b.runs || []).map((r) => (r.isBreak ? r : { ...r, bold: true }));
        const headingColor = b.level === 6 ? COL_MUTED : COL_TEXT;
        const lines = wrapRuns(boldRuns, maxW, size, headingColor);
        const spaceBefore = pdf.y > MARGIN_TOP ? Math.round(size * 0.7) : 0;
        const ruleH = b.level <= 2 ? 5 : 0;
        const totalH = spaceBefore + lines.length * lineH + ruleH + 22; // keep-with-next 22pt
        pdf.ensureSpace(Math.min(totalH, MAX_CONTENT_H));
        if (pdf.y > MARGIN_TOP) pdf.y += spaceBefore;

        for (const line of lines) {
          pdf.ensureSpace(lineH);
          drawWrappedLine(pdf, line, x, pdf.y, maxW, size, "left");
          pdf.y += lineH;
        }
        if (b.level <= 2) {
          pdf.y += 2;
          pdf.drawLine(x, pdf.y, x + maxW, pdf.y, COL_BORDER, 0.65);
          pdf.y += 4;
        }
        pdf.y += 4;
      } else if (b.type === "paragraph") {
        const size = 10.5;
        const lineH = size * 1.5;
        const lines = wrapRuns(b.runs || [], maxW, size, baseColor);
        for (const line of lines) {
          pdf.ensureSpace(lineH);
          drawWrappedLine(pdf, line, x, pdf.y, maxW, size, "left");
          pdf.y += lineH;
        }
        pdf.y += 6;
      } else if (b.type === "hr") {
        pdf.ensureSpace(16);
        pdf.y += 6;
        pdf.drawLine(x, pdf.y, x + maxW, pdf.y, COL_BORDER, 0.75);
        pdf.y += 10;
      } else if (b.type === "code") {
        renderCodeBlock(pdf, b.code || "", b.lang || "", x, maxW);
      } else if (b.type === "blockquote") {
        renderBlockquote(pdf, b.blocks || [], x, maxW);
      } else if (b.type === "list") {
        renderList(pdf, b, x, maxW, ctx);
      } else if (b.type === "table") {
        renderTable(pdf, b, x, maxW);
      } else if (b.type === "image") {
        renderImageBlock(pdf, b, x, maxW);
      }
    }
  }

  function wrapMonospaceLines(code, maxW, fontSize) {
    const rawLines = String(code || "").replace(/\r\n?/g, "\n").split("\n");
    const charW = (600 * fontSize) / 1000;
    const maxChars = Math.max(12, Math.floor(maxW / charW));
    const wrapped = [];
    for (const raw of rawLines) {
      const bytes = encodeWinAnsi(raw);
      if (!bytes.length) {
        wrapped.push([]);
        continue;
      }
      for (let i = 0; i < bytes.length; i += maxChars) {
        wrapped.push(bytes.slice(i, i + maxChars));
      }
    }
    return wrapped;
  }

  function renderCodeBlock(pdf, code, lang, x, maxW) {
    const fontSize = 8.8;
    const lineH = fontSize * 1.48;
    const padX = 10;
    const padY = 8;
    const lines = wrapMonospaceLines(code, maxW - padX * 2, fontSize);
    if (!lines.length) lines.push([]);

    let lineIdx = 0;
    while (lineIdx < lines.length) {
      const minChunkH = padY * 2 + lineH;
      pdf.ensureSpace(minChunkH);
      const availLines = Math.max(1, Math.floor((pdf.remainingH() - padY * 2) / lineH));
      const chunk = lines.slice(lineIdx, lineIdx + availLines);
      const boxH = padY * 2 + chunk.length * lineH;
      const boxTop = pdf.y;

      pdf.drawRect(x, boxTop, maxW, boxH, COL_BOX_BG, COL_BOX_BORDER, 0.65);

      if (lineIdx === 0 && lang) {
        const langBytes = encodeWinAnsi(lang);
        const lw = measureBytes(langBytes, "F1", 7.5);
        pdf.drawTextBytes(langBytes, x + maxW - padX - lw, boxTop + 10, "F1", 7.5, COL_MUTED);
      }

      let ty = boxTop + padY;
      for (const lineBytes of chunk) {
        if (lineBytes.length) {
          pdf.drawTextBytes(lineBytes, x + padX, ty + fontSize * 0.85, "F5", fontSize, COL_TEXT);
        }
        ty += lineH;
      }

      pdf.y = boxTop + boxH + (lineIdx + chunk.length < lines.length ? 4 : 8);
      lineIdx += chunk.length;
    }
  }

  function renderBlockquote(pdf, innerBlocks, x, maxW) {
    const indent = 12;
    const startPageIdx = pdf.pages.length - 1;
    const startY = pdf.y;

    renderBlocksToPdf(pdf, innerBlocks, x + indent, Math.max(60, maxW - indent), { muted: true });

    const endPageIdx = pdf.pages.length - 1;
    const endY = Math.max(startY + 12, pdf.y - 4);
    const savedPage = pdf.curPage;
    for (let p = startPageIdx; p <= endPageIdx; p++) {
      pdf.curPage = pdf.pages[p];
      const barTop = p === startPageIdx ? startY : MARGIN_TOP;
      const barBottom = p === endPageIdx ? endY : PAGE_H - MARGIN_BOTTOM;
      if (barBottom > barTop) {
        pdf.drawRect(x + 2, barTop, 2.2, barBottom - barTop, COL_ACCENT, null, 0);
      }
    }
    pdf.curPage = savedPage;
    pdf.y += 4;
  }

  function renderList(pdf, listBlock, x, maxW, ctx) {
    const items = listBlock.items || [];
    const indent = 16;
    const size = 10.5;
    const lineH = size * 1.5;
    const baseColor = ctx.muted ? COL_MUTED : COL_TEXT;
    const startNum = Number.isFinite(listBlock.start) ? listBlock.start : 1;

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      pdf.ensureSpace(lineH);
      const markerTop = pdf.y;

      if (item.isTask) {
        const boxSize = 7.5;
        const bx = x + 3;
        const by = markerTop + 3.5;
        pdf.drawRect(bx, by, boxSize, boxSize, item.checked ? COL_ACCENT : null, COL_ACCENT, 0.75);
        if (item.checked) {
          pdf.drawLine(bx + 1.6, by + 4.0, bx + 3.2, by + 5.7, [1, 1, 1], 1.1);
          pdf.drawLine(bx + 3.2, by + 5.7, bx + 6.0, by + 2.0, [1, 1, 1], 1.1);
        }
      } else if (listBlock.ordered) {
        const label = String(startNum + i) + ".";
        const labelBytes = encodeWinAnsi(label);
        const lw = measureBytes(labelBytes, "F1", size);
        pdf.drawTextBytes(labelBytes, x + indent - 4 - lw, markerTop + size * 0.84, "F1", size, baseColor);
      } else {
        pdf.drawTextBytes([0x95], x + 5, markerTop + size * 0.84, "F1", size, baseColor);
      }

      if (item.runs && item.runs.length) {
        const lines = wrapRuns(item.runs, Math.max(60, maxW - indent), size, baseColor);
        for (const line of lines) {
          pdf.ensureSpace(lineH);
          drawWrappedLine(pdf, line, x + indent, pdf.y, Math.max(60, maxW - indent), size, "left");
          pdf.y += lineH;
        }
      }
      if (item.blocks && item.blocks.length) {
        renderBlocksToPdf(pdf, item.blocks, x + indent, Math.max(60, maxW - indent), ctx);
      } else {
        pdf.y += 2;
      }
    }
    pdf.y += 4;
  }

  function renderTable(pdf, tableBlock, x, maxW) {
    const headers = tableBlock.headers || [];
    const rows = tableBlock.rows || [];
    const aligns = tableBlock.aligns || [];
    const colCount = Math.max(
      headers.length,
      rows.reduce((m, r) => Math.max(m, r.length), 0)
    );
    if (!colCount) return;

    const fontSize = 9.5;
    const lineH = fontSize * 1.42;
    const padX = 6;
    const padY = 5;

    // Estimate column widths proportionally to content, clamped to reasonable bounds
    const estWidths = new Array(colCount).fill(36);
    const measureCell = (runs, bold) => {
      let w = 0;
      for (const r of runs || []) {
        if (r.isBreak) continue;
        const fk = fontForStyle(bold ? { ...r, bold: true } : r);
        const fs = r.code ? fontSize * 0.88 : fontSize;
        w += measureText(r.text || "", fk, fs);
      }
      return w + padX * 2 + 4;
    };
    for (let c = 0; c < colCount; c++) {
      estWidths[c] = Math.max(estWidths[c], measureCell(headers[c], true));
      for (const r of rows) {
        estWidths[c] = Math.max(estWidths[c], measureCell(r[c], false));
      }
      estWidths[c] = Math.min(estWidths[c], maxW * 0.55);
    }
    const sumEst = estWidths.reduce((a, b) => a + b, 0) || 1;
    const colWidths = estWidths.map((w) => (w / sumEst) * maxW);

    const drawRow = (cells, isHeader) => {
      const wrappedCols = [];
      let maxLines = 1;
      for (let c = 0; c < colCount; c++) {
        const rawRuns = cells[c] || [];
        const runs = isHeader ? rawRuns.map((r) => (r.isBreak ? r : { ...r, bold: true })) : rawRuns;
        const lines = wrapRuns(runs, Math.max(16, colWidths[c] - padX * 2), fontSize, COL_TEXT);
        wrappedCols.push(lines);
        if (lines.length > maxLines) maxLines = lines.length;
      }
      const rowH = padY * 2 + maxLines * lineH;
      if (pdf.y > MARGIN_TOP && pdf.remainingH() < rowH) {
        pdf.addPage();
        if (!isHeader && headers.length) {
          drawRow(headers, true);
        }
      }
      const rowTop = pdf.y;
      let cx = x;
      for (let c = 0; c < colCount; c++) {
        const cw = colWidths[c];
        pdf.drawRect(cx, rowTop, cw, rowH, isHeader ? COL_BOX_BG : null, COL_BORDER, 0.55);
        const lines = wrappedCols[c];
        let ty = rowTop + padY;
        const align = aligns[c] || "left";
        for (const line of lines) {
          drawWrappedLine(pdf, line, cx + padX, ty, cw - padX * 2, fontSize, align);
          ty += lineH;
        }
        cx += cw;
      }
      pdf.y = rowTop + rowH;
    };

    if (headers.length) drawRow(headers, true);
    for (const row of rows) drawRow(row, false);
    pdf.y += 8;
  }

  function renderImageBlock(pdf, imgBlock, x, maxW) {
    if (!imgBlock.jpegBytes || !imgBlock.width || !imgBlock.height) return;
    const pad = 10;
    const availW = Math.max(40, maxW - pad * 2);
    const maxBoxH = MAX_CONTENT_H - 12;
    const availH = Math.max(40, maxBoxH - pad * 2);

    // Scale natural px (at 96dpi -> 72/96 = 0.75 pt/px) to fit page width & height
    let drawW = (imgBlock.naturalWidth || imgBlock.width) * 0.75;
    let drawH = (imgBlock.naturalHeight || imgBlock.height) * 0.75;
    if (drawW > availW) {
      const s = availW / drawW;
      drawW *= s;
      drawH *= s;
    }
    if (drawH > availH) {
      const s = availH / drawH;
      drawW *= s;
      drawH *= s;
    }

    const boxH = drawH + pad * 2;
    pdf.ensureSpace(boxH);
    const boxTop = pdf.y;
    pdf.drawRect(x, boxTop, maxW, boxH, COL_BOX_BG, COL_BOX_BORDER, 0.65);

    const imgName = pdf.registerImage(imgBlock.jpegBytes, imgBlock.width, imgBlock.height);
    const imgX = x + (maxW - drawW) / 2;
    const imgY = boxTop + pad;
    pdf.drawImage(imgName, imgX, imgY, drawW, drawH);
    pdf.y = boxTop + boxH + 10;
  }

  function buildPdfFromBlocks(blocks, options) {
    const opts = options || {};
    const pdf = new PdfBuilder(opts.title || "coopad");
    renderBlocksToPdf(pdf, blocks || [], MARGIN_X, CONTENT_W, { muted: false });
    return pdf.toUint8Array();
  }

  // ---------- Browser DOM Extraction & SVG Rasterization ----------

  function extractInlineRuns(node, style, out) {
    if (!node) return;
    if (node.nodeType === 3) {
      const txt = node.nodeValue || "";
      if (txt) out.push({ text: txt, ...style });
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = node.tagName.toLowerCase();
    if (tag === "br") {
      out.push({ isBreak: true });
      return;
    }
    if (tag === "input") return;
    const nextStyle = { ...style };
    if (tag === "strong" || tag === "b") nextStyle.bold = true;
    else if (tag === "em" || tag === "i") nextStyle.italic = true;
    else if (tag === "code") nextStyle.code = true;
    else if (tag === "del" || tag === "s") nextStyle.strike = true;
    else if (tag === "a") nextStyle.href = node.getAttribute("href") || "";

    for (const child of node.childNodes) {
      extractInlineRuns(child, nextStyle, out);
    }
  }

  function dataUrlToUint8Array(dataUrl) {
    const comma = dataUrl.indexOf(",");
    if (comma === -1) return null;
    const b64 = dataUrl.slice(comma + 1);
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function parseSvgDimensions(svgEl) {
    const vbAttr = svgEl.getAttribute("viewBox");
    if (vbAttr) {
      const parts = vbAttr.trim().split(/[\s,]+/).map(Number);
      if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
        return { w: parts[2], h: parts[3] };
      }
    }
    const wAttr = parseFloat(svgEl.getAttribute("width") || "");
    const hAttr = parseFloat(svgEl.getAttribute("height") || "");
    if (wAttr > 0 && hAttr > 0) return { w: wAttr, h: hAttr };
    if (typeof svgEl.getBoundingClientRect === "function") {
      const r = svgEl.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return { w: r.width, h: r.height };
    }
    return { w: 600, h: 300 };
  }

  function collectForeignObjectLines(root) {
    const lines = [[]];
    function pushRun(text, style) {
      if (!text) return;
      const cleaned = text.replace(/\r?\n/g, " ");
      if (!cleaned) return;
      lines[lines.length - 1].push({ text: cleaned, bold: Boolean(style.bold), italic: Boolean(style.italic) });
    }
    function walk(node, style) {
      if (!node) return;
      if (node.nodeType === 3) {
        pushRun(node.nodeValue || "", style);
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = node.tagName.toLowerCase();
      if (tag === "br") {
        lines.push([]);
        return;
      }
      const next = {
        bold: style.bold || tag === "b" || tag === "strong",
        italic: style.italic || tag === "i" || tag === "em",
      };
      const isBlock = tag === "p" || tag === "div" || tag === "li";
      if (isBlock && lines[lines.length - 1].length > 0) {
        lines.push([]);
      }
      for (const child of node.childNodes) {
        walk(child, next);
      }
      if (isBlock && lines[lines.length - 1].length > 0) {
        lines.push([]);
      }
    }
    walk(root, { bold: false, italic: false });
    // Trim empty trailing/leading lines and collapse edge whitespace per line
    return lines
      .map((runs) => {
        const merged = [];
        for (const r of runs) {
          const prev = merged[merged.length - 1];
          if (prev && prev.bold === r.bold && prev.italic === r.italic) {
            prev.text += r.text;
          } else {
            merged.push({ ...r });
          }
        }
        if (merged.length) {
          merged[0].text = merged[0].text.replace(/^\s+/, "");
          merged[merged.length - 1].text = merged[merged.length - 1].text.replace(/\s+$/, "");
        }
        return merged.filter((r) => r.text.length > 0);
      })
      .filter((runs) => runs.length > 0);
  }

  function replaceForeignObjectsWithSvgText(svgRoot) {
    const svgNS = "http://www.w3.org/2000/svg";
    const fos = Array.from(svgRoot.querySelectorAll("foreignObject"));
    for (const fo of fos) {
      const x = parseFloat(fo.getAttribute("x") || "0") || 0;
      const y = parseFloat(fo.getAttribute("y") || "0") || 0;
      const w = parseFloat(fo.getAttribute("width") || "0") || 0;
      const h = parseFloat(fo.getAttribute("height") || "0") || 0;
      const lines = collectForeignObjectLines(fo);
      if (!lines.length) {
        fo.remove();
        continue;
      }
      const fontSize = 13;
      const lineH = 16;
      const cx = x + w / 2;
      const totalH = lines.length * lineH;
      const firstY = y + h / 2 - totalH / 2 + lineH / 2;

      const textEl = document.createElementNS(svgNS, "text");
      textEl.setAttribute("x", String(cx));
      textEl.setAttribute("y", String(firstY));
      textEl.setAttribute("text-anchor", "middle");
      textEl.setAttribute("dominant-baseline", "central");
      textEl.setAttribute("fill", "#4d4a44");
      textEl.setAttribute("font-family", "sans-serif");
      textEl.setAttribute("font-size", String(fontSize));

      for (let i = 0; i < lines.length; i++) {
        const lineRuns = lines[i];
        const lineEl = document.createElementNS(svgNS, "tspan");
        lineEl.setAttribute("x", String(cx));
        if (i > 0) lineEl.setAttribute("dy", String(lineH));
        for (const run of lineRuns) {
          if (lineRuns.length === 1) {
            if (run.bold) lineEl.setAttribute("font-weight", "700");
            if (run.italic) lineEl.setAttribute("font-style", "italic");
            lineEl.textContent = run.text;
          } else {
            const span = document.createElementNS(svgNS, "tspan");
            if (run.bold) span.setAttribute("font-weight", "700");
            if (run.italic) span.setAttribute("font-style", "italic");
            span.textContent = run.text;
            lineEl.appendChild(span);
          }
        }
        textEl.appendChild(lineEl);
      }
      fo.replaceWith(textEl);
    }
  }

  function renderSvgCloneToJpeg(clone, natW, natH) {
    return new Promise((resolve) => {
      try {
        const svgStr = new XMLSerializer().serializeToString(clone);
        const dataUrl = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svgStr);
        const img = new Image();
        img.onload = () => {
          try {
            const scale = Math.min(2.5, 2200 / Math.max(natW, natH, 1));
            const pxW = Math.max(1, Math.round(natW * scale));
            const pxH = Math.max(1, Math.round(natH * scale));
            const canvas = document.createElement("canvas");
            canvas.width = pxW;
            canvas.height = pxH;
            const ctx = canvas.getContext("2d");
            if (!ctx) {
              resolve(null);
              return;
            }
            ctx.fillStyle = "#f6f4f0";
            ctx.fillRect(0, 0, pxW, pxH);
            ctx.drawImage(img, 0, 0, pxW, pxH);
            const jpegUrl = canvas.toDataURL("image/jpeg", 0.92);
            const jpegBytes = dataUrlToUint8Array(jpegUrl);
            if (!jpegBytes || !jpegBytes.length) {
              resolve(null);
              return;
            }
            resolve({
              type: "image",
              jpegBytes,
              width: pxW,
              height: pxH,
              naturalWidth: natW,
              naturalHeight: natH,
            });
          } catch (_) {
            resolve(null);
          }
        };
        img.onerror = () => resolve(null);
        img.src = dataUrl;
      } catch (_) {
        resolve(null);
      }
    });
  }

  async function rasterizeSvgToJpeg(svgEl) {
    try {
      const { w: natW, h: natH } = parseSvgDimensions(svgEl);
      const clone = svgEl.cloneNode(true);
      clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
      clone.setAttribute("xmlns:xlink", "http://www.w3.org/1999/xlink");
      clone.setAttribute("width", String(natW));
      clone.setAttribute("height", String(natH));
      clone.style.maxWidth = "none";

      if (clone.querySelector("foreignObject")) {
        replaceForeignObjectsWithSvgText(clone);
      }
      return await renderSvgCloneToJpeg(clone, natW, natH);
    } catch (_) {
      return null;
    }
  }

  async function extractBlocksFromElement(container) {
    const blocks = [];
    if (!container) return blocks;

    for (const child of container.children) {
      const tag = child.tagName.toLowerCase();

      if (/^h[1-6]$/.test(tag)) {
        const runs = [];
        extractInlineRuns(child, {}, runs);
        blocks.push({ type: "heading", level: parseInt(tag[1], 10), runs });
      } else if (tag === "p") {
        const runs = [];
        extractInlineRuns(child, {}, runs);
        blocks.push({ type: "paragraph", runs });
      } else if (tag === "hr") {
        blocks.push({ type: "hr" });
      } else if (tag === "pre") {
        const langEl = child.querySelector(".md-code-lang");
        const codeEl = child.querySelector("code");
        blocks.push({
          type: "code",
          lang: langEl ? langEl.textContent.trim() : "",
          code: codeEl ? codeEl.textContent : child.textContent,
        });
      } else if (tag === "blockquote") {
        blocks.push({
          type: "blockquote",
          blocks: await extractBlocksFromElement(child),
        });
      } else if (tag === "ul" || tag === "ol") {
        const items = [];
        for (const li of child.children) {
          if (li.tagName.toLowerCase() !== "li") continue;
          const checkbox = li.querySelector(":scope > input.md-task-box");
          const isTask = li.classList.contains("md-task") || Boolean(checkbox);
          const checked = Boolean(checkbox && checkbox.checked);

          // Separate direct inline nodes vs nested block elements
          const inlineRuns = [];
          const nestedBlocks = [];
          for (const liChild of li.childNodes) {
            if (
              liChild.nodeType === 1 &&
              /^(p|ul|ol|pre|blockquote|div|hr|h[1-6]|table)$/i.test(liChild.tagName)
            ) {
              const sub = await extractBlocksFromElement({ children: [liChild] });
              nestedBlocks.push(...sub);
            } else {
              extractInlineRuns(liChild, {}, inlineRuns);
            }
          }
          items.push({ isTask, checked, runs: inlineRuns, blocks: nestedBlocks });
        }
        blocks.push({
          type: "list",
          ordered: tag === "ol",
          start: tag === "ol" ? parseInt(child.getAttribute("start") || "1", 10) || 1 : 1,
          items,
        });
      } else if (child.classList.contains("md-mermaid")) {
        const svg = child.querySelector("svg");
        let imgBlock = null;
        if (svg) {
          imgBlock = await rasterizeSvgToJpeg(svg);
        }
        if (imgBlock) {
          blocks.push(imgBlock);
        } else {
          blocks.push({
            type: "code",
            lang: "mermaid",
            code: child.dataset.mermaidSrc || child.textContent || "",
          });
        }
      } else if (child.classList.contains("md-table-wrap") || tag === "table") {
        const table = tag === "table" ? child : child.querySelector("table");
        if (table) {
          const headers = [];
          const aligns = [];
          const rows = [];
          const ths = table.querySelectorAll("thead th");
          for (const th of ths) {
            const runs = [];
            extractInlineRuns(th, {}, runs);
            headers.push(runs);
            if (th.classList.contains("md-align-center")) aligns.push("center");
            else if (th.classList.contains("md-align-right")) aligns.push("right");
            else aligns.push("left");
          }
          const trs = table.querySelectorAll("tbody tr");
          for (const tr of trs) {
            const row = [];
            for (const td of tr.querySelectorAll("td")) {
              const runs = [];
              extractInlineRuns(td, {}, runs);
              row.push(runs);
            }
            rows.push(row);
          }
          blocks.push({ type: "table", headers, rows, aligns });
        }
      } else {
        const nested = await extractBlocksFromElement(child);
        if (nested.length) {
          blocks.push(...nested);
        } else {
          const runs = [];
          extractInlineRuns(child, {}, runs);
          if (runs.length) blocks.push({ type: "paragraph", runs });
        }
      }
    }
    return blocks;
  }

  async function generatePdfFromElement(rootEl, options) {
    const blocks = await extractBlocksFromElement(rootEl);
    return buildPdfFromBlocks(blocks, options);
  }

  window.CoopadPdf = {
    encodeWinAnsi,
    buildPdfFromBlocks,
    extractBlocksFromElement,
    generatePdfFromElement,
  };
})();
