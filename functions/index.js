const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { initializeApp } = require("firebase-admin/app");
const { FieldValue, Timestamp, getFirestore } = require("firebase-admin/firestore");
const { getStorage } = require("firebase-admin/storage");
const crypto = require("crypto");

initializeApp();
const db = getFirestore();

const APP_ID = "opdslide";
const MASTER_SESSION_MS = 12 * 60 * 60 * 1000;
const REMEMBERED_MASTER_SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const ROOM_SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_ATTEMPTS = 8;
const LOCKOUT_MS = 10 * 60 * 1000; // 10-minute cooldown after 8 failed attempts

function normalizeRoomCode(raw) {
  return String(raw || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
}

const { credentials: passwordCredentials, matches } = require("./password-credentials.cjs");
const ROOT = "artifacts/" + APP_ID + "/public/data";
const masterPath = ROOT + "/system/masterAdmin";
const masterSession = uid => db.doc(masterPath + "/sessions/" + uid);
const libraryAccess = uid => db.doc(ROOT + "/libraryAccess/" + uid);
const roomMeta = room => db.doc(ROOT + "/roomMeta/" + room);
const roomPath = room => ROOT + "/rooms/" + room;
const timestamp = () => FieldValue.serverTimestamp();
const remove = () => FieldValue.delete();
const randomHex = () => crypto.randomBytes(16).toString("hex");
const imageCleanupLock = db.doc(ROOT + "/system/imageCleanup");

async function requireSlideWritesOpen(tx) {
  const lock = (await tx.get(imageCleanupLock)).data();
  if (lock?.until > Date.now()) throw new HttpsError("unavailable", "Image cleanup is running. Try again in a moment.");
}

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
  return { ...await passwordCredentials(secret), updatedAt: timestamp() };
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

    const record = account.data();
    const needsCode = !room && record?.otpSecret && (!requireMaster || request.data?.action === "disable");
    const step = needsCode ? otpStep(record.otpSecret,request.data?.code) : null;
    if (!room && !account.exists && !requireMaster && request.auth.token?.bootstrapMaster === true) {
      tx.create(ref, { ...await credentials(password(secret, true)), createdBy: uid, createdAt: timestamp() });
    } else if ((room && record?.sharedDisabled) || !await matches(secret, record) || (needsCode && step <= (record.otpStep ?? -1))) {
      audit(tx,requireMaster?"Reauthentication failed":"Login failed",uid,room);
      noteFailure(tx, personal, now, MAX_ATTEMPTS);
      if (account.exists) noteFailure(tx, shared, now, 32);
      return null;
    }
    const response = await success(tx, ref, uid);
    if (needsCode && !requireMaster) tx.update(ref,{otpStep:step});
    audit(tx,requireMaster?"Master verification":"Signed in",uid,room);
    if (personal.exists) tx.delete(personal.ref);
    if (requireMaster && shared.exists) tx.delete(shared.ref);
    return response;
  });
  if (!result) throw new HttpsError("permission-denied",
    room ? "Incorrect room code or password." : "Check your Master Password and authenticator code.");
  return result;
}

function grant(tx, ref, uid, duration) {
  const expiresAt = Date.now() + duration;
  tx.set(ref, { uid, expiresAt, unlockedAt: timestamp() });
  tx.set(libraryAccess(uid), { uid, expiresAt, updatedAt: timestamp() });
  return { ok: true, expiresAt };
}

async function revoke(tx, ...paths) {
  const groups = await Promise.all(paths.map(path => tx.get(db.collection(path))));
  for (const group of groups) for (const session of group.docs) {
    tx.delete(session.ref);
    if (!session.ref.path.includes("/trustedKiosks/")) tx.delete(libraryAccess(session.id));
  }
}

exports.getMasterStatus = onCall(async request => {
  const uid = identity(request);
  const [master, session] = await Promise.all([db.doc(masterPath).get(), masterSession(uid).get()]);
  const initialized = Boolean(master.data()?.passwordHash);
  return { initialized, otp:!!master.data()?.otpSecret, sessionValid: initialized && active(session),
    canInitialize: !master.exists && request.auth.token?.bootstrapMaster === true };
});

exports.unlockMasterAdmin = onCall(async request => {
  const duration = request.data?.remember === true ? REMEMBERED_MASTER_SESSION_MS : MASTER_SESSION_MS;
  return authenticate(request, null, password(request.data?.password),
    (tx, ref, uid) => grant(tx, masterSession(uid), uid, duration));
});

exports.changeMasterPassword = onCall(async request => {
  const current = password(request.data?.currentPassword);
  const next = password(request.data?.newPassword, true);
  return authenticate(request, null, current, async (tx, ref, uid) => {
    if (current === next) throw new HttpsError("invalid-argument", "Choose a different password.");
    const update = await credentials(next);
    await requireActiveMasterSession(uid, tx);
    await revoke(tx, masterPath + "/sessions");
    tx.update(ref, update);
    audit(tx,"Master password changed",uid);
    return { ok: true };
  }, true);
});

exports.lockMasterAdmin = onCall(async request => {
  const uid = identity(request);
  await Promise.all([masterSession(uid).delete(), libraryAccess(uid).delete()]);
  return { ok: true };
});

// Events and account assignments are server-only. Keep credentials and image URLs out of logs.
function audit(tx, action, uid, room = "", detail = "") {
  tx.set(db.doc(ROOT + "/events/" + randomHex()), {
    action, uid, room:room || "", detail:String(detail).slice(0,160), at:timestamp()
  });
}

const digest = value => crypto.createHash("sha256").update(value).digest("hex");
function otpStep(secret, code) {
  if (typeof code !== "string" || !/^\d{6}$/.test(code)) return -1;
  const {TOTP} = require("otpauth");
  const token = new TOTP({secret});
  const now = Date.now();
  const delta = token.validate({token:code, timestamp:now, window:1});
  return delta === null ? -1 : Math.floor(now/30000)+delta;
}

exports.configureSecurity = onCall(async request => {
  const {action, currentPassword, code} = request.data || {};
  if (!["prepare","enable","disable"].includes(action)) throw new HttpsError("permission-denied","Unsupported security option.");
  return authenticate(request,null,password(currentPassword),async (tx,ref,uid)=>{
    const profile = (await tx.get(ref)).data();
    if (action === "prepare" && !profile.otpSecret) {
      const secret = new (require("otpauth").Secret)({size:20}).base32;
      tx.update(ref,{setup:{secret,uid,until:Date.now()+600000}});
      return {secret};
    }
    const patch = {};
    if (action === "enable" && !profile.otpSecret) {
      const setup = profile.setup;
      const step = setup?.uid === uid && setup.until>Date.now() ? otpStep(setup.secret,code) : -1;
      if (step < 0) throw new HttpsError("invalid-argument","Check the setup key and authenticator code.");
      Object.assign(patch,{otpSecret:setup.secret,otpStep:step,setup:remove()});
    } else if (action === "disable" && profile.otpSecret) {
      Object.assign(patch,{otpSecret:remove(),otpStep:remove(),setup:remove()});
    } else throw new HttpsError("failed-precondition","Refresh security settings.");
    await revoke(tx,masterPath+"/sessions");
    tx.update(ref,patch);
    audit(tx,"Security settings changed",uid,null,action);
    return {ok:true};
  },true);
});

// Replace any earlier deployment so old links cannot create sessions or reset passwords.
exports.emailAccess = onCall(async ()=>{
  throw new HttpsError("permission-denied","Email access is disabled.");
});

// Individual identities are app accounts. Firebase anonymous auth identifies one device.
const accountCollection = ROOT+"/accounts";
const roles = {
  viewer: [],
  editor: ["generate","edit"],
  admin: ["generate","edit","delete","approve","displays"]
};
function accountName(raw) {
  const name = typeof raw==="string" ? raw.trim().toLowerCase() : "";
  if (!/^[a-z0-9][a-z0-9._-]{2,39}$/.test(name))
    throw new HttpsError("invalid-argument","Use 3–40 letters, numbers, dots, underscores or hyphens. Start with a letter or number.");
  return name;
}
function accountRights(role, requested) {
  if (typeof role==="string" && Object.hasOwn(roles,role)) return roles[role];
  if (role!=="custom" || !Array.isArray(requested) || !requested.every(v=>roles.admin.includes(v)))
    throw new HttpsError("invalid-argument","Choose valid permissions.");
  return [...new Set(requested)];
}
const sessionsFor = code=>db.collection(roomPath(code)+"/adminSessions");
async function assignedSessions(tx, rooms, name) {
  const groups=await Promise.all(rooms.map(room=>tx.get(sessionsFor(room).where("username","==",name))));
  return groups.flatMap(group=>group.docs);
}
// Each room has an opaque, server-owned key. The same username can have
// different rights or a shorter expiration in one room without affecting others.
function roomAccess(account,key){
  if (account.role==="admin") {
    return {role:"admin",rights:roles.admin,disabled:!!account.disabled,until:account.until||0};
  }
  const local=account.overrides?.[key];
  const end=Math.min(account.until||Infinity,local?.until||Infinity);
  return {
    role:local?.role??account.role, rights:local?.rights??account.rights,
    disabled:account.disabled||!!local?.disabled,
    until:Number.isFinite(end)?end:0
  };
}

