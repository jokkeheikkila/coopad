import assert from "node:assert/strict";
import fs from "node:fs";
import { webcrypto } from "node:crypto";

const diagramsJs = fs.readFileSync(new URL("../static/diagrams.js", import.meta.url), "utf8");
const appJs = fs.readFileSync(new URL("../static/app.js", import.meta.url), "utf8");
const pileJs = fs.readFileSync(new URL("../static/pile.js", import.meta.url), "utf8");

// Verify overall syntax of all frontend modules first.
new Function(diagramsJs);
new Function(appJs);
new Function(pileJs);

// Load CoopadDiagrams directly from static/diagrams.js.
const stubWindow = {};
new Function("window", diagramsJs)(stubWindow);
const diagHelpers = stubWindow.CoopadDiagrams;

// Extract pure crypto, diff, cursor, and 3-way merge functions from static/app.js.
const helpers = new Function(
  "crypto",
  "diagHelpers",
  `
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const { sanitizeDrawing } = diagHelpers;
  const LOCK_KDF = "pbkdf2-sha256";
  const LOCK_ITER = 600000;
  let padIdBytes = null;
  let padIdLockBytes = null;
  let cryptoKey = null;
  let lockState = null;
  let lastLockedEnv = null;
  ${appJs.match(/function toB64Url[\s\S]*?function randomB64Url[\s\S]*?\n  \}/)[0]}
  ${appJs.match(/async function derivePassphraseKey[\s\S]*?async function decryptPayload[\s\S]*?\n  \}/)[0]}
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
)(webcrypto, diagHelpers);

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
  const pileScope = {};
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

console.log("All frontend tests passed!");
