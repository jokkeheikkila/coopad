import assert from "node:assert/strict";
import fs from "node:fs";
import { webcrypto } from "node:crypto";

const lockJs = fs.readFileSync(new URL("../static/lock.js", import.meta.url), "utf8");
const asciiJs = fs.readFileSync(new URL("../static/ascii.js", import.meta.url), "utf8");
const diagramsJs = fs.readFileSync(new URL("../static/diagrams.js", import.meta.url), "utf8");
const mermaidJs = fs.readFileSync(new URL("../static/mermaid.js", import.meta.url), "utf8");
const markdownJs = fs.readFileSync(new URL("../static/markdown.js", import.meta.url), "utf8");
const pdfJs = fs.readFileSync(new URL("../static/pdf.js", import.meta.url), "utf8");
const appJs = fs.readFileSync(new URL("../static/app.js", import.meta.url), "utf8");
const pileJs = fs.readFileSync(new URL("../static/pile.js", import.meta.url), "utf8");
const boxJs = fs.readFileSync(new URL("../static/box.js", import.meta.url), "utf8");

// Verify overall syntax of all frontend modules first.
new Function(lockJs);
new Function(asciiJs);
new Function(diagramsJs);
new Function(mermaidJs);
new Function(markdownJs);
new Function(pdfJs);
new Function(appJs);
new Function(pileJs);
new Function(boxJs);

