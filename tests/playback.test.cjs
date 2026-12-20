const test=require("node:test");
const assert=require("node:assert/strict");
const Cast=require("../operations.js");
test("recurring schedules include overnight windows on the starting weekday",()=>{
  const weekly={days:[1],from:"22:00",to:"06:00"};
  const at=(d,h)=>Cast.status(weekly,+new Date(2026,0,d,h));
  assert.equal(at(5,21),"Scheduled");
  assert.equal(at(5,22),"Active");
  assert.equal(at(6,5),"Active");
  assert.equal(at(6,6),"Scheduled");
  assert.equal(at(6,22),"Scheduled");
});
test("review, expiry and trash take precedence over weekly playback",()=>{
  assert.equal(Cast.status({}),"Active");
  assert.equal(Cast.status({pending:true}),"Pending review");
  assert.equal(Cast.status({pending:true,trashed:1}),"Recycled");
  assert.equal(Cast.status({ends:100,days:[1]},100),"Expired");
  assert.equal(Cast.status({starts:101},100),"Scheduled");
});
test("duration, quiet hours and countdown boundaries",()=>{
  assert.equal(Cast.duration({seconds:12},30000),12000);
  assert.equal(Cast.duration({seconds:-1},30000),30000);
  assert.equal(Cast.between("02:00","22:00","06:00"),true);
  assert.equal(Cast.between("06:00","22:00","06:00"),false);
  assert.equal(Cast.countdown(90061000,0),"1d 01:01:01");
  assert.equal(Cast.countdown(1000,1000),"");
});

test("scheduled image changes in place with the same schedule and recoverable history",()=>{
  const q={at:900,url:"new",storagePath:"new.jpg",caption:"Next",pending:false};
  const slot={id:"slide_title",order:4,url:"old",caption:"Old",starts:10,ends:1100,timestamp:10,
    seconds:27,history:Array(10).fill({url:"older"}),replacement:q};
  assert.equal(Cast.effective(slot,899),slot);
  const next=Cast.effective(slot,900);
  assert.equal(next.url,"new");
  for(const key of ["order","timestamp","seconds","id","starts","ends"])assert.equal(next[key],slot[key]);
  assert.equal(next.history.length,10);
  assert.equal(next.history[0].url,"old");
  assert.equal(next.history[0].replacement,undefined);
  assert.equal(Cast.effective(next,1200),next);
  assert.equal(Cast.status(next,1100),"Expired");
  assert.equal(Cast.effective({...slot,replacement:{...q,pending:true}},1000).url,"old");
  assert.equal(Cast.effective(JSON.parse(JSON.stringify(slot)),901).url,"new");
  assert(Cast.queueError(slot,1000,500));
  assert(Cast.queueError(next,1101,950));
  assert(Cast.queueError(undefined,1000,950));
  assert(Cast.queueError({...next,trashed:500},1000,950));
  assert.equal(Cast.queueError(next,1000,950),"");
});

test("cancel and approve require the same queued image",async()=>{
  const slide={url:"old",replacement:{at:Date.now()+10000,pending:true,url:"queued",caption:"New",storagePath:"test"}};
  let patch;
  const tx={get:()=>({data:()=>slide}),update:(_,p)=>patch=p};
  await assert.rejects(Cast.changeQueue(tx,1,{...slide,replacement:{...slide.replacement,url:"different"}},"admin",true));
  await Cast.changeQueue(tx,1,slide,"admin",true);
  assert.deepEqual(patch,{uid:"admin","replacement.pending":false});
  await Cast.changeQueue(tx,1,slide,"editor",false);
  assert.equal(patch.replacement,null);
  assert.equal(patch.history[0].url,"queued");
  assert.equal(slide.url,"old");
});
