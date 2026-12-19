// Run with node --test tests/auth.test.cjs. No Firebase credentials or network.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const vm = require("node:vm");
const root = "artifacts/opdslide/public/data/";
const master = "system/masterAdmin";
const source = fs.readFileSync(require.resolve("../functions/index.js"), "utf8");

function fixture() {
  let now = Date.now(), tail = Promise.resolve();
  const records = new Map(), api = {};
  const erase = Symbol("delete");
  const snapshot = path => {
    const data = records.get(path);
    return {id:path.split("/").pop(), ref:doc(path), exists:!!data, data:()=>data};
  };
  const doc = path => ({path, get:()=>snapshot(path), delete:()=>records.delete(path)});
  const db = {
    doc, collection:path=>({path, doc:id=>doc(path+"/"+id), query:true}),
    runTransaction(fn) {
      // Serialize commits, discard writes on exceptions and enforce Firestore read order.
      const operation = tail.then(async () => {
        const staged = new Map();
        const result = await fn({
          get({path,query}) {
            assert.equal(staged.size,0);
            if (!query) return snapshot(path);
            const children = [...records.keys()].filter(k=>k.startsWith(path+"/") && !k.slice(path.length+1).includes("/"));
            return {docs:children.map(snapshot)};
          },
          set:(ref,data)=>staged.set(ref.path,data),
          create(ref,data) { assert(!records.has(ref.path)); staged.set(ref.path,data); },
          delete:ref=>staged.set(ref.path,erase),
          update(ref,data) {
            assert(records.has(ref.path));
            const copy = {...records.get(ref.path),...data};
            for (const key in copy) if (copy[key]===erase) delete copy[key];
            staged.set(ref.path,copy);
          }
        });
        for (const [key,value] of staged) {
          if (value===erase) records.delete(key);
          else records.set(key,value);
        }
        return result;
      });
      tail = operation.catch(()=>{});
      return operation;
    }
  };
  const firestore = Object.assign(()=>db,{FieldValue:{serverTimestamp:()=>now, delete:()=>erase}});
  class HttpsError extends Error {
    constructor(code,message) {super(message); this.code=code;}
  }
  const mocks = {
    "firebase-admin":{initializeApp(){},firestore,auth:()=>({verifyIdToken:async proof=>proof})},
    "otpauth":require("../functions/node_modules/otpauth"),
    "firebase-functions/v2/firestore":{onDocumentWrittenWithAuthContext:(_,fn)=>fn},
    "firebase-functions/v2/https":{onCall:f=>f,HttpsError},
    "firebase-functions/v2/scheduler":{onSchedule:()=>{}}
  };
  vm.runInNewContext(source,{exports:api,require:k=>mocks[k]??require(k),Buffer,Date:{now:()=>now}});
  const call = (name,uid,data={},token={})=>api[name]({auth:uid?{uid,token}:null,data});
  function legacy(path,password) {
    const salt = crypto.randomBytes(16);
    records.set(root+path,{salt:salt.toString("hex"),
      passwordHash:crypto.pbkdf2Sync(password,salt,120000,32,"sha512").toString("hex")});
  }
  return {call,legacy,now:()=>now,seed:(key,data)=>records.set(root+key,data),advance:ms=>now+=ms,get:key=>records.get(root+key)};
}

const denied = {code:"permission-denied"};
const invalid = {code:"invalid-argument"};
const limited = {code:"resource-exhausted"};

test("initial setup requires a trusted claim and cannot overwrite an existing master",async()=>{
  const {call,get} = fixture();
  const setup = (password,token)=>call("unlockMasterAdmin","owner",{password},token);
  await assert.rejects(setup("abcdef"),denied);
  assert(!get(master));
  const claim = {bootstrapMaster:true};
  await assert.rejects(setup("abcde",claim),invalid);
  await setup("abcdef",claim);
  await assert.rejects(setup("different",claim),denied);
  assert.equal(get(master).iterations,220000);
  await assert.rejects(call("createRoom","owner",{roomCode:"AA",password:"12345"}),invalid);
  await call("createRoom","owner",{roomCode:"AA",password:"123456"});
  await assert.rejects(call("unlockRoom",null,{roomCode:"AA",password:"123456"}),{code:"unauthenticated"});
});

test("master rotation needs a session and current password and revokes every master",async()=>{
  const {call,legacy,get} = fixture();
  legacy(master,"abcdef");
  const change = {currentPassword:"abcdef",newPassword:"ghijkl"};
  await assert.rejects(call("changeMasterPassword","a",change),denied);
  for (const uid of ["a","b"]) await call("unlockMasterAdmin",uid,{password:"abcdef"});
  await assert.rejects(call("changeMasterPassword","a",{...change,currentPassword:"wrong!"}),denied);
  await assert.rejects(call("changeMasterPassword","a",{...change,newPassword:"12345"}),invalid);
  await call("changeMasterPassword","a",change);
  for (const uid of ["a","b"]) assert(!get(master+"/sessions/"+uid));
  await assert.rejects(call("unlockMasterAdmin","a",{password:"abcdef"}),denied);
  await call("unlockMasterAdmin","a",{password:"ghijkl"});
});

