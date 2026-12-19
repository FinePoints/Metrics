const { onCall, HttpsError } = require("firebase-functions/v2/https");
const admin = require("firebase-admin");
const crypto = require("crypto");

admin.initializeApp();
const db = admin.firestore();

const APP_ID = "opdslide";
const MASTER_SESSION_MS = 12 * 60 * 60 * 1000;
const ROOM_SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_ATTEMPTS = 8;
const LOCKOUT_MS = 10 * 60 * 1000; // 10-minute cooldown after 8 failed attempts

function normalizeRoomCode(raw) {
  return String(raw || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
}

const { promisify } = require("node:util");
const derive = promisify(crypto.pbkdf2);
const ROOT = "artifacts/" + APP_ID + "/public/data";
const masterPath = ROOT + "/system/masterAdmin";
const masterSession = uid => db.doc(masterPath + "/sessions/" + uid);
const roomMeta = room => db.doc(ROOT + "/roomMeta/" + room);
const roomPath = room => ROOT + "/rooms/" + room;
const timestamp = () => admin.firestore.FieldValue.serverTimestamp();
const remove = () => admin.firestore.FieldValue.delete();
const randomHex = () => crypto.randomBytes(16).toString("hex");
const iterations = 220000;

function identity(request) {
  if (!request.auth?.uid) throw new HttpsError("unauthenticated", "Sign in first.");
  return request.auth.uid;
}

function roomName(input) {
  const room = typeof input === "string" ? input.trim().toUpperCase() : "";
  if (!/^[A-Z0-9_-]{2,128}$/.test(room))
    throw new HttpsError("invalid-argument", "Enter a valid room code.");
  return room;
}

function password(input, fresh = false) {
  const value = typeof input === "string" ? input.trim() : "";
  if (!value || value.length > 4096 || (fresh && (Array.from(value).length < 6 || value.length > 256)))
    throw new HttpsError("invalid-argument", fresh ? "Use 6 to 256 characters." : "Enter your password.");
  return value;
}

async function credentials(secret) {
  const salt = randomHex();
  const key = await derive(secret, Buffer.from(salt, "hex"), iterations, 32, "sha512");
  return { salt, passwordHash: key.toString("hex"), iterations, updatedAt: timestamp() };
}

async function matches(secret, record) {
  // Preserve the original work factor for passwords saved before 1.2.62.
  const rounds = record?.iterations ?? 120000;
  if (![120000, iterations].includes(rounds) || !/^[a-f0-9]{32}$/i.test(record?.salt) ||
      !/^[a-f0-9]{64}$/i.test(record?.passwordHash)) return false;
  const key = await derive(secret, Buffer.from(record.salt, "hex"), rounds, 32, "sha512");
  return crypto.timingSafeEqual(key, Buffer.from(record.passwordHash, "hex"));
}

function active(snapshot) {
  const expiry = snapshot.data()?.expiresAt;
  return Number.isFinite(expiry) && expiry > Date.now();
}

async function requireActiveMasterSession(uid, reader = db) {
  const ref = masterSession(uid);
  if (!active(await (reader === db ? ref.get() : reader.get(ref))))
    throw new HttpsError("permission-denied", "Sign in to Control Center again.");
}

function limitRef(...scope) {
  const key = crypto.createHash("sha256").update(JSON.stringify(scope)).digest("hex");
  return db.doc(ROOT + "/rateLimits/" + key);
}

function noteFailure(tx, snapshot, now, limit) {
  const prev = snapshot.data();
  const start = prev?.startedAt || 0;
  const count = now - start < LOCKOUT_MS ? prev.count + 1 : 1;
  tx.set(snapshot.ref, {
    startedAt: count === 1 ? now : start, count,
    lockedUntil: count >= limit ? now + LOCKOUT_MS : 0
  });
}

// Login and password changes share counters. Commit failed attempts before throwing.
// The shared limit survives anonymous UID changes and is isolated per credential.
async function authenticate(request, room, secret, success, requireMaster = false) {
  const uid = identity(request);
  const ref = room ? roomMeta(room) : db.doc(masterPath);
  const result = await db.runTransaction(async tx => {
    if (requireMaster) await requireActiveMasterSession(uid, tx);
    const [personal, shared, account] = await Promise.all([
      tx.get(limitRef("user", room ? "rooms" : "master", uid)),
      tx.get(limitRef("target", room)), tx.get(ref)
    ]);
    const now = Date.now();
    const until = Math.max(personal.data()?.lockedUntil || 0, shared.data()?.lockedUntil || 0);
    if (until > now)
      throw new HttpsError("resource-exhausted", "Too many attempts. Try again in " +
        Math.ceil((until - now) / 60000) + " minute(s).");

    if (!room && !account.exists && !requireMaster && request.auth.token?.bootstrapMaster === true) {
      tx.create(ref, { ...await credentials(password(secret, true)), createdBy: uid, createdAt: timestamp() });
    } else if (!await matches(secret, account.data())) {
      noteFailure(tx, personal, now, MAX_ATTEMPTS);
      if (account.exists) noteFailure(tx, shared, now, 32);
      return null;
    }
    const response = await success(tx, ref, uid);
    if (personal.exists) tx.delete(personal.ref);
    if (requireMaster && shared.exists) tx.delete(shared.ref);
    return response;
  });
  if (!result) throw new HttpsError("permission-denied",
    room ? "Incorrect room code or password." : "Incorrect Master Admin password.");
  return result;
}

function grant(tx, ref, uid, duration) {
  const expiresAt = Date.now() + duration;
  tx.set(ref, { uid, expiresAt, unlockedAt: timestamp() });
  return { ok: true, expiresAt };
}

async function revoke(tx, ...paths) {
  const groups = await Promise.all(paths.map(path => tx.get(db.collection(path))));
  for (const group of groups) for (const session of group.docs) tx.delete(session.ref);
}

exports.getMasterStatus = onCall(async request => {
  const uid = identity(request);
  const [master, session] = await Promise.all([db.doc(masterPath).get(), masterSession(uid).get()]);
  const initialized = Boolean(master.data()?.passwordHash);
  return { initialized, sessionValid: initialized && active(session),
    canInitialize: !master.exists && request.auth.token?.bootstrapMaster === true };
});

exports.unlockMasterAdmin = onCall(async request =>
  authenticate(request, null, password(request.data?.password),
    (tx, ref, uid) => grant(tx, masterSession(uid), uid, MASTER_SESSION_MS)));

exports.changeMasterPassword = onCall(async request => {
  const current = password(request.data?.currentPassword);
  const next = password(request.data?.newPassword, true);
  return authenticate(request, null, current, async (tx, ref, uid) => {
    if (current === next) throw new HttpsError("invalid-argument", "Choose a different password.");
    const update = await credentials(next);
    await requireActiveMasterSession(uid, tx);
    await revoke(tx, masterPath + "/sessions");
    tx.update(ref, update);
    return { ok: true };
  }, true);
});

exports.lockMasterAdmin = onCall(async request => {
  await masterSession(identity(request)).delete();
  return { ok: true };
});

exports.listRooms = onCall(async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign-in required.");
  await requireActiveMasterSession(request.auth.uid);

  const snap = await db.collection(`artifacts/${APP_ID}/public/data/roomMeta`).get();
  const rooms = snap.docs.map(d => ({
    id: d.id,
    hasPassword: Boolean(d.data() && d.data().passwordHash)
  }));
  rooms.sort((a, b) => a.id.localeCompare(b.id));
  return { rooms };
});

