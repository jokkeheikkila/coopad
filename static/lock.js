(() => {
  "use strict";

  const MSG_STATE = 0x01;
  const MSG_ACK = 0x03;
  const MSG_ERROR = 0x04;
  const MSG_CONFLICT = 0x05;
  const MSG_STATE_AUTH = 0x06;
  const LOCK_KDF = "pbkdf2-sha256";
  const LOCK_ITER = 600000;
  const CHANNEL_NAME = "coopad-lock-v1";

  const enc = new TextEncoder();
  const dec = new TextDecoder();

  // 512 clean, short, memorable lowercase English words (2^9 = 512 => 9 bits/word, zero modulo bias).
  // 5 words joined by "-" = 45 bits of entropy and >= 29 characters (always >= 20 min length).
  const WORDS = (
    "acorn,agate,alder,algae,amber,amuse,anchor,angel,angle,anise,ankle,anvil,apple,apron,arbor,arena," +
    "armor,aroma,arrow,aspen,atlas,attic,audio,audit,avert,avoid,awake,award,aware,azure,bacon,badge," +
    "bagel,baker,balmy,banjo,baron,basil,basin,batch,baton,bayou,beach,beady,beard,beast,beech,begin," +
    "beige,below,bench,berry,berth,bevel,biker,birch,bison,blade,blank,blast,blaze,blend,bless,blimp," +
    "blink,bliss,block,bloom,blown,bluff,blunt,blurb,blush,board,boast,bonus,boost,booth,bough,bound," +
    "boxer,brace,braid,brain,brake,brand,brash,brass,brave,bravo,brawl,bread,break,breed,briar,brick," +
    "bride,brief,brine,bring,brink,brisk,broad,broil,broke,brood,brook,broom,broth,brown,brush,brute," +
    "buddy,budge,bugle,build,bulge,bunch,bunny,burly,burst,bushy,cabin,cable,cacao,cache,cacti,caddy," +
    "cadet,cairn,camel,cameo,canal,candy,canoe,canon,caper,carat,cargo,carol,carry,carve,catch,cater," +
    "cause,cedar,cello,chafe,chaff,chain,chair,chalk,champ,chant,chaos,chard,charm,chart,chase,chasm," +
    "cheap,check,cheek,cheer,chess,chest,chick,chief,child,chili,chill,chime,chimp,china,chirp,chive," +
    "choir,chord,chore,chose,chuck,chunk,churn,chute,cider,cigar,cinch,circa,civic,civil,clack,claim," +
    "clamp,clang,clank,clash,clasp,class,clean,clear,cleat,cleft,clerk,click,cliff,climb,cling,clink," +
    "cloak,clock,clone,close,cloth,cloud,clout,clove,clown,cluck,clump,clung,coach,coast,cobra,cocoa," +
    "colon,color,comet,comic,comma,conch,condo,coral,corgi,corny,couch,could,count,coupe,court,coven," +
    "cover,covet,crack,craft,cramp,crane,crank,crash,crate,crave,crawl,craze,crazy,creak,cream,credo," +
    "creed,creek,creep,creme,crepe,crest,crick,cried,crier,crimp,crisp,croak,crock,crone,crony,crook," +
    "cross,crowd,crown,crude,crumb,crush,crust,crypt,cubic,cumin,curio,curly,curry,curve,curvy,cushy," +
    "cyber,cycle,daily,dairy,daisy,dally,dance,dandy,datum,daunt,dealt,debar,debit,debug,debut,decal," +
    "decor,decoy,decry,defer,deity,delay,delta,delve,demur,denim,dense,depot,depth,derby,deter,detox," +
    "deuce,diary,dicey,digit,dilly,dimly,diner,dingo,dingy,diode,dirge,disco,ditch,ditto,ditty,diver," +
    "dizzy,dodge,dodgy,dogma,doing,dolly,donor,donut,dopey,doubt,dough,douse,dowdy,dowel,downy,dowry," +
    "dozen,draft,drain,drake,drama,drank,drape,drawl,drawn,dread,dream,dress,dried,drier,drift,drill," +
    "drink,drive,droit,droll,drone,drool,droop,drove,drown,druid,dryer,dryly,duchy,dully,dumpy,dunce," +
    "dusky,dusty,dutch,duvet,dwarf,dwell,dwelt,eager,eagle,early,earth,easel,eaten,eater,ebony,eclat," +
    "edict,edify,eerie,egret,eight,eject,eking,elate,elbow,elder,elect,elegy,elfin,elide,elite,elope," +
    "elude,email,embed,ember,emcee,empty,enact,endow,enjoy,ennui,ensue,enter,entry,envoy,epoch,epoxy," +
    "equal,equip,erase,erect,erode,error,erupt,essay,ester,ether,ethic,ethos,etude,evade,event,every," +
    "evict,evoke,exact,exalt,excel,exert,exile,exist,expel,extol,extra,exult,eying,fable,facet,faint," +
    "fairy,faith,false,fancy,farce,fault,fauna,favor,feast,feign,fella,femur,fence,feral,ferry,fetch," +
    "fever,fewer,fiber,fibre,ficus,field,fiery,fifth,fifty,fight,filer,filet,filly,filmy,final,finch," +
    "finer,first,fishy,fixer,fizzy,fjord,flack,flail,flair,flake,flaky,flame,flank,flare,flash,flask"
  ).split(",");

  function toB64Url(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function fromB64Url(str) {
    const norm = str.replace(/-/g, "+").replace(/_/g, "/");
    const pad = norm.length % 4 ? "=".repeat(4 - (norm.length % 4)) : "";
    const bin = atob(norm + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function generatePassphrase(wordCount = 5) {
    const count = Math.max(4, Math.min(8, wordCount | 0));
    const mask = WORDS.length - 1; // 511
    const buf = new Uint16Array(count);
    crypto.getRandomValues(buf);
    const picked = [];
    for (let i = 0; i < count; i++) {
      picked.push(WORDS[buf[i] & mask]);
    }
    return picked.join("-");
  }

  function extractLockMeta(obj) {
    const m = obj && obj.lock && typeof obj.lock === "object"
      ? obj.lock
      : obj && obj.v === 3
      ? obj
      : null;
    if (
      m &&
      m.kdf === LOCK_KDF &&
      typeof m.salt === "string" &&
      typeof m.iv === "string" &&
      typeof m.ct === "string" &&
      Number.isInteger(m.iter) &&
      m.iter >= 100000 &&
      m.iter <= 5000000
    ) {
      return m;
    }
    return null;
  }

  function sameLock(a, b) {
    return Boolean(a && b && a.saltB64 && a.saltB64 === b.saltB64 && a.iter === b.iter);
  }

  function matchesLockMeta(lockState, meta) {
    return Boolean(
      lockState &&
      lockState.key &&
      meta &&
      lockState.saltB64 === meta.salt &&
      lockState.iter === meta.iter
    );
  }

  async function sha256Labeled(label, rawBytes) {
    const prefix = enc.encode(label);
    const data = new Uint8Array(prefix.length + rawBytes.length);
    data.set(prefix, 0);
    data.set(rawBytes, prefix.length);
    return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  }

  async function deriveEntityKeys(kind, keyStr) {
    if (typeof keyStr !== "string" || !keyStr) throw new Error("missing key");
    if (keyStr.startsWith("r.")) {
      return { readOnly: true, outerKey: null, editKey: null, writeToken: null };
    }
    if (keyStr.startsWith("e.")) {
      const seedBytes = fromB64Url(keyStr.slice(2));
      if (seedBytes.length !== 32) throw new Error("wrong key length");
      if (kind === "pad") {
        const readKeyBytes = await sha256Labeled("coopad:read:", seedBytes);
        const tokenBytes = await sha256Labeled("coopad:write:", seedBytes);
        const outerKey = await crypto.subtle.importKey(
          "raw",
          readKeyBytes,
          { name: "AES-GCM" },
          false,
          ["encrypt", "decrypt"]
        );
        return { readOnly: false, outerKey, editKey: null, writeToken: tokenBytes };
      }
      const readKeyBytes = await sha256Labeled("coopad:pile-read:", seedBytes);
      const editKeyBytes = await sha256Labeled("coopad:pile-edit:", seedBytes);
      const tokenBytes = await sha256Labeled("coopad:pile-write:", seedBytes);
      const outerKey = await crypto.subtle.importKey(
        "raw",
        readKeyBytes,
        { name: "AES-GCM" },
        false,
        ["encrypt", "decrypt"]
      );
      const editKey = await crypto.subtle.importKey(
        "raw",
        editKeyBytes,
        { name: "AES-GCM" },
        false,
        ["encrypt", "decrypt"]
      );
      return { readOnly: false, outerKey, editKey, writeToken: tokenBytes };
    }
    const rawBytes = fromB64Url(keyStr);
    if (rawBytes.length !== 32) throw new Error("wrong key length");
    const outerKey = await crypto.subtle.importKey(
      "raw",
      rawBytes,
      { name: "AES-GCM" },
      false,
      ["encrypt", "decrypt"]
    );
    return { readOnly: false, outerKey, editKey: null, writeToken: null };
  }

  async function extractPilePadsFromBody(body, pileId, editKey) {
    if (!body || typeof body !== "object") return [];
    if (body.v === 2 && Array.isArray(body.pads)) {
      let editKeys = null;
      if (
        editKey &&
        body.editBox &&
        typeof body.editBox.iv === "string" &&
        typeof body.editBox.ct === "string"
      ) {
        try {
          const editIv = fromB64Url(body.editBox.iv);
          const editCt = fromB64Url(body.editBox.ct);
          if (editIv.length === 12 && editCt.length >= 16) {
            const plain = await crypto.subtle.decrypt(
              { name: "AES-GCM", iv: editIv, additionalData: enc.encode("pile-edit|" + pileId) },
              editKey,
              editCt
            );
            const obj = JSON.parse(dec.decode(plain));
            if (obj && obj.keys && typeof obj.keys === "object") editKeys = obj.keys;
          }
        } catch (_) {}
      }
      const out = [];
      for (const vp of body.pads) {
        if (!vp || typeof vp !== "object" || typeof vp.id !== "string") continue;
        const k = editKeys && typeof editKeys[vp.id] === "string" ? editKeys[vp.id] : "";
        if (k && !k.startsWith("r.")) out.push({ id: vp.id, k });
      }
      return out;
    }
    if (Array.isArray(body.pads)) {
      return body.pads
        .filter((p) => p && typeof p.id === "string" && typeof p.k === "string" && !p.k.startsWith("r."))
        .map((p) => ({ id: p.id, k: p.k }));
    }
    return [];
  }

  async function makeEmptyEntityBody(kind, id, editKey) {
    if (kind === "pad") return { b: "" };
    if (editKey) {
      const editIv = new Uint8Array(12);
      crypto.getRandomValues(editIv);
      const editCt = new Uint8Array(
        await crypto.subtle.encrypt(
          { name: "AES-GCM", iv: editIv, additionalData: enc.encode("pile-edit|" + id) },
          editKey,
          enc.encode(JSON.stringify({ keys: {} }))
        )
      );
      return { v: 2, pads: [], editBox: { iv: toB64Url(editIv), ct: toB64Url(editCt) } };
    }
    return { pads: [] };
  }

  async function encryptOuter(envObj, outerKey, outerAadBytes) {
    const iv = new Uint8Array(12);
    crypto.getRandomValues(iv);
    const ct = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: outerAadBytes },
        outerKey,
        enc.encode(JSON.stringify(envObj))
      )
    );
    const out = new Uint8Array(12 + ct.length);
    out.set(iv, 0);
    out.set(ct, 12);
    return out;
  }

  // Pure cryptographic state transition for cascading a lock/unlock onto a Pad or Pile.
  // Never mutates the entity's inner body and never overwrites a child's custom passphrase.
  async function transformEntityCiphertext({
    kind,
    id,
    outerKey,
    editKey = null,
    ciphertext,
    targetLock = null,
    prevLock = null,
  }) {
    const outerAadBytes = enc.encode(kind === "pile" ? "pile|" + id : id);
    const lockAadBytes = enc.encode(kind === "pile" ? "pile-lock|" + id : id + "|lock");

    let parsed = null;
    const isEmpty = !ciphertext || ciphertext.length === 0;
    if (!isEmpty) {
      if (ciphertext.length < 28) throw new Error("ciphertext truncated");
      const iv = ciphertext.subarray(0, 12);
      const ct = ciphertext.subarray(12);
      const plain = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv, additionalData: outerAadBytes },
        outerKey,
        ct
      );
      parsed = JSON.parse(dec.decode(plain));
    }

    const existingMeta = parsed ? extractLockMeta(parsed) : null;

    if (targetLock && targetLock.key && targetLock.saltB64) {
      if (existingMeta) {
        if (matchesLockMeta(targetLock, existingMeta)) {
          let pads = [];
          if (kind === "pile") {
            try {
              const innerPlain = await crypto.subtle.decrypt(
                { name: "AES-GCM", iv: fromB64Url(existingMeta.iv), additionalData: lockAadBytes },
                targetLock.key,
                fromB64Url(existingMeta.ct)
              );
              pads = await extractPilePadsFromBody(JSON.parse(dec.decode(innerPlain)), id, editKey);
            } catch (_) {}
          }
          return { action: "skip", pads };
        }
        // Child has its own distinct passphrase — do not touch it.
        return { action: "custom-locked", pads: [] };
      }

      const body = parsed || (await makeEmptyEntityBody(kind, id, editKey));
      const pads = kind === "pile" ? await extractPilePadsFromBody(body, id, editKey) : [];

      const innerIv = new Uint8Array(12);
      crypto.getRandomValues(innerIv);
      const innerCt = new Uint8Array(
        await crypto.subtle.encrypt(
          { name: "AES-GCM", iv: innerIv, additionalData: lockAadBytes },
          targetLock.key,
          enc.encode(JSON.stringify(body))
        )
      );
      const lockedEnv = {
        lock: {
          kdf: LOCK_KDF,
          iter: targetLock.iter,
          salt: targetLock.saltB64,
          iv: toB64Url(innerIv),
          ct: toB64Url(innerCt),
        },
      };
      const outCt = await encryptOuter(lockedEnv, outerKey, outerAadBytes);
      return { action: "save", ciphertext: outCt, pads };
    }

    // Unlocking (targetLock === null): only remove locks matching prevLock.
    if (!existingMeta) {
      const pads = kind === "pile" && parsed ? await extractPilePadsFromBody(parsed, id, editKey) : [];
      return { action: "skip", pads };
    }
    if (!matchesLockMeta(prevLock, existingMeta)) {
      return { action: "custom-locked", pads: [] };
    }

    const innerIv = fromB64Url(existingMeta.iv);
    const innerCt = fromB64Url(existingMeta.ct);
    const innerPlain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: innerIv, additionalData: lockAadBytes },
      prevLock.key,
      innerCt
    );
    const body = JSON.parse(dec.decode(innerPlain));
    const pads = kind === "pile" ? await extractPilePadsFromBody(body, id, editKey) : [];
    const outCt = await encryptOuter(body, outerKey, outerAadBytes);
    return { action: "save", ciphertext: outCt, pads };
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  async function fetchSessionTicket(kind, id) {
    const url = (kind === "pile" ? "/pile/session/" : "/session/") + encodeURIComponent(id);
    let backoff = 600;
    for (let attempt = 0; attempt < 5; attempt++) {
      const res = await fetch(url, {
        method: "POST",
        credentials: "same-origin",
        headers: { "X-Coopad-Client": "1" },
      });
      if (res.ok) {
        const ticket = (await res.text()).trim();
        if (ticket) return ticket;
      }
      if (res.status === 429 && attempt < 4) {
        await sleep(backoff);
        backoff = Math.min(backoff * 1.5, 2500);
        continue;
      }
      throw new Error("session " + res.status);
    }
    throw new Error("session rate limited");
  }

  function buildSaveFrame(version, writeToken, ct) {
    if (writeToken) {
      const frame = new Uint8Array(9 + writeToken.length + ct.length);
      frame[0] = MSG_STATE_AUTH;
      new DataView(frame.buffer).setBigUint64(1, BigInt(version), false);
      frame.set(writeToken, 9);
      frame.set(ct, 9 + writeToken.length);
      return frame;
    }
    const frame = new Uint8Array(9 + ct.length);
    frame[0] = MSG_STATE;
    new DataView(frame.buffer).setBigUint64(1, BigInt(version), false);
    frame.set(ct, 9);
    return frame;
  }

  // Opens a single short-lived WS to one Pad or Pile, applies transformEntityCiphertext
  // with conflict & rate-limit retry, and closes the socket immediately.
  async function cascadeSingleEntity({ kind, id, k, targetLock = null, prevLock = null }) {
    const derived = await deriveEntityKeys(kind, k);
    if (derived.readOnly || !derived.outerKey) {
      return { status: "skipped", pads: [] };
    }

    const ticket = await fetchSessionTicket(kind, id);
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const wsPath = (kind === "pile" ? "/pile/ws/" : "/ws/") + encodeURIComponent(id);
    const wsUrl = proto + "//" + location.host + wsPath + "?t=" + encodeURIComponent(ticket);

    return new Promise((resolve, reject) => {
      const socket = new WebSocket(wsUrl);
      socket.binaryType = "arraybuffer";
      let settled = false;
      let conflicts = 0;
      let rateRetries = 0;
      let lastPads = [];
      let lastFrame = null;

      const timer = setTimeout(() => {
        finish(new Error("timeout"));
      }, 15000);

      function finish(err, result) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          socket.onclose = null;
          socket.onmessage = null;
          socket.onerror = null;
          socket.close();
        } catch (_) {}
        if (err) reject(err);
        else resolve(result);
      }

      async function handleState(version, ctBytes) {
        try {
          const res = await transformEntityCiphertext({
            kind,
            id,
            outerKey: derived.outerKey,
            editKey: derived.editKey,
            ciphertext: ctBytes,
            targetLock,
            prevLock,
          });
          lastPads = res.pads || [];
          if (res.action === "skip") {
            finish(null, { status: "skipped", pads: lastPads });
            return;
          }
          if (res.action === "custom-locked") {
            finish(null, { status: "custom-locked", pads: [] });
            return;
          }
          lastFrame = buildSaveFrame(version, derived.writeToken, res.ciphertext);
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(lastFrame);
          } else {
            finish(new Error("socket closed"));
          }
        } catch (err) {
          finish(err);
        }
      }

      socket.onmessage = (ev) => {
        if (!(ev.data instanceof ArrayBuffer) || settled) return;
        const buf = new Uint8Array(ev.data);
        if (buf.length < 1) return;
        const msgKind = buf[0];
        const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

        if (msgKind === MSG_STATE && buf.length >= 29) {
          const version = Number(dv.getBigUint64(1, false));
          void handleState(version, buf.subarray(29));
        } else if (msgKind === MSG_CONFLICT && buf.length >= 29) {
          if (++conflicts > 4) {
            finish(new Error("conflict limit"));
            return;
          }
          const version = Number(dv.getBigUint64(1, false));
          void handleState(version, buf.subarray(29));
        } else if (msgKind === MSG_ACK) {
          finish(null, { status: "updated", pads: lastPads });
        } else if (msgKind === MSG_ERROR) {
          const msg = dec.decode(buf.subarray(1));
          if (/too many/i.test(msg) && ++rateRetries <= 3 && lastFrame) {
            setTimeout(() => {
              if (!settled && socket.readyState === WebSocket.OPEN) {
                socket.send(lastFrame);
              }
            }, 2100);
            return;
          }
          finish(new Error(msg || "server error"));
        }
      };

      socket.onerror = () => finish(new Error("ws error"));
      socket.onclose = () => {
        if (!settled) finish(new Error("ws closed"));
      };
    });
  }

  async function cascadeLockToPads({
    pads,
    skipPadId = "",
    targetLock = null,
    prevLock = null,
    onProgress = null,
  }) {
    const queue = [];
    const seen = new Set();
    if (skipPadId) seen.add(skipPadId);
    for (const p of pads || []) {
      if (!p || !p.id || !p.k || p.k.startsWith("r.") || seen.has(p.id)) continue;
      seen.add(p.id);
      queue.push({ id: p.id, k: p.k });
    }
    const summary = { updated: 0, skipped: 0, customLocked: 0, failed: 0 };
    const total = queue.length;
    for (let i = 0; i < total; i++) {
      if (onProgress) onProgress({ done: i, total, phase: "pads" });
      try {
        const r = await cascadeSingleEntity({
          kind: "pad",
          id: queue[i].id,
          k: queue[i].k,
          targetLock,
          prevLock,
        });
        if (r.status === "updated") summary.updated++;
        else if (r.status === "custom-locked") summary.customLocked++;
        else summary.skipped++;
      } catch (_) {
        summary.failed++;
      }
    }
    if (onProgress) onProgress({ done: total, total, phase: "pads" });
    return summary;
  }

  async function cascadeLockToBox({
    piles,
    targetLock = null,
    prevLock = null,
    onProgress = null,
  }) {
    const pileQueue = [];
    const seenPiles = new Set();
    for (const p of piles || []) {
      if (!p || !p.id || !p.k || p.k.startsWith("r.") || seenPiles.has(p.id)) continue;
      seenPiles.add(p.id);
      pileQueue.push({ id: p.id, k: p.k });
    }

    const summary = {
      pilesUpdated: 0,
      padsUpdated: 0,
      skipped: 0,
      customLocked: 0,
      failed: 0,
    };
    const padQueue = [];
    const seenPads = new Set();

    for (let i = 0; i < pileQueue.length; i++) {
      if (onProgress) {
        onProgress({ done: i, total: pileQueue.length, phase: "piles" });
      }
      try {
        const r = await cascadeSingleEntity({
          kind: "pile",
          id: pileQueue[i].id,
          k: pileQueue[i].k,
          targetLock,
          prevLock,
        });
        if (r.status === "updated") summary.pilesUpdated++;
        else if (r.status === "custom-locked") summary.customLocked++;
        else summary.skipped++;

        for (const pad of r.pads || []) {
          if (pad && pad.id && pad.k && !pad.k.startsWith("r.") && !seenPads.has(pad.id)) {
            seenPads.add(pad.id);
            padQueue.push(pad);
          }
        }
      } catch (_) {
        summary.failed++;
      }
    }

    for (let i = 0; i < padQueue.length; i++) {
      if (onProgress) {
        onProgress({
          done: pileQueue.length + i,
          total: pileQueue.length + padQueue.length,
          phase: "pads",
        });
      }
      try {
        const r = await cascadeSingleEntity({
          kind: "pad",
          id: padQueue[i].id,
          k: padQueue[i].k,
          targetLock,
          prevLock,
        });
        if (r.status === "updated") summary.padsUpdated++;
        else if (r.status === "custom-locked") summary.customLocked++;
        else summary.skipped++;
      } catch (_) {
        summary.failed++;
      }
    }

    if (onProgress) {
      const total = pileQueue.length + padQueue.length;
      onProgress({ done: total, total, phase: "done" });
    }
    return summary;
  }

  // Same-origin RAM-only BroadcastChannel for Box -> Pile (and Pile -> standalone Pad)
  // non-extractable CryptoKey handoff.
  function registerParentResponder(handler) {
    if (typeof BroadcastChannel !== "function") return () => {};
    let ch = null;
    try {
      ch = new BroadcastChannel(CHANNEL_NAME);
      ch.onmessage = (ev) => {
        const msg = ev.data;
        if (!msg || msg.type !== "lock-req" || typeof msg.reqId !== "string") return;
        const lock = handler(msg);
        if (lock && lock.key && lock.saltB64 && lock.iter) {
          ch.postMessage({
            type: "lock-res",
            reqId: msg.reqId,
            lock: { key: lock.key, saltB64: lock.saltB64, iter: lock.iter },
          });
        }
      };
    } catch (_) {
      return () => {};
    }
    return () => {
      try { ch.close(); } catch (_) {}
    };
  }

  function requestParentLock({ kind, id, saltB64 = "", timeoutMs = 150 }) {
    if (typeof BroadcastChannel !== "function") return Promise.resolve(null);
    return new Promise((resolve) => {
      let ch = null;
      let done = false;
      const reqBytes = new Uint8Array(8);
      crypto.getRandomValues(reqBytes);
      const reqId = toB64Url(reqBytes);

      const finish = (val) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (ch) {
          try { ch.close(); } catch (_) {}
        }
        resolve(val);
      };

      const timer = setTimeout(() => finish(null), timeoutMs);
      try {
        ch = new BroadcastChannel(CHANNEL_NAME);
        ch.onmessage = (ev) => {
          const msg = ev.data;
          if (!msg || msg.type !== "lock-res" || msg.reqId !== reqId) return;
          const lock = msg.lock;
          if (!lock || !lock.key || !lock.saltB64 || !lock.iter) return;
          if (saltB64 && lock.saltB64 !== saltB64) return;
          finish(lock);
        };
        ch.postMessage({ type: "lock-req", reqId, kind, id, saltB64 });
      } catch (_) {
        finish(null);
      }
    });
  }

  const COPY_ICON =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
  const CHECK_ICON =
    '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';

  function bindPassphraseGenerator({
    genBtn,
    copyBtn,
    passInput,
    confirmInput,
    setVisibility,
    onUpdate,
  }) {
    let copyTimer = null;
    const resetCopyIndicator = () => {
      if (copyTimer) {
        clearTimeout(copyTimer);
        copyTimer = null;
      }
      if (copyBtn) {
        copyBtn.innerHTML = COPY_ICON;
        copyBtn.classList.remove("copied");
        copyBtn.title = "Copy passphrase";
        copyBtn.setAttribute("aria-label", "Copy passphrase");
      }
    };

    if (genBtn) {
      genBtn.addEventListener("click", () => {
        resetCopyIndicator();
        const phrase = generatePassphrase(5);
        passInput.value = phrase;
        confirmInput.value = phrase;
        if (setVisibility) setVisibility(true);
        if (onUpdate) onUpdate();
        passInput.focus();
        passInput.select();
      });
    }
    if (copyBtn) {
      copyBtn.addEventListener("click", async () => {
        const val = passInput.value;
        if (!val) return;
        let ok = false;
        try {
          await navigator.clipboard.writeText(val);
          ok = true;
        } catch (_) {
          passInput.focus();
          passInput.select();
        }
        if (ok) {
          copyBtn.innerHTML = CHECK_ICON;
          copyBtn.classList.add("copied");
          copyBtn.title = "Copied!";
          copyBtn.setAttribute("aria-label", "Passphrase copied");
          if (copyTimer) clearTimeout(copyTimer);
          copyTimer = setTimeout(resetCopyIndicator, 1500);
        }
      });
    }
    return resetCopyIndicator;
  }

  window.CoopadLock = {
    LOCK_KDF,
    LOCK_ITER,
    WORDS,
    generatePassphrase,
    extractLockMeta,
    sameLock,
    matchesLockMeta,
    deriveEntityKeys,
    transformEntityCiphertext,
    cascadeSingleEntity,
    cascadeLockToPads,
    cascadeLockToBox,
    registerParentResponder,
    requestParentLock,
    bindPassphraseGenerator,
  };
})();
