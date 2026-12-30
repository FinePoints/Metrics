// Execute only against the local Firebase emulators.
const { initializeTestEnvironment, assertSucceeds, assertFails } = require("@firebase/rules-unit-testing");
const assert = require("node:assert/strict");
const {doc, setDoc, getDoc, updateDoc, serverTimestamp, writeBatch} = require("firebase/firestore");
const {ref,uploadBytes,getMetadata,deleteObject}=require("firebase/storage");
const fs=require("fs");
const root="artifacts/opdslide/public/data/";
const room=root+"rooms/AA/";
const photo=room+"photos/slide";
const policy=room+"broadcast/policy";
const bucket="https://firebasestorage.googleapis.com/v0/b/opdslide.firebasestorage.app/o/";
(async()=>{
  if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_STORAGE_EMULATOR_HOST) throw Error("Local emulators required");
  const env=await initializeTestEnvironment({projectId:"demo-waltoncast",
    firestore:{rules:fs.readFileSync("firestore.rules","utf8")},
    storage:{rules:fs.readFileSync("storage.rules","utf8")}});
  try {
    await env.withSecurityRulesDisabled(async ctx=>{
      const db=ctx.firestore();
      for (const path of [root+"system/masterAdmin/sessions/boss",room+"adminSessions/user",root+"libraryAccess/user"])
        await setDoc(doc(db,path),{expiresAt:Date.now()+120000});
      for(const [username,rights] of Object.entries({reader:[],writer:["edit","generate"],manager:["edit","generate","delete","approve","displays"],creator:["generate"]}))
        await setDoc(doc(db,room+"adminSessions/"+username),{username,rights,expiresAt:Date.now()+120000});
      await setDoc(doc(db,root+"roomMeta/AA"),{kioskEpoch:"test"});
      await setDoc(doc(db,room+"trustedKiosks/tv"),{epoch:"test",expiresAt:Date.now()+120000});
      await setDoc(doc(db,root+"backgroundThemes/everyday"),{name:"Everyday",images:{}});
    });
    const boss=env.authenticatedContext("boss").firestore();
    const user=env.authenticatedContext("user");
    const editor=user.firestore(), tv=env.authenticatedContext("tv").firestore();
    await assertFails(setDoc(doc(editor,photo),{uid:"user",caption:"Bad URL",url:"https://example.test/evil.jpg"}));
    await assertSucceeds(setDoc(doc(editor,photo),{uid:"user",caption:"OK",url:bucket+"current"}));
    await assertFails(updateDoc(doc(editor,photo),{uid:"user",history:[{url:"https://example.test/evil.jpg",caption:"Bad"}]}));
    await assertFails(updateDoc(doc(editor,photo),{uid:"user",history:[{url:bucket+"old",caption:"x".repeat(201)}]}));
    await assertFails(updateDoc(doc(editor,photo),{uid:"user",history:[{url:bucket+"old",injected:"nope"}]}));
    await assertSucceeds(updateDoc(doc(editor,photo),{uid:"user",history:[{url:bucket+"old",caption:"Old",saved:Date.now()}]}));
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
    const reader=env.authenticatedContext("reader"), writer=env.authenticatedContext("writer");
    const manager=env.authenticatedContext("manager"), creator=env.authenticatedContext("creator");
    const r=reader.firestore(),w=writer.firestore(),m=manager.firestore(),c=creator.firestore();
    await assertSucceeds(getDoc(doc(r,photo)));
    await assertFails(getDoc(doc(r,root+"accounts/reader")));
    await assertFails(getDoc(doc(r,root+"rooms/BB/photos/slide")));
    await assertFails(setDoc(doc(r,room+"photos/new"),{pending:true,uid:"reader"}));
    await assertSucceeds(updateDoc(doc(w,photo),{uid:"writer",pending:true,caption:"edit"}));
    await assertFails(updateDoc(doc(w,photo),{uid:"writer",pending:false}));
    await assertFails(updateDoc(doc(w,photo),{uid:"writer",trashed:1,pending:true}));
    await assertSucceeds(updateDoc(doc(m,photo),{uid:"manager",pending:false}));
    await assertSucceeds(updateDoc(doc(m,photo),{uid:"manager",trashed:1}));
    // Legacy slides with extra fields, null optionals, or older history entries can still be trashed, reordered, or approved.
    const legacySlide = room+"photos/legacy_slide";
    await env.withSecurityRulesDisabled(async ctx=>{
      await setDoc(doc(ctx.firestore(),legacySlide),{
        uid:"old",url:bucket+"legacy.jpg",caption:null,description:null,starts:null,ends:null,
        legacyTag:"v1",history:[{url:bucket+"v0.jpg",caption:null,legacyField:true,saved:1}]
      });
    });
    await assertSucceeds(updateDoc(doc(editor,legacySlide),{uid:"user",order:2}));
    await assertSucceeds(updateDoc(doc(editor,legacySlide),{uid:"user",trashed:Date.now()}));
    await assertSucceeds(updateDoc(doc(m,legacySlide),{uid:"manager",trashed:Date.now()}));
    await assertSucceeds(updateDoc(doc(m,legacySlide),{uid:"manager",pending:false}));
    await assertSucceeds(setDoc(doc(c,room+"photos/slide_title"),{uid:"creator",pending:true,source:"slide-metrics",url:bucket+"current"}));
    await assertFails(setDoc(doc(c,room+"photos/custom"),{uid:"creator",pending:true,source:"slide-metrics",url:bucket+"current"}));
    const target=room+"photos/slide_title";
    const archived = room+"archivedSlides/saved";
    await env.withSecurityRulesDisabled(async ctx=>{
      await setDoc(doc(ctx.firestore(),archived),{url:bucket+"archived"});
      await setDoc(doc(ctx.firestore(),root+"system/imageCleanup"),{until:Date.now()+120000});
    });
    await assertSucceeds(getDoc(doc(r,archived)));
    await assertFails(getDoc(doc(tv,archived)));
    await assertFails(setDoc(doc(c,archived),{url:bucket+"overwrite"}));
    await assertFails(updateDoc(doc(c,target),{uid:"creator",caption:"Blocked during cleanup"}));
    await env.withSecurityRulesDisabled(ctx=>setDoc(doc(ctx.firestore(),root+"system/imageCleanup"),{until:0}));
    const queued={url:bucket+"next",storagePath:"next.jpg",caption:"Next",at:Date.now()-1000,pending:true};
    await assertSucceeds(updateDoc(doc(boss,target),{url:bucket+"current",uid:"boss",pending:false}));
    await assertFails(updateDoc(doc(c,target),{uid:"creator",replacement:{...queued,url:"https://example.test/evil.jpg"}}));
    await assertFails(updateDoc(doc(r,target),{uid:"reader",replacement:queued}));
    await assertFails(updateDoc(doc(c,target),{uid:"creator",replacement:{...queued,pending:false}}));
    await assertSucceeds(updateDoc(doc(c,target),{uid:"creator",replacement:queued}));
    await assertFails(updateDoc(doc(editor,target),{uid:"user","replacement.pending":false}));
    await assertFails(updateDoc(doc(w,target),{uid:"writer","replacement.pending":false}));
    await assertFails(updateDoc(doc(m,target),{uid:"manager","replacement.pending":false,"replacement.url":bucket+"different"}));
    await assertSucceeds(updateDoc(doc(m,target),{uid:"manager","replacement.pending":false}));
    const next={uid:"creator",url:queued.url,storagePath:queued.storagePath,caption:queued.caption,replacedAt:queued.at,history:[],replacement:{...queued,at:Date.now()+60000}};
    await assertFails(updateDoc(doc(c,target),{...next,url:bucket+"different"}));
    await assertSucceeds(updateDoc(doc(c,target),next));
    await assertSucceeds(updateDoc(doc(w,target),{uid:"writer",replacement:null}));
    await assertFails(updateDoc(doc(c,target),{uid:"creator",pending:true,replacement:{...queued,pending:false}}));
    await assertSucceeds(setDoc(doc(boss,policy),{review:false}));
    await assertSucceeds(updateDoc(doc(c,target),{uid:"creator",replacement:{...queued,pending:false}}));
    await assertSucceeds(updateDoc(doc(c,target),{uid:"creator",url:bucket+"instant",replacement:null,history:[],pending:false}));
    await assertSucceeds(setDoc(doc(boss,policy),{review:true}));
    const playback={transition:"cut",sleepAt:"",wakeAt:"",sent:serverTimestamp()};
    await assertFails(setDoc(doc(w,room+"broadcast/playback"),playback));
    await assertSucceeds(setDoc(doc(m,room+"broadcast/playback"),playback));
    const testAlert=(target="tv",issued=Date.now())=>({
      action:"testAlert",target,issued,token:"test-kiosk-alert",sent:serverTimestamp()
    });
    const command=room+"broadcast/command";
    await assertFails(setDoc(doc(w,command),testAlert()));
    await assertFails(setDoc(doc(tv,command),testAlert()));
    await assertFails(setDoc(doc(m,command),testAlert("*")));
    await assertFails(setDoc(doc(m,command),testAlert("")));
    await assertFails(setDoc(doc(m,command),testAlert("tv",Date.now()-60000)));
    await assertSucceeds(setDoc(doc(m,command),testAlert()));
    await assertSucceeds(getDoc(doc(tv,command)));
    await assertFails(getDoc(doc(m,root+"rooms/BB/broadcast/command")));
    await assertSucceeds(setDoc(doc(boss,command),testAlert()));
    const put=(user,name)=>uploadBytes(ref(user.storage(),"artifacts/opdslide/public/rooms/AA/"+name),new Uint8Array([1,2,3]),{contentType:"image/jpeg"});
    await assertFails(put(reader,"r.jpg"));
    await assertSucceeds(put(writer,"w.jpg"));
    await assertFails(put(creator,"x.jpg"));
    await assertSucceeds(put(creator,"a1-b2_WaltonCast_Title_Slide.jpg"));
    const roomFile = ctx=>ref(ctx.storage(),"artifacts/opdslide/public/rooms/AA/w.jpg");
    for(const actor of ["tv","boss"])
      await assertSucceeds(getMetadata(roomFile(env.authenticatedContext(actor))));
    await assertSucceeds(put(env.authenticatedContext("boss"),"master.jpg"));
    const staged = (actor,file) => ref(actor.storage(),"artifacts/opdslide/public/rooms/AA/"+file);
    const orphan = "a1-b2_WaltonCast_Orphan.jpg";
    const published = "a1-b2_WaltonCast_Published.jpg";
    const stage = file=>uploadBytes(staged(creator,file), new Uint8Array([1]),{
      contentType:"image/jpeg",customMetadata:{uid:"creator",stagedStudio:"1"}
    });
    await assertSucceeds(stage(orphan));
    await assertFails(deleteObject(staged(writer,orphan)));
    await assertSucceeds(deleteObject(staged(creator,orphan)));
    await assertSucceeds(stage(published));
    const batch=writeBatch(c);
    batch.update(doc(c,target),{uid:"creator",pending:true,storagePath:"artifacts/opdslide/public/rooms/AA/"+published});
    batch.set(doc(c,room+"studioUploads/"+published),{uid:"creator",photoId:"slide_title"});
    await assertSucceeds(batch.commit());
    await assertFails(deleteObject(staged(creator,published)));
    const week = "2026-23";
    const weekPath = room+"studioWeeks/"+week;
    const publishForWeek = (db, uid, photoId, file, extra = {}) => {
      const shipment = writeBatch(db);
      shipment.set(doc(db,room+"photos/"+photoId),{uid,pending:true,source:"slide-metrics",
        url:bucket+"slide",storagePath:"artifacts/opdslide/public/rooms/AA/"+file},{merge:true});
      shipment.set(doc(db,room+"studioUploads/"+file),{uid,photoId,week});
      shipment.set(doc(db,weekPath),{photoId,file,slides:{[photoId]:file,...extra}},{merge:true});
      return shipment.commit();
    };
    const titleFile = "a2-b2_WaltonCast_Title_Slide.jpg";
    const metricFile = "a3-b2_WaltonCast_Fulfillment_Metrics.jpg";
    await assertSucceeds(publishForWeek(c,"creator","slide_title",titleFile));
    await assertFails(publishForWeek(c,"creator","slide_fulfillment",metricFile,{slide_title:metricFile}));
    await assertFails(publishForWeek(r,"reader","slide_fulfillment",metricFile));
    await assertSucceeds(publishForWeek(c,"creator","slide_fulfillment",metricFile));
    const done = await assertSucceeds(getDoc(doc(r,weekPath)));
    assert.deepEqual(done.data().slides,{slide_title:titleFile,slide_fulfillment:metricFile});
    await assertFails(setDoc(doc(c,room+"studioWeeks/2026-24"),{photoId:"slide_title",file:titleFile,slides:{slide_title:titleFile}}));
    await assertFails(getDoc(doc(tv,weekPath)));
    await assertFails(getDoc(doc(env.authenticatedContext("outsider").firestore(),weekPath)));
    const announcement = "a4-b2_WaltonCast_Announcement.jpg";
    const publishAnnouncement = (file = announcement) => {
      const shipment = writeBatch(c);
      shipment.set(doc(c,room+"photos/slide_announcement"),{uid:"creator",pending:true,
        source:"slide-metrics",url:bucket+"announcement",
        storagePath:"artifacts/opdslide/public/rooms/AA/"+file});
      shipment.set(doc(c,room+"studioUploads/"+file),{uid:"creator",photoId:"slide_announcement"});
      return shipment.commit();
    };
    await assertFails(publishAnnouncement());
    await env.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(),root+"roomMeta/AA"),{roomType:"general"},{merge:true});
    });
    await assertSucceeds(put(creator,announcement));
    await assertSucceeds(publishAnnouncement());
    await assertSucceeds(publishAnnouncement("a5-b2_WaltonCast_Announcement.jpg"));
    await assertFails(publishForWeek(c,"creator","slide_title","a5-b2_WaltonCast_Title_Slide.jpg"));
    await assertSucceeds(getDoc(doc(tv,room+"photos/slide_announcement")));
    const outsider = env.authenticatedContext("outsider");
    await assertSucceeds(getDoc(doc(boss,root+"backgroundThemes/everyday")));
    await assertSucceeds(getDoc(doc(editor,root+"backgroundThemes/everyday")));
    await assertFails(getDoc(doc(outsider.firestore(),root+"backgroundThemes/everyday")));
    await assertFails(getDoc(doc(tv,root+"backgroundThemes/everyday")));
    const bgRef = ctx => ref(ctx.storage(),"artifacts/opdslide/public/backgrounds/everyday/bg.jpg");
    await assertSucceeds(uploadBytes(bgRef(env.authenticatedContext("boss")),new Uint8Array([1,2,3]),{contentType:"image/jpeg"}));
    await assertSucceeds(getMetadata(bgRef(env.authenticatedContext("boss"))));
    await assertSucceeds(getMetadata(bgRef(user)));
    await assertFails(getMetadata(bgRef(outsider)));
    await assertFails(getMetadata(bgRef(env.authenticatedContext("tv"))));
    console.log("Shared Studio completion passed atomic publication, merged updates and room access checks.");
    console.log("Unpublished Studio cleanup and published image protection passed.");
    console.log("Rules passed for approval, access, kiosk, health and immutable uploads.");
  } finally {await env.cleanup()}
})().catch(e=>{console.error(e);process.exitCode=1});
