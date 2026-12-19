// Exercise callable transactions using only local Firebase emulators.
const assert = require("node:assert/strict");
const id = "demo-waltoncast";
if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST ||
    process.env.GCLOUD_PROJECT!==id) throw Error("Run against demo-waltoncast only.");
const api = require("../functions");
const admin = require("../functions/node_modules/firebase-admin");
const db = admin.firestore();
const {initializeApp} = require("firebase/app");
const {getAuth,connectAuthEmulator,sendSignInLinkToEmail,signInWithEmailLink} = require("firebase/auth");
const {TOTP}=require("../functions/node_modules/otpauth");
const roomCode="TEST68", password="testpassword";
const root="artifacts/opdslide/public/data/";
const call=(name,uid,data={})=>api[name].run({auth:{uid,token:{bootstrapMaster:uid==="owner"}},data});

async function emailProof(email) {
  const auth=getAuth(initializeApp({apiKey:"demo",projectId:id},"demo-"+email));
  const host="http://"+process.env.FIREBASE_AUTH_EMULATOR_HOST;
  connectAuthEmulator(auth,host,{disableWarnings:true});
  await sendSignInLinkToEmail(auth,email,{url:"http://localhost/access.html",handleCodeInApp:true});
  const codes=await (await fetch(host+"/emulator/v1/projects/"+id+"/oobCodes")).json();
  const link=codes.oobCodes.find(x=>x.email===email).oobLink;
  const cred=await signInWithEmailLink(auth,email,link);
  return cred.user.getIdToken();
}
(async()=>{
  await call("unlockMasterAdmin","owner",{password});
  await call("createRoom","owner",{password,roomCode});
  const email="team@example.org";
  await call("accessDesk","owner",{roomCode,action:"assign",email});
  await new Promise(resolve=>setTimeout(resolve,1100));
  const proof=await emailProof(email);
  await call("emailAccess","user",{roomCode,proof});
  await assert.rejects(call("emailAccess","user2",{roomCode,proof}));
  const read=()=>call("accessDesk","owner",{roomCode,action:"list"});
  const list=await read();
  assert(list.sessions.some(s=>s.email===email));
  assert(list.events.some(s=>s.action==="Email login"));
  await call("accessDesk","owner",{roomCode,action:"revoke",target:"user",scope:"Room"});
  assert(!(await read()).sessions.some(s=>s.email===email));
  const attempts=await Promise.allSettled(Array.from({length:3},()=>call("unlockRoom","guest",{password,roomCode})).concat(
    call("resetRoomPassword","owner",{roomCode,currentPassword:password,newPassword:"new-password"})));
  assert.equal(attempts.at(-1).status,"fulfilled");
  assert(!(await db.doc(root+"rooms/"+roomCode+"/adminSessions/guest").get()).exists);
  const secure=(action,code)=>call("configureSecurity","owner",{action,code,currentPassword:password});
  const {secret}=await secure("prepare");
  await secure("enable",new TOTP({secret}).generate());
  await assert.rejects(call("unlockMasterAdmin","owner",{password}));
  assert((await call("getMasterStatus","owner")).otp);
  console.log("Emulated email link, access desk, revocation, concurrent reset and authenticator setup passed");
})().then(()=>process.exit(0)).catch(err=>{console.error(err.message,err.stack?.split("\n").slice(1,4));process.exit(1)});
