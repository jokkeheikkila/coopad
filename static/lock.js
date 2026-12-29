(() => {
  "use strict";

  const MSG_STATE = 0x01;
  const MSG_PEERS = 0x02;
  const MSG_ACK = 0x03;
  const MSG_ERROR = 0x04;
  const MSG_CONFLICT = 0x05;
  const MSG_STATE_AUTH = 0x06;
  const MIN_PASSPHRASE_LEN = 20;
  const LOCK_KDF = "pbkdf2-sha256";
  const LOCK_ITER = 600000;
  const MAX_LOCK_ITER = 1500000;
  const CHANNEL_NAME = "coopad-lock-v1";

  const enc = new TextEncoder();
  const dec = new TextDecoder();

  // 512 clean, short, memorable lowercase English words (2^9 = 512 => 9 bits/word, zero modulo bias).
  // 6 words joined by "-" = 54 bits of entropy and >= 29 characters (always >= 20 min length).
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

  const ICONS = Object.freeze({
    SUN: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>',
    MOON: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>',
    LOCK_OPEN: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>',
    LOCK_CLOSED: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
    EYE: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>',
    EYE_OFF: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" y1="2" x2="22" y2="22"/></svg>',
    GRIP: '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="9" cy="6" r="1.8"/><circle cx="15" cy="6" r="1.8"/><circle cx="9" cy="12" r="1.8"/><circle cx="15" cy="12" r="1.8"/><circle cx="9" cy="18" r="1.8"/><circle cx="15" cy="18" r="1.8"/></svg>',
    EDIT: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>',
    TAG: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>',
    ARCHIVE: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="5" x2="12" y2="19"/><polyline points="19 12 12 19 5 12"/></svg>',
    UNARCHIVE: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/></svg>',
    DEL: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
    COPY: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    CHECK: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>',
    TOAST_CHECK: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="var(--ok)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>',
  });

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

  function randomB64Url(numBytes) {
    const buf = new Uint8Array(numBytes);
    crypto.getRandomValues(buf);
    return toB64Url(buf);
  }

  function isValidId(id) {
    return typeof id === "string" && /^[A-Za-z0-9_-]{16,32}$/.test(id);
  }

  function isValidRawKeyB64(keyB64) {
    if (typeof keyB64 !== "string" || !/^[A-Za-z0-9_-]{43,44}$/.test(keyB64)) {
      return false;
    }
    try {
      return fromB64Url(keyB64).length === 32;
    } catch (_) {
      return false;
    }
  }

  function isValidKeyB64(keyStr) {
    if (typeof keyStr !== "string") return false;
    if (keyStr.startsWith("e.") || keyStr.startsWith("r.")) {
      return isValidRawKeyB64(keyStr.slice(2));
    }
    return isValidRawKeyB64(keyStr);
  }

  function pad2(n) {
    return n < 10 ? "0" + n : String(n);
  }

  function formatTs(sec) {
    if (!(sec > 0)) return "";
    const d = new Date(sec * 1000);
    return (
      d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) +
      " " + pad2(d.getHours()) + ":" + pad2(d.getMinutes())
    );
  }

  function reorderById(items, fromId, toId, after) {
    if (!Array.isArray(items) || !fromId || !toId || fromId === toId) return null;
    const fromIdx = items.findIndex((p) => p.id === fromId);
    const toIdx = items.findIndex((p) => p.id === toId);
    if (fromIdx === -1 || toIdx === -1) return null;
    const next = items.slice();
    const [moved] = next.splice(fromIdx, 1);
    let insertIdx = next.findIndex((p) => p.id === toId);
    if (insertIdx === -1) return null;
    if (after) insertIdx += 1;
    if (insertIdx === fromIdx) return null;
    next.splice(insertIdx, 0, moved);
    return next;
  }

  function generatePassphrase(wordCount = 6) {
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
      m.iter <= MAX_LOCK_ITER
    ) {
      return m;
    }
    return null;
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

  async function derivePassphraseKey(passphrase, saltBytes, iter) {
    const baseKey = await crypto.subtle.importKey(
      "raw",
      enc.encode(passphrase),
      "PBKDF2",
      false,
      ["deriveKey"]
    );
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", salt: saltBytes, iterations: iter, hash: "SHA-256" },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
  }

  async function deriveChildReadKeyB64(childKind, keyStr) {
    if (typeof keyStr !== "string") return "";
    const label = childKind === "pile" ? "coopad:pile-read:" : "coopad:read:";
    if (keyStr.startsWith("e.")) {
      const seedBytes = fromB64Url(keyStr.slice(2));
      if (seedBytes.length !== 32) return "";
      const readKeyBytes = await sha256Labeled(label, seedBytes);
      return "r." + toB64Url(readKeyBytes);
    }
    if (keyStr.startsWith("r.") && isValidRawKeyB64(keyStr.slice(2))) {
      return keyStr;
    }
    // Legacy raw keys have no server-enforced read-only key; never leak them to view-only containers.
    return "";
  }

  async function deriveScopedKeys(kind, keyStr) {
    if (typeof keyStr !== "string" || !keyStr) throw new Error("missing key");
    const prefix = kind === "box" ? "coopad:box-" : kind === "pile" ? "coopad:pile-" : "coopad:";
    const hasEditBox = kind === "pile" || kind === "box";

    if (keyStr.startsWith("e.")) {
      const seedBytes = fromB64Url(keyStr.slice(2));
      if (seedBytes.length !== 32) throw new Error("wrong key length");
      const readKeyBytes = await sha256Labeled(prefix + "read:", seedBytes);
      const tokenBytes = await sha256Labeled(prefix + "write:", seedBytes);
      const readKey = await crypto.subtle.importKey(
        "raw",
        readKeyBytes,
        { name: "AES-GCM" },
        false,
        ["encrypt", "decrypt"]
      );
      let editKey = null;
      if (hasEditBox) {
        const editKeyBytes = await sha256Labeled(prefix + "edit:", seedBytes);
        editKey = await crypto.subtle.importKey(
          "raw",
          editKeyBytes,
          { name: "AES-GCM" },
          false,
          ["encrypt", "decrypt"]
        );
      }
      return {
        key: readKey,
        readKey,
        outerKey: readKey,
        editKey,
        readKeyB64: toB64Url(readKeyBytes),
        writeToken: tokenBytes,
        readOnly: false,
        canShareReadOnly: true,
      };
    }

    if (keyStr.startsWith("r.")) {
      const rawKey = keyStr.slice(2);
      const readKeyBytes = fromB64Url(rawKey);
      if (readKeyBytes.length !== 32) throw new Error("wrong key length");
      const readKey = await crypto.subtle.importKey(
        "raw",
        readKeyBytes,
        { name: "AES-GCM" },
        false,
        ["decrypt"]
      );
      return {
        key: readKey,
        readKey,
        outerKey: null,
        editKey: null,
        readKeyB64: rawKey,
        writeToken: null,
        readOnly: true,
        canShareReadOnly: false,
      };
    }

    const rawBytes = fromB64Url(keyStr);
    if (rawBytes.length !== 32) throw new Error("wrong key length");
    const readKey = await crypto.subtle.importKey(
      "raw",
      rawBytes,
      { name: "AES-GCM" },
      false,
      ["encrypt", "decrypt"]
    );
    return {
      key: readKey,
      readKey,
      outerKey: readKey,
      editKey: null,
      readKeyB64: "",
      writeToken: null,
      readOnly: false,
      canShareReadOnly: false,
    };
  }

  function aadForKind(kind, id) {
    if (kind === "box") {
      return {
        outer: enc.encode("box|" + id),
        lock: enc.encode("box-lock|" + id),
        edit: enc.encode("box-edit|" + id),
      };
    }
    if (kind === "pile") {
      return {
        outer: enc.encode("pile|" + id),
        lock: enc.encode("pile-lock|" + id),
        edit: enc.encode("pile-edit|" + id),
      };
    }
    return {
      outer: enc.encode(id),
      lock: enc.encode(id + "|lock"),
      edit: null,
    };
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
    const listField = kind === "box" ? "piles" : "pads";
    const editAad = aadForKind(kind, id).edit;
    if (editKey && editAad) {
      const editIv = new Uint8Array(12);
      crypto.getRandomValues(editIv);
      const editCt = new Uint8Array(
        await crypto.subtle.encrypt(
          { name: "AES-GCM", iv: editIv, additionalData: editAad },
          editKey,
          enc.encode(JSON.stringify({ keys: {} }))
        )
      );
      return { v: 2, [listField]: [], editBox: { iv: toB64Url(editIv), ct: toB64Url(editCt) } };
    }
    return kind === "box" ? { v: 1, piles: [] } : { pads: [] };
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

  async function wrapWithLock(bodyObj, activeLock, lockAadBytes) {
    if (!activeLock || !activeLock.key || !activeLock.saltB64) {
      return { env: bodyObj, lockMeta: null };
    }
    const innerIv = new Uint8Array(12);
    crypto.getRandomValues(innerIv);
    const innerCt = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: "AES-GCM", iv: innerIv, additionalData: lockAadBytes },
        activeLock.key,
        enc.encode(JSON.stringify(bodyObj))
      )
    );
    const lockMeta = {
      kdf: LOCK_KDF,
      iter: activeLock.iter,
      salt: activeLock.saltB64,
      iv: toB64Url(innerIv),
      ct: toB64Url(innerCt),
    };
    return { env: { lock: lockMeta }, lockMeta };
  }

  async function decryptEditKeysMap(editBox, editKey, editAadBytes) {
    if (
      !editKey ||
      !editAadBytes ||
      !editBox ||
      typeof editBox.iv !== "string" ||
      typeof editBox.ct !== "string"
    ) {
      return null;
    }
    const editIv = fromB64Url(editBox.iv);
    const editCt = fromB64Url(editBox.ct);
    if (editIv.length !== 12 || editCt.length < 16) return null;
    const editPlain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: editIv, additionalData: editAadBytes },
      editKey,
      editCt
    );
    const editObj = JSON.parse(dec.decode(editPlain));
    return editObj && editObj.keys && typeof editObj.keys === "object" ? editObj.keys : null;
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
    const aads = aadForKind(kind, id);
    const outerAadBytes = aads.outer;
    const lockAadBytes = aads.lock;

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
      const { env } = await wrapWithLock(body, targetLock, lockAadBytes);
      const outCt = await encryptOuter(env, outerKey, outerAadBytes);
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

  function routePrefixForKind(kind) {
    if (kind === "box") return "/box";
    if (kind === "pile") return "/pile";
    return "";
  }

  async function fetchSessionTicket(kind, id) {
    const url = routePrefixForKind(kind) + "/session/" + encodeURIComponent(id);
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

  // Ensures a newly created `#e.` entity has version >= 1 and its `write_hash` registered on the
  // server immediately so read-only (`#r.`) viewers can never claim write ownership via TOFU.
  async function ensureEntityInitialized({ kind, id, k, activeLock = null }) {
    const derived = await deriveScopedKeys(kind, k);
    if (derived.readOnly || !derived.outerKey || !derived.writeToken) {
      return { status: "skipped" };
    }

    const ticket = await fetchSessionTicket(kind, id);
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const wsPath = routePrefixForKind(kind) + "/ws/" + encodeURIComponent(id);
    const wsUrl = proto + "//" + location.host + wsPath + "?t=" + encodeURIComponent(ticket);

    return new Promise((resolve, reject) => {
      const socket = new WebSocket(wsUrl);
      socket.binaryType = "arraybuffer";
      let settled = false;
      let rateRetries = 0;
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

      socket.onmessage = async (ev) => {
        if (!(ev.data instanceof ArrayBuffer) || settled) return;
        const buf = new Uint8Array(ev.data);
        if (buf.length < 1) return;
        const msgKind = buf[0];
        const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

        if (msgKind === MSG_STATE && buf.length >= 29) {
          const version = Number(dv.getBigUint64(1, false));
          if (version > 0) {
            if (activeLock && activeLock.key && activeLock.saltB64) {
              try {
                const res = await transformEntityCiphertext({
                  kind,
                  id,
                  outerKey: derived.outerKey,
                  editKey: derived.editKey,
                  ciphertext: buf.subarray(29),
                  targetLock: activeLock,
                });
                if (res.action === "save" && socket.readyState === WebSocket.OPEN) {
                  lastFrame = buildSaveFrame(version, derived.writeToken, res.ciphertext);
                  socket.send(lastFrame);
                  return;
                }
              } catch (_) {}
            }
            finish(null, { status: "already-initialized" });
            return;
          }

          try {
            const aads = aadForKind(kind, id);
            const body = await makeEmptyEntityBody(kind, id, derived.editKey);
            const { env } = await wrapWithLock(body, activeLock, aads.lock);
            const ct = await encryptOuter(env, derived.outerKey, aads.outer);
            lastFrame = buildSaveFrame(0, derived.writeToken, ct);
            if (socket.readyState === WebSocket.OPEN) {
              socket.send(lastFrame);
            } else {
              finish(new Error("socket closed"));
            }
          } catch (err) {
            finish(err);
          }
        } else if (msgKind === MSG_ACK || msgKind === MSG_CONFLICT) {
          finish(null, { status: "initialized" });
        } else if (msgKind === MSG_ERROR) {
          const msg = dec.decode(buf.subarray(1));
          if (/rate limit|too many/i.test(msg) && ++rateRetries <= 3 && lastFrame) {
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

  // Opens a single short-lived WS to one Pad or Pile, applies transformEntityCiphertext
  // with conflict & rate-limit retry, and closes the socket immediately.
  async function cascadeSingleEntity({ kind, id, k, targetLock = null, prevLock = null }) {
    const derived = await deriveScopedKeys(kind, k);
    if (derived.readOnly || !derived.outerKey) {
      return { status: "skipped", pads: [] };
    }

    const ticket = await fetchSessionTicket(kind, id);
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const wsPath = routePrefixForKind(kind) + "/ws/" + encodeURIComponent(id);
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
          if (/rate limit|too many/i.test(msg) && ++rateRetries <= 3 && lastFrame) {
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
      const reqId = randomB64Url(8);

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

  function createToastController(toastEl, durationMs = 2000) {
    let toastTimer = null;
    return function showToast(msg, anchorEl) {
      if (!toastEl) return;
      toastEl.innerHTML = ICONS.TOAST_CHECK;
      const span = document.createElement("span");
      span.textContent = msg;
      toastEl.appendChild(span);
      const pad = 12;
      const w = toastEl.offsetWidth;
      const h = toastEl.offsetHeight;
      let left = (window.innerWidth - w) / 2;
      let top = 16;
      if (anchorEl && anchorEl.getBoundingClientRect) {
        const r = anchorEl.getBoundingClientRect();
        if (r.width > 0 || r.height > 0) {
          left = r.left + r.width / 2 - w / 2;
          top = r.top - h - 14;
        }
      }
      left = Math.max(pad, Math.min(window.innerWidth - w - pad, left));
      top = Math.max(pad, Math.min(window.innerHeight - h - pad, top));
      toastEl.style.left = Math.round(left) + "px";
      toastEl.style.top = Math.round(top) + "px";
      toastEl.classList.add("show");
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        toastEl.classList.remove("show");
        toastTimer = null;
      }, durationMs);
    };
  }

  async function copyOrShareUrl({
    url,
    title = "coopad",
    copiedMsg = "Link copied",
    showToast = null,
    anchorEl = null,
    promptLabel = "Copy this private URL:",
  }) {
    const isTouchDevice =
      (typeof window !== "undefined" &&
        window.matchMedia &&
        window.matchMedia("(pointer: coarse)").matches) ||
      /Android|iPhone|iPad|iPod/i.test((typeof navigator !== "undefined" && navigator.userAgent) || "");
    if (isTouchDevice && typeof navigator !== "undefined" && typeof navigator.share === "function") {
      try {
        await navigator.share({ title, url });
        if (copiedMsg && showToast) showToast(copiedMsg, anchorEl);
        return;
      } catch (err) {
        if (err && err.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      if (showToast) showToast(copiedMsg, anchorEl);
    } catch (_) {
      prompt(promptLabel, url);
    }
  }

  function bindBackdropClose(dialogEl, onBackdropClick) {
    if (!dialogEl) return;
    let backdropDown = false;
    dialogEl.addEventListener("pointerdown", (e) => {
      backdropDown = e.target === dialogEl;
    });
    dialogEl.addEventListener("click", (e) => {
      if (backdropDown && e.target === dialogEl) {
        onBackdropClick();
      }
      backdropDown = false;
    });
  }

  function bindHoldToConfirm({
    dialogEl,
    closeBtn,
    cancelBtn,
    confirmBtn,
    holdMs = 900,
    onConfirm,
  }) {
    let pendingId = "";
    let holdTimer = null;

    function cancelHold() {
      if (holdTimer) {
        clearTimeout(holdTimer);
        holdTimer = null;
      }
      confirmBtn.classList.remove("holding");
    }

    function close() {
      cancelHold();
      pendingId = "";
      if (dialogEl.open) dialogEl.close();
    }

    function startHold() {
      if (!pendingId || holdTimer) return;
      confirmBtn.classList.add("holding");
      holdTimer = setTimeout(() => {
        holdTimer = null;
        const id = pendingId;
        close();
        if (id) onConfirm(id);
      }, holdMs);
    }

    function open(id) {
      cancelHold();
      pendingId = id;
      if (!dialogEl.open) dialogEl.showModal();
      cancelBtn.focus();
    }

    closeBtn.addEventListener("click", close);
    cancelBtn.addEventListener("click", close);
    dialogEl.addEventListener("close", () => {
      cancelHold();
      pendingId = "";
    });
    bindBackdropClose(dialogEl, close);

    confirmBtn.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      startHold();
    });
    confirmBtn.addEventListener("pointerup", cancelHold);
    confirmBtn.addEventListener("pointerleave", cancelHold);
    confirmBtn.addEventListener("pointercancel", cancelHold);
    confirmBtn.addEventListener("blur", cancelHold);
    confirmBtn.addEventListener("contextmenu", (e) => e.preventDefault());
    confirmBtn.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        if (!e.repeat) startHold();
      }
    });
    confirmBtn.addEventListener("keyup", (e) => {
      if (e.key === "Enter" || e.key === " ") cancelHold();
    });
    window.addEventListener("pointerup", cancelHold);
    window.addEventListener("pointercancel", cancelHold);

    return { open, close, cancelHold };
  }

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
        copyBtn.innerHTML = ICONS.COPY;
        copyBtn.classList.remove("copied");
        copyBtn.title = "Copy passphrase";
        copyBtn.setAttribute("aria-label", "Copy passphrase");
      }
    };

    if (genBtn) {
      genBtn.addEventListener("click", () => {
        resetCopyIndicator();
        const phrase = generatePassphrase(6);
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
          copyBtn.innerHTML = ICONS.CHECK;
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

  const api = {
    MSG_STATE,
    MSG_PEERS,
    MSG_ACK,
    MSG_ERROR,
    MSG_CONFLICT,
    MSG_STATE_AUTH,
    MIN_PASSPHRASE_LEN,
    LOCK_KDF,
    LOCK_ITER,
    MAX_LOCK_ITER,
    WORDS,
    ICONS,
    toB64Url,
    fromB64Url,
    randomB64Url,
    isValidId,
    isValidRawKeyB64,
    isValidKeyB64,
    formatTs,
    reorderById,
    generatePassphrase,
    extractLockMeta,
    matchesLockMeta,
    sha256Labeled,
    derivePassphraseKey,
    deriveChildReadKeyB64,
    deriveScopedKeys,
    deriveEntityKeys: deriveScopedKeys,
    aadForKind,
    encryptOuter,
    wrapWithLock,
    decryptEditKeysMap,
    buildSaveFrame,
    transformEntityCiphertext,
    ensureEntityInitialized,
    cascadeSingleEntity,
    cascadeLockToPads,
    cascadeLockToBox,
    registerParentResponder,
    requestParentLock,
    createToastController,
    copyOrShareUrl,
    bindBackdropClose,
    bindHoldToConfirm,
    bindPassphraseGenerator,
  };

  const root = typeof window !== "undefined" && window ? window : globalThis;
  root.CoopadLock = api;
  if (typeof globalThis !== "undefined" && globalThis) {
    globalThis.CoopadLock = api;
  }
})();