// Guard against accidental duplicate function declarations in app.js.
{
  const fnCounts = new Map();
  for (const m of appJs.matchAll(/\bfunction\s+([A-Za-z0-9_$]+)\s*\(/g)) {
    fnCounts.set(m[1], (fnCounts.get(m[1]) || 0) + 1);
  }
  const dups = [...fnCounts.entries()].filter(([, c]) => c > 1).map(([name]) => name);
  assert.deepEqual(dups, [], `Duplicate function names in app.js: ${dups.join(", ")}`);
}

// Load CoopadLock, CoopadAscii, and CoopadDiagrams directly from static modules.
const stubWindow = {};
new Function("window", "crypto", lockJs)(stubWindow, webcrypto);
const sharedLock = stubWindow.CoopadLock;
assert.ok(sharedLock);
new Function("window", asciiJs)(stubWindow);
const ascii = stubWindow.CoopadAscii;
assert.ok(ascii);
new Function("window", diagramsJs)(stubWindow);
const diagHelpers = stubWindow.CoopadDiagrams;

// Extract pure crypto, diff, cursor, and 3-way merge functions from static/app.js.
const helpers = new Function(
  "crypto",
  "diagHelpers",
  "CoopadLock",
  `
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const { sanitizeDrawing } = diagHelpers;
  const {
    LOCK_KDF,
    LOCK_ITER,
    toB64Url,
    fromB64Url,
    randomB64Url,
    derivePassphraseKey,
    extractLockMeta,
  } = CoopadLock;
  let padIdBytes = null;
  let padIdLockBytes = null;
  let cryptoKey = null;
  let lockState = null;
  ${appJs.match(/function parsePadBody[\s\S]*?async function decryptPayload[\s\S]*?\n  \}/)[0]}
  ${appJs.match(/function diffBounds[\s\S]*?function adjustPos[\s\S]*?\n  \}/)[0]}
  ${appJs.match(/function shiftHighlights[\s\S]*?\n  \}/)[0]}
  ${appJs.match(/function mergeThreeWay[\s\S]*?\n  \}/)[0]}
  ${appJs.match(/function normalizedColSel[\s\S]*?function extractColumnText[\s\S]*?\n  \}/)[0]}
  return {
    setContext(id, key) { padIdBytes = enc.encode(id); padIdLockBytes = enc.encode(id + "|lock"); cryptoKey = key; lockState = null; },
    toB64Url, fromB64Url, randomB64Url,
    derivePassphraseKey, encryptPayload, decryptLockedEnvelope, decryptPayload,
    diffBounds, adjustPos, shiftHighlights, mergeThreeWay,
    applyColumnEdit, extractColumnText,
    ...diagHelpers
  };
  `
)(webcrypto, diagHelpers, sharedLock);

async function makeKey() {
  const raw = new Uint8Array(32);
  webcrypto.getRandomValues(raw);
  return webcrypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

// 1. Special characters round-trip through AES-256-GCM + versioned JSON envelope.
{
  const key = await makeKey();
  helpers.setContext("SpecialCharsPad00001", key);

  const tricky = [
    "Finnish: ÄäÖöÅå € § ½",
    "Emojis & ZWJ: 🚀🔥👨‍👩‍👧‍👦🏳️‍🌈👍🏽",
    "CJK & RTL: 日本語 한국어 العربية עברית",
    "Escapes: \"double\" 'single' `backtick` \\backslash\\ \t\r\n\0",
    "Injection: '; DROP TABLE pads; -- <script>alert(1)</script> ${1+1}",
  ].join("\n");

  const ct = await helpers.encryptPayload(tricky);
  const plain = (await helpers.decryptPayload(ct)).text;
  assert.equal(plain, tricky);

  // Wrong key must fail decryption.
  const wrongKey = await makeKey();
  helpers.setContext("SpecialCharsPad00001", wrongKey);
  await assert.rejects(() => helpers.decryptPayload(ct));

  // Wrong pad_id (AAD mismatch) must fail decryption.
  helpers.setContext("DifferentPadId000002", key);
  await assert.rejects(() => helpers.decryptPayload(ct));
}

// 2. Large text addition (150 KB) and complete deletion back to empty string.
{
  const key = await makeKey();
  helpers.setContext("LargeTextPad00000001", key);

  const huge = "ÄäÖö🚀 line of text 0123456789\n".repeat(4500);
  assert.ok(huge.length > 130_000);

  const ctHuge = await helpers.encryptPayload(huge);
  assert.equal((await helpers.decryptPayload(ctHuge)).text, huge);

  // Clear entire document to empty string.
  const ctEmpty = await helpers.encryptPayload("");
  assert.ok(ctEmpty.length >= 28);
  assert.equal((await helpers.decryptPayload(ctEmpty)).text, "");

  // Cursor adjustment on huge paste & huge delete.
  const [p1, s1] = helpers.diffBounds("", huge);
  assert.equal(helpers.adjustPos(0, p1, 0 - s1, huge.length - s1, huge.length), 0);
  const [p2, s2] = helpers.diffBounds(huge, "");
  assert.equal(helpers.adjustPos(50_000, p2, huge.length - s2, 0 - s2, -huge.length), 0);
}

// 3. 10 simulated users concurrently editing different lines of the same document.
{
  const baseLines = Array.from({ length: 10 }, (_, i) => `Line ${i}: initial`);
  let serverDoc = baseLines.join("\n");
  const baseSnapshot = serverDoc;

  // Each of 10 users edits their own line concurrently from the same base snapshot.
  const userEdits = Array.from({ length: 10 }, (_, i) => {
    const lines = [...baseLines];
    lines[i] = `Line ${i}: edited by user ${i} ✨`;
    return lines.join("\n");
  });

  for (const localEdit of userEdits) {
    serverDoc = helpers.mergeThreeWay(baseSnapshot, localEdit, serverDoc);
  }

  for (let i = 0; i < 10; i++) {
    assert.ok(
      serverDoc.includes(`Line ${i}: edited by user ${i} ✨`),
      `Missing edit from user ${i}`
    );
  }
}

// 4. Column selection: multi-line insert, delete, backspace, extract, and multi-line paste.
{
  const doc = "alpha\nbeta\ngamma";
  const sel = { anchorLine: 0, anchorCol: 0, focusLine: 2, focusCol: 0 };

  // Multi-caret typing at col 0 across all 3 lines.
  const r1 = helpers.applyColumnEdit(doc, sel, "insert", "- ");
  assert.equal(r1.value, "- alpha\n- beta\n- gamma");
  assert.equal(r1.sel.anchorCol, 2);

  // Extract rectangular block [0..2] across lines 0..2.
  const blockSel = { anchorLine: 0, anchorCol: 0, focusLine: 2, focusCol: 2 };
  assert.equal(helpers.extractColumnText(r1.value, blockSel), "- \n- \n- ");

  // Delete selected column block.
  const r2 = helpers.applyColumnEdit(r1.value, blockSel, "delete", "");
  assert.equal(r2.value, "alpha\nbeta\ngamma");

  // Multi-line column paste onto lines of varying length (pads short lines).
  const r3 = helpers.applyColumnEdit("a\nbb\nccc", { anchorLine: 0, anchorCol: 3, focusLine: 2, focusCol: 3 }, "insert", "1\n2\n3");
  assert.equal(r3.value, "a  1\nbb 2\nccc3");
}

// 5. Remote highlight span shifting across local edits & deletions.
{
  const spans = [{ start: 6, end: 11, remainingMs: 20000, fading: false }]; // "world" in "hello world"
  // Insert before highlight -> shifts right by 4.
  const s1 = helpers.shiftHighlights(spans, "hello world", "hey hello world");
  assert.deepEqual([s1[0].start, s1[0].end], [10, 15]);
  // Insert after highlight -> unchanged.
  const s2 = helpers.shiftHighlights(spans, "hello world", "hello world!!!");
  assert.deepEqual([s2[0].start, s2[0].end], [6, 11]);
  // Delete highlighted text -> span removed.
  const s3 = helpers.shiftHighlights(spans, "hello world", "hello ");
  assert.equal(s3.length, 0);
}

// 6. v2 E2EE envelope with vector strokes: empty v1 fallback, RDP simplification, path generation, sanitization, 3-way merge, and bounds.
{
  const key = await makeKey();
  helpers.setContext("VectorStrokePad00001", key);

  // Empty drawing uses compact body (36 bytes for empty text: 12B IV + 8B `{"b":""}` + 16B GCM tag).
  const ctEmpty = await helpers.encryptPayload("", { strokes: [] });
  assert.equal(ctEmpty.length, 36);
  assert.deepEqual(await helpers.decryptPayload(ctEmpty), {
    text: "",
    drawing: { strokes: [] },
  });

  // Straight collinear points simplify down to 2 endpoints.
  const linePts = [[0, 0], [10, 0], [20, 0], [30, 0], [40, 0]];
  assert.deepEqual(helpers.simplifyPoints(linePts, 1.5), [[0, 0], [40, 0]]);

  // Curved path retains key corner point.
  const cornerPts = [[0, 0], [20, 0], [40, 40]];
  assert.equal(helpers.simplifyPoints(cornerPts, 1.5).length, 3);

  // Path generation: straight line vs smoothed pen curve.
  assert.equal(helpers.strokePathD({ kind: "line", pts: [[10, 20], [50, 60]] }), "M10 20L50 60");
  const curveD = helpers.strokePathD({ kind: "pen", pts: [[0, 0], [10, 20], [30, 20], [40, 0]] });
  assert.ok(curveD.startsWith("M0 0Q10 20") && curveD.endsWith("L40 0"));

  // Sanitization validates colors, trims invalid strokes, ignores legacy nodes/edges, and clamps line/arrow to 2 endpoints.
  const rawStrokes = {
    nodes: [{ id: "legacy", kind: "box", x: 100, y: 100, label: "Old" }],
    strokes: [
      { id: "s1", kind: "pen", color: "default", pts: [[10.4, 20.6], [30, 40], [50, 35]] },
      { id: "s2", kind: "line", color: "red", pts: [[5, 5], [15, 15], [100, 100]] },
      { id: "s3", kind: "arrow", color: "unknown-color", pts: [[10, 10], [80, 20]] },
      { id: "s_bad", kind: "pen", color: "blue", pts: [[1, 1]] }, // too few points
    ],
  };

  const ct = await helpers.encryptPayload("Notes with sketches", rawStrokes);
  const dec = await helpers.decryptPayload(ct);
  assert.equal(dec.text, "Notes with sketches");
  assert.equal(dec.drawing.strokes.length, 3);
  assert.equal("nodes" in dec.drawing, false);
  assert.deepEqual(dec.drawing.strokes[0].pts[0], [10, 21]);
  assert.deepEqual(dec.drawing.strokes[1].pts, [[5, 5], [100, 100]]);
  assert.equal(dec.drawing.strokes[2].color, "default");

  // 3-way merge: local moves s1 while remote adds green stroke s4.
  const base = dec.drawing;
  const local = JSON.parse(JSON.stringify(base));
  local.strokes[0].pts = local.strokes[0].pts.map(([x, y]) => [x + 25, y + 10]);
  const remote = JSON.parse(JSON.stringify(base));
  remote.strokes.push({ id: "s4", kind: "pen", color: "green", pts: [[10, 10], [20, 30]] });
  const merged = helpers.mergeDrawingThreeWay(base, local, remote);
  assert.equal(merged.strokes.length, 4);
  assert.deepEqual(merged.strokes.find((s) => s.id === "s1").pts[0], [35, 31]);
  assert.equal(merged.strokes.find((s) => s.id === "s4").color, "green");

  // drawingBounds computes scroll canvas bounds with padding from strokes.
  const bounds = helpers.drawingBounds(merged);
  assert.ok(bounds.maxX >= 148 && bounds.maxY >= 196);
  assert.deepEqual(helpers.drawingBounds({ strokes: [] }), { maxX: 0, maxY: 0 });
}

// 7. Client-side drawing undo (add, move, delete) without disturbing other strokes.
{
  const s1 = { id: "s1", kind: "pen", color: "default", pts: [[10, 10], [30, 30]] };
  const s2 = { id: "s2", kind: "line", color: "red", pts: [[20, 20], [80, 40]] };
  const peerStroke = { id: "peer1", kind: "arrow", color: "blue", pts: [[5, 5], [50, 50]] };
  const dr = { strokes: [s1, peerStroke] };

  // Undo add removes only the added stroke and keeps peerStroke.
  dr.strokes.push(s2);
  assert.equal(helpers.applyUndoEntry(dr, { kind: "add", id: "s2" }), true);
  assert.deepEqual(dr.strokes.map((s) => s.id), ["s1", "peer1"]);
  // Undoing an already-removed stroke returns false (no-op).
  assert.equal(helpers.applyUndoEntry(dr, { kind: "add", id: "s2" }), false);

  // Undo move restores original points without touching peerStroke.
  dr.strokes[0].pts = [[110, 110], [130, 130]];
  assert.equal(helpers.applyUndoEntry(dr, { kind: "move", id: "s1", origPts: [[10, 10], [30, 30]] }), true);
  assert.deepEqual(dr.strokes[0].pts, [[10, 10], [30, 30]]);
  assert.equal(helpers.applyUndoEntry(dr, { kind: "move", id: "missing", origPts: [[0, 0], [1, 1]] }), false);

  // Undo delete restores grouped erased strokes without duplicating existing ones.
  dr.strokes = [peerStroke];
  assert.equal(helpers.applyUndoEntry(dr, { kind: "delete", strokes: [s1, s2] }), true);
  assert.deepEqual(dr.strokes.map((s) => s.id), ["peer1", "s1", "s2"]);
  assert.equal(helpers.applyUndoEntry(dr, { kind: "delete", strokes: [s1, s2] }), false);
}

// 8. UTF-16 emoji surrogate pairs never split mid-pair during diffing, highlights, or 3-way merge.
{
  // 🚀 (\uD83D\uDE80) and 🔥 (\uD83D\uDD25) share high surrogate \uD83D.
  const [pre1, suf1] = helpers.diffBounds("🚀", "🔥");
  assert.equal(pre1, 0);
  assert.equal(suf1, 0);

  // 😀 (\uD83D\uDE00) and 🪀 (\uD83E\uDE00) share low surrogate \uDE00.
  const [pre2, suf2] = helpers.diffBounds("😀", "🪀");
  assert.equal(pre2, 0);
  assert.equal(suf2, 0);

  // Concurrent replacement of 😀 -> 😁 (\uD83D\uDE01) vs 😀 -> 🪀 (\uD83E\uDE00)
  // must resolve cleanly to remote ("🪀") instead of splicing half-surrogates (\uD83E\uDE01).
  const merged = helpers.mergeThreeWay("😀", "😁", "🪀");
  assert.equal(merged, "🪀");
}

// 9. Passphrase-locked envelope (PBKDF2-SHA-256 + nested AES-256-GCM): round-trip, wrong passphrase, wrong URL key, and drawings.
{
  const urlKey = await makeKey();
  helpers.setContext("LockedPadTest0000001", urlKey);

  const salt = new Uint8Array(16);
  webcrypto.getRandomValues(salt);
  const saltB64 = helpers.toB64Url(salt);
  const pass = "purple cat eating soup";
  assert.ok(pass.length >= 20);

  // Use 100k iterations in test for speed while still validating the lock bounds check (>= 100k).
  const lockKey = await helpers.derivePassphraseKey(pass, salt, 100000);
  const lockObj = { key: lockKey, saltB64, iter: 100000 };
  const sampleDrawing = { strokes: [{ id: "s1", kind: "line", color: "blue", pts: [[10, 10], [50, 50]] }] };

  const ct = await helpers.encryptPayload("Top secret note 🔐", sampleDrawing, lockObj);

  // Opening with only the URL key (no passphrase) returns lockedEnvelope without leaking plaintext.
  const withoutPass = await helpers.decryptPayload(ct, null);
  assert.ok(withoutPass.lockedEnvelope);
  assert.equal(withoutPass.lockedEnvelope.kdf, "pbkdf2-sha256");
  assert.equal("text" in withoutPass, false);

  // Unlocking with the correct passphrase decrypts both text and drawings.
  const unlocked = await helpers.decryptLockedEnvelope(withoutPass.lockedEnvelope, lockKey);
  assert.equal(unlocked.text, "Top secret note 🔐");
  assert.equal(unlocked.drawing.strokes.length, 1);

  // Direct decryptPayload with matching activeLock succeeds seamlessly.
  const direct = await helpers.decryptPayload(ct, lockObj);
  assert.equal(direct.text, "Top secret note 🔐");
  assert.ok(direct.lockMeta);

  // Wrong passphrase fails inner GCM authentication.
  const wrongPassKey = await helpers.derivePassphraseKey("wrong horse battery staple in finland", salt, 100000);
  await assert.rejects(() => helpers.decryptLockedEnvelope(withoutPass.lockedEnvelope, wrongPassKey));

  // Wrong URL key fails outer GCM authentication.
  const wrongUrlKey = await makeKey();
  helpers.setContext("LockedPadTest0000001", wrongUrlKey);
  await assert.rejects(() => helpers.decryptPayload(ct, lockObj));
}

// 10. Pile URL parsing, E2EE round-trip, and 3-way conflict merge.
{
  const pileScope = { CoopadLock: sharedLock };
  new Function("globalThis", "crypto", pileJs)(pileScope, webcrypto);
  const pile = pileScope.CoopadPile;
  assert.ok(pile);

  const keyBytesA = new Uint8Array(32).fill(1);
  const keyBytesB = new Uint8Array(32).fill(2);
  const keyA = helpers.toB64Url(keyBytesA);
  const keyB = helpers.toB64Url(keyBytesB);

  assert.deepEqual(
    pile.parseCoopadUrl(`https://coopad.net/PadOne1234567890#${keyA}`),
    { id: "PadOne1234567890", k: keyA }
  );
  assert.deepEqual(
    pile.parseCoopadUrl(`/PadTwo1234567890#${keyB}`),
    { id: "PadTwo1234567890", k: keyB }
  );
  assert.equal(pile.parseCoopadUrl("https://coopad.net/PadOne1234567890"), null);
  assert.equal(pile.parseCoopadUrl("/short#" + keyA), null);
  assert.equal(pile.parseCoopadUrl("/PadOne1234567890#notakey"), null);

  const pileKey = await makeKey();
  const samplePile = {
    pads: [
      { id: "PadOne1234567890", k: keyA, t: "" },
      { id: "PadTwo1234567890", k: keyB, t: "Design notes" },
    ],
  };
  const ct = await pile.encryptPilePayload(samplePile, pileKey, "PileId1234567890");
  const decPile = await pile.decryptPilePayload(ct, pileKey, "PileId1234567890");
  assert.deepEqual(decPile, samplePile);

  // Wrong pileId AAD or wrong key must fail authentication.
  const wrongPileKey = await makeKey();
  await assert.rejects(() => pile.decryptPilePayload(ct, pileKey, "OtherPile1234567"));
  await assert.rejects(() => pile.decryptPilePayload(ct, wrongPileKey, "PileId1234567890"));

  // 3-way merge: concurrent add + rename + delete.
  const base = {
    pads: [
      { id: "PadOne1234567890", k: keyA, t: "Old" },
      { id: "PadTwo1234567890", k: keyB, t: "Keep" },
    ],
  };
  const local = {
    pads: [
      { id: "PadTwo1234567890", k: keyB, t: "Renamed locally" },
      { id: "PadThree12345678", k: keyA, t: "" },
    ],
  };
  const remote = {
    pads: [
      { id: "PadOne1234567890", k: keyA, t: "Old" },
      { id: "PadTwo1234567890", k: keyB, t: "Keep" },
      { id: "PadFour123456789", k: keyB, t: "Added remotely" },
    ],
  };
  const merged = pile.mergePileThreeWay(base, local, remote);
  assert.deepEqual(merged.pads, [
    { id: "PadTwo1234567890", k: keyB, t: "Renamed locally" },
    { id: "PadFour123456789", k: keyB, t: "Added remotely" },
    { id: "PadThree12345678", k: keyA, t: "" },
  ]);

  // Pad title length capped at 50 characters.
  const longTitle = "a".repeat(80);
  const sanitized = pile.sanitizePile({
    pads: [{ id: "PadOne1234567890", k: keyA, t: longTitle }],
  });
  assert.equal(sanitized.pads[0].t.length, 50);

  // Drag reorder helper.
  const list3 = [
    { id: "PadOne1234567890", k: keyA, t: "Alpha notes" },
    { id: "PadTwo1234567890", k: keyB, t: "Beta tasks" },
    { id: "PadThree12345678", k: keyA, t: "" },
  ];
  assert.deepEqual(
    pile.reorderPads(list3, "PadThree12345678", "PadOne1234567890", false).map((p) => p.id),
    ["PadThree12345678", "PadOne1234567890", "PadTwo1234567890"]
  );
  assert.deepEqual(
    pile.reorderPads(list3, "PadOne1234567890", "PadTwo1234567890", true).map((p) => p.id),
    ["PadTwo1234567890", "PadOne1234567890", "PadThree12345678"]
  );
  assert.equal(pile.reorderPads(list3, "PadOne1234567890", "PadTwo1234567890", false), null);

  // 3-way merge preserves local reorder when remote only renames or adds.
  const baseOrder = { pads: list3 };
  const localReordered = { pads: [list3[2], list3[0], list3[1]] };
  const remoteRenamed = {
    pads: [
      { id: "PadOne1234567890", k: keyA, t: "Alpha updated" },
      list3[1],
      list3[2],
      { id: "PadFour123456789", k: keyB, t: "New" },
    ],
  };
  const mergedOrder = pile.mergePileThreeWay(baseOrder, localReordered, remoteRenamed);
  assert.deepEqual(
    mergedOrder.pads.map((p) => [p.id, p.t]),
    [
      ["PadThree12345678", ""],
      ["PadOne1234567890", "Alpha updated"],
      ["PadTwo1234567890", "Beta tasks"],
      ["PadFour123456789", "New"],
    ]
  );

  // Passphrase-locked pile envelope (PBKDF2-SHA-256 + nested AES-256-GCM).
  const pileSalt = new Uint8Array(16);
  webcrypto.getRandomValues(pileSalt);
  const pileSaltB64 = helpers.toB64Url(pileSalt);
  const pilePassKey = await pile.derivePassphraseKey("correct horse battery staple pile", pileSalt, 100000);
  const pileLockObj = { key: pilePassKey, saltB64: pileSaltB64, iter: 100000 };
  const lockedPileCt = await pile.encryptPilePayload(samplePile, pileKey, "PileId1234567890", pileLockObj);

  // Without passphrase, decryptPilePayload returns lockedEnvelope without leaking pads.
  const lockedView = await pile.decryptPilePayload(lockedPileCt, pileKey, "PileId1234567890", null);
  assert.ok(lockedView.lockedEnvelope);
  assert.equal(lockedView.lockedEnvelope.kdf, "pbkdf2-sha256");
  assert.equal("pads" in lockedView, false);

  // Unlocking with correct passphrase decrypts pads.
  const unlockedPile = await pile.decryptLockedPileEnvelope(lockedView.lockedEnvelope, pilePassKey, "PileId1234567890");
  assert.deepEqual(unlockedPile, samplePile);

  // Direct decrypt with activeLock succeeds.
  const directPile = await pile.decryptPilePayload(lockedPileCt, pileKey, "PileId1234567890", pileLockObj);
  assert.deepEqual(directPile.pads, samplePile.pads);
  assert.ok(directPile.lockMeta);

  // Wrong passphrase or wrong pileId AAD fails inner GCM authentication.
  const wrongPilePassKey = await pile.derivePassphraseKey("wrong passphrase for locked pile!!", pileSalt, 100000);
  await assert.rejects(() =>
    pile.decryptLockedPileEnvelope(lockedView.lockedEnvelope, wrongPilePassKey, "PileId1234567890")
  );
  await assert.rejects(() =>
    pile.decryptLockedPileEnvelope(lockedView.lockedEnvelope, pilePassKey, "OtherPile1234567")
  );

  // Two-box pile encryption: read-only pile link drops all pad write keys and legacy keys.
  const pileSeedRaw = new Uint8Array(32);
  webcrypto.getRandomValues(pileSeedRaw);
  const pileEditUrlKey = "e." + helpers.toB64Url(pileSeedRaw);
  const pileEditDerived = await pile.derivePileKeys(pileEditUrlKey);
  assert.equal(pileEditDerived.readOnly, false);
  assert.equal(pileEditDerived.canShareReadOnly, true);
  assert.equal(pileEditDerived.writeToken.length, 32);

  const pileRoUrlKey = "r." + pileEditDerived.readKeyB64;
  const pileRoDerived = await pile.derivePileKeys(pileRoUrlKey);
  assert.equal(pileRoDerived.readOnly, true);
  assert.equal(pileRoDerived.canShareReadOnly, false);
  assert.equal(pileRoDerived.editKey, null);
  assert.equal(pileRoDerived.writeToken, null);

  const newPadEditKey = "e." + keyA;
  const newPadRoKey = await pile.derivePadReadKeyB64(newPadEditKey);
  assert.ok(newPadRoKey.startsWith("r."));
  assert.notEqual(newPadRoKey.slice(2), keyA);
  assert.deepEqual(
    pile.parseCoopadUrl(`https://coopad.net/PadOne1234567890#${newPadEditKey}`),
    { id: "PadOne1234567890", k: newPadEditKey }
  );
  assert.deepEqual(
    pile.parseCoopadUrl(`https://coopad.net/PadOne1234567890#${newPadRoKey}`),
    { id: "PadOne1234567890", k: newPadRoKey }
  );

  const v2Pile = {
    pads: [
      { id: "PadOne1234567890", k: newPadEditKey, t: "Editable pad" },
      { id: "PadTwo1234567890", k: newPadRoKey, t: "Already RO pad" },
      { id: "PadThree12345678", k: keyB, t: "Legacy pad" },
    ],
  };
  const v2Ct = await pile.encryptPilePayload(
    v2Pile,
    pileEditDerived.readKey,
    "PileV2Id12345678",
    null,
    pileEditDerived.editKey
  );

  // Editor decrypts both boxes and recovers all 3 pads with edit keys intact.
  const editorDec = await pile.decryptPilePayload(
    v2Ct,
    pileEditDerived.readKey,
    "PileV2Id12345678",
    null,
    pileEditDerived.editKey
  );
  assert.deepEqual(editorDec.pads, v2Pile.pads);

  // Read-only viewer decrypts only outer View box: pad write keys and legacy pad are dropped.
  const roDec = await pile.decryptPilePayload(
    v2Ct,
    pileRoDerived.readKey,
    "PileV2Id12345678",
    null,
    pileRoDerived.editKey
  );
  assert.deepEqual(roDec.pads, [
    { id: "PadOne1234567890", k: newPadRoKey, t: "Editable pad" },
    { id: "PadTwo1234567890", k: newPadRoKey, t: "Already RO pad" },
  ]);
  for (const p of roDec.pads) {
    assert.ok(p.k.startsWith("r."), "read-only pile must only expose r. keys");
  }
}

// 11. Remembered drawing tool never blocks text selection on read-only pads/piles, and restores when returning to editable pads.
{
  const storage = new Map([
    ["coopad-draw-open", "on"],
    ["coopad-draw-tool", "pen"],
    ["coopad-draw-color", "blue"],
  ]);
  const makeClassList = () => {
    const set = new Set();
    return {
      add: (...cls) => cls.forEach((c) => set.add(c)),
      remove: (...cls) => cls.forEach((c) => set.delete(c)),
      toggle: (c, force) => {
        const on = force === undefined ? !set.has(c) : Boolean(force);
        if (on) set.add(c);
        else set.delete(c);
        return on;
      },
      contains: (c) => set.has(c),
    };
  };
  const makeEl = (tag = "div") => ({
    tagName: tag.toUpperCase(),
    style: {},
    dataset: {},
    attributes: new Map(),
    children: [],
    firstChild: null,
    classList: makeClassList(),
    set textContent(v) {
      if (v === "") {
        this.children.length = 0;
        this.firstChild = null;
      }
    },
    appendChild(ch) {
      this.children.push(ch);
      this.firstChild = this.children[0] || null;
      return ch;
    },
    removeChild(ch) {
      const idx = this.children.indexOf(ch);
      if (idx >= 0) this.children.splice(idx, 1);
      this.firstChild = this.children[0] || null;
      return ch;
    },
    setAttribute(k, v) { this.attributes.set(k, String(v)); },
    addEventListener() {},
    contains() { return false; },
    blur() {},
  });

  const domWin = {
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
    },
    document: {
      createElement: (tag) => makeEl(tag),
      createElementNS: (_ns, tag) => makeEl(tag),
    },
    addEventListener() {},
  };
  const runDiagrams = new Function("window", "localStorage", "document", diagramsJs);
  runDiagrams(domWin, domWin.localStorage, domWin.document);

  let blocked = false;
  const drawSvg = makeEl("svg");
  const drawWorld = makeEl("g");
  const drawBar = makeEl("div");
  const drawToolsEl = makeEl("span");
  const drawBtn = makeEl("button");

  const ctrl = domWin.CoopadDiagrams.createDiagramController({
    stage: makeEl("div"),
    docSurface: makeEl("div"),
    editor: makeEl("textarea"),
    drawSvg,
    drawWorld,
    drawBar,
    drawToolsEl,
    drawBtn,
    randomId: (p) => p + "_1",
    isLocked: () => blocked,
    getDrawing: () => ({ strokes: [] }),
    onMutated: () => {},
    onLayoutChange: () => {},
  });

  // Editable pad: remembered pen tool activates placing/crosshair on drawSvg.
  assert.equal(drawSvg.classList.contains("placing"), true);
  assert.equal(drawSvg.classList.contains("tool-draw"), true);
  assert.equal(drawSvg.classList.contains("draw-open"), true);

  // Switch to read-only pad/pile: drawSvg must release pointer-events/cursor classes WITHOUT wiping saved tool.
  blocked = true;
  ctrl.resetSession();
  assert.equal(drawSvg.classList.contains("placing"), false);
  assert.equal(drawSvg.classList.contains("tool-draw"), false);
  assert.equal(drawSvg.classList.contains("draw-open"), false);
  assert.equal(storage.get("coopad-draw-open"), "on");
  assert.equal(storage.get("coopad-draw-tool"), "pen");

  // Pressing Escape on read-only pad must not wipe saved drawing tool either.
  assert.equal(ctrl.handleKeydown({ key: "Escape", ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }), false);
  assert.equal(storage.get("coopad-draw-open"), "on");
  assert.equal(storage.get("coopad-draw-tool"), "pen");

  // Switching back to an editable pad restores the remembered drawing tool automatically.
  blocked = false;
  ctrl.resetSession();
  assert.equal(drawSvg.classList.contains("placing"), true);
  assert.equal(drawSvg.classList.contains("tool-draw"), true);
  assert.equal(drawSvg.classList.contains("draw-open"), true);
}

// 12. CoopadAscii grid helpers, selective trailing-space trimming, and UTF-16 surrogate-pair safety.
{
  // CRLF normalization & grid round-trip.
  const crlfGrid = ascii.textToGrid("alpha\r\nbeta\r\n");
  assert.deepEqual(crlfGrid, [
    ["a", "l", "p", "h", "a"],
    ["b", "e", "t", "a"],
    [],
  ]);
  assert.equal(ascii.gridToText(crlfGrid), "alpha\nbeta\n");

  // Selective trailing-space trimming: untouched rows keep trailing spaces, touched rows are trimmed.
  const spacedGrid = ascii.textToGrid("keep   \ntrim   \nuntouched  ");
  assert.equal(ascii.gridToText(spacedGrid), "keep   \ntrim   \nuntouched  ");
  assert.equal(ascii.gridToText(spacedGrid, new Set([1])), "keep   \ntrim\nuntouched  ");
  assert.equal(ascii.gridToText(spacedGrid, [1]), "keep   \ntrim\nuntouched  ");
  assert.equal(ascii.gridToText(spacedGrid, "all"), "keep\ntrim\nuntouched");

  // Code-point length and UTF-16 <-> code-point column mapping with surrogate pairs & Finnish letters.
  const mixed = "a🚀bÄäÖö";
  assert.equal(ascii.codePointLength("ÄäÖö"), 4);
  assert.equal(ascii.codePointLength(mixed), 7);
  assert.equal(mixed.length, 8); // 🚀 occupies 2 UTF-16 code units
  assert.deepEqual(ascii.textToGrid(mixed), [["a", "🚀", "b", "Ä", "ä", "Ö", "ö"]]);

  assert.equal(ascii.codePointColToUtf16(mixed, 0), 0);
  assert.equal(ascii.codePointColToUtf16(mixed, 1), 1);
  assert.equal(ascii.codePointColToUtf16(mixed, 2), 3);
  assert.equal(ascii.codePointColToUtf16(mixed, 3), 4);
  assert.equal(ascii.codePointColToUtf16(mixed, 7), 8);
  assert.equal(ascii.codePointColToUtf16(mixed, 99), 8);
  assert.equal(ascii.codePointColToUtf16(mixed, -5), 0);

  assert.equal(ascii.utf16ToCodePointCol(mixed, 0), 0);
  assert.equal(ascii.utf16ToCodePointCol(mixed, 1), 1);
  // Mid-surrogate UTF-16 index (2, inside 🚀) must not split or jump past the emoji.
  assert.equal(ascii.utf16ToCodePointCol(mixed, 2), 1);
  assert.equal(ascii.utf16ToCodePointCol(mixed, 3), 2);
  assert.equal(ascii.utf16ToCodePointCol(mixed, 4), 3);
  assert.equal(ascii.utf16ToCodePointCol(mixed, 8), 7);

  // ZWJ emoji sequence round-trips cleanly across every code-point boundary.
  const zwjLine = "x👨‍👩‍👧‍👦y";
  const zwjLen = ascii.codePointLength(zwjLine);
  assert.equal(zwjLen, Array.from(zwjLine).length);
  assert.equal(zwjLen, 9); // x + 7 code points in ZWJ family + y
  for (let col = 0; col <= zwjLen; col++) {
    const u16 = ascii.codePointColToUtf16(zwjLine, col);
    assert.equal(ascii.utf16ToCodePointCol(zwjLine, u16), col);
  }
}

// 13. CoopadAscii drawBox in Unicode & Classic ASCII + 4-bit junction merging.
{
  // Basic Unicode and Classic ASCII boxes (including reversed drag coordinates).
  const uniBox = ascii.drawBox("", 0, 0, 2, 3, "unicode");
  assert.equal(uniBox, "┌──┐\n│  │\n└──┘");
  assert.equal(ascii.drawBox("", 2, 3, 0, 0, "unicode"), uniBox);
  assert.equal(ascii.drawBox("", 0, 0, 1, 1, "unicode"), "┌┐\n└┘");

  const asciiBox = ascii.drawBox("", 0, 0, 2, 3, "ascii");
  assert.equal(asciiBox, "+--+\n|  |\n+--+");
  assert.equal(ascii.drawBox("", 0, 0, 2, 3, { style: "ascii" }), asciiBox);

  // Degenerate < 2x2 drags are safe no-ops.
  assert.equal(ascii.drawBox("keep  ", 0, 0, 0, 5, "unicode"), "keep  ");
  assert.equal(ascii.drawBox("keep  ", 0, 2, 4, 2, "ascii"), "keep  ");
  assert.equal(ascii.drawBox("a\r\nb", 1, 1, 1, 1, "unicode"), "a\nb");

  // Boxing around existing interior label text preserves the label without erasing it.
  const labeledUni = ascii.drawBox("\n  Server", 0, 0, 2, 9, "unicode");
  assert.equal(
    labeledUni,
    [
      "┌────────┐",
      "│ Server │",
      "└────────┘",
    ].join("\n")
  );
  const labeledAscii = ascii.drawBox("\n  Server", 0, 0, 2, 9, "ascii");
  assert.equal(
    labeledAscii,
    [
      "+--------+",
      "| Server |",
      "+--------+",
    ].join("\n")
  );

  // Shared-wall and overlapping boxes merge cleanly into ┬, ┴, ├, ┤, ┼ (Unicode).
  let gridUni = ascii.drawBox("", 0, 0, 2, 3, "unicode");
  gridUni = ascii.drawBox(gridUni, 0, 3, 2, 6, "unicode");
  assert.equal(
    gridUni,
    [
      "┌──┬──┐",
      "│  │  │",
      "└──┴──┘",
    ].join("\n")
  );

  gridUni = ascii.drawBox(gridUni, 2, 0, 4, 3, "unicode");
  gridUni = ascii.drawBox(gridUni, 2, 3, 4, 6, "unicode");
  assert.equal(
    gridUni,
    [
      "┌──┬──┐",
      "│  │  │",
      "├──┼──┤",
      "│  │  │",
      "└──┴──┘",
    ].join("\n")
  );

  // Staggered overlapping Unicode boxes create true ┼ crossings.
  let overlapUni = ascii.drawBox("", 0, 0, 3, 4, "unicode");
  overlapUni = ascii.drawBox(overlapUni, 1, 2, 4, 6, "unicode");
  assert.equal(
    overlapUni,
    [
      "┌───┐",
      "│ ┌─┼─┐",
      "│ │ │ │",
      "└─┼─┘ │",
      "  └───┘",
    ].join("\n")
  );

  // Shared-wall and overlapping Classic ASCII boxes merge cleanly into '+'.
  let gridAscii = ascii.drawBox("", 0, 0, 2, 3, "ascii");
  gridAscii = ascii.drawBox(gridAscii, 0, 3, 2, 6, "ascii");
  gridAscii = ascii.drawBox(gridAscii, 2, 0, 4, 3, "ascii");
  gridAscii = ascii.drawBox(gridAscii, 2, 3, 4, 6, "ascii");
  assert.equal(
    gridAscii,
    [
      "+--+--+",
      "|  |  |",
      "+--+--+",
      "|  |  |",
      "+--+--+",
    ].join("\n")
  );
}

// 14. CoopadAscii drawLine & drawArrow: Straight/L-shaped Elbow and Smart Box-Wall Stop.
{
  // Degenerate zero-length drag is a no-op.
  assert.equal(ascii.drawLine("abc", 1, 1, 1, 1, "unicode"), "abc");
  assert.equal(ascii.drawArrow("abc", 1, 1, 1, 1, "ascii"), "abc");

  // Straight horizontal & vertical lines + orthogonal crossing merging into ┼ / +.
  let crossUni = ascii.drawLine("", 1, 0, 1, 4, "unicode");
  assert.equal(crossUni, "\n─────");
  crossUni = ascii.drawLine(crossUni, 0, 2, 2, 2, "unicode");
  assert.equal(crossUni, "  │\n──┼──\n  │");

  let crossAscii = ascii.drawLine("", 1, 0, 1, 4, "ascii");
  assert.equal(crossAscii, "\n-----");
  crossAscii = ascii.drawLine(crossAscii, 0, 2, 2, 2, "ascii");
  assert.equal(crossAscii, "  |\n--+--\n  |");

  // L-shaped orthogonal elbow lines & arrows (no 45° diagonals).
  assert.equal(
    ascii.drawLine("", 0, 0, 2, 3, "unicode"),
    "───┐\n   │\n   │"
  );
  assert.equal(
    ascii.drawLine("", 0, 0, 3, 2, "unicode"),
    "│\n│\n│\n└──"
  );
  assert.equal(
    ascii.drawLine("", 0, 3, 2, 0, "ascii"),
    "+---\n|\n|"
  );
  assert.equal(
    ascii.drawArrow("", 0, 0, 2, 3, "unicode"),
    "───┐\n   │\n   ▼"
  );
  assert.equal(
    ascii.drawArrow("", 0, 0, 3, 2, "unicode"),
    "│\n│\n│\n└─►"
  );
  assert.equal(
    ascii.drawArrow("", 0, 2, 3, 0, "ascii"),
    "  |\n  |\n  |\n<-+"
  );
  // Locked elbow orientation lets the second leg extend longer than the first without flipping.
  assert.equal(
    ascii.drawLine("", 0, 0, 4, 2, { style: "ascii", elbow: "hv" }),
    "--+\n  |\n  |\n  |\n  |"
  );
  assert.equal(
    ascii.drawArrow("", 0, 0, 2, 5, { style: "ascii", elbow: "vh" }),
    "|\n|\n+---->"
  );

  // Cardinal straight arrows in Unicode and Classic ASCII.
  assert.equal(ascii.drawArrow("", 0, 0, 0, 3, "unicode"), "───►");
  assert.equal(ascii.drawArrow("", 0, 3, 0, 0, "unicode"), "◄───");
  assert.equal(ascii.drawArrow("", 0, 0, 2, 0, "unicode"), "│\n│\n▼");
  assert.equal(ascii.drawArrow("", 2, 0, 0, 0, "unicode"), "▲\n│\n│");

  assert.equal(ascii.drawArrow("", 0, 0, 0, 3, "ascii"), "--->");
  assert.equal(ascii.drawArrow("", 0, 3, 0, 0, "ascii"), "<---");
  assert.equal(ascii.drawArrow("", 0, 0, 2, 0, "ascii"), "|\n|\nv");
  assert.equal(ascii.drawArrow("", 2, 0, 0, 0, "ascii"), "^\n|\n|");

  // Smart box-wall stop: horizontal arrows stop one cell before │ / | walls.
  const rightBoxUni = ascii.drawBox("", 0, 4, 2, 7, "unicode");
  const hitLeftWall = ascii.drawArrow(rightBoxUni, 1, 0, 1, 4, "unicode");
  assert.equal(
    hitLeftWall,
    [
      "    ┌──┐",
      "───►│  │",
      "    └──┘",
    ].join("\n")
  );
  const hitRightWall = ascii.drawArrow(rightBoxUni, 1, 10, 1, 7, "unicode");
  assert.equal(
    hitRightWall,
    [
      "    ┌──┐",
      "    │  │◄──",
      "    └──┘",
    ].join("\n")
  );

  const rightBoxAscii = ascii.drawBox("", 0, 4, 2, 7, "ascii");
  const hitAsciiWall = ascii.drawArrow(rightBoxAscii, 1, 0, 1, 4, "ascii");
  assert.equal(
    hitAsciiWall,
    [
      "    +--+",
      "--->|  |",
      "    +--+",
    ].join("\n")
  );

  // Smart box-wall stop: vertical arrows stop one cell before ─ walls.
  const lowerBoxUni = ascii.drawBox("", 3, 0, 5, 4, "unicode");
  const hitTopWall = ascii.drawArrow(lowerBoxUni, 0, 2, 3, 2, "unicode");
  assert.equal(
    hitTopWall,
    [
      "  │",
      "  │",
      "  ▼",
      "┌───┐",
      "│   │",
      "└───┘",
    ].join("\n")
  );
  const hitBottomWall = ascii.drawArrow(lowerBoxUni, 7, 2, 5, 2, "unicode");
  assert.equal(
    hitBottomWall,
    [
      "",
      "",
      "",
      "┌───┐",
      "│   │",
      "└───┘",
      "  ▲",
      "  │",
    ].join("\n")
  );
  // Drawing a box, line, or arrow over written text shifts colliding text right instead of overwriting it.
  assert.equal(
    ascii.drawBox("Hello world", 0, 0, 2, 5, "unicode"),
    [
      "┌────┐Hello world",
      "│    │",
      "└────┘",
    ].join("\n")
  );
  assert.equal(
    ascii.drawBox("\nServer", 0, 0, 2, 7, "unicode"),
    [
      "┌──────┐",
      "│Server│",
      "└──────┘",
    ].join("\n")
  );
  assert.equal(ascii.drawLine("Hello", 0, 0, 0, 3, "unicode"), "────Hello");
  assert.equal(ascii.drawArrow("Hello", 0, 0, 0, 3, "unicode"), "───►Hello");
  assert.equal(ascii.drawArrow("Hello\nWorld", 0, 0, 1, 0, "unicode"), "│Hello\n▼World");
  assert.equal(ascii.drawLine("Hello\nWorld", 0, 0, 1, 2, "unicode"), "──┐Hello\nWo│rld");
  // Existing diagram to the right stays aligned when a space buffer can absorb the shift.
  assert.equal(
    ascii.drawLine("Hello   ┌──┐", 0, 0, 1, 0, "unicode"),
    "│Hello  ┌──┐\n│"
  );
}

// 15. CoopadAscii 2D Rectangular Area: liftArea, moveArea (clamp, expand, transparent glide, cleanup), clearArea.
{
  // Degenerate zero-width rect returns null from liftArea.
  assert.equal(ascii.liftArea("hello", { top: 0, bottom: 0, left: 2, right: 2 }), null);

  // Lift a drawn box with an interior label and move it down & right beyond existing bounds.
  const boxWithLabel = ascii.drawBox("\n  Hi", 0, 0, 2, 5, "unicode");
  assert.equal(boxWithLabel, "┌────┐\n│ Hi │\n└────┘");

  const lifted = ascii.liftArea(boxWithLabel, { top: 0, bottom: 2, left: 0, right: 6 });
  assert.ok(lifted);
  assert.equal(lifted.width, 6);
  assert.equal(lifted.height, 3);

  const expanded = ascii.moveArea(lifted, 3, 5);
  assert.deepEqual(expanded.rect, { top: 3, bottom: 5, left: 5, right: 11 });
  assert.equal(expanded.dRow, 3);
  assert.equal(expanded.dCol, 5);
  assert.equal(
    expanded.text,
    [
      "",
      "",
      "",
      "     ┌────┐",
      "     │ Hi │",
      "     └────┘",
    ].join("\n")
  );

  // Clamping at top >= 0, left >= 0 when dRow / dCol are large negative values.
  const liftedOffset = ascii.liftArea(expanded.text, expanded.rect);
  const clamped = ascii.moveArea(liftedOffset, -100, -50);
  assert.equal(clamped.dRow, -3);
  assert.equal(clamped.dCol, -5);
  assert.deepEqual(clamped.rect, { top: 0, bottom: 2, left: 0, right: 6 });
  assert.equal(clamped.text, "┌────┐\n│ Hi │\n└────┘\n\n\n");

  // Transparent-space gliding: moving a lifted box over a horizontal line preserves the line through interior spaces,
  // and moving further down leaves the crossed line 100% intact.
  const scene = [
    "┌────┐",
    "│    │",
    "└────┘",
    "",
    "──────────",
  ].join("\n");
  const liftedGlide = ascii.liftArea(scene, { top: 0, bottom: 2, left: 0, right: 6 });

  const overLine = ascii.moveArea(liftedGlide, 3, 2);
  assert.equal(
    overLine.text,
    [
      "",
      "",
      "",
      "  ┌────┐",
      "──│────│──",
      "  └────┘",
    ].join("\n")
  );

  const pastLine = ascii.moveArea(liftedGlide, 6, 2);
  assert.equal(
    pastLine.text,
    [
      "",
      "",
      "",
      "",
      "──────────",
      "",
      "  ┌────┐",
      "  │    │",
      "  └────┘",
    ].join("\n")
  );

  // clearArea preserves right-side alignment when text exists to the right, and trims trailing spaces otherwise.
  assert.equal(
    ascii.clearArea("┌──┐   KeepAligned", { top: 0, bottom: 0, left: 0, right: 4 }),
    "       KeepAligned"
  );
  assert.equal(
    ascii.clearArea("┌──┐\n│  │   Keep\n└──┘", { top: 0, bottom: 2, left: 0, right: 4 }),
    "\n       Keep\n"
  );
  assert.equal(
    ascii.clearArea("┌──┐\n│  │\n└──┘", { top: 0, bottom: 2, left: 0, right: 4 }),
    "\n\n"
  );
}

// 16. Controller, dual-pill UI, read-only safety, legacy SVG stroke compatibility, and unified SVG + ASCII undo.
{
  // Legacy saved SVG line and arrow strokes still sanitize, compute paths, move, and undo via applyUndoEntry.
  const legacyDr = helpers.sanitizeDrawing({
    strokes: [
      { id: "leg_line", kind: "line", color: "red", pts: [[10, 20], [45, 55], [90, 100]] },
      { id: "leg_arrow", kind: "arrow", color: "blue", pts: [[15, 25], [85, 95]] },
    ],
  });
  assert.equal(legacyDr.strokes.length, 2);
  assert.equal(legacyDr.strokes[0].kind, "line");
  assert.deepEqual(legacyDr.strokes[0].pts, [[10, 20], [90, 100]]);
  assert.equal(legacyDr.strokes[1].kind, "arrow");
  assert.equal(helpers.strokePathD(legacyDr.strokes[0]), "M10 20L90 100");
  assert.equal(helpers.strokePathD(legacyDr.strokes[1]), "M15 25L85 95");

  // Move and undo both legacy stroke kinds cleanly.
  legacyDr.strokes[0].pts = [[30, 40], [110, 120]];
  legacyDr.strokes[1].pts = [[35, 45], [105, 115]];
  assert.equal(
    helpers.applyUndoEntry(legacyDr, { kind: "move", id: "leg_line", origPts: [[10, 20], [90, 100]] }),
    true
  );
  assert.equal(
    helpers.applyUndoEntry(legacyDr, { kind: "move", id: "leg_arrow", origPts: [[15, 25], [85, 95]] }),
    true
  );
  assert.deepEqual(legacyDr.strokes[0].pts, [[10, 20], [90, 100]]);
  assert.deepEqual(legacyDr.strokes[1].pts, [[15, 25], [85, 95]]);

  const removedArrow = helpers.cloneDrawing(legacyDr).strokes[1];
  legacyDr.strokes = [legacyDr.strokes[0]];
  assert.equal(helpers.applyUndoEntry(legacyDr, { kind: "delete", strokes: [removedArrow] }), true);
  assert.deepEqual(legacyDr.strokes.map((s) => s.id), ["leg_line", "leg_arrow"]);

  // Minimal DOM harness supporting pointer events, querySelector, and element removal.
  const makeClassList = () => {
    const set = new Set();
    return {
      add: (...cls) => cls.forEach((c) => set.add(c)),
      remove: (...cls) => cls.forEach((c) => set.delete(c)),
      toggle: (c, force) => {
        const on = force === undefined ? !set.has(c) : Boolean(force);
        if (on) set.add(c);
        else set.delete(c);
        return on;
      },
      contains: (c) => set.has(c),
    };
  };
  const makeEl = (tag = "div") => {
    const listeners = new Map();
    let textVal = "";
    const el = {
      tagName: tag.toUpperCase(),
      style: {},
      dataset: {},
      attributes: new Map(),
      children: [],
      parentNode: null,
      firstChild: null,
      clientWidth: 800,
      clientHeight: 600,
      scrollLeft: 0,
      scrollTop: 0,
      classList: makeClassList(),
      get textContent() {
        return textVal;
      },
      set textContent(v) {
        textVal = String(v == null ? "" : v);
        if (v === "") {
          for (const ch of this.children) ch.parentNode = null;
          this.children.length = 0;
          this.firstChild = null;
        }
      },
      appendChild(ch) {
        ch.parentNode = this;
        this.children.push(ch);
        this.firstChild = this.children[0] || null;
        return ch;
      },
      removeChild(ch) {
        const idx = this.children.indexOf(ch);
        if (idx >= 0) {
          this.children.splice(idx, 1);
          ch.parentNode = null;
        }
        this.firstChild = this.children[0] || null;
        return ch;
      },
      remove() {
        if (this.parentNode) this.parentNode.removeChild(this);
      },
      setAttribute(k, v) { this.attributes.set(k, String(v)); },
      getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; },
      querySelector(sel) {
        const [tagPart, clsPart] = sel.split(".");
        for (const ch of this.children) {
          const tagOk = !tagPart || ch.tagName.toLowerCase() === tagPart.toLowerCase();
          const clsAttr = ch.attributes.get("class") || "";
          const clsOk = !clsPart || clsAttr.split(/\s+/).includes(clsPart) || ch.classList.contains(clsPart);
          if (tagOk && clsOk) return ch;
        }
        return null;
      },
      getBoundingClientRect() {
        return { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 };
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, ev) {
        for (const fn of listeners.get(type) || []) fn(ev);
      },
      contains() { return false; },
      blur() {},
      focus() {},
    };
    return el;
  };
  const makeDomWin = (initialEntries) => {
    const storage = new Map(initialEntries);
    const winListeners = new Map();
    const domWin = {
      CoopadAscii: ascii,
      localStorage: {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => storage.set(k, String(v)),
      },
      document: {
        createElement: (tag) => makeEl(tag),
        createElementNS: (_ns, tag) => makeEl(tag),
        elementFromPoint: () => null,
      },
      addEventListener(type, fn) {
        if (!winListeners.has(type)) winListeners.set(type, []);
        winListeners.get(type).push(fn);
      },
      dispatch(type, ev) {
        for (const fn of winListeners.get(type) || []) fn(ev);
      },
    };
    new Function("window", "localStorage", "document", diagramsJs)(domWin, domWin.localStorage, domWin.document);
    return { domWin, storage };
  };

  // Part A: Dual-pill toolbar layout, mutual exclusivity, and legacy SVG rendering.
  {
    const { domWin } = makeDomWin([]);
    let ensureNoWrapCalls = 0;
    const drawSvg = makeEl("svg");
    const drawWorld = makeEl("g");
    const drawBar = makeEl("div");
    const drawToolsEl = makeEl("span");
    const drawBtn = makeEl("button");
    const asciiBar = makeEl("div");
    const asciiToolsEl = makeEl("span");
    const asciiBtn = makeEl("button");

    const ctrl = domWin.CoopadDiagrams.createDiagramController({
      stage: makeEl("div"),
      docSurface: makeEl("div"),
      editor: makeEl("textarea"),
      drawSvg,
      drawWorld,
      drawBar,
      drawToolsEl,
      drawBtn,
      asciiBar,
      asciiToolsEl,
      asciiBtn,
      randomId: (p) => p + "_dual",
      isLocked: () => false,
      getDrawing: () => legacyDr,
      onMutated: () => {},
      onLayoutChange: () => {},
      onUndoAscii: () => true,
      onEnsureNoWrap: () => { ensureNoWrapCalls++; },
    });

    // Legacy line & arrow strokes still render in drawWorld (arrow includes polyline.head).
    ctrl.render();
    assert.equal(drawWorld.children.length, 2);
    assert.ok(drawWorld.children[1].querySelector("polyline.head"));

    // #draw-tools has Pen (with 4-color popover), Undo, Eraser, and '·' divider (NO select button).
    assert.equal(drawToolsEl.children.length, 4);
    assert.equal(drawToolsEl.children[0].className, "diag-tool-wrap");
    const penBtn = drawToolsEl.children[0].children[0];
    const colorPopover = drawToolsEl.children[0].children[1];
    assert.equal(penBtn.tagName, "BUTTON");
    assert.equal(colorPopover.className, "color-popover");
    assert.equal(colorPopover.children.length, 4);
    assert.equal(drawToolsEl.children[1].tagName, "BUTTON"); // Undo
    assert.equal(drawToolsEl.children[2].tagName, "BUTTON"); // Eraser
    assert.equal(drawToolsEl.children[3].className, "sep");
    assert.equal(drawToolsEl.children[3].textContent, "·");
    for (const ch of drawToolsEl.children) {
      const lbl = (ch.getAttribute("aria-label") || "").toLowerCase();
      assert.equal(lbl.includes("select"), false);
    }

    // #ascii-tools has Box, combined Line/Arrow connector (2-option Line/Arrow popover, Line default, NO ASCII style switch), Area Move, Undo, and '·'.
    assert.equal(asciiToolsEl.children.length, 5);
    assert.equal(asciiToolsEl.children[0].tagName, "BUTTON"); // Box
    assert.equal(asciiToolsEl.children[1].className, "diag-tool-wrap"); // Connector wrap
    const connectorPopover = asciiToolsEl.children[1].children[1];
    assert.equal(connectorPopover.className, "ascii-popover");
    assert.deepEqual(
      connectorPopover.children.map((b) => b.dataset.connector),
      ["line", "arrow"]
    );
    assert.equal(connectorPopover.children[0].classList.contains("active"), true);
    assert.equal(connectorPopover.children[1].classList.contains("active"), false);
    assert.equal(asciiToolsEl.children[2].tagName, "BUTTON"); // Area Move
    assert.equal(asciiToolsEl.children[3].tagName, "BUTTON"); // Undo
    assert.equal(asciiToolsEl.children[4].className, "sep");
    assert.equal(asciiToolsEl.children[4].textContent, "·");

    // Mutual exclusivity: toggleAsciiMode opens #ascii-bar and activates placing + tool-ascii + onEnsureNoWrap.
    ctrl.toggleAsciiMode();
    assert.equal(asciiBar.classList.contains("open"), true);
    assert.equal(drawBar.classList.contains("open"), false);
    assert.equal(drawSvg.classList.contains("placing"), true);
    assert.equal(drawSvg.classList.contains("tool-ascii"), true);
    assert.ok(ensureNoWrapCalls >= 1);

    // toggleDrawMode collapses #ascii-bar and opens #draw-bar.
    ctrl.toggleDrawMode();
    assert.equal(drawBar.classList.contains("open"), true);
    assert.equal(asciiBar.classList.contains("open"), false);
    assert.equal(drawSvg.classList.contains("draw-open"), true);
    assert.equal(drawSvg.classList.contains("tool-ascii"), false);
  }

  // Part B: Read-only safety & wrap disable hook with saved ASCII pill ("coopad-ascii-open" + "ascii-box").
  {
    const { domWin, storage } = makeDomWin([
      ["coopad-ascii-open", "on"],
      ["coopad-draw-tool", "ascii-box"],
    ]);
    let blocked = false;
    let ensureNoWrapCalls = 0;
    const drawSvg = makeEl("svg");
    const drawWorld = makeEl("g");
    const drawBar = makeEl("div");
    const asciiBar = makeEl("div");
    const ctrl = domWin.CoopadDiagrams.createDiagramController({
      stage: makeEl("div"),
      docSurface: makeEl("div"),
      editor: makeEl("textarea"),
      drawSvg,
      drawWorld,
      drawBar,
      drawToolsEl: makeEl("span"),
      drawBtn: makeEl("button"),
      asciiBar,
      asciiToolsEl: makeEl("span"),
      asciiBtn: makeEl("button"),
      randomId: (p) => p + "_legacy",
      isLocked: () => blocked,
      getDrawing: () => legacyDr,
      onMutated: () => {},
      onLayoutChange: () => {},
      onUndoAscii: () => true,
      onEnsureNoWrap: () => { ensureNoWrapCalls++; },
    });

    // Editable pad: ascii-box opens #ascii-bar, activates placing + tool-ascii, and calls onEnsureNoWrap.
    assert.equal(asciiBar.classList.contains("open"), true);
    assert.equal(drawBar.classList.contains("open"), false);
    assert.equal(drawSvg.classList.contains("placing"), true);
    assert.equal(drawSvg.classList.contains("tool-ascii"), true);
    assert.ok(ensureNoWrapCalls >= 1);

    // Read-only pad: clears open + placing + tool-ascii WITHOUT wiping saved coopad-ascii-open / coopad-draw-tool.
    blocked = true;
    ctrl.resetSession();
    assert.equal(asciiBar.classList.contains("open"), false);
    assert.equal(drawSvg.classList.contains("placing"), false);
    assert.equal(drawSvg.classList.contains("tool-ascii"), false);
    assert.equal(storage.get("coopad-ascii-open"), "on");
    assert.equal(storage.get("coopad-draw-tool"), "ascii-box");

    // Returning to an editable pad restores open + placing + tool-ascii automatically.
    blocked = false;
    ctrl.resetSession();
    assert.equal(asciiBar.classList.contains("open"), true);
    assert.equal(drawSvg.classList.contains("placing"), true);
    assert.equal(drawSvg.classList.contains("tool-ascii"), true);
  }

  // Part C: Chronological unified SVG + ASCII undo stack.
  {
    const { domWin } = makeDomWin([
      ["coopad-draw-open", "on"],
      ["coopad-draw-tool", "pen"],
    ]);
    const dr = { strokes: [] };
    let asciiUndoCalls = 0;
    let editorFocused = false;
    let idSeq = 0;
    const editor = makeEl("textarea");
    editor.focus = () => { editorFocused = true; };
    const drawSvg = makeEl("svg");
    const drawBar = makeEl("div");
    const asciiBar = makeEl("div");
    const textBtn = makeEl("button");
    const ctrl = domWin.CoopadDiagrams.createDiagramController({
      stage: makeEl("div"),
      docSurface: makeEl("div"),
      editor,
      drawSvg,
      drawWorld: makeEl("g"),
      drawBar,
      drawToolsEl: makeEl("span"),
      drawBtn: makeEl("button"),
      asciiBar,
      asciiToolsEl: makeEl("span"),
      asciiBtn: makeEl("button"),
      textBtn,
      randomId: (p) => p + "_" + (++idSeq),
      isLocked: () => false,
      getDrawing: () => dr,
      onMutated: () => {},
      onLayoutChange: () => {},
      onUndoAscii: () => {
        asciiUndoCalls++;
        return true;
      },
      onEnsureNoWrap: () => {},
    });

    // Draw mode is open, so T pill is inactive.
    assert.equal(textBtn.classList.contains("active"), false);
    assert.equal(textBtn.getAttribute("aria-pressed"), "false");

    // 1) Draw a freehand SVG pen stroke (pushes { kind: "add", id } onto undoStack).
    drawSvg.dispatch("pointerdown", {
      button: 0,
      target: drawSvg,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
      clientX: 10,
      clientY: 10,
      preventDefault() {},
      stopPropagation() {},
    });
    domWin.dispatch("pointermove", {
      pointerId: 1,
      pointerType: "mouse",
      clientX: 70,
      clientY: 40,
    });
    domWin.dispatch("pointerup", {
      pointerId: 1,
      pointerType: "mouse",
      clientX: 70,
      clientY: 40,
    });
    assert.equal(dr.strokes.length, 1);

    // 2) Native ASCII undo delegates to onUndoAscii without touching SVG strokes.
    assert.equal(ctrl.undoAsciiAction(), true);
    assert.equal(asciiUndoCalls, 1);
    assert.equal(dr.strokes.length, 1);

    // 3) SVG undo removes the pen stroke and empties the SVG undo stack.
    assert.equal(ctrl.undoLastAction(), true);
    assert.equal(dr.strokes.length, 0);
    assert.equal(ctrl.undoLastAction(), false);

    // 4) Clicking the T pill exits drawing mode, activates T pill, and focuses editor.
    textBtn.dispatch("click", {});
    assert.equal(drawBar.classList.contains("open"), false);
    assert.equal(asciiBar.classList.contains("open"), false);
    assert.equal(textBtn.classList.contains("active"), true);
    assert.equal(textBtn.getAttribute("aria-pressed"), "true");
    assert.equal(editorFocused, true);
  }
}

