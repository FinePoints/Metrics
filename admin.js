    import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js";
    import { getAuth, setPersistence, browserLocalPersistence, browserSessionPersistence, signInAnonymously } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js";
    import {
      getFirestore, deleteField, runTransaction, doc, getDoc, getDocs, getDocsFromServer, setDoc, addDoc, updateDoc, deleteDoc,
      collection, onSnapshot, serverTimestamp, writeBatch
    } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";
    import {
      getStorage, ref as storageRef, uploadBytesResumable,
      getDownloadURL, deleteObject
    } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-storage.js";
    import {
      getFunctions, httpsCallable
    } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-functions.js";

    const APP_VERSION = "1.3.30";
    const APP_ID = WaltonCast.APP_ID;
    const DEFAULT_ROOM = "OPD1241";
    const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
    const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

    // Clean up any legacy client-side master password hash
    try {
      localStorage.removeItem("opdslide_master_admin_hash");
      sessionStorage.removeItem("opdslide_master_admin_hash");
    } catch {}

    const FIREBASE_CONFIG = WaltonCast.FIREBASE_CONFIG;

    const $ = id => document.getElementById(id);

    const state = {
      uid: null,
      masterInitialized: false,
      masterUnlocked: false,
      rooms: [],
      selectedRoom: DEFAULT_ROOM,
      slides: [],
      replacingSlide: null
    };

    let db = null, storage = null, auth = null, functions = null;
    let slidesUnsub = null;
    let toastTimer = null;

    function showToast(msg, type = "") {
      const el = $("toast");
      el.textContent = msg;
      el.className = "show" + (type ? ` ${type}` : "");
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => { el.className = ""; }, 3400);
    }

    function setConn(text, kind) {
      $("connText").textContent = text;
      $("connPill").className = `pill ${kind}`;
    }

    function normalizeRoomCode(raw) {
      return String(raw || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
    }

    function isMasterUnlocked() {
      return Boolean(state.masterInitialized && state.masterUnlocked);
    }

    // The room and account directories may come from different function versions.
    function normalizeStoreRooms(rooms) {
      return rooms.map(room=>{
        const number=String(room.storeNumber ?? "").trim();
        const storeNumber=/^[0-9]{1,6}$/.test(number) ? String(Number(number)) : number || "1241";
        return {...room,storeNumber};
      });
    }

    async function refreshRoomListFromServer(preferredRoom = null, forceSelect = false) {
      if (!functions || !isMasterUnlocked()) return;
      try {
        const res = await httpsCallable(functions, "listRooms")({});
        state.rooms = (res.data && Array.isArray(res.data.rooms)) ? normalizeStoreRooms(res.data.rooms) : [];
        const target = preferredRoom && state.rooms.some(r => r.id === preferredRoom)
          ? preferredRoom
          : (state.rooms.some(r => r.id === state.selectedRoom) ? state.selectedRoom : (state.rooms[0]?.id || ""));
        if (target && (forceSelect || target !== state.selectedRoom)) {
          await selectRoom(target);
        } else {
          renderRoomList();
          if (!target) {
            state.selectedRoom = "";
            if (["tvs","slides","room-settings"].includes(activeControlTab)) setControlTab("accounts");
            toggleRoomForm(true);
            document.querySelector('.cast-nav a[href^="display"]').href="display.html";
          }
        }
      } catch (err) {
        console.error("listRooms error:", err);
      }
    }

    const types={fulfillment:"Fulfillment",department:"Department",associate:"Associates",title:"Title",shoutouts:"Customer shoutouts"};
    for(const [key,name] of Object.entries(types))$("libType").add(new Option(name,key));
    let themes=[],unwatch=null,working=false,previewURL="",preferred="";
    const backdropUrlCache=new Map();
    const themeCollection=()=>collection(db,"artifacts",APP_ID,"public","data","backgroundThemes");
    const themeDoc=id=>doc(themeCollection(),id);
    const backdropRef=(theme,id)=>storageRef(storage,`artifacts/${APP_ID}/public/backgrounds/${theme}/${id}`);
    const selectedTheme=()=>themes.find(t=>t.id===$("libTheme").value);
    function libraryMessage(message){$("libStatus").textContent=message}
    function stopLibrary(){
      unwatch?.();unwatch=null;themes=[];preferred="";backdropUrlCache.clear();
      $("bgLibrary").open=false;
      $("addBackdrop").reset();$("themeCreate").reset();
      $("libItems").replaceChildren();$("libTheme").replaceChildren();
      previewLibrary();libraryMessage("");
    }
    function startLibrary(){
      if(!isMasterUnlocked()||unwatch)return;
      libraryMessage("Loading themes…");
      unwatch=onSnapshot(themeCollection(),snap=>{
        themes=snap.docs.map(d=>({...d.data(),id:d.id})).sort((a,b)=>(a.name||"").localeCompare(b.name||"",undefined,{numeric:true,sensitivity:"base"}));
        const current=preferred||$("libTheme").value;
        $("libTheme").replaceChildren(...themes.map(t=>new Option(t.name,t.id)));
        if(themes.some(t=>t.id===current)){$("libTheme").value=current;preferred=""}
        if($("libStatus").textContent==="Loading themes…")libraryMessage("");
        drawLibrary();
      },e=>{unwatch=null;libraryMessage("Library unavailable · "+e.code)});
    }
    function drawLibrary(){
      const theme=selectedTheme(),list=$("libItems");
      list.replaceChildren();
      $("libSave").disabled=working||!theme;
      $("removeTheme").disabled=working||!theme||!!Object.keys(theme.images||{}).length;
      if(!theme){list.textContent="Create a theme to start.";return}
      const selectedType=$("libType").value;
      const allEntries=Object.entries(theme.images||{});
      const entries=allEntries.filter(([,item])=>item&&item.type===selectedType).sort(([,a],[,b])=>(a.name||"").localeCompare(b.name||"",undefined,{numeric:true,sensitivity:"base"}));
      if(!allEntries.length)list.textContent="This theme is empty.";
      else if(!entries.length)list.textContent=`No ${types[selectedType]||selectedType} backgrounds in this theme yet.`;
      for(const [id,item] of entries){
        const row=document.createElement("div"),name=document.createElement("span"),rename=document.createElement("button"),remove=document.createElement("button");
        row.className="tools revision";
        name.textContent=types[item.type]+" · "+item.name+(item.ready?"":" · Incomplete");
        if(item.ready){
          const thumb=new Image();thumb.width=110;thumb.alt="";row.append(thumb);
          const cacheKey=theme.id+"/"+id;
          const cached=backdropUrlCache.get(cacheKey);
          if(cached)thumb.src=cached;
          else getDownloadURL(backdropRef(theme.id,id)).then(url=>{backdropUrlCache.set(cacheKey,url);if(thumb.isConnected)thumb.src=url}).catch(()=>{thumb.alt="Unavailable"});
        }
        rename.type="button";rename.textContent="Rename";rename.disabled=working;
        rename.onclick=()=>renameBackdrop(theme,id,item);
        remove.type="button";remove.textContent="Delete background";remove.className="btn-danger";remove.disabled=working;
        remove.onclick=()=>removeBackdrop(theme,id,item);
        row.append(name,rename,remove);list.append(row);
      }
    }
    async function libraryTask(job){
      if(working||!isMasterUnlocked())return;
      if(!navigator.onLine)return libraryMessage("Connect to the internet to edit the library.");
      working=true;drawLibrary();
      const fields=$("bgLibrary").querySelectorAll("form input,form select,form button,#libTheme");
      fields.forEach(el=>el.disabled=true);
      try{await job()}catch(e){libraryMessage(e.message||"Library operation failed.")}
      finally{working=false;fields.forEach(el=>el.disabled=false);if(isMasterUnlocked())drawLibrary()}
    }
    $("bgLibrary").addEventListener("toggle",()=>{if($("bgLibrary").open)startLibrary();else stopLibrary()});
    $("libTheme").onchange=()=>{libraryMessage("");drawLibrary()};
    $("themeCreate").onsubmit=e=>{
      e.preventDefault();
      const name=$("themeName").value.trim();
      if(!name)return;
      libraryTask(async()=>{
        const id=encodeURIComponent(name.normalize("NFKC").toLowerCase()).replaceAll(".","%2E");
        const ref=themeDoc("theme-"+id);
        await runTransaction(db,async tx=>{
          if((await tx.get(ref)).exists())throw Error("This theme already exists.");
          tx.set(ref,{name,images:{}});
        });
        preferred=ref.id;
        if(themes.some(t=>t.id===preferred)){$("libTheme").value=preferred;preferred=""}
        $("themeName").value="";libraryMessage("Theme created.");
      });
    };
    $("removeTheme").onclick=()=>{
      const t=selectedTheme();
      if(!t||Object.keys(t.images||{}).length||!confirm('Permanently delete empty theme “'+t.name+'” for all rooms?'))return;
      libraryTask(async()=>{
        const ref=themeDoc(t.id);
        await runTransaction(db,async tx=>{
          const snap=await tx.get(ref);
          if(!snap.exists()||Object.keys(snap.data().images||{}).length)throw Error("Only empty themes can be deleted.");
          tx.delete(ref);
        });
        libraryMessage("Theme deleted.");
      });
    };
    function renameBackdrop(theme,id,item){
      const next=prompt("Enter a new name for this background:",item.name||"");
      if(next===null)return;
      const clean=next.trim().slice(0,90);
      if(!clean||clean===item.name)return;
      libraryTask(async()=>{
        await updateDoc(themeDoc(theme.id),{["images."+id+".name"]:clean});
        libraryMessage(`Renamed "${item.name}" to "${clean}".`);
      });
    }
    function removeBackdrop(theme,id,item){
      if(!confirm('Permanently delete “'+item.name+'” from “'+theme.name+'” for all rooms? Published slides will stay intact.'))return;
      libraryTask(async()=>{
        const ref=themeDoc(theme.id);
        await updateDoc(ref,{["images."+id+".ready"]:false});
        try{await deleteObject(backdropRef(theme.id,id))}catch(e){if(e.code!=="storage/object-not-found")throw Error("File removal failed. Retry Delete background.")}
        await updateDoc(ref,{["images."+id]:deleteField()});
        libraryMessage("Background deleted.");
      });
    }
    function gradient(w=3840,h=2160){
      const c=document.createElement("canvas");c.width=w;c.height=h;
      const ctx=c.getContext("2d"),paint=ctx.createLinearGradient(0,0,c.width,0);
      paint.addColorStop(0,$("libStart").value);paint.addColorStop(1,$("libEnd").value);
      ctx.fillStyle=paint;ctx.fillRect(0,0,c.width,c.height);return c;
    }
    let batchItems=[], batchUrls=[];
    function cleanBgName(filename){
      return String(filename||"").replace(/\.[^.]+$/,"").replace(/[_-]+/g," ").trim().slice(0,90);
    }
    function clearBatch(){
      batchUrls.forEach(u=>URL.revokeObjectURL(u));
      batchUrls=[];
      batchItems=[];
      if($("libBatch")){$("libBatch").replaceChildren();$("libBatch").hidden=true;}
    }
    function renderBatch(){
      const wrap=$("libBatch");
      wrap.replaceChildren();
      const multi=$("libSource").value==="upload" && batchItems.length>1;
      wrap.hidden=!multi;
      $("libNameField").hidden=multi;
      $("libName").required=!multi;
      $("libSave").textContent=multi?`Add ${batchItems.length} backgrounds to theme`:"Add to theme";
      if(!multi)return;
      batchItems.forEach((entry,idx)=>{
        const row=document.createElement("div");
        row.className="bg-batch-row";
        const thumb=document.createElement("img");
        thumb.src=entry.url;thumb.alt="";
        const input=document.createElement("input");
        input.type="text";input.maxLength=90;input.required=true;
        input.placeholder="Background name";
        input.value=entry.name;
        input.oninput=()=>{entry.name=input.value;};
        const rm=document.createElement("button");
        rm.type="button";rm.className="btn-danger";rm.textContent="Remove";
        rm.onclick=()=>{
          batchItems.splice(idx,1);
          if(batchItems.length===1){
            $("libName").value=batchItems[0].name;
            if(previewURL)URL.revokeObjectURL(previewURL);
            previewURL=URL.createObjectURL(batchItems[0].file);
            $("libPreview").src=previewURL;$("libPreview").hidden=false;
          }else if(!batchItems.length){
            $("libFile").value="";$("libPreview").hidden=true;
          }
          renderBatch();
        };
        row.append(thumb,input,rm);
        wrap.append(row);
      });
    }
    function previewLibrary(){
      const src=$("libSource").value,files=[...$("libFile").files];
      $("libUpload").hidden=src!=="upload";$("libMake").hidden=src!=="make";
      if(previewURL)URL.revokeObjectURL(previewURL);
      const preview=$("libPreview");
      if(src==="upload"){
        clearBatch();
        if(files.length>1){
          batchItems=files.map(file=>{const url=URL.createObjectURL(file);batchUrls.push(url);return {file,name:cleanBgName(file.name),url};});
          preview.hidden=true;preview.removeAttribute("src");
          renderBatch();
          return;
        }
        renderBatch();
        const file=files[0];
        if(file){
          if(!$("libName").value.trim())$("libName").value=cleanBgName(file.name);
          previewURL=URL.createObjectURL(file);preview.src=previewURL;preview.hidden=false;
        }else{preview.hidden=true;preview.removeAttribute("src")}
        return;
      }
      clearBatch();
      renderBatch();
      preview.hidden=false;
      if(src==="make")preview.src=gradient(640,360).toDataURL("image/jpeg",.9);
    }
    $("libType").onchange=()=>{previewLibrary();drawLibrary();};
    for(const id of ["libFile","libStart","libEnd","libSource"])$(id).onchange=previewLibrary;
    previewLibrary();
    async function fitLibraryUpload(file){
      const image=await createImageBitmap(file);
      try{
        const {width,height}=image;
        if(width*9===height*16)return file;
        const units=Math.max(1,Math.round(width/16));
        const w=units*16,h=units*9;
        if(Math.abs(height/(width*9/16)-1)>.02 || Math.abs(w/width-1)>.02 || Math.abs(h/height-1)>.02){
          throw Error(`This image is ${width} × ${height}. Use artwork close to 16:9, such as 1280 × 720. Nothing was uploaded.`);
        }
        // Map the entire artwork to the same percentage coordinates as the overlays.
        const canvas=document.createElement("canvas");
        canvas.width=w;canvas.height=h;
        const ctx=canvas.getContext("2d");
        ctx.imageSmoothingQuality="high";
        ctx.drawImage(image,0,0,w,h);
        const fitted=await new Promise(resolve=>canvas.toBlob(resolve,file.type,.98));
        if(!fitted||fitted.size>=MAX_IMAGE_BYTES)throw Error("Fitted image could not be saved under 15 MB. Try a smaller image.");
        return fitted;
      }finally{image.close()}
    }
    $("addBackdrop").onsubmit=e=>{
      e.preventDefault();
      const theme=selectedTheme(),type=$("libType").value,src=$("libSource").value;
      if(!theme)return;
      if(src==="upload" && batchItems.length>1){
        const queue=batchItems.map(x=>({file:x.file,name:x.name.trim()}));
        if(queue.some(x=>!x.name))return libraryMessage("Enter a name for every background.");
        libraryTask(async()=>{
          let added=0,resized=0;
          for(let i=0;i<queue.length;i++){
            const {file:raw,name}=queue[i];
            if(!["image/jpeg","image/png","image/webp"].includes(raw.type)||raw.size===0||raw.size>=MAX_IMAGE_BYTES)
              throw Error(`"${raw.name}" must be a JPEG, PNG or WebP under 15 MB.`);
            libraryMessage(`Uploading ${i+1} of ${queue.length}: ${name}…`);
            const fitted=await fitLibraryUpload(raw);
            if(fitted!==raw)resized++;
            const id=crypto.randomUUID(),ref=themeDoc(theme.id);
            await updateDoc(ref,{["images."+id]:{name,type,banner:"none",ready:false}});
            await uploadBytesResumable(backdropRef(theme.id,id),fitted,{contentType:fitted.type});
            await updateDoc(ref,{["images."+id+".ready"]:true});
            added++;
          }
          $("libFile").value="";clearBatch();previewLibrary();
          libraryMessage(`Added ${added} backgrounds to ${theme.name}.`+(resized?` (${resized} resized to 16:9 without cropping.)`:""));
        });
        return;
      }
      const name=$("libName").value.trim();
      if(!name)return;
      libraryTask(async()=>{
        let file=(batchItems[0]?.file)||$("libFile").files[0];
        if(src==="make")file=await new Promise(resolve=>gradient().toBlob(resolve,"image/png"));
        if(!file||!["image/jpeg","image/png","image/webp"].includes(file.type)||file.size===0||file.size>=MAX_IMAGE_BYTES)throw Error("Choose a non-empty JPEG, PNG or WebP under 15 MB.");
        const original=file;
        if(src==="upload")file=await fitLibraryUpload(file);
        const id=crypto.randomUUID(),ref=themeDoc(theme.id);
        libraryMessage("Saving to "+theme.name+"…");
        await updateDoc(ref,{["images."+id]:{name,type,banner:"none",ready:false}});
        const task=uploadBytesResumable(backdropRef(theme.id,id),file,{contentType:file.type});
        await task;
        await updateDoc(ref,{["images."+id+".ready"]:true});
        $("libName").value="";$("libFile").value="";clearBatch();previewLibrary();
        libraryMessage("Added "+name+" to "+theme.name+"."+(original!==file?" Resized to 16:9 without cropping.":""));
      });
    };

    let stopMasterWatch, masterTimer, masterGeneration = 0;
    function closeControlCenter() {
      state.masterUnlocked = false;
      $("otp").value="";
      $("otpLabel").hidden=false;
      updateGateUI();
    }
    function watchMasterSession() {
      const generation = masterGeneration;
      const ref = doc(db, "artifacts", APP_ID, "public", "data", "system", "masterAdmin", "sessions", state.uid);
      const lock = () => {
        if (generation === masterGeneration) closeControlCenter();
      };
      stopMasterWatch = onSnapshot(ref, {includeMetadataChanges:true}, snap => {
        if (generation !== masterGeneration || snap.metadata.fromCache || snap.metadata.hasPendingWrites) return;
        const end = snap.exists() ? snap.data().expiresAt : 0;
        clearTimeout(masterTimer);
        if (!Number.isFinite(end) || end <= Date.now() || auth.currentUser?.uid !== state.uid) return lock();
        const waitExpiry = () => {
          if (generation !== masterGeneration) return;
          const left = end - Date.now();
          if (left <= 0) lock();
          else masterTimer = setTimeout(waitExpiry, Math.min(2147483647, left));
        };
        waitExpiry();
      }, lock);
    }

    function updateGateUI() {
      masterGeneration++;
      stopMasterWatch?.();
      clearTimeout(masterTimer);
      if (isMasterUnlocked()) {
        $("masterGateModal").hidden = true;
        $("workspace").hidden = false;
        watchMasterSession();
        return;
      }

      WaltonCast.closeSlidePreview();
      resetImageCleanup();
      document.querySelectorAll('input[type="password"]').forEach(input => input.value = "");
      lastRoomByStore.clear();
      toggleRoomForm(false);
      state.replacingSlide = null;
      clearUploadDraft();
      stopLibrary();
      stopMonitoring();
      if(slidesUnsub){slidesUnsub();slidesUnsub=null;}
      $("accounts").open=false;closeAccounts();
      $("desk").open=false;clearDesk();
      setControlTab("tvs");
      $("workspace").hidden = true;
      $("masterGateModal").hidden = false;

      const ownerRequired = !state.masterInitialized && !state.canInitialize;
      $("masterGateForm").hidden = ownerRequired;
      if (ownerRequired) {
        $("gateTitle").textContent = "Control Center setup required";
        $("gateSubtitle").textContent = "Contact the Firebase project owner to initialize Master Admin.";
      } else if (!state.masterInitialized) {
        $("gateTitle").textContent = "Create Master Admin Password";
        $("gateSubtitle").textContent = "First-time setup: create a Master Admin Password (min 6 characters) to manage rooms, reset passwords, upload slides, and edit slideshows.";
        $("masterPassLabel").textContent = "New Master Password";
        $("masterConfirmWrap").hidden = false;
        $("masterSubmitBtn").textContent = "Create & Unlock";
      } else {
        $("gateTitle").textContent = "Control Center sign-in";
        $("gateSubtitle").textContent = "Enter the Master Admin Password to manage rooms and slideshows.";
        $("masterPassLabel").textContent = "Master Password";
        $("masterConfirmWrap").hidden = true;
        $("masterSubmitBtn").textContent = "Unlock Control Center";
      }
    }

    /* ---------------- Rooms Management (Server-Enforced) ---------------- */
    const lastRoomByStore = new Map();

    function toggleRoomForm(open) {
      $("createRoomForm").hidden = !open;
      $("addRoom").setAttribute("aria-expanded", String(open));
      $("addRoom").textContent = open ? "Cancel" : "+ Add room";
      if (open) {
        $("newStore").value = $("storePicker").value;
        $("newRoomNameInput").focus();
      }
    }

    function renderRoomList() {
      const storePicker = $("storePicker"), roomPicker = $("roomPicker");
      const stores = [...new Set(state.rooms.map(room=>room.storeNumber))].sort((a,b)=>Number(a)-Number(b));
      const selected = state.rooms.find(room=>room.id===state.selectedRoom);
      const rooms = state.rooms.filter(room=>room.storeNumber===selected?.storeNumber);
      $("storeCount").textContent = `(${stores.length})`;
      $("roomCount").textContent = `(${rooms.length})`;
      storePicker.replaceChildren(...stores.map(store=>new Option(store,store)));
      roomPicker.replaceChildren(...rooms.map(room=>new Option(room.name && room.name!==room.id ? room.name+" · "+room.id : room.id,room.id)));
      storePicker.disabled = !stores.length;
      roomPicker.disabled = !rooms.length;
      for (const id of ["tabBtnTvs","tabBtnSlides","tabBtnSettings"]) $(id).disabled = !selected;
      $("roomDisplayLink").hidden = $("roomKioskLink").hidden = !selected;
      if (selected) {
        storePicker.value = selected.storeNumber;
        roomPicker.value = selected.id;
        lastRoomByStore.set(selected.storeNumber,selected.id);
      } else {
        storePicker.add(new Option("No stores",""));
        roomPicker.add(new Option("No rooms",""));
      }
    }

    function chooseRoom(code) {
      if (!code || (accountDirty && !$("accountForm").hidden &&
          !confirm("Discard unsaved account changes and switch rooms?"))) {
        renderRoomList();
        return;
      }
      selectRoom(code);
    }

    function bindRoomPickers() {
      $("storePicker").onchange = event=>{
        const store = event.target.value;
        const rooms = state.rooms.filter(room=>room.storeNumber===store);
        const previous = lastRoomByStore.get(store);
        chooseRoom(rooms.find(room=>room.id===previous)?.id || rooms[0]?.id);
      };
      $("roomPicker").onchange = event=>chooseRoom(event.target.value);
      $("addRoom").onclick = ()=>toggleRoomForm($("createRoomForm").hidden);
    }

    async function selectRoom(roomCode) {
      if (uploadBusy && state.selectedRoom && state.selectedRoom !== roomCode) {
        renderRoomList();
        return showToast("Wait for the current upload to finish before switching rooms.", "err");
      }
      if(state.selectedRoom!==roomCode){
        WaltonCast.closeSlidePreview();
        resetImageCleanup();
        if(!uploadBusy)clearUploadDraft();
        state.replacingSlide=null;
        state.slides=[];
        drawHistory([]);
        $("slideEditorList").replaceChildren();
      }
      if (state.selectedRoom !== roomCode) clearResetFields();
      state.selectedRoom = roomCode;
      clearDesk();
      $("deskRoom").textContent=roomCode;
      if($("desk").open)desk();
      toggleRoomForm(false);
      if ($("renameRoomInput")) $("renameRoomInput").value = roomCode;
      const selected = state.rooms.find(room => room.id === roomCode);
      $("roomDisplayName").value = selected?.name?.length<=60 ? selected.name : "";
      $("roomType").value = selected?.roomType || "opd";
      $("roomStore").value = selected?.storeNumber || "";
      $("roomPasswordSettings").hidden = !selected?.hasPassword;
      $("roomAccessStatus").textContent = selected?.hasPassword ? "Shared password set" : "Individual accounts only";
      const dispHref = `display.html?room=${encodeURIComponent(roomCode)}`;
      const kioskHref = `display.html?room=${encodeURIComponent(roomCode)}&kiosk=1`;
      $("roomDisplayLink").href = dispHref;
      $("roomKioskLink").href = kioskHref;
      document.querySelector('.cast-nav a[href^="display"]').href=dispHref;

      renderRoomList();
      if (["accounts","security","backgrounds"].includes(activeControlTab)) setControlTab(lastRoomTab);
      if (roomCode) { monitor(roomCode); subscribeToRoomSlides(roomCode); }
    }

    async function createRoom(name, roomType) {
      if (!name.trim()) return showToast("Enter a room name.", "err");
      const button = $("createRoomForm").querySelector('button[type="submit"]');
      if (button?.disabled) return;
      if (button) button.disabled = true;
      try {
        const {data} = await httpsCallable(functions, "createRoom")({name,roomType,storeNumber:$("newStore").value});
        const code = data.roomCode;
        $("newRoomNameInput").value = "";
        await refreshRoomListFromServer(code, true);
        showToast(`Created room "${code}"!`, "ok");
        await offerStoreLead(code);
      } catch (err) {
        console.error("Create room error:", err);
        showToast(err.message || "Could not create room.", "err");
      } finally {
        if (button) button.disabled = false;
      }
    }

    function clearResetFields() {
      $("resetRoomPassInput").value = $("confirmReset").value = $("resetMaster").value = "";
    }

    async function resetSelectedRoomPassword() {
      const roomCode = state.selectedRoom;
      const newPassword = $("resetRoomPassInput").value.trim();
      const currentPassword = $("resetMaster").value.trim();
      const btn = $("resetRoomPassBtn");
      if (!roomCode || btn.disabled) return;
      if (Array.from(newPassword).length < 6) return showToast("Use at least 6 characters.", "err");
      if (newPassword !== $("confirmReset").value.trim()) return showToast("Room passwords do not match.", "err");
      if (!currentPassword) return showToast("Enter your Master Password.", "err");
      if (!confirm(`Reset the password for ${roomCode}? All room admins will be signed out. Every TV in this room must pair again. Unused pairing codes will expire.`)) return;
      btn.disabled = true;
      try {
        await httpsCallable(functions, "resetRoomPassword")({ roomCode, currentPassword, newPassword });
        if (roomCode === state.selectedRoom) {
          clearResetFields();
          $("tvLink").textContent = "";
        }
        showToast(`Password reset for ${roomCode}. Pair its TVs again.`, "ok");
      } catch (err) {
        showToast(err.message || "Could not reset password.", "err");
      } finally {
        $("resetMaster").value = "";
        btn.disabled = false;
      }
    }

    async function renameSelectedRoom() {
      const oldCode = state.selectedRoom;
      const newCode = normalizeRoomCode($("renameRoomInput").value);
      if (!oldCode) return;
      if (!newCode || newCode.length < 2) {
        return showToast("New room code must be at least 2 letters/numbers.", "err");
      }
      if (newCode === oldCode) {
        return showToast("Enter a different room code to rename.", "err");
      }

      if (!confirm(`Rename ${oldCode} to ${newCode}? Sign in again with the new room code and re-pair its TVs.`)) return;
      const btn = $("renameRoomBtn");
      btn.disabled = true;
      btn.textContent = "Renaming…";

      try {
        await httpsCallable(functions, "renameRoom")({ oldCode, newCode });
        await refreshRoomListFromServer(newCode, true);
        if ($("accounts").open && !accountBusy && $("accountForm").hidden) loadAccounts();
        showToast(`Renamed "${oldCode}" to "${newCode}"!`, "ok");
      } catch (err) {
        console.error("Rename room error:", err);
        showToast(err.message || "Could not rename room.", "err");
      } finally {
        btn.disabled = false;
        btn.textContent = "Rename Room";
      }
    }

    async function deleteSelectedRoom() {
      const roomCode = state.selectedRoom;
      if (!roomCode) return;
      const confirmed = confirm(`Delete room "${roomCode}" and all its slides? This cannot be undone.`);
      if (!confirmed) return;

      $("deleteRoomBtn").disabled = true;
      try {
        await httpsCallable(functions, "deleteRoom")({ roomCode });
        showToast(`Deleted room "${roomCode}".`, "ok");
        const sibling = state.rooms.find(room=>room.id!==roomCode && room.storeNumber===$("storePicker").value);
        await refreshRoomListFromServer(sibling?.id, true);
        if ($("accounts").open && !accountBusy && $("accountForm").hidden) loadAccounts();
        if (state.rooms.length === 0) {
          stopMonitoring();
          if(slidesUnsub){slidesUnsub();slidesUnsub=null;}
          drawHistory([]);
          clearDesk();$("deskRoom").textContent="No room";
          state.selectedRoom = "";
          state.slides = [];
          renderSlideEditor();
        }
      } catch (err) {
        console.error("Delete room error:", err);
        showToast(err.message || "Could not delete room.", "err");
      } finally {
        $("deleteRoomBtn").disabled = false;
      }
    }

    /* ---------------- Slideshow Editor & Video/Image Uploads ---------------- */
    // Save the previous image and editable metadata atomically with the change.
    function revise(ref,patch,uid,reviewed){
      return runTransaction(db,async tx=>{
        const snapshot=await tx.get(ref);
        if(!snapshot.exists())throw new Error("Slide no longer exists.");
        const promoted=Cast.promotion(snapshot.data());
        const {history=[],updatedAt,replacement,...old}={...snapshot.data(),...promoted};
        if(replacement&&patch.url)throw Error("Cancel the queued replacement first.");
        if(reviewed && (!old.pending || old.url!==reviewed.url || old.timestamp!==reviewed.timestamp ||
            updatedAt?.toMillis?.()!==reviewed.updatedAt?.toMillis?.() ||
            JSON.stringify([old.caption,old.description,old.starts,old.ends,old.countdown,old.seconds,old.days,old.from,old.to])!==
            JSON.stringify([reviewed.caption,reviewed.description,reviewed.starts,reviewed.ends,reviewed.countdown,reviewed.seconds,reviewed.days,reviewed.from,reviewed.to])))
          throw Error("Slide changed. Review the latest version first.");
        const onlyPending = Object.keys(patch).length === 1 && "pending" in patch;
        const versions=old.trashed||patch.trashed||onlyPending?Cast.retainedHistory(history):Cast.archive({...old,history},Date.now());
        tx.update(ref,{...promoted,...patch,uid,history:versions,updatedAt:serverTimestamp()});
      });
    }
    let monitors = [], screens = [], screenTimer;
    function roomPath(code) { return ["artifacts",APP_ID,"public","data","rooms",code]; }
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
      $("tvLink").textContent="";
      $("pairedTVs").replaceChildren();
      $("devices").replaceChildren();
      $("noticeState").textContent="";
      $("noticeText").value="";
      if($("adminWeatherZip"))$("adminWeatherZip").value="";
      if($("adminWeatherStatus"))$("adminWeatherStatus").textContent="Weather off";
      if($("review")){$("review").checked=false;$("review").disabled=true;}
      $("target").replaceChildren(new Option("All displays","*"));
    }
    $("review").onchange=async()=>{
      const room=state.selectedRoom,review=$("review").checked;
      try{await setDoc(doc(db,...roomPath(room),"broadcast","policy"),{review})}
      catch(e){$("review").checked=!review;showToast(e.message,"err")}
    };
    function monitor(code){
      stopMonitoring();
      function draw(){
        const selected=$("target").value;
        $("target").replaceChildren(new Option("All displays","*"));
        $("devices").replaceChildren();
        const now=Date.now();
        Cast.alerts(code,state.slides,screens);
        const visible=screens.filter(tv=>now-tv.seen.toMillis() < 100000 + 30*60000);
        for(const tv of visible){
          const age=Math.max(0,Math.floor((now-tv.seen.toMillis())/1000));
          const online=age<100;
          const name=(tv.label||"").trim()||("TV "+tv.id.slice(-6));
          const line=document.createElement("div");
          line.className="device";
          const status=document.createElement("strong");
          status.style.color=online?"#08783c":"#974600";
          status.textContent=online?"● Online":"○ Offline";
          line.append(status,"  "+name+" · "+tv.status+" · "+tv.slide+" · "+(age<60?age+"s":Math.floor(age/60)+"m")+" ago");
          Cast.health(line,tv,state.slides,online,requestSnapshot);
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
      }
      $("review").disabled=true;
      monitors.push(onSnapshot(doc(db,...roomPath(code),"broadcast","policy"),snap=>{
        if(code!==state.selectedRoom)return;
        $("review").checked=!!snap.data()?.review;
        $("review").disabled=false;
      },()=>showToast("Review settings unavailable.","err")));
      const shortUrl=new URL("tv",location.href).href+"?"+encodeURIComponent(code);
      $("tvLink").href=shortUrl;
      $("tvLink").textContent=shortUrl;
      monitors.push(onSnapshot(collection(db,...roomPath(code),"trustedKiosks"),snap=>{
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
            try{await httpsCallable(functions,"manageTrustedKiosk")({action:"rename",roomCode:code,deviceId:tv.id,label:next.trim()});showToast("TV renamed.","ok");}
            catch(e){showToast(e.message,"err")}
          };
          btn.type="button";btn.className="btn-danger";btn.textContent="Revoke";
          btn.onclick=async()=>{
            if(!confirm("Revoke "+label+" in "+code+"? This TV will need a new code."))return;
            try{await httpsCallable(functions,"manageTrustedKiosk")({action:"revoke",roomCode:code,deviceId:tv.id})}
            catch(e){showToast(e.message,"err")}
          };
          const end=tv.data().expiresAt;
          line.append(label+" · "+(end>Date.now()?"Valid until "+new Date(end).toLocaleString():"Expired"),renameBtn,btn);
          list.append(line);
        }
        if(!snap.docs.length)list.textContent="No paired TVs.";
      },()=>$("pairedTVs").textContent="Unable to load trusted TVs. Check your master session and rules."));
      const error=e=>showToast("Display controls unavailable. Check Firestore rules. "+e.code,"err");
      monitors.push(onSnapshot(collection(db,...roomPath(code),"screens"),s=>{
        screens=s.docs.map(d=>({...d.data(),id:d.id})).filter(x=>x.seen?.toMillis).sort((a,b)=>b.seen.toMillis()-a.seen.toMillis());
        draw();
      },error));
      screenTimer=setInterval(draw,10000);
      let notice;
      function showNotice(){
        $("noticeState").textContent=notice?.until>Date.now()?"Active until "+new Date(notice.until).toLocaleTimeString()+" · "+notice.message:"No active announcement";
      }
      monitors.push(onSnapshot(doc(db,...roomPath(code),"broadcast","notice"),s=>{notice=s.data();showNotice()},error));
      roomPlayback={transition:"cut",sleepAt:"",wakeAt:"",weatherZip:"",weatherLat:0,weatherLon:0,weatherLabel:""};
      monitors.push(onSnapshot(doc(db,...roomPath(code),"broadcast","playback"),s=>{
        const d=s.data()||{};
        roomPlayback={
          transition:d.transition||"cut",sleepAt:d.sleepAt||"",wakeAt:d.wakeAt||"",
          weatherZip:d.weatherZip||"",weatherLat:Number(d.weatherLat)||0,weatherLon:Number(d.weatherLon)||0,weatherLabel:d.weatherLabel||""
        };
        $("adminWeatherZip").value=roomPlayback.weatherZip;
        $("adminWeatherStatus").textContent=roomPlayback.weatherZip
          ? `Active: ${roomPlayback.weatherLabel||roomPlayback.weatherZip} (${roomPlayback.weatherZip})`
          : "Tornado warnings off";
      },error));
      const ticker=setInterval(showNotice,1000);
      monitors.push(()=>clearInterval(ticker));
    }
    let roomPlayback={transition:"cut",sleepAt:"",wakeAt:"",weatherZip:"",weatherLat:0,weatherLon:0,weatherLabel:""};
    async function sendSignal(kind,fields){
      const room=state.selectedRoom;
      if(!room || !navigator.onLine || !isMasterUnlocked()) return showToast("Connect and unlock a room first.","err");
      try{
        await setDoc(doc(db,...roomPath(room),"broadcast",kind),{...fields,sent:serverTimestamp()});
        showToast("Sent to "+room,"ok");
      }catch(e){showToast("Send failed · "+e.code,"err")}
    }
    $("remote").onclick=e=>{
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
      if(confirm("Override every display in "+state.selectedRoom+"?"))
        sendSignal("notice",{message,until:Date.now()+Number($("minutes").value)*60000});
    };
    $("clearNotice").onclick=()=>sendSignal("notice",{message:"",until:0});
    $("saveAdminWeather").onclick=async()=>{
      const zip=$("adminWeatherZip").value.trim();
      if(!zip)return $("adminWeatherZip").focus();
      $("saveAdminWeather").disabled=true;
      try{
        const weather=await Cast.lookupZip(zip);
        await sendSignal("playback",{
          transition:roomPlayback.transition||"cut",
          sleepAt:roomPlayback.sleepAt||"",
          wakeAt:roomPlayback.wakeAt||"",
          ...weather
        });
      }catch(e){showToast(e.message,"err")}
      finally{$("saveAdminWeather").disabled=false}
    };
    $("clearAdminWeather").onclick=()=>sendSignal("playback",{
      transition:roomPlayback.transition||"cut",
      sleepAt:roomPlayback.sleepAt||"",
      wakeAt:roomPlayback.wakeAt||"",
      weatherZip:"",weatherLat:0,weatherLon:0,weatherLabel:""
    });

    const accountApi=input=>httpsCallable(functions,"manageAccounts")(input);
    let directory={accounts:[],rooms:[]},userGeneration=0,currentUserRecord=null;
    const rightsBoxes=[...$("rights").querySelectorAll("input")];
    const presets={viewer:[],editor:["generate","edit"],admin:rightsBoxes.map(c=>c.value)};
    function renderRights(){
      const lead=$("userRole").value==="admin";
      const setup=!$("setupStoreFields").hidden;
      $("leadScope").hidden=!lead || setup;
      $("leadStore").required=lead && !setup;
      $("assignmentTitle").hidden=$("userRooms").hidden=lead;
      const preset=presets[$("userRole").value];
      for(const check of rightsBoxes){
        check.disabled=lead;
        if(preset)check.checked=preset.includes(check.value);
      }
    }
    function storeSetupFields(enabled,store=""){
      $("setupStoreFields").hidden=!enabled;
      $("setupStore").required=enabled;
      $("setupStore").value=store;
      $("assignmentTitle").hidden=$("userRooms").hidden=enabled;
      $("userRole").disabled=enabled;
      $("rights").hidden=enabled;
      if(enabled)$("userRole").value="admin";
    }
    function renderAccount(name=""){
      const user=directory.accounts.find(x=>x.username===name);
      currentUserRecord=user||null;
      accountDirty=false;
      $("userName").value=user?.username||"";
      settingsDirty=false;
      $("userRole").value=user?.role||"viewer";
      const existingStore=user?.setupStore && directory.rooms.some(room=>room.storeNumber===user.setupStore);
      storeSetupFields(!!user?.setupStore && !existingStore,existingStore?"":user?.setupStore);
      rightsBoxes.forEach(c=>c.checked=!!user?.rights.includes(c.value));
      renderRights();
      $("localAccess").hidden=!user?.overrides?.length;
      $("clearOverrides").checked=false;
      $("localGrants").replaceChildren();
      for(const grant of user?.overrides||[]){
        const li=document.createElement("li");
        li.textContent=[grant.code,roleNames[grant.role],...grant.rights.map(r=>rightNames[r]),
          grant.disabled?"Disabled":"",grant.until?"Ends "+new Date(grant.until).toLocaleString():""].filter(Boolean).join(" · ");
        $("localGrants").append(li);
      }
      const stores=[...new Set(directory.rooms.map(room=>room.storeNumber))];
      const assigned=directory.rooms.filter(room=>user ? user.rooms.includes(room.code) : room.code===state.selectedRoom);
      const selectedStores=new Set(assigned.map(room=>room.storeNumber));
      $("leadStore").replaceChildren(new Option("Choose a store",""),...stores.map(store=>new Option(store,store)));
      $("leadStore").value=user?.setupStore || (selectedStores.size===1 ? assigned[0].storeNumber : "");
      $("userRooms").replaceChildren();
      for(const {code,storeNumber} of directory.rooms){
        const label=document.createElement("label"),check=document.createElement("input");
        check.type="checkbox";check.value=code;
        check.checked=existingStore ? storeNumber===user.setupStore : user?user.rooms.includes(code):code===state.selectedRoom;
        label.append(check,code+" · Store "+storeNumber);
        $("userRooms").append(label);
      }
      $("userPass").value=$("userRepeat").value="";
      $("userPass").required=!user;
      $("userPassLabel").textContent=user?"Reset password · optional":"Initial password";
      $("userForce").checked=user?user.force:true;
      $("userDisabled").checked=!!user?.disabled;
      $("userUntil").value=user?.until?new Date(user.until-new Date(user.until).getTimezoneOffset()*60000).toISOString().slice(0,16):"";
      $("saveUser").textContent=user?"Save changes":"Create account";
      $("deleteUser").hidden=$("signOutUser").hidden=!user;
      $("userMessage").textContent="";
    }
    function renderShared(){
      const room=directory.rooms.find(r=>r.code===$("sharedRoom").value);
      $("sharedControls").hidden=!room;
      $("toggleShared").disabled=!room;
      $("toggleShared").textContent=room?(room.shared?"Disable":"Enable")+" shared login for "+room.code:"Create a room first";
    }
    const roleNames={viewer:"Viewer",editor:"Editor",admin:"Store Lead",custom:"Custom"};
    const rightNames={generate:"Studio",edit:"Upload & edit",delete:"Delete",approve:"Approve",displays:"Displays"};
    let accountDirty=false,settingsDirty=false,accountBusy=false,statusTimer;
    function accountStatus(user){
      if(user.disabled)return "Disabled";
      if(user.until && user.until<=Date.now())return "Expired";
      return (user.rooms.length||user.setupStore)?"Active":"Unassigned";
    }
    function drawAccounts(){
      const term=$("findUser").value.trim().toLowerCase();
      const role=$("filterRole").value,status=$("filterStatus").value;
      const visible=directory.accounts.filter(user=>
        (!term||[user.username,user.setupStore||"",...user.rooms].some(v=>v.toLowerCase().includes(term))) &&
        (!role||user.role===role) && (!status||accountStatus(user)===status));
      $("clearFilters").hidden=!(term||role||status);
      $("userCount").textContent=visible.length+" of "+directory.accounts.length+" accounts";
      const list=$("userList");
      list.replaceChildren();
      if(!visible.length){
        const empty=document.createElement("li");
        empty.textContent=directory.accounts.length?"No accounts match these filters.":"No individual accounts yet. Create one to assign room access.";
        list.append(empty);
      }
      for(const user of visible){
        const row=document.createElement("li");
        const heading=document.createElement("div");
        heading.className="directory-meta";
        const name=document.createElement("strong"),badge=document.createElement("span");
        name.textContent=user.username;
        badge.textContent=accountStatus(user);
        badge.className=badge.textContent==="Active"?"account-active":"account-inactive";
        heading.append(name,badge);
        const scope=document.createElement("div"),permissions=document.createElement("div");
        scope.textContent=roleNames[user.role]+" · "+(user.setupStore?"Store "+user.setupStore+" · Setup pending":user.rooms.join(", ")||"No assigned rooms");
        permissions.textContent=["View",...user.rights.map(right=>rightNames[right])].join(" · ");
        permissions.className="account-rights";
        row.append(heading,scope,permissions);
        const notes=[user.overrides?.length?"Room permissions in "+user.overrides.map(r=>r.code).join(", "):"",user.force?"Password change required":"",user.until?
          (user.until<=Date.now()?"Expired ":"Expires ")+new Date(user.until).toLocaleString():""].filter(Boolean);
        if(notes.length){
          const note=document.createElement("small");
          note.textContent=notes.join(" · ");
          row.append(note);
        }
        const edit=document.createElement("button");
        edit.type="button";edit.textContent="Manage permissions";
        edit.setAttribute("aria-label","Manage permissions for "+user.username);
        edit.onclick=()=>showEditor(user.username);
        row.append(edit);
        list.append(row);
      }
    }
    function resetFilters(){
      $("findUser").value=$("filterRole").value=$("filterStatus").value="";
    }
    function showEditor(name){
      if(accountBusy||!isMasterUnlocked())return;
      renderAccount(name);
      $("editHeading").textContent=name?"Manage "+name:"Create account";
      $("accountDirectory").hidden=true;
      $("accountForm").hidden=false;
      $("accountForm").append($("userMessage"));
      $("sharedControls").hidden=true;
      (name?$("editHeading"):$("userName")).focus();
    }
    function showDirectory(){
      $("accountDirectory").hidden=false;
      $("accountForm").hidden=true;
      $("accountDirectory").before($("userMessage"));
      $("sharedControls").hidden=!$("sharedRoom").options.length;
      renderAccount();
    }
    function accountPending(busy){
      accountBusy=busy;
      for(const id of ["userFields","addUser","newStoreLead","refreshUsers","toggleShared","backUsers","sharedRoom"])$(id).disabled=busy;
      $("accountDirectory").inert=busy;
    }
    function closeAccounts(){
      pendingLead=null;
      userGeneration++;
      clearTimeout(statusTimer);
      directory={accounts:[],rooms:[]};
      resetFilters();
      $("userList").replaceChildren();$("sharedRoom").replaceChildren();
      $("userCount").textContent="";
      showDirectory();renderShared();accountPending(true);
    }
    function hasStoreLead(accounts, codes, now=Date.now()){
      return accounts.some(user=>{
        if(user.disabled || (user.until && user.until<=now))return false;
        return user.rooms.some(code=>{
          if(!codes.has(code))return false;
          const grant=user.overrides?.find(item=>item.code===code);
          return (grant?.role ?? user.role)==="admin" && !grant?.disabled &&
            (!grant?.until || grant.until>now);
        });
      });
    }

    let pendingLead=null;
    async function offerStoreLead(roomCode){
      try{
        const {data}=await accountApi({action:"list"});
        if(!isMasterUnlocked() || state.selectedRoom!==roomCode || $("accounts").open)return;
        const rooms=normalizeStoreRooms(data.rooms);
        const store=rooms.find(room=>room.code===roomCode)?.storeNumber;
        if(!store)throw Error("Missing store assignment");
        const codes=new Set(rooms.filter(room=>room.storeNumber===store).map(room=>room.code));
        if(hasStoreLead(data.accounts,codes))return;
        if(!confirm(`Store ${store} has no active Store Lead. Create a Store Lead account now?`))return;
        pendingLead={data,codes,store};
        setControlTab("accounts");
      }catch(error){
        showToast("Room saved. Could not verify Store Lead access. Check Accounts.","err");
      }
    }

    async function loadAccounts(message="",room=state.selectedRoom,lead=null){
      const generation=++userGeneration;
      clearTimeout(statusTimer);
      accountPending(true);
      $("userMessage").textContent="Loading accounts…";
      try{
        const data=lead?.data ?? (await accountApi({action:"list"})).data;
        if(generation!==userGeneration||!isMasterUnlocked())return;
        directory={...data,rooms:normalizeStoreRooms(data.rooms)};
        directory.accounts.sort((a,b)=>a.username.localeCompare(b.username,undefined,{numeric:true}));
        const sharedRooms=data.rooms.filter(r=>r.hasPassword);
        $("sharedRoom").replaceChildren(...sharedRooms.map(r=>new Option(r.code,r.code)));
        if(sharedRooms.some(r=>r.code===room))$("sharedRoom").value=room;
        showDirectory();accountPending(false);renderShared();drawAccounts();
        $("userMessage").textContent=message;
        function watchExpiry(){
        const next=directory.accounts.reduce((n,u)=>u.until>Date.now()?Math.min(u.until,n):n,Infinity);
        if(Number.isFinite(next))statusTimer=setTimeout(()=>{
          if(generation===userGeneration){drawAccounts();watchExpiry()}
        },Math.min(2147483647,next-Date.now()+50));
        }
        watchExpiry();
        if(lead){
          showEditor("");
          $("editHeading").textContent="Create Store Lead for store "+lead.store;
          $("userRole").value="admin";
          renderRights();
          $("leadStore").value=lead.store;
        }
      }catch(e){
        if(generation!==userGeneration)return;
        closeAccounts();
        $("accountDirectory").inert=false;
        $("refreshUsers").disabled=false;
        $("userMessage").textContent=message+" "+e.message+" Refresh to retry.";
      }
    }
    async function saveAccount(input,message){
      if(accountBusy)return;
      const generation=++userGeneration;
      accountPending(true);
      $("userMessage").textContent="Saving…";
      try{
        await accountApi(input);
        if(generation!==userGeneration||!isMasterUnlocked())return;
        if(input.action==="create" || input.newUsername)resetFilters();
        await loadAccounts(message,$("sharedRoom").value);
        if($("desk").open)desk();
      }catch(e){
        if(generation===userGeneration){
          $("userMessage").textContent=e.message;
          accountPending(false);renderShared();
        }
      }
    }
    $("accounts").ontoggle=()=>{
      const lead=pendingLead;
      pendingLead=null;
      if($("accounts").open && isMasterUnlocked())loadAccounts("",state.selectedRoom,lead);
      else closeAccounts();
    };
    $("addUser").onclick=()=>showEditor("");
    $("newStoreLead").onclick=()=>{
      if(accountBusy || !isMasterUnlocked())return;
      showEditor("");
      storeSetupFields(true);
      renderRights();
      $("editHeading").textContent="Set up a store with a Store Lead";
      $("setupStore").focus();
    };
    $("refreshUsers").onclick=()=>loadAccounts();
    $("findUser").oninput=$("filterRole").onchange=$("filterStatus").onchange=drawAccounts;
    $("clearFilters").onclick=()=>{resetFilters();drawAccounts()};
    $("backUsers").onclick=()=>{
      if(accountDirty&&!confirm("Discard unsaved account changes?"))return;
      showDirectory();drawAccounts();$("findUser").focus();
    };
    $("accountForm").oninput=event=>{
      accountDirty=true;
      if(event.target!==$("userName"))settingsDirty=true;
    };
    $("rights").onchange=()=>{$("userRole").value="custom"};
    $("userRole").onchange=renderRights;
    $("sharedRoom").onchange=renderShared;
    $("userPass").oninput=()=>{if($("userPass").value)$("userForce").checked=true};
    $("accountForm").onsubmit=e=>{
      e.preventDefault();
      const newUsername=$("userName").value.trim().toLowerCase();
      const username=currentUserRecord?.username || newUsername;
      const renaming=username!==newUsername;
      const password=$("userPass").value;
      const prompt=renaming ? "Rename "+username+" to "+newUsername+" and sign them out of all rooms?" :
        "Save changes to "+username+" and sign them out of all rooms?";
      if(renaming && !settingsDirty && !password){
        if(confirm(prompt))saveAccount({action:"rename",username,newUsername,revision:currentUserRecord.revision},
          "Username changed to "+newUsername+".");
        return;
      }
      if(password && (!password.trim() || Array.from(password).length<6))return $("userMessage").textContent="Password must be at least 6 non-space characters.";
      if(password!==$("userRepeat").value)return $("userMessage").textContent="Passwords do not match.";
      if($("userUntil").value && !$("userUntil").validity.valid)return $("userMessage").textContent="Enter a valid expiration date and time.";
      const setupStore=$("setupStore").value.trim();
      const rooms=[];
      const leadStore=$("userRole").value==="admin" && !setupStore ? $("leadStore").value : null;
      if(!setupStore && $("userRole").value==="admin"){
        const anchor=directory.rooms.find(room=>room.storeNumber===leadStore);
        if(!anchor)return $("userMessage").textContent="Choose a store.";
        rooms.push(anchor.code);
      }else if(!setupStore){
        for(const box of $("userRooms").querySelectorAll("input:checked"))rooms.push(box.value);
      }
      if(!setupStore && !rooms.length)return $("userMessage").textContent="Choose at least one room.";
      if(currentUserRecord&&!accountDirty)return $("userMessage").textContent="No changes to save.";
      if(currentUserRecord&&!confirm(prompt))return;
      saveAccount({action:currentUserRecord?"update":"create",revision:currentUserRecord?.revision||"",username,...(renaming ? {newUsername} : {}),password,rooms,setupStore,leadStore,
        role:$("userRole").value,rights:rightsBoxes.filter(c=>c.checked).map(c=>c.value),force:$("userForce").checked,
        clearOverrides:$("clearOverrides").checked,disabled:$("userDisabled").checked,until:$("userUntil").value?Date.parse($("userUntil").value):0},"Account saved.");
    };
    for(const [id,action] of [["deleteUser","delete"],["signOutUser","logout"]]){
      $(id).onclick=()=>{
        if(!currentUserRecord)return;
        const {username,revision}=currentUserRecord;
        if(confirm(action==="delete"?"Permanently delete "+username+" and end all their sessions?":"Sign "+username+" out of all rooms?"))
          saveAccount({action,username,revision},action==="delete"?"Account deleted.":"Signed out everywhere.");
      };
    }
    $("toggleShared").onclick=()=>{
      const room=directory.rooms.find(r=>r.code===$("sharedRoom").value);
      if(room&&confirm($("toggleShared").textContent+"?"+(room.shared?" Current shared logins will end.":"")))
        saveAccount({action:"shared",roomCode:room.code,enabled:!room.shared},"Shared login updated.");
    };
    let deskGeneration=0, setupKeyTimer=null;
    function clearDesk(){
      deskGeneration++;
      clearTimeout(setupKeyTimer);
      for(const id of ["securityPass","securityCode"])$(id).value="";
      for(const id of ["sessions","events","deskStatus","securityInfo","setupKey"])$(id).replaceChildren();
      $("enableOTP").hidden=true;
      $("setupOTP").hidden=true;
      $("disableOTP").hidden=true;
    }
    function deskRow(id,text,label,click){
      const row=document.createElement("div");
      row.className="cast-row";
      row.textContent=text;
      if(label){
        const button=document.createElement("button");
        button.textContent=label;
        button.type="button";
        button.onclick=click;
        row.append(button);
      }
      $(id).append(row);
    }
    async function desk(action="list",fields={}){
      const generation=++deskGeneration, roomCode=state.selectedRoom;
      const stale=()=>generation!==deskGeneration || !isMasterUnlocked() || state.selectedRoom!==roomCode;
      $("deskStatus").textContent="Loading…";
      try{
        const {data}=await httpsCallable(functions,"accessDesk")({roomCode,action,...fields});
        if(stale())return;
        if(action!=="list"){
          return desk();
        }
        for(const id of ["sessions","events"])$(id).replaceChildren();
        $("deskStatus").textContent="Updated "+new Date().toLocaleTimeString();
        $("securityInfo").textContent=data.otp?"Authenticator enabled. Use a fresh code for security changes.":"Authenticator off";
        $("setupOTP").hidden=!!data.otp;
        $("disableOTP").hidden=!data.otp;
        for(const s of data.sessions||[]){
          const label=s.scope+" · "+(s.username||"Device")+" · "+s.id.slice(-8)+(s.id===state.uid?" (this device)":"");
          deskRow("sessions",label+" · expires "+new Date(s.expiresAt).toLocaleString(),"Sign out",()=>{
            if(confirm("Sign out "+label+"?"))desk("revoke",{target:s.id,scope:s.scope});
          });
        }
        for(const event of data.events||[]){
          const who=event.username||event.uid.slice(-8);
          deskRow("events",[new Date(event.at).toLocaleString(),event.room||"Master",event.action,who,event.detail].filter(Boolean).join(" · "));
        }
        if(!data.events?.length)$("events").textContent="No recent events.";
      }catch(e){if(!stale())$("deskStatus").textContent=e.message}
    }
    $("desk").ontoggle=()=>{if($("desk").open)desk();else clearDesk()};
    $("refreshDesk").onclick=()=>desk();
    for(const [id,action] of [["setupOTP","prepare"],["enableOTP","enable"],["disableOTP","disable"]]){
      $(id).onclick=async()=>{
        const currentPassword=$("securityPass").value,code=$("securityCode").value.trim();
        if(!currentPassword)return $("securityPass").focus();
        if(action!=="prepare"&&!confirm((action==="enable"?"Enable authenticator":"Disable authenticator")+" and end all Master Admin sessions?"))return;
        const generation=deskGeneration;
        $(id).disabled=true;
        try{
          const {data}=await httpsCallable(functions,"configureSecurity")({currentPassword,code,action});
          if(action==="prepare"){
            if(generation!==deskGeneration||!isMasterUnlocked())return;
            $("setupKey").textContent="Add this time-based key to your authenticator within ten minutes, then enter the six-digit code above. Keep the key private. "+data.secret;
            $("enableOTP").hidden=false;
            clearTimeout(setupKeyTimer);
            setupKeyTimer=setTimeout(()=>{
              if(generation!==deskGeneration)return;
              $("setupKey").replaceChildren();
              $("enableOTP").hidden=true;
            },600000);
          }else {closeControlCenter();location.reload()}
        }catch(e){showToast(e.message,"err")}
        finally{$(id).disabled=false;$("securityCode").value="";if(action!=="prepare")$("securityPass").value=""}
      };
    }

    function publishing(slide) {
      const options=document.createElement("details");
      options.className="cast-options";
      const summary=document.createElement("summary");
      summary.textContent=slide.pending?"Pending review · Review slide":"Publish to more rooms";
      if(slide.pending)summary.className="review-flag";
      options.append(summary);
      const review=document.createElement("button");
      review.textContent=slide.pending?"Approve for playback":"Hold for review";
      review.type="button";
      review.onclick=()=>{
        if(confirm(review.textContent+" in "+state.selectedRoom+"?"))editSlide(slide,{pending:!slide.pending});
      };
      options.append(review);
      if(slide.pending)return options;
      const source=state.selectedRoom;
      const targets=[];
      for(const {id} of state.rooms){
        if(id===source)continue;
        const field=document.createElement("label"), check=document.createElement("input");
        check.type="checkbox";field.style.display="block";field.append(check," "+id);
        options.append(field);targets.push({id,check});
      }
      if(!targets.length){summary.textContent="Publishing options";return options;}
      const send=document.createElement("button");
      send.type="button";send.textContent="Publish independent copies";
      send.onclick=async()=>{
        const selected=targets.filter(t=>t.check.checked);
        if(!selected.length||!confirm("Publish a new copy with this schedule to "+selected.map(t=>t.id).join(", ")+"?"))return;
        send.disabled=true;
        let sent=0;
        try{
          const url=new URL(slide.url);
          if(url.origin!=="https://firebasestorage.googleapis.com"||!url.pathname.startsWith("/v0/b/"+FIREBASE_CONFIG.storageBucket+"/o/"))throw Error("Check source image.");
          const response=await fetch(url,{referrerPolicy:"no-referrer"});
          if(!response.ok)throw Error("Cannot load source image.");
          const blob=await response.blob();
          for(const target of selected){
            if(!isMasterUnlocked()||state.selectedRoom!==source)throw Error("Source room changed.");
            const storagePath="artifacts/"+APP_ID+"/public/rooms/"+target.id+"/"+crypto.randomUUID()+"_copy";
            const ref=storageRef(storage,storagePath);
            await uploadBytesResumable(ref,blob,{contentType:blob.type});
            const copy={};
            for(const key of ["caption","description","fileName","starts","ends","from","to","days","seconds","countdown"])
              if(slide[key]!==undefined)copy[key]=slide[key];
            try {
              await addDoc(collection(db,...roomPath(target.id),"photos"),{...copy,url:await getDownloadURL(ref),
                storagePath,source:"master-copy",uid:state.uid,timestamp:Date.now(),createdAt:serverTimestamp()});
            } catch (writeErr) {
              deleteObject(ref).catch(() => {});
              throw writeErr;
            }
            target.check.checked=false;sent++;
          }
          showToast("Published to "+sent+" rooms.","ok");
        }catch(e){showToast("Published to "+sent+" of "+selected.length+". "+e.message,"err")}
        finally{send.disabled=false}
      };
      options.append(send);
      return options;
    }

    function queuedControls(slide){
      const room=state.selectedRoom;
      return Cast.replacementPanel(slide,true,true,async approve=>{
        if(room!==state.selectedRoom)return;
        const ref=doc(db,...roomPath(room),"photos",slide.id);
        try{
          await runTransaction(db,tx=>Cast.changeQueue(tx,ref,slide,state.uid,approve));
          showToast(approve?"Replacement approved.":"Replacement canceled.","ok");
        }catch(e){showToast(e.message,"err")}
      });
    }
    function scheduleEditor(slide){
      const box=document.createElement("details");
      const start=slide.starts||0,end=slide.ends||0;
      const label=slide.pending?"Pending review":Cast.status(slide)==="Scheduled"?"Scheduled":end&&end<=Date.now()?"Expired":start>Date.now()?"Scheduled":end?"Ends "+new Date(end).toLocaleString():"Always on";
      box.innerHTML='<summary>Description &amp; schedule · </summary><label>Description<textarea class="edit-description" rows="2" maxlength="500"></textarea></label><div class="tools"><label>Start <input type="datetime-local"></label><label>End <input type="datetime-local"></label><button type="button">Save details</button></div><small>Local time · Leave blank for no limit</small>';
      box.firstChild.append(label);
      const description=box.querySelector("textarea");
      description.value=slide.description||"";
      const [a,b]=box.querySelectorAll("input");
      function local(t){return t?new Date(t-new Date(t).getTimezoneOffset()*60000).toISOString().slice(0,16):""}
      a.value=local(start); b.value=local(end);
      const readOptions=Cast.options(box,slide);
      box.querySelector("button").onclick=()=>{
        const starts=a.value?Date.parse(a.value):0, ends=b.value?Date.parse(b.value):0;
        if(!a.validity.valid||!b.validity.valid||(ends&&starts>=ends))return showToast("Check the start and end times.","err");
        let extra;
        try{extra=readOptions()}catch(e){return showToast(e.message,"err")}
        editSlide(slide,{...extra,starts,ends,description:description.value.trim()});
      };
      if(end && end<=Date.now()){
        const resume=document.createElement("button");
        resume.type="button";
        resume.textContent="Show again";
        resume.onclick=()=>editSlide(slide,{starts:0,ends:0});
        box.querySelector(".tools").append(resume);
      }
      return box;
    }
    function editSlide(slide,patch){
      const ref=doc(db,...roomPath(state.selectedRoom),"photos",slide.id);
      return revise(ref,patch,state.uid,patch.pending===false?slide:null).then(()=>{
        const r = [...$("slideEditorList").querySelectorAll(".slide-row[data-slide-id]")].find(el => el.dataset.slideId === slide.id);
        if (r) delete r.dataset.dirty;
        showToast("Slide updated","ok");
      }).catch(e=>showToast(e.message,"err"));
    }
    let imageCleanupPlan=null, imageCleanupRequest=0;
    function resetImageCleanup(){
      imageCleanupRequest++;
      imageCleanupPlan=null;
      $("scanUnusedImages").disabled=false;
      $("scanUnusedImages").textContent="Scan unused images";
      $("deleteUnusedImages").hidden=true;
      $("deleteUnusedImages").disabled=false;
      $("unusedImageStatus").textContent="";
    }
    async function manageUnusedImages(deleting){
      const roomCode=state.selectedRoom,scan=$("scanUnusedImages"),remove=$("deleteUnusedImages");
      const status=$("unusedImageStatus"),plan=imageCleanupPlan;
      if(!roomCode||!isMasterUnlocked()||scan.disabled)return;
      if(deleting&&(!plan?.count||!confirm(`Permanently delete up to ${plan.count} unused images from ${roomCode}? This cannot be undone.`)))return;
      const id=++imageCleanupRequest;
      scan.disabled=remove.disabled=true;
      status.textContent=deleting?"Rechecking and deleting unused images…":"Scanning room images…";
      try{
        const {data}=await httpsCallable(functions,"cleanUnusedSlideImages")(deleting
          ? {action:"delete",roomCode,previewId:plan.previewId}
          : {action:"preview",roomCode,...(plan?.nextPageToken?{pageToken:plan.nextPageToken}:{})});
        if(id!==imageCleanupRequest)return;
        if(deleting){
          imageCleanupPlan=null;
          scan.textContent="Scan unused images";
          remove.hidden=true;
          status.textContent=`Deleted ${data.deleted}. Skipped ${data.skipped}. Failed ${data.failed}.`;
        }else{
          imageCleanupPlan=data;
          scan.textContent=data.nextPageToken?"Scan next batch":"Scan unused images";
          remove.hidden=!data.count;
          const size=new Intl.NumberFormat(undefined,{maximumFractionDigits:2}).format(data.bytes/1e6);
          status.textContent=data.count?`Found ${data.count} unused images (${size} MB) in this batch.`:"No unused images found in this batch.";
        }
      }catch(error){
        if(id!==imageCleanupRequest)return;
        imageCleanupPlan=null;
        remove.hidden=true;
        scan.textContent="Scan unused images";
        status.textContent=error.message||"Image cleanup could not finish. Scan again.";
      }finally{
        if(id===imageCleanupRequest)scan.disabled=remove.disabled=false;
      }
    }

    const { archiveButton, drawHistory } = WaltonCast.createRecoveryTools({
      getRoom: () => state.selectedRoom,
      getUid: () => state.uid,
      getDb: () => db,
      getStorage: () => storage,
      roomPath,
      fs: { doc, collection, getDocsFromServer, runTransaction, serverTimestamp },
      st: { storageRef, deleteObject },
      showToast,
      changeArchive: (roomCode,slide,restoring) => httpsCallable(functions,"slideArchive")({
        roomCode, slideId:slide.id, action:restoring?"restore":"archive"
      }),
      expiredControls(slide,info,actions){
        info.append(scheduleEditor(slide));
        if(slide.replacement)info.append(queuedControls(slide));
        const button=document.createElement("button");
        button.type="button";
        button.textContent="Move to bin";
        button.onclick=()=>deleteSlide(slide);
        actions.append(button);
      }
    });
    function subscribeToRoomSlides(roomCode) {
      if (slidesUnsub) {
        slidesUnsub();
        slidesUnsub = null;
      }
      const photosCol = collection(db, "artifacts", APP_ID, "public", "data", "rooms", roomCode, "photos");
      let stopQueue=()=>{}, visible=[], archived=[];
      const stopArchive=onSnapshot(collection(db,...roomPath(roomCode),"archivedSlides"),snap=>{
        if(roomCode!==state.selectedRoom)return;
        archived=snap.docs.map(item=>({...item.data(),id:item.id}));
        drawHistory(visible,archived);
      },error=>showToast(error.message||"Could not load archived slides.","err"));
      const stopSlides=onSnapshot(photosCol, snap => {
        if (roomCode !== state.selectedRoom) return;
        const items = [];
        snap.forEach(d => {
          const data = d.data();
          if (data && data.url) items.push({ ...data, id: d.id });
        });

        items.sort((a, b) => {
          const ao = typeof a.order === "number" ? a.order : Number.MAX_SAFE_INTEGER;
          const bo = typeof b.order === "number" ? b.order : Number.MAX_SAFE_INTEGER;
          if (ao !== bo) return ao - bo;
          return (a.timestamp || 0) - (b.timestamp || 0);
        });

        function project(){
          stopQueue();
          if(roomCode!==state.selectedRoom)return;
          const now=Date.now();
          visible=items.map(x=>Cast.effective(x,now));
          drawHistory(visible,archived);
          state.slides=visible.filter(x=>!x.trashed&&Cast.status(x,now)!=="Expired");
          renderSlideEditor();
          stopQueue=Cast.watchSlideChanges(visible,project,now);
        }
        project();
      }, err => {
        console.error("Slides listener error:", err);
        showToast(`Sync error (${err.code || "error"}).`, "err");
      });
      slidesUnsub=()=>{stopSlides();stopArchive();stopQueue()};
    }

    async function persistSlideOrder(orderedSlides, prevOrderById) {
      const roomCode = state.selectedRoom;
      if (!db || !state.uid || !roomCode) return true;
      const changed = orderedSlides.map((s, i) => ({ s, i })).filter(({ s, i }) => prevOrderById.get(s.id) !== i);
      if (!changed.length) return true;
      try {
        for (let offset = 0; offset < changed.length; offset += 500) {
          const batch = writeBatch(db);
          for (const { s, i } of changed.slice(offset, offset + 500)) {
            const ref = doc(db, "artifacts", APP_ID, "public", "data", "rooms", roomCode, "photos", s.id);
            batch.update(ref, { order: i, uid: state.uid });
          }
          await batch.commit();
        }
        showToast("Slide order saved.", "ok");
        return true;
      } catch (err) {
        console.error("Reorder error:", err);
        showToast(`Order may have saved partially (${err.code || "error"}). Reloading saved order.`, "err");
        return false;
      }
    }

    async function moveSlide(fromIdx, toIdx) {
      if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || fromIdx >= state.slides.length || toIdx >= state.slides.length) return;
      const room = state.selectedRoom;
      const prevSlides = [...state.slides];
      const prevOrderById = new Map(prevSlides.map(s => [s.id, s.order]));
      const reordered = [...state.slides];
      const [moved] = reordered.splice(fromIdx, 1);
      reordered.splice(toIdx, 0, moved);
      reordered.forEach((s, i) => { s.order = i; });
      state.slides = reordered;
      renderSlideEditor();
      const ok = await persistSlideOrder(reordered, prevOrderById);
      if (!ok) {
        if(room === state.selectedRoom && isMasterUnlocked()){
          // Earlier batches may already have committed. Let the listener
          // rebuild the order from Firestore instead of restoring stale rows.
          subscribeToRoomSlides(room);
        }
      }
    }

    async function updateSlideCaption(slide, newCaption) {
      const roomCode = state.selectedRoom;
      try {
        const ref = doc(db, "artifacts", APP_ID, "public", "data", "rooms", roomCode, "photos", slide.id);
        await revise(ref,{caption:newCaption.trim()},state.uid);
        showToast("Caption saved.", "ok");
      } catch (err) {
        console.error("Caption update error:", err);
        showToast(`Save failed (${err.code || "error"}).`, "err");
      }
    }

    async function deleteSlide(slide) {
      if(!confirm("Move “"+(slide.caption||slide.fileName||slide.id)+"” to the recycle bin?"))return;
      const roomCode = state.selectedRoom;
      try {
        await revise(doc(db,...roomPath(roomCode),"photos",slide.id),{trashed:Date.now()},state.uid);
        showToast("Moved to recycle bin.","ok");
      } catch (err) {
        console.error("Delete slide error:", err);
        showToast(`Delete failed (${err.code || "error"}).`, "err");
      }
    }

    let dragFromIdx = null;

    function renderSlideEditor() {
      const list = $("slideEditorList");
      $("slideCount").textContent = String(state.slides.length);

      const preservedRows = new Map();
      const openDetails = new Map();
      list.querySelectorAll(".slide-row[data-slide-id]").forEach(existing => {
        const id = existing.dataset.slideId;
        if (existing.dataset.dirty === "1") preservedRows.set(id, existing);
        const openIdx = [];
        existing.querySelectorAll("details").forEach((d, i) => { if (d.open) openIdx.push(i); });
        if (openIdx.length) openDetails.set(id, openIdx);
      });

      list.replaceChildren();

      if (state.slides.length === 0) {
        const empty = document.createElement("div");
        empty.className = "helper-text";
        empty.style.cssText = "text-align:center; padding:24px 8px;";
        empty.append("No slides in ");
        const strong = document.createElement("strong");
        strong.textContent = state.selectedRoom;
        empty.append(strong, " yet. Upload an image above, or send slides from WaltonCast Studio.");
        list.append(empty);
        return;
      }

      state.slides.forEach((slide, idx) => {
        const kept = preservedRows.get(slide.id);
        if (kept) {
          kept.dataset.idx = String(idx);
          const btns = kept.querySelectorAll(".slide-controls .icon-btn");
          if (btns[0]) btns[0].disabled = idx === 0;
          if (btns[1]) btns[1].disabled = idx === state.slides.length - 1;
          list.append(kept);
          return;
        }

        const row = document.createElement("div");
        row.className = "slide-row";
        row.draggable = true;
        row.dataset.idx = String(idx);
        row.dataset.slideId = slide.id;
        row.addEventListener("input", () => { row.dataset.dirty = "1"; });
        row.addEventListener("change", () => { row.dataset.dirty = "1"; });

        const handle = document.createElement("span");
        handle.className = "drag-handle";
        handle.setAttribute("aria-hidden", "true");
        handle.title = "Drag to reorder";

        // Desktop HTML5 drag-and-drop
        row.addEventListener("dragstart", e => {
          const curIdx = Number(row.dataset.idx);
          dragFromIdx = curIdx;
          row.classList.add("dragging");
          if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", String(curIdx));
          }
        });
        row.addEventListener("dragover", e => {
          e.preventDefault();
          const curIdx = Number(row.dataset.idx);
          if (dragFromIdx === null || dragFromIdx === curIdx) return;
          const rect = row.getBoundingClientRect();
          const above = (e.clientY - rect.top) < rect.height / 2;
          row.classList.toggle("drop-above", above);
          row.classList.toggle("drop-below", !above);
        });
        row.addEventListener("dragleave", () => {
          row.classList.remove("drop-above", "drop-below");
        });
        row.addEventListener("drop", async e => {
          e.preventDefault();
          const curIdx = Number(row.dataset.idx);
          const isAbove = row.classList.contains("drop-above");
          row.classList.remove("drop-above", "drop-below");
          const from = dragFromIdx;
          dragFromIdx = null;
          if (from === null || from === curIdx) return;
          let target = isAbove ? curIdx : curIdx + 1;
          if (from < target) target -= 1;
          await moveSlide(from, target);
        });
        row.addEventListener("dragend", () => {
          dragFromIdx = null;
          list.querySelectorAll(".slide-row").forEach(el => {
            el.classList.remove("dragging", "drop-above", "drop-below");
          });
        });

        // Image Thumbnail
        const freshUrl = slide.timestamp ? `${slide.url}${slide.url.includes("?") ? "&" : "?"}ts=${slide.timestamp}` : slide.url;
        const thumb = document.createElement("img");
        thumb.className = "media-thumb";
        thumb.src = freshUrl;
        const preview = WaltonCast.slidePreviewButton(thumb, slide.caption || slide.fileName || "Slide");

        // Caption & metadata editor
        const fields = document.createElement("div");
        fields.className = "slide-fields";

        const capRow = document.createElement("div");
        capRow.className = "slide-caption-row";

        const capInput = document.createElement("input");
        capInput.type = "text";
        capInput.className = "slide-caption-input";
        capInput.value = slide.caption || "";
        capInput.placeholder = "Slide caption…";
        capInput.setAttribute("aria-label", `Caption for slide #${idx + 1}`);

        const saveCapBtn = document.createElement("button");
        saveCapBtn.type = "button";
        saveCapBtn.className = "btn-primary";
        saveCapBtn.textContent = "Save";
        saveCapBtn.style.padding = "7px 11px";
        saveCapBtn.addEventListener("click", async () => {
          delete row.dataset.dirty;
          await updateSlideCaption(slide, capInput.value);
        });

        capRow.append(capInput, saveCapBtn);

        const meta = document.createElement("div");
        meta.className = "slide-meta";
        const typeBadge = document.createElement("span");
        typeBadge.className = "badge-img";
        typeBadge.textContent = "Image";

        const tsStr = slide.timestamp
          ? new Date(slide.replacedAt||slide.timestamp).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
          : "";
        const infoText = document.createElement("span");
        infoText.textContent = `#${idx + 1} · ${slide.fileName || slide.id}${tsStr ? ` · Updated ${tsStr}` : ""}`;

        meta.append(typeBadge, infoText);
        fields.append(capRow, meta, scheduleEditor(slide), publishing(slide));
        if(slide.replacement)fields.append(queuedControls(slide));

        // Action Buttons (Move Up, Move Down, Replace Media, Delete)
        const controls = document.createElement("div");
        controls.className = "slide-controls";

        const upBtn = document.createElement("button");
        upBtn.type = "button";
        upBtn.className = "icon-btn";
        upBtn.textContent = "▲";
        upBtn.title = "Move up";
        upBtn.setAttribute("aria-label", `Move slide #${idx + 1} up`);
        upBtn.disabled = idx === 0;
        upBtn.addEventListener("click", () => { const i = Number(row.dataset.idx); moveSlide(i, i - 1); });

        const downBtn = document.createElement("button");
        downBtn.type = "button";
        downBtn.className = "icon-btn";
        downBtn.textContent = "▼";
        downBtn.title = "Move down";
        downBtn.setAttribute("aria-label", `Move slide #${idx + 1} down`);
        downBtn.disabled = idx === state.slides.length - 1;
        downBtn.addEventListener("click", () => { const i = Number(row.dataset.idx); moveSlide(i, i + 1); });

        const replaceBtn = document.createElement("button");
        replaceBtn.type = "button";
        replaceBtn.textContent = "Replace";
        replaceBtn.title = "Replace image file in place";
        replaceBtn.addEventListener("click", () => {
          if(slide.replacement)return showToast("Cancel the queued replacement first.","err");
          state.replacingSlide = slide;
          $("replaceFileInput").click();
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "btn-danger";
        delBtn.textContent = "Move to bin";
        delBtn.addEventListener("click", () => deleteSlide(slide));

        controls.append(upBtn, downBtn, replaceBtn, archiveButton(slide), delBtn);
        row.append(handle, preview, fields, controls);
        const openIdx = openDetails.get(slide.id);
        if (openIdx) {
          const allDetails = row.querySelectorAll("details");
          openIdx.forEach(i => { if (allDetails[i]) allDetails[i].open = true; });
        }
        list.append(row);
      });
    }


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
      $("mediaFileInput").value="";
      updateQueue();
    }
    function clearUploadDraft(){
      if(uploadBusy)return;
      pendingImages.forEach(discardDraft);
      updateQueue();
    }
    $("clearUpload").onclick=clearUploadDraft;
    $("startUpload").onclick=()=>uploadMediaFiles(pendingImages.map(x=>x.file));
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
    async function uploadMediaFiles(fileList, replaceTarget = null) {
      if(!isMasterUnlocked())return showToast("Unlock Control Center first.","err");
      const roomCode = state.selectedRoom;
      if (!roomCode) return showToast("Select a room first.", "err");
      const files = Array.from(fileList || []);
      if (!files.length) return;

      if(uploadBusy)return showToast("An upload is already in progress.","err");
      $("scheduleError").hidden=true;
      const plans=replaceTarget?[]:pendingImages.map(readPlan);
      if(plans.some(x=>!x))return;
      const uploaded=new Set();
      uploadBusy=true;
      const controls=["mediaFileInput","clearUpload","startUpload"];
      for(const id of controls)$(id).disabled=true;
      pendingImages.forEach(x=>x.card.disabled=true);
      $("uploadProgressWrap").hidden = false;
      const baseOrder = state.slides.length;
      try {

        for (let i = 0; i < files.length; i++) {
          if (!isMasterUnlocked()) {
            showToast("Control Center locked. Remaining uploads stopped.", "err");
            break;
          }
          const file = files[i];
          if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
            showToast(`Skipped "${file.name}" (JPG, PNG, WebP or GIF only).`, "err");
            continue;
          }
          if (file.size === 0 || file.size >= MAX_IMAGE_BYTES) {
            showToast(`Skipped "${file.name}" (image must be between 1 B and 15 MB).`, "err");
            continue;
          }
  
          const safeName = `${crypto.randomUUID()}_${file.name.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
          const storagePath = `artifacts/${APP_ID}/public/rooms/${roomCode}/${safeName}`;
          const sRef = storageRef(storage, storagePath);
  
          $("uploadStatusText").textContent = `Uploading ${i + 1}/${files.length}: ${file.name}…`;
          $("uploadProgressBar").style.width = "0%";
  
          let uploadedBlob = false;
          try {
            await new Promise((resolve, reject) => {
              const task = uploadBytesResumable(sRef, file, {
                contentType: file.type,
                cacheControl: "no-cache, max-age=0",
                customMetadata: {
                  uid: state.uid,
                  source: "master-admin"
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
  
            if (replaceTarget) {
              const docRef = doc(db, "artifacts", APP_ID, "public", "data", "rooms", roomCode, "photos", replaceTarget.id);
              await revise(docRef, {
                url,
                replacedAt:0,
                storagePath,
                fileName: file.name,
                uid: state.uid,
                timestamp: Date.now(),
                updatedAt: serverTimestamp()
              }, state.uid);
              uploaded.add(i);
              break;
            } else {
              await addDoc(collection(db, "artifacts", APP_ID, "public", "data", "rooms", roomCode, "photos"), {
                url,
                storagePath,
                fileName: file.name,
                uid: state.uid,
                source: "master-admin",
                order: baseOrder + i,
                timestamp: Date.now(),
                ...plans[i],
                createdAt: serverTimestamp()
              });
            }
            uploaded.add(i);
          } catch (err) {
            if (uploadedBlob) deleteObject(sRef).catch(() => {});
            console.error("Media upload error:", err);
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
      $("replaceFileInput").value="";
      state.replacingSlide=null;
      if(replaceTarget){
        if(uploaded.size)showToast("Slide replaced!","ok");
        return;
      }
      if(roomCode!==state.selectedRoom){clearUploadDraft();return;}
      if(uploaded.size!==files.length){
        pendingImages.forEach((item,i)=>{if(uploaded.has(i))discardDraft(item)});
        updateQueue();
        $("scheduleError").textContent="Uploaded "+uploaded.size+" of "+files.length+". Check the remaining images and try again.";
        $("scheduleError").hidden=false;
        return;
      }
      clearUploadDraft();
      showToast(plans.every(x=>x.starts>Date.now())?"Upload complete. Playback scheduled.":"Upload complete!", "ok");
    }

    async function forceRefreshDisplays() {
      const roomCode = state.selectedRoom;
      if (!roomCode || state.slides.length === 0) return;
      try {
        const now = Date.now();
        for (let offset = 0; offset < state.slides.length; offset += 500) {
          const batch = writeBatch(db);
          state.slides.slice(offset, offset + 500).forEach((s, i) => {
            const ref = doc(db, "artifacts", APP_ID, "public", "data", "rooms", roomCode, "photos", s.id);
            batch.update(ref, {
              timestamp: now + offset + i,
              uid: state.uid
            });
          });
          await batch.commit();
        }
        showToast("Triggered live reload on connected displays!", "ok");
      } catch (err) {
        console.error(err);
        showToast(`Could not trigger refresh (${err.code || "error"}).`, "err");
      }
    }

    /* ---------------- Firebase Initialization ---------------- */
    async function initFirebase() {
      try {
        const app = initializeApp(FIREBASE_CONFIG);
        auth = getAuth(app);
        db = getFirestore(app);
        storage = getStorage(app);

        functions = getFunctions(app);
        await auth.authStateReady();
        const user = auth.currentUser || (await signInAnonymously(auth)).user;
        state.uid = user.uid;
        setConn("Live Sync", "live");

        // Check Master Admin initialization & session status via Cloud Function
        const statusRes = await httpsCallable(functions, "getMasterStatus")({});
        $("otpLabel").hidden=!statusRes.data?.otp;
        state.canInitialize = statusRes.data?.canInitialize === true;
        state.masterInitialized = Boolean(statusRes.data && statusRes.data.initialized);
        state.masterUnlocked = Boolean(statusRes.data && statusRes.data.sessionValid);
        updateGateUI();
        sessionStart.finish();

        if (isMasterUnlocked()) {
          await refreshRoomListFromServer(state.selectedRoom || DEFAULT_ROOM, true);
        }
      } catch (err) {
        sessionStart.problem();
        console.error("Firebase init error:", err);
        setConn(`Auth Error (${err.code || "err"})`, "err");
        showToast(`Firebase connection failed (${err.code || "error"}).`, "err");
      }
    }

    /* ---------------- Event Wiring ---------------- */
    function initEvents() {
      // Master Admin Gate form (Server-Side PBKDF2 Verification)
      $("masterGateForm").addEventListener("submit", async e => {
        e.preventDefault();
        const errEl = $("gateErr");
        errEl.hidden = true;

        const pass = $("masterPassInput").value.trim();
        if (pass.length < 6) {
          errEl.textContent = "Master password must be at least 6 characters.";
          errEl.hidden = false;
          return;
        }

        if (!state.masterInitialized) {
          const confirmPass = $("masterConfirmInput").value.trim();
          if (pass !== confirmPass) {
            errEl.textContent = "Passwords do not match.";
            errEl.hidden = false;
            return;
          }
        }

        const btn = $("masterSubmitBtn");
        btn.disabled = true;
        try {
          const remember = $("rememberMasterCheck").checked;
          await setPersistence(auth, remember ? browserLocalPersistence : browserSessionPersistence);
          await httpsCallable(functions, "unlockMasterAdmin")({password:pass, code:$("otp").value.trim(), remember});
          $("otp").value="";
          const wasInit = state.masterInitialized;
          state.masterInitialized = true;
          state.masterUnlocked = true;
          $("masterPassInput").value = "";
          $("masterConfirmInput").value = "";
          updateGateUI();
          await refreshRoomListFromServer(state.selectedRoom || DEFAULT_ROOM, true);
          showToast(wasInit ? "Control Center unlocked!" : "Master Admin password created!", "ok");
        } catch (err) {
          console.error(err);
          errEl.textContent = err.message || "Incorrect Master Admin password.";
          errEl.hidden = false;
        } finally {
          btn.disabled = false;
        }
      });

      $("lockMasterBtn").addEventListener("click", async () => {
        const btn = $("lockMasterBtn");
        if (btn.disabled) return;
        btn.disabled = true;
        try {
          await httpsCallable(functions, "lockMasterAdmin")({});
        } catch {
          btn.disabled = false;
          return showToast("Server sign-out failed. Reconnect and try again.", "err");
        }
        state.masterUnlocked = false;
        updateGateUI();
        btn.disabled = false;
        showToast("Control Center locked.");
      });

      // Change Master Password (Server-Side Verification)
      $("saveMasterPassBtn").addEventListener("click", async () => {
        const curPass = $("curMasterPassInput").value.trim();
        const newPass = $("newMasterPassInput").value.trim();
        if (!curPass) return showToast("Enter your current Master Password first.", "err");
        if (Array.from(newPass).length < 6) return showToast("New master password must be at least 6 characters.", "err");
        if (newPass !== $("confirmMaster").value.trim()) return showToast("Master passwords do not match.", "err");
        if (newPass === curPass) return showToast("Choose a different password.", "err");
        if (!confirm("Change the Master Password and sign out all Control Center sessions, including this one?")) return;
        $("saveMasterPassBtn").disabled = true;
        try {
          await httpsCallable(functions, "changeMasterPassword")({
            currentPassword: curPass,
            newPassword: newPass
          });
          $("curMasterPassInput").value = "";
          $("newMasterPassInput").value = "";
          closeControlCenter();
          showToast("Master Password updated. Sign in again.", "ok");
        } catch (err) {
          console.error(err);
          showToast(err.message || "Failed to update Master Password.", "err");
        } finally {
          $("curMasterPassInput").value = "";
          $("saveMasterPassBtn").disabled = false;
        }
      });

      // Rooms
      bindRoomPickers();
      $("createRoomForm").addEventListener("submit", async e => {
        e.preventDefault();
        await createRoom($("newRoomNameInput").value, $("newRoomType").value);
      });
      $("saveRoomType").addEventListener("click", async () => {
        const roomCode = state.selectedRoom;
        if (!roomCode || !isMasterUnlocked()) return;
        const roomType = $("roomType").value;
        const storeNumber = $("roomStore").value.trim();
        if (!/^[0-9]{1,6}$/.test(storeNumber) || Number(storeNumber)===0)
          return showToast("Enter a store number with 1–6 digits.", "err");
        const previous = state.rooms.find(r=>r.id===roomCode)?.storeNumber;
        if (previous !== String(Number(storeNumber)) &&
            !confirm(`Move ${roomCode} to store ${storeNumber}? The previous store’s leads will lose access to this room. The new store’s leads will gain access.`)) return;
        const button = $("saveRoomType");
        button.disabled = true;
        try {
          await httpsCallable(functions, "setRoomType")({roomCode, roomType, storeNumber, name:$("roomDisplayName").value.trim()||undefined});
          await refreshRoomListFromServer();
          showToast(`Room settings saved for ${roomCode}.`, "ok");
          await offerStoreLead(roomCode);
        } catch (err) {
          showToast(err.message || "Could not save room settings.", "err");
        } finally {
          button.disabled = false;
        }
      });
      $("renameRoomBtn").addEventListener("click", renameSelectedRoom);
      $("resetRoomPassBtn").addEventListener("click", resetSelectedRoomPassword);
      $("deleteRoomBtn").addEventListener("click", deleteSelectedRoom);
      $("scanUnusedImages").onclick=()=>manageUnusedImages(false);
      $("deleteUnusedImages").onclick=()=>manageUnusedImages(true);

      // Media Dropzone & Replace
      const dz = $("mediaDropzone");
      dz.addEventListener("click", () => $("mediaFileInput").click());
      dz.addEventListener("keydown", e => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("mediaFileInput").click(); }
      });
      $("mediaFileInput").addEventListener("change", e => stageImages(e.target.files));
      dz.addEventListener("dragover", e => { e.preventDefault(); dz.classList.add("dragover"); });
      dz.addEventListener("dragleave", () => dz.classList.remove("dragover"));
      dz.addEventListener("drop", e => {
        e.preventDefault();
        dz.classList.remove("dragover");
        stageImages(e.dataTransfer.files);
      });

      $("replaceFileInput").addEventListener("change", e => {
        if (state.replacingSlide) {
          uploadMediaFiles(e.target.files, state.replacingSlide);
        }
      });

      $("bumpAllTimestampsBtn").addEventListener("click", forceRefreshDisplays);
      document.querySelectorAll("[data-cc-tab]").forEach(btn => {
        btn.addEventListener("click", () => {
          setControlTab(btn.dataset.ccTab);
          btn.scrollIntoView?.({ behavior: "smooth", inline: "center", block: "nearest" });
        });
      });
      setControlTab("tvs");
    }

    let activeControlTab = "tvs";
    let lastRoomTab = "tvs";
    function setControlTab(tab) {
      activeControlTab = tab;
      if (["tvs","slides","room-settings"].includes(tab)) lastRoomTab = tab;
      document.querySelectorAll("[data-cc-tab]").forEach(btn => {
        btn.setAttribute("aria-selected", String(btn.dataset.ccTab === tab));
      });
      document.querySelectorAll("[data-cc-pane]").forEach(pane => {
        pane.hidden = pane.dataset.ccPane !== tab;
      });

      if ($("accounts")) $("accounts").open = tab === "accounts";
      if ($("desk")) $("desk").open = tab === "security";
      if ($("bgLibrary")) $("bgLibrary").open = tab === "backgrounds";
    }

    function bootAdmin() {
      initEvents();
      initFirebase();
    }

    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", bootAdmin, { once: true });
    } else {
      bootAdmin();
    }
  
