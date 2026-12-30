import {initializeApp,getApps} from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js";
import {initializeAuth,getAuth,inMemoryPersistence,browserSessionPersistence,browserLocalPersistence,
  signInAnonymously,updateCurrentUser,signOut} from "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/11.6.1/firebase-functions.js";

const config={apiKey:"AIzaSyBe-EAaMUmlruFWCiHQLQ3vND_NPOVwwdc",authDomain:"opdslide.firebaseapp.com",
  projectId:"opdslide",appId:"1:967593619687:web:6f336b6f1112d5d0cd7242"};
const $=id=>document.getElementById(id);
const params=new URL(location.href).searchParams;
const display=params.get("to")==="display";
$("back").href=display?"display.html":"index.html";
const preferredRoom=params.get("room");
// Keep attempts isolated from a previously remembered login until verification succeeds.
const app=initializeApp(config,"account-check");
const auth=initializeAuth(app,{persistence:inMemoryPersistence});
const login=httpsCallable(getFunctions(app),"accountLogin");
let required=false;
let signedIn;
$("username").addEventListener("input",()=>{
  if(!required)return;
  required=false;
  $("send").textContent="Sign in";
  $("error").textContent="";
});
function getDeviceAuth(name,persistence){
  const existing=getApps().find(a=>a.name===name);
  if(existing)return getAuth(existing);
  return initializeAuth(initializeApp(config,name),{persistence});
}
$("send").disabled=false;
$("login").onsubmit=async e=>{
  e.preventDefault();
  if($("send").disabled)return;
  const username=$("username").value.trim().toLowerCase();
  const password=$("password").value;
  const remember=$("remember").checked;
  const newPassword=$("next").value;
  const error=$("error");
  error.textContent="";
  if(!signedIn&&(required||newPassword||$("repeat").value)){
    $("change").open=true;
    if(!newPassword.trim()||Array.from(newPassword).length<6||newPassword!==$("repeat").value||newPassword===password){
      error.textContent="Enter a different password of at least six characters and confirm it.";
      return;
    }
  }
  $("send").disabled=true;
  try{
    if(!auth.currentUser)await signInAnonymously(auth);
    if(!signedIn){
      const setup=$("storeSetup").hidden ? {} : {
        firstRoomName:$("firstRoom").value.trim(),roomType:$("firstType").value
      };
      const {data}=await login({username,password,newPassword,...setup});
      if(data.setupStore){
        required=data.changeRequired;
        $("loginTitle").textContent="Set up store "+data.setupStore;
        $("setupIntro").textContent="Welcome, "+username+". Create your first room to get started.";
        $("credentials").hidden=$("back").hidden=true;
        $("storeSetup").hidden=$("cancelSetup").hidden=false;
        $("firstRoom").required=true;
        $("change").open=required || !!newPassword;
        $("send").textContent="Create room and sign in";
        if(required)error.textContent="Choose a new password to finish setup.";
        $("firstRoom").focus();
        return;
      }
      if(data.changeRequired){
        required=true;
        $("change").open=true;
        $("next").focus();
        $("send").textContent="Update password and sign in";
        error.textContent="Choose a new password to finish signing in.";
        return;
      }
      if(!data.ok)throw Error("Login failed.");
      signedIn={roomCode:data.roomCode,canGenerate:data.rights.includes("generate")};
      if(data.rooms?.length>1){
        $("loginTitle").textContent="Choose a room";
        $("credentials").hidden=$("change").hidden=$("back").hidden=true;
        $("chooseRoom").hidden=$("cancelSetup").hidden=false;
        const picker=$("roomChoice");
        picker.replaceChildren(...data.rooms.map(room=>new Option(
          room.name===room.code ? room.code+" · Store "+room.storeNumber : room.name+" · "+room.code,room.code
        )));
        picker.value=data.rooms.some(room=>room.code===preferredRoom) ? preferredRoom : data.roomCode;
        $("send").textContent="Open room";
        picker.focus();
        return;
      }
    }
    const target=$("roomChoice").value;
    if(target && target!==signedIn.roomCode){
      const switchRoom=httpsCallable(getFunctions(app),"accountRooms");
      const {data}=await switchRoom({roomCode:signedIn.roomCode,target});
      signedIn=data;
    }
    const {roomCode,canGenerate}=signedIn;
    const device=getDeviceAuth(remember?"room-remember-v3":"room-tab-v3",
      remember?browserLocalPersistence:browserSessionPersistence);
    await device.authStateReady();
    await updateCurrentUser(device,auth.currentUser);
    if(remember){
      sessionStorage.removeItem("sm_tab_room_v3");
      localStorage.setItem("sm_slideshow_room",roomCode);
    }else{
      localStorage.removeItem("sm_slideshow_room");
      sessionStorage.setItem("sm_tab_room_v3",roomCode);
      const remembered=getDeviceAuth("room-remember-v3",browserLocalPersistence);
      await remembered.authStateReady();
      if(remembered.currentUser)await signOut(remembered).catch(()=>{});
    }
    localStorage.setItem("sm_slideshow_remember",remember?"1":"0");
    localStorage.setItem("sm_room_login_v3",remember?"1":"0");
    const page=display||!canGenerate ? "display.html" : "index.html";
    location.replace(page+"?room="+encodeURIComponent(roomCode));
  }catch(err){
    error.textContent=err.code?.startsWith("functions/")?err.message:"Could not sign in. Check your connection and browser storage.";
  }finally{$("send").disabled=false}
};