// Box URL parsing, E2EE (`box|<id>` & `box-lock|<id>`), 3-way merge, reordering, and tag management.
{
  const boxScope = { CoopadLock: sharedLock };
  new Function("globalThis", "crypto", boxJs)(boxScope, webcrypto);
  const box = boxScope.CoopadBox;
  assert.ok(box);

  const keyBytesA = new Uint8Array(32).fill(3);
  const keyBytesB = new Uint8Array(32).fill(4);
  const keyA = "e." + helpers.toB64Url(keyBytesA);
  const keyB = "r." + helpers.toB64Url(keyBytesB);
  const legacyKey = helpers.toB64Url(keyBytesA);

  assert.deepEqual(
    box.parsePileUrl(`https://coopad.net/pile/PileOne123456789#${keyA}`),
    { id: "PileOne123456789", k: keyA }
  );
  assert.deepEqual(
    box.parsePileUrl(`/pile/PileTwo123456789#${keyB}`),
    { id: "PileTwo123456789", k: keyB }
  );
  assert.deepEqual(
    box.parsePileUrl(`pile/PileThr123456789#${legacyKey}`),
    { id: "PileThr123456789", k: legacyKey }
  );
  // Reject non-pile paths, missing key, or invalid IDs.
  assert.equal(box.parsePileUrl(`https://coopad.net/PadOne1234567890#${keyA}`), null);
  assert.equal(box.parsePileUrl("https://coopad.net/pile/PileOne123456789"), null);
  assert.equal(box.parsePileUrl("/pile/short#" + keyA), null);
  assert.equal(box.parsePileUrl("/pile/PileOne123456789#notakey"), null);

  // Sanitization: name capped at 50 chars, tags deduplicated case-insensitively.
  const san = box.sanitizeBox({
    piles: [
      {
        id: "PileOne123456789",
        k: keyA,
        n: "  " + "x".repeat(80),
        tags: ["Work", "work", "  2026  ", ""],
        a: false,
      },
      { id: "PileOne123456789", k: keyB, n: "Duplicate", tags: [], a: true },
    ],
  });
  assert.equal(san.piles.length, 1);
  assert.equal(san.piles[0].n.length, 50);
  assert.deepEqual(san.piles[0].tags, ["Work", "2026"]);

  // E2EE round-trip & AAD/key verification.
  const boxKey = await makeKey();
  const sampleBox = {
    piles: [
      { id: "PileOne123456789", k: keyA, n: "Alpha", tags: ["work", "active"], a: false },
      { id: "PileTwo123456789", k: keyB, n: "Beta", tags: ["archive"], a: true },
    ],
  };
  const ct = await box.encryptBoxPayload(sampleBox, boxKey, "BoxId12345678901");
  const decBox = await box.decryptBoxPayload(ct, boxKey, "BoxId12345678901");
  assert.equal(decBox.locked, false);
  assert.deepEqual(decBox.box, sampleBox);

  const wrongBoxKey = await makeKey();
  await assert.rejects(() => box.decryptBoxPayload(ct, boxKey, "OtherBox12345678"));
  await assert.rejects(() => box.decryptBoxPayload(ct, wrongBoxKey, "BoxId12345678901"));

  // Passphrase-locked box (`box-lock|<id>` AAD).
  const salt = new Uint8Array(16);
  webcrypto.getRandomValues(salt);
  const saltB64 = helpers.toB64Url(salt);
  const pass = "correct horse battery staple box!!";
  const passKey = await box.derivePassphraseKey(pass, salt, 100000);
  const lockObj = { key: passKey, saltB64, iter: 100000 };
  const lockedCt = await box.encryptBoxPayload(sampleBox, boxKey, "BoxId12345678901", lockObj);

  const lockedDec = await box.decryptBoxPayload(lockedCt, boxKey, "BoxId12345678901");
  assert.equal(lockedDec.locked, true);
  assert.equal(lockedDec.box.piles.length, 0);

  const unlocked = await box.decryptLockedBox(lockedDec.lockMeta, pass, "BoxId12345678901");
  assert.deepEqual(unlocked.box, sampleBox);

  await assert.rejects(() => box.decryptLockedBox(lockedDec.lockMeta, "wrong passphrase for box!!", "BoxId12345678901"));
  await assert.rejects(() => box.decryptLockedBox(lockedDec.lockMeta, pass, "OtherBox12345678"));

  // 3-way conflict merge: local add/rename/tag-edit/delete + remote add/archive/tag-add.
  const base = {
    piles: [
      { id: "PileOne123456789", k: keyA, n: "One", tags: ["work", "old"], a: false },
      { id: "PileTwo123456789", k: keyB, n: "Two", tags: ["shared"], a: false },
    ],
  };
  const local = {
    piles: [
      { id: "PileNew123456789", k: keyA, n: "Local New", tags: ["fresh"], a: false },
      { id: "PileOne123456789", k: keyA, n: "One Renamed", tags: ["work", "localtag"], a: false },
    ],
  };
  const remote = {
    piles: [
      { id: "PileOne123456789", k: keyA, n: "One", tags: ["work", "old", "remotetag"], a: true },
      { id: "PileTwo123456789", k: keyB, n: "Two", tags: ["shared"], a: false },
      { id: "PileRem123456789", k: keyB, n: "Remote New", tags: [], a: false },
    ],
  };
  const merged = box.mergeBoxThreeWay(base, local, remote);
  assert.deepEqual(merged.piles, [
    { id: "PileNew123456789", k: keyA, n: "Local New", tags: ["fresh"], a: false },
    { id: "PileOne123456789", k: keyA, n: "One Renamed", tags: ["work", "remotetag", "localtag"], a: true },
    { id: "PileRem123456789", k: keyB, n: "Remote New", tags: [], a: false },
  ]);

  // Tag rename & delete across whole box.
  const renamed = box.renameTagInBox(sampleBox, "work", "projects");
  assert.deepEqual(renamed.piles[0].tags, ["projects", "active"]);
  const deleted = box.deleteTagFromBox(renamed, "active");
  assert.deepEqual(deleted.piles[0].tags, ["projects"]);

  // Two-box encryption for read-only box links: view-only box exposes only `r.` pile keys & drops legacy piles.
  const boxSeedRaw = new Uint8Array(32);
  webcrypto.getRandomValues(boxSeedRaw);
  const boxEditUrlKey = "e." + helpers.toB64Url(boxSeedRaw);
  const boxEditDerived = await box.deriveBoxKeys(boxEditUrlKey);
  assert.equal(boxEditDerived.readOnly, false);
  assert.equal(boxEditDerived.canShareReadOnly, true);
  assert.equal(boxEditDerived.writeToken.length, 32);

  const boxRoUrlKey = "r." + boxEditDerived.readKeyB64;
  const boxRoDerived = await box.deriveBoxKeys(boxRoUrlKey);
  assert.equal(boxRoDerived.readOnly, true);
  assert.equal(boxRoDerived.canShareReadOnly, false);
  assert.equal(boxRoDerived.editKey, null);
  assert.equal(boxRoDerived.writeToken, null);

  // Derived pile read-only key must match CoopadPile's readKeyB64!
  const pileScope2 = { CoopadLock: sharedLock };
  new Function("globalThis", "crypto", pileJs)(pileScope2, webcrypto);
  const pileDerivedForCheck = await pileScope2.CoopadPile.derivePileKeys(keyA);
  const derivedPileRoKey = await box.derivePileReadKeyB64(keyA);
  assert.equal(derivedPileRoKey, "r." + pileDerivedForCheck.readKeyB64);

  const v2Box = {
    piles: [
      { id: "PileOne123456789", k: keyA, n: "Editable pile", tags: ["work"], a: false },
      { id: "PileTwo123456789", k: keyB, n: "Already RO pile", tags: [], a: true },
      { id: "PileThr123456789", k: legacyKey, n: "Legacy pile", tags: ["old"], a: false },
    ],
  };
  const v2BoxCt = await box.encryptBoxPayload(
    v2Box,
    boxEditDerived.readKey,
    "BoxV2Id123456789",
    null,
    boxEditDerived.editKey
  );

  // Editor recovers all 3 piles with original edit/legacy keys intact.
  const editorBoxDec = await box.decryptBoxPayload(
    v2BoxCt,
    boxEditDerived.readKey,
    "BoxV2Id123456789",
    boxEditDerived.editKey
  );
  assert.deepEqual(editorBoxDec.box, v2Box);

  // Read-only viewer gets only `r.` pile keys and legacy pile is dropped.
  const roBoxDec = await box.decryptBoxPayload(
    v2BoxCt,
    boxRoDerived.readKey,
    "BoxV2Id123456789",
    boxRoDerived.editKey
  );
  assert.deepEqual(roBoxDec.box.piles, [
    { id: "PileOne123456789", k: derivedPileRoKey, n: "Editable pile", tags: ["work"], a: false },
    { id: "PileTwo123456789", k: keyB, n: "Already RO pile", tags: [], a: true },
  ]);
  for (const p of roBoxDec.box.piles) {
    assert.ok(p.k.startsWith("r."), "read-only box must only expose r. pile keys");
  }
}