exports.createRoom = onCall(async request => {
  const uid = identity(request);
  const room = roomName(request.data?.roomCode);
  const secret = password(request.data?.password, true);
  return db.runTransaction(async tx => {
    await requireActiveMasterSession(uid, tx);
    const ref = roomMeta(room);
    if ((await tx.get(ref)).exists) throw new HttpsError("already-exists", "Room already exists.");
    const record = await credentials(secret);
    await revoke(tx, roomPath(room) + "/adminSessions", roomPath(room) + "/trustedKiosks");
    tx.create(ref, { ...record, createdAt: timestamp(), kioskEpoch: randomHex() });
    return { ok: true, roomCode: room };
  });
});

exports.resetRoomPassword = onCall(async request => {
  const room = roomName(request.data?.roomCode);
  const next = password(request.data?.newPassword, true);
  return authenticate(request, null, password(request.data?.currentPassword), async (tx, master, uid) => {
    const ref = roomMeta(room);
    const account = await tx.get(ref);
    if (!account.exists) throw new HttpsError("not-found", "Room unavailable.");
    if (await matches(next, account.data()))
      throw new HttpsError("invalid-argument", "Choose a different room password.");
    const update = await credentials(next);
    await requireActiveMasterSession(uid, tx);
    await revoke(tx, roomPath(room) + "/adminSessions", roomPath(room) + "/trustedKiosks");
    tx.update(ref, { ...update, kioskEpoch: randomHex(), pairingHash: remove(), pairingUntil: remove() });
    tx.delete(limitRef("target", room));
    return { ok: true };
  }, true);
});

