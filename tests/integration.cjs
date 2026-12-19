// Exercise callable transactions using only local Firebase emulators.
const assert = require("node:assert/strict");
const id = "demo-waltoncast";
if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST ||
    process.env.GCLOUD_PROJECT!==id) throw Error("Run against demo-waltoncast only.");
const api = require("../functions");
const admin = require("../functions/node_modules/firebase-admin");
const db = admin.firestore();
const {TOTP}=require("../functions/node_modules/otpauth");
const roomCode="TEST68", password="testpassword";
const root="artifacts/opdslide/public/data/";
const call=(name,uid,data={})=>api[name].run({auth:{uid,token:{bootstrapMaster:uid==="owner"}},data});

(async()=>{
  await call("unlockMasterAdmin","owner",{password});
  await call("createRoom","owner",{password,roomCode});
  await assert.rejects(call("emailAccess","user",{roomCode,action:"login"}));
  await call("unlockRoom","user",{roomCode,password});
  const read=()=>call("accessDesk","owner",{roomCode,action:"list"});
  const list=await read();
  assert(list.sessions.some(s=>s.id==="user"));
  assert(list.events.some(s=>s.action==="Signed in"));
  await call("accessDesk","owner",{roomCode,action:"revoke",target:"user",scope:"Room"});
  assert(!(await read()).sessions.some(s=>s.id==="user"));
  const attempts=await Promise.allSettled(Array.from({length:3},()=>call("unlockRoom","guest",{password,roomCode})).concat(
    call("resetRoomPassword","owner",{roomCode,currentPassword:password,newPassword:"new-password"})));
  assert.equal(attempts.at(-1).status,"fulfilled");
  assert(!(await db.doc(root+"rooms/"+roomCode+"/adminSessions/guest").get()).exists);
  const secure=(action,code)=>call("configureSecurity","owner",{action,code,currentPassword:password});
  const {secret}=await secure("prepare");
  await secure("enable",new TOTP({secret}).generate());
  await assert.rejects(call("unlockMasterAdmin","owner",{password}));
  assert((await call("getMasterStatus","owner")).otp);
  console.log("Emulated password login, access desk, revocation, concurrent reset and authenticator setup passed");
})().then(()=>process.exit(0)).catch(err=>{console.error(err.message,err.stack?.split("\n").slice(1,4));process.exit(1)});