// Older rooms used numeric IDs or had no store assignment. Keep unrelated
// invalid IDs separate so they cannot grant access to the default store.
function storeOf(meta) {
  const value=meta.storeNumber;
  if (value==null || (typeof value==="string" && !value.trim())) return "1241";
  if (typeof value!=="string" && typeof value!=="number") return value;
  const digits=String(value).trim();
  return /^[0-9]{1,6}$/.test(digits) && Number(digits)>0 ? String(Number(digits)) : value;
}

function storeNumber(value) {
  const number = String(value ?? "").trim();
  if (!/^[0-9]{1,6}$/.test(number) || Number(number) === 0)
    throw new HttpsError("invalid-argument","Enter a store number with 1–6 digits.");
  return String(Number(number));
}

function assignmentKey(tx, code, meta) {
  if (meta.accountKey) return meta.accountKey;
  const key = randomHex();
  tx.update(roomMeta(code), {accountKey:key});
  return key;
}

async function storeDirectory(tx, rooms, store, adminUntil, activeRoom) {
  const users = new Map();
  // Query by opaque room keys so accounts from other stores stay private.
  const groups = await Promise.all([...rooms].map(async ([code,meta]) => {
    if (!meta.accountKey) return [];
    const rows = await tx.get(db.collection(accountCollection).where("keys","array-contains",meta.accountKey));
    return rows.docs.map(row => ({row,code}));
  }));
  for (const {row,code} of groups.flat()) {
    if (!users.has(row.id)) users.set(row.id,{row,assigned:[]});
    users.get(row.id).assigned.push(code);
  }
  const leads=await tx.get(db.collection(accountCollection).where("leadStore","in",[store,Number(store)]));
  for(const row of leads.docs) users.set(row.id,{row,assigned:[...rooms.keys()]});
  const accounts = [...users.values()].map(({row,assigned}) => {
    const data = row.data();
    if(data.role==="admin") assigned=[...rooms.keys()];
    const code = assigned.includes(activeRoom) ? activeRoom : assigned[0];
    const access = roomAccess(data, rooms.get(code).accountKey);
    return {username:row.id,...access,assigned,revision:data.revision,
      locked:data.role==="admin" || data.disabled || !!(data.until && data.until<=Date.now()),
      exclusive:data.keys.length===1,limit:data.until||0};
  });
  const current=rooms.get(activeRoom);
  return {storeNumber:store,rooms:[...rooms.keys()].sort(),adminUntil,accounts,
    roomName:current.name||activeRoom,roomType:normalizeRoomType(current.roomType)};
}

function validateRoomLabel(value) {
  const label = typeof value === "string" ? value.trim() : "";
  if (!label || label.length > 60 || /[\x00-\x1f\x7f]/.test(label))
    throw new HttpsError("invalid-argument","Enter a room name of 1–60 characters.");
  return label;
}

async function availableRoomCode(tx, store, label) {
  const slug = label.normalize("NFKD").replace(/[\u0300-\u036f]/g,"")
    .toUpperCase().replace(/[^A-Z0-9]+/g,"-").replace(/^-|-$/g,"") || "ROOM";
  for (let number=1; number<=100; number++) {
    const suffix = number===1 ? "" : "-"+number;
    const stem = slug.slice(0,24-store.length-1-suffix.length).replace(/-$/,"");
    const code = store+"-"+stem+suffix;
    if (!(await tx.get(roomMeta(code))).exists) return code;
  }
  throw new HttpsError("already-exists","Choose a different room name.");
}

async function assignedRoomMetadata(tx, keys) {
  const groups = [];
  for (let start=0; start<keys.length; start+=30) {
    groups.push(tx.get(db.collection(ROOT+"/roomMeta").where("accountKey","in",keys.slice(start,start+30))));
  }
  return (await Promise.all(groups)).flatMap(group=>group.docs);
}

// Older leads were assigned by room key. Expand only an unambiguous store.
function storeForLead(account, metadata) {
  if (account.role!=="admin") return null;
  if (account.leadStore || account.setupStore) return storeNumber(account.leadStore || account.setupStore);
  const stores = new Set(metadata.filter(meta=>meta.accountKey && account.keys.includes(meta.accountKey)).map(storeOf));
  return stores.size===1 ? [...stores][0] : null;
}

async function leadScope(tx, account) {
  if (account.role!=="admin") return null;
  const stored=account.leadStore || account.setupStore;
  if (stored) return storeNumber(stored);
  const assigned=await assignedRoomMetadata(tx,account.keys);
  return storeForLead(account,assigned.map(row=>row.data()));
}

async function accessibleRooms(tx, account, store) {
  if (!store) return assignedRoomMetadata(tx,account.keys);
  const rooms=db.collection(ROOT+"/roomMeta");
  // Legacy rooms with no store field belong to 1241.
  const result=await tx.get(store==="1241" ? rooms : rooms.where("storeNumber","in",[store,Number(store)]));
  return result.docs.filter(row=>storeOf(row.data())===store);
}

function canEnter(account, store, meta) {
  if (!meta) return false;
  return store ? storeOf(meta)===store : !!meta.accountKey && account.keys.includes(meta.accountKey);
}

async function createLeadRoom(tx, username, account, store, code, type, passwordUpdate={}, label=null) {
  const ref = roomMeta(code);
  if ((await tx.get(ref)).exists)
    throw new HttpsError("already-exists","Room code already in use. Choose another code.");
  await revoke(tx,roomPath(code)+"/adminSessions",roomPath(code)+"/trustedKiosks");
  const key = randomHex();
  tx.create(ref,{storeNumber:store,roomType:validateRoomType(type),accountKey:key,
    ...(label ? {name:label} : {}),
    sharedDisabled:true,createdAt:timestamp(),kioskEpoch:randomHex()});
  tx.update(db.doc(accountCollection+"/"+username),{
    ...passwordUpdate,keys:[key],leadStore:store,setupStore:null,revision:randomHex(),updatedAt:timestamp()
  });
}

async function requireStoreLead(tx, actor, meta) {
  const deny=()=>new HttpsError("permission-denied","An active Store Lead login for this store is required.");
  if (!actor?.username || actor.role!=="admin" || !meta) throw deny();
  const account=(await tx.get(db.doc(accountCollection+"/"+actor.username))).data();
  if (!account || account.role!=="admin" || account.force || account.disabled ||
      (account.until && account.until<=Date.now())) throw deny();
  const store=await leadScope(tx,account);
  if (!store || store!==storeOf(meta)) throw deny();
  return {store,account,until:account.until||0};
}