test("legacy room password, targeted reset and mandatory TV re-pair",async()=>{
  const {call,legacy,get} = fixture();
  legacy(master,"abcdef");
  await call("unlockMasterAdmin","owner",{password:"abcdef"});
  const tv = (action,uid,code)=>call("manageTrustedKiosk",uid,{action,roomCode:"AA",code});
  for (const roomCode of ["AA","BB"]) {
    legacy("roomMeta/"+roomCode,"1234");
    await call("unlockRoom","a",{roomCode,password:"1234"});
  }
  await tv("pair","tv",(await tv("issue","owner")).code);
  const old = (await tv("issue","owner")).code;
  const reset = {roomCode:"AA",currentPassword:"abcdef",newPassword:"123456"};
  await assert.rejects(call("changeRoomPassword","a",reset),denied);
  await assert.rejects(call("resetRoomPassword","a",reset),denied);
  await assert.rejects(call("resetRoomPassword","owner",{...reset,currentPassword:"bad"}),denied);
  await assert.rejects(call("resetRoomPassword","owner",{...reset,newPassword:"12345"}),invalid);
  assert(get("rooms/AA/trustedKiosks/tv"));
  await call("resetRoomPassword","owner",reset);
  assert(!get("rooms/AA/adminSessions/a"));
  assert(!get("rooms/AA/trustedKiosks/tv"));
  assert(get("rooms/BB/adminSessions/a"));
  await assert.rejects(tv("renew","tv"),denied);
  await assert.rejects(tv("pair","tv",old),denied);
  await tv("pair","tv",(await tv("issue","owner")).code);
  await assert.rejects(call("unlockRoom","a",{roomCode:"AA",password:"1234"}),denied);
  await call("unlockRoom","a",{roomCode:"AA",password:"123456"});
});

test("parallel failed logins commit counters, shared limit survives UID changes and expires",async()=>{
  const {call,legacy,advance} = fixture();
  legacy("roomMeta/AA","1234");
  const login = (uid,password)=>call("unlockRoom",uid,{roomCode:"AA",password});
  for (let i=0;i<4;i++) {
    await Promise.all(Array.from({length:8},()=>assert.rejects(login("user"+i,"wrong"),denied)));
    await assert.rejects(login("user"+i,"1234"),limited);
  }
  await assert.rejects(login("fresh","1234"),limited);
  advance(600001);
  await login("user0","1234");
  advance(30*86400000+1);
  assert.equal((await call("checkRoomStatus","user0",{roomCode:"AA"})).unlocked,false);
});

test("renaming a room preserves the latest password and slides without copying grants",async()=>{
  const {legacy,seed,call,get} = fixture();
  legacy(master,"abcdef");
  legacy("roomMeta/AA","123456");
  seed("rooms/AA/photos/slide",{caption:"Slide"});
  await call("unlockMasterAdmin","owner",{password:"abcdef"});
  await call("unlockRoom","user",{roomCode:"AA",password:"123456"});
  await call("renameRoom","owner",{oldCode:"AA",newCode:"BB"});
  assert(!get("rooms/AA/adminSessions/user"));
  assert(!get("rooms/BB/adminSessions/owner"));
  assert(!get("roomMeta/AA"));
  assert.equal(get("rooms/BB/photos/slide").caption,"Slide");
  await call("unlockRoom","user",{roomCode:"BB",password:"123456"});
});

test("authenticator setup, fresh codes and replay protection",async()=>{
  const {call,legacy,advance,now,get}=fixture();
  const {TOTP}=require("../functions/node_modules/otpauth");
  legacy(master,"master");
  const login=code=>call("unlockMasterAdmin","device",{password:"master",code});
  await login();
  const configure=(action,code)=>call("configureSecurity","device",{currentPassword:"master",action,code});
  const {secret}=await configure("prepare");
  const next=()=>new TOTP({secret}).generate({timestamp:now()});
  await assert.rejects(configure("enable","invalid"),invalid);
  await configure("enable",next());
  assert(!get(master+"/sessions/device"));
  await assert.rejects(login(),denied);
  await assert.rejects(login(next()),denied);
  advance(30000);
  await login(next());
  await assert.rejects(login(next()),denied);
  advance(30000);
  await configure("disable",next());
  await login();
});

test("only assigned verified managers get expiring, revocable room access",async()=>{
  const {call,legacy,advance,now,get}=fixture();
  legacy(master,"master");
  legacy("roomMeta/AA","123456");
  const email="editor@example.org";
  const proof=()=>({uid:"person",auth_time:Math.floor(now()/1000),email_verified:true,email,firebase:{sign_in_provider:"password"}});
  const desk=action=>call("accessDesk","owner",{action,email,until:now()+60000,roomCode:"AA"});
  await assert.rejects(desk("assign"),denied);
  await call("unlockMasterAdmin","owner",{password:"master"});
  await desk("assign");
  advance(1000);
  const grant=token=>call("emailAccess","browser",{roomCode:"AA",proof:token});
  await assert.rejects(grant({...proof(),email_verified:false}),denied);
  await grant(proof());
  assert.equal(get("rooms/AA/adminSessions/browser").expiresAt,now()+59000);
  await assert.rejects(grant(proof()),denied);
  await desk("remove");
  assert(!get("rooms/AA/adminSessions/browser"));
  await desk("assign");
  advance(61000);
  await assert.rejects(grant(proof()),denied);
});

test("verified recovery address resets master and ends sessions",async()=>{
  const {call,legacy,advance,now,get}=fixture();
  legacy(master,"master");
  await call("unlockMasterAdmin","owner",{password:"master"});
  const email="owner@example.org";
  await call("configureSecurity","owner",{currentPassword:"master",action:"recovery",email});
  await call("unlockMasterAdmin","owner",{password:"master"});
  advance(1500);
  const recover=address=>call("emailAccess","browser",{action:"recover",newPassword:"secret",
    proof:{uid:address,email:address,email_verified:true,auth_time:Math.floor(now()/1000),firebase:{sign_in_provider:"password"}}});
  await assert.rejects(recover("someone@example.org"),denied);
  await recover(email);
  assert(!get(master+"/sessions/owner"));
  await call("unlockMasterAdmin","owner",{password:"secret"});
});