// Serialize renames with password changes so a stale hash cannot be copied back.
exports.renameRoom = onCall(async request => {
  const uid = identity(request);
  const oldCode = roomName(request.data?.oldCode);
  const newCode = roomName(request.data?.newCode);
  if (oldCode === newCode) throw new HttpsError("invalid-argument", "Choose a different room code.");
  return db.runTransaction(async tx => {
    await requireActiveMasterSession(uid, tx);
    const [old, target, photos] = await Promise.all([
      tx.get(roomMeta(oldCode)), tx.get(roomMeta(newCode)),
      tx.get(db.collection(roomPath(oldCode) + "/photos"))
    ]);
    if (!old.exists) throw new HttpsError("not-found", "Room unavailable.");
    if (target.exists) throw new HttpsError("already-exists", "Room already exists.");
    const record = { ...old.data(), updatedAt: timestamp(), kioskEpoch: randomHex() };
    delete record.pairingHash;
    delete record.pairingUntil;
    await revoke(tx, ...[oldCode, newCode].flatMap(code =>
      [roomPath(code) + "/adminSessions", roomPath(code) + "/trustedKiosks"]));
    tx.create(roomMeta(newCode), record);
    for (const photo of photos.docs) {
      tx.create(db.doc(roomPath(newCode) + "/photos/" + photo.id), photo.data());
      tx.delete(photo.ref);
    }
    tx.delete(roomMeta(oldCode));
    return { ok: true, roomCode: newCode };
  });
});

exports.deleteRoom = onCall(async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign-in required.");
  await requireActiveMasterSession(request.auth.uid);

  const roomCode = normalizeRoomCode(request.data && request.data.roomCode);
  if (!roomCode) throw new HttpsError("invalid-argument", "Room code required.");

  const photosSnap = await db.collection(`artifacts/${APP_ID}/public/data/rooms/${roomCode}/photos`).get();
  const sessionsSnap = await db.collection(`artifacts/${APP_ID}/public/data/rooms/${roomCode}/adminSessions`).get();

  const bucket = admin.storage().bucket();
  for (const d of photosSnap.docs) {
    const sp = d.data() && d.data().storagePath;
    if (sp) {
      await bucket.file(sp).delete().catch(() => {});
    }
  }

  const batch = db.batch();
  photosSnap.docs.forEach(d => batch.delete(d.ref));
  sessionsSnap.docs.forEach(d => batch.delete(d.ref));
  batch.delete(db.doc(`artifacts/${APP_ID}/public/data/roomMeta/${roomCode}`));
  await batch.commit();

  return { ok: true };
});

/* ---------------- Room Admin Unlock (Slide Metrics & Display) ---------------- */

exports.unlockRoom = onCall(async request => {
  const room = roomName(request.data?.roomCode);
  return authenticate(request, room, password(request.data?.password), (tx, ref, uid) => ({
    ...grant(tx, db.doc(roomPath(room) + "/adminSessions/" + uid), uid, ROOM_SESSION_MS),
    roomCode: room
  }));
});

exports.checkRoomStatus = onCall(async request => {
  const uid = identity(request);
  const room = roomName(request.data?.roomCode);
  const session = await db.doc(roomPath(room) + "/adminSessions/" + uid).get();
  const unlocked = active(session) && Boolean((await roomMeta(room).get()).data()?.passwordHash);
  return { exists: unlocked, unlocked };
});

// Replace the previously deployed callable so old clients cannot bypass Control Center.
exports.changeRoomPassword = onCall(async () => {
  throw new HttpsError("permission-denied", "Reset room passwords in Control Center.");
});

exports.lockRoom = onCall(async request => {
  if (!request.auth) return { ok: true };
  const roomCode = normalizeRoomCode(request.data && request.data.roomCode);
  if (!roomCode) return { ok: true };
  await db.doc(`artifacts/${APP_ID}/public/data/rooms/${roomCode}/adminSessions/${request.auth.uid}`).delete();
  return { ok: true };
});