exports.roomAccounts=onCall(async request=>{
  const uid=identity(request);
  const input=request.data||{};
  const room=roomName(input.roomCode),action=input.action;
  const deny=()=>new HttpsError("permission-denied","Room Admin access required for this action.");
  return db.runTransaction(async tx=>{
    const metaRef=roomMeta(room);
    const [session,meta]=await Promise.all([tx.get(sessionsFor(room).doc(uid)),tx.get(metaRef)]);
    const actor=session.data();
    if(!active(session)||!meta.exists)throw deny();
    let key=meta.data().accountKey,adminUntil=0;
    if(actor.username){
      const lead=await requireStoreLead(tx,actor,meta.data());
      adminUntil=lead.until;
      if(action==="updateRoom"){
        if(input.storeNumber!==undefined)throw deny();
        const name=validateRoomLabel(input.name);
        const roomType=validateRoomType(input.roomType);
        if (roomType!==normalizeRoomType(meta.data().roomType)) {
          const sessions=await tx.get(sessionsFor(room));
          updateRoomSessions(tx,sessions,roomType,false);
        }
        tx.update(metaRef,{name,roomType});
        audit(tx,"Room settings updated",uid,room,actor.username);
        return {ok:true};
      }
      if(action==="createRoom"){
        if(input.storeNumber!==undefined || input.password!==undefined)throw deny();
        const store=storeOf(meta.data());
        const label=input.newRoomName===undefined ? null : validateRoomLabel(input.newRoomName);
        const code=label ? await availableRoomCode(tx,store,label) : roomName(input.newRoomCode);
        await createLeadRoom(tx,actor.username,lead.account,store,code,input.roomType,{},label);
        audit(tx,"Room created",uid,code,actor.username+" · Store "+store);
        return {ok:true,roomCode:code,name:label||code};
      }
    }else if(meta.data().sharedDisabled)throw deny();
    let storeRooms, selected;
    if(action==="listStore" || action==="assign" || input.rooms!==undefined){
      if(!actor.username || !["listStore","create","assign"].includes(action))throw deny();
      const store = storeOf(meta.data());
      const all = await tx.get(db.collection(ROOT+"/roomMeta"));
      storeRooms = new Map(all.docs.filter(row=>storeOf(row.data())===store).map(row=>[row.id,row.data()]));
      if(action==="listStore")return storeDirectory(tx,storeRooms,store,adminUntil,room);
      if(!Array.isArray(input.rooms) || !input.rooms.length || input.rooms.length>100)
        throw new HttpsError("invalid-argument","Select 1–100 rooms.");
      selected = [...new Set(input.rooms.map(roomName))];
      if(selected.some(code=>!storeRooms.has(code)))throw deny();
    }
    if(action==="list"){
      const rows=key?(await tx.get(db.collection(accountCollection).where("keys","array-contains",key))).docs:[];
      return {adminUntil,accounts:rows.map(row=>{
        const data=row.data(),access=roomAccess(data,key);
        const protectedReviewer=!actor.username&&access.rights.includes("approve");
        const locked=protectedReviewer||data.role==="admin"||data.disabled||!!(data.until&&data.until<=Date.now());
        return {username:row.id,...access,locked,protectedReviewer,revision:data.revision,
          exclusive:data.keys.length===1,limit:data.until||0};
      })};
    }
    if(!["create","update","logout","remove","assign"].includes(action))throw deny();
    const username=accountName(input.username);
    const ref=db.doc(accountCollection+"/"+username);
    const account=(await tx.get(ref)).data();
    const creating=action==="create";
    const assigned = action==="assign" && account ? [...storeRooms.keys()].filter(code=>
      account.keys.includes(storeRooms.get(code).accountKey)) : [];

    if(creating){
      if(account)throw new HttpsError("already-exists","Username unavailable. Choose another.");
    }else{
      const inScope = action==="assign" ? assigned.length>0 : key && account?.keys.includes(key);
      if(!inScope||username===actor.username||account.role==="admin"||
         account.disabled||(account.until&&account.until<=Date.now()))throw deny();
      if(!actor.username&&roomAccess(account,key).rights.includes("approve"))throw deny();
      if(input.revision!==account.revision)
        throw new HttpsError("failed-precondition","Account changed. Refresh and try again.");
    }
    const removed = assigned.filter(code=>!selected.includes(code));
    const sessions=creating?[]:await assignedSessions(tx,action==="assign"?removed:[room],username);
    const change={revision:randomHex(),updatedAt:timestamp()};
    if(action==="remove"){
      if(account.keys.length===1)tx.delete(ref);
      else {
        const overrides={...account.overrides};
        delete overrides[key];
        tx.update(ref,{...change,keys:account.keys.filter(k=>k!==key),overrides});
      }
    }else if(action!=="logout"){
      const newLead=creating && !!actor.username && input.role==="admin";
      if(newLead && (selected || input.storeNumber!==undefined || input.leadStore!==undefined ||
          input.setupStore!==undefined || input.disabled))throw deny();
      if(!newLead && !["viewer","editor","custom"].includes(input.role))throw deny();
      const rights=accountRights(input.role,input.rights);
      if(!actor.username&&rights.includes("approve"))throw deny();
      const until=input.until??0;
      if(until!==0&&(!Number.isSafeInteger(until)||until<=Date.now()||until>253402300799000))
        throw new HttpsError("invalid-argument","Choose a future expiration.");
      if(adminUntil&&(!until||until>adminUntil))
        throw new HttpsError("invalid-argument","Access cannot outlast your own account.");
      if(account?.until&&(!until||until>account.until))
        throw new HttpsError("invalid-argument","Access cannot extend beyond the Master Admin cutoff.");
      const grant={role:input.role,rights,until,disabled:input.disabled===true};
      if(action==="assign" && input.password)throw deny();
      if(creating||input.password){
        if(!creating && account.keys.length!==1)throw deny();
        Object.assign(change,await credentials(password(input.password,true)),{force:true});
        tx.delete(limitRef("account",username));
      }
      if(newLead){
        tx.create(ref,{...change,role:"admin",rights,keys:[],overrides:{},
          leadStore:storeOf(meta.data()),disabled:false,until});
      }else if(creating){
        const keys = selected ? selected.map(code=>assignmentKey(tx,code,storeRooms.get(code)))
          : [assignmentKey(tx,room,meta.data())];
        const overrides = until || grant.disabled ? Object.fromEntries(keys.map(k=>[k,grant])) : {};
        tx.create(ref,{...change,role:grant.role,rights,keys,disabled:false,until:0,overrides});
      }else if(action==="assign"){
        const dropped = new Set(removed.map(code=>storeRooms.get(code).accountKey));
        const keys = account.keys.filter(k=>!dropped.has(k));
        const overrides = {...account.overrides};
        for(const k of dropped)delete overrides[k];
        for(const code of selected){
          if(assigned.includes(code))continue;
          const added = assignmentKey(tx,code,storeRooms.get(code));
          keys.push(added);
          overrides[added] = grant;
        }
        if(keys.length>100)throw new HttpsError("invalid-argument","An account can have up to 100 rooms.");
        tx.update(ref,{...change,keys,overrides});
      }else{
        tx.update(ref,{...change,overrides:{...account.overrides,[key]:grant}});
      }
    }
    for(const row of sessions){tx.delete(row.ref);tx.delete(libraryAccess(row.id));}
    audit(tx,"Room account "+action,uid,room,(actor.username||"Shared login")+" → "+username);
    return {ok:true};
  });
});

