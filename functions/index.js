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

function hashSecret(password, saltHex) {
  return crypto.pbkdf2Sync(String(password), Buffer.from(saltHex, "hex"), 120000, 32, "sha512").toString("hex");
}

function timingSafeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

async function checkRateLimit(bucketKey) {
  const ref = db.doc(`artifacts/${APP_ID}/public/data/rateLimits/${bucketKey}`);
  const snap = await ref.get();
  if (!snap.exists) return ref;
  const data = snap.data() || {};
  if (data.lockedUntil && data.lockedUntil > Date.now()) {
    const mins = Math.ceil((data.lockedUntil - Date.now()) / 60000);
    throw new HttpsError("resource-exhausted", `Too many failed attempts. Try again in ${mins} minute(s).`);
  }
  return ref;
}

async function recordFailedAttempt(ref) {
  await db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const prev = snap.exists ? (snap.data().count || 0) : 0;
    const next = prev + 1;
    const update = {
      count: next,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    };
    if (next >= MAX_ATTEMPTS) {
      update.lockedUntil = Date.now() + LOCKOUT_MS;
      update.count = 0;
    }
    tx.set(ref, update, { merge: true });
  });
}

async function clearFailedAttempts(ref) {
  await ref.delete().catch(() => {});
}

async function requireActiveMasterSession(uid) {
  const sessRef = db.doc(`artifacts/${APP_ID}/public/data/system/masterAdmin/sessions/${uid}`);
  const snap = await sessRef.get();
  if (!snap.exists) {
    throw new HttpsError("permission-denied", "Active Master Admin session required.");
  }
  const data = snap.data() || {};
  if (!data.expiresAt || data.expiresAt <= Date.now()) {
    await sessRef.delete().catch(() => {});
    throw new HttpsError("permission-denied", "Master Admin session expired. Please unlock again.");
  }
}

/* ---------------- Master Admin Auth & Lifecycle ---------------- */

exports.getMasterStatus = onCall(async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign-in required.");
  const masterRef = db.doc(`artifacts/${APP_ID}/public/data/system/masterAdmin`);
  const snap = await masterRef.get();
  const initialized = snap.exists && Boolean(snap.data() && snap.data().passwordHash);

  let sessionValid = false;
  if (initialized) {
    const sessSnap = await db.doc(`artifacts/${APP_ID}/public/data/system/masterAdmin/sessions/${request.auth.uid}`).get();
    if (sessSnap.exists && (sessSnap.data().expiresAt || 0) > Date.now()) {
      sessionValid = true;
    }
  }
  return { initialized, sessionValid };
});

exports.unlockMasterAdmin = onCall(async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign-in required.");
  const uid = request.auth.uid;
  const password = String((request.data && request.data.password) || "").trim();
  if (password.length < 6) {
    throw new HttpsError("invalid-argument", "Master password must be at least 6 characters.");
  }

  const rateRef = await checkRateLimit(`master_${uid}`);
  const masterRef = db.doc(`artifacts/${APP_ID}/public/data/system/masterAdmin`);
  const snap = await masterRef.get();

  if (!snap.exists || !snap.data().passwordHash) {
    // First-time initialization (can only happen once when document does not exist)
    const salt = crypto.randomBytes(16).toString("hex");
    const passwordHash = hashSecret(password, salt);
    await masterRef.set({
      salt,
      passwordHash,
      createdBy: uid,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });
  } else {
    const { salt, passwordHash } = snap.data();
    const candidateHash = hashSecret(password, salt);
    if (!timingSafeEqualHex(candidateHash, passwordHash)) {
      await recordFailedAttempt(rateRef);
      throw new HttpsError("permission-denied", "Incorrect Master Admin password.");
    }
  }

  await clearFailedAttempts(rateRef);
  const expiresAt = Date.now() + MASTER_SESSION_MS;
  await db.doc(`artifacts/${APP_ID}/public/data/system/masterAdmin/sessions/${uid}`).set({
    uid,
    expiresAt,
    unlockedAt: admin.firestore.FieldValue.serverTimestamp()
  });

  return { ok: true, expiresAt };
});

exports.changeMasterPassword = onCall(async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign-in required.");
  const uid = request.auth.uid;
  await requireActiveMasterSession(uid);

  const currentPassword = String((request.data && request.data.currentPassword) || "").trim();
  const newPassword = String((request.data && request.data.newPassword) || "").trim();
  if (newPassword.length < 6) {
    throw new HttpsError("invalid-argument", "New master password must be at least 6 characters.");
  }

  const masterRef = db.doc(`artifacts/${APP_ID}/public/data/system/masterAdmin`);
  const snap = await masterRef.get();
  if (!snap.exists) throw new HttpsError("failed-precondition", "Master Admin not initialized.");

  const { salt, passwordHash } = snap.data();
  if (!timingSafeEqualHex(hashSecret(currentPassword, salt), passwordHash)) {
    throw new HttpsError("permission-denied", "Current Master Password is incorrect.");
  }

  const newSalt = crypto.randomBytes(16).toString("hex");
  const newHash = hashSecret(newPassword, newSalt);
  await masterRef.update({
    salt: newSalt,
    passwordHash: newHash,
    updatedAt: admin.firestore.FieldValue.serverTimestamp()
  });

  return { ok: true };
});

