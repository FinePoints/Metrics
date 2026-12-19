// Execute only against the local Firebase emulators.
const { initializeTestEnvironment, assertSucceeds, assertFails } = require("@firebase/rules-unit-testing");
const {doc, setDoc, getDoc, updateDoc, serverTimestamp} = require("firebase/firestore");
const {ref,uploadBytes}=require("firebase/storage");
const fs=require("fs");
const root="artifacts/opdslide/public/data/";
const room=root+"rooms/AA/";
const photo=room+"photos/slide";
const policy=room+"broadcast/policy";
(async()=>{
  if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_STORAGE_EMULATOR_HOST) throw Error("Local emulators required");
  const env=await initializeTestEnvironment({projectId:"demo-waltoncast",
    firestore:{rules:fs.readFileSync("firestore.rules","utf8")},
    storage:{rules:fs.readFileSync("storage.rules","utf8")}});
  try {
    await env.withSecurityRulesDisabled(async ctx=>{
      const db=ctx.firestore();
      for (const path of [root+"system/masterAdmin/sessions/boss",room+"adminSessions/user"])
        await setDoc(doc(db,path),{expiresAt:Date.now()+120000});
      await setDoc(doc(db,root+"roomMeta/AA"),{kioskEpoch:"test"});
      await setDoc(doc(db,room+"trustedKiosks/tv"),{epoch:"test",expiresAt:Date.now()+120000});
    });
    const boss=env.authenticatedContext("boss").firestore();
    const user=env.authenticatedContext("user");
    const editor=user.firestore(), tv=env.authenticatedContext("tv").firestore();
    await assertSucceeds(setDoc(doc(editor,photo),{uid:"user",caption:"OK"}));
    await assertFails(setDoc(doc(editor,policy),{review:true}));
    await assertSucceeds(setDoc(doc(boss,policy),{review:true}));
    await assertFails(updateDoc(doc(editor,photo),{caption:"Hold"}));
    await assertSucceeds(updateDoc(doc(editor,photo),{caption:"Hold",pending:true}));
    await assertFails(updateDoc(doc(editor,photo),{pending:false}));
    await assertSucceeds(updateDoc(doc(boss,photo),{pending:false,uid:"boss"}));
    await assertSucceeds(updateDoc(doc(editor,photo),{order:1,uid:"user"}));
    await assertFails(getDoc(doc(editor,root+"events/event")));
    await assertFails(getDoc(doc(editor,root+"roomMeta/AA")));
    await assertSucceeds(setDoc(doc(editor,room+"broadcast/playback"),{transition:"fade",sleepAt:"22:00",wakeAt:"07:00",sent:serverTimestamp()}));
    await assertSucceeds(getDoc(doc(tv,room+"broadcast/playback")));
    await assertSucceeds(setDoc(doc(tv,room+"screens/tv"),{seen:serverTimestamp(),version:"1.2.68",day:"2026-01-01",stats:{slide:1},status:"Playing",slide:"OK"}));
    await assertFails(setDoc(doc(tv,room+"screens/user"),{seen:serverTimestamp(),status:"Playing",slide:"OK"}));
    const file=ref(user.storage(),"artifacts/opdslide/public/rooms/AA/image.jpg");
    const upload=(n=1)=>uploadBytes(file,new Uint8Array([n,2,3]),{contentType:"image/jpeg"});
    await assertSucceeds(upload());
    await assertFails(upload(4));
    console.log("Rules passed for approval, access, kiosk, health and immutable uploads.");
  } finally {await env.cleanup()}
})().catch(e=>{console.error(e);process.exitCode=1});