exports.manageAccounts = onCall(async request=>{
  const uid=identity(request);
  const input=request.data||{};
  const {action}=input;
  return db.runTransaction(async tx=>{
    await requireActiveMasterSession(uid,tx);
    if(action==="shared"){
      const room=roomName(input.roomCode);
      const ref=roomMeta(room);
      if(!(await tx.get(ref)).data()?.passwordHash || typeof input.enabled!=="boolean")
        throw new HttpsError("invalid-argument","Select a room and login setting.");
      if(!input.enabled){
        const sessions=await tx.get(sessionsFor(room));
        for(const row of sessions.docs)if(!row.data().username)tx.delete(row.ref);
      }
      tx.update(ref,{sharedDisabled:!input.enabled});
      audit(tx,input.enabled?"Shared login enabled":"Shared login disabled",uid,room);
      return {ok:true};
    }
    const meta=await tx.get(db.collection(ROOT+"/roomMeta"));
    // Room identity survives renaming but cannot be inherited by reusing a deleted code.
    const rooms=new Map(meta.docs.map(d=>[d.id,d.data()]));
    const assigned=record=>{
      const store=storeForLead(record,[...rooms.values()]);
      return [...rooms].filter(([,meta])=>canEnter(record,store,meta)).map(([code])=>code);
    };
    if(action==="list"){
      const users=await tx.get(db.collection(accountCollection));
      return {
        rooms:[...rooms].map(([code,r])=>({code,storeNumber:storeOf(r),hasPassword:!!r.passwordHash,shared:!!r.passwordHash && !r.sharedDisabled})),
        accounts:users.docs.map(d=>{
          const {role,rights,until,disabled,force,revision}=d.data();
          const codes=assigned(d.data());
          const overrides=role==="admin" ? [] : codes.flatMap(code=>{
            const local=d.data().overrides?.[rooms.get(code).accountKey];
            return local?[{code,...local}]:[];
          });
          return {username:d.id,role,rights,until,disabled,force,revision,rooms:codes,overrides,setupStore:codes.length ? null : storeForLead(d.data(),[...rooms.values()])};
        })
      };
    }
    const username=accountName(input.username);
    const ref=db.doc(accountCollection+"/"+username);
    const existing=(await tx.get(ref)).data();
    if(action==="create" && existing)throw new HttpsError("already-exists","Username already in use.");
    if(action!=="create" && (!existing || input.revision!==existing.revision))
      throw new HttpsError("failed-precondition","Account changed. Refresh and try again.");
    const nextName=action==="rename" || (action==="update" && input.newUsername!==undefined)
      ? accountName(input.newUsername) : username;
    const renaming=nextName!==username;
    if(action==="rename" && !renaming)
      throw new HttpsError("invalid-argument","Choose a different username.");
    const destination=renaming ? db.doc(accountCollection+"/"+nextName) : ref;
    let attempts;
    if(renaming){
      if((await tx.get(destination)).exists)
        throw new HttpsError("already-exists","Username already in use.");
      attempts=(await tx.get(limitRef("account",username))).data();
    }
    const sessions=existing?await assignedSessions(tx,assigned(existing),username):[];
    let record=existing;
    if(action==="create"||action==="update"){
      const rights=accountRights(input.role,input.rights);
      const until=input.until??0;
      if(until!==0 && (!Number.isSafeInteger(until)||until<=Date.now()||until>253402300799000))
        throw new HttpsError("invalid-argument","Choose a future expiration or leave it blank.");
      const setupStore=input.setupStore ? storeNumber(input.setupStore) : null;
      if(setupStore){
        if(input.role!=="admin" || input.rooms?.length || existing?.keys.length)
          throw new HttpsError("invalid-argument","Store setup requires a Store Lead without room assignments.");
        if([...rooms.values()].some(meta=>storeOf(meta)===setupStore))
          throw new HttpsError("failed-precondition","This store already has rooms. Assign an existing room instead.");
        const pending=await tx.get(db.collection(accountCollection).where("setupStore","==",setupStore));
        if(pending.docs.some(row=>row.id!==username) && existing?.leadStore!==setupStore)
          throw new HttpsError("already-exists","This store already has a setup account. Check Accounts.");
      }
      if(!Array.isArray(input.rooms)||(!setupStore&&!input.rooms.length)||input.rooms.length>100)
        throw new HttpsError("invalid-argument","Select 1–100 rooms.");
      const selected=[...new Set(input.rooms.map(roomName))];
      if(selected.some(code=>!rooms.has(code)))throw new HttpsError("invalid-argument","Refresh the room list.");
      if(input.role==="admin" && new Set(selected.map(code=>storeOf(rooms.get(code)))).size>1)
        throw new HttpsError("invalid-argument","Choose rooms in one store for a Store Lead.");
      const passwordUpdate=!existing||input.password?await credentials(password(input.password,true)):{};
      const leadStore=input.role==="admin" ? setupStore || storeOf(rooms.get(selected[0])) : null;
      if(input.leadStore && input.leadStore!==leadStore)
        throw new HttpsError("failed-precondition","Store assignment changed. Refresh Accounts and try again.");
      const keys=selected.map(code=>assignmentKey(tx,code,rooms.get(code)));
      const overrides=input.clearOverrides||input.role==="admin"?{}:
        Object.fromEntries(Object.entries(existing?.overrides||{}).filter(([key])=>keys.includes(key)));
      record={...existing,...passwordUpdate,keys,overrides,setupStore,leadStore,role:input.role,rights,until,
        disabled:input.disabled===true,force:input.force===true};
      if(passwordUpdate.passwordHash)attempts=null;
      if(passwordUpdate.passwordHash && !renaming)tx.delete(limitRef("account",username));
    }else if(action==="delete")tx.delete(ref);
    else if(action!=="logout" && action!=="rename")throw new HttpsError("invalid-argument","Invalid action.");
    if(renaming){
      tx.delete(ref);
      tx.delete(limitRef("account",username));
      if(attempts)tx.set(limitRef("account",nextName),attempts);
      else tx.delete(limitRef("account",nextName));
      audit(tx,"Account renamed",uid,null,username+" → "+nextName);
    }
    if(action==="create" || action==="update" || renaming)
      tx.set(destination,{...record,revision:randomHex(),updatedAt:timestamp()});
    for(const session of sessions){tx.delete(session.ref);tx.delete(libraryAccess(session.id));}
    if(action!=="rename")audit(tx,"Account "+action,uid,null,nextName);
    return {ok:true};
  });
});

// Move a named session between assigned rooms without extending its lifetime.
exports.accountRooms = onCall(async request => {
  const uid = identity(request);
  const room = roomName(request.data?.roomCode);
  const target = request.data.target === undefined ? null : roomName(request.data.target);
  const denied = () => new HttpsError("permission-denied", "Check your sign-in and room access.");
  return db.runTransaction(async tx => {
    const source = sessionsFor(room).doc(uid);
    const session = await tx.get(source);
    const username = session.data()?.username;
    if (!active(session) || !username) throw denied();
    const account = (await tx.get(db.doc(accountCollection+"/"+username))).data();
    if (!account || account.disabled || account.force) throw denied();
    const store=await leadScope(tx,account);
    const accessFor = meta => {
      const key = meta?.accountKey;
      if (!canEnter(account,store,meta)) return null;
      const access = roomAccess(account,key);
      return access.disabled || (access.until && access.until <= Date.now()) ? null : access;
    };
    if (!target) {
      const meta = (await accessibleRooms(tx,account,store)).filter(row=>accessFor(row.data()));
      const rooms = meta.map(row=>row.id).sort();
      if (!rooms.includes(room)) throw denied();
      return {rooms,roomNames:Object.fromEntries(meta.map(row=>[row.id,row.data().name||row.id]))};
    }
    const [from,to,destination] = await Promise.all([
      tx.get(roomMeta(room)),tx.get(roomMeta(target)),tx.get(sessionsFor(target).doc(uid))
    ]);
    const current = accessFor(from.data());
    const next = accessFor(to.data());
    if (!current || !next || target===room) throw denied();
    if (active(destination) && destination.data().username!==username)
      throw new HttpsError("failed-precondition","Sign out of the other login in that room first.");
    const expiresAt = Math.min(session.data().expiresAt,current.until||Infinity,next.until||Infinity);
    if (expiresAt<=Date.now()) throw denied();
    tx.set(destination.ref,{uid,username,role:next.role,rights:next.rights,expiresAt,unlockedAt:timestamp()});
    tx.set(libraryAccess(uid),{uid,expiresAt,updatedAt:timestamp()});
    tx.delete(source);
    audit(tx,"Switched room",uid,target,username+" from "+room);
    return {roomCode:target,canGenerate:next.rights.includes("generate")};
  });
});

exports.accountLogin = onCall(async request=>{
  const uid=identity(request);
  const input=request.data||{};
  const username=accountName(input.username);
  const requestedRoom=input.roomCode==="" || input.roomCode===undefined ? "" : roomName(input.roomCode);
  const secret=password(input.password);
  const ref=db.doc(accountCollection+"/"+username);
  const result=await db.runTransaction(async tx=>{
    let room=requestedRoom;
    const [user,meta,personal,shared]=await Promise.all([
      tx.get(ref),room ? tx.get(roomMeta(room)) : null,tx.get(limitRef("user","accounts",uid)),tx.get(limitRef("account",username))
    ]);
    const now=Date.now(), account=user.data(), key=meta?.data()?.accountKey;
    if(personal.data()?.lockedUntil>now||shared.data()?.lockedUntil>now)
      throw new HttpsError("resource-exhausted","Too many attempts. Try again in ten minutes.");
    let setup=false,store;
    let access;
    let assigned;
    let choices;
    if (account && !account.disabled && await matches(secret,account)) {
      store=await leadScope(tx,account);
      if (!room) {
        assigned=await accessibleRooms(tx,account,store);
        setup=!!store && !assigned.length;
      }
      if (setup || canEnter(account,store,meta?.data())) {
        access=roomAccess(account,key);
      } else if (!room) {
        choices=assigned.map(row=>({code:row.id,name:row.data().name||row.id,
          storeNumber:storeOf(row.data()),access:roomAccess(account,row.data().accountKey)}))
          .filter(choice=>!choice.access.disabled && (!choice.access.until || choice.access.until>now))
          .sort((a,b)=>a.code.localeCompare(b.code));
        // Start in the room with the longest allowed session so switching to
        // another room can apply its own earlier cutoff.
        const initial=choices.reduce((best,choice)=>!best ||
          (choice.access.until||Infinity)>(best.access.until||Infinity) ? choice : best,null);
        if(initial){
          room=initial.code;
          access=initial.access;
        }
      }
    }
    if(!access || access.disabled || (access.until && access.until<=now)){
      noteFailure(tx,personal,now,MAX_ATTEMPTS);
      if(account)noteFailure(tx,shared,now,32);
      audit(tx,"Account login failed",uid,room,username);
      return null;
    }
    if(!setup && (input.firstRoomName!==undefined || input.firstRoom))
      throw new HttpsError("failed-precondition","This account does not need store setup.");
    if(setup && input.firstRoomName===undefined && !input.firstRoom){
      return {setupStore:store,changeRequired:!!account.force};
    }
    if(account.force&&!input.newPassword)return {changeRequired:true};
    if(setup){
      const label=input.firstRoomName===undefined ? null : validateRoomLabel(input.firstRoomName);
      let update={};
      if(input.newPassword){
        const next=password(input.newPassword,true);
        if(next===secret)throw new HttpsError("invalid-argument","Choose a different password.");
        update={...await credentials(next),force:false};
      }
      const code=label ? await availableRoomCode(tx,store,label) : roomName(input.firstRoom);
      await createLeadRoom(tx,username,account,store,code,input.roomType,update,label);
      const expiresAt=Math.min(Date.now()+ROOM_SESSION_MS,access.until||Infinity);
      tx.set(sessionsFor(code).doc(uid),{uid,username,role:access.role,rights:access.rights,expiresAt,unlockedAt:timestamp()});
      if(personal.exists)tx.delete(personal.ref);
      audit(tx,"Store setup",uid,code,username+" · Store "+store);
      return {ok:true,username,rights:access.rights,roomCode:code,expiresAt};
    }
    const changing=!!input.newPassword;
    let prior=[];
    if(changing){
      const next=password(input.newPassword,true);
      if(next===secret)throw new HttpsError("invalid-argument","Choose a different password.");
      assigned ??= await accessibleRooms(tx,account,store);
      prior=await assignedSessions(tx,assigned.map(d=>d.id),username);
      tx.update(ref,{...await credentials(next),force:false,revision:randomHex()});
      audit(tx,"Account password changed",uid,room,username);
    }
    const expiresAt=Math.min(Date.now()+ROOM_SESSION_MS,access.until||Infinity);
    if(expiresAt<=Date.now())throw new HttpsError("permission-denied","Account expired.");
    const session=sessionsFor(room).doc(uid);
    for(const row of prior)if(row.ref.path!==session.path){tx.delete(row.ref);if(row.id!==uid)tx.delete(libraryAccess(row.id));}
    tx.set(session,{uid,username,role:access.role,rights:access.rights,expiresAt,unlockedAt:timestamp()});
    tx.set(libraryAccess(uid),{uid,expiresAt,updatedAt:timestamp()});
    if(personal.exists)tx.delete(personal.ref);
    audit(tx,"Account login",uid,room,username);
    return {ok:true,username,rights:access.rights,roomCode:room,expiresAt,
      ...(choices ? {rooms:choices.map(({code,name,storeNumber})=>({code,name,storeNumber}))} : {})};
  });
  if(!result)throw new HttpsError("permission-denied","Check your login details and room access.");
  return result;
});