// 11. Shared lock.js: random passphrase generator & full cascade transform (Box -> Pile -> Pad).
{
  const lockWin = {};
  new Function("window", "crypto", lockJs)(lockWin, webcrypto);
  const lockMod = lockWin.CoopadLock;
  assert.ok(lockMod);

  // Wordlist integrity: exact power-of-2 (512) unique lowercase words.
  assert.equal(lockMod.WORDS.length, 512);
  assert.equal(new Set(lockMod.WORDS).size, 512);
  for (const w of lockMod.WORDS) {
    assert.match(w, /^[a-z]{4,6}$/);
  }

  // Passphrase generator: >= 29 chars, 6 words (54 bits) joined by "-", distinct outputs.
  const samples = new Set();
  for (let i = 0; i < 20; i++) {
    const p = lockMod.generatePassphrase();
    assert.ok(p.length >= 29, "generated passphrase must meet minimum length");
    assert.equal(p.split("-").length, 6);
    samples.add(p);
  }
  assert.ok(samples.size >= 18);

  // Reject excessive PBKDF2 iteration counts (> MAX_LOCK_ITER) to prevent unlock CPU DoS.
  assert.equal(
    lockMod.extractLockMeta({
      lock: { kdf: "pbkdf2-sha256", iter: 5000000, salt: "abcd", iv: "efgh", ct: "ijkl" },
    }),
    null
  );

  // Create parent lock and a distinct custom lock.
  const parentPass = lockMod.generatePassphrase();
  const parentSalt = new Uint8Array(16);
  webcrypto.getRandomValues(parentSalt);
  const parentKey = await helpers.derivePassphraseKey(parentPass, parentSalt, lockMod.LOCK_ITER);
  const parentLock = {
    key: parentKey,
    saltB64: helpers.toB64Url(parentSalt),
    iter: lockMod.LOCK_ITER,
  };

  const customSalt = new Uint8Array(16);
  webcrypto.getRandomValues(customSalt);
  const customKey = await helpers.derivePassphraseKey("custom-passphrase-for-pad-only", customSalt, lockMod.LOCK_ITER);
  const customLock = {
    key: customKey,
    saltB64: helpers.toB64Url(customSalt),
    iter: lockMod.LOCK_ITER,
  };

  // Pad cascade: lock unlocked pad, preserve text + drawing, standalone decrypt works.
  const padSeed = new Uint8Array(32);
  webcrypto.getRandomValues(padSeed);
  const padUrlKey = "e." + helpers.toB64Url(padSeed);
  const padDerived = await lockMod.deriveEntityKeys("pad", padUrlKey);
  const padId = "CascadePadId000001";
  helpers.setContext(padId, padDerived.outerKey);
  const origDrawing = {
    strokes: [{ id: "s1", kind: "pen", color: "default", pts: [[10, 20], [30, 40]] }],
  };
  const unlockedPadCt = await helpers.encryptPayload("hello inherited lock", origDrawing);

  const lockRes = await lockMod.transformEntityCiphertext({
    kind: "pad",
    id: padId,
    outerKey: padDerived.outerKey,
    ciphertext: unlockedPadCt,
    targetLock: parentLock,
  });
  assert.equal(lockRes.action, "save");

  // Decrypting without lock reports lockedEnvelope with parent's salt.
  const lockedProbe = await helpers.decryptPayload(lockRes.ciphertext, null);
  assert.ok(lockedProbe.lockedEnvelope);
  assert.equal(lockedProbe.lockedEnvelope.salt, parentLock.saltB64);

  // Standalone user re-deriving key from parentPass + lockMeta.salt decrypts exact content.
  const standaloneKey = await helpers.derivePassphraseKey(
    parentPass,
    helpers.fromB64Url(lockedProbe.lockedEnvelope.salt),
    lockedProbe.lockedEnvelope.iter
  );
  const standaloneDec = await helpers.decryptLockedEnvelope(lockedProbe.lockedEnvelope, standaloneKey);
  assert.equal(standaloneDec.text, "hello inherited lock");
  assert.deepEqual(standaloneDec.drawing, origDrawing);

  // Locking again with the same parentLock skips cleanly.
  const skipRes = await lockMod.transformEntityCiphertext({
    kind: "pad",
    id: padId,
    outerKey: padDerived.outerKey,
    ciphertext: lockRes.ciphertext,
    targetLock: parentLock,
  });
  assert.equal(skipRes.action, "skip");

  // Locking with a different lock refuses to overwrite custom-locked pad.
  const customGuardRes = await lockMod.transformEntityCiphertext({
    kind: "pad",
    id: padId,
    outerKey: padDerived.outerKey,
    ciphertext: lockRes.ciphertext,
    targetLock: customLock,
  });
  assert.equal(customGuardRes.action, "custom-locked");

  // Unlocking with wrong prevLock leaves it untouched.
  const wrongUnlockRes = await lockMod.transformEntityCiphertext({
    kind: "pad",
    id: padId,
    outerKey: padDerived.outerKey,
    ciphertext: lockRes.ciphertext,
    targetLock: null,
    prevLock: customLock,
  });
  assert.equal(wrongUnlockRes.action, "custom-locked");

  // Unlocking with matching prevLock restores exact unlocked pad.
  const unlockRes = await lockMod.transformEntityCiphertext({
    kind: "pad",
    id: padId,
    outerKey: padDerived.outerKey,
    ciphertext: lockRes.ciphertext,
    targetLock: null,
    prevLock: parentLock,
  });
  assert.equal(unlockRes.action, "save");
  const unlockedAgain = await helpers.decryptPayload(unlockRes.ciphertext, null);
  assert.equal(unlockedAgain.text, "hello inherited lock");
  assert.deepEqual(unlockedAgain.drawing, origDrawing);

  // Locking an empty (version 0) pad creates a valid locked empty pad.
  const emptyPadRes = await lockMod.transformEntityCiphertext({
    kind: "pad",
    id: padId,
    outerKey: padDerived.outerKey,
    ciphertext: new Uint8Array(0),
    targetLock: parentLock,
  });
  assert.equal(emptyPadRes.action, "save");
  const emptyPadDec = await helpers.decryptPayload(emptyPadRes.ciphertext, parentLock);
  assert.equal(emptyPadDec.text, "");

  // Pile cascade: v2 pile extracts ONLY editable pads, preserves editBox, and unlocks cleanly.
  const pileScope3 = { CoopadLock: sharedLock };
  new Function("globalThis", "crypto", pileJs)(pileScope3, webcrypto);
  const pileMod = pileScope3.CoopadPile;
  const pileSeed = new Uint8Array(32);
  webcrypto.getRandomValues(pileSeed);
  const pileUrlKey = "e." + helpers.toB64Url(pileSeed);
  const pileDerived = await lockMod.deriveEntityKeys("pile", pileUrlKey);
  const pileId = "CascadePileId00001";
  const roPadKey = "r." + helpers.randomB64Url(32);

  const pileObj = {
    pads: [
      { id: padId, k: padUrlKey, t: "Editable" },
      { id: "ReadOnlyPadId00001", k: roPadKey, t: "View only" },
    ],
  };
  const unlockedPileCt = await pileMod.encryptPilePayload(
    pileObj,
    pileDerived.outerKey,
    pileId,
    null,
    pileDerived.editKey
  );

  const pileLockRes = await lockMod.transformEntityCiphertext({
    kind: "pile",
    id: pileId,
    outerKey: pileDerived.outerKey,
    editKey: pileDerived.editKey,
    ciphertext: unlockedPileCt,
    targetLock: parentLock,
  });
  assert.equal(pileLockRes.action, "save");
  assert.deepEqual(pileLockRes.pads, [{ id: padId, k: padUrlKey }]);

  // Re-running on already-locked pile skips save AND still returns editable pads for cascade.
  const pileSkipRes = await lockMod.transformEntityCiphertext({
    kind: "pile",
    id: pileId,
    outerKey: pileDerived.outerKey,
    editKey: pileDerived.editKey,
    ciphertext: pileLockRes.ciphertext,
    targetLock: parentLock,
  });
  assert.equal(pileSkipRes.action, "skip");
  assert.deepEqual(pileSkipRes.pads, [{ id: padId, k: padUrlKey }]);

  // Unlocking pile restores exact v2 pile and returns editable pads for cascade unlock.
  const pileUnlockRes = await lockMod.transformEntityCiphertext({
    kind: "pile",
    id: pileId,
    outerKey: pileDerived.outerKey,
    editKey: pileDerived.editKey,
    ciphertext: pileLockRes.ciphertext,
    targetLock: null,
    prevLock: parentLock,
  });
  assert.equal(pileUnlockRes.action, "save");
  assert.deepEqual(pileUnlockRes.pads, [{ id: padId, k: padUrlKey }]);
  const pileDec = await pileMod.decryptPilePayload(
    pileUnlockRes.ciphertext,
    pileDerived.outerKey,
    pileId,
    null,
    pileDerived.editKey
  );
  assert.deepEqual(pileDec.pads, pileObj.pads);
}