exports.lockMasterAdmin = onCall(async request => {
  if (!request.auth) return { ok: true };
  await db.doc(`artifacts/${APP_ID}/public/data/system/masterAdmin/sessions/${request.auth.uid}`).delete().catch(() => {});
  return { ok: true };
});

/* ---------------- Room Management (Master Admin Only) ---------------- */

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
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign-in required.");
  const uid = request.auth.uid;
  await requireActiveMasterSession(uid);

  const roomCode = normalizeRoomCode(request.data && request.data.roomCode);
  const password = String((request.data && request.data.password) || "").trim();
  if (!roomCode || roomCode.length < 2) {
    throw new HttpsError("invalid-argument", "Room code must be at least 2 characters.");
  }
  if (password.length < 4) {
    throw new HttpsError("invalid-argument", "Room password must be at least 4 characters.");
  }

  const metaRef = db.doc(`artifacts/${APP_ID}/public/data/roomMeta/${roomCode}`);
  const existing = await metaRef.get();
  if (existing.exists) {
    throw new HttpsError("already-exists", `Room "${roomCode}" already exists.`);
  }

  const salt = crypto.randomBytes(16).toString("hex");
  const passwordHash = hashSecret(password, salt);
  await metaRef.set({
    salt,
    passwordHash,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
    updatedAt: admin.firestore.FieldValue.serverTimestamp()
  });

  const expiresAt = Date.now() + ROOM_SESSION_MS;
  await db.doc(`artifacts/${APP_ID}/public/data/rooms/${roomCode}/adminSessions/${uid}`).set({
    uid,
    expiresAt,
    unlockedAt: admin.firestore.FieldValue.serverTimestamp()
  });

  return { ok: true, roomCode, expiresAt };
});

exports.resetRoomPassword = onCall(async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign-in required.");
  const uid = request.auth.uid;
  await requireActiveMasterSession(uid);

  const roomCode = normalizeRoomCode(request.data && request.data.roomCode);
  const newPassword = String((request.data && request.data.newPassword) || "").trim();
  if (!roomCode || newPassword.length < 4) {
    throw new HttpsError("invalid-argument", "Valid room code and 4+ char password required.");
  }

  const metaRef = db.doc(`artifacts/${APP_ID}/public/data/roomMeta/${roomCode}`);
  const snap = await metaRef.get();
  if (!snap.exists) throw new HttpsError("not-found", "No Room Available");

  const salt = crypto.randomBytes(16).toString("hex");
  const passwordHash = hashSecret(newPassword, salt);
  await metaRef.update({
    salt,
    passwordHash,
    updatedAt: admin.firestore.FieldValue.serverTimestamp()
  });

  // Invalidate existing room sessions and grant fresh session to this Master Admin
  const sessionsSnap = await db.collection(`artifacts/${APP_ID}/public/data/rooms/${roomCode}/adminSessions`).get();
  const batch = db.batch();
  sessionsSnap.docs.forEach(d => batch.delete(d.ref));
  const expiresAt = Date.now() + ROOM_SESSION_MS;
  batch.set(db.doc(`artifacts/${APP_ID}/public/data/rooms/${roomCode}/adminSessions/${uid}`), {
    uid,
    expiresAt,
    unlockedAt: admin.firestore.FieldValue.serverTimestamp()
  });
  await batch.commit();

  return { ok: true, expiresAt };
});