exports.accessDesk = onCall(async request=>{
  const uid = identity(request);
  await requireActiveMasterSession(uid);
  const {action,roomCode,target,scope} = request.data || {};
  const room = roomCode ? roomName(roomCode) : null;
  const roomSessions = room && roomPath(room)+"/adminSessions";
  if (action === "list") {
    const sessions = async (path,scope) => {
      if (!path) return [];
      const rows = await db.collection(path).where("expiresAt",">",Date.now()).get();
      return rows.docs.map(d=>({id:d.id,scope,username:d.data().username||"",expiresAt:d.data().expiresAt}));
    };
    const [master,global,local,events] = await Promise.all([
      db.doc(masterPath).get(),sessions(masterPath+"/sessions","Master"),
      sessions(roomSessions,"Room"),db.collection(ROOT+"/events").orderBy("at","desc").limit(100).get()
    ]);
    return {otp:!!master.data().otpSecret,sessions:[...global,...local],
      events:events.docs.map(d=>({...d.data(),at:typeof d.data().at?.toMillis==="function"?d.data().at.toMillis():0}))};
  }
  return db.runTransaction(async tx=>{
    await requireActiveMasterSession(uid,tx);
    if (action === "revoke") {
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(target) || typeof target !== "string" ||
          !(scope==="Master" || (scope==="Room" && room))) throw new HttpsError("invalid-argument","Select a session.");
      const path = scope==="Master"?masterPath+"/sessions":roomSessions;
      tx.delete(db.doc(path+"/"+target));
      tx.delete(libraryAccess(target));
      audit(tx,"Signed out "+scope,uid,scope==="Master"?null:room,target.slice(-8));
    } else throw new HttpsError("permission-denied","Only session management is available.");
    return {ok:true};
  });
});

const {onDocumentWrittenWithAuthContext} = require("firebase-functions/v2/firestore");
exports.slideActivity = onDocumentWrittenWithAuthContext(ROOT+"/rooms/{room}/photos/{slide}",async event=>{
  const before = event.data.before.data(), after = event.data.after.data();
  const action = !after?"Permanently deleted":!before?"Uploaded":after.trashed?"Recycled":before.trashed?"Restored":
    after.url!==before.url?"Replaced":after.pending!==before.pending?(after.pending?"Held":"Approved"):
    before.order!==after.order?"Reordered":"Edited";
  const uid = event.authId || (after?.uid || "system");
  const room = event.params.room;
  const username = /^[a-zA-Z0-9_-]{1,128}$/.test(uid) ?
    (await sessionsFor(room).doc(uid).get()).data()?.username || "" : "";
  const detail = String(after?.caption || before?.caption || event.params.slide).slice(0,120);
  await db.doc(ROOT+"/events/"+digest(event.id)).set({at:Timestamp.fromDate(new Date(event.time)),
    action,room,detail,uid,username});
});

function normalizeRoomType(type) {
  return type === "general" ? "general" : "opd";
}

function validateRoomType(type) {
  if (type !== "opd" && type !== "general")
    throw new HttpsError("invalid-argument", "Choose OPD or General.");
  return type;
}

exports.listRooms = onCall(async request => {
  if (!request.auth) throw new HttpsError("unauthenticated", "Sign-in required.");
  await requireActiveMasterSession(request.auth.uid);

  const snap = await db.collection(`artifacts/${APP_ID}/public/data/roomMeta`).get();
  // Persist normalized store numbers once. Recheck each room in case another
  // Master Admin moved or renamed it after the directory was read.
  const needsStoreUpdate = row=>row.data().storeNumber!==storeOf(row.data());
  const legacy = snap.docs.filter(needsStoreUpdate);
  for (let i=0; i<legacy.length; i+=100) {
    await db.runTransaction(async tx=>{
      const batch = await Promise.all(legacy.slice(i,i+100).map(row=>tx.get(row.ref)));
      for (const row of batch) {
        if (row.exists && needsStoreUpdate(row))
          tx.update(row.ref,{storeNumber:storeOf(row.data())});
      }
    });
  }
  const rooms = snap.docs.map(d => ({
    id: d.id,
    name:d.data().name||d.id,
    storeNumber:storeOf(d.data()),
    roomType: normalizeRoomType(d.data()?.roomType),
    hasPassword: Boolean(d.data() && d.data().passwordHash)
  }));
  rooms.sort((a, b) => a.id.localeCompare(b.id));
  return { rooms };
});

exports.createRoom = onCall(async request => {
  const uid = identity(request);
  const label = request.data?.name===undefined ? null : validateRoomLabel(request.data.name);
  const store = storeNumber(request.data?.storeNumber ?? "1241");
  if (request.data?.password !== undefined)
    throw new HttpsError("invalid-argument","New rooms use individual accounts. Refresh Control Center to create a room.");
  const roomType = validateRoomType(request.data?.roomType ?? "opd");
  return db.runTransaction(async tx => {
    await requireActiveMasterSession(uid, tx);
    const room = label ? await availableRoomCode(tx,store,label) : roomName(request.data?.roomCode);
    const ref = roomMeta(room);
    if ((await tx.get(ref)).exists) throw new HttpsError("already-exists", "Room already exists.");
    await revoke(tx, roomPath(room) + "/adminSessions", roomPath(room) + "/trustedKiosks");
    tx.create(ref, { sharedDisabled:true, roomType, storeNumber:store, ...(label ? {name:label} : {}), createdAt: timestamp(), kioskEpoch: randomHex() });
    return { ok: true, roomCode: room };
  });
});

// Studio already watches its own session. A room type change triggers a fresh
// status check there without exposing private room metadata to the browser.
function updateRoomSessions(tx, sessions, roomType, moving) {
  for (const session of sessions.docs) {
    const actor=session.data();
    if (moving && actor.username && actor.role==="admin") tx.delete(session.ref);
    else if (roomType && active(session)) tx.update(session.ref,{roomType});
  }
}