// Markdown parser tests (static/markdown.js)
{
  const mdWin = {};
  new Function("window", markdownJs)(mdWin);
  const md = mdWin.CoopadMarkdown;
  assert.ok(md && typeof md.renderMarkdown === "function");

  // Single newline produces <br>
  assert.equal(
    md.renderMarkdown("first line\nsecond line"),
    '<p data-line="0">first line<br>second line</p>'
  );

  // Headings & inline formatting + word-bounded underscores
  const hOut = md.renderMarkdown("# Title #\n**bold** *italic* ~~strike~~ my_var_name _em_");
  assert.ok(hOut.includes('<h1 data-line="0">Title</h1>'));
  assert.ok(hOut.includes("<strong>bold</strong>"));
  assert.ok(hOut.includes("<em>italic</em>"));
  assert.ok(hOut.includes("<del>strike</del>"));
  assert.ok(hOut.includes("my_var_name"));
  assert.ok(hOut.includes("<em>em</em>"));

  // Inline code protects formatting & HTML
  const codeInline = md.renderMarkdown("Use `` `**not bold** <script>` `` safely.");
  assert.ok(codeInline.includes("<code>`**not bold** &lt;script&gt;`</code>"));
  assert.ok(!codeInline.includes("<script>"));

  // Standard 4-space / tab indented code block
  const indented = md.renderMarkdown("\tconst x = 1;\n    const y = 2;");
  assert.equal(indented, '<pre data-line="0"><code>const x = 1;\nconst y = 2;</code></pre>');

  // Fenced code blocks (closed and unclosed while typing)
  const fenced = md.renderMarkdown("```js\nconst a = 1 < 2;\n```");
  assert.ok(fenced.includes('<span class="md-code-lang">js</span>'));
  assert.ok(fenced.includes('<code class="language-js">const a = 1 &lt; 2;</code>'));
  const unclosed = md.renderMarkdown("~~~\nstill typing");
  assert.ok(unclosed.includes("<pre data-line=\"0\"><code>still typing</code></pre>"));

  // Nested lists & read-only task checkboxes
  const listOut = md.renderMarkdown("- [ ] todo\n- [x] done\n  - nested item");
  assert.ok(listOut.includes('<li class="md-task"><input type="checkbox" class="md-task-box" disabled>todo</li>'));
  assert.ok(listOut.includes('<input type="checkbox" class="md-task-box" disabled checked>done'));
  assert.ok(listOut.includes("<ul><li>nested item</li></ul>"));

  // Tables with alignment & escaped pipe
  const tbl = md.renderMarkdown("| A | B | C |\n| :--- | :---: | ---: |\n| 1\\|2 | **mid** | end |");
  assert.ok(tbl.includes('<th class="md-align-left">A</th>'));
  assert.ok(tbl.includes('<th class="md-align-center">B</th>'));
  assert.ok(tbl.includes('<th class="md-align-right">C</th>'));
  assert.ok(tbl.includes('<td class="md-align-left">1|2</td>'));
  assert.ok(tbl.includes('<td class="md-align-center"><strong>mid</strong></td>'));

  // Links with balanced parens, bare autolinks, and image-as-link
  const links = md.renderMarkdown(
    "[Rust](https://en.wikipedia.org/wiki/Rust_(programming_language)) and https://example.com/a(b). ![logo](https://example.com/a.png)"
  );
  assert.ok(links.includes('href="https://en.wikipedia.org/wiki/Rust_(programming_language)"'));
  assert.ok(links.includes('href="https://example.com/a(b)"'));
  assert.ok(links.includes('class="md-img-link"'));
  assert.ok(!links.includes("<img "));

  // Strict XSS, NUL-byte placeholder collision, whitespace-in-#fragment, and ReDoS blocking
  const xss = md.renderMarkdown(
    '<img src=x onerror=alert(1)> [click](javascript:alert(1)) [data](data:text/html,hi)'
  );
  assert.ok(!xss.includes("<img"));
  assert.ok(!xss.includes("javascript:"));
  assert.ok(!xss.includes("data:text/html"));
  assert.ok(xss.includes("&lt;img src=x onerror=alert(1)&gt;"));

  // SEC-03 regression: NUL-byte token placeholder collision & space-injected #fragment URLs
  const nulAttempt = md.renderMarkdown(
    '[x](<# onclick=alert(1) style=position:fixed>) [y](https://example.com "foo \u00000\u0000 bar")'
  );
  assert.ok(!nulAttempt.includes("onclick="), "must block attribute injection via NUL placeholder collision");
  assert.ok(!nulAttempt.includes("style=position:fixed"), "must block whitespace in #fragment URLs");
  assert.ok(!nulAttempt.includes("\u0000"), "must strip NUL bytes from rendered HTML");
  assert.equal(md.sanitizeUrl("#bad space"), "");
  assert.equal(md.sanitizeUrl("#"), "");
  assert.equal(md.sanitizeUrl("#clean-anchor"), "#clean-anchor");

  // SEC-04 regression: linear O(N) heading trailing-# stripping on 100 KB space-padded line
  const t0 = Date.now();
  const hugeHeading = md.renderMarkdown("# " + " ".repeat(100000) + "a");
  assert.ok(Date.now() - t0 < 250, "heading parser must remain linear on 100 KB space-padded input");
  assert.ok(hugeHeading.includes("<h1"));
}

