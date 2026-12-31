    window.__opdDisplayBooted = true;
    import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js";
    import { getAuth, initializeAuth, browserLocalPersistence, browserSessionPersistence, signInAnonymously } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js";
    import {
      getFirestore, runTransaction, doc, getDoc, setDoc, addDoc, updateDoc, deleteDoc,
      collection, onSnapshot, serverTimestamp, writeBatch, getDocsFromServer, query, limit
    } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";
    import {
      getStorage, ref as storageRef, uploadBytesResumable,
      getDownloadURL, deleteObject
    } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-storage.js";
    import {
      getFunctions, httpsCallable
    } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-functions.js";

    /* ---------------- Dynamic Room Configuration ---------------- */
    const APP_VERSION = "1.3.33";
    const APP_ID = "opdslide";
    const DEFAULT_ROOM_CODE = "";
    const LAST_ROOM_KEY = "opdslide_last_room";
    const MAX_FILE_BYTES = 15 * 1024 * 1024;

    function normalizeRoomCode(raw) {
      return String(raw || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
    }


function rememberedLogin(){
  try {return localStorage.getItem("sm_room_login_v3")==="1" && localStorage.getItem("sm_slideshow_remember")==="1";}
  catch{return false;}
}
function tabRoom(){
  try{return normalizeRoomCode(sessionStorage.getItem("sm_tab_room_v3"));}catch{return "";}
}
function commitLogin(room,remember){
  localStorage.removeItem("opdslide_last_room");
  localStorage.removeItem("sm_slideshow_pass");
  if(remember){
    sessionStorage.removeItem("sm_tab_room_v3");
    localStorage.setItem("sm_slideshow_room",room);
  }else{
    localStorage.removeItem("sm_slideshow_room");
    if(room)sessionStorage.setItem("sm_tab_room_v3",room);
    else sessionStorage.removeItem("sm_tab_room_v3");
  }
  localStorage.setItem("sm_slideshow_remember",remember?"1":"0");
  localStorage.setItem("sm_room_login_v3",remember?"1":"0");
}
const roomClients=new Map();
function roomClient(remember){
  if(!roomClients.has(remember)){
    const app=initializeApp(FIREBASE_CONFIG,remember?"room-remember-v3":"room-tab-v3");
    const auth=initializeAuth(app,{persistence:remember?browserLocalPersistence:browserSessionPersistence});
    roomClients.set(remember,{app,auth});
  }
  return roomClients.get(remember);
}

async function signIntoRoom(room,password,remember){
  const {app,auth}=roomClient(remember);
  await auth.authStateReady();
  if(!auth.currentUser)await signInAnonymously(auth);
  const res=await httpsCallable(getFunctions(app),"unlockRoom")({roomCode:room,password});
  if(!res.data?.ok)throw new Error("Room authentication failed.");
  if(remember!==rememberedLogin()){
    const previous=roomClient(!remember).auth;
    await previous.authStateReady();
    if(previous.currentUser) await previous.signOut();
  }
  commitLogin(room,remember);
  // The browser controls whether to offer saving or updating this login.
  try {
    if(window.isSecureContext && window.PasswordCredential && navigator.credentials?.store){
      const credential=new PasswordCredential({id:room,password});
      await navigator.credentials.store(credential);
    }
  } catch (error) { console.info("Browser password saving unavailable",error.name); }
  return res;
}
    const TRUSTED_ROOM_KEY = "wc_trusted_room";
    const _initParams = new URLSearchParams(location.search);
    const _paramRoom = normalizeRoomCode(_initParams.get("room") || "");
    let _storedRoom = "";
    try { if (localStorage.getItem("sm_slideshow_remember") === "1" && localStorage.getItem("sm_room_login_v3") === "1") _storedRoom = normalizeRoomCode(localStorage.getItem("sm_slideshow_room") || ""); } catch {}
    let _trustedRoom = "";
    try { _trustedRoom = normalizeRoomCode(localStorage.getItem(TRUSTED_ROOM_KEY) || ""); } catch {}
    const trusted=_initParams.get("trusted")==="1";
    const ROOM_CODE = trusted?(_paramRoom || _trustedRoom):(_paramRoom || _storedRoom || tabRoom() || DEFAULT_ROOM_CODE);
    if (trusted && _paramRoom) { try { localStorage.setItem(TRUSTED_ROOM_KEY, _paramRoom); } catch {} }
    document.body.classList.toggle("trusted",trusted);
    

    // Clean up any legacy client-side password hashes from localStorage/sessionStorage
    try {
      localStorage.removeItem(`opdslide_admin_hash_${ROOM_CODE}`);
      sessionStorage.removeItem(`opdslide_admin_hash_${ROOM_CODE}`);
    } catch {}

    const FIREBASE_CONFIG = WaltonCast.FIREBASE_CONFIG;

    const QR = { toSvg: WaltonCast.qrSvg };

    /* ---------------- State ---------------- */
    const $ = id => document.getElementById(id);

    const DEFAULT_DURATION_MS = 30000;
    const state = {
      photos: [],
      currentIndex: 0,
      playing: true,
      durationMs: DEFAULT_DURATION_MS,
      autoJump: true,
      showCaptions: false,
      kiosk: false,
      roomExists: false,
      adminUnlocked: false,
      uid: null,
      knownSignatures: new Map(),
      initialSnapshotDone: false
    };

    let db = null, storage = null, auth = null, functions = null;
    let slideTimer = null;
    let progressTimer = null;
    let slideStartedAt = 0;
    let kioskIdleTimer = null;
    let wakeLock = null;
    let wakePending = false;
    let imageGeneration = 0;
    let imageRetryTimer = null;
    let imageFailures = 0;
    let lastGoodUrl = "";
    let lastRenderAt = 0;
    let lastServerSync = 0;
    let probePending = false;
    let probeFailures = 0;
    let listenerGeneration = 0;
    let toastTimer = null;
    // Keep loaded image elements in memory so replay needs no new network request.
    const slideCache = new Map();
    const slideLoads = new Map();
    const MAX_CACHE_BYTES = 128 * 1024 * 1024;
    const MAX_CACHE_SLIDES = 32;
    let preloadRunning = false;

    function slideUrl(photo) {
      return photo.timestamp ? `${photo.url}${photo.url.includes("?") ? "&" : "?"}ts=${photo.timestamp}` : photo.url;
    }
    function loadSlide(url) {
      if (slideCache.has(url)) {
        const entry = slideCache.get(url);
        slideCache.delete(url); slideCache.set(url, entry);
        return Promise.resolve(entry.image);
      }
      if (slideLoads.has(url)) return slideLoads.get(url);
      const promise = new Promise((resolve, reject) => {
        const image = new Image();
        image.decoding = "async";
        const finish = (error) => {
          clearTimeout(deadline);
          image.onload = image.onerror = null;
          if (error) { reject(error); return; }
          slideCache.set(url, { image, bytes: image.naturalWidth * image.naturalHeight * 4 });
          let bytes = Array.from(slideCache.values()).reduce((sum, entry) => sum + entry.bytes, 0);
          for (const [key, entry] of slideCache) {
            if (slideCache.size <= MAX_CACHE_SLIDES && bytes <= MAX_CACHE_BYTES) break;
            if (key === url || entry.image === $("slideImg")) continue;
            slideCache.delete(key); bytes -= entry.bytes;
          }
          resolve(image);
        };
        const deadline = setTimeout(() => { finish(new Error("Slide load timed out")); image.removeAttribute("src"); }, 15000);
        image.onload = () => finish();
        image.onerror = () => finish(new Error("Slide load failed"));
        image.src = url;
      }).finally(() => slideLoads.delete(url));
      slideLoads.set(url, promise);
      return promise;
    }
    async function preloadSlides() {
      if (preloadRunning || !state.kiosk || !navigator.onLine) return;
      preloadRunning = true;
      try {
        const photos = state.photos.slice();
        const start = state.currentIndex;
        for (let offset = 1; offset < Math.min(photos.length, MAX_CACHE_SLIDES); offset++) {
          if (!state.kiosk || !navigator.onLine || state.photos.length === 0) break;
          const url = slideUrl(photos[(start + offset) % photos.length]);
          if (slideCache.has(url)) continue;
          const bytes = Array.from(slideCache.values()).reduce((sum, entry) => sum + entry.bytes, 0);
          if (bytes >= MAX_CACHE_BYTES * 0.85 || slideCache.size >= MAX_CACHE_SLIDES) break;
          try { await loadSlide(url); } catch { break; }
        }
      } finally { preloadRunning = false; }
    }

    /* ---------------- Helpers ---------------- */
    function showToast(msg, type = "") {
      const el = $("toast");
      el.textContent = msg;
      el.className = "show" + (type ? ` ${type}` : "");
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => { el.className = ""; }, 3200);
    }

    function setConn(text, kind) {
      $("connText").textContent = text;
      $("connPill").className = `pill ${kind}`;
    }

    function baseUrl() {
      return `${location.origin}${location.pathname}`;
    }

    function adminUrl() {
      return `${baseUrl()}?room=${ROOM_CODE}&mode=admin`;
    }

    function escapeHtml(s) {
      return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
    }

    let signedAccount=null;
    function allowed(permission){
      if(trusted)return false;
      if(!signedAccount?.username)return permission!=="approve";
      return signedAccount.rights?.includes(permission)===true;
    }
    function isAdminUnlocked() {
      return Boolean(state.roomExists && state.adminUnlocked);
    }

    function renderAllQrCodes() {
      if (!ROOM_CODE) return;
      try {
        const svg = QR.toSvg(adminUrl());
        $("welcomeQrBox").innerHTML = svg;
      } catch (err) {
        console.error("QR render error:", err);
      }
    }

    /* ---------------- Admin Session & UI ---------------- */
    const authChannel = ("BroadcastChannel" in window) ? new BroadcastChannel("opdslide_room_auth") : null;

    function broadcastRoomAuth(roomCode, unlocked) {
      const payload = { roomCode, unlocked, ts: Date.now() };
      try {
        if (authChannel) authChannel.postMessage(payload);
        localStorage.setItem("opdslide_auth_sync", JSON.stringify(payload));
        localStorage.removeItem("opdslide_auth_sync");
      } catch {}
    }

    let loggingOut=false;
    async function clearAdminSession() {
      if(!isAdminUnlocked() || trusted || state.kiosk || loggingOut)return false;
      loggingOut=true;
      $("lockAdminBtn").disabled=true;
      if($("accountRooms"))$("accountRooms").disabled=true;
      try {
        await httpsCallable(functions,"lockRoom")({roomCode:ROOM_CODE});
      }catch{
        loggingOut=false;
        $("lockAdminBtn").disabled=false;
        if($("accountRooms"))$("accountRooms").disabled=false;
        showToast("Could not confirm logout. Please retry.","err");return false;
      }
      lockDisplay();
    }

    function forgetDisplayLogin(){
      history.replaceState(null,"",location.pathname);
      try{
        if(normalizeRoomCode(localStorage.getItem("sm_slideshow_room"))===ROOM_CODE){
          localStorage.removeItem("sm_slideshow_room");
          localStorage.removeItem("sm_slideshow_remember");
          localStorage.removeItem("sm_room_login_v3");
        }
        if(tabRoom()===ROOM_CODE)sessionStorage.removeItem("sm_tab_room_v3");
      }catch{}
      broadcastRoomAuth(ROOM_CODE,false);
    }

    const accountPanel=$("roomAccounts");
    const roomChecks=[...$("raRights").querySelectorAll("input")];
    let storeRooms=[], assigning=false;
    let roomUsers=[],editingUser=null,roomCutoff=0,accountRequest=0;
    function closeEditor(){
      $("raForm").reset();
      $("raForm").hidden=true;
      $("raDirectory").hidden=false;
      $("leadSettings").hidden=$("leadRooms").hidden=!storeRooms.length;
      editingUser=null;
      assigning=false;
      $("raRooms").replaceChildren();
    }
    function clearRoomUsers(){
      accountRequest++;
      accountPanel.open=false;
      storeRooms=[];
      $("leadSettings").hidden=$("leadRooms").hidden=true;
      $("leadRooms").open=false;
      $("leadRoomForm").reset();
      $("leadSettings").open=false;
      $("leadSettingsForm").reset();
      roomUsers=[];
      $("raSearch").value=$("raStatus").textContent="";
      $("raList").replaceChildren();
      closeEditor();
    }
    function drawRoomUsers(){
      const list=$("raList"),filter=$("raSearch").value.trim().toLowerCase();
      list.replaceChildren();
      for(const user of roomUsers){
        if(!user.username.includes(filter))continue;
        const row=document.createElement("div"),label=document.createElement("span");
        row.className="cast-row";
        const role={viewer:"Viewer",editor:"Editor",custom:"Custom",admin:"Store Lead"}[user.role];
        const status=user.disabled?"Disabled":user.until?(user.until<=Date.now()?"Expired":"Until "+new Date(user.until).toLocaleString()):"Active";
        label.textContent=[user.username,role,status].join(" · ");
        if(user.assigned)label.append(" · "+user.assigned.join(", "));
        row.append(label);
        if(user.locked)label.append(user.protectedReviewer?" · Requires a Store Lead":" · Master Admin only");
        else{
          const edit=document.createElement("button");
          edit.type="button";edit.textContent="Manage";
          edit.setAttribute("aria-label","Manage "+user.username);
          edit.onclick=()=>editRoomUser(user);
          if(!user.assigned || user.assigned.includes(ROOM_CODE))row.append(edit);
          if(user.assigned){
            const rooms=document.createElement("button");
            rooms.type="button";
            rooms.textContent="Assign rooms";
            rooms.onclick=()=>editRoomUser(user,true);
            row.append(rooms);
          }
        }
        list.append(row);
      }
      if(!list.childElementCount)list.textContent=filter?"No matching accounts.":"No individual accounts in this room.";
    }
    function showRoomRole(){
      const role=$("raRole").value;
      $("raRights").hidden=role!=="custom";
      $("raAssignments").hidden=role==="admin" || !storeRooms.length || (!!editingUser && !assigning);
      $("raHint").textContent={admin:"Full access to all current and future rooms in this store, including deleting rooms and creating Store Leads.",viewer:"View slides only.",editor:"View, generate and edit slides.",custom:"View slides and use the selected permissions."}[role];
    }
    function editRoomUser(user,chooseRooms=false){
      closeEditor();
      editingUser=user;
      assigning=chooseRooms;
      const pickRooms=storeRooms.length && (!user || assigning);
      $("raAssignments").hidden=!pickRooms;
      if(pickRooms){
        for(const code of storeRooms){
          const label=document.createElement("label");
          const box=document.createElement("input");
          box.type="checkbox";
          box.value=code;
          box.checked=user?user.assigned.includes(code):code===ROOM_CODE;
          label.append(box,code);
          $("raRooms").append(label);
        }
      }
      $("raDisable").parentElement.hidden=!!pickRooms;
      $("raDirectory").hidden=true;
      $("leadSettings").hidden=$("leadRooms").hidden=true;
      $("raStatus").textContent="";
      $("raForm").hidden=false;
      $("raName").value=user?.username||"";
      $("raName").readOnly=!!user;
      $("raLeadRole").hidden=$("raLeadRole").disabled=!!user || !signedAccount.username || !storeRooms.length;
      $("raRole").value=user?.role||"viewer";
      roomChecks.forEach(c=>{
        c.checked=!!user?.rights.includes(c.value);
        c.parentElement.hidden=c.value==="approve"&&!signedAccount.username;
      });
      showRoomRole();
      const localTime=ms=>ms?new Date(ms-new Date(ms).getTimezoneOffset()*60000).toISOString().slice(0,19):"";
      const limit=Math.min(roomCutoff||Infinity,user?.limit||Infinity);
      const max=Number.isFinite(limit)?limit:0;
      $("raUntil").max=localTime(max);
      $("raUntil").required=!!max;
      $("raUntil").value=localTime(max?Math.min(user?.until||max,max):user?.until);
      $("raDisable").checked=!assigning && !!user?.disabled;
      const multi=user&&!user.exclusive;
      $("raPasswords").hidden=$("raPass").disabled=$("raRepeat").disabled=assigning || !!multi;
      $("raPass").required=$("raRepeat").required=!user;
      $("raNote").textContent=assigning?"Role and expiration apply to newly checked rooms. Unchecking a room revokes access and signs the user out there.":multi?"Only Master Admin can reset a password used in multiple rooms.":
        (user?"Leave both fields blank to keep the current password. ":"")+"Temporary passwords require at least six characters and must be changed at sign-in.";
      $("raLogout").hidden=$("raRemove").hidden=assigning || !user;
      $("raRemove").textContent=multi?"Remove from room":"Delete account";
      $("raSave").textContent=user?"Save changes":"Create account";
      $(user?"raRole":"raName").focus();
    }
    async function roomRequest(action,fields={}){
      const ticket=++accountRequest;
      const api=data=>httpsCallable(functions,"roomAccounts")({...data,roomCode:ROOM_CODE});
      const status=$("raStatus");
      const busy=value=>accountPanel.querySelectorAll("button").forEach(b=>b.disabled=value);
      busy(true);
      const changed=action!=="list";
      status.textContent=changed?"Saving…":"Loading accounts…";
      let saved=false;
      try{
        if(changed){
          const result=await api({...fields,action});
          if(action==="updateRoom" && ticket===accountRequest){
            refreshRoomSelector();
            $("leadSettings").open=false;
          }
          if(action==="createRoom" && signedAccount?.username && isAdminUnlocked()){
            refreshRoomSelector();
            $("leadRoomForm").reset();
            $("leadRooms").open=false;
            showToast("Created "+result.data.roomCode+". Choose it in the room selector.","ok");
          }
          if(ticket!==accountRequest)return;
          saved=true;
          closeEditor();
          $("raSearch").value="";
        }
        $("raList").replaceChildren();
        roomUsers=[];
        const {data}=await api({action:signedAccount.username?"listStore":"list"});
        if(ticket!==accountRequest)return;
        storeRooms=data.rooms||[];
        $("currentRoomName").value=data.roomName||ROOM_CODE;
        $("currentRoomType").value=data.roomType||"opd";
        $("leadSettings").hidden=$("leadRooms").hidden=!data.storeNumber;
        if(data.storeNumber)$("raScope").textContent="Store "+data.storeNumber+" · Choose Assign rooms to change room access. Choose Manage to edit permissions in "+ROOM_CODE+".";
        roomCutoff=data.adminUntil;
        roomUsers=data.accounts.sort((a,b)=>a.username.localeCompare(b.username));
        drawRoomUsers();
        status.textContent=action==="updateRoom" ? "Room settings saved." : saved?"Room accounts updated.":"";
      }catch(error){
        if(ticket===accountRequest)status.textContent=(saved?"Saved. Refresh to reload. ":"")+error.message;
      }finally{if(ticket===accountRequest)busy(false)}
    }
    accountPanel.ontoggle=()=>{
      if(!accountPanel.open||accountPanel.hidden)return clearRoomUsers();
      $("raScope").textContent="Manage individual access for "+ROOM_CODE+" only.";
      roomRequest("list");
    };
    $("leadDeleteRoom").onclick=async()=>{
      if(uploadBusy || switchingRoom || loggingOut){
        showToast("Wait for the current operation to finish.","err");
        return;
      }
      const room=ROOM_CODE;
      if(!confirm("Permanently delete "+room+" and all its slides? This disconnects its TVs and signs everyone out of the room. This cannot be undone."))return;
      switchingRoom=true;
      $("lockAdminBtn").disabled=$("accountRooms").disabled=true;
      $("leadDeleteRoom").disabled=true;
      $("raStatus").textContent="Deleting room…";
      try{
        await httpsCallable(functions,"deleteRoom")({roomCode:room});
        forgetDisplayLogin();
        location.replace("access.html?to=display");
      }catch(error){
        switchingRoom=false;
        $("lockAdminBtn").disabled=$("accountRooms").disabled=false;
        $("leadDeleteRoom").disabled=false;
        $("raStatus").textContent=error.message||"Could not delete room.";
        attachRoomListeners();
      }
    };
    $("leadSettingsForm").onsubmit=e=>{
      e.preventDefault();
      roomRequest("updateRoom",{name:$("currentRoomName").value,roomType:$("currentRoomType").value});
    };
    $("leadRoomForm").onsubmit=e=>{
      e.preventDefault();
      roomRequest("createRoom",{newRoomName:$("leadRoomName").value.trim(),roomType:$("leadRoomType").value});
    };
    $("raAdd").onclick=()=>editRoomUser(null);
    $("raCancel").onclick=()=>{closeEditor();$("raStatus").textContent=""};
    $("raSearch").oninput=drawRoomUsers;
    $("raRole").onchange=showRoomRole;
    $("raReload").onclick=()=>roomRequest("list");
    $("raForm").onsubmit=e=>{
      e.preventDefault();
      const password=$("raPass").disabled?"":$("raPass").value;
      if(!$("raRepeat").disabled&&password!==$("raRepeat").value){
        $("raStatus").textContent="Passwords do not match.";return;
      }
      const rooms=[...$("raRooms").querySelectorAll("input:checked")].map(box=>box.value);
      const selectRooms=!!signedAccount.username && $("raRole").value!=="admin" && (!editingUser || assigning);
      if(selectRooms && !rooms.length){
        $("raStatus").textContent="Select at least one room.";return;
      }
      if(assigning && !confirm("Save room assignments for "+editingUser.username+"?"))return;
      if(!assigning && editingUser&&!confirm("Save changes for "+editingUser.username+" and sign them out of "+ROOM_CODE+"?"))return;
      roomRequest(assigning?"assign":editingUser?"update":"create",{
        ...(selectRooms?{rooms}:{}),
        username:editingUser?.username||$("raName").value,revision:editingUser?.revision||"",
        role:$("raRole").value,rights:roomChecks.filter(c=>c.checked).map(c=>c.value),
        password,disabled:$("raDisable").checked,until:Date.parse($("raUntil").value)||0
      });
    };
    for(const [id,action] of [["raLogout","logout"],["raRemove","remove"]]){
      $(id).onclick=()=>{
        const {username,revision,exclusive}=editingUser;
        const prompt=action==="logout"?"Sign "+username+" out of "+ROOM_CODE+"?":exclusive?
          "Permanently delete "+username+"? This is their only room.":"Remove "+username+" from "+ROOM_CODE+" only?";
        if(confirm(prompt))roomRequest(action,{username,revision});
      };
    }

    function updateAdminUI() {
      const accountTitle=signedAccount?.username?"Store Accounts":"Room Accounts";
      $("dispTabAccounts").textContent=accountTitle;
      accountPanel.querySelector("summary").textContent=accountTitle;
      accountPanel.querySelector("h3").textContent=accountTitle;
      accountPanel.hidden=!isAdminUnlocked()||trusted||!signedAccount||
        (!!signedAccount.username&&signedAccount.role!=="admin");
      if(accountPanel.hidden)clearRoomUsers();
      const unlocked = isAdminUnlocked();

      const controls=allowed("displays");
      $("alertStop").hidden=!unlocked||!controls;
      $("roomAccountDetails").textContent = signedAccount?.username
        ? signedAccount.username + " · " + WaltonCast.roleLabel(signedAccount.role) : "Room Admin";
      $("displayIdentity").hidden=!unlocked;
      $("displayUser").textContent=signedAccount?.username || "Room Admin";
      $("displayRole").textContent=signedAccount?.username ? WaltonCast.roleLabel(signedAccount.role) : "";
      for(const id of ["transport","kioskBtn","remote"])$(id).hidden=!controls;
      for(const id of ["announce","durationSelect","dispTrustedSection"])$(id).closest(".room-section").hidden=!controls;
      if($("dispTabSettings"))$("dispTabSettings").hidden=!controls;
      if($("dispTabAccounts"))$("dispTabAccounts").hidden=accountPanel.hidden;
      if((activeDisplayTab==="settings"&&!controls)||(activeDisplayTab==="accounts"&&accountPanel.hidden))setDisplayTab("live");
      const studio=document.querySelector('.cast-nav a[href^="index"]');
      if(studio)studio.hidden=!allowed("generate");
      if(unlocked && !trusted && allowed("generate")){
        for(const link of document.querySelectorAll('a[href^="index.html"]')){
          link.href="index.html?room="+encodeURIComponent(ROOM_CODE);
        }
      }
      if(!unlocked && !$("roomTools").hidden)closeModal("roomTools");
      $("uploadOpenBtn").hidden = !unlocked||!allowed("edit");
      $("lockAdminBtn").hidden = !unlocked;
      renderGallery();
    }

    /* ---------------- Slideshow Engine ---------------- */
    function clearOutgoing() {
      document.querySelectorAll("#stage .slide-outgoing").forEach(el => {
        try { el.getAnimations?.().forEach(a => a.cancel()); } catch {}
        el.remove();
      });
    }
    function renderStage(animate = false, dir = 1) {
      if(!state.kiosk){

        renderGallery();
        return;
      }
      const generation = ++imageGeneration;
      clearTimeout(imageRetryTimer);
      lastRenderAt = Date.now();
      const count = state.photos.length;


      if (count === 0) {
        lastPlayed="";
        clearOutgoing();
        $("welcomeCard").hidden = false;
        $("slideImg").hidden = true;
        slideCache.clear();
        $("slideImg").removeAttribute("src");
        lastGoodUrl = "";
        $("captionBar").hidden = true;
        $("slideCounter").textContent = "0 / 0";
        $("progressFill").style.width = "0%";
        stopPlaybackTimers();
        return;
      }

      if (state.currentIndex >= count) state.currentIndex = 0;
      if (state.currentIndex < 0) state.currentIndex = count - 1;

      const photo = state.photos[state.currentIndex];
      $("welcomeCard").hidden = true;
      const img = $("slideImg");
      img.hidden = false;

      const freshUrl = slideUrl(photo);
      img.hidden = !lastGoodUrl;
      const fail = () => {
        if (generation !== imageGeneration) return;
        img.classList.remove("fading");
        imageFailures++;
        $("captionBar").hidden = true;
        if (!lastGoodUrl) $("welcomeCard").hidden = false;
        if (state.kiosk || state.playing) {
          clearTimeout(slideTimer);
          clearInterval(progressTimer);
          imageRetryTimer = setTimeout(() => {
            if (generation !== imageGeneration) return;
            if (state.photos.length > 1) state.currentIndex = (state.currentIndex + 1) % state.photos.length;
            renderStage(false);
          }, Math.min(30000, 3000 * Math.max(1, imageFailures)));
        }
      };
      loadSlide(freshUrl).then(pre => {
        if (generation !== imageGeneration) return;
        imageFailures = 0;
        const hadSlide = Boolean(lastGoodUrl && img && !img.hidden && img.getAttribute("src"));
        lastGoodUrl = freshUrl;
        clearOutgoing();
        try { img.getAnimations?.().forEach(a => a.cancel()); } catch {}
        try { pre.getAnimations?.().forEach(a => a.cancel()); } catch {}
        const mode = prefs68.transition || "cut";
        const shouldTrans = Boolean(
          animate && hadSlide && pre !== img && mode !== "cut" &&
          !matchMedia("(prefers-reduced-motion: reduce)").matches &&
          typeof pre.animate === "function"
        );
        // Reuse the loaded node, rather than assigning its URL to another image.
        if (pre !== img) {
          pre.id = "slideImg";
          pre.className = "slide-img";
          pre.alt = "Slideshow display";
          img.removeAttribute("id");
          if (shouldTrans) {
            img.className = "slide-img slide-outgoing";
            img.after(pre);
          } else {
            img.replaceWith(pre);
          }
        }
        pre.hidden = false;
        notePlay(photo,animate);
        if (shouldTrans) {
          const ease = "cubic-bezier(0.22, 1, 0.36, 1)";
          let inAnim, outAnim;
          if (mode === "fade") {
            inAnim = pre.animate(
              [{ opacity: 0, transform: "scale(1.018)" }, { opacity: 1, transform: "scale(1)" }],
              { duration: 720, easing: ease }
            );
            outAnim = img.animate(
              [{ opacity: 1, transform: "scale(1)" }, { opacity: 0, transform: "scale(0.985)" }],
              { duration: 720, easing: ease, fill: "forwards" }
            );
          } else {
            const fromX = dir < 0 ? "-100%" : "100%";
            const outX = dir < 0 ? "28%" : "-28%";
            pre.classList.add("slide-shadow");
            inAnim = pre.animate(
              [{ transform: `translate3d(${fromX},0,0)` }, { transform: "translate3d(0,0,0)" }],
              { duration: 640, easing: ease }
            );
            outAnim = img.animate(
              [{ transform: "translate3d(0,0,0)", opacity: 1 }, { transform: `translate3d(${outX},0,0)`, opacity: 0.32 }],
              { duration: 640, easing: ease, fill: "forwards" }
            );
          }
          const done = () => {
            inAnim.onfinish = inAnim.oncancel = null;
            pre.classList.remove("slide-shadow");
            try { outAnim?.cancel(); } catch {}
            if (img.parentNode && img.id !== "slideImg" && img.classList.contains("slide-outgoing")) img.remove();
          };
          inAnim.onfinish = done;
          inAnim.oncancel = done;
        }
        applyOverlays(Date.now());
        $("welcomeCard").hidden = true;
        pre.classList.remove("fading");
        $("captionBar").hidden = !(state.showCaptions && (photo.caption || photo.fileName));
        resetPlaybackTimers();
        preloadSlides();
      }).catch(fail);

      $("slideCounter").textContent = `${state.currentIndex + 1} / ${count}`;

      if (state.showCaptions && (photo.caption || photo.fileName)) {
        $("captionTitle").textContent = photo.caption || photo.fileName;
        const ts = photo.timestamp ? new Date(photo.replacedAt||photo.timestamp).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
        $("captionSub").textContent = photo.description || [photo.fileName, ts].filter(Boolean).join(" · ");
        $("captionBar").hidden = false;
      } else {
        $("captionBar").hidden = true;
      }

      renderGallery();
      stopPlaybackTimers();
    }

    function stopPlaybackTimers() {
      clearTimeout(slideTimer);
      clearInterval(progressTimer);
    }

    function resetPlaybackTimers() {
      stopPlaybackTimers();
      if(!state.kiosk)return;
      $("playPauseBtn").textContent = state.playing ? "Pause" : "Play";

      if (sleeping || weatherTakeover || !$("alertScreen").hidden || !state.playing || state.photos.length <= 1) {
        $("progressFill").style.width = "0%";
        return;
      }

      const duration=Cast.duration(state.photos[state.currentIndex],state.durationMs);
      slideStartedAt = Date.now();
      $("progressFill").style.width = "0%";

      progressTimer = setInterval(() => {
        const elapsed = Date.now() - slideStartedAt;
        const pct = Math.min(100, (elapsed / duration) * 100);
        $("progressFill").style.width = `${pct}%`;
      }, 150);

      slideTimer = setTimeout(() => {
        state.currentIndex = (state.currentIndex + 1) % state.photos.length;
        renderStage(true);
      }, duration);
    }

    async function persistSlideOrder(orderedPhotos) {
      if (!db || !state.uid || !isAdminUnlocked()) return;
      try {
        const batch = writeBatch(db);
        orderedPhotos.forEach((p, i) => {
          const ref = doc(db, "artifacts", APP_ID, "public", "data", "rooms", ROOM_CODE, "photos", p.id);
          batch.update(ref, {
            order: i,
            uid: state.uid
          });
        });
        await batch.commit();
        showToast("Slide order saved.", "ok");
      } catch (err) {
        console.error("Reorder save failed:", err);
        showToast(`Could not save order (${err.code || "error"}).`, "err");
      }
    }

    let galleryItems=[];
    async function moveSlideOrder(fromIdx,toIdx){
      if(!isAdminUnlocked()||state.kiosk)return;
      if(fromIdx===toIdx||fromIdx<0||toIdx<0||fromIdx>=galleryItems.length||toIdx>=galleryItems.length)return;
      const ordered=galleryItems.slice();
      ordered.splice(toIdx,0,ordered.splice(fromIdx,1)[0]);
      // The room snapshot updates both the gallery and the active-only playback list.
      await persistSlideOrder(ordered);
    }

    let galleryTimer;
    function refreshGalleryStatuses(){
      const now=Date.now();
      for(const badge of $("drawerList").querySelectorAll(".gallery-status")){
        const status=Cast.status(badge.slide,now);
        if(status===badge.dataset.status)continue;
        badge.dataset.status=badge.textContent=status;
        const resume=badge.closest(".gallery-item").querySelector(".resume-slide");
        if(resume)resume.hidden=status!=="Expired";
      }
    }
    const galleryDate=new Intl.DateTimeFormat(undefined,{dateStyle:"medium",timeStyle:"short"});
    function bindGalleryDrag(handle,item,list,from){
      let drag;
      function mark(){
        const {cards,y}=drag;
        let slot=cards.findIndex(row=>{
          const rect=row.getBoundingClientRect();
          return y<rect.top+rect.height/2;
        });
        if(slot<0)slot=cards.length;
        drag.to=slot>from?slot-1:slot;
        if(drag.slot===slot)return;
        drag.slot=slot;
        drag.marked?.classList.remove("drop-above","drop-below");
        drag.marked=cards[slot]||cards[cards.length-1];
        if(drag.to!==from)drag.marked.classList.add(cards[slot]?"drop-above":"drop-below");
      }
      function scroll(){
        if(!drag)return;
        if(!item.isConnected || !list.getClientRects().length){finish(false);return}
        const rect=list.getBoundingClientRect();
        const dy=drag.y<rect.top+52?drag.y-rect.top-52:Math.max(0,drag.y-rect.bottom+52);
        if(dy){
          list.scrollTop+=Math.max(-14,Math.min(14,Math.sign(dy)*Math.ceil(Math.abs(dy)/4)));
          mark();
        }
        drag.frame=requestAnimationFrame(scroll);
      }
      function finish(save){
        if(!drag)return;
        const d=drag;
        drag=null;
        cancelAnimationFrame(d.frame);
        d.marked?.classList.remove("drop-above","drop-below");
        item.classList.remove("dragging");
        if(handle.hasPointerCapture(d.id))handle.releasePointerCapture(d.id);
        if(save && d.moved && item.isConnected && d.items===galleryItems)moveSlideOrder(from,d.to);
      }
      handle.onpointerdown=e=>{
        if(!e.isPrimary||e.button!==0||drag)return;
        e.preventDefault();
        handle.setPointerCapture(e.pointerId);
        drag={id:e.pointerId,start:e.clientY,y:e.clientY,to:from,items:galleryItems,cards:Array.from(list.querySelectorAll(".gallery-item"))};
      };
      handle.onpointermove=e=>{
        if(!drag||drag.id!==e.pointerId)return;
        drag.y=e.clientY;
        if(!drag.moved){
          if(Math.abs(drag.start-drag.y)<5)return;
          drag.moved=true;
          item.classList.add("dragging");
          drag.frame=requestAnimationFrame(scroll);
        }
        mark();
      };
      handle.onpointerup=e=>{if(drag?.id===e.pointerId)finish(true)};
      handle.onpointercancel=handle.onlostpointercapture=e=>{if(drag?.id===e.pointerId)finish(false)};
    }


    function renderGallery() {
      const now=Date.now();
      galleryItems=playlist.filter(slide=>Cast.status(slide,now)!=="Expired");
      $("galleryCount").textContent=$("drawerCount").textContent=String(galleryItems.length);
      if(state.kiosk||!isAdminUnlocked())return;
      if($("galleryDrawer").hidden){
        if($("roomTools").hidden)return;
        $("inlineList").append($("drawerList"));
      }
      drawPreview();
      const list = $("drawerList");
      list.innerHTML = "";
      if (galleryItems.length === 0) {
        list.innerHTML = '<div class="helper-text" style="text-align:center; padding:24px 8px;">No current or scheduled slides.</div>';
        return;
      }

      const canManage = isAdminUnlocked() && allowed("edit");
      if (canManage && galleryItems.length > 1) {
        const hint = document.createElement("div");
        hint.className = "helper-text";
        hint.style.marginBottom = "2px";
        hint.textContent = "Drag a slide’s grip to reorder. Tap a slide to edit or move it.";
        list.append(hint);
      }

      galleryItems.forEach((p, idx) => {
        const item = document.createElement("div");
        item.className = "gallery-item";
        item.dataset.idx = String(idx);

        if (canManage) {
          

          const handle = document.createElement("span");
          handle.className = "drag-handle";
          handle.draggable=false;
          handle.setAttribute("aria-hidden", "true");
          handle.title = "Drag to reorder";
          item.append(handle);

          bindGalleryDrag(handle,item,list,idx);
        }

        const img = document.createElement("img");
        img.className = "gallery-thumb";
        img.src = p.timestamp ? `${p.url}${p.url.includes("?") ? "&" : "?"}ts=${p.timestamp}` : p.url;
        img.loading="lazy";
        const preview = WaltonCast.slidePreviewButton(img, p.caption || p.fileName || "Slide");
        const info=document.createElement("div");
        info.className="gallery-info";
        const badge=document.createElement("span");
        badge.className="gallery-status";
        badge.slide=p;
        badge.dataset.start=String(p.starts||0);
        badge.dataset.end=String(p.ends||0);

        const dates=document.createElement("div");
        dates.className="gallery-dates";
        dates.textContent="Start · "+(p.starts?galleryDate.format(p.starts):"Immediate")+"\nEnd · "+(p.ends?galleryDate.format(p.ends):"No expiration");
        const cap = document.createElement("div");
        cap.className = "gallery-caption";
        cap.textContent = `${idx + 1}. ${p.caption || p.fileName || "Untitled Slide"}`;

        const meta = document.createElement("div");
        meta.className = "gallery-meta";
        meta.textContent = p.fileName || p.id;

        info.append(cap,badge);
        if(p.replacement){
          const note=document.createElement("small");
          note.className="queued-label";
          note.textContent=(p.replacement.pending?"Needs approval · ":"Next · ")+galleryDate.format(p.replacement.at);
          info.append(note);
        }
        const moderate=document.createElement("button");
        moderate.type="button";
        if(p.pending)moderate.className="btn-green";
        moderate.textContent=p.pending?"Approve":"Hold for review";
        moderate.onclick=async()=>{
          if(!confirm(moderate.textContent+" · "+(p.caption||p.fileName||p.id)+"?"))return;
          const ref=doc(db,...roomPath(),"photos",p.id);
          try{
            await runTransaction(db,async tx=>{
              const current=Cast.effective((await tx.get(ref)).data());
              const fields=["url","caption","description","starts","ends","days","from","to","seconds","countdown","timestamp","pending","trashed"];
              if(!current||fields.some(k=>JSON.stringify(current[k])!==JSON.stringify(p[k])))
                throw Error("Slide changed. Review the latest version first.");
              tx.update(ref,{uid:state.uid,pending:!p.pending});
            });
            showToast(p.pending?"Slide approved.":"Slide held for review.","ok");
          }catch(e){showToast(e.message,"err")}
        };
        if(!canManage){
          item.append(preview,info);
          if(allowed("approve"))item.append(moderate);
          if(p.replacement&&(allowed("approve")||allowed("generate")))info.append(queuedControls(p));
          if(allowed("delete")){
            const trash=document.createElement("button");
            trash.textContent="Move to bin";trash.onclick=()=>deletePhoto(p);item.append(trash);
          }
        }

        if (canManage) {
          const actions = document.createElement("div");
          actions.className = "gallery-actions";

          const upBtn = document.createElement("button");
          upBtn.type = "button";
          upBtn.className = "move-btn";
          upBtn.textContent = "▲";
          upBtn.title = "Move up";
          upBtn.disabled = idx === 0;
          upBtn.addEventListener("click", () => moveSlideOrder(idx, idx - 1));

          const downBtn = document.createElement("button");
          downBtn.type = "button";
          downBtn.className = "move-btn";
          downBtn.textContent = "▼";
          downBtn.title = "Move down";
          downBtn.disabled = idx === galleryItems.length - 1;
          downBtn.addEventListener("click", () => moveSlideOrder(idx, idx + 1));

          const del = document.createElement("button");
          del.type = "button";
          del.className = "btn-danger";
          del.textContent = "Move to bin";
          del.title = "Move to recycle bin";
          del.style.padding = "5px 8px";
          del.addEventListener("click", () => deletePhoto(p));

          actions.append(upBtn, downBtn);
          if(allowed("delete"))actions.append(del);
          if(allowed("delete"))actions.append(archiveButton(p));
          if(allowed("approve"))actions.append(moderate);
          const editor=scheduleEditor(p);
          const summary=editor.querySelector("summary");
          summary.replaceChildren(preview,info);
          summary.title="Edit slide & schedule";
          summary.after(meta,dates,actions);
          if(p.replacement)summary.after(queuedControls(p));
          item.append(editor);
        }

        list.append(item);
      });
      refreshGalleryStatuses();
    }

    async function deletePhoto(photo) {
      if (!isAdminUnlocked()) return showToast("Unlock Admin first to delete slides.", "err");
      if(!confirm("Move “"+(photo.caption||photo.fileName||photo.id)+"” to the recycle bin?"))return;
      try {
        await updateDoc(doc(db, "artifacts", APP_ID, "public", "data", "rooms", ROOM_CODE, "photos", photo.id),{trashed:Date.now(),uid:state.uid});
        showToast("Moved to recycle bin.","ok");
      } catch (err) {
        console.error(err);
        showToast(`Delete failed (${err.code || "error"}).`, "err");
      }
    }

    /* ---------------- Kiosk Mode ---------------- */
    async function requestWakeLock() {
      if (!ROOM_CODE || !state.kiosk || document.visibilityState !== "visible" || wakePending || (wakeLock && !wakeLock.released) || !("wakeLock" in navigator)) return;
      wakePending = true;
      try {
        const lock = await navigator.wakeLock.request("screen");
        if (!state.kiosk) { await lock.release(); return; }
        wakeLock = lock;
        lock.addEventListener("release", () => {
          if (wakeLock === lock) wakeLock = null;
          if (state.kiosk) setTimeout(requestWakeLock, 3000);
        });
      } catch {} finally { wakePending = false; }
    }

    function persistKiosk(enabled) {
      const url = new URL(location.href);
      if (enabled) url.searchParams.set("kiosk", "1");
      else url.searchParams.delete("kiosk");
      try { history.replaceState(null, "", url); } catch {}
    }

    function releaseWakeLock() {
      if (wakeLock) {
        wakeLock.release().catch(() => {});
        wakeLock = null;
      }
    }

    function bumpKioskActivity() {
      if (!state.kiosk) return;
      document.body.classList.remove("kiosk-idle");
      clearTimeout(kioskIdleTimer);
      kioskIdleTimer = setTimeout(() => {
        if (state.kiosk) document.body.classList.add("kiosk-idle");
      }, 3000);
    }

    let fullscreenPending = false;
    let fullscreenAttemptAt = 0;

    function hasFullscreen() {
      return Boolean(document.fullscreenElement || document.webkitFullscreenElement || document.msFullscreenElement);
    }

    function fullscreenRequest() {
      const el = document.documentElement;
      return el.requestFullscreen || el.webkitRequestFullscreen || el.msRequestFullscreen;
    }

    function updateFullscreenUI() {
      $("restoreFullscreenBtn").hidden = !state.kiosk || hasFullscreen() || !fullscreenRequest() || document.fullscreenEnabled === false;
    }

    async function goFullscreen(fromGesture = false) {
      if (fromGesture && state.kiosk) Cast.unlockWeatherAudio();
      updateFullscreenUI();
      if (!state.kiosk || hasFullscreen() || fullscreenPending || document.visibilityState !== "visible") return;
      const req = fullscreenRequest();
      if (!req || document.fullscreenEnabled === false) return;
      if (!fromGesture && Date.now() - fullscreenAttemptAt < 3000) return;
      fullscreenAttemptAt = Date.now();
      fullscreenPending = true;
      try {
        await Promise.resolve(req.call(document.documentElement));
        // An explicit kiosk exit must win over an outstanding fullscreen request.
        if (!state.kiosk && hasFullscreen()) leaveFullscreen();
      } catch { /* Browser may require a trusted user gesture. Keep playing. */ }
      finally { fullscreenPending = false; updateFullscreenUI(); }
    }

    function leaveFullscreen() {
      const exit = document.exitFullscreen || document.webkitExitFullscreen || document.msExitFullscreen;
      if (hasFullscreen() && exit) {
        try { Promise.resolve(exit.call(document)).catch(() => {}); } catch {}
      }
    }

    function onFullscreenChange() {
      updateFullscreenUI();
      if (state.kiosk && !hasFullscreen()) requestWakeLock();
    }

    function recoverKioskFocus() {
      if (!state.kiosk || document.visibilityState !== "visible") return;
      requestWakeLock();
      goFullscreen();
    }

    const settingsKey="sm-device-settings:"+ROOM_CODE;
    let unsavedSettings=null;
    function applyKioskSettings(prefs){
      const select=$("durationSelect");
      const ms=Number(prefs.durationMs);
      state.durationMs=[...select.options].some(o=>Number(o.value)===ms)?ms:DEFAULT_DURATION_MS;
      select.value=String(state.durationMs);
      for(const [id,key,initial] of [["autoJumpToggle","autoJump",true],["captionToggle","showCaptions",false]]){
        $(id).checked=state[key]=typeof prefs[key]==="boolean"?prefs[key]:initial;
      }
    }
    function restoreKioskSettings(){
      if(!state.kiosk)applyKioskSettings(unsavedSettings||readLocal(settingsKey)||{});
    }

    function enterKiosk(tryFullscreen = true, offlineStart = false) {
      if (state.kiosk) {
        if (displayAuthorized && state.uid && db && !started) startSignals();
        if (tryFullscreen) goFullscreen(true);
        return;
      }
      if(!offlineStart&&!trusted&&!allowed("displays"))return;
      if (!ROOM_CODE) { openModal("adminGateModal"); return; }
      restoreKioskSettings();
      clearRoomUsers();
      state.kiosk = true;
      stopRoomArchive();
      document.title=ROOM_CODE+" — WaltonCast Display";
      persistKiosk(true);
      state.playing = true;
      $("roomTools").hidden=true;
      document.body.classList.add("kiosk-mode");
      $("exitKioskBtn").hidden = false;
      if (trusted && $("changeRoomBtn")) $("changeRoomBtn").hidden = false;
      closeAllModals();
      closeDrawer();
      requestWakeLock();
      Cast.unlockWeatherAudio();
      bumpKioskActivity();
      startPlayback();
      syncWeatherPolling();
      if (!offlineStart && state.uid && db) startSignals();
      resetPlaybackTimers();
      preloadSlides();
      updateFullscreenUI();
      if (tryFullscreen) goFullscreen(true);
    }

    function exitKiosk() {
      if(trusted)return;
      state.kiosk = false;
      lastPlayed="";sleeping=false;weatherTakeover=false;
      clearOutgoing();
      stopWeatherPolling();
      $("castSleep").hidden=$("castCountdown").hidden=$("weatherScreen").hidden=true;
      restoreKioskSettings();
      stopPlaybackTimers();
      clearTimeout(imageRetryTimer);
      ++imageGeneration;
      ++downloadGeneration;
      signalStops.splice(0).forEach(stop=>stop());
      started=false;
      $("tvLabel").hidden=true;
      slideCache.clear();
      $("alertScreen").hidden=$("kioskTestAlert").hidden=true;
      $("slideImg").hidden=true;
      $("slideImg").removeAttribute("src");
      lastGoodUrl="";
      notice=null;
      persistKiosk(false);
      document.body.classList.remove("kiosk-mode", "kiosk-idle");
      $("exitKioskBtn").hidden = true;
      if ($("changeRoomBtn")) $("changeRoomBtn").hidden = true;
      clearTimeout(kioskIdleTimer);
      releaseWakeLock();
      updateFullscreenUI();
      leaveFullscreen();
      openRoomTools();
    }

    /* ---------------- Modals & Drawer ---------------- */
    function openModal(id) {
      if (id === "adminGateModal") {
        $("gateRoomInput").value = ROOM_CODE;
        $("gateRoomInput").readOnly = Boolean(_paramRoom);
        try {
          $("gateRememberCheck").checked = localStorage.getItem("sm_slideshow_remember") === "1" && localStorage.getItem("sm_room_login_v3") === "1";

        } catch {}
        $("gatePassInput").value = "";
        $("gateError").hidden = true;
      }
      $(id).hidden = false;
    }
    function closeModal(id) {
      if(id==="uploadModal" && !uploadBusy)clearUploadDraft();
      if(id==="roomTools" && !state.kiosk && displayAuthorized)return;
      if(id==="adminGateModal" && !displayAuthorized && !state.kiosk)return;
      $(id).hidden = true;
      if(id==="roomTools"){
        stopMonitoring();
        drawHistory([]);
      }
    }
    function closeAllModals() {
      WaltonCast.closeSlidePreview();
      ["adminGateModal", "uploadModal", "roomTools", "approveTvModal"].forEach(closeModal);
    }
    function openDrawer() {
      if(!isAdminUnlocked()||state.kiosk)return;
      $("drawerBackdrop").hidden = false;
      $("galleryDrawer").append($("drawerList"));
      $("galleryDrawer").hidden = false;
      renderGallery();
      clearInterval(galleryTimer);
      galleryTimer=setInterval(refreshGalleryStatuses,1000);
    }
    function closeDrawer() {
      $("drawerBackdrop").hidden = true;
      $("galleryDrawer").hidden = true;
      clearInterval(galleryTimer);
      $("drawerList").replaceChildren();
      if(!state.kiosk && !$("roomTools").hidden)renderGallery();
    }

    /* ---------------- Direct Admin Upload ---------------- */
    let pendingImages=[],uploadBusy=false;
    function updateQueue(){
      const n=pendingImages.length;
      $("pendingNames").textContent=n?n+" image"+(n===1?"":"s")+" selected":"No images selected";
      $("startUpload").disabled=!n;
      $("startUpload").textContent=n>1?"Upload "+n+" images":"Upload";
      $("scheduleError").hidden=true;
      pendingImages.forEach((item,i)=>{
        item.heading.textContent=(i+1)+". "+item.file.name;
        item.copy.hidden=n<2;
      });
    }
    function discardDraft(item){
      URL.revokeObjectURL(item.preview);
      item.card.remove();
      pendingImages=pendingImages.filter(other=>other!==item);
    }
    function stageImages(list){
      if(uploadBusy)return;
      for(const file of Array.from(list)){
        const card=document.createElement("fieldset");
        card.className="image-plan";
        card.innerHTML='<legend></legend><div class="image-head"><img alt=""><button type="button">Remove</button></div><label>Title<input type="text" class="image-title"></label><label>Description<textarea rows="2" maxlength="500" placeholder="Optional slide description"></textarea></label><div class="upload-times"><label>Start<input type="datetime-local"></label><label>End<input type="datetime-local"></label></div><button type="button" class="copy-times">Apply these times to all</button>';
        const [title,start,end]=card.querySelectorAll("input");
        const item={file,card,title,start,end,description:card.querySelector("textarea"),heading:card.querySelector("legend"),copy:card.querySelector(".copy-times"),preview:URL.createObjectURL(file)};
        item.readOptions=Cast.options(card);
        title.placeholder=file.name.replace(/\.[^.]+$/,"");
        const img=card.querySelector("img");
        img.loading="lazy";
        img.src=item.preview;
        card.querySelector("button").onclick=()=>{discardDraft(item);updateQueue()};
        item.copy.onclick=()=>{
          if(!readPlan(item))return;
          if(pendingImages.some(x=>x!==item&&(x.start.value||x.end.value))&&!confirm("Replace the other images’ start and end times?"))return;
          for(const x of pendingImages){x.start.value=start.value;x.end.value=end.value}
          $("scheduleError").hidden=true;
          showToast("Times applied to all selected images.","ok");
        };
        pendingImages.push(item);
        $("imagePlans").append(card);
      }
      $("fileInput").value="";
      updateQueue();
    }
    function clearUploadDraft(){
      if(uploadBusy)return;
      pendingImages.forEach(discardDraft);
      updateQueue();
    }
    $("clearUpload").onclick=clearUploadDraft;
    $("startUpload").onclick=()=>handleDirectFiles(pendingImages.map(x=>x.file));
    function readPlan(item){
      const {start:a,end:b}=item;
      const starts=a.value?Date.parse(a.value):0,ends=b.value?Date.parse(b.value):0;
      let error="";
      if(!a.validity.valid||!b.validity.valid||!Number.isFinite(starts)||!Number.isFinite(ends))error="Enter valid dates and times.";
      else if(ends && ends<=starts)error="End must be later than Start.";
      else if(ends && ends<=Date.now())error="Choose an end time in the future.";
      if(error){
        $("scheduleError").textContent=item.heading.textContent+" — "+error;
        $("scheduleError").hidden=false;
        const field=a.validity.valid?b:a;
        field.focus();
        field.setCustomValidity(error);
        field.reportValidity();
        field.setCustomValidity("");
        return null;
      }
      let extra;
      try{extra=item.readOptions()}catch(e){$("scheduleError").textContent=e.message;$("scheduleError").hidden=false;return null}
      return {...extra,starts,ends,caption:item.title.value.trim()||item.title.placeholder,description:item.description.value.trim()};
    }
    async function handleDirectFiles(fileList) {
      if (!isAdminUnlocked()) return showToast("Unlock Admin first.", "err");
      const files = Array.from(fileList || []);
      if (!files.length) return;

      if(uploadBusy)return showToast("An upload is already in progress.","err");
      $("scheduleError").hidden=true;
      const plans=pendingImages.map(readPlan);
      if(plans.some(x=>!x))return;
      const uploaded=new Set();
      uploadBusy=true;
      const controls=["fileInput","clearUpload","startUpload"];
      for(const id of controls)$(id).disabled=true;
      pendingImages.forEach(x=>x.card.disabled=true);
      $("uploadProgressWrap").hidden = false;
      const allowedTypes = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
      const baseOrder = playlist.length;
      try {

        for (let i = 0; i < files.length; i++) {
          const file = files[i];
          if (!allowedTypes.has(file.type)) {
            showToast(`Skipped "${file.name}" (JPG, PNG, WebP or GIF only).`, "err");
            continue;
          }
          if (file.size === 0 || file.size >= MAX_FILE_BYTES) {
            showToast(`Skipped "${file.name}" (must be between 1 B and 15 MB).`, "err");
            continue;
          }
  
          const safeName = `${crypto.randomUUID()}_${file.name.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
          const path = `artifacts/${APP_ID}/public/rooms/${ROOM_CODE}/${safeName}`;
          const sRef = storageRef(storage, path);
  
          $("uploadStatusText").textContent = `Uploading ${i + 1}/${files.length}: ${file.name}…`;
          $("uploadProgressBar").style.width = "0%";
  
          let uploadedBlob = false;
          try {
            await new Promise((resolve, reject) => {
              const task = uploadBytesResumable(sRef, file, {
                contentType: file.type,
                customMetadata: {
                  uid: state.uid,
                  source: "admin-upload"
                }
              });
              task.on("state_changed",
                snap => {
                  const pct = Math.round((snap.bytesTransferred / snap.totalBytes) * 100);
                  $("uploadProgressBar").style.width = `${pct}%`;
                },
                reject,
                resolve
              );
            });
            uploadedBlob = true;
  
            const url = await getDownloadURL(sRef);
            await addDoc(collection(db, "artifacts", APP_ID, "public", "data", "rooms", ROOM_CODE, "photos"), {
              url,
              storagePath: path,
              fileName: file.name,
              uid: state.uid,
              pending:reviewRequired,
              source: "admin-upload",
              order: baseOrder + i,
              timestamp: Date.now(),
              ...plans[i],
              createdAt: serverTimestamp()
            });
            uploaded.add(i);
          } catch (err) {
            if (uploadedBlob) deleteObject(sRef).catch(() => {});
            console.error("Upload failed:", err);
            showToast(`Upload failed (${err.code || "error"}).`, "err");
          }
        }
  
      } finally {
        uploadBusy=false;
        pendingImages.forEach(x=>x.card.disabled=false);
        for(const id of controls)$(id).disabled=false;
        $("uploadProgressWrap").hidden=true;
        $("startUpload").disabled=!pendingImages.length;
      }
      if(uploaded.size!==files.length){
        pendingImages.forEach((item,i)=>{if(uploaded.has(i))discardDraft(item)});
        updateQueue();
        $("scheduleError").textContent="Uploaded "+uploaded.size+" of "+files.length+". Check the remaining images and try again.";
        $("scheduleError").hidden=false;
        return;
      }
      clearUploadDraft();
      closeModal("uploadModal");
      showToast(reviewRequired?"Submitted for Master Admin review.":plans.every(x=>x.starts>Date.now())?"Upload complete. Playback scheduled.":"Upload complete!", "ok");
    }

    /* ---------------- Firebase Live Init & Auto-Reconnect ---------------- */
    let firebaseApp = null;
    let photosUnsub = null;
    let sessionUnsub = null;
    let fbRetryTimer = null;
    let fbRetryDelayMs = 3000;
    let fbInitializing = false;

    const playbackKey="wc-playback:"+ROOM_CODE;
    let prefs68=readLocal(playbackKey)||{}, sleeping=false, weatherTakeover=false;
    // NWS recommends waiting at least 30 seconds between alert requests.
    const WEATHER_POLL_MS=30000;
    let weatherAlerts=[], weatherAlert=null, weatherTimer=null, weatherRequest=null, weatherNextAt=0;
    let lastTornadoAlertId="";
    function showPlaybackControls(){
      $("transition").value=prefs68.transition||"cut";
      $("sleepAt").value=prefs68.sleepAt||"";
      $("wakeAt").value=prefs68.wakeAt||"";
      $("weatherZip").value=prefs68.weatherZip||"";
      $("weatherLocNote").textContent=prefs68.weatherZip
        ? `Full-screen NWS Tornado Warnings enabled for ${prefs68.weatherLabel||prefs68.weatherZip} (${prefs68.weatherZip}). Clear the ZIP to turn them off.`
        : "Quiet hours use the TV’s local time. Enter a 5-digit U.S. ZIP for full-screen NWS Tornado Warnings.";
    }
    function stopWeatherPolling(){
      clearTimeout(weatherTimer);
      weatherTimer=null;
      weatherRequest?.abort();
      weatherRequest=null;
      weatherAlerts=[];
      weatherAlert=null;
    }
    function validWeatherCoords(lat,lon){
      return Number.isFinite(lat)&&Number.isFinite(lon)&&(lat!==0||lon!==0)&&lat>=18&&lat<=72&&lon>=-180&&lon<=-64;
    }
    async function refreshWeather(){
      clearTimeout(weatherTimer);
      weatherTimer=null;
      if(!state.kiosk||!navigator.onLine||!prefs68.weatherZip||weatherRequest||
        !validWeatherCoords(prefs68.weatherLat,prefs68.weatherLon))return;
      const delay=weatherNextAt-Date.now();
      if(delay>0){
        weatherTimer=setTimeout(refreshWeather,delay);
        return;
      }
      const request=new AbortController();
      weatherRequest=request;
      weatherNextAt=Date.now()+WEATHER_POLL_MS;
      const timeout=setTimeout(()=>request.abort(),12000);
      try {
        const alerts=await Cast.fetchWeatherAlerts(prefs68.weatherLat,prefs68.weatherLon,request.signal);
        if(weatherRequest!==request)return;
        weatherAlerts=alerts;
        weatherAlert=Cast.pickWeatherAlert(alerts);
        applyOverlays(Date.now());
      } catch(e) {
        if(weatherRequest!==request)return;
        if(e.retryAfterMs)weatherNextAt=Math.max(weatherNextAt,Date.now()+e.retryAfterMs);
        applyOverlays(Date.now());
        console.warn("NWS weather refresh failed",e?.message||e);
      } finally {
        clearTimeout(timeout);
        if(weatherRequest===request){
          weatherRequest=null;
          refreshWeather();
        }
      }
    }
    function syncWeatherPolling(){
      stopWeatherPolling();
      applyOverlays(Date.now());
      refreshWeather();
    }
    $("savePlayback").onclick=async()=>{
      const sleepAt=$("sleepAt").value,wakeAt=$("wakeAt").value;
      if (!!sleepAt!==!!wakeAt || sleepAt && sleepAt===wakeAt)
        return showToast("Set different sleep and wake times, or clear both.","err");
      const zip=$("weatherZip").value.trim();
      let weather={weatherZip:"",weatherLat:0,weatherLon:0,weatherLabel:""};
      if(zip){
        if(zip===prefs68.weatherZip && validWeatherCoords(prefs68.weatherLat,prefs68.weatherLon)){
          weather={weatherZip:prefs68.weatherZip,weatherLat:prefs68.weatherLat,weatherLon:prefs68.weatherLon,weatherLabel:prefs68.weatherLabel||""};
        }else{
          $("savePlayback").disabled=true;
          try{weather=await Cast.lookupZip(zip)}
          catch(e){return showToast(e.message,"err")}
          finally{$("savePlayback").disabled=false}
        }
      }
      if(confirm("Apply transitions, quiet hours, and weather settings to every TV in "+ROOM_CODE+"?"))
        await sendSignal("playback",{sleepAt,wakeAt,transition:$("transition").value,...weather});
    };
    $("testTornadoTone").onclick=async()=>{
      const audio=await Cast.ensureWeatherAudio();
      if(!(audio?.state==="running" && Cast.playTornadoTone()))showToast("Audio unavailable on this device.","err");
    };
    function watchPlayback(){
      return onSnapshot(doc(db,...roomPath(),"broadcast","playback"),snap=>{
        if(snap.metadata?.fromCache&&!snap.exists())return;
        const d=snap.data()||{};
        const {weatherZip,weatherLat,weatherLon}=prefs68;
        prefs68={
          sleepAt:d.sleepAt||"",wakeAt:d.wakeAt||"",transition:d.transition||"cut",
          weatherZip:d.weatherZip||"",weatherLat:Number(d.weatherLat)||0,weatherLon:Number(d.weatherLon)||0,weatherLabel:d.weatherLabel||""
        };
        saveLocal(playbackKey,prefs68);
        showPlaybackControls();
        if(state.kiosk && (weatherZip!==prefs68.weatherZip || weatherLat!==prefs68.weatherLat ||
          weatherLon!==prefs68.weatherLon))syncWeatherPolling();
        updatePlayback();
      },e=>console.warn("Playback settings unavailable",e.code));
    }
    function applyOverlays(now){
      if(weatherAlert && weatherAlert.expires<=now)weatherAlert=Cast.pickWeatherAlert(weatherAlerts,now);
      const wAlert=weatherAlert;
      const wasTakeover=weatherTakeover;
      weatherTakeover=Boolean(state.kiosk && wAlert);
      const announcement=$("alertScreen");
      const alertActive=Boolean(state.kiosk && !weatherTakeover && notice?.message && notice.until>now);
      const announcementEnded=!announcement.hidden && !alertActive;
      announcement.hidden=!alertActive;
      if(alertActive){
        const body=$("alertBody");
        body.style.fontSize=notice.message.length>120?"4.2vmin":"6vmin";
        if(body.textContent!==notice.message)body.textContent=notice.message;
      }
      $("weatherScreen").hidden=!weatherTakeover;
      if(weatherTakeover){
        $("weatherSender").textContent=(wAlert.sender||"National Weather Service")+" · weather.gov";
        const nowClock=new Date(now).toLocaleTimeString([],{hour:"numeric",minute:"2-digit"});
        const mins=Math.max(1,Math.ceil((wAlert.expires-now)/60000));
        const left=mins>=60?`${Math.floor(mins/60)}h ${mins%60}m`:`${mins}m`;
        $("weatherExpires").textContent=`${nowClock} · Expires in ${left} (${new Date(wAlert.expires).toLocaleTimeString([],{hour:"numeric",minute:"2-digit"})})`;
        $("weatherLoc").textContent=(prefs68.weatherLabel?prefs68.weatherLabel+" · ":"")+"Source: National Weather Service (api.weather.gov)";
        $("weatherSeverity").textContent=wAlert.severity||"Severe";
        $("weatherUrgency").hidden=!wAlert.urgency;
        $("weatherUrgency").textContent=wAlert.urgency||"";
        $("weatherArea").textContent=wAlert.area||prefs68.weatherLabel||"";
        $("weatherEvent").textContent=wAlert.event;
        $("weatherHeadline").textContent=wAlert.headline;
        $("weatherDetail").textContent=wAlert.instruction||"Move indoors immediately and follow store severe weather protocols.";
        if(wAlert.actualTornadoWarning && wAlert.id && wAlert.id!==lastTornadoAlertId &&
          Cast.playLiveTornadoTone(wAlert,now))lastTornadoAlertId=wAlert.id;
      }
      const wasSleeping=sleeping;
      sleeping=state.kiosk && !alertActive && !weatherTakeover && Cast.between(Cast.time(new Date(now)),prefs68.sleepAt,prefs68.wakeAt);
      $("castSleep").hidden=!sleeping;
      if(alertActive || weatherTakeover || sleeping)kioskTestUntil=0;
      $("kioskTestAlert").hidden=!state.kiosk || kioskTestUntil<=now;
      if(alertActive || weatherTakeover || sleeping)stopPlaybackTimers();
      else if(state.kiosk && (wasSleeping || wasTakeover))renderStage(false);
      else if(state.kiosk && announcementEnded)resetPlaybackTimers();
      const text=Cast.countdown(state.photos[state.currentIndex]?.countdown,now);
      $("castCountdown").hidden=!(state.kiosk && text && !sleeping && !alertActive && !weatherTakeover && !$("slideImg").hidden);
      $("castCountdown").textContent=text;
    }
    function playStats(){
      const now=new Date();
      const day=[now.getFullYear(),now.getMonth()+1,now.getDate()].join("-");
      const saved=readLocal("wc-plays:"+ROOM_CODE+":"+state.uid);
      return saved?.day===day ? saved : {day,stats:{}};
    }
    let lastPlayed="";
    function notePlay(photo,animate){
      if(!state.kiosk || sleeping || weatherTakeover || !$("alertScreen").hidden || !state.playing)return;
      const key=photo.id+"|"+photo.url;
      if(!animate && key===lastPlayed)return;
      lastPlayed=key;
      const entry=playStats();
      const ids=new Set(playlist.map(p=>p.id));
      entry.stats=Object.fromEntries(Object.entries(entry.stats).filter(([id])=>ids.has(id)).slice(-199));
      entry.stats[photo.id]=(Number(entry.stats[photo.id])||0)+1;
      saveLocal("wc-plays:"+ROOM_CODE+":"+state.uid,entry);
    }
    // Reconstruct only the current kiosk content. Never capture the browser or desktop.
    async function snapshot(){
      const canvas=document.createElement("canvas");
      canvas.width=480;canvas.height=270;
      const ctx=canvas.getContext("2d");
      ctx.fillStyle="#000";ctx.fillRect(0,0,480,270);
      ctx.textAlign="center";ctx.font="bold 18px sans-serif";
      if(!sleeping && !$("alertScreen").hidden){
        ctx.fillStyle="#ad1729";ctx.fillRect(0,0,480,270);ctx.fillStyle="white";
        const text=$("alertBody").textContent;
        (text.match(/[\s\S]{1,42}/g)||[]).forEach((line,i)=>ctx.fillText(line,240,65+i*26,450));
      }else if(!sleeping && !$("slideImg").hidden){
        const url=new URL($("slideImg").src);
        if(url.origin!=="https://firebasestorage.googleapis.com")throw Error("Unsupported source");
        const image=new Image();
        image.crossOrigin="anonymous";image.src=url.href;
        await Promise.race([
          image.decode(),
          new Promise((_,reject)=>setTimeout(()=>reject(Error("Snapshot decode timed out")),10000))
        ]);
        const ratio=Math.min(480/image.naturalWidth,270/image.naturalHeight);
        const w=ratio*image.naturalWidth,h=ratio*image.naturalHeight;
        ctx.drawImage(image,(480-w)/2,(270-h)/2,w,h);
        for(const [id,text,y] of [["castCountdown","castCountdown",190],["captionBar","captionTitle",236]]){
          if($(id).hidden)continue;
          ctx.fillStyle="#001e60df";ctx.fillRect(0,y-20,480,30);
          ctx.fillStyle="white";ctx.fillText($(text).textContent,240,y,460);
        }
      }
      const value=canvas.toDataURL("image/jpeg",0.55);
      if(value.length>110000)throw Error("Image too large");
      return value;
    }
    const playlistKey="sm-playlist:"+ROOM_CODE;
    const noticeKey="sm-notice:"+ROOM_CODE;
    const mediaKey="sm-media:"+ROOM_CODE;
    let pendingPhotos=false;
    let playlist=[], lastList="", notice=null, screenId="", started=false, downloadGeneration=0;
    let kioskTestUntil=0;
    let lastCommand="", readyText="Preparing offline copy", pending=false;
    function readLocal(key){
      try{return JSON.parse(localStorage.getItem(key))}catch{return null}
    }
    function saveLocal(key,value){
      try{localStorage.setItem(key,JSON.stringify(value));return true}catch{return false}
    }
    function updatePlayback(force=false){
      const now=Date.now();
      applyOverlays(now);
      const items=playlist.filter(x=>Cast.status(x,now)==="Active").map(x=>Cast.effective(x,now));
      const signature=JSON.stringify(items.map(x=>[x.id,x.url]));
      if(!force&&signature===lastList)return;
      lastList=signature;
      const current=state.photos[state.currentIndex]?.id;
      if(current&&!items.some(x=>x.id===current)){
        $("slideImg").hidden=true;
        lastGoodUrl="";
      }
      state.photos=items;
      state.currentIndex=Math.max(0,items.findIndex(x=>x.id===current));
      if(!items.length)renderGallery();
      if(!force){renderStage(false);drawRoomHistory();}
    }
    async function downloadSlides(items){
      const run=++downloadGeneration;
      readyText="Preparing offline copy";
      try{
        if(!navigator.serviceWorker)throw Error("Service workers unavailable");
        await Promise.race([navigator.serviceWorker.ready,new Promise((_,fail)=>setTimeout(fail,30000))]);
        const cache=await caches.open(mediaKey);
        const media=items.flatMap(s=>s.replacement&&!s.replacement.pending?[s,{...s,url:s.replacement.url}]:[s]);
        const urls=new Set(media.map(slideUrl).filter(u=>u.startsWith("https://firebasestorage.googleapis.com/")));
        let missing=false;
        for(const url of urls){
          if(run!==downloadGeneration)return;
          if(await cache.match(url))continue;
          try{
            const response=await fetch(url,{mode:"no-cors",credentials:"omit",signal:AbortSignal.timeout?.(20000)});
            if(response.type!=="opaque"&&!response.ok)throw Error();
            // Verify that the actual cached bytes decode before reporting readiness.
            await cache.put(url,response);
            const probe=new Image();
            probe.src=url;
            try{await probe.decode()}catch(e){await cache.delete(url);throw e}
          }catch{missing=true}
        }
        if(run!==downloadGeneration)return;
        for(const req of await cache.keys()){
          if(run!==downloadGeneration)return;
          if(!urls.has(req.url))await cache.delete(req);
        }
        readyText=!missing&&media.every(m=>urls.has(slideUrl(m)))&&navigator.serviceWorker?.controller?"Offline copy ready":"Offline copy incomplete";
      }catch{readyText="Offline copy incomplete"}
    }
    const signalStops=[];
    function startPlayback(){
      if(!ROOM_CODE)return;
      kioskTestUntil=0;
      notice=readLocal(noticeKey);
      if(!state.initialSnapshotDone)playlist=readLocal(playlistKey)||[];
      else if(saveLocal(playlistKey,playlist))downloadSlides(playlist.filter(x=>!x.pending));
      updatePlayback(true);
      renderStage(false);
      const tick=setInterval(updatePlayback,1000);
      signalStops.push(()=>clearInterval(tick));
    }
    function startSignals(){
      if(started)return;
      started=true;
      const path=["artifacts",APP_ID,"public","data","rooms",ROOM_CODE];
      screenId=state.uid;
      $("tvLabel").hidden=false;
      $("tvLabel").textContent=(signedAccount?.label||"").trim()||("TV "+screenId.slice(-6));
      const marker="sm-command:"+ROOM_CODE+":"+screenId;
      lastCommand=readLocal(marker);
      function report(extra={}){
        if(!state.kiosk||!navigator.onLine||pending||!state.uid)return;
        const photo=state.photos[state.currentIndex];
        pending=true;
        setDoc(doc(db,...path,"screens",screenId),{
          seen:serverTimestamp(),version:APP_VERSION,label:String(signedAccount?.label||"").trim().slice(0,40),...playStats(),...extra,
          status:(!$("alertScreen").hidden?"Announcement":weatherTakeover?"Weather warning":sleeping?"Quiet hours":state.playing?"Playing":"Paused")+" · "+readyText,
          slide:String(photo?.caption||photo?.fileName||"No active slides").slice(0,100)
        }).catch(e=>console.warn("TV check-in failed",e.code)).finally(()=>pending=false);
      }
      report();const heartbeat=setInterval(report,60000);
      const retry=setInterval(()=>{
        if(navigator.onLine && readyText==="Offline copy incomplete")downloadSlides(playlist.filter(x=>!x.pending));
      },120000);
      signalStops.push(()=>clearInterval(heartbeat),()=>clearInterval(retry));
      const stopNotice=onSnapshot(doc(db,...path,"broadcast","notice"),snap=>{
        if(snap.metadata.fromCache&&!snap.exists())return;
        notice=snap.data()||null;
        saveLocal(noticeKey,notice);
        updatePlayback();
        report();
      },console.warn);
      const stopCommand=onSnapshot(doc(db,...path,"broadcast","command"),{includeMetadataChanges:true},snap=>{
        if(snap.metadata.fromCache||!snap.exists())return;
        const cmd=snap.data();
        if(cmd.token===lastCommand||!["*",screenId].includes(cmd.target)||Math.abs(Date.now()-cmd.issued)>30000)return;
        lastCommand=cmd.token;
        const remembered=saveLocal(marker,lastCommand);
        if(cmd.action==="snapshot" && cmd.target===screenId){
          snapshot().catch(()=>"").then(preview=>{
            const deliver=()=>{
              if(!state.kiosk||lastCommand!==cmd.token||Date.now()-cmd.issued>25000)return;
              if(pending)return setTimeout(deliver,250);
              report({capture:cmd.token,preview});
            };
            deliver();
          });
          return;
        }
        if(cmd.action==="testAlert" && cmd.target===screenId && state.kiosk){
          const test=$("kioskTestAlert");
          const wasVisible=!test.hidden;
          kioskTestUntil=Date.now()+10000;
          updatePlayback();
          const audioHint=$("kioskTestAudioHint");
          if(!test.hidden && (!wasVisible || !audioHint.hidden)){
            Promise.resolve(Cast.ensureWeatherAudio ? Cast.ensureWeatherAudio() : Cast.unlockWeatherAudio()).then(audio=>{
              if(test.hidden)return;
              audioHint.hidden=audio?.state==="running" && Cast.playTornadoTone();
            });
          }
        }
        if(cmd.action==="reload"&&remembered)return location.reload();
        if(cmd.action==="next")$("nextBtn").click();
        if(cmd.action==="previous")$("prevBtn").click();
        if(["pause","play"].includes(cmd.action)){
          state.playing=cmd.action==="play";
          resetPlaybackTimers();
        }
        report();
      },console.warn);
      signalStops.push(stopNotice,stopCommand,watchPlayback());
    }
    function revise(ref,patch,uid){
      return runTransaction(db,async tx=>{
        const snapshot=await tx.get(ref);
        if(!snapshot.exists())throw new Error("Slide no longer exists.");
        const promoted=Cast.promotion(snapshot.data());
        const {history=[],updatedAt,replacement,...old}={...snapshot.data(),...promoted};
        if(replacement&&patch.url)throw Error("Cancel the queued replacement first.");
        const versions=old.trashed||patch.trashed?Cast.retainedHistory(history):Cast.archive({...old,history},Date.now());
        tx.update(ref,{...promoted,...patch,pending:!!(reviewRequired||old.pending),uid,history:versions,updatedAt:serverTimestamp()});
      });
    }
    let monitors = [], screens = [], screenTimer;
    function roomPath() { return ["artifacts",APP_ID,"public","data","rooms",ROOM_CODE]; }
    Cast.notifications();
    let snapshotRequest=null;
    function requestSnapshot(target){
      const token=crypto.randomUUID();
      snapshotRequest={token,target};
      $("castSnapshot").hidden=true;
      $("snapshotStatus").textContent="Waiting for TV "+target.slice(-6)+"…";
      sendSignal("command",{action:"snapshot",target,token,issued:Date.now()});
      setTimeout(()=>{
        if(snapshotRequest?.token===token){
          $("snapshotStatus").textContent="No response. Check the TV connection and version.";
          snapshotRequest=null;
        }
      },30000);
    }
    function receiveSnapshot(tv){
      if(!snapshotRequest || tv.id!==snapshotRequest.target || tv.capture!==snapshotRequest.token)return;
      snapshotRequest=null;
      const ok=tv.preview?.startsWith("data:image/jpeg;base64,");
      $("snapshotStatus").textContent="TV "+tv.id.slice(-6)+(ok?" · Kiosk preview at "+new Date().toLocaleTimeString():" · Snapshot unavailable");
      if(ok){$("castSnapshot").src=tv.preview;$("castSnapshot").hidden=false}
    }
    function stopMonitoring(){
      snapshotRequest=null;
      $("castSnapshot").hidden=true;
      $("castSnapshot").removeAttribute("src");
      $("snapshotStatus").textContent="";
      $("castAlerts").hidden=true;
      monitors.splice(0).forEach(fn=>fn());
      clearInterval(screenTimer);
      screens=[];
      $("devices").replaceChildren();
      $("noticeState").textContent="";
      $("noticeText").value="";
      if($("pairedTVs"))$("pairedTVs").replaceChildren();
      $("target").replaceChildren(new Option("All TVs in this room","*"));
    }
    let reviewRequired=false;
    function monitor(){
      stopMonitoring();
      function draw(){
        refreshGalleryStatuses();
        const selected=$("target").value;
        $("target").replaceChildren(new Option("All TVs in this room","*"));
        $("devices").replaceChildren();
        const now=Date.now();
        Cast.alerts(ROOM_CODE,playlist,screens);
        const visible=screens.filter(tv=>now-tv.seen.toMillis() < 100000 + 30*60000);
        for(const tv of visible){
          const age=Math.max(0,Math.floor((now-tv.seen.toMillis())/1000));
          const online=age<100;
          const name=(tv.label||"").trim()||("TV "+tv.id.slice(-6));
          const line=document.createElement("div");
          line.className="device";
          const status=document.createElement("strong");
          status.style.color=online?"#08783c":"#a44d08";
          status.textContent=online?"● Online":"○ Offline";
          line.append(status,"  "+name+" · "+tv.status+" · "+tv.slide+" · "+(age<60?age+"s":Math.floor(age/60)+"m")+" ago");
          Cast.health(line,tv,playlist,online&&allowed("displays"),requestSnapshot);
          receiveSnapshot(tv);
          $("devices").append(line);
          $("target").add(new Option(name,tv.id));
        }
        if(!visible.length) $("devices").textContent="Waiting for a display to check in…";
        // A missing target must never silently turn a single-TV command into a broadcast.
        if(selected!=="*"&&!visible.some(tv=>tv.id===selected)){
          const placeholder=new Option("Select a display","");
          placeholder.disabled=true;
          $("target").add(placeholder);
          $("target").value="";
        }else $("target").value=selected;
        drawPreview();
      }
      const error=e=>showToast("Display controls unavailable. Check Firestore rules. "+e.code,"err");
      monitors.push(onSnapshot(collection(db,...roomPath(),"screens"),s=>{
        screens=s.docs.map(d=>({...d.data(),id:d.id})).filter(x=>x.seen?.toMillis).sort((a,b)=>b.seen-a.seen);
        draw();
      },error));
      monitors.push(watchPlayback());
      monitors.push(onSnapshot(doc(db,...roomPath(),"broadcast","policy"),snap=>{
        reviewRequired=!!snap.data()?.review;
        $("reviewNotice").hidden=!reviewRequired;
      },error));
      screenTimer=setInterval(draw,10000);
      let notice;
      function showNotice(){
        $("noticeState").textContent=notice?.until>Date.now()?"Active until "+new Date(notice.until).toLocaleTimeString()+" · "+notice.message:"No active announcement";
      }
      monitors.push(onSnapshot(doc(db,...roomPath(),"broadcast","notice"),s=>{notice=s.data();showNotice()},error));
      if(allowed("displays") && $("tvLink") && $("pairedTVs")){
        const link=new URL("tv/",location.href);
        $("tvLink").href=link.href;
        $("tvLink").textContent=link.href.replace(/\/$/,"");
        monitors.push(onSnapshot(collection(db,...roomPath(),"trustedKiosks"),snap=>{
          const list=$("pairedTVs");
          list.replaceChildren();
          for(const tv of snap.docs){
            const line=document.createElement("div"),renameBtn=document.createElement("button"),btn=document.createElement("button");
            const curLabel=(tv.data().label||"").trim();
            const label=curLabel||("TV "+tv.id.slice(-6));
            line.className="tools";
            renameBtn.type="button";renameBtn.textContent="Rename";
            renameBtn.onclick=async()=>{
              const next=prompt("Enter a name for this TV:",curLabel);
              if(next===null)return;
              try{await httpsCallable(functions,"manageTrustedKiosk")({action:"rename",roomCode:ROOM_CODE,deviceId:tv.id,label:next.trim()});showToast("TV renamed.","ok");}
              catch(e){showToast(e.message,"err")}
            };
            btn.type="button";btn.className="btn-danger";btn.textContent="Revoke";
            btn.onclick=async()=>{
              if(!confirm("Revoke "+label+" in "+ROOM_CODE+"? This TV will need a new code."))return;
              try{await httpsCallable(functions,"manageTrustedKiosk")({action:"revoke",roomCode:ROOM_CODE,deviceId:tv.id})}
              catch(e){showToast(e.message,"err")}
            };
            const end=tv.data().expiresAt;
            line.append(label+" · "+(end>Date.now()?"Valid until "+new Date(end).toLocaleString():"Expired"),renameBtn,btn);
            list.append(line);
          }
          if(!snap.docs.length)list.textContent="No paired TVs.";
        },()=>$("pairedTVs").textContent="Unable to load trusted TVs."));
      }
      const ticker=setInterval(showNotice,1000);
      monitors.push(()=>clearInterval(ticker));
    }
    async function sendSignal(kind,fields){
      const room=ROOM_CODE;
      if(!room || !navigator.onLine || !isAdminUnlocked() || !allowed("displays")) return showToast("Connect and unlock a room first.","err");
      try{
        await setDoc(doc(db,...roomPath(),"broadcast",kind),{...fields,sent:serverTimestamp()});
        showToast("Sent to "+room,"ok");
      }catch(e){showToast("Send failed · "+e.code,"err")}
    }
    function drawPreview(){
      if(state.kiosk || $("roomTools").hidden)return;
      const target=$("target").value;
      const tvs=screens.filter(tv=>Date.now()-tv.seen.toMillis()<100000&&(target==="*"||target===tv.id));
      const photos=state.photos;
      const reported=tvs.length && tvs.every(tv=>tv.slide===tvs[0].slide&&!tv.status.startsWith("Announcement"))?tvs[0].slide:null;
      const matches=photos.filter(x=>String(x.caption||x.fileName||"No active slides").slice(0,100)===reported);
      const current=matches.length===1?matches[0]:null;
      const item=current||photos[0];
      const img=$("roomPreview");
      $("previewHeading").textContent=current?"Now playing":"Slide preview";
      $("previewEmpty").hidden=!!item;img.hidden=!item;
      if(item){
        if(img.getAttribute("src")!==item.url)img.src=item.url;
        img.alt=item.caption||item.fileName||"Active slide";
      }else img.removeAttribute("src");
      $("previewIndex").textContent=(photos.indexOf(item)+1)+" of "+photos.length;
      $("previewTime").textContent=$("durationSelect").selectedOptions[0]?.textContent||"";
      const destination=target==="*"?"All displays":$("target").selectedOptions[0]?.textContent||"Select a display";
      $("screenNote").textContent=destination+" · "+(current?"Last reported slide · "+(item.caption||item.fileName||"Untitled"):!tvs.length?"No connected display":"Showing first active slide");
      const paused=tvs.filter(t=>t.status.startsWith("Paused")).length;
      for(const btn of $("transport").children){
        btn.disabled=!tvs.length;
        btn.hidden=btn.dataset.action==="play"?!paused:btn.dataset.action==="pause"&&paused>0&&paused===tvs.length;
      }
    }
    $("target").addEventListener("change",drawPreview);
    $("durationSelect").addEventListener("change",drawPreview);
    $("transport").onclick=$("remote").onclick=e=>{
      const action=e.target.dataset.action,target=$("target").value;
      if(!action||!target)return;
      if(action==="reload"&&!confirm("Reload the selected displays?"))return;
      if(action==="testAlert"){
        const tv=screens.find(screen=>screen.id===target);
        if(!tv || Date.now()-tv.seen.toMillis()>=100000)
          return showToast("Select one online TV to test.","err");
        const name=$("target").selectedOptions[0].textContent;
        if(!confirm("Show a 10-second test alert and play the kiosk alert tone on "+name+"?"))return;
      }
      sendSignal("command",{target,action,token:crypto.randomUUID(),issued:Date.now()});
    };
    $("announce").onclick=()=>{
      const message=$("noticeText").value.trim();
      if(!message)return $("noticeText").focus();
      if(confirm("Override every display in "+ROOM_CODE+"?"))
        sendSignal("notice",{message,until:Date.now()+Number($("minutes").value)*60000});
    };
    $("clearNotice").onclick=()=>sendSignal("notice",{message:"",until:0});

    function queuedControls(slide){
      const room=ROOM_CODE;
      return Cast.replacementPanel(slide,allowed("edit")||allowed("generate"),allowed("approve"),async approve=>{
        if(room!==ROOM_CODE)return;
        const ref=doc(db,...roomPath(),"photos",slide.id);
        try{
          await runTransaction(db,tx=>Cast.changeQueue(tx,ref,slide,state.uid,approve));
          showToast(approve?"Replacement approved.":"Replacement canceled.","ok");
        }catch(e){showToast(e.message,"err")}
      });
    }
    function scheduleEditor(slide){
      const box=document.createElement("details");
      const start=slide.starts||0,end=slide.ends||0;
      box.innerHTML='<summary>Description &amp; schedule · </summary><label>Description<textarea class="edit-description" rows="2" maxlength="500"></textarea></label><div class="tools"><label>Start <input type="datetime-local"></label><label>End <input type="datetime-local"></label><button type="button">Save details</button></div><small>Local time · Leave blank for no limit</small>';
      const title=document.createElement("input");
      const field=document.createElement("label");
      title.className="edit-description";
      title.value=slide.caption||"";
      field.append("Title",title);
      box.firstChild.after(field);
      const description=box.querySelector("textarea");
      description.value=slide.description||"";
      const [a,b]=box.querySelectorAll("input[type=datetime-local]");
      function local(t){return t?new Date(t-new Date(t).getTimezoneOffset()*60000).toISOString().slice(0,16):""}
      a.value=local(start); b.value=local(end);
      const readOptions=Cast.options(box,slide);
      box.querySelector("button").onclick=()=>{
        const starts=a.value?Date.parse(a.value):0, ends=b.value?Date.parse(b.value):0;
        if(!a.validity.valid||!b.validity.valid||(ends&&starts>=ends))return showToast("Check the start and end times.","err");
        let extra;
        try{extra=readOptions()}catch(e){return showToast(e.message,"err")}
        editSlide(slide,{...extra,starts,ends,description:description.value.trim(),caption:title.value.trim()});
      };
      const resume=document.createElement("button");
      resume.type="button";
      resume.className="resume-slide";
      resume.textContent="Show again";
      resume.hidden=Cast.status(slide)!=="Expired";
      resume.onclick=()=>editSlide(slide,{starts:0,ends:0});
      box.querySelector(".tools").append(resume);
      return box;
    }
    function editSlide(slide,patch){
      const ref=doc(db,...roomPath(),"photos",slide.id);
      return revise(ref,patch,state.uid).then(()=>showToast("Slide updated","ok")).catch(e=>showToast(e.message,"err"));
    }
    const { archiveButton, drawHistory } = WaltonCast.createRecoveryTools({
      getRoom: () => ROOM_CODE,
      getUid: () => state.uid,
      getDb: () => db,
      getStorage: () => storage,
      roomPath,
      fs: { doc, collection, getDocsFromServer, runTransaction, serverTimestamp },
      st: { storageRef, deleteObject },
      showToast,
      canRestore: inBin => allowed("edit") && (!inBin || allowed("delete")),
      canPurge: () => allowed("delete"),
      canArchive: () => allowed("edit") && allowed("delete"),
      changeArchive: (roomCode, slide, restoring) => httpsCallable(functions,"slideArchive")({
        roomCode, slideId:slide.id, action:restoring?"restore":"archive"
      }),
      getPending: data => !!(reviewRequired || data.pending),
      expiredControls(slide,info,actions){
        if(allowed("edit"))info.append(scheduleEditor(slide));
        if(slide.replacement&&(allowed("edit")||allowed("approve")||allowed("generate")))info.append(queuedControls(slide));
        if(allowed("delete")){
          const button=document.createElement("button");
          button.type="button";
          button.textContent="Move to bin";
          button.onclick=()=>deletePhoto(slide);
          actions.append(button);
        }
      }
    });
    let roomSlides=[], roomArchive=[], roomArchiveUnsub=null, expiryTimer,stopQueue=()=>{};
    function stopRoomArchive(){
      roomArchiveUnsub?.();
      roomArchiveUnsub=null;
      roomArchive=[];
    }
    function watchRoomArchive(){
      if(roomArchiveUnsub||state.kiosk||!isAdminUnlocked())return;
      roomArchiveUnsub=onSnapshot(collection(db,...roomPath(),"archivedSlides"),snap=>{
        roomArchive=snap.docs.map(item=>({...item.data(),id:item.id}));
        drawRoomHistory();
      },error=>{
        stopRoomArchive();
        showToast(error.message||"Could not load archived slides.","err");
      });
    }
    function projectSlides(raw){
      stopQueue();
      const now=Date.now();
      roomSlides=raw.map(x=>Cast.effective(x,now));
      playlist=roomSlides.filter(x=>!x.trashed).map(({history,...x})=>x);
      stopQueue=Cast.watchSlideChanges(roomSlides,()=>{
        if(closing)return;
        projectSlides(roomSlides);
        updatePlayback(false);
        if(!state.kiosk)renderGallery();
        drawRoomHistory();
      },now);
    }
    function drawRoomHistory(){
      if($("roomTools").hidden||!isAdminUnlocked())return;
      drawHistory(roomSlides,roomArchive);
    }
    function openRoomTools(){
      if(!isAdminUnlocked())return;
      document.title=ROOM_CODE+" — WaltonCast Display";
      $("toolsRoom").textContent=ROOM_CODE;
      openModal("roomTools");
      if(activeDisplayTab==="history")watchRoomArchive();
      monitor();
      drawRoomHistory();renderGallery();
    }
    const narrow=matchMedia("(max-width:850px)");
    if(narrow.matches){
      for(const panel of document.querySelectorAll(".dash-side details"))panel.open=false;
    }
    $("alertStop").onclick=()=>sendSignal("notice",{until:0,message:""});
    let switchingRoom=false;
    let displayAuthorized=false, validUntil=0, closing=false;
    let renewAt=Infinity, retryRenewAt=0, renewing=false;
    async function renewTV(){
      if(!trusted || !displayAuthorized || closing || renewing || !navigator.onLine ||
          Date.now()<Math.max(renewAt,retryRenewAt))return;
      renewing=true;
      retryRenewAt=Date.now()+15*60000;
      try{
        await httpsCallable(functions,"manageTrustedKiosk")({action:"renew",roomCode:ROOM_CODE});
      }catch(e){
        if(e.code==="functions/permission-denied")lockDisplay();
      }finally{renewing=false}
    }
    function lockDisplay(){
      WaltonCast.closeSlidePreview();
      stopRoomArchive();
      clearRoomUsers();
      document.body.classList.add("room-locked");
      state.adminUnlocked=false;
      if(!displayAuthorized && state.kiosk && !closing){
        state.kiosk=false;
        lastPlayed="";sleeping=false;weatherTakeover=false;kioskTestUntil=0;notice=null;
        stopWeatherPolling();
        clearOutgoing();
        $("castSleep").hidden=$("castCountdown").hidden=$("weatherScreen").hidden=$("kioskTestAlert").hidden=$("alertScreen").hidden=true;
        stopPlaybackTimers();
        clearTimeout(imageRetryTimer);
        clearTimeout(kioskIdleTimer);
        ++imageGeneration;
        ++downloadGeneration;
        signalStops.splice(0).forEach(stop=>stop());
        started=false;
        persistKiosk(false);
        releaseWakeLock();
        document.body.classList.remove("kiosk-mode","kiosk-idle");
        $("exitKioskBtn").hidden=true;
        if($("changeRoomBtn"))$("changeRoomBtn").hidden=true;
        $("slideImg").removeAttribute("src");
        lastGoodUrl="";
        leaveFullscreen();
        if(trusted && !tvAssignUnsub)watchTvAssignment();
        openModal("adminGateModal");
        return;
      }
      if(!displayAuthorized || closing)return;
      closing=true;
      // The session listener can see revocation before lockRoom returns.
      if(loggingOut)forgetDisplayLogin();
      displayAuthorized=false;
      clearTimeout(expiryTimer);
      listenerGeneration++;
      photosUnsub?.();
      sessionUnsub?.();
      location.reload();
    }
    function checkExpiry(){
      clearTimeout(expiryTimer);
      const left=validUntil-Date.now();
      if(left<=0){lockDisplay();return;}
      expiryTimer=setTimeout(checkExpiry,Math.min(left,86400000));
    }
    function refreshRoomSelector(){
        if(!signedAccount?.username)return;
        WaltonCast.roomSelector({
          room:ROOM_CODE,username:signedAccount.username,call:httpsCallable(functions,"accountRooms"),
          commit:code=>commitLogin(code,rememberedLogin()),notify:msg=>showToast(msg,"err"),
          busy:()=>{
            if(uploadBusy)showToast("Wait for the upload to finish.","err");
            return uploadBusy || loggingOut;
          },
          switching:value=>{
            switchingRoom=value;
            $("lockAdminBtn").disabled=value;
            if(!value)attachRoomListeners();
          }
        });
    }
    function attachRoomListeners(){
      if(closing || !ROOM_CODE || !state.uid || !db)return;
      if(displayAuthorized && Date.now()>=validUntil){lockDisplay();return;}
      sessionUnsub?.();
      const generation=++listenerGeneration;
      const ref=doc(db,"artifacts",APP_ID,"public","data","rooms",ROOM_CODE,trusted?"trustedKiosks":"adminSessions",state.uid);
      sessionUnsub=onSnapshot(ref,{includeMetadataChanges:true},snap=>{
        if(switchingRoom || closing || generation!==listenerGeneration || snap.metadata.fromCache || snap.metadata.hasPendingWrites)return;
        const end=snap.exists()?snap.data().expiresAt:0;
        if(!Number.isFinite(end)||end<=Date.now()||auth.currentUser?.uid!==state.uid){
          if(trusted)$("tvMessage").textContent="Scan this QR code with a Room Admin phone to name and activate this TV.";
          sessionStart.finish();
          lockDisplay();return;
        }
        if(trusted)renewAt=snap.data().renewAt;
        validUntil=end;
        checkExpiry();
        signedAccount=snap.data();
        if(trusted && $("tvLabel") && state.uid){
          $("tvLabel").textContent=(signedAccount?.label||"").trim()||("TV "+state.uid.slice(-6));
        }
        state.roomExists=true;state.adminUnlocked=!trusted;
        const first=!displayAuthorized;
        displayAuthorized=true;
        if(trusted && tvAssignUnsub){tvAssignUnsub();tvAssignUnsub=null;}
        if(first && !trusted)refreshRoomSelector();
        closeModal("adminGateModal");
        $("gatePassInput").value="";
        updateAdminUI();
        if(!trusted && pendingApproveTv && allowed("displays")) openApproveTvModal();
        document.body.classList.remove("room-locked");
        sessionStart.finish();
        if(first){
          if(state.kiosk)startSignals();
          else if(trusted || (allowed("displays") && new URLSearchParams(location.search).get("kiosk")==="1"))enterKiosk(false);
          else openRoomTools();
        }
        if(trusted)renewTV();
        if(first || photoGeneration!==generation)startPhotos(generation);
      },err=>{
        if(generation!==listenerGeneration)return;
        if(trusted)$("tvMessage").textContent="Could not verify this TV. Check the room link or request a new code.";
        if(err.code==="permission-denied")sessionStart.finish();
        else sessionStart.problem();
        lockDisplay();
        if(!closing && err.code!=="permission-denied")scheduleFirebaseReconnect();
      });
    }
    let photoGeneration=0;
    function startPhotos(generation){
      photoGeneration=generation;
      photosUnsub?.();
      setConn("Syncing slides…","warn");
      // Listen to photos in active room
      const photosCol = collection(db, "artifacts", APP_ID, "public", "data", "rooms", ROOM_CODE, "photos");
      photosUnsub = onSnapshot(photosCol, { includeMetadataChanges: true }, snap => {
        if (generation !== listenerGeneration) return;
        fbRetryDelayMs = 3000;
        if (!snap.metadata.fromCache) { lastServerSync = Date.now(); probeFailures = 0; }
        if (snap.metadata && snap.metadata.fromCache && !navigator.onLine) {
          setConn("Offline (Cached)", "warn");
        } else {
          setConn("Live Sync", "live");
        }

        if (snap.metadata.fromCache) return;
        if (snap.metadata.hasPendingWrites) { pendingPhotos=true; return; }
        if (state.initialSnapshotDone && !snap.docChanges().length && !snap.metadata.hasPendingWrites && !pendingPhotos) return;
        pendingPhotos=false;
        const items = [];
        snap.forEach(d => {
          const data = d.data();
          if (data && data.url) items.push({ ...data, id: d.id });
        });

        // Sort by explicit order ascending, falling back to timestamp ascending
        items.sort((a, b) => {
          const ao = typeof a.order === "number" ? a.order : Number.MAX_SAFE_INTEGER;
          const bo = typeof b.order === "number" ? b.order : Number.MAX_SAFE_INTEGER;
          if (ao !== bo) return ao - bo;
          return (a.timestamp || 0) - (b.timestamp || 0);
        });

        // Detect newly added or overwritten slide (by timestamp OR URL change)
        let changedId = null;
        if (state.initialSnapshotDone) {
          for (const item of items) {
            const sig = `${item.timestamp || 0}|${item.url}`;
            const prevSig = state.knownSignatures.get(item.id);
            if (prevSig === undefined || prevSig !== sig) {
              changedId = item.id;
            }
          }
        }

        state.knownSignatures.clear();
        items.forEach(it => state.knownSignatures.set(it.id, `${it.timestamp || 0}|${it.url}`));
        projectSlides(items);
        drawRoomHistory();
        if(state.kiosk&&!snap.metadata.fromCache&&!snap.metadata.hasPendingWrites){
          if(saveLocal(playlistKey,playlist))downloadSlides(playlist.filter(x=>!x.pending));
          else readyText="Local storage full";
        }
        updatePlayback(true);
        state.initialSnapshotDone = true;

        if (changedId && state.autoJump) {
          const idx = state.photos.findIndex(it => it.id === changedId);
          if (idx !== -1) state.currentIndex = idx;
        }

        const activeId = state.photos[state.currentIndex]?.id;
        const shouldAnimate = Boolean(changedId && (state.autoJump || activeId === changedId));
        renderStage(shouldAnimate);
      }, err => {
        if (generation !== listenerGeneration) return;
        console.error("photos listener error:", err);
        setConn(`Reconnecting (${err.code || "net"})…`, "warn");
        scheduleFirebaseReconnect();
      });
    }

    function scheduleFirebaseReconnect() {
      clearTimeout(fbRetryTimer);
      fbRetryTimer = setTimeout(() => {
        if (!state.uid) initFirebase();
        else attachRoomListeners();
      }, fbRetryDelayMs);
      fbRetryDelayMs = Math.min(30000, Math.round(fbRetryDelayMs * 1.6));
    }

    async function initFirebase() {
      if (fbInitializing) return;
      fbInitializing = true;
      clearTimeout(fbRetryTimer);
      try {
        if (!firebaseApp) {
          if(trusted){
            firebaseApp=initializeApp(FIREBASE_CONFIG,"trusted-tv-v1");
            auth=initializeAuth(firebaseApp,{persistence:browserLocalPersistence});
          }else ({app:firebaseApp,auth}=roomClient(rememberedLogin()));
          db = getFirestore(firebaseApp);
          storage = getStorage(firebaseApp);
          functions = getFunctions(firebaseApp);
        }

        await auth.authStateReady();
        if (!auth.currentUser) {
          setConn("Signing in…", "warn");
          const authTimeout = new Promise((_, reject) =>
            setTimeout(() => reject(Object.assign(new Error("Firebase sign-in timed out."), { code: "auth/timeout" })), 12000)
          );
          const cred = await Promise.race([signInAnonymously(auth), authTimeout]);
          state.uid = cred.user.uid;
        } else {
          state.uid = auth.currentUser.uid;
        }

        if(trusted){
          renderTvSetupQr();
          watchTvAssignment();
          $("tvMessage").textContent="Scan this QR code with a Room Admin phone to name and activate this TV.";
        }
        if (!ROOM_CODE) { setConn("Enter Room Code", "warn"); return; }
        attachRoomListeners();
      } catch (err) {
        if(trusted)$("tvMessage").textContent="Waiting for a connection. Retrying automatically…";
        sessionStart.problem();
        console.error("Firebase init failed:", err);
        const detail = [err.code, err.message].filter(Boolean).join(": ") || "Unknown error";
        setConn(`Reconnecting (${err.code || "net"})…`, "err");
        showToast(`Connection interrupted — retrying (${detail})`, "err");
        scheduleFirebaseReconnect();
      } finally {
        fbInitializing = false;
      }
    }

    /* ---------------- Wire UI Events ---------------- */
    function finishRoomLogin(targetRoom) {
      const clean = normalizeRoomCode(targetRoom);
      if (!clean || clean.length < 2) {
        return showToast("Room code must be at least 2 characters.", "err");
      }
      const params = new URLSearchParams(location.search);
      params.set("room", clean);
      params.delete("auth");
      location.href = `${location.pathname}?${params.toString()}`;
    }

    const PENDING_APPROVE_TV_KEY="wc_pending_approve_tv";
    let pendingApproveTv="", tvAssignUnsub=null;
    function setPendingApproveTv(id){
      pendingApproveTv=id||"";
      try{
        if(pendingApproveTv)sessionStorage.setItem(PENDING_APPROVE_TV_KEY,pendingApproveTv);
        else sessionStorage.removeItem(PENDING_APPROVE_TV_KEY);
      }catch{}
    }
    function renderTvSetupQr(){
      if(!trusted || !state.uid || !$("tvSetupQr"))return;
      const url=new URL("display.html",location.href);
      url.searchParams.set("approveTv",state.uid);
      try{$("tvSetupQr").innerHTML=WaltonCast.qrSvg(url.href);}catch{}
      if($("tvDeviceTag"))$("tvDeviceTag").textContent="Device ID: TV "+state.uid.slice(-6)+(ROOM_CODE?" · Last room "+ROOM_CODE:"");
    }
    function watchTvAssignment(){
      if(!trusted || !state.uid || !db || displayAuthorized)return;
      tvAssignUnsub?.();
      tvAssignUnsub=onSnapshot(doc(db,"artifacts",APP_ID,"public","data","trustedAssignments",state.uid),snap=>{
        if(displayAuthorized || !snap.exists())return;
        const d=snap.data()||{};
        if(!d.roomCode || !(d.expiresAt>Date.now()))return;
        const assigned=normalizeRoomCode(d.roomCode);
        if(!assigned)return;
        try{localStorage.setItem(TRUSTED_ROOM_KEY,assigned);}catch{}
        if(assigned!==ROOM_CODE){
          const next=new URL(location.pathname,location.origin);
          next.searchParams.set("trusted","1");
          location.href=next.href;
        }else if(!displayAuthorized){
          attachRoomListeners();
        }
      },()=>{});
    }
    let masterApp=null, masterApproveFns=null, approveViaMaster=false;
    async function loadMasterRooms(){
      try{
        if(!masterApp)masterApp=initializeApp(FIREBASE_CONFIG);
        const mAuth=getAuth(masterApp);
        await mAuth.authStateReady();
        if(!mAuth.currentUser)return null;
        const fns=getFunctions(masterApp);
        const {data}=await httpsCallable(fns,"listRooms")();
        if(!Array.isArray(data?.rooms)||!data.rooms.length)return null;
        masterApproveFns=fns;
        return data.rooms
          .map(r=>({code:r.id,name:(r.name||r.id).trim()||r.id}))
          .sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true,sensitivity:"base"}));
      }catch{return null;}
    }
    function populateApproveTvRooms(rooms,preferred){
      const sel=$("approveTvRoom");
      if(!sel||!rooms.length)return;
      const prev=preferred||sel.value||ROOM_CODE;
      sel.replaceChildren();
      rooms.forEach(({code,name})=>{
        const o=document.createElement("option");
        o.value=code;
        o.textContent=name||code;
        sel.append(o);
      });
      if(rooms.some(r=>r.code===prev))sel.value=prev;
    }
    function openApproveTvModal(masterRooms=null){
      if(!pendingApproveTv || !$("approveTvModal"))return;
      approveViaMaster=Boolean(Array.isArray(masterRooms) && masterRooms.length);
      if(approveViaMaster){
        populateApproveTvRooms(masterRooms,ROOM_CODE);
      }else{
        populateApproveTvRooms(ROOM_CODE ? [{code:ROOM_CODE,name:ROOM_CODE}] : [],ROOM_CODE);
        loadMasterRooms().then(rooms=>{
          if(rooms){
            approveViaMaster=true;
            populateApproveTvRooms(rooms,ROOM_CODE);
            return;
          }
          if(signedAccount?.username){
            httpsCallable(functions,"accountRooms")({roomCode:ROOM_CODE}).then(({data})=>{
              if(!Array.isArray(data?.rooms)||!data.rooms.length)return;
              const items=data.rooms
                .map(code=>({code,name:(data.roomNames?.[code]||code).trim()||code}))
                .sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true,sensitivity:"base"}));
              populateApproveTvRooms(items,ROOM_CODE);
            }).catch(()=>{});
          }
        });
      }
      $("approveTvDesc").textContent=`Approving TV ${pendingApproveTv.slice(-6)}. Choose the room and give it a friendly name so you can recognize it in Live Displays.`;
      $("approveTvName").value="";
      $("approveTvErr").hidden=true;
      openModal("approveTvModal");
      setTimeout(()=>$("approveTvName")?.focus(),50);
    }
    function initUI() {
      if(trusted){
        $("pairTV").hidden=false;
        $("pairTV").onsubmit=e=>e.preventDefault();
        if($("changeRoomBtn")){
          $("changeRoomBtn").addEventListener("click",async()=>{
            if(!confirm("Switch this TV to a different room? You will need an Admin to approve it for the new room."))return;
            try{localStorage.removeItem(TRUSTED_ROOM_KEY);}catch{}
            try{tvAssignUnsub?.();tvAssignUnsub=null;}catch{}
            try{if(auth?.currentUser)await auth.signOut();}catch{}
            const next=new URL(location.pathname,location.origin);
            next.searchParams.set("trusted","1");
            location.href=next.href;
          });
        }
      } else {
        const approveTv=_initParams.get("approveTv");
        if(approveTv && /^[A-Za-z0-9_-]{4,128}$/.test(approveTv)){
          setPendingApproveTv(approveTv);
          const cleanUrl=new URL(location.href);
          cleanUrl.searchParams.delete("approveTv");
          try{history.replaceState(history.state,"",cleanUrl.href);}catch{}
        } else {
          try{
            const saved=sessionStorage.getItem(PENDING_APPROVE_TV_KEY)||"";
            if(/^[A-Za-z0-9_-]{4,128}$/.test(saved))pendingApproveTv=saved;
          }catch{}
        }
        if(pendingApproveTv){
          loadMasterRooms().then(rooms=>{
            if(rooms && pendingApproveTv && !$("approveTvModal")?.classList.contains("open")){
              openApproveTvModal(rooms);
            }
          });
        }
        $("approveTvModal")?.querySelector('[data-close-modal="approveTvModal"]')?.addEventListener("click",()=>setPendingApproveTv(""));
        if($("approveTvForm")){
          $("approveTvForm").addEventListener("submit",async e=>{
            e.preventDefault();
            const sel=$("approveTvRoom");
            const targetRoom=normalizeRoomCode(sel?.value || ROOM_CODE);
            const targetLabel=sel?.selectedOptions?.[0]?.textContent || targetRoom;
            if(!pendingApproveTv || !targetRoom)return;
            const label=$("approveTvName").value.trim();
            if(!label){$("approveTvName").focus();return;}
            $("approveTvSubmit").disabled=true;
            $("approveTvErr").hidden=true;
            let switched=false;
            try{
              if(approveViaMaster && masterApproveFns){
                await httpsCallable(masterApproveFns,"manageTrustedKiosk")({action:"approve",roomCode:targetRoom,deviceId:pendingApproveTv,label});
              }else{
                if(targetRoom!==ROOM_CODE){
                  switchingRoom=true;
                  await httpsCallable(functions,"accountRooms")({roomCode:ROOM_CODE,target:targetRoom});
                  switched=true;
                }
                await httpsCallable(functions,"manageTrustedKiosk")({action:"approve",roomCode:targetRoom,deviceId:pendingApproveTv,label});
              }
              setPendingApproveTv("");
              closeModal("approveTvModal");
              showToast(`Approved "${label}" for ${targetLabel}!`,"ok");
              if(switched){
                commitLogin(targetRoom,rememberedLogin());
                finishRoomLogin(targetRoom);
              }
            }catch(err){
              if(switched){
                commitLogin(targetRoom,rememberedLogin());
                finishRoomLogin(targetRoom);
                return;
              }
              switchingRoom=false;
              $("approveTvErr").textContent=err.message||"Could not approve this TV.";
              $("approveTvErr").hidden=false;
            }finally{$("approveTvSubmit").disabled=false}
          });
        }
      }
      restoreKioskSettings();
      window.addEventListener("pageshow",restoreKioskSettings);
      window.addEventListener("storage",event=>{
        if(event.key===settingsKey && !state.kiosk)restoreKioskSettings();
      });
      document.querySelector(".controlbar").addEventListener("change",()=>{
        if(!ROOM_CODE || state.kiosk)return;
        const prefs={
          durationMs:Number($("durationSelect").value),
          autoJump:$("autoJumpToggle").checked,
          showCaptions:$("captionToggle").checked
        };
        applyKioskSettings(prefs);
        unsavedSettings=saveLocal(settingsKey,prefs)?null:prefs;
        $("settingsStatus").textContent=unsavedSettings
          ?"Browser storage unavailable. Changes apply only in this tab."
          :"Saved for this room on this device.";
      });
      document.title = ROOM_CODE ? `${ROOM_CODE} — WaltonCast Display` : "WaltonCast Display";
      ["welcomeRoomLabel", "drawerRoomLabel", "gateRoomLabel", "uploadRoomLabel"].forEach(id => {
        const el = $(id);
        if (el) el.textContent = ROOM_CODE || "Not selected";
      });


      // Normalize URL to active room and remove one-time ?auth= token
      const params = new URLSearchParams(location.search);

      if (!trusted && ROOM_CODE && params.get("room") !== ROOM_CODE) {
        params.set("room", ROOM_CODE);
        history.replaceState(null, "", `${location.pathname}?${params.toString()}`);
      }

      renderAllQrCodes();

      // Playback controls
      $("prevBtn").addEventListener("click", () => {
        if (!state.photos.length) return;
        state.currentIndex = (state.currentIndex - 1 + state.photos.length) % state.photos.length;
        renderStage(true, -1);
      });
      $("nextBtn").addEventListener("click", () => {
        if (!state.photos.length) return;
        state.currentIndex = (state.currentIndex + 1) % state.photos.length;
        renderStage(true);
      });
      $("playPauseBtn").addEventListener("click", () => {
        state.playing = !state.playing;
        resetPlaybackTimers();
      });

      // Kiosk triggers
      $("kioskBtn").addEventListener("click", () => enterKiosk(true));
      $("welcomeKioskBtn").addEventListener("click", () => enterKiosk(true));
      $("exitKioskBtn").addEventListener("click", exitKiosk);
      $("restoreFullscreenBtn").addEventListener("click", () => goFullscreen(true));
      $("stage").addEventListener("click", e => {
        if (state.kiosk && !e.target.closest("button, a, input, select, textarea")) goFullscreen(true);
      });
      ["fullscreenchange", "webkitfullscreenchange", "MSFullscreenChange", "fullscreenerror", "webkitfullscreenerror"].forEach(evt => {
        document.addEventListener(evt, onFullscreenChange);
      });
      window.addEventListener("focus", recoverKioskFocus);
      window.addEventListener("pageshow", recoverKioskFocus);
      ["mousemove", "mousedown", "touchstart", "keydown"].forEach(evt => {
        document.addEventListener(evt, bumpKioskActivity, { passive: true });
      });
      document.addEventListener("keydown", e => {
        if (e.key === "Escape") {
          if (state.kiosk) exitKiosk();
          else { closeAllModals(); closeDrawer(); }
        } else if (state.kiosk && !e.repeat && !e.ctrlKey && !e.altKey && !e.metaKey && !e.target.closest?.("input, textarea, select, button, a")) {
          goFullscreen(true);
        }
      });
      document.addEventListener("visibilitychange", () => {
        recoverKioskFocus();
      });

      // Drawer
      $("galleryBtn").addEventListener("click", openDrawer);
      $("closeDrawerBtn").addEventListener("click", closeDrawer);
      $("drawerBackdrop").addEventListener("click", closeDrawer);

      // Modal close buttons
      document.querySelectorAll("[data-close-modal]").forEach(btn => {
        btn.addEventListener("click", () => closeModal(btn.dataset.closeModal));
      });

      // Admin buttons

      $("welcomeAdminBtn").addEventListener("click", () => {
        if (isAdminUnlocked()&&allowed("edit")) openModal("uploadModal");
        else openModal("adminGateModal");
      });
      $("uploadOpenBtn").addEventListener("click", () => openModal("uploadModal"));

      $("lockAdminBtn").addEventListener("click", async () => {
        if(await clearAdminSession()===false)return;
        showToast("Logged out.");
      });

      // Same room credentials and server-side unlock flow as WaltonCast Studio.
      try { $("gateRememberCheck").checked = localStorage.getItem("sm_slideshow_remember") === "1" && localStorage.getItem("sm_room_login_v3") === "1"; } catch {}
      $("gateTogglePass").addEventListener("click", () => {
        const input = $("gatePassInput");
        input.type = input.type === "password" ? "text" : "password";
        $("gateTogglePass").textContent = input.type === "password" ? "Show" : "Hide";
      });
      $("gateRoomInput").addEventListener("input", e => {
        e.target.value = normalizeRoomCode(e.target.value);
      });
      window.addEventListener("storage", e => {
        if (["sm_slideshow_remember", "sm_slideshow_room", "sm_room_login_v3"].includes(e.key)) {
          try {
            if(!trusted && e.key==="sm_room_login_v3" && firebaseApp && (firebaseApp.name==="room-remember-v3")!==rememberedLogin()){location.reload();return;}
            $("gateRememberCheck").checked = localStorage.getItem("sm_slideshow_remember") === "1" && localStorage.getItem("sm_room_login_v3") === "1";
          } catch {}
        }
      });
      $("personalLogin").onclick=()=>{$("personalLogin").href="access.html?to=display&room="+encodeURIComponent($("gateRoomInput").value)};
      $("adminGateForm").addEventListener("submit", async e => {
        e.preventDefault();
        if(trusted)return;
        const errEl = $("gateError");
        errEl.hidden = true;
        const room = _paramRoom || normalizeRoomCode($("gateRoomInput").value);
        $("gateRoomInput").value=room;
        const pass = $("gatePassInput").value.trim();
        const submitBtn = $("gateSubmitBtn");
        if (!room || !pass) { errEl.textContent = "Enter your Room Code and Admin Password."; errEl.hidden = false; return; }
        submitBtn.disabled = true;
        submitBtn.textContent = "Connecting...";
        try {
          if (!navigator.onLine) throw new Error("Connect to the internet to verify your room.");
          if (!functions || !state.uid) throw new Error("Still connecting to Firebase. Try again.");
          $("gateRememberCheck").disabled=true;
          const remember=$("gateRememberCheck").checked;
          const res=await signIntoRoom(room,pass,remember);
          if (!res.data?.ok) throw new Error("Could not connect. Check your Room Code and Admin Password.");
          $("gatePassInput").value = "";
          broadcastRoomAuth(room, true);
          if(room!==ROOM_CODE || auth!==roomClient(remember).auth){finishRoomLogin(room);return;}
          if(!displayAuthorized)attachRoomListeners();
        } catch (err) {
          const code = err.code || "";
          const raw = err.message || "";
          errEl.textContent = code.includes("not-found") || raw.includes("No Room Available") ? "Incorrect room code or password." :
            code.includes("permission-denied") || raw.includes("Incorrect Admin Password") ? "Incorrect room code or password." :
            code.includes("resource-exhausted") ? (raw || "Too many failed attempts. Try again later.") :
            code ? `Connection error (${code}).` : raw || "Could not connect.";
          errEl.hidden = false;
        } finally {
          $("gateRememberCheck").disabled=false;
          submitBtn.disabled = false;
          submitBtn.textContent = "Sign in";
        }
      });

      // Dropzone / file upload
      const dz = $("dropzone");
      dz.addEventListener("click", () => $("fileInput").click());
      dz.addEventListener("keydown", e => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("fileInput").click(); }
      });
      $("fileInput").addEventListener("change", e => stageImages(e.target.files));
      dz.addEventListener("dragover", e => { e.preventDefault(); dz.classList.add("dragover"); });
      dz.addEventListener("dragleave", () => dz.classList.remove("dragover"));
      dz.addEventListener("drop", e => {
        e.preventDefault();
        dz.classList.remove("dragover");
        stageImages(e.dataTransfer.files);
      });

      if (!ROOM_CODE) {
        setConn("Enter Room Code", "warn");
        $("welcomeQrBox").hidden = true;
      }
      document.querySelectorAll("[data-disp-tab]").forEach(btn => {
        btn.addEventListener("click", () => {
          setDisplayTab(btn.dataset.dispTab);
          btn.scrollIntoView?.({ behavior: "smooth", inline: "center", block: "nearest" });
        });
      });
      setDisplayTab("live");
      openModal("adminGateModal");
    }

    let activeDisplayTab = "live";
    function setDisplayTab(tab) {
      activeDisplayTab = tab;
      if(tab==="history")watchRoomArchive();
      else stopRoomArchive();
      document.querySelectorAll("[data-disp-tab]").forEach(btn => {
        btn.setAttribute("aria-selected", String(btn.dataset.dispTab === tab));
      });
      document.querySelectorAll("[data-disp-pane]").forEach(pane => {
        pane.hidden = pane.dataset.dispPane !== tab;
      });
      if (accountPanel) accountPanel.open = tab === "accounts" && !accountPanel.hidden;
    }

    function syncRoomSessionFromPeer(msg){
      if(!trusted && msg && normalizeRoomCode(msg.roomCode)===ROOM_CODE)attachRoomListeners();
    }

    if (authChannel) {
      authChannel.addEventListener("message", e => syncRoomSessionFromPeer(e.data));
    }
    window.addEventListener("storage", e => {
      if (e.key === "opdslide_auth_sync" && e.newValue) {
        try { syncRoomSessionFromPeer(JSON.parse(e.newValue)); } catch {}
      }
    });

    async function kioskWatchdog() {
      if (!ROOM_CODE || !state.kiosk || document.visibilityState !== "visible") return;
      requestWakeLock();
      updateFullscreenUI();
      if (!sleeping && !weatherTakeover && $("alertScreen").hidden && state.playing && (state.photos.length > 1 || !lastGoodUrl) && Date.now() - lastRenderAt > Math.max(90000, Cast.duration(state.photos[state.currentIndex],state.durationMs) + 45000)) {
        renderStage(false);
      }
      if (!navigator.onLine || probePending || fbInitializing) return;
      if (!state.uid || !db) { initFirebase(); return; }
      if (!displayAuthorized) return;
      if (Date.now() - lastServerSync < 120000) return;
      probePending = true;
      let timeout;
      try {
        // A quiet room may have no snapshot events for hours; test the server directly.
        await Promise.race([
          getDocsFromServer(query(collection(db, "artifacts", APP_ID, "public", "data", "rooms", ROOM_CODE, "photos"), limit(1))),
          new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error("Sync probe timed out")), 15000); })
        ]);
        lastServerSync = Date.now();
        probeFailures = 0;
        if (!sessionUnsub || !photosUnsub) attachRoomListeners();
      } catch {
        probeFailures++;
        setConn("Reconnecting…", "warn");
        if (probeFailures >= 2) { probeFailures = 0; scheduleFirebaseReconnect(); }
      } finally { clearTimeout(timeout); probePending = false; }
    }

    function bootDisplay() {
      initUI();
      if(!ROOM_CODE)sessionStart.finish();
      else if(!navigator.onLine && (trusted || new URLSearchParams(location.search).get("kiosk")==="1")){
        const cached=readLocal(playlistKey);
        if(Array.isArray(cached) && cached.length){
          document.body.classList.remove("room-locked");
          $("adminGateModal").hidden = true;
          sessionStart.finish(true);
          setConn("Offline (Cached)","warn");
          enterKiosk(false,true);
        }
      }
      window.addEventListener("pagehide",()=>document.body.classList.add("room-locked"));
      window.addEventListener("pageshow",e=>{if(e.persisted)location.reload()});
      initFirebase();
      setInterval(kioskWatchdog, 30000);
      if(trusted)setInterval(renewTV,60000);
      window.addEventListener("offline", () => {
        setConn("Offline (Cached)", "warn");
      });
      window.addEventListener("online", () => {
        refreshWeather();
        if (!state.uid) initFirebase();
        else attachRoomListeners();
        preloadSlides();
      });
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") {
          refreshWeather();
          if (!state.uid) initFirebase();
          else attachRoomListeners();
        }
      });
    }

    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", bootDisplay, { once: true });
    } else {
      bootDisplay();
    }
  
