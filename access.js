import {initializeApp} from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js";
import {initializeAuth,inMemoryPersistence,browserSessionPersistence,browserLocalPersistence,
  signInAnonymously,updateCurrentUser} from "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/11.6.1/firebase-functions.js";

const config={apiKey:"AIzaSyBe-EAaMUmlruFWCiHQLQ3vND_NPOVwwdc",authDomain:"opdslide.firebaseapp.com",
  projectId:"opdslide",appId:"1:967593619687:web:6f336b6f1112d5d0cd7242"};
const $=id=>document.getElementById(id);
const params=new URL(location.href).searchParams;
const display=params.get("to")==="display";
$("back").href=display?"display.html":"index.html";
$("room").value=params.get("room")||"";
// Keep attempts isolated from a previously remembered login until verification succeeds.
const app=initializeApp(config,"account-check");
const auth=initializeAuth(app,{persistence:inMemoryPersistence});
const login=httpsCallable(getFunctions(app),"accountLogin");
let required=false;
$("send").disabled=false;
$("login").onsubmit=async e=>{
  e.preventDefault();
  if($("send").disabled)return;
  const roomCode=$("room").value.trim().toUpperCase();
  const username=$("username").value.trim().toLowerCase();
  const password=$("password").value.trim();
  const remember=$("remember").checked;
  const newPassword=$("next").value.trim();
  const error=$("error");
  error.textContent="";
  if(required||newPassword||$("repeat").value){
    $("change").open=true;
    if(Array.from(newPassword).length<6||newPassword!==$("repeat").value.trim()||newPassword===password){
      error.textContent="Enter a different password of at least six characters and confirm it.";
      return;
    }
  }
  $("send").disabled=true;
  try{
    if(!auth.currentUser)await signInAnonymously(auth);
    const {data}=await login({roomCode,username,password,newPassword});
    if(data.changeRequired){
      required=true;
      $("change").open=true;
      $("next").focus();
      $("send").textContent="Update password and sign in";
      error.textContent="Choose a new password to finish signing in.";
      return;
    }
    if(!data.ok)throw Error("Login failed.");
    const device=initializeAuth(initializeApp(config,remember?"room-remember-v3":"room-tab-v3"),
      {persistence:remember?browserLocalPersistence:browserSessionPersistence});
    await device.authStateReady();
    await updateCurrentUser(device,auth.currentUser);
    if(remember){
      sessionStorage.removeItem("sm_tab_room_v3");
      localStorage.setItem("sm_slideshow_room",roomCode);
    }else{
      localStorage.removeItem("sm_slideshow_room");
      sessionStorage.setItem("sm_tab_room_v3",roomCode);
    }
    localStorage.setItem("sm_slideshow_remember",remember?"1":"0");
    localStorage.setItem("sm_room_login_v3",remember?"1":"0");
    location.replace(display||!data.rights.includes("generate")?"display.html?room="+encodeURIComponent(roomCode):"index.html");
  }catch(err){
    error.textContent=err.code?.startsWith("functions/")?err.message:"Could not sign in. Check your connection and browser storage.";
  }finally{$("send").disabled=false}
};
