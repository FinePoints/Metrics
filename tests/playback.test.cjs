const test=require("node:test");
const assert=require("node:assert/strict");
const { readFileSync }=require("node:fs");
const { runInNewContext }=require("node:vm");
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
    seconds:27,history:Array(10).fill({url:"older",saved:800}),replacement:q};
  assert.equal(Cast.effective(slot,899),slot);
  const next=Cast.effective(slot,900);
  assert.equal(next.url,"new");
  for(const key of ["order","timestamp","seconds","id","starts","ends"])assert.equal(next[key],slot[key]);
  assert.equal(next.history.length,5);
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

test("version history keeps five recoverable versions for two calendar months",()=>{
  const now=Date.UTC(2028,1,29,12);
  const saved=Date.UTC(2027,11,31,12);
  const expired={url:"expired",saved};
  const legacy={url:"legacy",timestamp:now-1000};
  const recent=Array.from({length:6},(_,index)=>({url:String(index),saved:now-index}));
  assert.deepEqual(Cast.retainedHistory([expired],now-1),[expired]);
  assert.deepEqual(Cast.retainedHistory([expired],now),[]);
  assert.deepEqual(Cast.retainedHistory([expired,legacy,{url:"undated"}],now),[legacy]);
  assert.deepEqual(Cast.retainedHistory(recent.toReversed(),now),recent.slice(0,5));
  assert.equal(Cast.archive({url:"current",history:[expired,...recent]},now).length,5);
  assert.deepEqual(Cast.promotion({url:"previous",replacement:{at:saved,pending:false,url:"new"}},now).history,[]);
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

test("NWS selects the strongest active Tornado Warning and skips expired or canceled warnings",()=>{
  const now=Date.UTC(2026,6,15,20,0);
  const future=new Date(now+3600000).toISOString();
  const past=new Date(now-60000).toISOString();
  const alerts=[
    {properties:{event:"Tornado Warning",severity:"Extreme",status:"Actual",messageType:"Cancel",expires:future}},
    {properties:{event:"Tornado Warning",severity:"Extreme",status:"Actual",expires:past}},
    {properties:{event:"Tornado Warning",severity:"Moderate",status:"Actual",expires:future}},
    {properties:{event:"Tornado Warning",severity:"Severe",status:"Actual",instruction:"Move indoors.",expires:future}}
  ];
  const chosen=Cast.pickWeatherAlert(alerts,now);
  assert.equal(chosen.event,"Tornado Warning");
  assert.equal(chosen.severity,"Severe");
  assert.equal(chosen.instruction,"Move indoors.");
  assert.equal(Cast.pickWeatherAlert([alerts[0],alerts[1]],now),null);
});

test("the kiosk ignores all other weather alerts including Tornado Watches",()=>{
  const now=Date.UTC(2026,6,15,20,0);
  const expires=new Date(now+3600000).toISOString();
  const warning=(event,severity)=>({properties:{event,severity,status:"Actual",expires}});
  const otherEvents=[
    "Flash Flood Warning","Extreme Wind Warning","Blizzard Warning","Ice Storm Warning",
    "Hurricane Warning","Tropical Storm Warning","Dust Storm Warning","Tornado Watch",
    "Severe Thunderstorm Watch","Severe Thunderstorm Warning","Snow Squall Warning","Heat Advisory"
  ];
  for(const event of otherEvents){
    assert.equal(Cast.pickWeatherAlert([warning(event,"Extreme")],now),null,event);
  }
  const selected=Cast.pickWeatherAlert([warning("Severe Thunderstorm Warning","Extreme"),warning("Tornado Warning","Severe")],now);
  assert.equal(selected.event,"Tornado Warning");
});

test("only valid, actual tornado warning issuances and updates can play the live alert tone",()=>{
  const now=Date.UTC(2026,6,15,20,0);
  const expires=new Date(now+3600000).toISOString();
  const warning={event:"Tornado Warning",severity:"Extreme",status:"Actual",messageType:"Alert",expires};
  const pick=(properties)=>Cast.pickWeatherAlert([{properties:{...warning,...properties}}],now);
  assert.equal(pick({}).actualTornadoWarning,true);
  assert.equal(pick({messageType:"Update"}).actualTornadoWarning,true);
  for (const status of ["Test","Exercise","Draft","System"]) assert.equal(pick({status}),null);
  assert.equal(pick({messageType:"Cancel"}),null);
  assert.equal(pick({expires:new Date(now).toISOString()}),null);
  for (const invalid of [{status:undefined},{messageType:undefined}]) {
    assert.equal(pick(invalid).actualTornadoWarning,false);
  }
  assert.equal(Cast.playLiveTornadoTone(pick({}),Date.parse(expires)),false);
});

test("NWS alert refresh fetches only the active alerts and distinguishes failed and empty responses",async t=>{
  const signal=new AbortController().signal;
  const request=t.mock.method(globalThis,"fetch",async (url,options)=>{
    assert.equal(url,"https://api.weather.gov/alerts/active?point=36.3729,-94.2088");
    assert.equal(options.signal,signal);
    return new Response(JSON.stringify({features:[]}));
  });
  assert.deepEqual(await Cast.fetchWeatherAlerts(36.3729,-94.2088,signal),[]);
  assert.equal(request.mock.callCount(),1);
  request.mock.mockImplementation(async()=>new Response(null,{status:503}));
  await assert.rejects(Cast.fetchWeatherAlerts(36.3729,-94.2088,signal),/HTTP 503/);
  request.mock.mockImplementation(async()=>new Response(null,{status:429,headers:{"Retry-After":"90"}}));
  await assert.rejects(Cast.fetchWeatherAlerts(36.3729,-94.2088,signal),{retryAfterMs:90000});
  request.mock.mockImplementation(async()=>new Response("{}"));
  await assert.rejects(Cast.fetchWeatherAlerts(36.3729,-94.2088,signal),/Invalid NWS alert response/);
});

test("NWS alert selection skips warnings without a valid future expiration",()=>{
  const now=Date.UTC(2026,6,15,20,0);
  const advisory={event:"Blizzard Warning",severity:"Severe",expires:new Date(now+60000).toISOString()};
  for(const expires of [undefined,null,"invalid",123,new Date(now).toISOString()]){
    const tornado={event:"Tornado Warning",status:"Actual",messageType:"Alert",severity:"Extreme",expires};
    assert.equal(Cast.pickWeatherAlert([tornado],now),null);
    assert.equal(Cast.pickWeatherAlert([tornado,advisory],now),null);
  }
});

test("kiosk shell uses its cached copy during host failures", async () => {
  const scope = "https://waltoncast.example/";
  const handlers = {};
  const saved = new Map();
  let serverResponse;
  let writes = 0;
  runInNewContext(readFileSync(require.resolve("../sw.js"), "utf8"), {
    URL, Response,
    self: { registration: { scope }, addEventListener: (name, fn) => { handlers[name] = fn; } },
    fetch: async () => {
      if (serverResponse === null) throw Error("Network disconnected");
      return serverResponse;
    },
    caches: { open: async () => ({
      match: async key => saved.get(key),
      put: async (key, response) => { writes++; saved.set(key, response); }
    }) }
  });

  async function request(path, status, mode = "navigate") {
    serverResponse = status === null ? null : { status, type: "basic", headers: new Headers(),
      clone() { return this; } };
    let response;
    const pending = [];
    handlers.fetch({
      request: { url: scope + path, method: "GET", mode, headers: new Headers() },
      respondWith: result => { response = result; },
      waitUntil: result => { pending.push(result); }
    });
    const result = await response;
    await Promise.all(pending);
    return result;
  }

  const kiosk = "display.html?room=TEST&kiosk=1&trusted=1";
  const shell = await request(kiosk, 200);
  const script = await request("display.js?v=fixture", 200, "cors");
  assert.equal(await request(kiosk, 503), shell);
  assert.equal(await request("display.js?v=fixture", 502, "cors"), script);
  assert.equal(await request(kiosk, null), shell);
  assert.equal((await request(kiosk, 403)).status, 403);
  assert.equal((await request(kiosk, 404)).status, 404);
  assert.equal((await request("admin.html", 503)).status, 503);
  assert.equal((await request("index.html", 503)).status, 503);
  assert.equal(await request("display.html?room=TEST&nocache=1", 503), undefined);
  assert.equal(writes, 2);
});

test("Studio corrections preserve only the last publication of the prior reporting week",()=>{
  const now=+new Date(2026,2,14);
  const slide=file=>({source:"slide-metrics",storagePath:"room/"+file,timestamp:now,saved:now});
  const prior=slide("prior"), manual={source:"admin-upload",saved:now};
  const current={...slide("correction"),history:[slide("older"),prior,manual]};
  assert.deepEqual(Cast.studioHistory(current,now,"prior","2026-07"),[prior,manual]);
  assert.deepEqual(Cast.studioHistory(current,now,"missing","2026-07"),[manual]);
  assert.equal(Cast.studioHistory(current,now,"correction","2026-07")[0].storagePath,"room/correction");
});

test("undated Studio sends use Saturday through Friday publication weeks",()=>{
  const now=+new Date(2026,2,14);
  const keep=day=>Cast.studioHistory({source:"slide-metrics",timestamp:+new Date(2026,2,day)},now,null,"").length;
  assert.deepEqual([6,7,13,14].map(keep),[0,1,1,0]);
});


test("General announcements keep the last publication from the prior calendar week",()=>{
  const now=+new Date(2026,2,14);
  const announcement=(day,saved)=>({source:"slide-metrics",slideType:"announcement",
    timestamp:+new Date(2026,2,day),saved:+new Date(2026,2,saved)});
  const older=announcement(9,10), previous=announcement(12,14);
  const retained=Cast.studioHistory({...announcement(14,14),history:[older,previous]},now,null,"");
  assert.deepEqual(retained,[previous]);
});