// Mermaid builder parser/generator & async official Mermaid hydration tests (static/mermaid.js)
{
  const mmWin = {
    mermaid: {
      inits: [],
      initialize(cfg) {
        this.inits.push(cfg);
      },
      async render(id, code) {
        if (code.includes("SYNTAX_ERROR")) throw new Error("Parse error");
        return {
          svg:
            '<svg id="' +
            id +
            '" data-theme="' +
            (this.inits[this.inits.length - 1]?.themeVariables?.darkMode ? "dark" : "light") +
            '">' +
            code.replace(/</g, "&lt;") +
            "</svg>",
        };
      },
    },
  };
  new Function("window", mermaidJs)(mmWin);
  new Function("window", markdownJs)(mmWin);
  const mm = mmWin.CoopadMermaid;
  const md = mmWin.CoopadMarkdown;
  assert.ok(mm && typeof mm.renderMermaidAsync === "function");
  assert.ok(typeof mm.hydrateMermaidBlocks === "function");

  // Flowchart round-trip
  const flowCode = mm.generateFlowchart({
    dir: "LR",
    nodes: [
      { id: "A", label: "Client", shape: "round" },
      { id: "B", label: "Server", shape: "rect" },
      { id: "C", label: "DB", shape: "cylinder" },
    ],
    edges: [
      { from: "A", to: "B", label: "HTTP", connector: "arrow" },
      { from: "B", to: "C", label: "SQL", connector: "dashed-line" },
      { from: "A", to: "C", label: "", connector: "line" },
    ],
  });
  const flowParsed = mm.parseFlowchart(flowCode);
  assert.equal(flowParsed.dir, "LR");
  assert.equal(flowParsed.nodes.length, 3);
  assert.equal(flowParsed.edges.length, 3);
  assert.equal(flowParsed.edges[0].arrowEnd, true);
  assert.equal(flowParsed.edges[1].arrowEnd, false);
  assert.equal(flowParsed.edges[1].style, "dashed");
  assert.equal(flowParsed.edges[2].arrowEnd, false);
  assert.equal(flowParsed.edges[2].style, "solid");

  // Sequence diagram round-trip
  const seqCode = mm.generateSequence({
    steps: [
      { from: "User", to: "Server", text: "Login", dashed: false },
      { from: "Server", to: "User", text: "Token", dashed: true },
    ],
  });
  const seqParsed = mm.parseSequence(seqCode);
  assert.equal(seqParsed.participants.length, 2);
  assert.equal(seqParsed.steps.length, 2);

  // Markdown emits a pending Mermaid container with safe code fallback before hydration
  const mdPending = md.renderMarkdown("# Doc\n\n```mermaid\n" + flowCode + "\n```");
  assert.ok(mdPending.includes('<div class="md-mermaid md-mermaid-pending" data-line="2" data-mermaid-src="'));
  assert.ok(mdPending.includes('<code class="language-mermaid">'));

  // Async render initializes Mermaid with strict security & caches per theme
  const lightRes = await mm.renderMermaidAsync(flowCode, "light");
  assert.equal(lightRes.ok, true);
  assert.ok(lightRes.svg.includes('data-theme="light"'));
  assert.equal(mmWin.mermaid.inits[0].securityLevel, "strict");
  assert.equal(mmWin.mermaid.inits[0].htmlLabels, true);
  assert.equal(mmWin.mermaid.inits[0].suppressErrorRendering, true);

  // Once cached, Markdown renders the cached SVG synchronously without pending class
  const mdCached = md.renderMarkdown("# Doc\n\n```mermaid\n" + flowCode + "\n```");
  assert.ok(mdCached.includes('<div class="md-mermaid" data-line="2"'));
  assert.ok(!mdCached.includes("md-mermaid-pending"));
  assert.ok(mdCached.includes("<svg "));

  // Dark theme re-initializes Mermaid and caches separately
  const darkRes = await mm.renderMermaidAsync(flowCode, "dark");
  assert.equal(darkRes.ok, true);
  assert.ok(darkRes.svg.includes('data-theme="dark"'));

  // Syntax errors fail cleanly without throwing
  const errRes = await mm.renderMermaidAsync("flowchart TD\n  SYNTAX_ERROR", "light");
  assert.equal(errRes.ok, false);

  // SEC-04 regression: Cartesian `&` edge bomb in builder parser is bounded
  const leftChain = Array.from({ length: 30 }, (_, i) => "L" + i).join(" & ");
  const rightChain = Array.from({ length: 30 }, (_, i) => "R" + i).join(" & ");
  const bombCode = "flowchart LR\n  " + leftChain + " --> " + rightChain;
  assert.equal(mm.parseFlowchart(bombCode), null, "900-edge Cartesian expansion must exceed MAX_FLOW_EDGES");

  // Oversized Mermaid source (> MAX_MERMAID_SOURCE_CHARS) is rejected and rendered as plain code block
  const hugeCode = "flowchart LR\n" + "  A --> B\n".repeat(4000);
  const hugeRes = await mm.renderMermaidAsync(hugeCode, "light");
  assert.equal(hugeRes.ok, false);
  const hugeMd = md.renderMarkdown("```mermaid\n" + hugeCode + "\n```");
  assert.ok(hugeMd.includes('<code class="language-mermaid">'));
  assert.ok(!hugeMd.includes("data-mermaid-src="), "oversized Mermaid block must not be hydrated");
}

