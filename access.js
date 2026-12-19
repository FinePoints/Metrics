import {initializeApp} from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js";
import {initializeAuth,inMemoryPersistence,browserSessionPersistence,browserLocalPersistence,
  signInAnonymously,sendSignInLinkToEmail,isSignInWithEmailLink,signInWithEmailLink}
  from "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js";
import {getFunctions,httpsCallable} from "https://www.gstatic.com/firebasejs/11.6.1/firebase-functions.js";

const config = {apiKey:"AIzaSyBe-EAaMUmlruFWCiHQLQ3vND_NPOVwwdc",authDomain:"opdslide.firebaseapp.com",
  projectId:"opdslide",appId:"1:967593619687:web:6f336b6f1112d5d0cd7242"};
const $ = id=>document.getElementById(id);
const link = location.href;
const params = new URL(link).searchParams;
const recovery = params.get("to")==="admin";
const display = params.get("to")==="display";
const auth = initializeAuth(initializeApp(config,"wc-mail"),{persistence:inMemoryPersistence});
const finish = isSignInWithEmailLink(auth,link);
const clean = new URL("access.html",location.href);
clean.searchParams.set("to",recovery?"admin":display?"display":"studio");
if (finish) history.replaceState(null,"",clean);
$("room").value = params.get("room")||"";
$("back").href = recovery?"admin.html":display?"display.html":"index.html";
$("manager").hidden = recovery;
$("room").required = !recovery;
$("reset").hidden = !(finish && recovery);
$("password").required = $("repeat").required = recovery && finish;
if (recovery) {
  $("title").textContent="Recover Master Admin";
  $("intro").textContent="Use the recovery address saved in Control Center. Resetting will sign out every Master Admin.";
}
if (finish) {
  $("intro").textContent="Confirm the address that received this link.";
  $("send").textContent=recovery?"Reset Master Password":"Sign in";
}
$("access").onsubmit = async e=>{
  e.preventDefault();
  const email = $("email").value.trim();
  const room = $("room").value.trim().toUpperCase();
  const remember = $("remember").checked;
  const status = $("status");
  if (!recovery && !/^[A-Z0-9_-]{2,128}$/.test(room)) return;
  $("send").disabled=true;
  status.textContent="Please wait…";
  try {
    if (!finish) {
      if (!recovery) clean.searchParams.set("room",room);
      await sendSignInLinkToEmail(auth,email,{url:clean.href,handleCodeInApp:true});
      status.textContent="Check your inbox. Only an authorized address can complete sign-in.";
      return;
    }
    if (recovery && ($("password").value!==$("repeat").value || Array.from($("password").value.trim()).length<6))
      throw Error("Enter matching passwords of at least six characters.");
    if (recovery && !confirm("Reset the Master Password and sign out all Control Center sessions?")) return;
    const user = (await signInWithEmailLink(auth,email,link)).user;
    const proof = await user.getIdToken();
    const app = initializeApp(config,recovery?"wc-reset":remember?"room-remember-v3":"room-tab-v3");
    const device = initializeAuth(app,{persistence:recovery?inMemoryPersistence:remember?browserLocalPersistence:browserSessionPersistence});
    await device.authStateReady();
    if (!device.currentUser) await signInAnonymously(device);
    await httpsCallable(getFunctions(app),"emailAccess")({proof,roomCode:room,
      action:recovery?"recover":"login",code:$("code").value.trim(),newPassword:$("password").value});
    if (recovery) return location.replace("admin.html");
    if (remember) {
      localStorage.setItem("sm_slideshow_room",room);
      sessionStorage.removeItem("sm_tab_room_v3");
    } else {
      localStorage.removeItem("sm_slideshow_room");
      sessionStorage.setItem("sm_tab_room_v3",room);
    }
    localStorage.setItem("sm_slideshow_remember",remember?"1":"0");
    localStorage.setItem("sm_room_login_v3",remember?"1":"0");
    location.replace(display?"display.html?room="+encodeURIComponent(room):"index.html");
  } catch (err) {
    status.textContent=err.code==="auth/operation-not-allowed"?"Email links need to be enabled by your Firebase administrator.":
      finish?"Could not complete access. Check the address, permissions and any authenticator code. Request a new link.":"Email could not be sent. Check your address and try again later.";
  } finally { $("send").disabled=false; }
};
