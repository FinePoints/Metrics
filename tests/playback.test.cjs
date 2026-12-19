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
