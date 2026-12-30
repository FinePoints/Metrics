// Run with node --test tests/auth.test.cjs. No Firebase credentials or network.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const vm = require("node:vm");
const root = "artifacts/opdslide/public/data/";
const master = "system/masterAdmin";
const source = fs.readFileSync(require.resolve("../functions/index.js"), "utf8");
const { verifyOwner, rotateMasterPassword } = require("../scripts/recover-master-admin.cjs");

function fixture({removeFile, listFiles = []}={}) {
  let now = Date.now(), tail = Promise.resolve();
  const records = new Map(), api = {}, deletedFiles = [];
  const erase = Symbol("delete");
  const snapshot = path => {
    const data = records.get(path);
    return {id:path.split("/").pop(), ref:doc(path), exists:!!data, data:()=>data};
  };
  const queryDocs = (path, filter) => {
    const children = [...records.keys()].filter(k=>k.startsWith(path+"/") && !k.slice(path.length+1).includes("/"));
    return {docs:children.filter(key=>!filter||filter(records.get(key))).map(snapshot)};
  };
  const doc = path => ({path, get:()=>snapshot(path), delete:()=>records.delete(path),set:data=>records.set(path,data)});
  const db = {
    doc, collectionGroup:kind=>({limit:max=>({get:async()=>{
      const docs=[...records.keys()].filter(key=>key.split("/").at(-2)===kind).slice(0,max).map(snapshot);
      return {docs,size:docs.length};
    }})}), collection:path=>({path,listDocuments:async()=>[], doc:id=>doc(path+"/"+id), query:true,
      get:async()=>queryDocs(path),
      where:(key,op,value)=>{
        assert(["==","in","array-contains"].includes(op));
        const filter = r=>op==="==" ? r[key]===value : op==="in" ? value.includes(r[key]) :
          Array.isArray(r[key])&&r[key].includes(value);
        return {path,query:true,filter,get:async()=>queryDocs(path,filter)};
      }}),
    batch() {
      const staged = [];
      return {
        set:(ref,data)=>staged.push(()=>records.set(ref.path,data)),
        delete:ref=>staged.push(()=>records.delete(ref.path)),
        update:(ref,data)=>staged.push(()=>{
          assert(records.has(ref.path));
          const copy = {...records.get(ref.path),...data};
          for (const key in copy) if (copy[key]===erase) delete copy[key];
          records.set(ref.path,copy);
        }),
        commit:async()=>{ for (const fn of staged) fn(); }
      };
    },
    runTransaction(fn) {
      // Serialize commits, discard writes on exceptions and enforce Firestore read order.
      const operation = tail.then(async () => {
        const staged = new Map();
        const result = await fn({
          get({path,query,filter}) {
            assert.equal(staged.size,0);
            if (!query) return snapshot(path);
            return queryDocs(path,filter);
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
  const FieldValue = {serverTimestamp:()=>now, delete:()=>erase};
  const storage = ()=>({bucket:()=>({
    getFiles:async()=>[listFiles],
    file:(path,conditions)=>({delete:async options=>{
      await removeFile?.(path,options,conditions);
      deletedFiles.push(path);
    }})
  })});
  class HttpsError extends Error {
    constructor(code,message) {super(message); this.code=code;}
  }
  const mocks = {
    "firebase-admin/app":{initializeApp(){}},
    "firebase-admin/firestore":{getFirestore:()=>db,FieldValue,Timestamp:{fromMillis:ms=>ms}},
    "firebase-admin/storage":{getStorage:storage},
    "./password-credentials.cjs":require("../functions/password-credentials.cjs"),
    "./studio-cleanup.cjs":require("../functions/studio-cleanup.cjs"),
    "otpauth":require("../functions/node_modules/otpauth"),
    "firebase-functions/v2/firestore":{onDocumentWrittenWithAuthContext:(_,fn)=>fn},
    "firebase-functions/v2/https":{onCall:(options,handler)=>handler||options,HttpsError},
    "firebase-functions/v2/scheduler":{onSchedule:(_,fn)=>fn}
  };
  vm.runInNewContext(source,{exports:api,require:k=>mocks[k]??require(k),Buffer,URL,
    Date:class extends Date {static now(){return now;}}});
  const call = (name,uid,data={},token={})=>api[name]({auth:uid?{uid,token}:null,data});
  function legacy(path,password) {
    const salt = crypto.randomBytes(16);
    records.set(root+path,{salt:salt.toString("hex"),
      passwordHash:crypto.pbkdf2Sync(password,salt,120000,32,"sha512").toString("hex")});
  }
  return {api,call,db,legacy,deletedFiles,now:()=>now,seed:(key,data)=>records.set(root+key,data),advance:ms=>now+=ms,get:key=>records.get(root+key),keys:()=>[...records.keys()]};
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
  await call("createRoom","owner",{roomCode:"AA"});
  await assert.rejects(call("unlockRoom",null,{roomCode:"AA",password:"123456"}),{code:"unauthenticated"});
});

test("remembered Master Admin sessions survive twelve hours and still expire and revoke",async()=>{
  const {call,legacy,advance,now}=fixture();
  legacy(master,"master");
  const unlock=(uid,remember)=>call("unlockMasterAdmin",uid,{password:"master",remember});
  const status=uid=>call("getMasterStatus",uid);
  assert.equal((await unlock("tab",false)).expiresAt,now()+12*60*60*1000);
  assert.equal((await unlock("remembered",true)).expiresAt,now()+7*24*60*60*1000);
  assert.equal((await unlock("legacy")).expiresAt,now()+12*60*60*1000);
  assert.equal((await unlock("invalid","true")).expiresAt,now()+12*60*60*1000);
  advance(12*60*60*1000);
  assert.equal((await status("tab")).sessionValid,false);
  assert.equal((await status("remembered")).sessionValid,true);
  await call("lockMasterAdmin","remembered");
  assert.equal((await status("remembered")).sessionValid,false);
  await unlock("remembered",true);
  advance(7*24*60*60*1000);
  assert.equal((await status("remembered")).sessionValid,false);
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
  seed("rooms/AA/studioWeeks/2026-23",{slides:{slide_title:"title.jpg"}});
  seed("rooms/AA/archivedSlides/saved",{url:"https://example.test/saved"});
  await call("unlockMasterAdmin","owner",{password:"abcdef"});
  await call("unlockRoom","user",{roomCode:"AA",password:"123456"});
  await call("renameRoom","owner",{oldCode:"AA",newCode:"BB"});
  assert(!get("rooms/AA/adminSessions/user"));
  assert(!get("rooms/BB/adminSessions/owner"));
  assert(!get("roomMeta/AA"));
  assert.equal(get("rooms/BB/photos/slide").caption,"Slide");
  assert.equal(get("rooms/BB/studioWeeks/2026-23").slides.slide_title,"title.jpg");
  assert(!get("rooms/AA/studioWeeks/2026-23"));
  assert(get("rooms/BB/archivedSlides/saved"));
  assert(!get("rooms/AA/archivedSlides/saved"));
  await call("unlockRoom","user",{roomCode:"BB",password:"123456"});
});

test("a named Room Admin can archive and restore independent slides only in their assigned room",async()=>{
  const {call,legacy,seed,get,keys}=fixture();
  legacy(master,"master");
  legacy("roomMeta/AA","roompass");
  legacy("roomMeta/BB","roompass");
  seed("rooms/AA/photos/slide_title",{url:"https://example.test/old",ends:1,history:[{url:"https://example.test/history"}]});
  seed("rooms/BB/photos/slide_title",{url:"https://example.test/other"});
  const archive=(uid,action,slideId)=>call("slideArchive",uid,{roomCode:"AA",action,slideId});
  await assert.rejects(archive("outsider","archive","slide_title"),denied);
  await call("unlockMasterAdmin","owner",{password:"master"});
  await call("manageAccounts","owner",{username:"roomadmin",password:"secret123",rooms:["AA"],role:"admin",action:"create"});
  await call("accountLogin","room",{roomCode:"AA",username:"roomadmin",password:"secret123"});
  assert.equal(get("rooms/AA/adminSessions/room").role,"admin");
  await assert.rejects(call("slideArchive","room",{roomCode:"BB",action:"archive",slideId:"slide_title"}),denied);
  await archive("room","archive","slide_title");
  assert(!get("rooms/AA/photos/slide_title"));
  const saved=keys().find(key=>key.startsWith(root+"rooms/AA/archivedSlides/")).split("/").at(-1);
  assert.equal(get("rooms/AA/archivedSlides/"+saved).history.length,1);
  seed("rooms/AA/photos/slide_title",{url:"https://example.test/new"});
  seed("rooms/AA/broadcast/policy",{review:true});
  await archive("room","restore",saved);
  assert(!get("rooms/AA/archivedSlides/"+saved));
  assert.equal(get("rooms/AA/photos/slide_title").url,"https://example.test/new");
  const restored=keys().find(key=>key.startsWith(root+"rooms/AA/photos/")&&!key.endsWith("/slide_title"));
  assert.equal(get(restored.slice(root.length)).url,"https://example.test/old");
  assert.equal(get(restored.slice(root.length)).pending,true);
  assert.equal(get(restored.slice(root.length)).ends,0);
});

test("image cleanup confirms a fixed preview and rechecks all references before deletion",async()=>{
  const prefix="artifacts/opdslide/public/rooms/AA/";
  const path=label=>prefix+"aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee_"+label+".jpg";
  const file=(name,timeCreated="2020-01-01T12:00:00Z")=>({
    name,metadata:{generation:"12345678901234567",timeCreated,size:"12",contentType:"image/jpeg"}
  });
  const listFiles=[file(path("archived")),file(path("queued")),file(path("history")),
    file(path("relinked")),file(path("orphan")),file(path("fresh"),new Date().toISOString()),file(prefix+"legacy.jpg")];
  const {call,legacy,seed,get,deletedFiles}=fixture({listFiles,removeFile:(name,options,conditions)=>{
    assert.equal(conditions.preconditionOpts.ifGenerationMatch,"12345678901234567");
    assert(get("system/imageCleanup"));
  }});
  legacy(master,"master");
  legacy("roomMeta/AA","roompass");
  seed("rooms/BB/archivedSlides/saved",{url:"https://firebasestorage.googleapis.com/v0/b/example/o/"+encodeURIComponent(path("archived"))+"?alt=media"});
  seed("rooms/AA/photos/playing",{replacement:{storagePath:path("queued")},history:[{storagePath:path("history")}]});
  const cleanup=(uid,action,previewId)=>call("cleanUnusedSlideImages",uid,{roomCode:"AA",action,previewId});
  await assert.rejects(cleanup("roomUser","preview"),denied);
  await call("unlockMasterAdmin","owner",{password:"master"});
  const plan=await cleanup("owner","preview");
  assert.equal(plan.count,2);
  assert.equal(plan.bytes,24);
  assert.equal(deletedFiles.length,0);
  seed("rooms/BB/photos/newReference",{storagePath:path("relinked")});
  const result=await cleanup("owner","delete",plan.previewId);
  assert.equal(result.deleted,1);
  assert.equal(result.skipped,1);
  assert.deepEqual(deletedFiles,[path("orphan")]);
  assert(!get("system/imageCleanup"));
  await assert.rejects(cleanup("owner","delete",plan.previewId),{code:"failed-precondition"});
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

test("email endpoints reject even a verified user and an active master",async()=>{
  const {call,legacy,get,now}=fixture();
  legacy(master,"master");
  legacy("roomMeta/AA","123456");
  await call("unlockMasterAdmin","owner",{password:"master"});
  const email="test@example.org";
  const proof={uid:"person",auth_time:Math.floor(now()/1000),email_verified:true,email,firebase:{sign_in_provider:"password"}};
  for (const action of ["recover","login"])
    await assert.rejects(call("emailAccess","owner",{action,roomCode:"AA",proof,newPassword:"secret"}),denied);
  await assert.rejects(call("configureSecurity","owner",{currentPassword:"master",action:"recovery",email}),denied);
  await assert.rejects(call("accessDesk","owner",{action:"assign",roomCode:"AA",email}),denied);
  assert(!get("rooms/AA/adminSessions/owner"));
  assert(!get(master).recovery);
  await call("unlockRoom","user",{roomCode:"AA",password:"123456"});
  await call("accessDesk","owner",{action:"revoke",scope:"Room",roomCode:"AA",target:"user"});
  assert(!get("rooms/AA/adminSessions/user"));
});

test("personal accounts enforce expiry, scope, revision checks and revocation",async()=>{
  const {call,legacy,now,advance,get}=fixture();
  legacy(master,"master");
  legacy("roomMeta/AA","roompass");
  legacy("roomMeta/BB","roompass");
  await call("unlockMasterAdmin","owner",{password:"master"});
  const manage=data=>call("manageAccounts","owner",data);
  const login=(roomCode,password,newPassword)=>call("accountLogin","phone",{roomCode,username:"CASEY",password,newPassword});
  const spec={username:"casey",password:"initial",force:true,rooms:["AA"],role:"viewer",action:"create"};
  await assert.rejects(call("manageAccounts","phone",spec),denied);
  await assert.rejects(manage({...spec,role:"master"}),invalid);
  await manage(spec);
  assert((await login("AA","initial")).changeRequired);
  assert(!get("rooms/AA/adminSessions/phone"));
  await assert.rejects(login("BB","initial","secret"),denied);
  await login("AA","initial","secret");
  const record=(await manage({action:"list"})).accounts[0];
  assert(!record.passwordHash && !record.salt);
  assert.equal(get("rooms/AA/adminSessions/phone").rights.length,0);
  await manage({...record,action:"update",role:"editor",until:now()+30000});
  assert(!get("rooms/AA/adminSessions/phone"));
  await assert.rejects(manage({...record,action:"delete"}),{code:"failed-precondition"});
  assert.equal((await login("AA","secret")).expiresAt,now()+30000);
  advance(31000);
  await assert.rejects(login("AA","secret"),denied);
  assert(!(await call("checkRoomStatus","phone",{roomCode:"AA"})).unlocked);
});

test("individual password attempts are throttled and shared login can be turned off per room",async()=>{
  const {call,legacy,get,advance}=fixture();
  legacy(master,"master");
  legacy("roomMeta/AA","roompass");
  await call("unlockMasterAdmin","owner",{password:"master"});
  const manage=data=>call("manageAccounts","owner",data);
  await manage({username:"sam",password:"initial",rooms:["AA"],role:"admin",action:"create"});
  const account=password=>call("accountLogin","phone",{username:"sam",roomCode:"AA",password});
  for(let n=0;n<8;n++)await assert.rejects(account("wrong!"),denied);
  await assert.rejects(account("initial"),limited);
  advance(600001);
  await account("initial");
  const shared=()=>call("unlockRoom","other",{roomCode:"AA",password:"roompass"});
  await shared();
  await manage({action:"shared",roomCode:"AA",enabled:false});
  assert(get("rooms/AA/adminSessions/phone"));
  assert(!get("rooms/AA/adminSessions/other"));
  await assert.rejects(shared(),denied);
  await manage({action:"shared",roomCode:"AA",enabled:true});
  await shared();
});

test("Shared room access manages local accounts only and respects shared login revocation",async()=>{
  const {call,legacy,get}=fixture();
  legacy(master,"master");
  legacy("roomMeta/AA","roompass");
  await call("unlockMasterAdmin","owner",{password:"master"});
  await call("unlockRoom","desk",{roomCode:"AA",password:"roompass"});
  const local=(action,fields={})=>call("roomAccounts","desk",{roomCode:"AA",...fields,action});
  const spec={username:"morgan",password:"initial",role:"viewer"};
  await assert.rejects(local("create",{...spec,role:"admin"}),denied);
  await assert.rejects(local("create",{...spec,rooms:["BB"]}),denied);
  await assert.rejects(local("create",{...spec,role:"custom",rights:["approve"]}),denied);
  await local("create",spec);
  const [row]=(await local("list")).accounts;
  assert(row.exclusive && !row.passwordHash);
  const login=newPassword=>call("accountLogin","staff",{...spec,roomCode:"AA",newPassword});
  assert((await login()).changeRequired);
  await login("newsecret");
  await assert.rejects(call("roomAccounts","staff",{action:"list",roomCode:"AA"}),denied);
  await assert.rejects(local("update",row));
  const current=async()=>(await local("list")).accounts[0];
  await local("logout",await current());
  assert(!get("rooms/AA/adminSessions/staff"));
  await local("update",{...await current(),disabled:true});
  assert((await current()).disabled);
  await local("update",{...await current(),disabled:false,password:"replace"});
  assert((await call("accountLogin","staff",{roomCode:"AA",username:"morgan",password:"replace"})).changeRequired);
  await local("remove",await current());
  assert.equal((await local("list")).accounts.length,0);
  await call("manageAccounts","owner",{action:"shared",roomCode:"AA",enabled:false});
  await assert.rejects(local("list"),denied);
});

test("deleteRoom keeps its records when image cleanup fails so deletion can be retried",async()=>{
  let fail=true;
  const {call,legacy,seed,get}=fixture({removeFile:async(path,options)=>{
    assert.equal(options.ignoreNotFound,true);
    if(fail && path.endsWith("retry.jpg")) throw Object.assign(Error("Storage unavailable"),{code:503});
  }});
  legacy(master,"master");
  legacy("roomMeta/AA","roompass");
  await call("unlockMasterAdmin","owner",{password:"master"});
  seed("rooms/AA/photos/s1",{storagePath:"artifacts/opdslide/public/rooms/AA/retry.jpg"});
  await assert.rejects(call("deleteRoom","owner",{roomCode:"AA"}),{code:"unavailable"});
  assert(get("roomMeta/AA"));
  assert(get("rooms/AA/photos/s1"));
  fail=false;
  await call("deleteRoom","owner",{roomCode:"AA"});
  assert(!get("roomMeta/AA"));
  assert(!get("rooms/AA/photos/s1"));
});

test("deleteRoom cleans up subcollections, room-scoped storage files and stale account keys",async()=>{
  const {call,legacy,seed,get,deletedFiles,keys}=fixture();
  legacy(master,"master");
  legacy("roomMeta/AA","roompass");
  legacy("roomMeta/BB","roompass");
  await call("unlockMasterAdmin","owner",{password:"master"});
  await call("manageAccounts","owner",{username:"alex",password:"secret1",rooms:["AA","BB"],role:"editor",action:"create"});
  const tv=(action,uid,code)=>call("manageTrustedKiosk",uid,{action,roomCode:"AA",code});
  await tv("pair","tv1",(await tv("issue","owner")).code);
  seed("rooms/AA/screens/tv1",{seen:1});
  seed("rooms/AA/broadcast/notice",{message:"Hi"});
  seed("rooms/AA/broadcast/command",{action:"reload"});
  seed("rooms/AA/studioWeeks/2026-23",{slides:{slide_title:"title.jpg"}});
  seed("rooms/BB/studioWeeks/2026-23",{slides:{slide_title:"other.jpg"}});
  seed("rooms/AA/photos/s1",{
    storagePath:"artifacts/opdslide/public/rooms/AA/live.jpg",
    replacement:{storagePath:"artifacts/opdslide/public/rooms/AA/next.jpg"},
    history:[
      {storagePath:"artifacts/opdslide/public/rooms/AA/old.jpg"},
      {storagePath:"artifacts/opdslide/public/rooms/BB/other-room.jpg"}
    ]
  });

  await call("deleteRoom","owner",{roomCode:"AA"});
  assert(!get("roomMeta/AA"));
  assert(!get("rooms/AA/photos/s1"));
  assert(!get("rooms/AA/trustedKiosks/tv1"));
  assert(!get("rooms/AA/screens/tv1"));
  assert(!get("rooms/AA/broadcast/notice"));
  assert(!get("rooms/AA/broadcast/command"));
  assert(!get("rooms/AA/studioWeeks/2026-23"));
  assert.equal(get("rooms/BB/studioWeeks/2026-23").slides.slide_title,"other.jpg");
  assert.deepEqual(deletedFiles.sort(),[
    "artifacts/opdslide/public/rooms/AA/live.jpg",
    "artifacts/opdslide/public/rooms/AA/next.jpg",
    "artifacts/opdslide/public/rooms/AA/old.jpg"
  ]);
  const alex=get("accounts/alex");
  assert.equal(alex.keys.length,1);
  assert(keys().some(k=>k.startsWith(root+"events/") && get(k.slice(root.length))?.action==="Room deleted"));
});

test("TV pairing is rate-limited, supports 6-char Room Admin codes, and checkRoomStatus handles missing rights safely",async()=>{
  const {call,legacy,seed,get,now,advance}=fixture();
  legacy(master,"master");
  legacy("roomMeta/AA","roompass");
  await call("unlockMasterAdmin","owner",{password:"master"});
  const issued=await call("manageTrustedKiosk","owner",{action:"issue",roomCode:"AA"});
  assert.match(issued.code,/^[A-HJ-NP-Z2-9]{6}$/);
  const pair=(uid,code)=>call("manageTrustedKiosk",uid,{action:"pair",roomCode:"AA",code});
  for(let i=0;i<8;i++) await assert.rejects(pair("tv1","AAAAAA"),denied);
  await assert.rejects(pair("tv1",issued.code),limited);
  advance(600001);
  seed("rooms/AA/adminSessions/room-admin",{uid:"room-admin",expiresAt:now()+60000});
  seed("rooms/AA/adminSessions/no-rights",{uid:"no-rights",username:"viewer",expiresAt:now()+60000});
  await assert.rejects(call("manageTrustedKiosk","no-rights",{action:"issue",roomCode:"AA"}),denied);
  const fresh=await call("manageTrustedKiosk","room-admin",{action:"issue",roomCode:"AA"});
  assert.match(fresh.code,/^[A-HJ-NP-Z2-9]{6}$/);
  await pair("tv1",fresh.code.slice(0,3)+"-"+fresh.code.slice(3));
  assert(get("rooms/AA/trustedKiosks/tv1"));
  await call("manageTrustedKiosk","room-admin",{action:"rename",roomCode:"AA",deviceId:"tv1",label:"Dispense Wall"});
  assert.equal(get("rooms/AA/trustedKiosks/tv1").label,"Dispense Wall");
  await call("manageTrustedKiosk","room-admin",{action:"approve",roomCode:"AA",deviceId:"tv2",label:"Backroom TV"});
  assert.equal(get("rooms/AA/trustedKiosks/tv2").label,"Backroom TV");
  assert.equal(get("trustedAssignments/tv2").roomCode,"AA");
  await call("manageTrustedKiosk","room-admin",{action:"revoke",roomCode:"AA",deviceId:"tv2"});
  assert(!get("rooms/AA/trustedKiosks/tv2"));
  assert(!get("trustedAssignments/tv2"));
  await call("manageTrustedKiosk","room-admin",{action:"revoke",roomCode:"AA",deviceId:"tv1"});
  assert(!get("rooms/AA/trustedKiosks/tv1"));
  const status=await call("checkRoomStatus","no-rights",{roomCode:"AA"});
  assert.equal(status.unlocked,true);
  assert.equal(status.canGenerate,false);
});

test("master recovery requires the verified user to be a direct project owner",async()=>{
  const identity={id:"google-owner-id",email:"owner@example.test",verified_email:true};
  const credential={getAccessToken:async()=>({access_token:"test-token"})};
  const getOwner=(user,bindings)=>verifyOwner(credential,async (url, request)=>{
    assert.equal(request.headers.Authorization,"Bearer test-token");
    if(url.endsWith("/userinfo"))return {ok:true,json:async()=>user};
    assert.equal(url,"https://cloudresourcemanager.googleapis.com/v1/projects/opdslide:getIamPolicy");
    assert.equal(request.method,"POST");
    assert.deepEqual(JSON.parse(request.body),{options:{requestedPolicyVersion:3}});
    return {ok:true,json:async()=>({bindings})};
  });
  const owner={role:"roles/owner",members:["user:owner@example.test"]};
  assert.equal(await getOwner(identity,[owner]),identity);
  await assert.rejects(getOwner({...identity,verified_email:false},[owner]),/verified Google user/);
  await assert.rejects(getOwner(identity,[{...owner,role:"roles/editor"}]),/directly assigned the Owner role/);
  await assert.rejects(getOwner(identity,[{...owner,members:["user:other@example.test"]}]),/directly assigned the Owner role/);
  await assert.rejects(getOwner(identity,[{...owner,condition:{expression:"false"}}]),/directly assigned the Owner role/);
});

test("master recovery rotates the password and revokes only master sessions while preserving the authenticator",async()=>{
  const {call,db,legacy,now,seed,get,keys} = fixture();
  const owner={id:"google-owner-id"};
  const reset=secret=>rotateMasterPassword(db,secret,owner,now);
  await assert.rejects(reset("replacement-password"),/has not been initialized/);
  legacy(master,"original-password");
  const old=get(master);
  const otpSecret=require("../functions/node_modules/otpauth").Secret.fromUTF8("synthetic seed for recovery tests").base32;
  seed(master,{...old,otpSecret,otpStep:0});
  seed(master+"/sessions/control-center",{expiresAt:now()+10000});
  seed("rooms/AA/adminSessions/room-admin",{expiresAt:now()+10000});
  await assert.rejects(reset("tiny"),/6 to 256 characters/);
  assert(get(master+"/sessions/control-center"));
  await reset("replacement-password");
  assert.notEqual(get(master).salt,old.salt);
  assert.equal(get(master).otpSecret,otpSecret);
  assert.equal(get(master).otpStep,0);
  assert(!get(master+"/sessions/control-center"));
  assert(get("rooms/AA/adminSessions/room-admin"));
  assert(keys().filter(key=>key.startsWith(root+"events/")).some(key=>
    get(key.slice(root.length)).action==="Master password recovered by project owner"));
  await assert.rejects(call("unlockMasterAdmin","owner",{password:"replacement-password"}),denied);
  const code=new (require("../functions/node_modules/otpauth").TOTP)({secret:otpSecret}).generate({timestamp:now()});
  await assert.rejects(call("unlockMasterAdmin","owner",{password:"original-password",code}),denied);
  await call("unlockMasterAdmin","owner",{password:"replacement-password",code});
});

test("Master Admin can select a room generator and Studio defaults legacy rooms to OPD",async()=>{
  const {call,legacy,seed,now,get}=fixture();
  legacy(master,"master");
  legacy("roomMeta/AA","roompass");
  seed("rooms/AA/adminSessions/editor",{expiresAt:now()+60000});
  const status = () => call("checkRoomStatus","editor",{roomCode:"AA"});
  assert.equal((await status()).roomType,"opd");
  await assert.rejects(call("setRoomType","editor",{roomCode:"AA",roomType:"general"}),denied);
  await call("unlockMasterAdmin","owner",{password:"master"});
  await assert.rejects(call("setRoomType","owner",{roomCode:"AA",roomType:"unknown"}),invalid);
  await call("setRoomType","owner",{roomCode:"AA",roomType:"general"});
  assert.equal((await status()).roomType,"general");
  assert.equal(get("rooms/AA/adminSessions/editor").roomType,"general");
  await call("setRoomType","owner",{roomCode:"AA",roomType:"opd"});
  assert.equal((await status()).roomCode,"AA");
  assert.equal((await status()).roomType,"opd");
  assert.equal(get("rooms/AA/adminSessions/editor").roomType,"opd");
  await call("createRoom","owner",{roomCode:"BB",roomType:"general"});
  const {rooms}=await call("listRooms","owner");
  assert.equal(rooms.find(room=>room.id==="BB").roomType,"general");
});

test("midnight cleanup deletes only old unreferenced Studio images",async()=>{
  const path=id=>"artifacts/opdslide/public/rooms/AA/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee_WaltonCast_"+id+".jpg";
  const listFiles=["Old","Live","Prior","Archived","Queued","Manual","New"].map(id=>({
    name:path(id),metadata:{generation:"123",contentType:"image/jpeg",
      timeCreated:id==="New"?new Date().toISOString():"2020-01-01T00:00:00Z",
      metadata:{source:id==="Manual"?"admin-upload":"slide-metrics"}}
  }));
  const {api,seed,get,deletedFiles}=fixture({listFiles});
  seed("rooms/AA/photos/live",{storagePath:path("Live"),history:[{storagePath:path("Prior")}],
    replacement:{storagePath:path("Queued")}});
  seed("rooms/BB/archivedSlides/a",{storagePath:path("Archived")});
  await api.purgeOfflineDisplays({scheduleTime:"2026-03-01T12:00:00Z"});
  assert.deepEqual(deletedFiles,[]);
  await api.purgeOfflineDisplays({scheduleTime:"2026-03-02T00:00:00Z"});
  assert.deepEqual(deletedFiles,[path("Old")]);
  assert.equal(get("system/imageCleanup"),undefined);
});

test("Master Admin assigns legacy rooms to 1241 and shared sessions stay local",async()=>{
  const {call,legacy,get}=fixture();
  legacy(master,"master");
  legacy("roomMeta/AA","roompass");
  await call("unlockMasterAdmin","owner",{password:"master"});
  await call("createRoom","owner",{roomCode:"BB",storeNumber:"5678"});
  const {rooms}=await call("listRooms","owner");
  assert.equal(rooms.find(room=>room.id==="AA").storeNumber,"1241");
  assert.equal(get("roomMeta/AA").storeNumber,"1241");
  assert.equal(get("roomMeta/BB").storeNumber,"5678");
  await call("unlockRoom","desk",{roomCode:"AA",password:"roompass"});
  await assert.rejects(call("roomAccounts","desk",{action:"listStore",roomCode:"AA"}),denied);
  const settings={roomCode:"BB",roomType:"general",storeNumber:"1241"};
  await assert.rejects(call("setRoomType","desk",settings),denied);
  await assert.rejects(call("setRoomType","owner",{...settings,storeNumber:""}),invalid);
  await call("setRoomType","owner",settings);
  assert.equal(get("roomMeta/BB").storeNumber,"1241");
});

test("room selector uses active named grants and the destination role",async()=>{
  const {call,get,legacy,seed,now}=fixture();
  legacy(master,"master");
  for(const room of ["AA","BB","CC"])legacy("roomMeta/"+room,"roompass");
  await call("unlockMasterAdmin","owner",{password:"master"});
  await call("manageAccounts","owner",{action:"create",username:"member",password:"initial",
    rooms:["AA","BB","CC"],role:"editor"});
  await call("unlockRoom","desk",{roomCode:"BB",password:"roompass"});
  const local=(roomCode,uid,action,data={})=>call("roomAccounts",uid,{roomCode,action,...data});
  await call("unlockRoom","desk",{roomCode:"CC",password:"roompass"});
  for(const room of ["BB","CC"]){
    const [user]=(await local(room,"desk","list")).accounts;
    await local(room,"desk","update",{...user,role:"viewer",until:now()+60000,disabled:room==="CC"});
  }
  const login=await call("accountLogin","phone",{username:"member",password:"initial"});
  assert.equal(login.roomCode,"AA");
  assert.equal(login.rooms.map(room=>room.code).join(","),"AA,BB");
  const switchTo=target=>call("accountRooms","phone",{roomCode:"AA",target});
  await assert.rejects(call("accountRooms","desk",{roomCode:"BB"}),denied);
  assert.equal((await switchTo()).rooms.join(","),"AA,BB");
  await assert.rejects(switchTo("CC"),denied);
  assert.equal((await switchTo("BB")).canGenerate,false);
  assert.equal(get("rooms/BB/adminSessions/phone").role,"viewer");
  assert.equal(get("rooms/BB/adminSessions/phone").expiresAt,now()+60000);
  assert(!get("rooms/AA/adminSessions/phone"));
});

test("new rooms accept named logins only and existing room passwords still work",async()=>{
  const {call,legacy,get}=fixture();
  legacy(master,"master");
  legacy("roomMeta/OLD","sharedpass");
  await call("unlockMasterAdmin","owner",{password:"master"});
  const roomCode="NEW";
  await assert.rejects(call("createRoom","owner",{roomCode,password:"sharedpass"}),invalid);
  await call("createRoom","owner",{roomCode});
  assert(!get("roomMeta/NEW").passwordHash);
  await assert.rejects(call("manageAccounts","owner",{action:"shared",roomCode,enabled:true}),invalid);
  await assert.rejects(call("resetRoomPassword","owner",{roomCode,currentPassword:"master",newPassword:"newpass"}),{code:"failed-precondition"});
  await assert.rejects(call("unlockRoom","desk",{roomCode,password:"newpass"}),denied);
  await call("unlockRoom","desk",{roomCode:"OLD",password:"sharedpass"});
  assert((await call("checkRoomStatus","desk",{roomCode:"OLD"})).unlocked);
  const user={username:"member",password:"initial"};
  await call("manageAccounts","owner",{...user,action:"create",role:"editor",rooms:[roomCode]});
  await call("accountLogin","staff",{...user,roomCode});
  assert((await call("checkRoomStatus","staff",{roomCode})).canGenerate);
});

test("store setup grants the first room once and restricts new rooms to named leads",async()=>{
  const {call,legacy,get}=fixture();
  legacy(master,"master");
  legacy("roomMeta/AA","roompass");
  await call("unlockMasterAdmin","owner",{password:"master"});
  const create=fields=>call("manageAccounts","owner",{action:"create",role:"admin",username:"lead",rooms:[],setupStore:"5678",password:"temporary",force:true,...fields});
  await assert.rejects(create({setupStore:"1241"}));
  await assert.rejects(create({role:"viewer"}));
  await create({});
  await assert.rejects(create({username:"duplicate"}));
  const setup=fields=>call("accountLogin","lead-device",{roomCode:"",username:"lead",password:"temporary",...fields});
  await assert.rejects(setup({password:"incorrect"}),denied);
  assert.equal((await setup({})).setupStore,"5678");
  const roomCode="NEW";
  assert((await setup({firstRoom:roomCode,roomType:"general"})).changeRequired);
  await setup({firstRoom:roomCode,roomType:"general",newPassword:"changed"});
  assert.equal(get("roomMeta/NEW").storeNumber,"5678");
  assert.equal(get("roomMeta/NEW").roomType,"general");
  assert(get("roomMeta/NEW").sharedDisabled);
  const add=(uid,fields)=>call("roomAccounts",uid,{roomCode,action:"createRoom",newRoomCode:"NEXT",roomType:"opd",...fields});
  await call("unlockRoom","shared",{roomCode:"AA",password:"roompass"});
  await assert.rejects(add("shared",{roomCode:"AA"}),denied);
  await create({username:"editor",role:"editor",rooms:[roomCode],setupStore:null,force:false});
  await call("accountLogin","editor",{roomCode,username:"editor",password:"temporary"});
  await assert.rejects(add("editor"),denied);
  await assert.rejects(add("lead-device",{storeNumber:"9999"}),denied);
  await assert.rejects(add("lead-device",{roomType:"unknown"}),invalid);
  await add("lead-device");
  assert.equal(get("roomMeta/NEXT").storeNumber,"5678");
  assert.equal(get("roomMeta/NEXT").roomType,"opd");
  assert(!get("roomMeta/NEXT").passwordHash);
});

test("existing Store Leads manage current and future rooms only in their store",async()=>{
  const {call,legacy,get,seed}=fixture();
  legacy(master,"master");
  legacy("roomMeta/OLD","roompass");
  await call("unlockMasterAdmin","owner",{password:"master"});
  const manage=data=>call("manageAccounts","owner",data);
  const credentials={username:"lead",password:"initial"};
  await manage({...credentials,action:"create",role:"admin",rooms:["OLD"]});
  const {leadStore,...oldAccount}=get("accounts/lead");
  seed("accounts/lead",oldAccount);
  const add=(roomCode,storeNumber)=>call("createRoom","owner",{roomCode,storeNumber});
  await add("SECOND","1241");
  await add("REMOTE","5678");
  const login=await call("accountLogin","phone",credentials);
  assert.equal(login.rooms.map(r=>r.code).join(","),"OLD,SECOND");
  await add("NEW","1241");
  const select=target=>call("accountRooms","phone",{roomCode:"OLD",target});
  assert.equal((await select()).rooms.join(","),"NEW,OLD,SECOND");
  await assert.rejects(select("REMOTE"),denied);
  await assert.rejects(call("accountLogin","other",{...credentials,roomCode:"REMOTE"}),denied);
  await select("NEW");
  assert.deepEqual([...get("rooms/NEW/adminSessions/phone").rights],["generate","edit","delete","approve","displays"]);
  const edit=fields=>call("roomAccounts","phone",{roomCode:"NEW",action:"updateRoom",name:"Breakroom",roomType:"general",...fields});
  await assert.rejects(edit({storeNumber:"5678"}),denied);
  await edit({});
  assert.equal(get("roomMeta/NEW").name,"Breakroom");
  assert.equal(get("rooms/NEW/adminSessions/phone").roomType,"general");
  await edit({roomType:"opd"});
  assert.equal(get("rooms/NEW/adminSessions/phone").roomType,"opd");
  await call("setRoomType","owner",{roomCode:"NEW",roomType:"general",storeNumber:"5678"});
  assert(!get("rooms/NEW/adminSessions/phone"));
  await assert.rejects(edit({}),denied);
  await call("accountLogin","second",{...credentials,roomCode:"SECOND"});
  const user=(await manage({action:"list"})).accounts[0];
  await manage({...user,action:"update",disabled:true});
  assert(!get("rooms/SECOND/adminSessions/second"));
});

test("named leads can create peers and delete their active store room",async()=>{
  const {call,legacy,get,seed,now}=fixture();
  legacy(master,"master");
  legacy("roomMeta/MAIN","sharedpass");
  await call("unlockMasterAdmin","master",{password:"master"});
  await call("createRoom","master",{roomCode:"OTHER",storeNumber:"2000"});
  const until=now()+3600000;
  const login={username:"chief",password:"initial"};
  await call("manageAccounts","master",{action:"create",...login,rooms:["MAIN"],role:"admin",until});
  await call("accountLogin","chief",login);
  await call("unlockRoom","shared",{roomCode:"MAIN",password:"sharedpass"});
  const create=(uid,extra={})=>call("roomAccounts",uid,{roomCode:"MAIN",action:"create",
    username:"backup",password:"initial",role:"admin",until,...extra});
  const remove=(uid,roomCode="MAIN")=>call("deleteRoom",uid,{roomCode});
  await assert.rejects(create("shared"),denied);
  await assert.rejects(remove("shared"),denied);
  await assert.rejects(create("chief",{until:0}),{code:"invalid-argument"});
  await assert.rejects(create("chief",{leadStore:"2000"}),denied);
  await assert.rejects(create("chief",{rooms:["OTHER"]}),denied);
  await create("chief");
  const peer=get("accounts/backup");
  assert.equal(peer.leadStore,"1241");
  assert.equal(peer.until,until);
  assert(peer.force);
  const signIn=password=>call("accountLogin","backup",{username:"backup",password});
  assert((await signIn("initial")).changeRequired);
  await call("accountLogin","backup",{username:"backup",password:"initial",newPassword:"changed"});
  await assert.rejects(remove("backup","OTHER"),denied);
  seed("rooms/OTHER/adminSessions/backup",get("rooms/MAIN/adminSessions/backup"));
  await assert.rejects(remove("backup","OTHER"),denied);
  await remove("backup");
  assert(!get("roomMeta/MAIN"));
  assert(get("roomMeta/OTHER"));
  assert(!get("rooms/MAIN/adminSessions/chief"));
  assert.equal((await signIn("changed")).setupStore,"1241");
  assert.equal((await call("accountLogin","chief",login)).setupStore,"1241");
});

test("Master Admin can rename a lead without replacing credentials or store access",async()=>{
  const {call,legacy,get}=fixture();
  legacy(master,"master");
  legacy("roomMeta/AA","sharedpass");
  await call("unlockMasterAdmin","owner",{password:"master"});
  const manage=input=>call("manageAccounts","owner",input);
  const create=username=>manage({action:"create",username,role:"admin",rooms:["AA"],password:"initial"});
  await create("chief");
  await create("taken");
  const login=username=>call("accountLogin","phone",{username,password:"initial"});
  await login("chief");
  const original=get("accounts/chief");
  const rename={action:"rename",username:"chief",revision:original.revision,newUsername:"New.Lead"};
  await assert.rejects(call("manageAccounts","phone",rename),denied);
  await assert.rejects(manage({...rename,newUsername:"TAKEN"}),{code:"already-exists"});
  await assert.rejects(manage({...rename,newUsername:"bad/name"}),invalid);
  await assert.rejects(manage({...rename,revision:"stale"}),{code:"failed-precondition"});
  assert(get("rooms/AA/adminSessions/phone"));
  await manage(rename);
  const renamed=get("accounts/new.lead");
  assert.equal(renamed.passwordHash,original.passwordHash);
  assert.equal(renamed.leadStore,"1241");
  assert.notEqual(renamed.revision,original.revision);
  assert(!get("accounts/chief"));
  assert(!get("rooms/AA/adminSessions/phone"));
  await assert.rejects(login("chief"),denied);
  assert((await login("NEW.LEAD")).rights.includes("approve"));
  await manage({action:"update",username:"new.lead",newUsername:"staff",revision:renamed.revision,
    role:"viewer",rooms:["AA"]});
  assert.equal((await login("staff")).rights.length,0);
});

test("1241 leads see legacy rooms before and after Master Admin opens the directory",async()=>{
  const {call,legacy,seed,get}=fixture();
  legacy(master,"master");
  await call("unlockMasterAdmin","owner",{password:"master"});
  await call("createRoom","owner",{roomCode:"1241-NEW",storeNumber:"1241"});
  for(const [code,storeNumber] of [["1241OPD",1241],["BREAK"," "],["OLD",undefined],["REMOTE",5678]]){
    legacy("roomMeta/"+code,"sharedpass");
    if(storeNumber!==undefined)seed("roomMeta/"+code,{...get("roomMeta/"+code),storeNumber});
  }
  const lead={username:"lead",password:"initial"};
  await call("manageAccounts","owner",{...lead,action:"create",role:"admin",rooms:["1241-NEW"]});
  const expected="1241-NEW,1241OPD,BREAK,OLD";
  const login=await call("accountLogin","phone",lead);
  assert.equal(login.rooms.map(row=>row.code).sort().join(","),expected);
  const select=target=>call("accountRooms","phone",{roomCode:login.roomCode,target});
  assert.equal((await select()).rooms.join(","),expected);
  await assert.rejects(select("REMOTE"),denied);
  await select("1241OPD");
  const directory=await call("roomAccounts","phone",{roomCode:"1241OPD",action:"listStore"});
  assert.equal(directory.rooms.join(","),expected);
  await call("listRooms","owner");
  for(const code of expected.split(","))assert.equal(get("roomMeta/"+code).storeNumber,"1241");
  assert.equal(get("roomMeta/REMOTE").storeNumber,"5678");
  assert.equal((await call("accountRooms","phone",{roomCode:"1241OPD"})).rooms.join(","),expected);
  await call("unlockRoom","shared",{roomCode:"1241OPD",password:"sharedpass"});
  await call("manageAccounts","owner",{action:"create",username:"staff",password:"initial",role:"editor",rooms:["1241-NEW"]});
  const staff=await call("accountLogin","staff",{username:"staff",password:"initial"});
  assert.equal(staff.rooms.length,1);
});

test("libraryAccess tracks active room and master sessions and clears on sign-out or revocation",async()=>{
  const {call,legacy,get,seed}=fixture();
  legacy(master,"master");
  await call("unlockMasterAdmin","owner",{password:"master"});
  assert(get("libraryAccess/owner")?.expiresAt > Date.now());
  await call("createRoom","owner",{roomCode:"AA",password:"roompass"});
  await call("unlockRoom","shared",{roomCode:"AA",password:"roompass"});
  assert(get("libraryAccess/shared")?.expiresAt > Date.now());
  await call("lockRoom","shared",{roomCode:"AA"});
  assert(!get("libraryAccess/shared"));
  // Existing room sessions without libraryAccess are backfilled by checkRoomStatus.
  seed("rooms/AA/adminSessions/legacy",{uid:"legacy",expiresAt:Date.now()+60000});
  assert(!get("libraryAccess/legacy"));
  const status=await call("checkRoomStatus","legacy",{roomCode:"AA"});
  assert.equal(status.unlocked,true);
  assert(get("libraryAccess/legacy")?.expiresAt > Date.now());
  await call("accessDesk","owner",{action:"revoke",scope:"Room",roomCode:"AA",target:"legacy"});
  assert(!get("libraryAccess/legacy"));
  await call("lockMasterAdmin","owner");
  assert(!get("libraryAccess/owner"));
});
