// Shared by the room editor and Control Center. Recurrence uses the kiosk's local clock.
const Cast = (()=>{
  const $ = id=>document.getElementById(id);
  const time = d=>String(d.getHours()).padStart(2,"0")+":"+String(d.getMinutes()).padStart(2,"0");
  function between(value,start,end) {
    if (!start || !end || start===end) return false;
    return start<end ? value>=start && value<end : value>=start || value<end;
  }
  // The slot timestamp doubles as the fallback sort key. Preserve it across
  // switches and derive the same version offline and on the next edit.
  function due(slide,now=Date.now()){
    const q=slide?.replacement;
    return !!(q && q.pending===false && Number.isFinite(q.at) && q.at<=now && q.url);
  }
  function versionSaved(version){
    return version?.saved || version?.timestamp || 0;
  }
  function versionExpires(version){
    const saved=versionSaved(version);
    if(!Number.isFinite(saved)||saved<=0)return 0;
    const date=new Date(saved),day=date.getUTCDate();
    date.setUTCMonth(date.getUTCMonth()+2,1);
    const lastDay=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,0)).getUTCDate();
    date.setUTCDate(Math.min(day,lastDay));
    return date.getTime();
  }
  function retainedHistory(history,now=Date.now()){
    if(!Array.isArray(history))return [];
    return history.filter(version=>versionExpires(version)>now)
      .sort((a,b)=>versionSaved(b)-versionSaved(a)).slice(0,5);
  }
  function archive(slide,saved,now=saved){
    const {history=[],id,updatedAt,replacement,...old}=slide;
    return retainedHistory([{...old,saved},...retainedHistory(history,now)],now);
  }
  function studioHistory(slide,now,priorFile,week) {
    const {history=[],id,updatedAt,replacement,...old}=slide;
    const versions=[{...old,saved:now},...retainedHistory(history,now)];
    const manual=versions.filter(v=>v.source!=="slide-metrics");
    // Prefer the publication marker. Older rooms and undated slides may
    // have only the original publication timestamp.
    let start=new Date(now);
    if(week){
      const [year,num]=week.split("-").map(Number);
      start=new Date(year,1,1);
      start.setDate(1-((start.getDay()+1)%7)+7*(num-1));
    }else{
      start.setHours(0,0,0,0);
      start.setDate(start.getDate()-((start.getDay()+1)%7));
    }
    const end=+start;
    start.setDate(start.getDate()-7);
    const previous=versions.find(v=>v.source==="slide-metrics" && (priorFile
      ? v.storagePath?.split("/").pop()===priorFile
      : v.timestamp>=+start && v.timestamp<end));
    return previous?[previous,...manual.slice(0,4)]:manual.slice(0,5);
  }
  function promotion(slide,now=Date.now()){
    if(!due(slide,now))return {};
    const {url,storagePath,caption,at}=slide.replacement;
    return {url,storagePath,caption,replacedAt:at,replacement:null,history:archive(slide,at,now)};
  }
  function effective(slide,now=Date.now()){
    return due(slide,now)?{...slide,...promotion(slide,now)}:slide;
  }
  function queueError(slide,at,now=Date.now()){
    if(slide?.replacement&&!due(slide,now))return "Cancel the queued replacement in Display before sending another.";
    if(at===0)return "";
    if(!Number.isFinite(at)||at<=now)return "Choose a future replacement time.";
    if(!slide?.url||slide.trashed)return "Send this slide type now or restore it before scheduling a replacement.";
    if(slide.pending)return "Approve the current slide before scheduling its replacement.";
    if(slide.ends&&slide.ends<=at)return "Extend the slide’s end time in Display first.";
    if(slide.starts&&slide.starts>at)return "Choose a time after the slide’s scheduled start.";
    return "";
  }
  function replacementPanel(slide,canEdit,canApprove,change){
    const panel=document.createElement("div"),q=slide.replacement;
    panel.className="next-slide";
    const label=document.createElement("strong"),image=document.createElement("img");
    label.textContent=(q.pending?"Replacement awaiting approval · ":"Replacement · ")+new Date(q.at).toLocaleString();
    image.src=q.url;image.alt=q.caption||"Next slide";image.loading="lazy";
    panel.append(label,image);
    function action(name,approve){
      const button=document.createElement("button");
      button.type="button";button.textContent=name;
      button.onclick=async()=>{
        if(!confirm(name+" for "+(q.caption||slide.fileName)+"?"))return;
        button.disabled=true;
        try{await change(approve)}finally{button.disabled=false}
      };
      panel.append(button);
    }
    if(canApprove&&q.pending)action("Approve replacement",true);
    if(canEdit)action("Cancel replacement",false);
    return panel;
  }
  async function changeQueue(tx,ref,slide,uid,approve){
    const data=(await tx.get(ref)).data(),q=data?.replacement;
    if(!q||data.trashed||due(data)||q.url!==slide.replacement.url||q.at!==slide.replacement.at||
       q.pending!==slide.replacement.pending||q.caption!==slide.replacement.caption)
      throw Error("Replacement changed. Refresh and check the slide.");
    if(approve)tx.update(ref,{uid,"replacement.pending":false});
    else {
      const version={...data,url:q.url,storagePath:q.storagePath,caption:q.caption};
      tx.update(ref,{uid,replacement:null,history:archive(version,Date.now())});
    }
  }
  function watchSlideChanges(slides,refresh,now=Date.now()){
    const next=slides.reduce((time,slide)=>{
      if(!slide.trashed&&due(slide,Infinity))time=Math.min(time,slide.replacement.at);
      if(!slide.trashed&&!slide.pending&&slide.ends>now)time=Math.min(time,slide.ends);
      for(const version of retainedHistory(slide.history,now))time=Math.min(time,versionExpires(version));
      return time;
    },Infinity);
    let timer;
    function wait(){
      const left=next-Date.now();
      if(left<=0)refresh();
      else timer=setTimeout(wait,Math.min(left,86400000));
    }
    if(Number.isFinite(next))timer=setTimeout(wait,Math.max(0,Math.min(next-Date.now(),86400000)));
    return ()=>clearTimeout(timer);
  }
  function status(x,now=Date.now()) {
    if (x.trashed) return "Recycled";
    if (x.pending) return "Pending review";
    if (x.ends && now>=x.ends) return "Expired";
    if (x.starts && now<x.starts) return "Scheduled";
    const d=new Date(now), current=time(d);
    let day=d.getDay();
    if (x.from && x.to) {
      if (!between(current,x.from,x.to)) return "Scheduled";
      if (x.from>x.to && current<x.to) day=(day+6)%7;
    }
    if (x.days?.length && !x.days.includes(day)) return "Scheduled";
    return "Active";
  }
  function options(parent,x={}) {
    const el=document.createElement("details");
    el.className="cast-options";
    el.innerHTML='<summary>Repeat, duration &amp; countdown</summary><small>Leave all days blank for every day. Times use the TV clock.</small><div class="cast-days"></div><div class="cast-grid"><label>From<input type="time"></label><label>Until<input type="time"></label><label>Seconds<input type="number" min="3" max="3600" placeholder="Default"></label><label>Count down to<input type="datetime-local"></label></div>';
    const days=["Sun","Mon","Tue","Wed","Thu","Fri","Sat"].map((name,i)=>{
      const label=document.createElement("label"), check=document.createElement("input");
      check.type="checkbox";check.checked=!!x.days?.includes(i);
      label.append(check,name);
      el.querySelector(".cast-days").append(label);
      return check;
    });
    const [a,b,seconds,target]=el.querySelectorAll(".cast-grid input");
    a.value=x.from||"";b.value=x.to||"";seconds.value=x.seconds||"";
    if (x.countdown && Number.isFinite(new Date(x.countdown).getTime()))
      target.value=new Date(x.countdown-new Date(x.countdown).getTimezoneOffset()*60000).toISOString().slice(0,16);
    parent.append(el);
    return ()=>{
      if (!!a.value!==!!b.value || (a.value && a.value===b.value) ||
          ![a,b,seconds,target].every(input=>input.checkValidity())) {
        el.open=true;
        throw Error("Use two different repeat times and a duration of 3–3600 seconds.");
      }
      return {days:days.flatMap((v,i)=>v.checked?[i]:[]),from:a.value,to:b.value,
        seconds:Number(seconds.value),countdown:target.value?Date.parse(target.value):0};
    };
  }
  function duration(item,def) {
    return Number.isInteger(item?.seconds) && item.seconds>=3 && item.seconds<=3600 ? item.seconds*1000 : def;
  }
  function countdown(target,now=Date.now()) {
    const n=Math.ceil((target-now)/1000);
    if (!Number.isFinite(n)||n<=0) return "";
    return Math.floor(n/86400)+"d "+[Math.floor(n/3600)%24,Math.floor(n/60)%60,n%60].map(v=>String(v).padStart(2,"0")).join(":");
  }
  let last="";
  function alerts(room,slides,screens) {
    const now=Date.now();
    const offline=screens.filter(s=>now-s.seen.toMillis()>=100000 && now-s.seen.toMillis()<1900000);
    const soon=slides.filter(x=>!x.trashed && x.ends>now && x.ends<=now+86400000);
    const list=[...offline.map(x=>"TV "+x.id.slice(-6)+" offline"),
      ...soon.map(x=>(x.caption||x.fileName||"Slide")+" expires "+new Date(x.ends).toLocaleString())];
    const message=list.join(" · ");
    $("castAlerts").hidden=!message;
    $("castAlerts").textContent=message;
    if (message && room+message!==last && localStorage.getItem("wcAlerts")==="yes" &&
        window.Notification?.permission==="granted") {
      const title="WaltonCast · "+room, options={body:message,tag:"wc-"+room};
      try {new Notification(title,options)} catch {
        navigator.serviceWorker?.getRegistration().then(reg=>reg?.showNotification(title,options)).catch(()=>{});
      }
    }
    last=room+message;
  }
  function notifications() {
    const btn=$("castNotify");
    if (!window.Notification) {btn.hidden=true;return}
    const label=()=>btn.textContent=localStorage.getItem("wcAlerts")==="yes"?"Mute browser alerts":"Enable browser alerts";
    label();
    btn.onclick=async()=>{
      if (localStorage.getItem("wcAlerts")==="yes") localStorage.removeItem("wcAlerts");
      else if (await Notification.requestPermission()==="granted") {
        localStorage.setItem("wcAlerts","yes");last="";
      } else return alert("Allow notifications in your browser to receive alerts.");
      label();
    };
  }
  const expanded=new Set();
  function health(line,tv,slides,online,request) {
    if (tv.version) line.append(" · v"+tv.version);
    if (tv.stats) {
      const details=document.createElement("details"), title=document.createElement("summary");
      title.textContent="Plays today · "+(tv.day||"");
      details.open=expanded.has(tv.id);
      details.ontoggle=()=>{if(details.isConnected)details.open?expanded.add(tv.id):expanded.delete(tv.id)};
      details.append(title);
      for(const slide of slides) {
        const row=document.createElement("div");
        row.textContent=(slide.caption||slide.fileName||slide.id)+" · "+(Number(tv.stats[slide.id])||0);
        details.append(row);
      }
      line.append(details);
    }
    if (online && tv.version) {
      const btn=document.createElement("button");
      btn.type="button";btn.textContent="Request snapshot";
      btn.onclick=()=>request(tv.id);
      line.append(btn);
    }
  }

  function pickWeatherAlert(features = [], now = Date.now()) {
    const rank = { Extreme: 4, Severe: 3, Moderate: 2, Minor: 1 };
    let best = null;
    for (const f of Array.isArray(features) ? features : []) {
      const p = f?.properties || f;
      if (!/^Tornado Warning$/i.test(p?.event || "")) continue;
      if (p.status && p.status !== "Actual") continue;
      if (p.messageType === "Cancel") continue;
      if (typeof p.expires !== "string") continue;
      const expires = Date.parse(p.expires);
      if (!(expires > now)) continue;
      const score = rank[p.severity] || 0;
      if (!best || score > best.score) {
        best = {
          score,
          id: String(f?.id || p.id || `${p.event}|${expires}`),
          event: String(p.event),
          actualTornadoWarning: p.status === "Actual" &&
            (p.messageType === "Alert" || p.messageType === "Update"),
          severity: String(p.severity || "Severe"),
          urgency: String(p.urgency || "").trim(),
          area: String(p.areaDesc || "").trim().slice(0, 140),
          sender: String(p.senderName || "National Weather Service").trim(),
          headline: String(p.headline || p.event),
          instruction: String(p.instruction || "").trim().slice(0, 320),
          expires
        };
      }
    }
    if (!best) return null;
    const { score, ...alert } = best;
    return alert;
  }

  async function lookupZip(rawZip) {
    const zip = String(rawZip || "").trim();
    if (!/^\d{5}$/.test(zip)) throw Error("Enter a valid 5-digit U.S. ZIP code.");
    const res = await fetch("https://api.zippopotam.us/us/" + zip, { signal: AbortSignal.timeout?.(10000) });
    if (!res.ok) throw Error("ZIP code not found. Check the 5-digit U.S. ZIP.");
    const data = await res.json();
    const place = data?.places?.[0];
    const lat = Number(place?.latitude), lon = Number(place?.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw Error("Could not resolve ZIP coordinates.");
    const label = [place["place name"], place["state abbreviation"]].filter(Boolean).join(", ");
    return { weatherZip: zip, weatherLat: +lat.toFixed(4), weatherLon: +lon.toFixed(4), weatherLabel: label.slice(0, 80) };
  }

  async function fetchWeatherAlerts(lat, lon, signal) {
    const key = lat.toFixed(4) + "," + lon.toFixed(4);
    const response = await fetch("https://api.weather.gov/alerts/active?point=" + key, {
      headers: { Accept: "application/geo+json" }, signal
    });
    if (!response.ok) {
      const error = new Error("NWS alerts unavailable (HTTP " + response.status + ").");
      const retry = response.headers.get("Retry-After");
      if (retry) {
        const delay = /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now();
        if (Number.isFinite(delay) && delay > 0) error.retryAfterMs = delay;
      }
      if (response.status === 429) error.retryAfterMs ??= 60000;
      throw error;
    }
    const data = await response.json();
    if (!Array.isArray(data?.features)) throw new Error("Invalid NWS alert response.");
    return data.features;
  }

  let audioCtx = null;
  let toneUntil = 0;
  function unlockWeatherAudio() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
      return audioCtx;
    } catch { return null; }
  }
  async function ensureWeatherAudio() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === "suspended") {
        await Promise.race([audioCtx.resume().catch(() => {}), new Promise(r => setTimeout(r, 400))]);
      }
      return audioCtx;
    } catch { return null; }
  }
  function playTornadoTone() {
    try {
      const ctx = unlockWeatherAudio();
      if (!ctx || ctx.state === "closed") return false;
      if (ctx.state !== "running") return false;
      if (ctx.currentTime < toneUntil) return true;
      const start = ctx.currentTime + 0.05;
      const notes = [
        { offset: 0, frequency: 523.25, duration: 0.2 },
        { offset: 0.3, frequency: 659.25, duration: 0.2 },
        { offset: 0.6, frequency: 783.99, duration: 0.45 }
      ];
      for (const repeat of [0, 1.25, 2.5]) {
        for (const { offset, frequency, duration } of notes) {
          const noteStart = start + repeat + offset;
          const noteEnd = noteStart + duration;
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "square";
          osc.frequency.setValueAtTime(frequency, noteStart);
          gain.gain.setValueAtTime(0.0001, noteStart);
          gain.gain.exponentialRampToValueAtTime(0.58, noteStart + 0.015);
          gain.gain.setValueAtTime(0.58, noteEnd - 0.06);
          gain.gain.exponentialRampToValueAtTime(0.0001, noteEnd);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(noteStart);
          osc.stop(noteEnd);
          toneUntil = noteEnd;
        }
      }
      return true;
    } catch { return false; }
  }

  function playLiveTornadoTone(alert, now = Date.now()) {
    if (!alert?.actualTornadoWarning || !(alert.expires > now)) return false;
    if (audioCtx?.state === "suspended") { audioCtx.resume().catch(() => {}); return false; }
    if (audioCtx?.state !== "running") return false;
    return playTornadoTone();
  }

  return {due,archive,studioHistory,retainedHistory,versionSaved,promotion,effective,queueError,replacementPanel,changeQueue,watchSlideChanges,status,options,duration,between,time,countdown,alerts,health,notifications,pickWeatherAlert,lookupZip,fetchWeatherAlerts,unlockWeatherAudio,ensureWeatherAudio,playTornadoTone,playLiveTornadoTone};
})();
if(typeof module!=="undefined")module.exports=Cast;
