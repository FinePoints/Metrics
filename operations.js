// Shared by the room editor and Control Center. Recurrence uses the kiosk's local clock.
const Cast = (()=>{
  const $ = id=>document.getElementById(id);
  const time = d=>String(d.getHours()).padStart(2,"0")+":"+String(d.getMinutes()).padStart(2,"0");
  function between(value,start,end) {
    if (!start || !end || start===end) return false;
    return start<end ? value>=start && value<end : value>=start || value<end;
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
  return {status,options,duration,between,time,countdown,alerts,health,notifications};
})();
if(typeof module!=="undefined")module.exports=Cast;