exports.setRoomType = onCall(async request => {
  const uid = identity(request);
  const room = roomName(request.data?.roomCode);
  const roomType = validateRoomType(request.data?.roomType);
  const ref = roomMeta(room);
  return db.runTransaction(async tx => {
    await requireActiveMasterSession(uid, tx);
    const meta = await tx.get(ref);
    if (!meta.exists) throw new HttpsError("not-found", "Room unavailable.");
    const store = storeNumber(request.data.storeNumber ?? storeOf(meta.data()));
    const moving=store!==storeOf(meta.data());
    const typeChanged=roomType!==normalizeRoomType(meta.data().roomType);
    const sessions=moving || typeChanged ? await tx.get(sessionsFor(room)) : null;
    if (moving) {
      if(meta.data().accountKey){
        const users = await tx.get(db.collection(accountCollection).where("keys","array-contains",meta.data().accountKey));
        for (const row of users.docs) {
          const account=row.data();
          if (account.role!=="admin") continue;
          if (!account.leadStore && account.keys.length>1)
            throw new HttpsError("failed-precondition","Save the Store Lead’s store in Accounts before moving this room.");
          tx.update(row.ref,{leadStore:account.leadStore||storeOf(meta.data()),
            keys:account.keys.filter(key=>key!==meta.data().accountKey),revision:randomHex()});
        }
      }
    }
    if (sessions) updateRoomSessions(tx,sessions,typeChanged ? roomType : null,moving);
    const label = request.data.name===undefined ? {} : {name:validateRoomLabel(request.data.name)};
    tx.update(ref, { ...label, roomType, storeNumber:store });
    return { roomType, storeNumber:store };
  });
});

exports.resetRoomPassword = onCall(async request => {
  const room = roomName(request.data?.roomCode);
  const next = password(request.data?.newPassword, true);
  return authenticate(request, null, password(request.data?.currentPassword), async (tx, master, uid) => {
    const ref = roomMeta(room);
    const account = await tx.get(ref);
    if (!account.exists) throw new HttpsError("not-found", "Room unavailable.");
    if (!account.data().passwordHash)
      throw new HttpsError("failed-precondition","This room uses individual accounts only.");
    if (await matches(next, account.data()))
      throw new HttpsError("invalid-argument", "Choose a different room password.");
    const update = await credentials(next);
    await requireActiveMasterSession(uid, tx);
    await revoke(tx, roomPath(room) + "/adminSessions", roomPath(room) + "/trustedKiosks");
    tx.update(ref, { ...update, kioskEpoch: randomHex(), pairingHash: remove(), pairingUntil: remove() });
    tx.delete(limitRef("target", room));
    audit(tx,"Room password reset",uid,room);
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
    await requireSlideWritesOpen(tx);
    const [old, target, photos, policy, playback, studioWeeks, archive, studioUploads, screens] = await Promise.all([
      tx.get(roomMeta(oldCode)), tx.get(roomMeta(newCode)),
      tx.get(db.collection(roomPath(oldCode) + "/photos")),
      tx.get(db.doc(roomPath(oldCode)+"/broadcast/policy")),
      tx.get(db.doc(roomPath(oldCode)+"/broadcast/playback")),
      tx.get(db.collection(roomPath(oldCode) + "/studioWeeks")),
      tx.get(db.collection(roomPath(oldCode) + "/archivedSlides")),
      tx.get(db.collection(roomPath(oldCode) + "/studioUploads")),
      tx.get(db.collection(roomPath(oldCode) + "/screens"))
    ]);
    if (!old.exists) throw new HttpsError("not-found", "Room unavailable.");
    if (target.exists) throw new HttpsError("already-exists", "Room already exists.");
    const record = { ...old.data(), updatedAt: timestamp(), kioskEpoch: randomHex() };
    delete record.pairingHash;
    delete record.pairingUntil;
    await revoke(tx, ...[oldCode, newCode].flatMap(code =>
      [roomPath(code) + "/adminSessions", roomPath(code) + "/trustedKiosks"]));
    tx.create(roomMeta(newCode), record);
    for (const [kind,snap] of [["policy",policy],["playback",playback]]) {
      const dest=db.doc(roomPath(newCode)+"/broadcast/"+kind);
      if (snap.exists) { tx.set(dest,snap.data()); tx.delete(snap.ref); }
      else tx.delete(dest);
    }
    for (const kind of ["notice","command"]) {
      tx.delete(db.doc(roomPath(oldCode)+"/broadcast/"+kind));
    }
    for (const photo of photos.docs) {
      tx.create(db.doc(roomPath(newCode) + "/photos/" + photo.id), photo.data());
      tx.delete(photo.ref);
    }
    for (const week of studioWeeks.docs) {
      tx.create(db.doc(roomPath(newCode) + "/studioWeeks/" + week.id), week.data());
      tx.delete(week.ref);
    }
    for (const slide of archive.docs) {
      tx.create(db.doc(roomPath(newCode) + "/archivedSlides/" + slide.id), slide.data());
      tx.delete(slide.ref);
    }
    for (const marker of studioUploads.docs) tx.delete(marker.ref);
    for (const screen of screens.docs) tx.delete(screen.ref);
    tx.delete(limitRef("target", oldCode));
    tx.delete(limitRef("pair", oldCode));
    tx.delete(roomMeta(oldCode));
    audit(tx, "Room renamed", uid, newCode, oldCode + " → " + newCode);
    return { ok: true, roomCode: newCode };
  });
});

exports.slideArchive = onCall(async request => {
  const uid = identity(request), room = roomName(request.data?.roomCode);
  const { action, slideId } = request.data;
  if (!["archive", "restore"].includes(action) || typeof slideId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(slideId))
    throw new HttpsError("invalid-argument", "Choose a slide to archive or restore.");
  const base = roomPath(room);
  const archive = action === "archive";
  const from = db.doc(base + (archive ? "/photos/" : "/archivedSlides/") + slideId);
  const targetCollection = db.collection(base + (archive ? "/archivedSlides" : "/photos"));
  const target = targetCollection.doc(randomHex());
  return db.runTransaction(async tx => {
    await requireSlideWritesOpen(tx);
    const [meta, master, session, source, policy] = await Promise.all([
      tx.get(roomMeta(room)), tx.get(masterSession(uid)), tx.get(db.doc(base + "/adminSessions/" + uid)),
      tx.get(from), tx.get(db.doc(base + "/broadcast/policy"))
    ]);
    const rights = session.data();
    const isMaster = active(master);
    if (!isMaster && (!active(session) || ("username" in rights &&
        !["edit", "delete"].every(permission => rights.rights?.includes(permission)))))
      throw new HttpsError("permission-denied", "Slide editing and deletion access are required.");
    if (!meta.exists || !source.exists) throw new HttpsError("not-found", "This slide is no longer available.");
    if (archive) {
      tx.create(target, { ...source.data(), archivedAt: Date.now() });
    } else {
      const { archivedAt, ...slide } = source.data();
      tx.create(target, {
        ...slide, uid, starts: 0, ends: 0, trashed: 0, timestamp: Date.now(), updatedAt: timestamp(),
        pending: Boolean(slide.pending || (!isMaster && policy.data()?.review))
      });
    }
    tx.delete(from);
    return { ok: true };
  });
});

const IMAGE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;
const CLEANUP_BATCH_SIZE = 25;

// Check every room because room renames and legacy uploads can leave references
// pointing at an image under an earlier room code.
async function referencedRoomImages(prefix) {
  const sets = await Promise.all(["photos", "archivedSlides"].map(kind =>
    db.collectionGroup(kind).limit(5001).get()));
  if (sets.some(set => set.size > 5000))
    throw new HttpsError("resource-exhausted", "There are too many slide records to scan safely in one cleanup.");
  const paths = new Set();
  for (const set of sets) for (const snapshot of set.docs) {
    if (!snapshot.ref.path.startsWith(ROOT + "/rooms/")) continue;
    const slide = snapshot.data();
    const history = Array.isArray(slide.history) ? slide.history : [];
    for (const item of [slide, slide.replacement, ...history].filter(Boolean)) {
      if (typeof item.storagePath === "string" && item.storagePath.startsWith(prefix)) paths.add(item.storagePath);
      if (typeof item.url !== "string") continue;
      try {
        const path = decodeURIComponent(new URL(item.url).pathname);
        const index = path.indexOf(prefix);
        if (index !== -1) paths.add(path.slice(index));
      } catch {}
    }
  }
  return paths;
}