// Client-side PDF file generator tests (static/pdf.js)
{
  const pdfWin = {};
  new Function("window", pdfJs)(pdfWin);
  const pdfMod = pdfWin.CoopadPdf;
  assert.ok(pdfMod);

  // WinAnsi encoding preserves ASCII, Finnish Latin-1 (ÄäÖöÅå), Euro (€), em-dash (—), and transliterates arrows
  const encoded = pdfMod.encodeWinAnsi("Hyvää yötä € — A→B");
  assert.ok(encoded.includes(0xe4), "ä should encode as 0xE4");
  assert.ok(encoded.includes(0xf6), "ö should encode as 0xF6");
  assert.ok(encoded.includes(0x80), "€ should encode as WinAnsi 0x80");
  assert.ok(encoded.includes(0x97), "— should encode as WinAnsi 0x97");
  const encodedStr = Buffer.from(encoded).toString("latin1");
  assert.ok(encodedStr.includes("A->B"), "arrow should transliterate to ->");

  // Full document build with headings, inline styles, links, code, blockquote, lists, table, and image
  const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
  const blocks = [
    { type: "heading", level: 1, runs: [{ text: "Coopad PDF Test (ÄäÖöÅå)" }] },
    {
      type: "paragraph",
      runs: [
        { text: "Normal " },
        { text: "bold", bold: true },
        { text: " " },
        { text: "italic", italic: true },
        { text: " " },
        { text: "code()", code: true },
        { text: " " },
        { text: "struck", strike: true },
        { text: " " },
        { text: "coopad.net", href: "https://coopad.net" },
      ],
    },
    { type: "hr" },
    { type: "blockquote", blocks: [{ type: "paragraph", runs: [{ text: "Quoted note" }] }] },
    { type: "code", lang: "js", code: "const x = 1;\nconsole.log(x);" },
    {
      type: "list",
      ordered: false,
      items: [
        { isTask: true, checked: true, runs: [{ text: "Done task" }], blocks: [] },
        { isTask: true, checked: false, runs: [{ text: "Open task" }], blocks: [] },
      ],
    },
    {
      type: "table",
      headers: [[{ text: "Col A" }], [{ text: "Col B" }]],
      aligns: ["left", "right"],
      rows: [[[{ text: "Val 1" }], [{ text: "42" }]]],
    },
    {
      type: "image",
      jpegBytes: fakeJpeg,
      width: 400,
      height: 200,
      naturalWidth: 200,
      naturalHeight: 100,
    },
  ];

  const bytes = pdfMod.buildPdfFromBlocks(blocks, { title: "coopad-test" });
  assert.ok(bytes instanceof Uint8Array);
  assert.ok(bytes.length > 500);
  const text = Buffer.from(bytes).toString("latin1");
  assert.ok(text.startsWith("%PDF-1.4\n"), "must start with PDF 1.4 header");
  assert.ok(text.includes("/Type /Catalog"), "must contain Catalog");
  assert.ok(text.includes("/Subtype /Link"), "must contain clickable URI link annotation");
  assert.ok(text.includes("https://coopad.net"), "must embed link URI");
  assert.ok(text.includes("/Subtype /Image"), "must embed image XObject");
  assert.ok(text.includes("/Filter /DCTDecode"), "must use DCTDecode for JPEG");
  assert.ok(text.trimEnd().endsWith("%%EOF"), "must end with %%EOF");

  // Verify xref table byte offsets point exactly to each "<n> 0 obj"
  const xrefMatch = /startxref\n(\d+)\n%%EOF/.exec(text);
  assert.ok(xrefMatch, "must contain startxref");
  const xrefPos = parseInt(xrefMatch[1], 10);
  assert.equal(text.slice(xrefPos, xrefPos + 5), "xref\n", "startxref must point to exact xref byte offset");
  const xrefBody = text.slice(xrefPos);
  const offsetLines = [...xrefBody.matchAll(/^(\d{10}) 00000 n $/gm)];
  assert.ok(offsetLines.length >= 10, "expected at least 10 PDF objects");
  for (let i = 0; i < offsetLines.length; i++) {
    const off = parseInt(offsetLines[i][1], 10);
    const expectedPrefix = `${i + 1} 0 obj\n`;
    assert.equal(
      text.slice(off, off + expectedPrefix.length),
      expectedPrefix,
      `xref entry ${i + 1} must point to exact object offset`
    );
  }

  // Multi-page pagination works cleanly for long content
  const longBlocks = Array.from({ length: 80 }, (_, i) => ({
    type: "paragraph",
    runs: [{ text: `Paragraph ${i + 1}: ` + "Lorem ipsum dolor sit amet. ".repeat(4) }],
  }));
  const longBytes = pdfMod.buildPdfFromBlocks(longBlocks, { title: "long" });
  const longText = Buffer.from(longBytes).toString("latin1");
  const countMatch = /\/Type \/Pages \/Kids \[[^\]]+\] \/Count (\d+)/.exec(longText);
  assert.ok(countMatch && parseInt(countMatch[1], 10) >= 2, "long document must paginate across multiple pages");

  // Ensure saveDocumentAsPdf in app.js does not call window.print()
  const savePdfFn = appJs.match(/async function saveDocumentAsPdf\(\)[\s\S]*?\n  \}/);
  assert.ok(savePdfFn, "saveDocumentAsPdf must exist in app.js");
  assert.ok(!savePdfFn[0].includes("window.print("), "saveDocumentAsPdf must save a PDF file, not open print");

  // PDF injection safety: parentheses, backslashes, javascript: links, and control chars are neutralized
  const evilPdfBlocks = [
    {
      type: "paragraph",
      runs: [
        { text: "Breakout ) Tj /JS (alert(1)) (" },
        { text: "Bad link", href: "javascript:alert(1)" },
        { text: "File link", href: "file:///etc/passwd" },
      ],
    },
  ];
  const evilPdfBytes = pdfMod.buildPdfFromBlocks(evilPdfBlocks, { title: "Title) /OpenAction <<" });
  const evilPdfText = Buffer.from(evilPdfBytes).toString("latin1");
  assert.ok(!evilPdfText.includes("javascript:alert"), "PDF must strip javascript: link annotations");
  assert.ok(!evilPdfText.includes("file:///etc/passwd"), "PDF must strip file:// link annotations");
  assert.ok(
    evilPdfText.includes("(Title\\) /OpenAction <<)"),
    "PDF metadata must escape parentheses inside string literal to prevent dict breakout"
  );
  assert.ok(
    !evilPdfText.includes("(Title) /OpenAction"),
    "PDF metadata must not contain unescaped closing parenthesis before /OpenAction"
  );
  assert.ok(!evilPdfText.includes("/Subtype /Link"), "PDF must emit no link annotations for unsafe URIs");

  // Mermaid post-render SVG sanitizer strips scripts, event handlers, images, and javascript: URIs while keeping <b>
  const mmSanWin = {};
  new Function("window", mermaidJs)(mmSanWin);
  const dirtySvg =
    '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div><b>Safe</b><script>alert(1)</script><img src="x" onerror="alert(2)"><a href="javascript:alert(3)" onclick="alert(4)">x</a></div></foreignObject></svg>';
  const cleanSvg = mmSanWin.CoopadMermaid.sanitizeMermaidSvg(dirtySvg);
  assert.ok(cleanSvg.includes("<b>Safe</b>"), "sanitizer must preserve safe <b> formatting");
  assert.ok(!cleanSvg.includes("<script"), "sanitizer must strip <script>");
  assert.ok(!cleanSvg.includes("<img"), "sanitizer must strip <img>");
  assert.ok(!cleanSvg.includes("onerror"), "sanitizer must strip on* event handlers");
  assert.ok(!cleanSvg.includes("onclick"), "sanitizer must strip onclick handlers");
  assert.ok(!cleanSvg.includes("javascript:"), "sanitizer must strip javascript: URIs");

  // Mermaid sanitizer must parse with text/html (not strict image/svg+xml) so HTML5
  // <br> tags inside <foreignObject> labels do not trigger XML parsererror.
  let parsedMimeType = null;
  const mockStyleEl = {
    tagName: "style",
    localName: "style",
    parentNode: {},
    textContent: ".a > rect { background: url(https://evil.example/x); } </style><script>alert(1)</script>",
    attributes: [],
    remove() {},
    removeAttribute() {},
    setAttribute() {},
  };
  const mockRootSvg = {
    tagName: "svg",
    localName: "svg",
    parentNode: {},
    attributes: [],
    querySelectorAll() {
      return [mockStyleEl];
    },
    get outerHTML() {
      return "<svg><style>" + mockStyleEl.textContent + "</style><foreignObject><div><b>Netgear</b><br>Wi-Fi</div></foreignObject></svg>";
    },
  };
  const mmDomWin = {};
  new Function("window", "DOMParser", mermaidJs)(
    mmDomWin,
    class MockDOMParser {
      parseFromString(_str, mime) {
        parsedMimeType = mime;
        return {
          body: {
            querySelector(sel) {
              return sel === "svg" ? mockRootSvg : null;
            },
          },
        };
      }
    }
  );
  const htmlSvg = mmDomWin.CoopadMermaid.sanitizeMermaidSvg(
    "<svg><foreignObject><div><b>Netgear</b><br>Wi-Fi</div></foreignObject></svg>"
  );
  assert.strictEqual(parsedMimeType, "text/html", "Mermaid SVG sanitizer must parse as text/html");
  assert.ok(htmlSvg.includes("<b>Netgear</b><br>Wi-Fi"), "sanitizer must preserve HTML5 <br> inside foreignObject");
  assert.ok(!mockStyleEl.textContent.includes("https://evil.example"), "sanitizer must strip external CSS url()");
  assert.ok(!mockStyleEl.textContent.includes("</style>"), "sanitizer must escape < inside <style> text");
}

console.log("All frontend tests passed!");