// Check only display heartbeats. Missing room parent documents are valid in Firestore.
const { onSchedule } = require("firebase-functions/v2/scheduler");
exports.purgeOfflineDisplays = onSchedule({
  schedule: "0 0,12 * * *",
  timeZone: "UTC",
  maxInstances: 1,
  concurrency: 1,
  timeoutSeconds: 120
}, async () => {
  const cutoff = admin.firestore.Timestamp.fromMillis(Date.now() - 100000 - 30 * 60000);
  const rooms = await db.collection(`artifacts/${APP_ID}/public/data/rooms`).listDocuments();
  let removed = 0;
  async function cleanRoom(room) {
    const stale = room.collection("screens").where("seen", "<=", cutoff).limit(100);
    let query = stale;
    while (true) {
      const page = await query.get();
      for (let i = 0; i < page.size; i += 10) {
        await Promise.all(page.docs.slice(i, i + 10).map(async screen => {
          if (!(screen.get("seen") instanceof admin.firestore.Timestamp)) return;
          try {
            await screen.ref.delete({ lastUpdateTime: screen.updateTime });
            removed++;
          } catch (err) {
            // Another check-in changed the version, or another run already removed it.
            if (err.code !== 9 && err.code !== 5) throw err;
          }
        }));
      }
      if (page.size < 100) break;
      // Advance even if malformed legacy records were skipped.
      query = stale.startAfter(page.docs[page.size - 1]);
    }
  }
  for (let i = 0; i < rooms.length; i += 5) {
    await Promise.all(rooms.slice(i, i + 5).map(cleanRoom));
  }
  if (removed) console.log("Expired display records removed", removed);
});

// A TV has its own Firebase identity. Device grants never mint admin sessions.
const TV_DAY = 86400000;
const tvDigest = (room, code) => crypto.createHash("sha256").update(room + ":" + code).digest("hex");

exports.manageTrustedKiosk = onCall(async request => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Sign in first.");
  const {action, roomCode, deviceId, code} = request.data || {};
  if (typeof roomCode !== "string" || !/^[A-Z0-9_-]{2,128}$/.test(roomCode))
    throw new HttpsError("invalid-argument", "Enter a valid room code.");
  const root = "artifacts/" + APP_ID + "/public/data";
  const metaRef = db.doc(root + "/roomMeta/" + roomCode);
  const devices = db.collection(root + "/rooms/" + roomCode + "/trustedKiosks");
  if (action === "issue" || action === "revoke") {
    await requireActiveMasterSession(uid);
    if (action === "revoke") {
      if (typeof deviceId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(deviceId))
        throw new HttpsError("invalid-argument", "Invalid device.");
      await devices.doc(deviceId).delete();
      return {ok:true};
    }
    const secret = crypto.randomBytes(8).toString("hex").toUpperCase();
    const until = Date.now() + 10*60000;
    await db.runTransaction(async tx => {
      const meta = await tx.get(metaRef);
      if (!meta.exists) throw new HttpsError("not-found","Room unavailable.");
      tx.update(metaRef, {
        kioskEpoch: meta.data().kioskEpoch || crypto.randomBytes(16).toString("hex"),
        pairingHash: tvDigest(roomCode,secret), pairingUntil: until
      });
    });
    return {code:secret,until};
  }
  if (!["pair","renew"].includes(action)) throw new HttpsError("invalid-argument","Invalid action.");
  const ref = devices.doc(uid);
  return db.runTransaction(async tx => {
    const [meta, device] = await Promise.all([tx.get(metaRef),tx.get(ref)]);
    const settings = meta.data() || {}, grant = device.data() || {}, now = Date.now();
    const invalid = () => new HttpsError("permission-denied","Pairing unavailable. Request a new code from Master Admin.");
    if (!settings.kioskEpoch) throw invalid();
    if (action === "pair") {
      if (typeof code !== "string" || !/^[0-9A-F]{16}$/.test(code) ||
          !(settings.pairingUntil > now) || settings.pairingHash !== tvDigest(roomCode,code)) throw invalid();
      tx.update(metaRef,{pairingHash:admin.firestore.FieldValue.delete(),pairingUntil:admin.firestore.FieldValue.delete()});
    } else {
      if (grant.epoch !== settings.kioskEpoch || !(grant.expiresAt > now)) throw invalid();
      if (now < grant.renewAt) return {ok:true};
    }
    tx.set(ref,{epoch:settings.kioskEpoch,renewAt:now+TV_DAY,expiresAt:now+7*TV_DAY});
    return {ok:true};
  });
});