exports.cleanUnusedSlideImages = onCall({ timeoutSeconds: 60 }, async request => {
  const uid = identity(request), room = roomName(request.data?.roomCode);
  await requireActiveMasterSession(uid);
  if (!(await roomMeta(room).get()).exists) throw new HttpsError("not-found", "Room unavailable.");
  const { action, previewId, pageToken } = request.data;
  const preview = db.doc(ROOT + "/cleanupPreviews/" + uid);
  const prefix = `artifacts/${APP_ID}/public/rooms/${room}/`;
  const bucket = getStorage().bucket();
  if (action === "preview") {
    if (pageToken !== undefined && (typeof pageToken !== "string" || pageToken.length > 4096))
      throw new HttpsError("invalid-argument", "Restart the image scan.");
    const used = await referencedRoomImages(prefix);
    const [files, next] = await bucket.getFiles({ prefix, pageToken, autoPaginate: false, maxResults: 500 });
    const oldest = Date.now() - IMAGE_GRACE_MS;
    const candidates = files.filter(file => {
      const name = file.name.slice(prefix.length);
      return file.name.startsWith(prefix) &&
        /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}_[^/]+$/i.test(name) &&
        /^image\/(jpeg|png|webp|gif)$/.test(file.metadata.contentType || "") &&
        Date.parse(file.metadata.timeCreated) <= oldest && /^\d+$/.test(file.metadata.generation || "") &&
        !used.has(file.name);
    }).slice(0, CLEANUP_BATCH_SIZE).map(file => ({
      path: file.name, generation: String(file.metadata.generation), bytes: Number(file.metadata.size) || 0
    }));
    const id = randomHex();
    await preview.set({ id, room, until: Date.now() + 10 * 60000, candidates });
    return {
      previewId: id, count: candidates.length, bytes: candidates.reduce((sum, file) => sum + file.bytes, 0),
      nextPageToken: candidates.length < CLEANUP_BATCH_SIZE ? next?.pageToken || "" : ""
    };
  }
  if (action !== "delete" || typeof previewId !== "string")
    throw new HttpsError("invalid-argument", "Preview the cleanup before confirming.");
  const until = Date.now() + 120000;
  const candidates = await db.runTransaction(async tx => {
    await requireActiveMasterSession(uid, tx);
    await requireSlideWritesOpen(tx);
    const plan = (await tx.get(preview)).data();
    if (plan?.id !== previewId || plan.room !== room || plan.until <= Date.now() || !plan.candidates.length)
      throw new HttpsError("failed-precondition", "This cleanup preview is outdated. Scan again.");
    tx.set(imageCleanupLock, { id: previewId, until });
    tx.delete(preview);
    return plan.candidates;
  });
  let deleted = 0, skipped = 0, failed = 0;
  try {
    const used = await referencedRoomImages(prefix);
    for (const file of candidates) {
      if (used.has(file.path) || Date.now() >= until - 65000) {
        skipped++;
        continue;
      }
      try {
        await bucket.file(file.path, { preconditionOpts: { ifGenerationMatch: file.generation } }).delete();
        deleted++;
      } catch (error) {
        if ([404, 412].includes(Number(error.code))) skipped++;
        else {
          failed++;
          console.warn("Unused image could not be removed", error.code);
        }
      }
    }
    return { deleted, skipped, failed };
  } finally {
    await db.runTransaction(async tx => {
      if ((await tx.get(imageCleanupLock)).data()?.id === previewId) tx.delete(imageCleanupLock);
    });
  }
});

exports.deleteRoom = onCall(async request => {
  const uid = identity(request);
  const roomCode = roomName(request.data?.roomCode);
  // Hold the room and grant reads through cleanup so a transfer or revocation
  // cannot redirect a confirmed deletion to a different store.
  const res = await db.runTransaction(tx=>deleteRoomData(tx,uid,roomCode),{maxAttempts:1});
  // Clean up screens outside the transaction so a concurrent TV heartbeat cannot abort commit.
  try {
    const screensSnap = await db.collection(roomPath(roomCode) + "/screens").get();
    for (const s of screensSnap.docs || []) {
      try { await s.ref.delete(); } catch {}
    }
  } catch {}
  return res;
});

async function deleteRoomData(tx,uid,roomCode) {
  const base = roomPath(roomCode);
  await requireSlideWritesOpen(tx);
  const metaSnap=await tx.get(roomMeta(roomCode));
  let actor;
  if (!active(await tx.get(masterSession(uid)))) {
    const session=await tx.get(sessionsFor(roomCode).doc(uid));
    if (!active(session)) throw new HttpsError("permission-denied","Sign in to this room first.");
    actor=session.data();
    await requireStoreLead(tx,actor,metaSnap.data());
  }
  if (!metaSnap.exists) throw new HttpsError("not-found","Room unavailable.");
  const collections=["photos","adminSessions","trustedKiosks","studioWeeks","archivedSlides","studioUploads"];
  const groups=await Promise.all(collections.map(name=>tx.get(db.collection(base+"/"+name))));
  const accountKey = metaSnap.data().accountKey;
  const accountsSnap = accountKey
    ? await tx.get(db.collection(accountCollection).where("keys", "array-contains", accountKey))
    : { docs: [] };

  const prefix = `artifacts/${APP_ID}/public/rooms/${roomCode}/`;
  const paths = new Set();
  for (const d of [...groups[0].docs, ...groups[4].docs]) {
    const data = d.data() || {};
    const candidates = [
      data.storagePath,
      data.replacement?.storagePath,
      ...(Array.isArray(data.history) ? data.history.map(h => h?.storagePath) : [])
    ];
    for (const sp of candidates) {
      if (typeof sp === "string" && sp.startsWith(prefix)) paths.add(sp);
    }
  }

  if (paths.size) {
    const bucket = getStorage().bucket();
    for (const sp of paths) {
      try {
        await bucket.file(sp).delete({ ignoreNotFound: true });
      } catch (error) {
        console.warn("Room image cleanup failed", roomCode, error?.code);
        throw new HttpsError("unavailable", "Some room images could not be removed. Try deleting the room again.");
      }
    }
  }

  for (const group of groups) {
    for (const doc of group.docs) tx.delete(doc.ref);
  }
  for (const kind of ["policy", "playback", "notice", "command"]) {
    tx.delete(db.doc(base + "/broadcast/" + kind));
  }
  for (const d of accountsSnap.docs) {
    const data = d.data() || {};
    const overrides = { ...(data.overrides || {}) };
    delete overrides[accountKey];
    tx.update(d.ref, {
      ...(data.role==="admin" && !data.leadStore && data.keys.length===1 ? {leadStore:storeOf(metaSnap.data())} : {}),
      keys: (data.keys || []).filter(k => k !== accountKey),
      overrides,
      revision: randomHex(),
      updatedAt: timestamp()
    });
  }
  tx.delete(limitRef("target", roomCode));
  tx.delete(limitRef("pair", roomCode));
  tx.delete(roomMeta(roomCode));
  audit(tx,"Room deleted",uid,roomCode,actor?.username||"Master Admin");
  return {ok:true};
}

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
  const meta = active(session) ? (await roomMeta(room).get()).data() : null;
  const unlocked = Boolean(meta && (session.data().username || (meta.passwordHash && !meta.sharedDisabled)));
  if (unlocked) await libraryAccess(uid).set({ uid, expiresAt: session.data().expiresAt, updatedAt: timestamp() });
  const review = unlocked && !!(await db.doc(roomPath(room)+"/broadcast/policy").get()).data()?.review;
  return { exists: unlocked, unlocked, review, ...(unlocked ? {roomCode:room,roomType: normalizeRoomType(meta.roomType)} : {}), canGenerate:unlocked && (!session.data().username || (Array.isArray(session.data().rights) && session.data().rights.includes("generate"))) };
});

// Replace the previously deployed callable so old clients cannot bypass Control Center.
exports.changeRoomPassword = onCall(async () => {
  throw new HttpsError("permission-denied", "Reset room passwords in Control Center.");
});

exports.lockRoom = onCall(async request => {
  if (!request.auth) return { ok: true };
  const roomCode = normalizeRoomCode(request.data && request.data.roomCode);
  if (!roomCode) return { ok: true };
  await Promise.all([
    db.doc(`artifacts/${APP_ID}/public/data/rooms/${roomCode}/adminSessions/${request.auth.uid}`).delete(),
    libraryAccess(request.auth.uid).delete()
  ]);
  return { ok: true };
});

// Check only display heartbeats. Missing room parent documents are valid in Firestore.
const { unusedStudioImage } = require("./studio-cleanup.cjs");

// Inspect one page per day. Only block writes if a deletion is likely,
// then recheck all rooms under the same lock as manual image cleanup.
async function cleanStudioImages() {
  const prefix = `artifacts/${APP_ID}/public/rooms/`;
  const bucket = getStorage().bucket();
  const cursor = db.doc(ROOT + "/system/studioCleanup");
  const pageToken = (await cursor.get()).data()?.pageToken || undefined;
  const [files, next] = await bucket.getFiles({ prefix, pageToken, autoPaginate:false, maxResults:500 });
  const used = await referencedRoomImages(prefix);
  const candidates = files.filter(file => unusedStudioImage(file, prefix, used, Date.now()));
  if (candidates.length) {
    const id = randomHex(), until = Date.now() + 120000;
    try {
      await db.runTransaction(async tx => {
        await requireSlideWritesOpen(tx);
        tx.set(imageCleanupLock, { id, until });
      });
    } catch (error) {
      if (error?.code === "unavailable") return;
      throw error;
    }
    try {
      const live = await referencedRoomImages(prefix);
      for (const file of candidates.slice(0, CLEANUP_BATCH_SIZE)) {
        if (Date.now() >= until - 65000) return;
        if (live.has(file.name)) continue;
        try {
          await bucket.file(file.name, {
            preconditionOpts: { ifGenerationMatch: file.metadata.generation }
          }).delete();
        } catch (error) {
          if (![404, 412].includes(Number(error.code))) console.warn("Studio cleanup failed", error.code);
        }
      }
    } catch (error) {
      if (error?.code === "resource-exhausted") return;
      throw error;
    } finally {
      await db.runTransaction(async tx => {
        if ((await tx.get(imageCleanupLock)).data()?.id === id) tx.delete(imageCleanupLock);
      });
    }
    if (candidates.length > CLEANUP_BATCH_SIZE) return;
  }
  await cursor.set({ pageToken: next?.pageToken || "" });
}