exports.renameRoom = onCall(async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign-in required.");
  const uid = request.auth.uid;
  await requireActiveMasterSession(uid);

  const oldCode = normalizeRoomCode(request.data && request.data.oldCode);
  const newCode = normalizeRoomCode(request.data && request.data.newCode);
  if (!oldCode || !newCode || newCode.length < 2 || oldCode === newCode) {
    throw new HttpsError("invalid-argument", "Provide a valid, different new room code.");
  }

  const oldMetaRef = db.doc(`artifacts/${APP_ID}/public/data/roomMeta/${oldCode}`);
  const newMetaRef = db.doc(`artifacts/${APP_ID}/public/data/roomMeta/${newCode}`);
  const [oldSnap, newSnap] = await Promise.all([oldMetaRef.get(), newMetaRef.get()]);
  if (!oldSnap.exists) throw new HttpsError("not-found", "No Room Available");
  if (newSnap.exists) throw new HttpsError("already-exists", `Room "${newCode}" already exists.`);

  await newMetaRef.set({
    ...oldSnap.data(),
    updatedAt: admin.firestore.FieldValue.serverTimestamp()
  });

  const oldPhotos = await db.collection(`artifacts/${APP_ID}/public/data/rooms/${oldCode}/photos`).get();
  const batch = db.batch();
  oldPhotos.docs.forEach(docSnap => {
    batch.set(db.doc(`artifacts/${APP_ID}/public/data/rooms/${newCode}/photos/${docSnap.id}`), docSnap.data());
    batch.delete(docSnap.ref);
  });
  const expiresAt = Date.now() + ROOM_SESSION_MS;
  batch.set(db.doc(`artifacts/${APP_ID}/public/data/rooms/${newCode}/adminSessions/${uid}`), {
    uid,
    expiresAt,
    unlockedAt: admin.firestore.FieldValue.serverTimestamp()
  });
  batch.delete(oldMetaRef);
  await batch.commit();

  return { ok: true, roomCode: newCode, expiresAt };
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
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign-in required.");
  const uid = request.auth.uid;
  const roomCode = normalizeRoomCode(request.data && request.data.roomCode);
  const password = String((request.data && request.data.password) || "").trim();

  if (!roomCode) throw new HttpsError("invalid-argument", "Room code required.");

  const metaRef = db.doc(`artifacts/${APP_ID}/public/data/roomMeta/${roomCode}`);
  const snap = await metaRef.get();
  if (!snap.exists || !snap.data().passwordHash) {
    throw new HttpsError("not-found", "No Room Available");
  }

  const rateRef = await checkRateLimit(`room_${roomCode}_${uid}`);
  const { salt, passwordHash } = snap.data();
  if (!timingSafeEqualHex(hashSecret(password, salt), passwordHash)) {
    await recordFailedAttempt(rateRef);
    throw new HttpsError("permission-denied", `Incorrect Admin Password for Room "${roomCode}".`);
  }

  await clearFailedAttempts(rateRef);
  const expiresAt = Date.now() + ROOM_SESSION_MS;
  await db.doc(`artifacts/${APP_ID}/public/data/rooms/${roomCode}/adminSessions/${uid}`).set({
    uid,
    expiresAt,
    unlockedAt: admin.firestore.FieldValue.serverTimestamp()
  });

  return { ok: true, roomCode, expiresAt };
});

exports.checkRoomStatus = onCall(async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign-in required.");
  const uid = request.auth.uid;
  const roomCode = normalizeRoomCode(request.data && request.data.roomCode);
  if (!roomCode) return { exists: false, unlocked: false };

  const metaSnap = await db.doc(`artifacts/${APP_ID}/public/data/roomMeta/${roomCode}`).get();
  if (!metaSnap.exists || !metaSnap.data().passwordHash) {
    return { exists: false, unlocked: false };
  }

  const sessSnap = await db.doc(`artifacts/${APP_ID}/public/data/rooms/${roomCode}/adminSessions/${uid}`).get();
  const unlocked = sessSnap.exists && (sessSnap.data().expiresAt || 0) > Date.now();
  return { exists: true, unlocked };
});

exports.changeRoomPassword = onCall(async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign-in required.");
  const uid = request.auth.uid;
  const roomCode = normalizeRoomCode(request.data && request.data.roomCode);
  const currentPassword = String((request.data && request.data.currentPassword) || "").trim();
  const newPassword = String((request.data && request.data.newPassword) || "").trim();

  if (!roomCode || newPassword.length < 4) {
    throw new HttpsError("invalid-argument", "New password must be at least 4 characters.");
  }

  const metaRef = db.doc(`artifacts/${APP_ID}/public/data/roomMeta/${roomCode}`);
  const snap = await metaRef.get();
  if (!snap.exists || !snap.data().passwordHash) {
    throw new HttpsError("not-found", "No Room Available");
  }

  const { salt, passwordHash } = snap.data();
  if (!timingSafeEqualHex(hashSecret(currentPassword, salt), passwordHash)) {
    throw new HttpsError("permission-denied", "Current Admin Password is incorrect.");
  }

  const newSalt = crypto.randomBytes(16).toString("hex");
  const newHash = hashSecret(newPassword, newSalt);
  await metaRef.update({
    salt: newSalt,
    passwordHash: newHash,
    updatedAt: admin.firestore.FieldValue.serverTimestamp()
  });

  const expiresAt = Date.now() + ROOM_SESSION_MS;
  await db.doc(`artifacts/${APP_ID}/public/data/rooms/${roomCode}/adminSessions/${uid}`).set({
    uid,
    expiresAt,
    unlockedAt: admin.firestore.FieldValue.serverTimestamp()
  });

  return { ok: true, expiresAt };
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