const { onSchedule } = require("firebase-functions/v2/scheduler");
exports.purgeOfflineDisplays = onSchedule({
  schedule: "0 0,12 * * *",
  timeZone: "UTC",
  maxInstances: 1,
  concurrency: 1,
  timeoutSeconds: 120
}, async event => {
  const cutoff = Timestamp.fromMillis(Date.now() - 100000 - 30 * 60000);
  const rooms = await db.collection(`artifacts/${APP_ID}/public/data/rooms`).listDocuments();
  let removed = 0;
  async function cleanRoom(room) {
    const stale = room.collection("screens").where("seen", "<=", cutoff).limit(100);
    let query = stale;
    while (true) {
      const page = await query.get();
      for (let i = 0; i < page.size; i += 10) {
        await Promise.all(page.docs.slice(i, i + 10).map(async screen => {
          if (!(screen.get("seen") instanceof Timestamp)) return;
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
  if (new Date(event.scheduleTime).getUTCHours() === 0) await cleanStudioImages();
});

// A TV has its own Firebase identity. Device grants never mint admin sessions.
const TV_DAY = 86400000;
const tvDigest = (room, code) => crypto.createHash("sha256").update(room + ":" + code).digest("hex");
function hexEquals(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length || !/^[0-9a-f]+$/i.test(a) || !/^[0-9a-f]+$/i.test(b)) return false;
  return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

const PAIR_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
function generatePairCode() {
  const bytes = crypto.randomBytes(6);
  let out = "";
  for (let i = 0; i < 6; i++) out += PAIR_ALPHABET[bytes[i] & 31];
  return out;
}

async function requireTrustedKioskManager(tx, uid, roomCode, metaSnap) {
  const masterRef = db.doc(`artifacts/${APP_ID}/public/data/system/masterAdmin/sessions/${uid}`);
  const roomSessionRef = db.doc(`artifacts/${APP_ID}/public/data/rooms/${roomCode}/adminSessions/${uid}`);
  const [masterSnap, roomSnap] = await Promise.all([tx.get(masterRef), tx.get(roomSessionRef)]);
  if (active(masterSnap)) return { isMaster: true };
  if (active(roomSnap)) {
    const d = roomSnap.data() || {};
    if (!d.username) {
      if (!metaSnap?.data()?.sharedDisabled) return { isMaster: false };
    } else if (Array.isArray(d.rights) && d.rights.includes("displays")) {
      return { isMaster: false };
    }
  }
  throw new HttpsError("permission-denied", "Room Admin or Master Admin access required.");
}

exports.manageTrustedKiosk = onCall(async request => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Sign in first.");
  const {action, deviceId, code, label} = request.data || {};
  const roomCode = roomName(request.data?.roomCode);
  const cleanLabel = typeof label === "string" ? label.trim().slice(0, 40) : "";
  const root = "artifacts/" + APP_ID + "/public/data";
  const metaRef = db.doc(root + "/roomMeta/" + roomCode);
  const devices = db.collection(root + "/rooms/" + roomCode + "/trustedKiosks");
  if (action === "issue" || action === "revoke" || action === "approve" || action === "rename") {
    if (action === "revoke" || action === "approve" || action === "rename") {
      if (typeof deviceId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(deviceId))
        throw new HttpsError("invalid-argument", "Invalid device.");
    }
    if (action === "revoke") {
      const assignRef = db.doc(root + "/trustedAssignments/" + deviceId);
      await db.runTransaction(async tx => {
        const [meta, assign] = await Promise.all([tx.get(metaRef), tx.get(assignRef)]);
        await requireTrustedKioskManager(tx, uid, roomCode, meta);
        tx.delete(devices.doc(deviceId));
        if (assign.exists && assign.data()?.roomCode === roomCode) tx.delete(assignRef);
        audit(tx, "TV revoked", uid, roomCode, deviceId.slice(-8));
      });
      return {ok:true};
    }
    if (action === "rename") {
      const ref = devices.doc(deviceId);
      await db.runTransaction(async tx => {
        const [meta, snap] = await Promise.all([tx.get(metaRef), tx.get(ref)]);
        await requireTrustedKioskManager(tx, uid, roomCode, meta);
        if (!snap.exists) throw new HttpsError("not-found", "Paired TV not found.");
        tx.update(ref, {label: cleanLabel});
      });
      return {ok:true, label: cleanLabel};
    }
    if (action === "approve") {
      const now = Date.now();
      const assignRef = db.doc(root + "/trustedAssignments/" + deviceId);
      await db.runTransaction(async tx => {
        const [meta, assign] = await Promise.all([tx.get(metaRef), tx.get(assignRef)]);
        const actor = await requireTrustedKioskManager(tx, uid, roomCode, meta);
        if (!meta.exists) throw new HttpsError("not-found", "Room unavailable.");
        if (!actor.isMaster && assign.exists && assign.data()?.roomCode &&
            assign.data().roomCode !== roomCode && assign.data().expiresAt > now) {
          throw new HttpsError("permission-denied", "This TV was recently assigned to another room.");
        }
        const epoch = meta.data().kioskEpoch || crypto.randomBytes(16).toString("hex");
        if (!meta.data().kioskEpoch) tx.update(metaRef, {kioskEpoch: epoch});
        tx.set(devices.doc(deviceId), {epoch, renewAt: now + TV_DAY, expiresAt: now + 7 * TV_DAY, label: cleanLabel});
        tx.set(assignRef, {roomCode, label: cleanLabel, expiresAt: now + 10 * 60000});
        audit(tx, "TV approved", uid, roomCode);
      });
      return {ok:true, label: cleanLabel};
    }
    const secret = generatePairCode();
    const until = Date.now() + 10*60000;
    await db.runTransaction(async tx => {
      const meta = await tx.get(metaRef);
      await requireTrustedKioskManager(tx, uid, roomCode, meta);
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
  const invalid = () => new HttpsError("permission-denied","Pairing unavailable. Request a new code from an admin.");
  const result = await db.runTransaction(async tx => {
    const personalRef = limitRef("user", "pair", uid);
    const sharedRef = limitRef("pair", roomCode);
    const [meta, device, personal, shared] = await Promise.all([
      tx.get(metaRef), tx.get(ref),
      action === "pair" ? tx.get(personalRef) : Promise.resolve(null),
      action === "pair" ? tx.get(sharedRef) : Promise.resolve(null)
    ]);
    const settings = meta.data() || {}, grant = device.data() || {}, now = Date.now();
    if (action === "pair") {
      const until = Math.max(personal.data()?.lockedUntil || 0, shared.data()?.lockedUntil || 0);
      if (until > now) {
        throw new HttpsError("resource-exhausted", "Too many attempts. Try again in " +
          Math.ceil((until - now) / 60000) + " minute(s).");
      }
      const cleanCode = typeof code === "string" ? code.toUpperCase().replace(/[-\s]/g, "") : "";
      if (!settings.kioskEpoch || !/^[A-HJ-NP-Z2-9]{6}$/.test(cleanCode) ||
          !(settings.pairingUntil > now) || !hexEquals(settings.pairingHash, tvDigest(roomCode,cleanCode))) {
        noteFailure(tx, personal, now, MAX_ATTEMPTS);
        if (meta.exists) noteFailure(tx, shared, now, 32);
        audit(tx, "TV pairing failed", uid, roomCode);
        return null;
      }
      tx.update(metaRef,{pairingHash:FieldValue.delete(),pairingUntil:FieldValue.delete()});
      if (personal.exists) tx.delete(personal.ref);
      audit(tx, "TV paired", uid, roomCode);
    } else {
      if (!settings.kioskEpoch || grant.epoch !== settings.kioskEpoch || !(grant.expiresAt > now)) throw invalid();
      if (now < grant.renewAt) return {ok:true};
    }
    const nextLabel = cleanLabel || (typeof grant.label === "string" ? grant.label : "");
    tx.set(ref,{epoch:settings.kioskEpoch,renewAt:now+TV_DAY,expiresAt:now+7*TV_DAY,label:nextLabel});
    return {ok:true};
  });
  if (!result) throw invalid();
  return result;
});
