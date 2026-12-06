// ============================================================
// BD Live Chat — AVACS-style chat rooms
// Accounts/profiles/rooms: Google Sheet via Apps Script.
// Live chat transport: Firebase Realtime Database (fast).
// ============================================================
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, signInAnonymously, RecaptchaVerifier, signInWithPhoneNumber } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getDatabase, ref, query, limitToLast, orderByKey, endBefore, set, get, push, remove, update, increment, onValue, onChildAdded, onDisconnect, serverTimestamp, runTransaction } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

const $ = (id) => document.getElementById(id);
(function(){ const hideSplash = () => { const sp = $("splash"); if (!sp || sp.dataset.done) return; sp.dataset.done = 1; sp.classList.add("hide"); setTimeout(() => sp.remove(), 450); };
  setTimeout(hideSplash, 1500); document.addEventListener("DOMContentLoaded", () => { const sp = $("splash"); if (sp) sp.addEventListener("click", hideSplash); }); })();
const BACKEND = window.AVACS_BACKEND_URL;
function setConn(on){ const c = $("connecting"); if (c) c.hidden = !on; }
try { if (localStorage.getItem("avacsbd_session")) setConn(true); } catch (e) {}
const COLORS = ["#1663c7", "#e0342b", "#177245", "#a259d9", "#f08c00", "#e0218a", "#00838f", "#5d4037"];
let DEFAULT_ROOMS = [
  { id: "bangladesh", name: "🇧🇩 Bangladesh", topic: "Bangladeshi adda — sobai welcome" },
  { id: "general", name: "🌍 General Chat", topic: "Talk about anything" },
  { id: "friendship", name: "❤️ Friendship", topic: "Make new friends" },
  { id: "music", name: "🎵 Music Adda", topic: "Songs, lyrics and favourites" },
  { id: "fun", name: "😂 Fun Zone", topic: "Jokes and fun" }
];

let justRegistered = false;
let me = null;            // {username, color, gender, country, about}
let token = null;
let selColor = COLORS[0], selGender = "Male";
let chatMode = null;      // {type:"room", id, name} | {type:"pm", key, other, otherKey}
let listeners = [];
let customRooms = [];

const keyOf = (name) => name.toLowerCase().replace(/[.#$\[\]\/]/g, "_");
function toast(msg){ infoPopup("ℹ️ Notice", esc(msg)); }
function show(view){ ["menu","rooms","chat"].forEach(v => $("view-" + v).hidden = v !== view); document.body.classList.toggle("in-chat", view === "chat"); document.body.classList.toggle("at-menu", view === "menu"); }
function listen(u){ listeners.push(u); return u; }
function clearListeners(){ listeners.forEach(u => { try{ u(); }catch(e){} }); listeners = []; }
let globalListeners = [];
function listenGlobal(u){ globalListeners.push(u); return u; }
function clearGlobalListeners(){ globalListeners.forEach(u => { try{ u(); }catch(e){} }); globalListeners = []; }

// ---------- JSONP call to the Sheet backend ----------
function api(params){
  return new Promise((resolve, reject) => {
    const cb = "avcb_" + Math.random().toString(36).slice(2);
    const qs = Object.entries({ ...params, callback: cb }).map(([k, v]) => k + "=" + encodeURIComponent(v ?? "")).join("&");
    const s = document.createElement("script");
    let done = false;
    const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); delete window[cb]; s.remove(); fn(v); };
    window[cb] = (data) => finish(resolve, data);
    s.onerror = () => finish(reject, new Error("Network error"));
    // A hung Apps Script request used to hang forever (no timeout), so a
    // slow cold start could leave auto-login stuck with no answer.
    const timer = setTimeout(() => finish(reject, new Error("Network timeout")), 25000);
    s.src = BACKEND + "?" + qs;
    document.body.appendChild(s);
  });
}

// ---------- Firebase ----------
const fb = initializeApp(window.AVACS_FIREBASE_CONFIG);
const auth = getAuth(fb);
const db = getDatabase(fb);

function errorDialog(msg){ infoPopup("\u26A0\uFE0F Problem", esc(msg)); }
function setBusy(btn, busy){
  if (busy){ btn.dataset.label = btn.textContent; btn.disabled = true; btn.textContent = "⏳ Processing…"; }
  else { btn.disabled = false; if (btn.dataset.label) btn.textContent = btn.dataset.label; }
}
function noAccountDialog(user){
  openList("\u26A0\uFE0F Problem", `<div style="padding:12px 14px">There is no account with the username <b>${esc(user)}</b>.<br>Please register first.<br><br><button id="nfReg" class="set-btn">Registration</button> <button id="nfClose" class="set-btn">Close</button></div>`);
  $("nfClose").onclick = () => { $("listModal").hidden = true; };
  $("nfReg").onclick = () => { $("listModal").hidden = true; $("connectModal").hidden = true; $("rg2User").value = user; $("rg2Pass").value = ""; $("rg2Pass2").value = ""; $("registerModal").hidden = false; };
}
$("btnLogout").onclick = () => { localStorage.removeItem("avacsbd_session"); localStorage.removeItem("avacsbd_place"); location.reload(); };

async function startSession(profile, tok){
  exitEntry();
  clearListeners(); clearGlobalListeners();
  me = profile; token = tok;
  localStorage.setItem("avacsbd_session", JSON.stringify({ username: profile.username, token: tok }));
  if (!auth.currentUser) await signInAnonymously(auth).catch(() => {});
  const myKey = keyOf(me.username);
  const pres = ref(db, "avacsbd/presence/" + myKey);
  set(pres, { u: me.username, t: serverTimestamp() });
  publishProfile();
  loadIgnores();
  const profP = get(ref(db, "avacsbd/profiles/" + myKey)); profP.then((sn) => { if (sn.exists()){ const v = sn.val(); if (v.photo) me.photo = v.photo; if (v.byear) me.byear = v.byear; me.inv = !!v.inv; me.pmcolor = v.pmcolor || ""; if (v.roombg) me.roombg = v.roombg; renderProfile(); } }).catch(() => {});
  onDisconnect(pres).remove();
  onDisconnect(ref(db, "avacsbd/profiles/" + myKey)).update({ seen: serverTimestamp() });
  $("meNick").textContent = me.username;
  $("meNick").style.color = me.color;
  listenGlobal(onValue(ref(db, "avacsbd/stats/" + myKey), (s) => { statsCache[myKey] = s.exists() ? s.val() : {}; if (!$("profileDlg").hidden) renderProfile(); }));
  renderProfile();
  const drS = await get(ref(db, "avacsbd/deletedrooms")).catch(() => null);
  deletedRooms = drS && drS.exists() ? drS.val() : {};
  applyDeletedRooms();
  listenGlobal(onValue(ref(db, "avacsbd/deletedrooms"), (s) => { deletedRooms = s.exists() ? s.val() : {}; applyDeletedRooms(); renderRooms(); }));
  loadRooms();
  loadMyAlbums();
  loadInbox();
  loadContacts();
  watchGifts();
  watchPurse();
  watchAnnounce();
  watchInvites();
  watchNotify();
  show("chat");
  let homeRoom = DEFAULT_ROOMS[0];
  let place = null;
  try { place = JSON.parse(localStorage.getItem("avacsbd_place") || "null"); } catch (e) {}
  if (justRegistered){ justRegistered = false; openRoom(homeRoom); if (!me.email && !phoneLoginFlow) setTimeout(askGmailPopup, 5000); }
  else {
    let srvRoom = null;
    try { const sn = await profP; if (sn && sn.exists()){ const rn = (sn.val() || {}).room || ""; if (rn){ await Promise.race([loadRooms().catch(() => {}), new Promise(res => setTimeout(res, 8000))]); srvRoom = DEFAULT_ROOMS.find(x => x.name === rn) || customRooms.find(x => x.name === rn) || null; } } } catch (e) {}
    if (srvRoom) openRoom(srvRoom);
    else if (place && place.type === "room" && place.id && place.name) openRoom({ id: place.id, name: place.name, topic: place.topic || "" });
    else openRoom(homeRoom);
  }
  setConn(false);
}

// ---------- App settings (classic AVACS dialog) ----------
const SET_OPTIONS = { sound: ["On", "Off"], vibration: ["On", "Off"], fontsize: ["Small", "Medium", "Large"], fontface: ["System", "Monospace", "Proportional"], arabic: ["On", "Off"], language: ["English", "Bangla"] };
let settings = { sound: "On", vibration: "On", fontsize: "Medium", fontface: "System", arabic: "On", language: "English" };
try { Object.assign(settings, JSON.parse(localStorage.getItem("avacsbd_settings") || "{}")); } catch (e) {}
if (settings.fontface === "Serif" || settings.fontface === "Sans") settings.fontface = "Proportional";
let setSel = "sound";
const I18N = {
  en: { welcome: "Get connected, acquainted and communicated in BD Live Chat free and secure from anywhere", mainmenu: "Main menu", connect: "Connect", settings: "Settings", about: "About", exit: "Exit", ok: "Ok", wtitle: "Welcome to BD Live Chat 👋", wsub: "Chat rooms, private messages and friends — just like the real AVACS. Your account and profile stay saved; room messages clear every night at 12, private messages stay 5 days.", login: "🔑 Login", register: "📝 Register", username: "Username", password: "Password", login2: "🚀 Login", forgot: "Forgot password?", chooseuser: "Choose a username", choosepass: "Choose a password (min 6 characters)", nickcolor: "Nickname colour", iam: "I am", male: "👨 Male", female: "👩 Female", secret: "🤫 Secret", country: "Country", gmailid: "Gmail ID (for password recovery)", aboutme: "About me (optional)", emoji: "Emoji beside your name", recpin: "Recovery PIN (optional — for password reset)", createacc: "✅ Create my account", profile: "⚙️ Profile", room: "➕ Room", logout: "Logout", pms: "✉️ Private messages", contacts: "📇 My contacts", chatrooms: "🏠 Chat Rooms", send: "Send ➤", typemsg: "Type a message…" },
  bn: { welcome: "BD Live Chat-এ যুক্ত হোন, পরিচিত হোন এবং যোগাযোগ করুন — সম্পূর্ণ ফ্রি এবং নিরাপদ, যেকোনো জায়গা থেকে", mainmenu: "প্রধান মেনু", connect: "কানেক্ট", settings: "সেটিংস", about: "সম্পর্কে", exit: "বের হোন", ok: "ঠিক আছে", wtitle: "BD Live Chat-এ স্বাগতম 👋", wsub: "চ্যাট রুম, প্রাইভেট মেসেজ আর বন্ধু — ঠিক আসল AVACS-এর মতো। আপনার অ্যাকাউন্ট আর প্রোফাইল সেভ থাকে; রুমের মেসেজ প্রতি রাত ১২টায় মুছে যায়, প্রাইভেট মেসেজ ৫ দিন থাকে।", login: "🔑 লগইন", register: "📝 রেজিস্টার", username: "ইউজারনেম", password: "পাসওয়ার্ড", login2: "🚀 লগইন", forgot: "পাসওয়ার্ড ভুলে গেছেন?", chooseuser: "একটি ইউজারনেম বেছে নিন", choosepass: "একটি পাসওয়ার্ড বেছে নিন (কমপক্ষে ৬ অক্ষর)", nickcolor: "নিকনেমের রঙ", iam: "আমি", male: "👨 ছেলে", female: "👩 মেয়ে", secret: "🤫 গোপন", country: "দেশ", gmailid: "Gmail ID (পাসওয়ার্ড ফেরত পেতে)", aboutme: "আমার সম্পর্কে (ঐচ্ছিক)", emoji: "নামের পাশে ইমোজি", recpin: "রিকভারি PIN (ঐচ্ছিক — পাসওয়ার্ড রিসেটের জন্য)", createacc: "✅ আমার অ্যাকাউন্ট খুলুন", profile: "⚙️ প্রোফাইল", room: "➕ রুম", logout: "লগআউট", pms: "✉️ প্রাইভেট মেসেজ", contacts: "📇 আমার কন্টাক্টস", chatrooms: "🏠 চ্যাট রুম", send: "পাঠান ➤", typemsg: "মেসেজ লিখুন…" }
};
function applyLang(){
  const L = I18N[settings.language === "Bangla" ? "bn" : "en"];
  document.querySelectorAll("[data-i18n]").forEach(el => { const k = el.getAttribute("data-i18n"); if (L[k]) el.textContent = L[k]; });
  document.querySelectorAll("[data-i18n-ph]").forEach(el => { const k = el.getAttribute("data-i18n-ph"); if (L[k]) el.placeholder = L[k]; });
}
function applySettings(){
  document.body.dataset.fsize = settings.fontsize;
  document.body.dataset.fface = settings.fontface;
  localStorage.setItem("avacsbd_settings", JSON.stringify(settings));
  applyLang();
}
function renderSettings(){
  document.querySelectorAll(".set-row").forEach(r => {
    r.classList.toggle("sel", r.dataset.key === setSel);
    $("setVal-" + r.dataset.key).textContent = settings[r.dataset.key];
  });
}
function openSettings(){ renderSettings(); $("settingsModal").hidden = false; }
function cycleSetting(key){
  const opts = SET_OPTIONS[key];
  settings[key] = opts[(opts.indexOf(settings[key]) + 1) % opts.length];
  applySettings(); renderSettings();
}
let lastTap = { key: null, t: 0 };
document.querySelectorAll(".set-row").forEach(r => { r.onclick = () => {
  const now = Date.now();
  if (lastTap.key === r.dataset.key && now - lastTap.t < 350){ cycleSetting(r.dataset.key); lastTap = { key: null, t: 0 }; }
  else { setSel = r.dataset.key; renderSettings(); lastTap = { key: r.dataset.key, t: now }; }
}; });
$("setChange").onclick = () => cycleSetting(setSel);
$("setOk").onclick = () => $("settingsModal").hidden = true;
$("setClose").onclick = () => $("settingsModal").hidden = true;
applySettings();
function notifyAlert(){
  if (settings.sound === "On"){
    try {
      const a = notifyAlert.audio || (notifyAlert.audio = new Audio("pm-sound.wav"));
      a.currentTime = 0;
      a.play().catch(() => {});
    } catch (e) {}
  }
  if (settings.vibration === "On" && navigator.vibrate) navigator.vibrate(150);
}
function playRoomSound(){
  if (settings.sound !== "On") return;
  try {
    const a = playRoomSound.audio || (playRoomSound.audio = new Audio("room-sound.wav"));
    a.currentTime = 0;
    a.play().catch(() => {});
  } catch (e) {}
}
// Unlock audio on the first tap anywhere (browsers block sound before any touch)
window.addEventListener("pointerdown", () => {
  [notifyAlert, playRoomSound].forEach(fn => {
    try {
      const a = fn.audio || (fn.audio = new Audio(fn === notifyAlert ? "pm-sound.wav" : "room-sound.wav"));
      a.play().then(() => { a.pause(); a.currentTime = 0; }).catch(() => {});
    } catch (e) {}
  });
}, { once: true });
let chatLive = false;

// ---------- Main menu (classic AVACS first screen) ----------
let menuSel = "connect";
function menuSelect(act){
  menuSel = act;
  document.querySelectorAll(".menu-item:not(.mm2-item)").forEach(b => b.classList.toggle("sel", b.dataset.act === act));
}
function exitApp(){
  document.querySelectorAll(".modal,.smodal,.pm-popup").forEach(m => m.hidden = true);
  $("exitScreen").hidden = false;
}
$("exitLogout").onclick = () => { localStorage.removeItem("avacsbd_session"); localStorage.removeItem("avacsbd_place"); location.reload(); };
function menuGo(act){
  if (act === "connect") $("connectModal").hidden = false;
  else if (act === "settings") openSettings();
  else if (act === "about") $("aboutModal").hidden = false;
  else if (act === "exit") exitApp();
}

// ---------- Connect dialog: mobile number + SMS code login (Firebase Phone Auth, free) ----------
// The number alone logs in: an existing account opens; a new number creates
// an account after the user picks a nick once. The backend verifies the
// Firebase ID token server-side (phonelogin) before issuing a session.
let confirmRes = null, phoneVerifier = null, phoneIdToken = "", phoneLoginFlow = false;
function normPhone_(v){
  const d = String(v || "").replace(/[\s-]/g, "");
  if (/^01\d{9}$/.test(d)) return "+88" + d;
  if (/^8801\d{9}$/.test(d)) return "+" + d;
  if (/^\+\d{10,15}$/.test(d)) return d;
  return "";
}
$("regClose").onclick = () => $("connectModal").hidden = true;
$("regSendCode").onclick = async () => {
  const ph = normPhone_($("regPhone").value);
  if (!ph) return errorDialog("Write a correct mobile number");
  const btn = $("regSendCode"); setBusy(btn, true);
  try {
    if (!phoneVerifier) phoneVerifier = new RecaptchaVerifier(auth, "recaptchaBox", { size: "invisible" });
    confirmRes = await signInWithPhoneNumber(auth, ph, phoneVerifier);
    phoneIdToken = "";
    $("codeBlock").hidden = false; $("nickBlock").hidden = true;
    setBusy(btn, false);
    toast("📩 Login code sent by SMS to " + ph);
    setTimeout(() => $("regCode").focus(), 60);
  } catch (e) {
    setBusy(btn, false);
    try { if (phoneVerifier) phoneVerifier.clear(); } catch (x) {}
    phoneVerifier = null; confirmRes = null;
    errorDialog("Could not send the code — check the number and try again" + (e && e.code ? " [" + e.code + "]" : ""));
  }
};
$("regEnter").onclick = async () => {
  const btn = $("regEnter");
  if (!confirmRes && !phoneIdToken) return errorDialog("Tap 'Send login code' first");
  setBusy(btn, true);
  try {
    if (!phoneIdToken) {
      const code = $("regCode").value.trim();
      if (!/^\d{4,8}$/.test(code)) { setBusy(btn, false); return errorDialog("Write the code from the SMS"); }
      const cred = await confirmRes.confirm(code);
      phoneIdToken = await cred.user.getIdToken();
    } else if (auth.currentUser) {
      phoneIdToken = await auth.currentUser.getIdToken(true);
    }
    const nick = $("regNickNew").value.trim();
    $("connectModal").hidden = true; setConn(true);
    const r = await api({ action: "phonelogin", idToken: phoneIdToken, user: nick || undefined }).catch(() => null);
    if (r && r.ok) {
      setBusy(btn, false);
      phoneLoginFlow = true;
      if (nick) justRegistered = true;
      phoneIdToken = ""; confirmRes = null;
      startSession(r.profile, r.token);
      toast("Welcome, " + r.profile.username + "! 👋");
      return;
    }
    setConn(false); $("connectModal").hidden = false;
    setBusy(btn, false);
    if (r && !r.ok && r.error === "NEED_NAME") {
      $("nickBlock").hidden = false;
      toast("New number — choose a nick, then tap Login again");
      setTimeout(() => $("regNickNew").focus(), 60);
      return;
    }
    errorDialog(r ? r.error : "Server problem — try again");
  } catch (e) {
    setBusy(btn, false);
    errorDialog("Wrong code — check the SMS and try again");
  }
};
$("regCode").addEventListener("keydown", (e) => { if (e.key === "Enter") $("regEnter").click(); });
function askGmailPopup(){ if (!me || me.email) return; $("gmInput").value = ""; $("gmailModal").hidden = false; }
$("gmX").onclick = () => { $("gmailModal").hidden = true; };
$("gmClose").onclick = () => { $("gmailModal").hidden = true; };
$("gmSave").onclick = async () => {
  const v = $("gmInput").value.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) return errorDialog("Write a correct Gmail address");
  const btn = $("gmSave"); setBusy(btn, true); btn.classList.add("busy");
  const r = await api({ action: "updateprofile", user: me.username, token, email: v }).catch(() => null);
  setBusy(btn, false); btn.classList.remove("busy");
  if (!r || !r.ok) return errorDialog(r ? r.error : "Server problem \u2014 try again");
  me.email = v; publishProfile();
  $("gmailModal").hidden = true;
  toast("\u2714 Gmail saved \u2014 password reset is now possible");
};
$("rg2Close").onclick = () => { $("registerModal").hidden = true; if (!me) $("connectModal").hidden = false; };
$("rg2X").onclick = () => { $("registerModal").hidden = true; if (!me) $("connectModal").hidden = false; };
$("rg2Reg").onclick = async () => {
  const user = $("rg2User").value.trim(), pass = $("rg2Pass").value, pass2 = $("rg2Pass2").value;
  if (!user || !pass) return errorDialog("Write a username and password");
  if (pass.length < 6) return errorDialog("Password must be at least 6 characters");
  if (pass !== pass2) return errorDialog("Passwords do not match");
  if (!/^[a-zA-Z0-9_]{3,20}$/.test(user)) return errorDialog("Username: 3-20 letters, numbers or _ only");
  if (/^\d+$/.test(user)) return errorDialog("Username cannot be only numbers");
  if (user.indexOf("__") >= 0) return errorDialog("Username cannot contain two underscores in a row");
  const btn = $("rg2Reg"); setBusy(btn, true); btn.classList.add("busy");
  const r = await api({ action: "register", user, pass, color: COLORS[0], gender: "Secret", country: "", about: "", icon: "", pin: "", email: "" }).catch(() => null);
  setBusy(btn, false); btn.classList.remove("busy");
  if (!r) return errorDialog("Server problem \u2014 try again");
  if (!r.ok) return errorDialog(r.error);
  $("registerModal").hidden = true;
  $("connectModal").hidden = true;
  justRegistered = true;
  startSession(r.profile, r.token);
  toast("Account created \u2014 welcome, " + r.profile.username + "! \ud83c\udf89");
};
$("fg2Close").onclick = () => { $("forgotModal").hidden = true; if (!me) $("connectModal").hidden = false; };
$("fg2Send").onclick = async () => {
  const user = $("fg2User").value.trim();
  if (!user) return errorDialog("Write your username first");
  const btn = $("fg2Send"); setBusy(btn, true); btn.classList.add("busy");
  const r = await api({ action: "sendreset", user }).catch(() => null);
  setBusy(btn, false); btn.classList.remove("busy");
  if (!r) return errorDialog("Server problem \u2014 try again");
  if (!r.ok) return errorDialog(r.error);
  toast("Reset code sent to " + (r.hint || "your Gmail") + " \ud83d\udce7 \u2014 check your inbox");
};
$("fg2Reset").onclick = async () => {
  const user = $("fg2User").value.trim(), code = $("fg2Code").value.trim(), newpass = $("fg2Pass").value;
  if (!user || !code || !newpass) return errorDialog("Fill username, the code from Gmail, and the new password");
  const btn = $("fg2Reset"); setBusy(btn, true); btn.classList.add("busy");
  const r = await api({ action: "resetpass", user, pin: "", code, newpass }).catch(() => null);
  setBusy(btn, false); btn.classList.remove("busy");
  if (!r) return errorDialog("Server problem \u2014 try again");
  if (!r.ok) return errorDialog(r.error);
  $("forgotModal").hidden = true;
  if (!me) $("connectModal").hidden = false;
  toast("Password changed \u2705 \u2014 now login with your new password");
};
document.querySelectorAll(".menu-item:not(.mm2-item)").forEach(b => {
  b.onclick = () => { if (menuSel === b.dataset.act) menuGo(b.dataset.act); else menuSelect(b.dataset.act); };
});
$("menuOk").onclick = () => menuGo(menuSel);
$("menuExit").onclick = () => menuGo("exit");
$("aboutClose").onclick = () => $("aboutModal").hidden = true;
$("aboutOk").onclick = () => $("aboutModal").hidden = true;
$("exitBack").onclick = () => { location.reload(); };
function enterEntry(){
  setConn(false);
  document.body.classList.add("at-entry");
  startGuestPreview();
}
function exitEntry(){ document.body.classList.remove("at-entry", "guest"); }
function updateMf(members){
  let males = 0, females = 0;
  (members || []).forEach(m => { const g = (m.gender || "").toLowerCase(); if (g === "male") males++; else if (g === "female") females++; });
  $("mfMale").textContent = males; $("mfFemale").textContent = females;
}
async function startGuestPreview(){
  if (document.body.classList.contains("guest")) return;
  document.body.classList.add("guest");
  const home = DEFAULT_ROOMS[0];
  chatMode = { type: "room", id: home.id, name: home.name };
  $("chatTitle").textContent = home.name;
  $("messages").innerHTML = "";
  show("chat");
  await signInAnonymously(auth).catch(() => {});
  if (me) return; // a manual login won the race - the session owns the listeners now
  listen(onValue(ref(db, "avacsbd/members/" + home.id), (s) => {
    const members = s.exists() ? Object.values(s.val()) : [];
    $("roomCount").textContent = members.length;
    lastMembers = members;
    updateMf(members);
    if (!$("usersPanel").hidden) renderUsers(members);
  }));
  roomSettings = {};
  listen(onValue(ref(db, "avacsbd/roomsettings/" + home.id), (s) => {
    roomSettings = s.exists() ? s.val() : {};
    applyRoomBg();
  }));
  chatLive = false;
  msgBatch = document.createDocumentFragment();
  listen(onChildAdded(query(ref(db, "avacsbd/chat/" + home.id), limitToLast(PAGE)), (s) => { if (!noteMsgKey(s.key)) return; const m = freshMsg(s); if (m) addMsg(m); }));
  get(query(ref(db, "avacsbd/chat/" + home.id), limitToLast(PAGE))).then(() => { if (me) return; flushMsgBatch(); chatLive = true; const b = $("messages"); b.scrollTop = b.scrollHeight; }).catch(() => { if (me) return; flushMsgBatch(); chatLive = true; });
}
if (!localStorage.getItem("avacsbd_session")){ enterEntry(); $("connectModal").hidden = false; }
else show("chat");

// restore session: returning (already logged-in) users go straight in — no menu.
// Only new / logged-out users see the Main menu first.
// ---------- Pull-down icon bar (classic AVACS: appears at the top, auto-hides in 3s) ----------
let barTimer = null;
function showBar(){ const w = $("barWrap"); if (!w) return; w.classList.add("show"); clearTimeout(barTimer); barTimer = setTimeout(() => w.classList.remove("show"), 3000); }
$("barWrap").addEventListener("pointerdown", showBar);
$("newsBanner").addEventListener("click", showBar);
const msgBoxEl = $("messages");
let pullY = null;
msgBoxEl.addEventListener("touchstart", e => { pullY = e.touches[0].clientY; }, { passive: true });
msgBoxEl.addEventListener("touchmove", e => { if (pullY === null) return; if (msgBoxEl.scrollTop <= 2 && e.touches[0].clientY - pullY > 28){ showBar(); pullY = null; } }, { passive: true });
msgBoxEl.addEventListener("wheel", e => { if (msgBoxEl.scrollTop <= 2 && e.deltaY < 0) showBar(); }, { passive: true });

// ---------- Chat rooms dialog (classic AVACS, Rooms icon) ----------
let dlgSelRoom = null, dlgSelType = "cat", dlgFilter = "public", dlgCatSel = "public", favRooms = {}, modRooms = {}, adminRooms = {}, dlgFindOpen = false, dlgPage = 1, dlgSearch = "";
const DLG_PAGE_SIZE = 10;
const DLG_TITLES = { fav: "Favourites rooms", owner: "Owner rooms", mod: "Moderator rooms", created: "Created rooms", public: "Public rooms", private: "Private rooms" };
async function openRoomsDlg(){
  await loadRooms();
  const myKey = keyOf(me.username);
  const [favS, rsS] = await Promise.all([
    get(ref(db, "avacsbd/favourites/" + myKey)).catch(() => null),
    get(ref(db, "avacsbd/roomsettings")).catch(() => null)
  ]);
  favRooms = (favS && favS.val()) || {};
  modRooms = {}; adminRooms = {};
  if (rsS && rsS.val()) Object.entries(rsS.val()).forEach(([rid, rs]) => { if (!rs) return; if ((rs.admins && rs.admins[myKey]) || (rs.admin && rs.admin.u && keyOf(rs.admin.u) === myKey)) adminRooms[rid] = true; if (rs.moderators && rs.moderators[myKey]) modRooms[rid] = true; });
  dlgCatSel = dlgFilter;
  await fetchRoomMsgCounts();
  await fetchRoomTotals();
  dlgSelRoom = (chatMode && chatMode.type === "room") ? chatMode.id : null;
  dlgSelType = "cat";
  dlgFindOpen = false; dlgPage = 1; dlgSearch = ""; $("dlgSearchIn").value = ""; $("dlgSearchRow").hidden = true;
  renderRoomsDlg();
  $("roomsModal").hidden = false;
}
function dlgRoomRow(room){
  const here = chatMode && chatMode.type === "room" && chatMode.id === room.id;
  const row = document.createElement("div"); row.className = "rrow" + (dlgSelRoom === room.id ? " sel" : "");
  row.innerHTML = `<span class="rrow-name">${esc(room.name)}${here ? ' <span class="cb-status">✔ here</span>' : ""} <span class="rrow-id">ID: ${room.serial} · 💬 ${roomMsgCount[room.id] || 0}</span></span><span class="rrow-count" id="rdc-${room.id}">…</span>`;
  row.onclick = () => { if (dlgSelRoom === room.id && dlgSelType === "room") enterDlgRoom(room); else { dlgSelRoom = room.id; dlgSelType = "room"; renderRoomsDlg(); } };
  get(ref(db, "avacsbd/members/" + room.id)).then(s2 => { const el = $("rdc-" + room.id); if (el) el.textContent = "👥 " + (s2.exists() ? Object.keys(s2.val()).length : 0); }).catch(() => {});
  return row;
}
function catRow(label, key){
  const row = document.createElement("div"); row.className = "rrow cat" + (dlgCatSel === key ? " sel" : "");
  row.innerHTML = `<span class="rrow-name">${label}</span>`;
  row.onclick = () => { dlgSelType = "cat"; if (key === "private" && dlgCatSel === "private"){ openPrivateDlg(); return; } if (dlgCatSel === key){ if (dlgFilter !== key){ dlgFilter = key; dlgPage = 1; renderRoomsDlg(); } else renderRoomsDlg(); } else { dlgCatSel = key; renderRoomsDlg(); } };
  return row;
}
function renderRoomsDlg(){
  const box = $("roomsListDlg"); box.innerHTML = "";
  const all = [...DEFAULT_ROOMS, ...customRooms].filter(r => !r.priv);
  if (dlgFilter === "public" && dlgPage === 1 && !dlgSearch){
    const top3 = [...all].sort((a, b) => (roomTotalCount[b.id] || 0) - (roomTotalCount[a.id] || 0)).filter(r => (roomTotalCount[r.id] || 0) > 0).slice(0, 3);
    if (top3.length){
      const hd = document.createElement("div"); hd.className = "top3-head"; hd.textContent = "\u{1F3C6} Top rooms"; box.appendChild(hd);
      const medals = ["\u{1F947}", "\u{1F948}", "\u{1F949}"];
      top3.forEach((r, i) => { const row = dlgRoomRow(r); const nm = row.querySelector(".rrow-name"); if (nm) nm.insertAdjacentHTML("afterbegin", medals[i] + " "); const idEl = row.querySelector(".rrow-id"); if (idEl) idEl.textContent = "ID: " + r.serial; const cnt = row.querySelector(".rrow-count"); if (cnt){ cnt.id = "rdcT-" + r.id; get(ref(db, "avacsbd/members/" + r.id)).then(s2 => { cnt.textContent = "\u{1F465} " + (s2.exists() ? Object.keys(s2.val()).length : 0); }).catch(() => {}); } box.appendChild(row); });
    }
  }
  if (dlgFilter === "public" && dlgPage === 1 && !dlgSearch) all.filter(r => favRooms[r.id]).forEach(r => box.appendChild(dlgRoomRow(r)));
  box.appendChild(catRow("⭐ Favourites rooms", "fav"));
  box.appendChild(catRow("👑 Where I am owner", "owner"));
  box.appendChild(catRow("🛡️ Where I am moderator", "mod"));
  box.appendChild(catRow("✏️ Which I created", "created"));
  box.appendChild(catRow("🌐 Public", "public"));
  box.appendChild(catRow("🔒 Private", "private"));
  let list = [];
  if (dlgFilter === "fav") list = all.filter(r => favRooms[r.id]);
  else if (dlgFilter === "owner") list = all.filter(r => adminRooms[r.id] || (r.owner || "").toLowerCase() === me.username.toLowerCase());
  else if (dlgFilter === "created") list = customRooms.filter(r => (r.owner || "").toLowerCase() === me.username.toLowerCase());
  else if (dlgFilter === "mod") list = all.filter(r => modRooms[r.id]);
  else if (dlgFilter === "private") list = customRooms.filter(r => r.priv && (r.owner || "").toLowerCase() === me.username.toLowerCase());
  else list = all;
  if (dlgSearch){ const q = dlgSearch.toLowerCase(); list = list.filter(r => r.name.toLowerCase().includes(q) || String(r.serial) === q || r.id.toLowerCase().includes(q)); }
  list = [...list].sort(byMsgCount);
  const pages = Math.max(1, Math.ceil(list.length / DLG_PAGE_SIZE));
  if (dlgPage > pages) dlgPage = pages;
  $("rmTitle").textContent = DLG_TITLES[dlgFilter] + ", page " + dlgPage;
  $("rmEnter").textContent = (dlgSelType === "room" && dlgSelRoom) ? "Enter in room" : "Choose";
  if (!list.length){ const d = document.createElement("div"); d.className = "rs-note"; d.style.padding = "10px 12px"; d.textContent = dlgFilter === "private" ? "No private rooms yet." : "No rooms here yet."; box.appendChild(d); }
  list.slice((dlgPage - 1) * DLG_PAGE_SIZE, dlgPage * DLG_PAGE_SIZE).forEach(r => box.appendChild(dlgRoomRow(r)));
  const f = document.createElement("div"); f.className = "rrow cat";
  if (!dlgFindOpen){
    f.innerHTML = `<span class="rrow-name">🔎 Find by Room ID</span>`;
    f.onclick = () => { dlgSelType = "cat"; dlgFindOpen = true; renderRoomsDlg(); };
  } else {
    f.innerHTML = `<input id="findIdIn" placeholder="Room ID…" style="flex:1;font-size:15px;padding:7px;border:1.5px solid #aeb9c4;border-radius:6px"><button class="mini-btn blue" id="findIdGo">Go</button>`;
    f.querySelector("#findIdGo").onclick = () => {
      const id = f.querySelector("#findIdIn").value.trim();
      const room = all.find(r => r.id === id || String(r.serial) === id);
      if (room) enterDlgRoom(room); else toast("Room not found");
    };
  }
  box.appendChild(f);
}
function enterDlgRoom(room){ $("roomsModal").hidden = true; $("roomsMenuModal").hidden = true; if (!(chatMode && chatMode.type === "room" && chatMode.id === room.id)) openRoom(room); }
// ---------- Private rooms dialog (create + my private rooms) ----------
let privSel = null, privListCache = [], privInvCache = {};
function renderPrivList(){
  const box = $("privList"); box.innerHTML = "";
  if (!privListCache.length){ box.innerHTML = '<div class="rs-note" style="padding:10px 12px">No private rooms yet. Create one \u2014 only people you invite can enter it.</div>'; return; }
  privListCache.forEach(r => {
    const row = document.createElement("div"); row.className = "rrow" + (privSel === r.id ? " sel" : "");
    const tag = (r.owner || "").toLowerCase() === me.username.toLowerCase() ? " \u00B7 your room" : (privInvCache[r.id] ? " \u00B7 invited by " + (privInvCache[r.id].from || "someone") : "");
    row.innerHTML = `<span class="rrow-name">\uD83D\uDD12 ${esc(r.name)} <span class="rrow-id">ID: ${r.serial}${esc(tag)}</span></span><span class="rrow-count" id="pdc-${r.id}">\u2026</span>`;
    row.onclick = () => { if (privSel === r.id) enterPrivRoom(r); else { privSel = r.id; renderPrivList(); } };
    box.appendChild(row);
    get(ref(db, "avacsbd/members/" + r.id)).then(s2 => { const el = $("pdc-" + r.id); if (el) el.textContent = "\uD83D\uDC65 " + (s2.exists() ? Object.keys(s2.val()).length : 0); }).catch(() => {});
  });
}
async function openPrivateDlg(){
  privSel = null;
  $("privList").innerHTML = '<div class="rs-note" style="padding:10px 12px">Loading\u2026</div>';
  $("privModal").hidden = false;
  await loadRooms();
  const myK = keyOf(me.username);
  const pr = await Promise.all([
    get(ref(db, "avacsbd/roomsettings")).catch(() => null),
    get(ref(db, "avacsbd/invites/" + myK)).catch(() => null)
  ]);
  const rsAll = (pr[0] && pr[0].val()) || {};
  privInvCache = (pr[1] && pr[1].val()) || {};
  privListCache = customRooms.filter(r => r.priv).filter(r =>
    isSuper() ||
    (r.owner || "").toLowerCase() === me.username.toLowerCase() ||
    (rsAll[r.id] && rsAll[r.id].access && rsAll[r.id].access[myK]) ||
    privInvCache[r.id]
  ).sort(byMsgCount);
  renderPrivList();
}
function enterPrivRoom(r){ $("privModal").hidden = true; $("roomsModal").hidden = true; if (!(chatMode && chatMode.type === "room" && chatMode.id === r.id)) openRoom(r); }
$("privClose").onclick = () => { $("privModal").hidden = true; };
$("privCloseBtn").onclick = () => { $("privModal").hidden = true; };
$("privEnter").onclick = () => { const r = privListCache.find(x => x.id === privSel); if (r) enterPrivRoom(r); else toast("Select a room first"); };
$("privCreate").onclick = () => { openCreateRoom(true); };
$("dlgSearchIn").addEventListener("input", () => { dlgSearch = $("dlgSearchIn").value; dlgPage = 1; renderRoomsDlg(); });
$("rmEnter").onclick = () => {
  if (dlgSelType === "cat" && dlgCatSel === "private"){ openPrivateDlg(); return; }
  if (dlgSelType === "room" && dlgSelRoom){ const room = [...DEFAULT_ROOMS, ...customRooms].find(r => r.id === dlgSelRoom); if (room){ enterDlgRoom(room); return; } }
  if (dlgFilter !== dlgCatSel){ dlgFilter = dlgCatSel; dlgPage = 1; renderRoomsDlg(); }
  else toast("Select a room first");
};
$("rmClose").onclick = () => { $("roomsModal").hidden = true; };
$("rmMenu").onclick = () => { $("roomsMenuModal").hidden = false; };
// Rooms Menu (classic): tap once selects, tap again or OK activates
let rmmSel = null;
document.querySelectorAll("#roomsMenuList .comm-item").forEach(it => {
  it.onclick = () => {
    if (rmmSel === it.dataset.act){ rmmActivate(it.dataset.act); }
    else { rmmSel = it.dataset.act; document.querySelectorAll("#roomsMenuList .comm-item").forEach(x => x.classList.toggle("sel", x === it)); }
  };
});
$("rmmClose").onclick = () => { $("roomsMenuModal").hidden = true; };
$("rmmOk").onclick = () => { if (rmmSel) rmmActivate(rmmSel); };
function rmmActivate(act){
  const all = [...DEFAULT_ROOMS, ...customRooms];
  const sel = all.find(r => r.id === dlgSelRoom);
  if (act === "create"){ $("roomsModal").hidden = true; $("roomsMenuModal").hidden = true; openCreateRoom(false); }
  else if (act === "next"){ $("roomsMenuModal").hidden = true; dlgPage++; renderRoomsDlg(); }
  else if (act === "fav"){
    if (!sel) return toast("Select a room first");
    if (favRooms[sel.id]) return toast("Already in favourites");
    favRooms[sel.id] = { name: sel.name };
    set(ref(db, "avacsbd/favourites/" + keyOf(me.username) + "/" + sel.id), { name: sel.name });
    toast("⭐ Added to favourites"); $("roomsMenuModal").hidden = true; renderRoomsDlg();
  }
  else if (act === "filter"){ $("roomsMenuModal").hidden = true; $("dlgSearchRow").hidden = false; setTimeout(() => $("dlgSearchIn").focus(), 60); }
  else if (act === "info"){
    if (!sel) return toast("Select a room first");
    $("roomsModal").hidden = true; $("roomsMenuModal").hidden = true;
    showRoomInfo(sel);
  }
}

// ---------- Chat menu + quick private message (classic AVACS) ----------
let menuUser = null;
const CM_ITEMS = [
  ["pm", "Private message"],
  ["history", "Private messages history"],
  ["photo", "📷 View photo"],
  ["albums", "📷 Photoalbums"],
  ["info", "ℹ️ Information"],
  ["rating", "Rating"],
  ["status", "Status"],
  ["contact", "📒 Add to Contacts book"],
  ["room", "About room"],
  ["link", "Link to chat"],
  ["tochat", "Message to chat"],
  ["send", "Send ..."],
  ["distance", "Distance"],
  ["gift", "Make gift"]
];
let cmSel = 0, cmItems = CM_ITEMS;
function openChatMenu(u){
  menuUser = u; cmSel = 0;
  cmItems = CM_ITEMS.slice();
  if (chatMode && chatMode.type === "room" && canModerate()){
    if (u !== me.username){
      const ro = roomSettings.readonly && roomSettings.readonly[keyOf(u)];
      cmItems.splice(7, 0, ["readonly", ro ? "\uD83D\uDC51 Set \"Read/write\"" : "\uD83D\uDC51 Set \"Read only\""]);
      cmItems.splice(12, 0, ["antiflood", "Turn on/off Antiflood"]);
      if (isSuper() || isRoomAdmin()){
        const isMod = !!(roomSettings.moderators && roomSettings.moderators[keyOf(u)]);
        cmItems.splice(13, 0, [isMod ? "modremove" : "modmake", isMod ? "\uD83D\uDEE1\uFE0F Remove moderator" : "\uD83D\uDEE1\uFE0F Make moderator"]);
      }
    } else {
      cmItems.splice(11, 0, ["antiflood", "Turn on/off Antiflood"]);
    }
  }
  const list = $("cmList"); list.innerHTML = "";
  cmItems.forEach(([act, label], i) => {
    const d = document.createElement("div");
    d.className = "comm-item" + (i === cmSel ? " sel" : "");
    d.textContent = label;
    d.onclick = () => { if (cmSel === i) cmActivate(); else { cmSel = i; [...list.children].forEach((c, j) => c.classList.toggle("sel", j === cmSel)); } };
    list.appendChild(d);
  });
  $("chatMenuModal").hidden = false;
}
$("cmClose").onclick = () => { $("chatMenuModal").hidden = true; };
$("cmApply").onclick = () => cmActivate();
$("cmWho").onclick = () => { openUsersInRoom(); };
let urSel = 0, urVisList = [];
function openUsersInRoom(){
  const mem = (typeof lastMembers !== "undefined" && lastMembers) ? lastMembers : [];
  urSel = 0;
  const box = $("urList"); box.innerHTML = "";
  const vis = mem.filter(mb => !(mb.inv && mb.u !== me.username && !isSuper())); urVisList = vis;
  if (!vis.length){ box.innerHTML = `<div class="list-empty">Nobody is in this room.</div>`; }
  vis.forEach((mb, i) => {
    const row = document.createElement("div");
    row.className = "set-row" + (i === urSel ? " sel" : "");
    const g = /^m/i.test(mb.gender || "") ? '<span style="color:#1663c7;font-weight:900">♂</span> ' : /^f/i.test(mb.gender || "") ? '<span style="color:#e75480;font-weight:900">♀</span> ' : '<span style="color:#888;font-weight:900">⚥</span> ';
    const right = (mb.country ? String(mb.country).toUpperCase() : "") || mb.about || "—";
    row.innerHTML = `<span class="set-label">${g}${iconHtml(mb)} <b style="color:${cssColor(mb.color)}">${esc(mb.u)}</b></span><span class="set-value">${esc(right)}</span>`;
    row.onclick = () => { if (urSel === i) urAboutOpen(); else { urSel = i; [...box.children].forEach((c, j) => c.classList.toggle("sel", j === urSel)); } };
    box.appendChild(row);
  });
  $("usersRoomModal").hidden = false;
}
function urAboutOpen(){ const mb = (urVisList || [])[urSel]; if (!mb) return; $("usersRoomModal").hidden = true; showProfile({ u: mb.u }); }
$("urClose").onclick = () => { $("usersRoomModal").hidden = true; };
$("urAbout").onclick = () => urAboutOpen();
async function cmProfileOf(u){ const sn = await get(ref(db, "avacsbd/profiles/" + keyOf(u))).catch(() => null); return (sn && sn.val()) || {}; }
async function cmActivate(){
  if (!menuUser) return;
  const act = cmItems[cmSel][0]; const u = menuUser;
  if (act === "pm"){ openQuickPm(u); }
  else if (act === "history"){ $("chatMenuModal").hidden = true; openPmDialog(u); }
  else if (act === "info") showProfile({ u });
  else if (act === "contact") addContact(u);
  else if (act === "room"){ if (chatMode && chatMode.type === "room"){ const room = [...DEFAULT_ROOMS, ...customRooms].find(r => r.id === chatMode.id) || { name: chatMode.name, id: chatMode.id }; showRoomInfo(room); } else toast("Open a room first"); }
  else if (act === "photo"){ const p = await cmProfileOf(u); openList("🖼️ Photo of " + u, p.photo ? `<div style="padding:10px;text-align:center"><img src="${safePhoto(p.photo)}" style="max-width:100%;border-radius:8px" alt="photo"></div>` : `<div class="list-empty">No photo uploaded yet.</div>`); }
  else if (act === "albums"){ openAlbums(u, u === me.username); }
  else if (act === "rating"){ const st = await primeStats(u); openList("⭐ Rating", `<div class="rs-note" style="padding:12px 14px;line-height:1.7"><b>${esc(u)}</b><br>Messages sent: ${st.total}<br>Rank: ${(rankOf(st.total) || {}).name || "—"}</div>`); }
  else if (act === "status"){ const p = await cmProfileOf(u); openList("💭 Status", `<div class="rs-note" style="padding:12px 14px;line-height:1.7"><b>${esc(u)}</b><br>${esc(p.about || "No status written.")}</div>`); }
  else if (act === "link"){ const room = (chatMode && chatMode.type === "room") ? ([...DEFAULT_ROOMS, ...customRooms].find(r => r.id === chatMode.id) || {}) : {}; if (room.id && room.serial === undefined) assignSerials(); openList("🔗 Link to chat", `<div class="rs-note" style="padding:12px 14px;line-height:1.7">Room: <b>${esc(room.name || "—")}</b> (ID: ${room.serial != null ? room.serial : "—"})<br>Link: https://chatmefar.github.io/avacsbd/start.html</div>`); }
  else if (act === "tochat"){ $("chatMenuModal").hidden = true; openCompose(); const inp = $("msgInput"); inp.value = "@" + u + " "; inp.focus(); }
  else if (act === "send"){ openList("📤 Send to " + u, `<div style="padding:12px 14px;line-height:2">What do you want to send to <b>${esc(u)}</b>?<br><button id="sendPts" class="set-btn">💸 Send points</button> <button id="sendGiftBtn" class="set-btn">🎁 Send a gift</button></div>`); $("sendPts").onclick = () => { $("listModal").hidden = true; openTransfer(u); }; $("sendGiftBtn").onclick = () => { $("listModal").hidden = true; openGiftDialog(u); }; }
  else if (act === "distance"){ openList("📍 Distance", `<div class="rs-note" style="padding:12px 14px;line-height:1.7">Distance is not available.<br>BD Live Chat does not collect or share users' locations, so the distance to <b>${esc(u)}</b> cannot be shown.</div>`); }
  else if (act === "gift") openGiftDialog(u);
  else if (act === "readonly"){ const k = keyOf(u); if (k === "administrator"){ toast("\uD83D\uDC51 Administrator is the main admin \u2014 he cannot be set read-only"); return; } const on = roomSettings.readonly && roomSettings.readonly[k];
    if (on){ await remove(ref(db, "avacsbd/roomsettings/" + chatMode.id + "/readonly/" + k)); toast("\uD83D\uDD0A " + u + " can write in this room again"); }
    else { await set(ref(db, "avacsbd/roomsettings/" + chatMode.id + "/readonly/" + k), { u, t: Date.now() }); toast("\uD83D\uDD07 " + u + " is now read-only in this room"); }
    await push(ref(db, "avacsbd/notify/" + k), { kind: on ? "readwrite" : "readonly", room: chatMode.name, from: me.username, t: Date.now() }).catch(() => {});
    push(ref(db, "avacsbd/chat/" + chatMode.id), { u: "System", sys: 1, text: on ? ("\uD83D\uDD0A " + u + " can write in this room again (by " + me.username + ")") : ("\uD83D\uDD07 " + u + " is now read-only in this room (by " + me.username + ")"), t: Date.now() }).catch(() => {}); }
  else if (act === "modmake"){ await set(ref(db, "avacsbd/roomsettings/" + chatMode.id + "/moderators/" + keyOf(u)), { u }); toast("\uD83D\uDEE1\uFE0F " + u + " is now a moderator in this room"); }
  else if (act === "modremove"){ await remove(ref(db, "avacsbd/roomsettings/" + chatMode.id + "/moderators/" + keyOf(u))); toast("\uD83D\uDEE1\uFE0F " + u + " is no longer a moderator"); }
  else if (act === "antiflood"){ const on = !roomSettings.antiflood; await update(ref(db, "avacsbd/roomsettings/" + chatMode.id), { antiflood: on }); push(ref(db, "avacsbd/chat/" + chatMode.id), { u: "System", sys: 1, text: on ? ("\uD83D\uDEE1\uFE0F Antiflood is now ON in this room (by " + me.username + ")") : ("\uD83D\uDEE1\uFE0F Antiflood is now OFF in this room (by " + me.username + ")"), t: Date.now() }).catch(() => {}); toast(on ? "\uD83D\uDEE1\uFE0F Antiflood is now ON in this room" : "\uD83D\uDEE1\uFE0F Antiflood is OFF in this room"); }
}
let riRoom = null, riMoreOpen = false;
async function showRoomInfo(room){
  if (room.serial === undefined) assignSerials();
  riRoom = room; riMoreOpen = false;
  const [memS, metaS, votesS, statsS, rsS2, favS2] = await Promise.all([
    get(ref(db, "avacsbd/members/" + room.id)).catch(() => null),
    get(ref(db, "avacsbd/roommeta/" + room.id)).catch(() => null),
    get(ref(db, "avacsbd/roomvotes/" + room.id)).catch(() => null),
    get(ref(db, "avacsbd/roomstats/" + room.id)).catch(() => null),
    get(ref(db, "avacsbd/roomsettings/" + room.id)).catch(() => null),
    get(ref(db, "avacsbd/favourites/" + keyOf(me.username))).catch(() => null)
  ]);
  favRooms = (favS2 && favS2.val()) || {};
  const members = (memS && memS.val()) || {};
  let male = 0, female = 0;
  Object.values(members).forEach(m => { const g = (m.gender || "").toLowerCase(); if (g === "male") male++; else if (g === "female") female++; });
  const meta = (metaS && metaS.val()) || {};
  const votes = (votesS && votesS.val()) || {};
  const myVote = !!votes[keyOf(me.username)];
  const todayMsgs = (await fetchRoomMsgCounts())[room.id] || 0;
  let totalMsgs = Number((statsS && statsS.val() && statsS.val().total) || 0) || 0;
  if (!(statsS && statsS.val() && statsS.val().total !== undefined)) { totalMsgs = todayMsgs; if (statsS) set(ref(db, "avacsbd/roomstats/" + room.id), { total: todayMsgs }); }
  const online = Object.keys(members).length;
  const created = meta.created ? fmtSeen(meta.created) : (DEFAULT_ROOMS.some(r => r.id === room.id) ? "3/Dec/2026" : "—");
  const lang = meta.lang || (room.id === "bangladesh" ? "Bangla" : "Any");
  const owner = room.owner || "Faruk Hosen";
  const row = (k, v) => `<tr><td class="cp-k">${k}</td><td class="cp-v">${v}</td></tr>`;
  let html = `<table class="cp-table"><tbody>`
    + row("Name", esc(room.name))
    + row("Room ID", room.serial)
    + row("Type", "Common")
    + row("Rating", Object.keys(votes).length + " votes")
    + row("Male/Female now", male + "/" + female)
    + row("Language", esc(lang))
    + row("Creator", esc(owner))
    + row("Owner", esc(owner))
    + row("Room admin", esc(roomAdminName((rsS2 && rsS2.val()) || {}) || "\u2014"))
    + row("Date of creation", created)
    + row("Messages", totalMsgs)
    + `</tbody></table>`;
  const rsVal = (rsS2 && rsS2.val()) || {};
  window.__riRs = rsVal; window.__riRoom = room;
  html += `<div id="riExtra" hidden><table class="cp-table"><tbody>`
    + row("Topic", esc(room.topic || "—"))
    + row("Online now", "👥 " + online)
    + row("Messages today", todayMsgs)
    + `</tbody></table>`
    + ((isSuper() || (!!me && roomAdminName(rsVal) === me.username)) && chatMode && chatMode.type === "room" && chatMode.id === room.id ? `<div style="padding:4px 0 8px"><button id="riSettings" class="set-btn" style="width:100%">\u2699\uFE0F Room settings</button></div>` : ``)
    + `<div style="padding:4px 0 8px"><button id="riMods" class="set-btn" style="width:100%">\uD83D\uDEE1\uFE0F Moderator list</button></div>`
    + `<div style="padding:0 0 8px"><button id="riFav" class="set-btn" style="width:100%">${favRooms[room.id] ? "\u2B50 Remove from favourites" : "\u2B50 Add to favourites"}</button></div>`
    + (isSuper() ? `<div style="padding:0 0 8px"><button id="riAdmin" class="set-btn" style="width:100%">\uD83D\uDC51 Make room admin</button></div>` : ``)
    + (isSuper() ? `<div style="padding:10px 0"><button id="riDelete" class="set-btn" style="width:100%;background:linear-gradient(180deg,#e5534b,#c62f27);color:#fff;border-color:#8f1d17">\uD83D\uDDD1\uFE0F Delete this room</button></div>` : ``)
    + `</div>`;
  $("riBody").innerHTML = html;
  const raBtn = $("riAdmin"); if (raBtn) raBtn.onclick = () => openMakeAdmin(window.__riRoom, window.__riRs);
  const rdBtn = $("riDelete"); if (rdBtn) rdBtn.onclick = () => confirmDeleteRoom(room);
  const rsBtn2 = $("riSettings"); if (rsBtn2) rsBtn2.onclick = () => { $("roomInfoModal").hidden = true; openRoomSettings(); };
  const rmBtn = $("riMods"); if (rmBtn) rmBtn.onclick = () => openModList(window.__riRoom, window.__riRs);
  const rfBtn = $("riFav"); if (rfBtn) rfBtn.onclick = async () => { const k = keyOf(me.username); if (favRooms[room.id]){ delete favRooms[room.id]; await remove(ref(db, "avacsbd/favourites/" + k + "/" + room.id)).catch(() => {}); rfBtn.textContent = "\u2B50 Add to favourites"; toast("Removed from favourites"); } else { favRooms[room.id] = { name: room.name }; await set(ref(db, "avacsbd/favourites/" + k + "/" + room.id), { name: room.name }).catch(() => {}); rfBtn.textContent = "\u2B50 Remove from favourites"; toast("\u2B50 Added to favourites"); } };
  $("riVote").textContent = myVote ? "Voted ✔" : "Vote!";
  $("riMore").textContent = "More";
  $("roomInfoModal").hidden = false;
}
$("riClose").onclick = () => { $("roomInfoModal").hidden = true; };
async function openMakeAdmin(room, rs){
  rs = rs || {};
  const curAdmin = roomAdminName(rs);
  const memS = await get(ref(db, "avacsbd/members/" + room.id)).catch(() => null);
  const members = (memS && memS.val()) || {};
  const people = Object.values(members).map(m => m.u).filter(u => u && u !== me.username && u !== curAdmin);
  let h = `<div style="padding:10px 14px">`;
  if (curAdmin) h += `<div class="rs-admin-row"><span>\uD83D\uDC51 Current admin: <b>${esc(curAdmin)}</b></span><button class="mini-btn" id="maRemove">Remove</button></div>`;
  else h += `<div class="rs-note">This room has no admin yet.</div>`;
  h += `<div class="fld-label">Any user \u2014 username or user ID</div><div style="display:flex;gap:8px;align-items:center"><input id="maUser" type="text" placeholder="Username or user ID" style="flex:1"><button class="mini-btn blue" id="maGo">Make admin</button></div>`;
  if (people.length){ h += `<div class="fld-label">People in this room now</div>` + people.map(u => `<div class="rs-admin-row"><span>${esc(u)}</span><button class="mini-btn blue" data-ma="${esc(u)}">Make admin</button></div>`).join(""); }
  h += `<div class="rs-note" style="margin-top:8px">A room has only ONE admin \u2014 making a new one replaces the old one.</div></div>`;
  openList("\uD83D\uDC51 Make admin \u2014 " + room.name, h);
  const appoint = async (name) => {
    if (name === curAdmin) return toast(name + " is already the admin of this room");
    await update(ref(db, "avacsbd/roomsettings/" + room.id), { admin: { u: name }, admins: null });
    $("listModal").hidden = true;
    toast("\uD83D\uDC51 " + name + " is now the admin of " + room.name);
    showRoomInfo(room);
  };
  $("maGo").onclick = async () => {
    const v = $("maUser").value.trim();
    if (!v) return toast("Write the username or user ID first");
    const target = await resolveUser(v);
    if (!target) return errorDialog("User not found");
    if (target.key === keyOf(me.username)) return toast("You are already the main admin of every room \uD83D\uDC51");
    appoint(target.name);
  };
  const rmB = $("maRemove"); if (rmB) rmB.onclick = async () => {
    await update(ref(db, "avacsbd/roomsettings/" + room.id), { admin: null, admins: null });
    $("listModal").hidden = true;
    toast("\uD83D\uDC51 " + curAdmin + " removed as room admin");
    showRoomInfo(room);
  };
  $("listModal").querySelectorAll("[data-ma]").forEach(b => b.onclick = () => appoint(b.getAttribute("data-ma")));
}
function openModList(room, rs){
  rs = rs || {};
  const mods = rs.moderators ? Object.values(rs.moderators) : [];
  const canRemove = isSuper() || roomAdminName(rs) === me.username;
  let h = `<div style="padding:6px 14px 12px">`;
  if (mods.length) mods.forEach(m2 => { h += `<div class="rs-admin-row"><span>\uD83D\uDEE1\uFE0F ${esc(m2.u)}</span>${canRemove ? `<button class="mini-btn" data-modrm="${esc(m2.u)}">Remove</button>` : ""}</div>`; });
  else h += `<div class="rs-note">No moderators in this room yet.</div>`;
  h += `</div>`;
  openList("\uD83D\uDEE1\uFE0F Moderators \u2014 " + room.name, h);
  $("listModal").querySelectorAll("[data-modrm]").forEach(b => b.onclick = async () => {
    const u = b.getAttribute("data-modrm");
    await remove(ref(db, "avacsbd/roomsettings/" + room.id + "/moderators/" + keyOf(u)));
    toast("\uD83D\uDEE1\uFE0F " + u + " is no longer a moderator");
    const s2 = await get(ref(db, "avacsbd/roomsettings/" + room.id)).catch(() => null);
    openModList(room, (s2 && s2.val()) || {});
  });
}
function confirmDeleteRoom(room){
  openList("\uD83D\uDDD1\uFE0F Delete room", `<div style="padding:12px 14px">Delete the room <b>${esc(room.name)}</b> forever?<br>All its messages, settings and votes will be removed. This cannot be undone.<br><br><button id="rdYes" class="set-btn" style="background:linear-gradient(180deg,#e5534b,#c62f27);color:#fff;border-color:#8f1d17">\uD83D\uDDD1\uFE0F Delete</button> <button id="rdNo" class="set-btn">Cancel</button></div>`);
  $("rdNo").onclick = () => { $("listModal").hidden = true; };
  $("rdYes").onclick = async () => { $("rdYes").disabled = true; $("rdYes").textContent = "Deleting…"; await deleteRoom(room); };
}
async function deleteRoom(room){
  const isCustom = !DEFAULT_ROOMS.some(r => r.id === room.id);
  if (isCustom){
    const r = await api({ action: "deleteroom", user: me.username, token, roomid: room.id }).catch(() => null);
    if (!r || !r.ok){ $("listModal").hidden = true; return errorDialog(r ? r.error : "Server problem — try again"); }
  }
  await Promise.all([
    set(ref(db, "avacsbd/deletedrooms/" + room.id), { name: room.name, by: me.username, t: Date.now() }),
    remove(ref(db, "avacsbd/chat/" + room.id)),
    remove(ref(db, "avacsbd/members/" + room.id)),
    remove(ref(db, "avacsbd/roommeta/" + room.id)),
    remove(ref(db, "avacsbd/roomsettings/" + room.id)),
    remove(ref(db, "avacsbd/roomstats/" + room.id)),
    remove(ref(db, "avacsbd/roomvotes/" + room.id))
  ]).catch(() => {});
  deletedRooms[room.id] = { name: room.name };
  const wasInRoom = chatMode && chatMode.type === "room" && chatMode.id === room.id;
  applyDeletedRooms(); assignSerials(); renderRooms();
  $("listModal").hidden = true; $("roomInfoModal").hidden = true; $("chatMenuModal").hidden = true;
  if (wasInRoom){ const home = DEFAULT_ROOMS[0] || customRooms[0]; if (home) openRoom(home); }
  infoPopup("Room deleted", "\uD83D\uDDD1\uFE0F The room \u201C" + esc(room.name) + "\u201D was deleted.");
}
$("riMore").onclick = () => { riMoreOpen = !riMoreOpen; $("riExtra").hidden = !riMoreOpen; $("riMore").textContent = riMoreOpen ? "Less" : "More"; };
$("riVote").onclick = async () => {
  if (!riRoom) return;
  const myKey = keyOf(me.username);
  const s2 = await get(ref(db, "avacsbd/roomvotes/" + riRoom.id + "/" + myKey)).catch(() => null);
  if (s2 && s2.exists()){ await remove(ref(db, "avacsbd/roomvotes/" + riRoom.id + "/" + myKey)); toast("Vote removed"); }
  else { await set(ref(db, "avacsbd/roomvotes/" + riRoom.id + "/" + myKey), { u: me.username, t: Date.now() }); toast("⭐ Thanks for your vote!"); }
  showRoomInfo(riRoom);
};
$("qpClose").onclick = () => { $("quickPmModal").hidden = true; };
$("qpCancel").onclick = () => { $("quickPmModal").hidden = true; };
$("sentOk").onclick = () => { $("sentModal").hidden = true; };
$("sentClose").onclick = () => { $("sentModal").hidden = true; };
$("qpSend").onclick = async () => {
  const text = $("qpText").value.trim(); if (!text || !menuUser) return;
  const other = menuUser;
  const blocked = keyOf(me.username) === "administrator" ? null : await get(ref(db, "avacsbd/ignores/" + keyOf(other) + "/" + keyOf(me.username))).catch(() => null);
  if (blocked && blocked.exists()){ toast("🚫 You cannot send private messages to " + other); return; }
  const m = { u: me.username, color: me.color, icon: me.icon || "", text, t: Date.now() };
  if (me.pmcolor) m.tc = me.pmcolor;
  try { await push(ref(db, "avacsbd/pm/" + pairKey(me.username, other)), m); }
  catch (e) { toast("\u26A0\uFE0F Message failed to send \u2014 check your connection"); return; }
  const otherKey = keyOf(other);
  update(ref(db, "avacsbd/inbox/" + otherKey + "/" + keyOf(me.username)), { u: me.username, last: text.slice(0, 60), t: Date.now(), unread: increment(1) });
  set(ref(db, "avacsbd/outbox/" + keyOf(me.username) + "/" + otherKey), { u: other, last: text.slice(0, 60), t: Date.now() });
  update(ref(db, "avacsbd/stats/" + keyOf(me.username)), { u: me.username, pm: increment(1) });
  $("quickPmModal").hidden = true;
  $("sentTitle").textContent = "Message sent";
  $("sentBody").innerHTML = `Message to " <b>${esc(other)}</b> "<br>successfully sent`;
  $("sentModal").hidden = false;
};

// ---------- Contacts book (classic) ----------
let cbSel = 0, cbRows = [];
function fmtSeen(t){ if (!t) return "—"; const d = new Date(t); const M = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]; return d.getDate() + "/" + M[d.getMonth()] + "/" + d.getFullYear(); }
async function openContactsBook(){
  $("contactsModal").hidden = false;
  $("cbList").innerHTML = "<div class='rs-note' style='padding:10px 14px'>Loading…</div>";
  const s = await get(ref(db, "avacsbd/contacts/" + keyOf(me.username))).catch(() => null);
  if (!s || !s.exists()){ cbRows = []; $("cbList").innerHTML = "<div class='rs-note' style='padding:10px 14px'>You have not added any contacts yet.<br>Open a user's profile and tap ➕ Contact to add.</div>"; return; }
  const names = Object.values(s.val()).map(v => v.u);
  cbRows = await Promise.all(names.map(async (u) => { const p = await get(ref(db, "avacsbd/profiles/" + keyOf(u))).catch(() => null); const pv = p && p.exists() ? p.val() : {}; return { u, gender: pv.gender || "", seen: pv.seen || 0 }; }));
  cbRows.sort((x, y) => x.u.localeCompare(y.u));
  cbSel = 0; renderContactsBook();
}
function renderContactsBook(){
  if (!cbRows.length) return;
  $("cbList").innerHTML = cbRows.map((r, i) => {
    const on = presenceSet.has(keyOf(r.u));
    const g = /^m/i.test(r.gender) ? '<span class="cb-g g-m">♂</span>' : /^f/i.test(r.gender) ? '<span class="cb-g g-f">♀</span>' : '<span class="cb-g" style="color:#888">⚥</span>';
    return `<div class="cb-row${i === cbSel ? " sel" : ""}" data-i="${i}"><span class="cb-name">${g} ${esc(r.u)}</span><span class="cb-date">${fmtSeen(r.seen)}</span><span class="cb-st${on ? " on" : ""}">${on ? "Online" : "Offline"}</span></div>`;
  }).join("");
  $("cbList").querySelectorAll(".cb-row").forEach(el => { el.onclick = () => { const i = +el.dataset.i; if (cbSel === i) cbInfo(); else { cbSel = i; renderContactsBook(); } }; });
}
function cbInfo(){ const r = cbRows[cbSel]; if (!r) return; openCbMenu(r.u); }
let cbmUser = null, cbmItems = [], cbmSel = 0;
async function openCbMenu(u){
  cbmUser = u; cbmSel = 0;
  const p = await cmProfileOf(u);
  const g = /^m/i.test(p.gender || "") ? "♂" : /^f/i.test(p.gender || "") ? "♀" : "⚥";
  $("cbmHead").textContent = g + " " + u + (p.country ? ": " + String(p.country).toUpperCase() : "");
  const st = await primeStats(u);
  const rk = rankOf(st.total);
  const inRoom = chatMode && chatMode.type === "room";
  const roomName = inRoom ? (([...DEFAULT_ROOMS, ...customRooms].find(r => r.id === chatMode.id) || {}).name || chatMode.name || "") : "";
  cbmItems = [
    ["pm", "Private message"],
    ["history", "Private messages history"],
    ["photo", p.photo ? "📷 View photo" : "No photo"],
    ["albums", "📷 Photoalbums"],
    ["info", "ℹ️ Information"],
    ["rating", "Rating - " + (rk ? rk.name + " " : "") + "[" + st.total + "]"],
    ["status", "Status - " + (presenceSet.has(keyOf(u)) ? "online" : "offline")],
    ["delcontact", "Delete from Contacts book"]
  ];
  if (String(u).toLowerCase() === "administrator") cbmItems.push(["supermod", u + " - SuperModerator!"]);
  cbmItems.push(["send", "Send ..."]);
  cbmItems.push(["transfer", "Transfer from purse"]);
  cbmItems.push(["gift", "Make gift"]);
  cbmItems.push(["invite", inRoom ? "Invite to '" + roomName + "'" : "Invite to room"]);
  cbmItems.push(["distance", "Distance is unknown"]);
  const list = $("cbmList"); list.innerHTML = "";
  cbmItems.forEach(([act, label], i) => {
    const d = document.createElement("div");
    d.className = "comm-item" + (i === cbmSel ? " sel" : "");
    d.textContent = label;
    d.onclick = () => { if (cbmSel === i) cbmActivate(); else { cbmSel = i; [...list.children].forEach((c, j) => c.classList.toggle("sel", j === cbmSel)); } };
    list.appendChild(d);
  });
  $("cbMenuModal").hidden = false;
}
$("cbmClose").onclick = () => { $("cbMenuModal").hidden = true; };
$("cbmChoose").onclick = () => cbmActivate();
$("cbmInfo").onclick = () => { if (!cbmUser) return; showProfile({ u: cbmUser }, true); };
$("cbmIgnore").onclick = () => { if (!cbmUser) return; if (cbmUser.toLowerCase() === "administrator"){ toast("\uD83D\uDC51 Administrator is the main admin \u2014 he cannot be blocked"); return; } const on = !isIgnored(cbmUser); setIgnore(cbmUser, on); toast(on ? ("🚫 " + cbmUser + " is now ignored") : ("✅ " + cbmUser + " is no longer ignored")); };
async function cbmActivate(){
  if (!cbmUser) return;
  const act = cbmItems[cbmSel][0]; const u = cbmUser;
  if (act === "pm"){ $("cbMenuModal").hidden = true; openPmDialog(u); }
  else if (act === "history"){ $("cbMenuModal").hidden = true; openPmDialog(u); }
  else if (act === "info") showProfile({ u }, true);
  else if (act === "photo"){ const p = await cmProfileOf(u); if (p.photo) openList("🖼️ Photo of " + u, `<div style="padding:10px;text-align:center"><img src="${safePhoto(p.photo)}" style="max-width:100%;border-radius:8px" alt="photo"></div>`); else toast(u + " has no photo"); }
  else if (act === "albums"){ openAlbums(u, u === me.username); }
  else if (act === "rating"){ const st = await primeStats(u); openList("⭐ Rating", `<div class="rs-note" style="padding:12px 14px;line-height:1.7"><b>${esc(u)}</b><br>Messages sent: ${st.total}<br>Rank: ${(rankOf(st.total) || {}).name || "—"}</div>`); }
  else if (act === "status"){ const p = await cmProfileOf(u); openList("💭 Status", `<div class="rs-note" style="padding:12px 14px;line-height:1.7"><b>${esc(u)}</b><br>${presenceSet.has(keyOf(u)) ? "🟢 Online now" : "⚪ Offline"}<br>${esc(p.about || "No status written.")}</div>`); }
  else if (act === "delcontact"){ $("cbMenuModal").hidden = true; $("contactsModal").hidden = false; await openContactsBook(); removeContact(u); }
  else if (act === "supermod") toast("👑 " + u + " is the Super-Moderator of BD Live Chat");
  else if (act === "send"){ openList("📤 Send to " + u, `<div style="padding:12px 14px;line-height:2">What do you want to send to <b>${esc(u)}</b>?<br><button id="sendPts" class="set-btn">💸 Send points</button> <button id="sendGiftBtn" class="set-btn">🎁 Send a gift</button></div>`); $("sendPts").onclick = () => { $("listModal").hidden = true; openTransfer(u); }; $("sendGiftBtn").onclick = () => { $("listModal").hidden = true; openGiftDialog(u); }; }
  else if (act === "transfer") openTransfer(u);
  else if (act === "gift") openGiftDialog(u);
  else if (act === "invite"){
    if (!(chatMode && chatMode.type === "room")) return toast("Open a room first, then invite");
    const room = [...DEFAULT_ROOMS, ...customRooms].find(r => r.id === chatMode.id) || { name: chatMode.name };
    await set(ref(db, "avacsbd/invites/" + keyOf(u) + "/" + chatMode.id), { from: me.username, roomId: chatMode.id, roomName: room.name, t: Date.now() });
    toast("✉️ Invitation sent to " + u);
  }
  else if (act === "distance"){ openList("📍 Distance", `<div class="rs-note" style="padding:12px 14px;line-height:1.7">Distance is not available.<br>BD Live Chat does not collect or share users' locations, so the distance to <b>${esc(u)}</b> cannot be shown.</div>`); }
}
function watchInvites(){
  const myK = keyOf(me.username);
  let ready = false; const seen = new Set(); const pending = [];
  const flush = () => { pending.forEach(s2 => { const v2 = s2.val() || {}; if (v2.t && v2.t < Date.now() - PM_KEEP_MS) return; if (!seen.has(s2.key)){ seen.add(s2.key); queueInvite(s2.key, v2); } }); pending.length = 0; };
  listenGlobal(onChildAdded(ref(db, "avacsbd/invites/" + myK), (s) => { if (!ready){ pending.push(s); return; } if (seen.has(s.key)) return; seen.add(s.key); queueInvite(s.key, s.val() || {}); }));
  get(ref(db, "avacsbd/invites/" + myK)).then(s => { if (s && s.val()){ const cut = Date.now() - PM_KEEP_MS; Object.entries(s.val()).forEach(([k, v]) => { if (v && v.t && v.t < cut) remove(ref(db, "avacsbd/invites/" + myK + "/" + k)).catch(() => {}); else seen.add(k); }); } ready = true; flush(); }).catch(() => { ready = true; flush(); });
}
const invQueue = [];
let invCurrent = null;
function queueInvite(key, v){ invQueue.push({ key, v }); if (!invCurrent) showNextInvite(); }
function showNextInvite(){
  invCurrent = invQueue.shift() || null;
  if (!invCurrent){ $("inviteModal").hidden = true; return; }
  const v = invCurrent.v;
  $("invTitle").textContent = v.from || "Someone";
  $("invBody").innerHTML = "<b>" + esc(v.from || "Someone") + "</b> invited you to '<b>" + esc(v.roomName || "a room") + "</b>'";
  $("inviteModal").hidden = false;
}
$("invGo").onclick = async () => {
  const cur = invCurrent; invCurrent = null; $("inviteModal").hidden = true;
  if (cur){
    const room = [...DEFAULT_ROOMS, ...customRooms].find(r => r.id === cur.v.roomId);
    if (room && room.priv) await set(ref(db, "avacsbd/roomsettings/" + room.id + "/access/" + keyOf(me.username)), { u: me.username, t: Date.now() }).catch(() => {});
    await remove(ref(db, "avacsbd/invites/" + keyOf(me.username) + "/" + cur.key)).catch(() => {});
    if (!room) toast("That room no longer exists");
    else if (chatMode && chatMode.type === "room" && chatMode.id === room.id) toast("You are already in this room");
    else openRoom(room);
  }
  showNextInvite();
};
$("invAbout").onclick = () => { const cur = invCurrent; invCurrent = null; $("inviteModal").hidden = true; if (cur && cur.v && cur.v.from) showProfile({ u: cur.v.from }); showNextInvite(); };
$("invClose").onclick = () => { invCurrent = null; $("inviteModal").hidden = true; showNextInvite(); };
function watchNotify(){
  const myK = keyOf(me.username);
  let ready = false; const seen = new Set(); const pendingN = [];
  const handleN = (s) => { if (seen.has(s.key)) return; seen.add(s.key); const v = s.val() || {}; remove(ref(db, "avacsbd/notify/" + myK + "/" + s.key)).catch(() => {});
    if (v.kind === "readonly"){ notifyPopup("\uD83D\uDD07 Read only", "<b>" + esc(v.from || "An admin") + "</b> set you <b>read-only</b> in room '<b>" + esc(v.room || "") + "</b>'<br>You can read messages, but you cannot send in that room."); notifyAlert(); }
    else if (v.kind === "readwrite"){ notifyPopup("\uD83D\uDD0A You can write again", "<b>" + esc(v.from || "An admin") + "</b> removed your read-only in room '<b>" + esc(v.room || "") + "</b>'<br>You can send messages in that room again."); notifyAlert(); }
  };
  listenGlobal(onChildAdded(ref(db, "avacsbd/notify/" + myK), (s) => { if (!ready){ pendingN.push(s); return; } handleN(s); }));
  get(ref(db, "avacsbd/notify/" + myK)).then(s => { if (s && s.val()) Object.entries(s.val()).forEach(([k, v]) => handleN({ key: k, val: () => v })); ready = true; pendingN.forEach(handleN); pendingN.length = 0; }).catch(() => { ready = true; pendingN.forEach(handleN); pendingN.length = 0; });
}
async function openInvites(){
  const s = await get(ref(db, "avacsbd/invites/" + keyOf(me.username))).catch(() => null);
  const cutI = Date.now() - PM_KEEP_MS;
  const inv = (s && s.val() ? Object.entries(s.val()) : []).filter(([k, v]) => { if (v && v.t && v.t < cutI){ remove(ref(db, "avacsbd/invites/" + keyOf(me.username) + "/" + k)).catch(() => {}); return false; } return true; });
  if (!inv.length){ openList("✉️ Invitations to rooms", "<div class='list-empty'>No invitations right now.</div>"); return; }
  openList("✉️ Invitations to rooms", inv.map(([k, v]) => `<div class="cb-row"><span class="cb-name">✉️ <b>${esc(v.from || "")}</b> invited you to '${esc(v.roomName || "")}'</span><span><button class="mini-btn blue" data-join="${k}">Join</button> <button class="mini-btn" data-dis="${k}">✕</button></span></div>`).join(""));
  $("listBody").querySelectorAll("[data-join]").forEach(b => b.onclick = async () => { const foundJ = inv.find(x => x[0] === b.dataset.join); if (!foundJ) return; const v = foundJ[1]; const room = [...DEFAULT_ROOMS, ...customRooms].find(r => r.id === v.roomId); if (room && room.priv) await set(ref(db, "avacsbd/roomsettings/" + room.id + "/access/" + keyOf(me.username)), { u: me.username, t: Date.now() }).catch(() => {}); await remove(ref(db, "avacsbd/invites/" + keyOf(me.username) + "/" + b.dataset.join)); $("listModal").hidden = true; if (room) openRoom(room); else toast("That room no longer exists"); });
  $("listBody").querySelectorAll("[data-dis]").forEach(b => b.onclick = async () => { await remove(ref(db, "avacsbd/invites/" + keyOf(me.username) + "/" + b.dataset.dis)); openInvites(); });
}
$("cbInfo").onclick = cbInfo;
$("cbClose").onclick = () => { $("contactsModal").hidden = true; };

// ---------- Community menu (People icon) ----------
const COMM = [
  { act: "contacts", label: "📖 Contacts book" },
  { act: "incoming", label: "📥 Incoming messages" },
  { act: "outgoing", label: "📤 Outgoing messages" },
  { act: "files", label: "📄 Incoming files" },
  { act: "invites", label: "✉️ Invitations to rooms" },
  { act: "ignore", label: "🚫 Ignore-list" },
  { act: "important", label: "⭐ Important messages" }
];
let commSel = 0;
function renderComm(){
  const list = $("commList");
  if (!list.children.length){
    list.innerHTML = COMM.map((c, i) => `<div class="comm-item" data-i="${i}">${c.label}</div>`).join("");
    list.querySelectorAll(".comm-item").forEach(el => { el.onclick = () => { const i = +el.dataset.i; if (commSel === i) commGo(); else { commSel = i; renderComm(); } }; });
  }
  list.querySelectorAll(".comm-item").forEach((el, i) => el.classList.toggle("sel", i === commSel));
}
function commGo(){ const act = COMM[commSel].act; commAction(act); }
$("commChoose").onclick = commGo;
$("commClose").onclick = () => { $("communityModal").hidden = true; };
function goHomeTo(fn){ setTimeout(fn, 60); }
function openProfileDlg(){ profileEditing = false; renderProfile(); const b = $("profileBox"); if (b) b.hidden = false; $("profileDlg").hidden = false; }
$("profileDlgClose").onclick = () => { $("profileDlg").hidden = true; };
$("btnLogout2").onclick = () => { localStorage.removeItem("avacsbd_session"); localStorage.removeItem("avacsbd_place"); location.reload(); };
function openList(title, html){ $("listTitle").textContent = title; $("listBody").innerHTML = html; $("listModal").hidden = false; }
$("listOk").onclick = () => { $("listModal").hidden = true; };
$("listClose").onclick = () => { $("listModal").hidden = true; };
function commAction(act){
  if (act === "contacts") openContactsBook();
  else if (act === "incoming"){
    openList("📥 Incoming messages", "<div class='rs-note'>Loading…</div>");
    get(ref(db, "avacsbd/inbox/" + keyOf(me.username))).then(s => {
      if (!s.exists()){ openList("📥 Incoming messages", "<div class='rs-note'>No incoming messages yet.</div>"); return; }
      const rows = Object.values(s.val()).sort((x, y) => (y.t || 0) - (x.t || 0));
      openList("📥 Incoming messages", rows.map(r => `<div class="list-row" data-u="${esc(r.u)}"><b>${esc(r.u)}${r.unread ? ` <span class="pm-badge">${parseInt(r.unread, 10) || 0}</span>` : ""}</b><span>${esc(r.last || "")}</span></div>`).join(""));
      $("listBody").querySelectorAll(".list-row").forEach(el => el.onclick = () => { $("listModal").hidden = true; openPmDialog(el.dataset.u); });
    }).catch(() => openList("📥 Incoming messages", "<div class='rs-note'>Could not load.</div>"));
  }
  else if (act === "outgoing"){
    openList("📤 Outgoing messages", "<div class='rs-note'>Loading…</div>");
    get(ref(db, "avacsbd/outbox/" + keyOf(me.username))).then(s => {
      if (!s.exists()){ openList("📤 Outgoing messages", "<div class='rs-note'>You have not sent any private messages yet.</div>"); return; }
      const rows = Object.values(s.val()).sort((x, y) => (y.t || 0) - (x.t || 0));
      openList("📤 Outgoing messages", rows.map(r => `<div class="list-row" data-u="${esc(r.u)}"><b>${esc(r.u)}</b><span>${esc(r.last || "")}</span></div>`).join(""));
      $("listBody").querySelectorAll(".list-row").forEach(el => el.onclick = () => { $("listModal").hidden = true; openPmDialog(el.dataset.u); });
    }).catch(() => openList("📤 Outgoing messages", "<div class='rs-note'>Could not load.</div>"));
  }
  else if (act === "files") openList("📄 Incoming files", "<div class='rs-note'>No incoming files.<br>File sharing is not available yet.</div>");
  else if (act === "invites") openInvites();
  else if (act === "ignore"){
    if (!ignoreList.length) openList("🚫 Ignore-list", "<div class='rs-note'>Your ignore list is empty.<br>Open a user's profile and tap 🚫 Ignore to add someone — their messages will no longer show for you.</div>");
    else {
      openList("🚫 Ignore-list", ignoreList.map(u => `<div class="list-row"><b>${esc(u)}</b><button class="mini-btn" data-un="${esc(u)}">Unignore</button></div>`).join(""));
      $("listBody").querySelectorAll("[data-un]").forEach(b => b.onclick = () => { setIgnore(b.dataset.un, false); toast("✅ " + b.dataset.un + " unignored"); commAction("ignore"); });
    }
  }
  else if (act === "important"){
    const nt = ($("newsText") && $("newsText").textContent || "").trim();
    openList("⭐ Important messages", `<div class="rs-note">📢 Latest announcement (News banner):</div><div class="imp-msg">${esc(nt || "No announcement right now.")}</div>`);
  }
}

// ---------- Tap empty space: close open options one by one (top first) ----------
const layerStack = [];
const layerObs = new MutationObserver((muts) => {
  muts.forEach(m => {
    const el = m.target, id = el.id;
    const i = layerStack.findIndex(l => l.id === id);
    if (el.hidden){ if (i >= 0) layerStack.splice(i, 1); }
    else if (i < 0) layerStack.push({ id, el, t: Date.now() });
  });
  layerStack.forEach((l, idx) => { if (l.id !== "pmPopup" && l.id !== "usersPanel") l.el.style.zIndex = 65 + idx; });
  const topNow = layerStack[layerStack.length - 1];
  if (topNow && topNow.id === "purseModal" && typeof loadBonus === "function") loadBonus().then(() => { if (!$("purseModal").hidden && typeof renderPurse === "function") renderPurse(); }).catch(() => {});
});
["roomModal", "profileModal", "roomSettingsModal", "aboutModal", "connectModal", "settingsModal", "usersPanel", "pmPopup", "pursePopup", "profileDlg", "communityModal", "listModal", "contactsModal", "chatMenuModal", "quickPmModal", "sentModal", "roomsModal", "roomsMenuModal", "roomInfoModal", "searchModal", "marketModal", "mkAddModal", "searchByModal", "nickSearchModal", "idSearchModal", "purseModal", "transferModal", "rouletteModal", "announceModal", "newsModal", "unModal", "doormanModal", "colorModal", "cbMenuModal", "usersRoomModal", "photoMenuModal", "giftModal", "fieldModal", "mainMenuModal", "forgotModal", "registerModal", "gmailModal", "albumsModal", "albumNameModal", "albumMenuModal", "albumViewModal", "noAlbumsModal", "goRoomModal", "inviteModal", "pmListModal", "pmViewModal", "smileyModal"].forEach(id => {
  const el = $(id); if (el) layerObs.observe(el, { attributes: true, attributeFilter: ["hidden"] });
});
let lastLayerClose = 0;
function layerTap(e){
  if (e.target !== document && !document.contains(e.target)) return; // target was re-rendered mid-tap — not an outside tap
  if (e.target.closest && e.target.closest(".smodal > *, .modal > *, #usersPanel, #pmPopup")) return; // taps inside any dialog card never close the dialog below, even when this tap just closed that dialog itself
  const top = layerStack[layerStack.length - 1];
  if (!top) return;
  if (Date.now() - (top.t || 0) < 400) return; // just opened by this same tap — do not close it
  if (top.id === "connectModal" && document.body.classList.contains("at-entry")) return; // entry login must stay until login
  const el = top.el;
  const box = (el.classList.contains("modal") || el.classList.contains("smodal")) ? el.firstElementChild : el;
  if (box && box.contains(e.target)) return;
  if (e.target.closest && e.target.closest("#btnUsers, #tbPeople")) return;
  if (el.id === "pmPopup" && typeof hidePmPopup === "function") hidePmPopup();
  else if (el.id === "pursePopup" && typeof closeNotif === "function") closeNotif();
  else el.hidden = true;
  lastLayerClose = Date.now();
}
// Double-tap on any empty space closes the top dialog (Faruk's rule).
let lastEmptyTap = 0;
document.addEventListener("click", (e) => {
  if (e.target.closest && e.target.closest(".smodal > *, .modal > *, #usersPanel, #pmPopup")){ lastEmptyTap = 0; return; }
  const now = Date.now();
  if (now - lastEmptyTap < 400){ lastEmptyTap = 0; layerTap(e); }
  else lastEmptyTap = now;
});

// ---------- Auto-login: stay logged in until the user logs out ----------
// The saved token never expires on the server, so a saved session should
// always restore. The old code tried checksession exactly once with no
// timeout and swallowed any failure, so a network blip or a slow Apps
// Script cold start silently left the user on the login screen, having
// to log in again by hand. Retry a few times, and only give up (and clear
// the saved login) when the server itself says the session is dead.
async function autoLogin(){
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem("avacsbd_session") || "null"); } catch (e) {}
  if (!saved || !saved.username || !saved.token) return;
  if (BACKEND.indexOf("http") !== 0) return;
  for (let attempt = 1; attempt <= 3; attempt++){
    const r = await Promise.race([api({ action: "checksession", user: saved.username, token: saved.token }).catch(() => null), new Promise(res => setTimeout(() => res(null), 12000))]);
    if (r && r.ok){ startSession(r.profile, saved.token); return; }
    if (r && !r.ok){
      // Server rejected the token (e.g. the password was reset, which
      // rotates the token) — forget it so the next launch does not keep
      // retrying a dead session.
      localStorage.removeItem("avacsbd_session");
      localStorage.removeItem("avacsbd_place");
      enterEntry();
      $("connectModal").hidden = false;
      return;
    }
    if (attempt < 3) await new Promise(res => setTimeout(res, 1500));
  }
  // Server never answered, but the login is still saved — say so plainly
  // instead of silently dropping the user on the login screen.
  enterEntry();
  $("connectModal").hidden = false;
  errorDialog("Couldn't reach the server — your login is still saved. Check your connection and reopen the site.");
}
autoLogin();

// ---------- News banner ----------
// News design tags from the News app: [b] [i] [u] [color=#hex] [glow=#hex] [line=#hex]
function formatNews(t){
  let s = String(t || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  s = s.replace(/\[b\]([\s\S]*?)\[\/b\]/gi, "<b>$1</b>")
       .replace(/\[i\]([\s\S]*?)\[\/i\]/gi, "<i>$1</i>")
       .replace(/\[u\]([\s\S]*?)\[\/u\]/gi, "<u>$1</u>")
       .replace(/\[color=(#[0-9a-fA-F]{3,8})\]([\s\S]*?)\[\/color\]/gi, '<span style="color:$1">$2</span>')
       .replace(/\[glow=(#[0-9a-fA-F]{3,8})\]([\s\S]*?)\[\/glow\]/gi, '<span style="text-shadow:0 0 6px $1, 0 0 14px $1">$2</span>')
       .replace(/\[line=(#[0-9a-fA-F]{3,8})\]([\s\S]*?)\[\/line\]/gi, '<span style="text-decoration:underline;text-decoration-color:$1;text-underline-offset:3px">$2</span>');
  return s;
}
let newsPlaylist = [], newsIdx = 0;
const UN_KEEP_MS = 12 * 60 * 60 * 1000;
function showNewsItem(){
  const el = $("newsText"); if (!el) return;
  if (!newsPlaylist.length){ $("newsBanner").hidden = true; return; }
  if (newsIdx >= newsPlaylist.length) newsIdx = 0;
  const it = newsPlaylist[newsIdx];
  el.innerHTML = it.html;
  el.style.animationDuration = it.secs + "s";
  $("newsBanner").hidden = false;
}
async function loadNews(){
  if (BACKEND.indexOf("http") !== 0) return;
  const r = await api({ action: "news" }).catch(() => null);
  const sn = await get(ref(db, "avacsbd/sitenews")).catch(() => null);
  let txt = "";
  if (sn && sn.exists() && sn.val().text) txt = sn.val().text;
  else if (r && r.ok && r.news) txt = r.news;
  const list = [];
  if (txt){
    let secs = 18;
    const sm = txt.match(/\[speed=(\d+)\]/);
    if (sm){ secs = Math.min(60, Math.max(4, +sm[1])); txt = txt.replace(/\[speed=\d+\]/g, ""); }
    list.push({ html: formatNews(txt), secs });
  }
  // Paid user news: each item lives exactly 12 hours, then it is deleted
  // from the server; the banner shows them one by one in turn.
  const un = await get(ref(db, "avacsbd/usernews")).catch(() => null);
  if (un && un.exists()){
    const v = un.val() || {};
    const cut = Date.now() - UN_KEEP_MS;
    const items = Object.entries(v).map(([id, a]) => ({ id, ...(a || {}) })).filter(a => a.text).sort((a, b) => (a.t || 0) - (b.t || 0));
    const dead = items.filter(a => (a.t || 0) < cut);
    if (dead.length){ const up = {}; dead.forEach(a => { up[a.id] = null; }); update(ref(db, "avacsbd/usernews"), up).catch(() => {}); }
    items.filter(a => (a.t || 0) >= cut).forEach(a => list.push({ html: esc(a.text), secs: Math.max(8, Math.min(30, Math.round(a.text.length / 3))) }));
  }
  newsPlaylist = list;
  if (newsIdx >= newsPlaylist.length) newsIdx = 0;
  showNewsItem();
}
loadNews();
setInterval(loadNews, 60000);
$("newsText").addEventListener("animationiteration", () => { if (newsPlaylist.length > 1){ newsIdx = (newsIdx + 1) % newsPlaylist.length; showNewsItem(); } });

// online counter (public)
let presenceSet = new Set();
onValue(ref(db, "avacsbd/presence"), (s) => { presenceSet = new Set(s.exists() ? Object.keys(s.val()) : []); $("onlineCount").textContent = presenceSet.size; if (!$("contactsModal").hidden) renderContactsBook(); });

function publishProfile(){
  if (!me) return;
  update(ref(db, "avacsbd/profiles/" + keyOf(me.username)), { u: me.username, color: me.color || "", icon: me.icon || "", gender: me.gender || "", country: me.country || "", about: me.about || "", id: me.id || 0, hasEmail: !!me.email, email: null, city: me.city || "", fam: me.fam || "", sib: (me.sib === undefined || me.sib === null) ? "" : me.sib, created: me.created || "", seen: Date.now(), albums: Object.values(myAlbums || {}).filter(al => al && al.type !== "Private").length });
}

// ---------- Profile ----------
function wireProfileSelection(scope){
  scope.querySelectorAll(".cp-table tr").forEach(tr => tr.addEventListener("click", () => {
    scope.querySelectorAll(".cp-table tr").forEach(x => x.classList.toggle("sel", x === tr));
  }));
}
function profCardHTML(info, own){
  const isOwn = own === true;
  const confirmed = isOwn ? !!me.email : !!info.hasEmail;
  const row = (k, v) => `<tr><td class="cp-k">${k}</td><td class="cp-v">${v}</td></tr>`;
  const txt = (v) => esc(v || "—");
  let h = `<table class="cp-table"><tbody>`;
  h += row("Nick", `<b style="color:${cssColor(info.color)}">${esc(info.u)}</b>`);
  h += row("User ID", info.id ? esc(String(info.id)) : "—");
  if (isOwn) h += row("Password", "********");
  h += row("Photo", safePhoto(info.photo) ? "Available" : "No photo");
  h += row("📷 Photoalbums", esc(String(info.albums != null ? info.albums : 0)));
  h += row("Gender", txt(info.gender));
  h += row("Avatar", info.icon ? esc(info.icon) : "Not chosen");
  h += row("Nick color", info.color ? esc(String(info.color).toUpperCase()) : "\u2014");
  if (isOwn) h += row("\uD83C\uDFA8 Message text color", info.roombg ? `<span style="display:inline-block;width:14px;height:14px;border-radius:3px;border:1px solid #9db4cc;vertical-align:-2px;background:${cssColor(info.roombg, "transparent")}"></span> ${esc(String(info.roombg).toUpperCase())}` : "Default");
  h += row("Personal", txt(info.about));
  h += row("City", txt(info.city));
  h += row("Country/region", txt(info.country ? String(info.country).toUpperCase() : ""));
  h += row("⭐Record type", confirmed ? "Confirmed" : "Not confirmed");
  h += row("Friends count", String(info.friends != null ? info.friends : 0));
  h += row("Family status", txt(info.fam));
  h += row("Brothers/Sisters", (info.sib === "" || info.sib == null) ? "—" : esc(String(info.sib)));
  if (isOwn) h += row("E-mail", txt(info.email));
  h += `</tbody></table>`;
  return h;
}
let profileEditing = false, editColor = "";
function shrinkPhoto(img){
  let scale = Math.min(1, 800 / Math.max(img.width, img.height));
  for (let attempt = 0; attempt < 4; attempt++){
    const cv = document.createElement("canvas"); cv.width = Math.round(img.width * scale); cv.height = Math.round(img.height * scale);
    cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
    for (const q of [0.8, 0.65, 0.5]){ const data = cv.toDataURL("image/jpeg", q); if (data.length <= 450000) return data; }
    scale *= 0.7;
  }
  return null;
}
function savePhotoData(data){
  if (!data) return toast("Photo is too big \u2014 try another one");
  if (photoTarget && photoTarget.kind === "album"){
    const id = photoTarget.id;
    push(ref(db, "avacsbd/albums/" + keyOf(me.username) + "/" + id + "/photos"), data).then((r) => {
      if (myAlbums[id]){ myAlbums[id].photos = myAlbums[id].photos || {}; myAlbums[id].photos[r.key] = data; }
      $("photoMenuModal").hidden = true;
      if (albumsCtx && albumsCtx.viewId === id){ const e = albumsCtx.entries.find(([x]) => x === id); if (e){ e[1].photos = myAlbums[id].photos; } renderAlbumView(); }
      refreshOwnAlbums();
      toast("Photo added to album \uD83D\uDCF7");
    }).catch(() => toast("Photo save failed"));
    return;
  }
  saveProfilePhoto(data);
}
let photoMode = "make";
let photoTarget = { kind: "profile" };
let myAlbums = {};
let albumsCtx = null;
let albumNameCb = null, albumMenuSel = 0;
function albumDate(ts){ const d = new Date(ts || Date.now()); const p = (n) => String(n).padStart(2, "0"); return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()); }
function albumPhotoCount(al){ return al && al.photos ? Object.keys(al.photos).length : 0; }
async function loadMyAlbums(){
  const s = await get(ref(db, "avacsbd/albums/" + keyOf(me.username))).catch(() => null);
  myAlbums = s && s.exists() ? s.val() : {};
  publishProfile(); renderProfile();
}
function saveProfilePhoto(data){
  update(ref(db, "avacsbd/profiles/" + keyOf(me.username)), { photo: data }).then(() => { me.photo = data; profileEditing = false; $("photoMenuModal").hidden = true; renderProfile(); toast("Photo saved \uD83D\uDCF7"); }).catch(() => toast("Photo save failed"));
}
async function openAlbums(user, own){
  let data = {};
  if (own) data = myAlbums;
  else { const s = await get(ref(db, "avacsbd/albums/" + keyOf(user))).catch(() => null); data = s && s.exists() ? s.val() : {}; }
  const entries = Object.entries(data).filter(([, al]) => al && (own || al.type !== "Private")).sort((x, y) => (x[1].created || 0) - (y[1].created || 0));
  albumsCtx = { user, own, entries, sel: 0, viewId: null };
  if (!entries.length){
    if (own){ $("noAlbumsModal").hidden = false; }
    else toast(user + " has no photo albums");
    return;
  }
  $("albumsTitle").textContent = own ? "\uD83D\uDCF7 Photoalbums" : "\uD83D\uDCF7 Photoalbums of " + user;
  $("albumsMenuBtn").style.display = own ? "" : "none";
  renderAlbumsList();
  $("albumsModal").hidden = false;
}
function renderAlbumsList(){
  const list = $("albumsList"); list.innerHTML = "";
  albumsCtx.entries.forEach(([id, al], i) => {
    const d = document.createElement("div");
    d.className = "comm-item" + (i === albumsCtx.sel ? " sel" : "");
    d.innerHTML = `<span>${esc(al.name)}</span><span style="float:right">${esc(al.type || "Public")} &nbsp;[${albumPhotoCount(al)}] &nbsp;${albumDate(al.created)}</span>`;
    d.onclick = () => { if (albumsCtx.sel === i){ openAlbumView(); } else { albumsCtx.sel = i; renderAlbumsList(); } };
    list.appendChild(d);
  });
}
function openAlbumName(title, prefill, cb){
  $("albumNameTitle").textContent = title;
  $("albumNameIn").value = prefill || "";
  albumNameCb = cb;
  $("albumNameModal").hidden = false;
  setTimeout(() => $("albumNameIn").focus(), 60);
}
async function createAlbum(name){
  const al = { name, type: "Public", created: Date.now(), photos: {} };
  const r = push(ref(db, "avacsbd/albums/" + keyOf(me.username)), al);
  myAlbums[r.key] = al;
  publishProfile(); renderProfile();
  albumsCtx = { user: me.username, own: true, entries: Object.entries(myAlbums).sort((x, y) => (x[1].created || 0) - (y[1].created || 0)), sel: 0, viewId: null };
  $("albumsTitle").textContent = "\uD83D\uDCF7 Photoalbums";
  $("albumsMenuBtn").style.display = "";
  renderAlbumsList();
  $("albumsModal").hidden = false;
  toast("Album created \uD83D\uDCF7");
}
function refreshOwnAlbums(){
  if (!albumsCtx) return;
  albumsCtx.entries = Object.entries(myAlbums).sort((x, y) => (x[1].created || 0) - (y[1].created || 0));
  if (albumsCtx.sel >= albumsCtx.entries.length) albumsCtx.sel = Math.max(0, albumsCtx.entries.length - 1);
  renderAlbumsList(); publishProfile(); renderProfile();
}
function openAlbumView(){
  const e = albumsCtx && albumsCtx.entries[albumsCtx.sel];
  if (!e) return;
  albumsCtx.viewId = e[0];
  $("albumAddPhoto").style.display = albumsCtx.own ? "" : "none";
  renderAlbumView();
  $("albumViewModal").hidden = false;
}
function renderAlbumView(){
  const e = albumsCtx && albumsCtx.entries.find(([id]) => id === albumsCtx.viewId);
  if (!e) return;
  const al = e[1];
  $("albumViewTitle").textContent = "\uD83D\uDCF7 " + al.name;
  const grid = $("albumPhotos"); grid.innerHTML = "";
  const photos = al.photos ? Object.entries(al.photos) : [];
  if (!photos.length){ grid.innerHTML = `<div class="list-empty" style="grid-column:1/-1">No photos in this album yet.</div>`; return; }
  photos.forEach(([pid, data]) => {
    const img = document.createElement("img");
    img.className = "alb-thumb"; img.src = data; img.alt = "photo";
    img.onclick = () => openAlbumPhoto(pid, data);
    grid.appendChild(img);
  });
}
function openAlbumPhoto(pid, data){
  let html = `<div style="padding:10px;text-align:center"><img src="${safePhoto(data)}" style="max-width:100%;border-radius:8px" alt="photo">`;
  if (albumsCtx.own) html += `<div style="margin-top:10px"><button id="albSetProfile" class="set-btn">Set as profile photo</button> <button id="albDelPhoto" class="set-btn">\uD83D\uDDD1\uFE0F Delete photo</button></div>`;
  html += `</div>`;
  openList("\uD83D\uDCF7 Photo", html);
  if (albumsCtx.own){
    $("albSetProfile").onclick = () => { $("listModal").hidden = true; saveProfilePhoto(data); };
    $("albDelPhoto").onclick = async () => {
      await remove(ref(db, "avacsbd/albums/" + keyOf(me.username) + "/" + albumsCtx.viewId + "/photos/" + pid));
      const e = albumsCtx.entries.find(([id]) => id === albumsCtx.viewId);
      if (e && e[1].photos) delete e[1].photos[pid];
      if (myAlbums[albumsCtx.viewId] && myAlbums[albumsCtx.viewId].photos) delete myAlbums[albumsCtx.viewId].photos[pid];
      $("listModal").hidden = true; renderAlbumView(); refreshOwnAlbums();
      toast("Photo deleted");
    };
  }
}
function openPhotoMenu(target){
  photoTarget = target || { kind: "profile" };
  photoMode = "make";
  $("photoUrlRow").hidden = true; $("photoUrlIn").value = "";
  const oldView = $("pmViewItem"); if (oldView) oldView.remove();
  if (photoTarget.kind === "profile" && typeof me !== "undefined" && me && safePhoto(me.photo)){
    const vd = document.createElement("div");
    vd.className = "comm-item"; vd.id = "pmViewItem"; vd.dataset.pm = "view"; vd.textContent = "\uD83D\uDCF7 View photo";
    $("photoMenuList").appendChild(vd); wirePhotoItem(vd);
  }
  $("photoMenuList").querySelectorAll(".comm-item").forEach((it, i) => it.classList.toggle("sel", i === 0));
  $("photoMenuModal").hidden = false;
}
// Website photo pickers (in the app, AvPhotoBridge supplies the photo; in a browser these file inputs do)
["edPhotoCam", "edPhotoFile"].forEach(id => { const inp = $(id); if (inp) inp.addEventListener("change", () => { const f = inp.files && inp.files[0]; inp.value = ""; if (!f) return; const ourl = URL.createObjectURL(f); const img = new Image(); img.onload = () => { URL.revokeObjectURL(ourl); let data = null; try { data = shrinkPhoto(img); } catch (e) { return toast("Could not read that photo"); } savePhotoData(data); }; img.onerror = () => { URL.revokeObjectURL(ourl); toast("Could not read that photo"); }; img.src = ourl; }); });
function loadPhotoFromUrl(url){
  const img = new Image(); img.crossOrigin = "anonymous";
  img.onload = () => { let data = null; try { data = shrinkPhoto(img); } catch (e) { return toast("That site does not allow using its photo directly"); } savePhotoData(data); };
  img.onerror = () => toast("Could not load that photo link");
  img.src = url;
}
function renderProfile(){
  if (!me) return;
  const box = $("profileBox");
  box.innerHTML = profCardHTML({ u: me.username, color: me.color, icon: me.icon, gender: me.gender, country: me.country, about: me.about, id: me.id, city: me.city, fam: me.fam, sib: me.sib, photo: me.photo, email: me.email, albums: Object.keys(myAlbums).length, roombg: me.roombg || "" }, true) +
    `<button id="ownChange" class="change-bar" type="button">Change</button>`;
  const oc = $("ownChange"); if (oc) oc.onclick = () => changeSelectedRow();
  wireOwnRows(box);
}
function wireOwnRows(box){
  box.querySelectorAll(".cp-table tr").forEach((tr, i) => {
    tr.style.cursor = "pointer";
    tr.addEventListener("click", () => {
      const wasSel = tr.classList.contains("sel");
      box.querySelectorAll(".cp-table tr").forEach(x => x.classList.toggle("sel", x === tr));
      if (i === 3){ openPhotoMenu(); return; }
      if (i === 4){ openAlbums(me.username, true); return; }
      if (wasSel) openRowEditor(i);
    });
  });
}
function changeSelectedRow(){
  const box = $("profileBox");
  const rows = [...box.querySelectorAll(".cp-table tr")];
  const i = rows.findIndex(x => x.classList.contains("sel"));
  if (i < 0){ infoPopup("\u2139\uFE0F Notice", "Select a row first, then tap Change"); return; }
  if (i === 3){ openPhotoMenu(); return; }
  if (i === 4){ openAlbums(me.username, true); return; }
  openRowEditor(i);
}
let feState = null;
function hexToHsv(hex){
  const n = parseInt(String(hex || "#000000").slice(1), 16);
  const r = (n >> 16 & 255) / 255, g = (n >> 8 & 255) / 255, b = (n & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d){ if (mx === r) h = ((g - b) / d) % 6; else if (mx === g) h = (b - r) / d + 2; else h = (r - g) / d + 4; h *= 60; if (h < 0) h += 360; }
  return { h: Math.round(h), s: mx ? Math.round(d / mx * 100) : 0, v: Math.round(mx * 100) };
}
function hsvToHex(h, s, v){
  s /= 100; v /= 100;
  const c = v * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = v - c;
  let r = 0, g = 0, b = 0;
  if (h < 60){ r = c; g = x; } else if (h < 120){ r = x; g = c; } else if (h < 180){ g = c; b = x; } else if (h < 240){ g = x; b = c; } else if (h < 300){ r = x; b = c; } else { r = c; b = x; }
  const t = (n) => Math.round((n + m) * 255).toString(16).padStart(2, "0");
  return "#" + t(r) + t(g) + t(b);
}
function rgbBoardHTML(hex){
  const p = hexToHsv(hex);
  return `<div class="rgb-board"><div class="rgb-lab">Hue</div><input type="range" class="rgb-h" min="0" max="360" value="${p.h}"><div class="rgb-lab">Saturation</div><input type="range" class="rgb-s" min="0" max="100" value="${p.s}"><div class="rgb-lab">Value</div><input type="range" class="rgb-v" min="0" max="100" value="${p.v}"><div class="rgb-prev-row"><span>Chosen color</span><span class="rgb-hex"></span><span class="rgb-prev"></span></div></div>`;
}
function wireRgbBoard(scope, onPick){
  const hEl = scope.querySelector(".rgb-h"), sEl = scope.querySelector(".rgb-s"), vEl = scope.querySelector(".rgb-v");
  const prev = scope.querySelector(".rgb-prev"), hexEl = scope.querySelector(".rgb-hex");
  if (!hEl) return;
  const upd = (fire) => {
    const hex = hsvToHex(+hEl.value, +sEl.value, +vEl.value);
    hEl.style.background = "linear-gradient(90deg,#ff0000,#ffff00,#00ff00,#00ffff,#0000ff,#ff00ff,#ff0000)";
    sEl.style.background = `linear-gradient(90deg, ${hsvToHex(+hEl.value, 0, +vEl.value)}, ${hsvToHex(+hEl.value, 100, +vEl.value)})`;
    vEl.style.background = `linear-gradient(90deg, #000000, ${hsvToHex(+hEl.value, +sEl.value, 100)})`;
    prev.style.background = hex;
    hexEl.textContent = hex.toUpperCase();
    if (fire) onPick(hex);
  };
  [hEl, sEl, vEl].forEach(el => el.addEventListener("input", () => upd(true)));
  upd(false);
}
function feOpen(title, bodyHTML){
  $("feTitle").textContent = title;
  $("feBody").innerHTML = bodyHTML;
  $("fieldModal").hidden = false;
  const inp = $("feInput");
  if (inp) setTimeout(() => inp.focus(), 60);
}
function feClose(){ $("fieldModal").hidden = true; feState = null; }
async function feSaveProfile(patch, okMsg){
  const r = await api({ action: "updateprofile", user: me.username, token, ...patch }).catch(() => null);
  if (r && r.ok){
    const photo = me.photo, by = me.byear;
    me = { ...me, ...r.profile };
    me.photo = photo; me.byear = by;
    publishProfile(); renderProfile(); feClose();
    toast(okMsg || "Saved \u2705");
  } else errorDialog(r ? r.error : "Server problem \u2014 try again");
}
function openRowEditor(i){
  if (!me) return;
  const fixed = { 0: "Nick", 1: "User ID", 12: "Record type", 13: "Friends count" };
  if (fixed[i]){ infoPopup("\u2139\uFE0F Notice", "<b>" + fixed[i] + "</b> cannot be changed"); return; }
  if (i === 2){
    feState = { kind: "pass" };
    feOpen("\uD83D\uDD10 Password", `<input id="feInput" type="password" maxlength="40" placeholder="New password (min 6 characters)" style="width:100%">`);
    return;
  }
  if (i === 5 || i === 14){
    const isGender = i === 5;
    const opts = isGender ? ["Male", "Female", "Secret"] : ["", "Single", "Married", "In a relationship", "Secret"];
    const cur = isGender ? (me.gender || "Secret") : (me.fam || "");
    feState = { kind: "choice", field: isGender ? "gender" : "fam", value: cur };
    feOpen(isGender ? "Gender" : "Family status", opts.map(o => `<div class="comm-item${o === cur ? " sel" : ""}" data-v="${esc(o)}">${o === "" ? "\u2014" : esc(o)}</div>`).join(""));
    $("feBody").querySelectorAll(".comm-item").forEach(it => it.onclick = () => {
      if (it.classList.contains("sel")){ $("feOk").click(); return; }
      feState.value = it.dataset.v;
      $("feBody").querySelectorAll(".comm-item").forEach(x => x.classList.toggle("sel", x === it));
    });
    return;
  }
  if (i === 6){
    const AVATARS = ["\uD83D\uDC31", "\uD83D\uDC3C", "\uD83E\uDD8A", "\uD83D\uDC0A", "\uD83D\uDC25", "\uD83E\uDD89", "\uD83E\uDD8B", "\uD83C\uDF52"];
    feState = { kind: "choice", field: "icon", value: me.icon || "" };
    feOpen("Avatar", `<div style="display:flex;flex-wrap:wrap;gap:10px;justify-content:center;padding:6px 2px">` + AVATARS.map(e => `<button type="button" class="avatar-pick${e === feState.value ? " sel" : ""}" data-v="${e}">${e}</button>`).join("") + `</div><div class="comm-item${feState.value === "" ? " sel" : ""}" data-v="" style="text-align:center">Not chosen</div>`);
    $("feBody").querySelectorAll("[data-v]").forEach(el => el.onclick = () => {
      if (el.classList.contains("sel")){ $("feOk").click(); return; }
      feState.value = el.dataset.v;
      $("feBody").querySelectorAll("[data-v]").forEach(x => x.classList.toggle("sel", x === el));
    });
    return;
  }
  if (i === 7){
    const owned = (typeof bonusCache !== "undefined" && bonusCache && bonusCache.ownedColors) ? Object.keys(bonusCache.ownedColors).map(k => "#" + k) : [];
    const all = [...COLORS, ...owned.filter(c => !COLORS.includes(c))];
    feState = { kind: "choice", field: "color", value: me.color || COLORS[0] };
    const curCustom = me.color && !all.includes(me.color) ? me.color : "#ff00aa";
    feOpen("Nick color", `<div style="display:flex;flex-wrap:wrap;gap:8px;padding:4px 2px">` + all.map(c => `<button type="button" class="cdot${c === feState.value ? " sel" : ""}" data-c="${c}" style="background:${c}" aria-label="colour"></button>`).join("") + `</div>` +
      `<div style="margin-top:10px;border-top:1px solid #dfe7f5;padding-top:10px"><div style="font-weight:700;margin-bottom:6px">Custom color (RGB) \u2014 \uD83E\uDE99 $10</div>` + rgbBoardHTML(curCustom) + `<div style="font-size:12px;color:#5f7268;margin-top:6px">Buying a custom colour once (\uD83E\uDE99 $10) makes it yours \u2014 using it again is free.</div></div>`);
    $("feBody").querySelectorAll(".cdot[data-c]").forEach(d => d.onclick = () => {
      if (d.classList.contains("sel")){ $("feOk").click(); return; }
      feState.value = d.dataset.c;
      $("feBody").querySelectorAll(".cdot").forEach(x => x.classList.toggle("sel", x === d));
    });
    wireRgbBoard($("feBody"), (hex) => { feState.value = hex; $("feBody").querySelectorAll(".cdot").forEach(x => x.classList.remove("sel")); });
    return;
  }
  if (i === 8){
    const ROOM_COLORS = COLORS;
    feState = { kind: "roomcolor", value: me.roombg || "" };
    const curC = me.roombg && !ROOM_COLORS.includes(me.roombg) ? me.roombg : "#1663c7";
    feOpen("\uD83C\uDFA8 Message text color", `<div class="comm-item${feState.value === "" ? " sel" : ""}" data-v="" style="text-align:center">Default</div><div style="display:flex;flex-wrap:wrap;gap:8px;padding:8px 2px 4px">` + ROOM_COLORS.map(c => `<button type="button" class="cdot${c === feState.value ? " sel" : ""}" data-v="${c}" style="background:${c}" aria-label="colour"></button>`).join("") + `</div><div style="margin-top:8px;border-top:1px solid #dfe7f5;padding-top:10px"><div style="font-weight:700;margin-bottom:6px">Custom color (RGB) \u2014 free</div>` + rgbBoardHTML(curC) + `</div>`);
    $("feBody").querySelectorAll("[data-v]").forEach(el => el.onclick = () => {
      if (el.classList.contains("sel")){ $("feOk").click(); return; }
      feState.value = el.dataset.v;
      $("feBody").querySelectorAll("[data-v]").forEach(x => x.classList.toggle("sel", x === el));
    });
    wireRgbBoard($("feBody"), (hex) => { feState.value = hex; $("feBody").querySelectorAll("[data-v]").forEach(x => x.classList.remove("sel")); });
    return;
  }
  const textFields = { 9: ["Personal", "about", me.about || "", "text", 120], 10: ["City", "city", me.city || "", "text", 40], 11: ["Country/region", "country", me.country || "", "text", 40], 15: ["Brothers/Sisters", "sib", (me.sib == null ? "" : String(me.sib)), "number", 3], 16: ["E-mail", "email", me.email || "", "email", 60] };
  const tf = textFields[i];
  if (tf){
    feState = { kind: "text", field: tf[1] };
    feOpen(tf[0], `<input id="feInput" type="${tf[3]}" maxlength="${tf[4]}" value="${esc(tf[2])}" style="width:100%">`);
  }
}
async function feSaveRoomColor(){
  const v = feState.value || "";
  me.roombg = v || null;
  await update(ref(db, "avacsbd/profiles/" + keyOf(me.username)), { roombg: v || null }).catch(() => {});
  renderProfile(); feClose();
  toast("\uD83C\uDFA8 Message text color saved");
}
async function feSaveColor(){
  const v = feState.value;
  const owned = (typeof bonusCache !== "undefined" && bonusCache && bonusCache.ownedColors) || {};
  if (!COLORS.includes(v) && !owned[colKey(v)] && v !== (me.color || "")){
    if (!isSuper() && ((bonusCache && bonusCache.points) || 0) < 10) return errorDialog("Not enough points \u2014 a custom nick color costs \uD83E\uDE99 $10 (you have \uD83E\uDE99 $" + ((bonusCache && bonusCache.points) || 0) + ")");
    let paidTx = false;
    if (isSuper()){
      await update(ref(db, "avacsbd/bonus/" + keyOf(me.username)), { ["ownedColors/" + colKey(v)]: true }).catch(() => {});
    } else {
      const ck = colKey(v);
      const prePts = (bonusCache && bonusCache.points) || 0;
      const tx = await runTransaction(ref(db, "avacsbd/bonus/" + keyOf(me.username)), (cur) => { if (cur === null) return { points: 0 }; cur = cur || {}; if (cur.ownedColors && cur.ownedColors[ck]) return cur; if ((cur.points || 0) < 10) return; cur.points = (cur.points || 0) - 10; if (!cur.ownedColors) cur.ownedColors = {}; cur.ownedColors[ck] = true; return cur; }).catch(() => null);
      if (!tx) return errorDialog("Server problem \u2014 try again");
      if (!tx.committed) return errorDialog("Not enough points \u2014 a custom nick color costs \uD83E\uDE99 $10");
      const snapC = (tx.snapshot && tx.snapshot.val()) || {};
      paidTx = !!((snapC.ownedColors || {})[ck]) && (prePts - (snapC.points || 0)) >= 10;
    }
    if (paidTx && bonusCache) bonusCache.points = (bonusCache.points || 0) - 10;
    if (bonusCache){ if (!bonusCache.ownedColors) bonusCache.ownedColors = {}; bonusCache.ownedColors[colKey(v)] = true; }
    if (paidTx || isSuper()) purseLog("\uD83C\uDFA8 Custom nick color \u2014 \uD83E\uDE99 $10");
  }
  feSaveProfile({ color: v });
}
$("feClose").onclick = feClose;
$("feCancel").onclick = feClose;
$("feOk").onclick = async () => {
  if (!feState) return;
  if (feState.kind === "roomcolor"){ feSaveRoomColor(); return; }
  if (feState.kind === "pass"){
    const np = $("feInput").value;
    if (!np || np.length < 6) return errorDialog("New password must be at least 6 characters");
    const r = await api({ action: "changepass", user: me.username, token, newpass: np }).catch(() => null);
    if (r && r.ok){ if (r.token){ token = r.token; localStorage.setItem("avacsbd_session", JSON.stringify({ username: me.username, token: r.token })); } feClose(); toast("Password changed \u2705"); } else errorDialog(r ? r.error : "Server problem \u2014 try again");
    return;
  }
  if (feState.kind === "choice"){ if (feState.field === "color") feSaveColor(); else feSaveProfile({ [feState.field]: feState.value }); return; }
  if (feState.kind === "text"){
    const v = $("feInput").value.trim();
    if (feState.field === "email" && v && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) return errorDialog("Gmail address looks wrong");
    feSaveProfile({ [feState.field]: v });
  }
};
$("btnProfile").onclick = () => openProfileDlg();

// ---------- Rooms ----------
let roomTotalCount = {}, totalsCacheAt = 0, totalsInflight = null;
function fetchRoomTotals(){
  if (Date.now() - totalsCacheAt < 60000 && Object.keys(roomTotalCount).length) return Promise.resolve(roomTotalCount);
  if (totalsInflight) return totalsInflight;
  totalsInflight = (async () => {
    try { const sn = await get(ref(db, "avacsbd/roomstats")); const v = sn && sn.exists() ? sn.val() : {}; const out = {}; Object.entries(v || {}).forEach(([k, x]) => { out[k] = (x && x.total) || 0; }); roomTotalCount = out; totalsCacheAt = Date.now(); } catch (e) {}
    totalsInflight = null; return roomTotalCount;
  })();
  return totalsInflight;
}
let roomMsgCount = {};
let countsCacheAt = 0, countsInflight = null;
async function fetchRoomMsgCounts(){
  if (countsInflight) return countsInflight;
  if (Date.now() - countsCacheAt < 60000 && Object.keys(roomMsgCount).length) return roomMsgCount;
  countsInflight = (async () => {
    const all = [...DEFAULT_ROOMS, ...customRooms];
    const counts = {};
    const cu = auth.currentUser; const ctok = cu ? await cu.getIdToken().catch(() => null) : null;
    await Promise.all(all.map(async r => { try { if (!ctok) throw new Error("notok"); const rr = await fetch("https://random-chat-world-default-rtdb.firebaseio.com/avacsbd/chat/" + r.id + ".json?auth=" + ctok + "&shallow=true"); const jj = await rr.json(); counts[r.id] = jj ? Object.keys(jj).length : 0; } catch (e) { const s = await get(ref(db, "avacsbd/chat/" + r.id)).catch(() => null); counts[r.id] = s && s.val() ? Object.keys(s.val()).length : 0; } }));
    roomMsgCount = counts; countsCacheAt = Date.now(); countsInflight = null;
    return counts;
  })().catch(() => { countsInflight = null; return roomMsgCount; });
  return countsInflight;
}
const byMsgCount = (x, y) => (roomMsgCount[y.id] || 0) - (roomMsgCount[x.id] || 0);
function assignSerials(){
  DEFAULT_ROOMS.forEach((r, i) => { r.serial = i + 1; });
  customRooms.forEach((r, i) => { r.serial = /^\d+$/.test(r.id) ? parseInt(r.id, 10) : DEFAULT_ROOMS.length + i + 1; });
}
let deletedRooms = {};
function applyDeletedRooms(){
  DEFAULT_ROOMS = DEFAULT_ROOMS.filter(r => !deletedRooms[r.id]);
  customRooms = customRooms.filter(r => !deletedRooms[r.id]);
}
async function loadRooms(){
  const r = await api({ action: "rooms" }).catch(() => null);
  customRooms = r && r.ok ? r.rooms : [];
  applyDeletedRooms();
  assignSerials();
  renderRooms();
}
function renderRooms(){
  const list = $("roomList"); list.innerHTML = "";
  fetchRoomMsgCounts().then(() => {
    const rows = [...list.children];
    rows.sort((x, y) => (roomMsgCount[y.dataset.rid] || 0) - (roomMsgCount[x.dataset.rid] || 0));
    rows.forEach(r => { list.appendChild(r); const el = r.querySelector(".room-topic"); if (el && !el.dataset.done){ el.dataset.done = 1; el.textContent += " · 💬 " + (roomMsgCount[r.dataset.rid] || 0); } });
  });
  [...DEFAULT_ROOMS, ...customRooms.filter(r => !r.priv)].forEach(room => {
    const row = document.createElement("div"); row.className = "room-row"; row.dataset.rid = room.id;
    row.innerHTML = `<div><div class="room-name">${esc(room.name)}</div><div class="room-topic">${esc(room.topic || "")} · ID: ${room.serial}</div></div><div class="room-count" id="rc-${room.id}">…</div>`;
    row.onclick = () => openRoom(room);
    list.appendChild(row);
    get(ref(db, "avacsbd/members/" + room.id)).then(s2 => { const el = $("rc-" + room.id); if (el) el.textContent = "\u{1F465} " + (s2.exists() ? Object.keys(s2.val()).length : 0); }).catch(() => {});
  });
}
let creatingPrivate = false;
function openCreateRoom(priv){ creatingPrivate = !!priv; document.querySelector("#roomModal h3").textContent = priv ? "\uD83D\uDD12 Create private room" : "\u2795 Create your room"; $("roomModal").hidden = false; }
$("btnCreateRoom").onclick = () => openCreateRoom(false);
$("btnRoomCancel").onclick = () => $("roomModal").hidden = true;
$("btnRoomCreate").onclick = async () => {
  const name = $("newRoomName").value.trim(); if (!name) return toast("Room name needed");
  const r = await api({ action: "createroom", user: me.username, token, name, topic: $("newRoomTopic").value.trim(), priv: creatingPrivate ? "1" : "" }).catch(() => null);
  if (!r || !r.ok) return toast(r ? r.error : "Server problem");
  $("roomModal").hidden = true; $("roomsModal").hidden = true; $("roomsMenuModal").hidden = true; $("privModal").hidden = true;
  if (creatingPrivate) r.room.priv = true;
  set(ref(db, "avacsbd/roommeta/" + r.room.id), { lang: $("newRoomLang").value, created: Date.now() });
  customRooms.push(r.room); assignSerials(); renderRooms();
  openRoom(r.room);
  toast("Room created! 🎉");
};

// ---------- Chat (room + PM share this view) ----------
function esc(t){ const d = document.createElement("div"); d.textContent = t ?? ""; return d.innerHTML.replace(/"/g, "&quot;"); }
function colKey(v){ return String(v || "").replace("#", ""); }
function cssColor(v, fb){ v = String(v == null ? "" : v); return /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(v) ? v : (fb || "#1663c7"); }
function safePhoto(v){ v = String(v == null ? "" : v); return /^(data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=]+|https:\/\/[^\s"'<>]+)$/i.test(v) ? v : ""; }
function todayStart(){ const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); }
const PM_KEEP_MS = 5 * 24 * 3600 * 1000; // private messages live 5 days, then auto-remove from the server
function freshMsg(s, since){ const m = s.val(); if (!m) return null; const cut = since != null ? since : todayStart(); if (m.t && m.t < cut){ remove(s.ref); return null; } return m; }
function sysMsg(text){ const d = document.createElement("div"); d.className = "msg sys"; d.textContent = text; d.onclick = () => selectMsg(d); (typeof msgBatch !== "undefined" && msgBatch ? msgBatch : $("messages")).appendChild(d); if (!(typeof msgBatch !== "undefined" && msgBatch)) $("messages").scrollTop = $("messages").scrollHeight; }
function selectMsg(el){ const box = $("messages"); if (!box || !el) return; const prev = box.querySelector(".msg.sel"); if (prev === el){ el.classList.remove("sel"); return; } if (prev) prev.classList.remove("sel"); el.classList.add("sel"); }
const NICK_ICONS = ["⭐", "😊", "🌹", "💎", "🔥", "🎵", "⚡", "🦋", "🍀", "😎"];
function nickIcon(name){ let h = 0; for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0; return NICK_ICONS[h % NICK_ICONS.length]; }
const RANKS = [
  { min: 5000, name: "Diamond", cls: "rank-diamond", sym: "💎" },
  { min: 2000, name: "Platinum", cls: "rank-platinum", sym: "👑" },
  { min: 750, name: "Gold", cls: "rank-gold", sym: "👑" },
  { min: 250, name: "Silver", cls: "rank-silver", sym: "👑" },
  { min: 50, name: "Bronze", cls: "rank-bronze", sym: "👑" }
];
let statsCache = {};
function rankOf(total){ for (const r of RANKS) if (total >= r.min) return r; return null; }
function statsOf(name){ const s = statsCache[keyOf(name)] || {}; const room = Number(s.room) || 0, pm = Number(s.pm) || 0; return { room, pm, total: room + pm }; }
async function primeStats(u){ const k = keyOf(u); if (statsCache[k]) return statsOf(u); const s = await get(ref(db, "avacsbd/stats/" + k)).catch(() => null); statsCache[k] = (s && s.val()) || {}; return statsOf(u); }
function iconHtml(m, roomCtx){
  if (m.u && m.u.toLowerCase() === "administrator") return '<span class="admin-crown">👑</span>';
  if (roomCtx && m.u && roomAdminName() === m.u) return '<span class="room-crown">👑</span>';
  let ic = m.icon || nickIcon(m.u);
  if (ic === "👑") ic = "⭐";
  return esc(ic);
}
let msgBatch = null;
const PAGE = 50;
let chatKeys = new Set(), msgCap = PAGE;
function resetChatPaging(){ chatKeys = new Set(); msgCap = PAGE; }
async function trimRoomMsgs(roomId){
  try {
    const u = auth.currentUser; if (!u) return;
    const tok = await u.getIdToken();
    const r = await fetch("https://random-chat-world-default-rtdb.firebaseio.com/avacsbd/chat/" + roomId + ".json?auth=" + tok + "&shallow=true");
    const keys = Object.keys((await r.json()) || {}).sort();
    if (keys.length <= PAGE) return;
    const del = {};
    keys.slice(0, keys.length - PAGE).forEach(k => { del[k] = null; });
    await update(ref(db, "avacsbd/chat/" + roomId), del);
  } catch (e) {}
}
function noteMsgKey(k){ if (!k || chatKeys.has(k)) return false; chatKeys.add(k); return true; }
function finishInitialLoad(){ flushMsgBatch(); chatLive = true; const b = $("messages"); b.scrollTop = b.scrollHeight; }
function trimMsgs(box){ while (box.children.length > msgCap) box.removeChild(box.firstElementChild); }
function flushMsgBatch(){ if (!msgBatch) return; const b = $("messages"); b.appendChild(msgBatch); msgBatch = null; trimMsgs(b); }
function addMsg(m, target){
  const box = $("messages");
  const nearBottom = chatLive && (box.scrollHeight - box.scrollTop - box.clientHeight < 180);
  const own = me && m.u === me.username;
  if (!own && isIgnored(m.u)) return;
  if (m.sys){ if (m.goUser && isIgnored(m.goUser)) return; const sd = document.createElement("div"); sd.className = "msg sys"; sd.appendChild(sysFragment(m)); sd.onclick = e => { if (e.target.closest(".sys-go, .sys-user")) return; selectMsg(sd); }; (target || msgBatch || box).appendChild(sd); if (!target && !msgBatch) trimMsgs(box); if (!target && nearBottom){ box.scrollTop = box.scrollHeight; requestAnimationFrame(() => { box.scrollTop = box.scrollHeight; }); } return; }
  const d = document.createElement("div"); d.className = "msg";
  const col = cssColor(m.color);
  const time = m.t ? new Date(m.t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
  const tcCol = m.tc ? cssColor(m.tc, col) : col;
  d.innerHTML = `${iconHtml(m, true)} <span class="nick" style="color:${col}">${esc(m.u)}</span> <span class="msg-text" style="color:${tcCol}">${esc(m.text)}</span><span class="time">${time}</span>`;
  if (settings.arabic === "On" && /[\u0600-\u06FF]/.test(m.text || "")){ const t = d.querySelector(".msg-text"); t.dir = "rtl"; t.style.display = "inline-block"; }
  const nickEl = d.querySelector(".nick");
  d.onclick = e => { if (e.target.closest(".nick")) return; selectMsg(d); };
  if (chatMode && chatMode.type === "room") nickEl.onclick = () => { if (me) openChatMenu(m.u); };
  else nickEl.style.cursor = "default";
  (target || msgBatch || box).appendChild(d);
  if (!target && !msgBatch) trimMsgs(box);
  if (chatMode && chatMode.type === "room" && me && !own && chatLive && m.t && Date.now() - m.t < 60000) playRoomSound();
  if (!target && chatLive && (own || nearBottom)){ box.scrollTop = box.scrollHeight; requestAnimationFrame(() => { box.scrollTop = box.scrollHeight; }); }
}
let goRoomTarget = null;
function followRoomLink(m){
  if (!me) return;
  const r = [...DEFAULT_ROOMS, ...customRooms].find(x => x.id === m.goRoom);
  if (!r){ toast("That room is no longer available"); return; }
  if (chatMode && chatMode.type === "room" && chatMode.id === r.id){ toast("You are already in this room"); return; }
  goRoomTarget = { room: r, user: m.goUser || null };
  $("grTitle").textContent = r.name;
  $("goRoomModal").hidden = false;
}
$("grClose").onclick = () => { $("goRoomModal").hidden = true; goRoomTarget = null; };
$("grGo").onclick = () => { const t = goRoomTarget; $("goRoomModal").hidden = true; goRoomTarget = null; if (t && t.room) openRoom(t.room); };
$("grAbout").onclick = () => { const t = goRoomTarget; $("goRoomModal").hidden = true; goRoomTarget = null; if (t && t.user) showProfile({ u: t.user }); };
$("grInfo").onclick = () => { const t = goRoomTarget; $("goRoomModal").hidden = true; goRoomTarget = null; if (t && t.room) showRoomInfo(t.room); };
function sysFragment(m){
  const frag = document.createDocumentFragment();
  const addText = (txt, parent) => {
    if (m.goRoom && m.goName && txt.indexOf(m.goName) >= 0){
      const parts = txt.split(m.goName);
      parts.forEach((p, i) => { if (p) parent.appendChild(document.createTextNode(p)); if (i < parts.length - 1){ const gl = document.createElement("span"); gl.className = "sys-go"; gl.textContent = m.goName; gl.onclick = () => followRoomLink(m); parent.appendChild(gl); } });
    } else if (txt) parent.appendChild(document.createTextNode(txt));
  };
  const t = m.text || "";
  if (m.goUser && t.indexOf(m.goUser) >= 0){
    const parts = t.split(m.goUser);
    parts.forEach((p, i) => { addText(p, frag); if (i < parts.length - 1){ const us = document.createElement("span"); us.className = "sys-user"; us.textContent = m.goUser; us.onclick = () => { if (!me) return; openChatMenu(m.goUser); }; frag.appendChild(us); } });
  } else addText(t, frag);
  return frag;
}
let chatPushed = false;
function pushChatState(){ if (!chatPushed){ history.pushState({ av: "chat" }, ""); chatPushed = true; } }
window.addEventListener("popstate", () => {
  if (typeof layerStack !== "undefined" && layerStack.length){
    // A dialog is open: this Back press only dismisses the keyboard.
    // Absorb it — keep the dialog and the chat exactly as they are.
    history.pushState({ av: "chat" }, ""); chatPushed = true;
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    return;
  }
  history.pushState({ av: "chat" }, ""); chatPushed = true;
});
async function openRoom(room){
  if (deletedRooms[room.id]){ room = DEFAULT_ROOMS[0] || customRooms[0]; if (!room){ toast("No rooms available"); return; } }
  if (room.priv && me && !isSuper() && (room.owner || "").toLowerCase() !== me.username.toLowerCase()){
    const myK2 = keyOf(me.username);
    const chk = await Promise.all([
      get(ref(db, "avacsbd/roomsettings/" + room.id + "/access/" + myK2)).catch(() => null),
      get(ref(db, "avacsbd/invites/" + myK2 + "/" + room.id)).catch(() => null)
    ]);
    const hasAcc = !!(chk[0] && chk[0].exists());
    const hasInv = !!(chk[1] && chk[1].exists());
    if (!hasAcc && !hasInv){ errorDialog("\uD83D\uDD12 This is a private room \u2014 you can enter only with an invitation from the room owner."); return; }
    if (!hasAcc && hasInv){ set(ref(db, "avacsbd/roomsettings/" + room.id + "/access/" + myK2), { u: me.username, t: Date.now() }).catch(() => {}); remove(ref(db, "avacsbd/invites/" + myK2 + "/" + room.id)).catch(() => {}); }
  }
  const prevRoom = (chatMode && chatMode.type === "room" && chatMode.id !== room.id) ? { id: chatMode.id, name: chatMode.name } : null;
  leaveChat();
  localStorage.setItem("avacsbd_place", JSON.stringify({ type: "room", id: room.id, name: room.name, topic: room.topic || "" }));
  chatMode = { type: "room", id: room.id, name: room.name };
  setTimeout(showBar, 350);
  $("chatTitle").textContent = room.name;
  $("messages").innerHTML = "";
  show("chat");
  closeCompose(); startPenCycle();
  const myKey = keyOf(me.username);
  me.lastRoom = room.name;
  update(ref(db, "avacsbd/profiles/" + myKey), { room: room.name });
  if (prevRoom){
    push(ref(db, "avacsbd/chat/" + prevRoom.id), { u: "System", sys: 1, text: "\uD83D\uDEB6 " + me.username + " went to " + room.name, goRoom: room.id, goName: room.name, goUser: me.username, t: Date.now() }).catch(() => {});
  }
  push(ref(db, "avacsbd/chat/" + room.id), { u: "System", sys: 1, text: "\uD83D\uDEAA " + me.username + " joined this room", goUser: me.username, t: Date.now() }).catch(() => {});
  const seat = ref(db, "avacsbd/members/" + room.id + "/" + myKey);
  set(seat, { u: me.username, color: me.color, icon: me.icon || "", gender: me.gender || "", country: me.country || "", about: me.about || "", inv: !!me.inv, t: Date.now() });
  onDisconnect(seat).remove();
  let prevMembers = null;
  listen(onValue(ref(db, "avacsbd/members/" + room.id), (s) => {
    const members = s.exists() ? Object.values(s.val()) : [];
    $("roomCount").textContent = members.length;
    lastMembers = members;
    updateMf(members);
    if (!$("usersPanel").hidden) renderUsers(members);
    const nowNames = new Set(members.map(x => x.u));
    if (prevMembers){
      nowNames.forEach(u => { if (!prevMembers.has(u) && u !== me.username){ sysMsg(u + " [joined room]"); doormanGreet(room, u); } });
      prevMembers.forEach(u => { if (!nowNames.has(u) && u !== me.username) sysMsg(u + " [left room]"); });
    }
    prevMembers = nowNames;
  }));
  roomSettings = {};
  listen(onValue(ref(db, "avacsbd/roomsettings/" + room.id), (s) => {
    roomSettings = s.exists() ? s.val() : {};
    applyRoomBg();
    if (!$("roomSettingsModal").hidden) renderRoomSettings();
  }));
  chatLive = false;
  resetChatPaging();
  msgBatch = document.createDocumentFragment();
  listen(onChildAdded(query(ref(db, "avacsbd/chat/" + room.id), limitToLast(PAGE)), (s) => { if (!noteMsgKey(s.key)) return; const m = freshMsg(s); if (m) addMsg(m); }));
  get(query(ref(db, "avacsbd/chat/" + room.id), limitToLast(PAGE))).then(() => finishInitialLoad()).catch(() => finishInitialLoad());
  trimRoomMsgs(room.id);
  pushChatState();
}
function renderUsers(members){
  const p = $("usersPanel"); p.innerHTML = "";
  const head = document.createElement("div"); head.className = "users-head";
  head.innerHTML = `<span>👥 Online in this room</span>`;
  const x = document.createElement("button"); x.className = "users-close"; x.textContent = "✕"; x.title = "Close";
  x.onclick = () => { p.hidden = true; };
  head.appendChild(x); p.appendChild(head);
  members.forEach(mb => {
    if (!me){ const gr = document.createElement("div"); gr.className = "user-row"; const gi = document.createElement("span"); gi.innerHTML = iconHtml(mb) + " "; gr.appendChild(gi); const gn = document.createElement("span"); gn.style.cssText = "color:" + cssColor(mb.color) + ";font-weight:700"; gn.textContent = mb.u; gr.appendChild(gn); p.appendChild(gr); return; }
    if (mb.inv && mb.u !== me.username && !isSuper()) return;
    const row = document.createElement("div"); row.className = "user-row";
    const ic = document.createElement("span"); ic.innerHTML = iconHtml(mb) + " "; row.appendChild(ic);
    const nm = document.createElement("span");
    nm.style.cssText = `color:${cssColor(mb.color)};font-weight:700;cursor:pointer;text-decoration:underline dotted`;
    nm.textContent = mb.u; nm.title = "Options";
    nm.onclick = () => { openChatMenu(mb.u); };
    row.appendChild(nm);
    if (mb.u !== me.username){
      const b = document.createElement("button"); b.className = "mini-btn blue"; b.textContent = "✉️ Private";
      b.onclick = () => openPmDialog(mb.u);
      const c = document.createElement("button"); c.className = "mini-btn"; c.textContent = "➕ Contact";
      c.onclick = () => addContact(mb.u);
      const wrap = document.createElement("span"); wrap.appendChild(b); wrap.appendChild(document.createTextNode(" ")); wrap.appendChild(c);
      row.appendChild(wrap);
    } else {
      const s = document.createElement("span"); s.textContent = "(you)"; s.style.color = "#7a8ea6"; row.appendChild(s);
    }
    p.appendChild(row);
  });
}
let profUser = null;
let profFromContacts = false;
function openQuickPm(u){ menuUser = u; $("qpTo").textContent = u; $("qpText").value = ""; $("quickPmModal").hidden = false; setTimeout(() => $("qpText").focus(), 60); }
async function showProfile(mb, fromContacts){
  profFromContacts = !!fromContacts;
  let info = { ...mb };
  const s = await get(ref(db, "avacsbd/profiles/" + keyOf(mb.u))).catch(() => null);
  if (s && s.exists()) info = { ...s.val(), ...Object.fromEntries(Object.entries(info).filter(([, v]) => v)) };
  info.online = presenceSet.has(keyOf(mb.u));
  const cs = await get(ref(db, "avacsbd/contacts/" + keyOf(mb.u))).catch(() => null);
  info.friends = cs && cs.exists() ? Object.keys(cs.val()).length : 0;
  if (info.u === me.username){ info.id = me.id; }
  profUser = info.u;
  $("profBody").innerHTML = profCardHTML(info, false);
  const vrows = $("profBody").querySelectorAll(".cp-table tr");
  if (vrows[1] && info.photo){ vrows[1].style.cursor = "pointer"; vrows[1].onclick = () => { openList("\uD83D\uDCF7 Photo of " + info.u, `<div class="comm-item" id="vpBtn">\uD83D\uDCF7 View photo</div>`); const vb = $("vpBtn"); if (vb) vb.onclick = () => openList("\uD83D\uDCF7 Photo of " + info.u, `<div style="padding:10px;text-align:center"><img src="${safePhoto(info.photo)}" style="max-width:100%;border-radius:8px" alt="photo"></div>`); }; }
  if (vrows[2]){ vrows[2].style.cursor = "pointer"; vrows[2].onclick = () => openAlbums(info.u, false); }
  wireProfileSelection($("profBody"));
  $("profMsg").style.display = info.u === me.username ? "none" : "";
  $("profAdd").style.display = info.u === me.username ? "none" : "";
  if (info.u !== me.username){
    const myC = await get(ref(db, "avacsbd/contacts/" + keyOf(me.username) + "/" + keyOf(info.u))).catch(() => null);
    const isC = !!(myC && myC.exists());
    $("profAdd").textContent = isC ? "\uD83D\uDDD1\uFE0F Remove" : "➕ Contact";
    $("profAdd").dataset.contact = isC ? "1" : "";
  }
  $("profIgnore").style.display = info.u === me.username ? "none" : "";
  $("profIgnore").textContent = isIgnored(info.u) ? "✅ Unignore" : "🚫 Ignore";
  $("profileModal").hidden = false;
}
$("profClose").onclick = () => { $("profileModal").hidden = true; };
$("profMsg").onclick = () => { if (!profUser) return; $("profileModal").hidden = true; if (profFromContacts){ $("usersPanel").hidden = true; openPmDialog(profUser); } else openQuickPm(profUser); };
$("profAdd").onclick = async () => { if (!profUser) return; if ($("profAdd").dataset.contact){ await removeContact(profUser); $("profAdd").textContent = "➕ Contact"; $("profAdd").dataset.contact = ""; } else { addContact(profUser); $("profAdd").textContent = "\uD83D\uDDD1\uFE0F Remove"; $("profAdd").dataset.contact = "1"; } };
$("profIgnore").onclick = () => { if (!profUser) return; if (profUser.toLowerCase() === "administrator"){ toast("\uD83D\uDC51 Administrator is the main admin \u2014 he cannot be blocked"); return; } const on = !isIgnored(profUser); setIgnore(profUser, on); $("profIgnore").textContent = on ? "✅ Unignore" : "🚫 Ignore"; toast(on ? ("🚫 " + profUser + " is now ignored") : ("✅ " + profUser + " is no longer ignored")); };

$("btnUsers").onclick = () => { if (chatMode && chatMode.type === "room"){ if ($("usersPanel").hidden) renderUsers(lastMembers || []); $("usersPanel").hidden = !$("usersPanel").hidden; } };

function pairKey(a, b){ return [keyOf(a), keyOf(b)].sort().join("__"); }
let pmDlgUser = null, pmDlgMsgs = [], pmDlgKeys = [], pmSel = -1, pmViewKey = null;
async function openPmDialog(otherName){
  pmDlgUser = otherName; pmDlgMsgs = []; pmDlgKeys = []; pmSel = -1; pmViewKey = null;
  $("pmlTitle").textContent = otherName;
  $("pmlBody").innerHTML = "<div class='rs-note' style='padding:10px 14px'>Loading…</div>";
  $("pmListModal").hidden = false;
  set(ref(db, "avacsbd/inbox/" + keyOf(me.username) + "/" + keyOf(otherName) + "/unread"), 0);
  await loadPmDlg(true);
}
async function loadPmDlg(first){
  if (!pmDlgUser) return;
  const pk = pairKey(me.username, pmDlgUser);
  const snap = await get(query(ref(db, "avacsbd/pm/" + pk), orderByKey(), limitToLast(1000))).catch(() => null);
  const val = (snap && snap.val()) || {};
  const cut = Date.now() - PM_KEEP_MS;
  const allKeys = Object.keys(val).sort();
  allKeys.forEach(k => { const m = val[k]; if (m && m.t && m.t < cut) remove(ref(db, "avacsbd/pm/" + pk + "/" + k)).catch(() => {}); });
  pmDlgKeys = allKeys.filter(k => { const m = val[k]; return m && (!m.t || m.t >= cut); });
  pmDlgMsgs = pmDlgKeys.map(k => val[k]);
  if (pmSel >= pmDlgMsgs.length) pmSel = pmDlgMsgs.length - 1;
  renderPmList(!!first);
  if (pmViewKey){ const i = pmDlgKeys.indexOf(pmViewKey); if (i >= 0) renderPmView(i); }
}
function renderPmList(toBottom){
  const b = $("pmlBody"); if (!b) return;
  const prevTop = b.scrollTop, wasBottom = (b.scrollHeight - b.scrollTop - b.clientHeight) < 60;
  if (!pmDlgMsgs.length){ b.innerHTML = "<div class='rs-note' style='padding:10px 14px'>No messages yet.</div>"; return; }
  b.innerHTML = "";
  pmDlgMsgs.forEach((m, i) => {
    const row = document.createElement("div");
    row.className = "pml-row" + (i === pmSel ? " sel" : ""); row.dataset.i = i;
    const col = cssColor(m.color);
    const time = m.t ? new Date(m.t).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";
    row.innerHTML = "<div class=\"pml-head\">" + iconHtml(m) + " <b style=\"color:" + col + "\">" + esc(m.u) + "</b><span class=\"pml-time\">" + time + "</span></div><div class=\"pml-prev\">" + esc(m.text || "") + "</div>";
    row.onclick = () => { if (pmSel === i) openPmView(i); else { pmSel = i; b.querySelectorAll(".pml-row").forEach(r => r.classList.toggle("sel", +r.dataset.i === i)); } };
    b.appendChild(row);
  });
  b.scrollTop = (toBottom || wasBottom) ? b.scrollHeight : prevTop;
}
function openPmView(i){
  if (i < 0 || i >= pmDlgMsgs.length) return;
  pmViewKey = pmDlgKeys[i];
  renderPmView(i);
  $("pmViewModal").hidden = false;
}
function renderPmView(i){
  const m = pmDlgMsgs[i]; if (!m) return;
  $("pmvTitle").textContent = "✉️ " + pmDlgUser;
  const time = m.t ? new Date(m.t).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";
  const col = cssColor(m.color);
  const tc = m.tc ? " style=\"color:" + cssColor(m.tc, "inherit") + "\"" : "";
  $("pmvBody").innerHTML = "<div style=\"margin-bottom:6px\">" + iconHtml(m) + " <b style=\"color:" + col + "\">" + esc(m.u) + "</b> <span style=\"color:#7a8ea6;font-size:12.5px\">" + time + "</span></div><div" + tc + " style=\"font-size:16px;white-space:pre-wrap;word-break:break-word\">" + esc(m.text) + "</div>";
}
$("pmlClose").onclick = () => { $("pmListModal").hidden = true; if ($("pmViewModal").hidden) pmDlgUser = null; };
$("pmlChoose").onclick = () => { if (pmSel >= 0) openPmView(pmSel); else toast("Select a message first"); };
$("pmlWrite").onclick = () => { const u = pmDlgUser; $("pmListModal").hidden = true; pmDlgUser = null; if (u) openQuickPm(u); };
$("pmvClose").onclick = () => { $("pmViewModal").hidden = true; pmViewKey = null; if ($("pmListModal").hidden) pmDlgUser = null; };
$("pmvAbout").onclick = () => { const u = pmDlgUser; $("pmViewModal").hidden = true; $("pmListModal").hidden = true; pmViewKey = null; pmDlgUser = null; if (u) showProfile({ u }); };
$("pmvReply").onclick = () => { const u = pmDlgUser; $("pmViewModal").hidden = true; $("pmListModal").hidden = true; pmViewKey = null; pmDlgUser = null; if (u) openQuickPm(u); };
function leaveChat(){
  clearListeners();
  stopPenCycle(); closeCompose();
  if (chatMode && chatMode.type === "room" && me){
    remove(ref(db, "avacsbd/members/" + chatMode.id + "/" + keyOf(me.username)));
    const leavingRoom = [...DEFAULT_ROOMS, ...customRooms].find(r => r.id === chatMode.id);
    if (leavingRoom && leavingRoom.priv && !isSuper() && (leavingRoom.owner || "").toLowerCase() !== me.username.toLowerCase())
      remove(ref(db, "avacsbd/roomsettings/" + chatMode.id + "/access/" + keyOf(me.username))).catch(() => {});
  }
  chatMode = null;
  $("usersPanel").hidden = true;
}
$("tbRooms").onclick = () => openRoomsDlg();
$("tbProfile").onclick = () => openProfileDlg();
$("tbPeople").onclick = () => { commSel = 0; renderComm(); $("communityModal").hidden = false; };
$("tbSettings").onclick = () => { $("mainMenuModal").hidden = false; };
let mm2Sel = "connect";
function mm2Select(act){ mm2Sel = act; document.querySelectorAll(".mm2-item").forEach(b => b.classList.toggle("sel", b.dataset.act === act)); }
function mm2Go(act){
  if (act === "connect"){ $("mainMenuModal").hidden = true; if (!me) $("connectModal").hidden = false; }
  else if (act === "settings") openSettings();
  else if (act === "about") $("aboutModal").hidden = false;
  else if (act === "exit") exitApp();
}
document.querySelectorAll(".mm2-item").forEach(b => { b.onclick = () => { if (mm2Sel === b.dataset.act) mm2Go(b.dataset.act); else mm2Select(b.dataset.act); }; });
$("mm2Close").onclick = () => { $("mainMenuModal").hidden = true; };
$("mm2Ok").onclick = () => mm2Go(mm2Sel);
$("mm2Exit").onclick = () => mm2Go("exit");
$("tbHelp").onclick = () => { $("aboutModal").hidden = false; };
let searchMode = "nick", sbSel = 0;
const SB_ITEMS = ["By nick data", "By user ID"];
$("tbSearch").onclick = () => {
  sbSel = 0;
  const list = $("sbList"); list.innerHTML = "";
  SB_ITEMS.forEach((label, i) => {
    const d = document.createElement("div");
    d.className = "comm-item" + (i === sbSel ? " sel" : "");
    d.textContent = label;
    d.onclick = () => { if (sbSel === i) sbActivate(); else { sbSel = i; [...list.children].forEach((c, j) => c.classList.toggle("sel", j === sbSel)); } };
    list.appendChild(d);
  });
  $("searchByModal").hidden = false;
};
$("sbClose").onclick = () => { $("searchByModal").hidden = true; };
$("sbChoose").onclick = () => sbActivate();
function sbActivate(){
  searchMode = sbSel === 0 ? "nick" : "id";
  if (searchMode === "nick") openNickSearch();
  else { $("idIn").value = ""; $("idSearchModal").hidden = false; setTimeout(() => $("idIn").focus(), 60); }
}
$("idClose").onclick = () => { $("idSearchModal").hidden = true; };
$("idFind").onclick = () => findById();
$("idIn").addEventListener("keydown", (e) => { if (e.key === "Enter") findById(); });
async function findById(){
  const q = $("idIn").value.trim();
  if (!q) return toast("Type the user ID first");
  const ps = await get(ref(db, "avacsbd/profiles")).catch(() => null);
  const all = ps && ps.val() ? Object.values(ps.val()) : [];
  const hit = all.find(p => p.u && String(p.id) === q);
  if (!hit) return toast("User not found");
  $("idSearchModal").hidden = true;
  showProfile({ u: hit.u });
}
const NS_DEFS = [
  { key: "nick", label: "Nick", type: "text" },
  { key: "gender", label: "Gender", opts: ["Any", "Male", "Female"] },
  { key: "age", label: "Age", opts: ["Any", "Under 20", "20-30", "31-40", "Over 40"] },
  { key: "country", label: "Country/region", type: "text" },
  { key: "city", label: "City", type: "text" },
  { key: "photo", label: "Photo", opts: ["Does not matter", "With photo", "No photo"] },
  { key: "status", label: "Status", opts: ["Any", "Online", "Offline"] }
];
let nsVals = { nick: "", gender: "Any", age: "Any", country: "", city: "", photo: "Does not matter", status: "Any" };
let nsSel = 0, nsLastTap = 0;
function openNickSearch(){ renderNsRows(); $("nickSearchModal").hidden = false; }
function renderNsRows(){
  const box = $("nsRows"); box.innerHTML = "";
  NS_DEFS.forEach((d, i) => {
    const row = document.createElement("div");
    row.className = "set-row" + (i === nsSel ? " sel" : "");
    if (d.type === "text") row.innerHTML = `<span class="set-label">${d.label}</span><span class="set-value"><input class="ns-in" id="nsIn-${d.key}" maxlength="40" placeholder="Any" value="${esc(nsVals[d.key])}"></span>`;
    else row.innerHTML = `<span class="set-label">${d.label}</span><span class="set-value">${esc(nsVals[d.key])}</span>`;
    row.onclick = (e) => {
      if (e.target.tagName === "INPUT"){ nsSel = i; renderNsRows(); const inp = $("nsIn-" + d.key); if (inp){ inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); } return; }
      const now = Date.now();
      if (nsSel === i && now - nsLastTap < 350 && d.opts) cycleNs();
      else { nsSel = i; renderNsRows(); }
      nsLastTap = now;
    };
    box.appendChild(row);
  });
  box.querySelectorAll(".ns-in").forEach(inp => inp.addEventListener("input", () => { nsVals[inp.id.replace("nsIn-", "")] = inp.value; }));
}
function cycleNs(){
  const d = NS_DEFS[nsSel];
  if (!d.opts){ const inp = $("nsIn-" + d.key); if (inp) inp.focus(); return; }
  const idx = d.opts.indexOf(nsVals[d.key]);
  nsVals[d.key] = d.opts[(idx + 1) % d.opts.length];
  renderNsRows();
}
$("nsChange").onclick = () => cycleNs();
$("nsClose").onclick = () => { $("nickSearchModal").hidden = true; };
$("nsGo").onclick = async () => {
  NS_DEFS.filter(d => d.type === "text").forEach(d => { const inp = $("nsIn-" + d.key); if (inp) nsVals[d.key] = inp.value; });
  $("nickSearchModal").hidden = true;
  const ps = await get(ref(db, "avacsbd/profiles")).catch(() => null);
  const all = ps && ps.val() ? Object.values(ps.val()).filter(p => p.u) : [];
  const yr = new Date().getFullYear();
  const ageOk = (p) => {
    if (nsVals.age === "Any") return true;
    if (!p.byear) return false;
    const age = yr - p.byear;
    if (nsVals.age === "Under 20") return age < 20;
    if (nsVals.age === "20-30") return age >= 20 && age <= 30;
    if (nsVals.age === "31-40") return age >= 31 && age <= 40;
    return age > 40;
  };
  const hits = all.filter(p =>
    (!nsVals.nick || p.u.toLowerCase().includes(nsVals.nick.trim().toLowerCase())) &&
    (nsVals.gender === "Any" || (p.gender || "") === nsVals.gender) &&
    ageOk(p) &&
    (!nsVals.country || (p.country || "").toLowerCase().includes(nsVals.country.trim().toLowerCase())) &&
    (!nsVals.city || (p.city || "").toLowerCase().includes(nsVals.city.trim().toLowerCase())) &&
    (nsVals.photo === "Does not matter" || (nsVals.photo === "With photo" ? !!p.photo : !p.photo)) &&
    (nsVals.status === "Any" || (nsVals.status === "Online" ? presenceSet.has(keyOf(p.u)) : !presenceSet.has(keyOf(p.u))))
  ).slice(0, 40);
  const html = hits.length ? hits.map(p => `<div class="cb-row" data-suser="${esc(p.u)}"><span class="cb-name">${iconHtml(p)} <span style="color:${cssColor(p.color)}">${esc(p.u)}</span></span><span class="cb-date">ID: ${p.id != null ? esc(String(p.id)) : "—"}</span><span class="cb-st">${presenceSet.has(keyOf(p.u)) ? "Online" : "Offline"}</span></div>`).join("") : `<div class="list-empty">Nobody matches your search.</div>`;
  openList("🔍 Search results", html);
  $("listBody").querySelectorAll("[data-suser]").forEach(el => el.onclick = () => { $("listModal").hidden = true; openChatMenu(el.dataset.suser); });
};
$("searchClose").onclick = () => { $("searchModal").hidden = true; };
let searchTimer = null;
$("searchIn").addEventListener("input", () => { clearTimeout(searchTimer); searchTimer = setTimeout(runSearch, 250); });
async function runSearch(){
  const q = $("searchIn").value.trim().toLowerCase();
  const box = $("searchResults");
  if (!q){ box.innerHTML = `<div class="list-empty">Type a user name, room name or room ID.</div>`; return; }
  let html = "";
  const roomHit = searchMode === "id" ? (r => String(r.serial) === q) : (r => r.name.toLowerCase().includes(q) || String(r.serial) === q);
  [...DEFAULT_ROOMS, ...customRooms].filter(roomHit).forEach(r => { html += `<div class="cb-row" data-room="${r.id}"><span class="cb-name">🚪 ${esc(r.name)}</span><span class="cb-date">ID: ${r.serial}</span><span class="cb-st">Room</span></div>`; });
  const ps = await get(ref(db, "avacsbd/profiles")).catch(() => null);
  const userHit = searchMode === "id" ? (p => p.u && String(p.id) === q) : (p => p.u && p.u.toLowerCase().includes(q));
  const users = ps && ps.val() ? Object.values(ps.val()).filter(userHit).slice(0, 30) : [];
  users.forEach(p => { html += `<div class="cb-row" data-user="${esc(p.u)}"><span class="cb-name">${iconHtml(p)} <span style="color:${cssColor(p.color)}">${esc(p.u)}</span></span><span class="cb-date">ID: ${p.id != null ? esc(String(p.id)) : "—"}</span><span class="cb-st">${presenceSet.has(keyOf(p.u)) ? "Online" : "Offline"}</span></div>`; });
  box.innerHTML = html || `<div class="list-empty">Nothing found for "${esc(q)}".</div>`;
  box.querySelectorAll("[data-room]").forEach(el => el.onclick = () => { const r = [...DEFAULT_ROOMS, ...customRooms].find(x => x.id === el.dataset.room); $("searchModal").hidden = true; if (r) openRoom(r); });
  box.querySelectorAll("[data-user]").forEach(el => el.onclick = () => { $("searchModal").hidden = true; openChatMenu(el.dataset.user); });
}
const SHOP_ICONS = [["🔥", 50], ["⚡", 70], ["🚀", 80], ["🌟", 90], ["💎", 150], ["🦁", 120], ["🎧", 60], ["🎸", 110]];
const SHOP_COLORS = [["#0aa5a8", "Teal", 60], ["#e0342b", "Ruby Red", 60], ["#ff2e88", "Hot Pink", 80], ["#8b2fc9", "Royal Purple", 80], ["#d4a017", "Gold", 100]];
const SHOP_GIFTS = [["🌹", "Rose", 10], ["🕶️", "Glasses", 50], ["🍫", "Chocolate", 15], ["💐", "Flowers", 20], ["🎁", "Gift box", 25], ["🧸", "Teddy", 30], ["💍", "Ring", 100]];
let bonusCache = { points: 0 };
async function loadBonus(){ const sn = await get(ref(db, "avacsbd/bonus/" + keyOf(me.username))).catch(() => null); bonusCache = (sn && sn.val()) || { points: 0 }; bonusCache.points = Number(bonusCache.points) || 0; return bonusCache; }
function purseText(){ return isSuper() ? "∞ Unlimited" : String(bonusCache.points || 0); }
function todayStr(){ const d = new Date(); return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate(); }
function purseLog(text){ push(ref(db, "avacsbd/pursehistory/" + keyOf(me.username)), { text, t: Date.now() }); }
const PURSE_ITEMS = [
  ["stats", "Statistics", ""],
  ["transfer", "Transfers to/from user", ""],
  ["history", "Purse services history", ""],
  ["merchants", "Market", ""],
  ["amount", "Amount in purse", "bal"],
  ["roulette", "Roulette", "Choose"],
  ["lottery", "Lottery", "Choose"],
  ["bonusolizator", "Bonusolizator", "Choose"],
  ["announce", "Post announcement", "Choose"],
  ["addnews", "Add news", "Choose"],
  ["invisible", "Invisibility mode", "Choose"],
  ["vote", "Vote for room", "Choose"],
  ["roombg", "Change room background", "Choose"],
  ["pmcolor", "Private messages color", "Choose"],
  ["supermod", "I'm Super-Moderator!", "Choose"],
  ["doorman", "Doorman", "Choose"],
  ["gifts", "My gifts", "gifts"]
];
let purseSel = 0, purseGiftCount = 0;
$("tbDollar").onclick = () => openPurse();
async function openPurse(){
  await loadBonus();
  const gs = await get(ref(db, "avacsbd/gifts/" + keyOf(me.username))).catch(() => null);
  purseGiftCount = gs && gs.val() ? Object.keys(gs.val()).length : 0;
  purseSel = 0;
  renderPurse();
  $("purseModal").hidden = false;
}
function renderPurse(){
  const box = $("purseRows"); box.innerHTML = "";
  PURSE_ITEMS.forEach(([act, label, val], i) => {
    const row = document.createElement("div");
    row.className = "set-row" + (i === purseSel ? " sel" : "");
    const v = val === "bal" ? "🪙 $" + purseText() : val === "gifts" ? String(purseGiftCount) : val;
    row.innerHTML = `<span class="set-label">${label}</span><span class="set-value">${v}</span>`;
    row.onclick = () => { if (purseSel === i) purseActivate(); else { purseSel = i; renderPurse(); } };
    box.appendChild(row);
  });
}
$("purseClose").onclick = () => { $("purseModal").hidden = true; };
$("purseChoose").onclick = () => purseActivate();
async function purseActivate(){
  const act = PURSE_ITEMS[purseSel][0];
  if (act === "amount"){ await loadBonus(); openList("🪙 Amount in purse", `<div class="rs-note" style="padding:12px 14px;line-height:1.8"><b>${esc(me.username)}</b><br>Amount in purse: <b>${isSuper() ? "∞ Unlimited" : "🪙 $" + (bonusCache.points || 0)}</b></div>`); }
  else if (act === "stats"){ const st = statsOf(me.username); openList("📊 Statistics", `<div class="rs-note" style="padding:12px 14px;line-height:1.8"><b>${esc(me.username)}</b><br>Room messages: ${st.room}<br>Private messages: ${st.pm}<br>Total messages: ${st.total}<br>Rank: ${(rankOf(st.total) || {}).name || "—"}<br>🪙 $Purse: ${purseText()}</div>`); }
  else if (act === "merchants") openMarket();
  else if (act === "gifts"){
    const gs = await get(ref(db, "avacsbd/gifts/" + keyOf(me.username))).catch(() => null);
    const g = gs && gs.val() ? Object.values(gs.val()).sort((x, y) => y.t - x.t).slice(0, 20) : [];
    openList("🎁 My gifts", g.length ? `<div class="rs-note" style="padding:10px 14px;line-height:1.8">${g.map(x => `${esc(x.gift || "")} ${esc(x.name || "")} — from <b>${esc(x.from)}</b>`).join("<br>")}</div>` : `<div class="list-empty">No gifts yet.</div>`);
  }
  else if (act === "history"){
    const hs = await get(ref(db, "avacsbd/pursehistory/" + keyOf(me.username))).catch(() => null);
    const items = hs && hs.val() ? Object.values(hs.val()).sort((x, y) => y.t - x.t).slice(0, 30) : [];
    openList("🧾 Purse services history", items.length ? `<div class="rs-note" style="padding:10px 14px;line-height:1.8">${items.map(x => esc(x.text)).join("<br>")}</div>` : `<div class="list-empty">No history yet.</div>`);
  }
  else if (act === "transfer") openTransfer("");
  else if (act === "roulette") openRoulette();
  else if (act === "lottery") openLottery();
  else if (act === "bonusolizator") openBonusolizator();
  else if (act === "announce"){ if (!isSuper()) return errorDialog("Only Administrator can post announcements"); $("annText").value = ""; $("announceModal").hidden = false; setTimeout(() => $("annText").focus(), 60); }
  else if (act === "addnews") openAddNews();
  else if (act === "invisible") openInvisible();
  else if (act === "vote"){ if (chatMode && chatMode.type === "room"){ const room = [...DEFAULT_ROOMS, ...customRooms].find(r => r.id === chatMode.id) || { name: chatMode.name, id: chatMode.id }; showRoomInfo(room); } else toast("Open a room first"); }
  else if (act === "roombg"){ if (chatMode && chatMode.type === "room") openRoomSettings(); else toast("Open a room first"); }
  else if (act === "pmcolor") openPmColor();
  else if (act === "supermod"){
    openList("👑 Super-Moderator", `<div class="rs-note" style="padding:12px 14px;line-height:1.8">${isSuper() ? "👑 You ARE the Super-Moderator of BD Live Chat — admin of every room." : "You are not a Super-Moderator.<br>The Super-Moderator is <b>Faruk Hosen (Administrator)</b> — only he appoints room moderators."}</div>`);
  }
  else if (act === "doorman") openDoorman();
}
async function resolveUser(input){
  const v = String(input || "").trim();
  if (!v) return null;
  if (/^\d+$/.test(v)){
    const s = await get(ref(db, "avacsbd/profiles")).catch(() => null);
    if (!s || !s.exists()) return null;
    const hit = Object.entries(s.val()).find(([k, p]) => p && +p.id === +v);
    return hit ? { key: hit[0], name: hit[1].u || hit[0] } : null;
  }
  const key = keyOf(v);
  const s = await get(ref(db, "avacsbd/profiles/" + key)).catch(() => null);
  if (!s || !s.exists()) return null;
  return { key, name: (s.val() && s.val().u) || v };
}
function openTransfer(to){ $("trUser").value = to || ""; $("trAmount").value = ""; loadBonus().then(() => { $("trBal").textContent = "Your balance: 🪙 $" + purseText(); }); $("transferModal").hidden = false; setTimeout(() => $(to ? "trAmount" : "trUser").focus(), 60); }
$("trClose").onclick = () => { $("transferModal").hidden = true; };
$("trCancel").onclick = () => { $("transferModal").hidden = true; };
let trBusy = false;
$("trSend").onclick = async () => {
  if (trBusy) return; trBusy = true;
  try {
  const to = $("trUser").value.trim(); const amt = Math.floor(+$("trAmount").value);
  if (!to) return toast("Write the username");
  if (to.toLowerCase() === me.username.toLowerCase()) return toast("You cannot transfer to yourself");
  if (!amt || amt < 1) return toast("Write a valid amount");
  const target = await resolveUser(to);
  if (!target) return toast("User not found");
  if (target.key === keyOf(me.username)) return toast("You cannot transfer to yourself");
  await loadBonus();
  if (!isSuper() && (bonusCache.points || 0) < amt) return errorDialog("Not enough points — you have 🪙 $" + (bonusCache.points || 0));
  if (!isSuper()){
    const tx = await runTransaction(ref(db, "avacsbd/bonus/" + keyOf(me.username)), (cur) => { if (cur === null) return { points: 0 }; cur = cur || {}; if ((cur.points || 0) < amt) return; cur.points = (cur.points || 0) - amt; return cur; }).catch(() => null);
    if (!tx) return errorDialog("Server problem — try again");
    if (!tx.committed) return errorDialog("Not enough points — you have 🪙 $" + (bonusCache.points || 0));
    bonusCache.points = (bonusCache.points || 0) - amt;
  }
  try { await update(ref(db, "avacsbd/bonus/" + target.key), { points: increment(amt) }); }
  catch (e) { if (!isSuper()){ await update(ref(db, "avacsbd/bonus/" + keyOf(me.username)), { points: increment(amt) }).catch(() => {}); bonusCache.points = (bonusCache.points || 0) + amt; } return errorDialog("Transfer failed - your points were returned"); }
  purseLog("💸 Sent 🪙 $" + amt + " to " + target.name);
  push(ref(db, "avacsbd/pursehistory/" + target.key), { text: "💸 " + me.username + " sent you 🪙 $" + amt, t: Date.now(), from: me.username, amt });
  $("transferModal").hidden = true;
  $("sentTitle").textContent = "Purse sent";
  $("sentBody").innerHTML = `$<b>${amt}</b> points sent to " <b>${esc(target.name)}</b> "<br>successfully`;
  $("sentModal").hidden = false;
  } finally { trBusy = false; }
};
let roulBusy = false, roulAmt = 10;
async function openRoulette(){ await loadBonus(); renderRoulette("Place your bet"); $("rouletteModal").hidden = false; }
function renderRoulette(msg, ball){
  const bal = isSuper() ? "∞ Unlimited" : "🪙 $" + (bonusCache.points || 0);
  const b = ball || { n: "?", col: "none" };
  $("rouletteBody").innerHTML = `<div class="roul-wrap"><div class="roul-bal">Balance: <b>${bal}</b></div><div class="roul-betrow"><span>Bet amount</span><input id="roulBetAmt" type="number" min="1" step="1" value="${roulAmt}"> <span>🪙 $</span></div><div class="roul-ball ${b.col}">${b.n}</div><div class="roul-msg">${esc(msg)}</div><div class="roul-btns"><button data-bet="red" class="roul-btn red">🔴 Red ×2</button><button data-bet="black" class="roul-btn black">⚫ Black ×2</button><button data-bet="green" class="roul-btn green">🟢 Green ×14</button></div><div class="rs-note" style="margin-top:10px">Numbers 0–14 · 0 is green, even is red, odd is black</div></div>`;
  const amtIn = $("roulBetAmt"); if (amtIn) amtIn.addEventListener("input", () => { const v = parseInt(amtIn.value, 10); if (v > 0) roulAmt = v; });
  $("rouletteBody").querySelectorAll("[data-bet]").forEach(b2 => b2.onclick = () => spinRoulette(b2.dataset.bet));
}
async function spinRoulette(bet){
  if (roulBusy) return;
  const amtIn2 = $("roulBetAmt"); const amt = Math.floor(Number(amtIn2 && amtIn2.value)) || 0;
  if (amt < 1){ renderRoulette("Write your bet amount first (at least 🪙 $1)"); return; }
  roulAmt = amt;
  await loadBonus();
  if (!isSuper() && (bonusCache.points || 0) < amt){ renderRoulette("Not enough points — you have 🪙 $" + (bonusCache.points || 0)); return; }
  roulBusy = true;
  if (!isSuper()){
    const tx = await runTransaction(ref(db, "avacsbd/bonus/" + keyOf(me.username)), (cur) => { if (cur === null) return { points: 0 }; cur = cur || {}; if ((cur.points || 0) < amt) return; cur.points = (cur.points || 0) - amt; return cur; }).catch(() => null);
    if (!tx){ roulBusy = false; renderRoulette("Server problem — try again"); return; }
    if (!tx.committed){ roulBusy = false; renderRoulette("Not enough points — you have 🪙 $" + (bonusCache.points || 0)); return; }
    try { await update(ref(db, "avacsbd/bonus/administrator"), { points: increment(amt) }); }
    catch (e) { await update(ref(db, "avacsbd/bonus/" + keyOf(me.username)), { points: increment(amt) }).catch(() => {}); roulBusy = false; renderRoulette("Bet failed - your points were returned"); return; }
    push(ref(db, "avacsbd/pursehistory/administrator"), { text: "🎰 Roulette bet from " + me.username + " — 🪙 $" + amt, t: Date.now() });
  }
  const n = Math.floor(Math.random() * 15);
  const col = n === 0 ? "green" : (n % 2 === 0 ? "red" : "black");
  let i = 0;
  const iv = setInterval(() => {
    const el = $("rouletteBody");
    if (!el || $("rouletteModal").hidden){ clearInterval(iv); if (!isSuper()){ update(ref(db, "avacsbd/bonus/" + keyOf(me.username)), { points: increment(amt) }); update(ref(db, "avacsbd/bonus/administrator"), { points: increment(-amt) }); purseLog("\uD83C\uDFB0 Roulette cancelled \u2014 bet \uD83E\uDE99 $" + amt + " refunded"); } loadBonus(); roulBusy = false; return; }
    const x = Math.floor(Math.random() * 15);
    el.innerHTML = `<div class="roul-wrap"><div class="roul-bal">Spinning…</div><div class="roul-ball ${x === 0 ? "green" : (x % 2 === 0 ? "red" : "black")}">${x}</div><div class="roul-msg">Good luck!</div></div>`;
    if (++i > 10){ clearInterval(iv); finishSpin(); }
  }, 90);
  async function finishSpin(){
    let win = 0;
    if (bet === col) win = amt * (bet === "green" ? 14 : 2);
    if (win && !isSuper()){
      await update(ref(db, "avacsbd/bonus/" + keyOf(me.username)), { points: increment(win) });
      await update(ref(db, "avacsbd/bonus/administrator"), { points: increment(-win) });
      {
        push(ref(db, "avacsbd/pursehistory/" + keyOf(me.username)), { text: "💸 Administrator sent you 🪙 $" + win, t: Date.now(), from: "Administrator", amt: win });
        push(ref(db, "avacsbd/pursehistory/administrator"), { text: "🎰 Roulette prize to " + me.username + " — 🪙 $" + win, t: Date.now() });
      }
    }
    await loadBonus();
    purseLog("🎰 Roulette: bet 🪙 $" + amt + " on " + bet + ", ball " + n + " (" + col + ")" + (win ? " — won 🪙 $" + win : " — lost 🪙 $" + amt));
    renderRoulette("Ball: " + n + " " + (col === "green" ? "🟢" : col === "red" ? "🔴" : "⚫") + (win ? " — YOU WON 🪙 $" + win + "!" : " — you lost 🪙 $" + amt), { n, col });
    roulBusy = false;
  }
}
$("rouletteClose").onclick = () => { $("rouletteModal").hidden = true; };
function wirePhotoItem(it){ it.onclick = () => { if (it.classList.contains("sel")){ $("photoMenuOk").click(); return; } photoMode = it.dataset.pm; $("photoMenuList").querySelectorAll(".comm-item").forEach(x => x.classList.toggle("sel", x === it)); $("photoUrlRow").hidden = photoMode !== "url"; if (photoMode === "url") setTimeout(() => $("photoUrlIn").focus(), 60); }; }
$("photoMenuList").querySelectorAll(".comm-item").forEach(wirePhotoItem);
$("photoMenuClose").onclick = () => { $("photoMenuModal").hidden = true; };
$("noAlbumsClose").onclick = () => { $("noAlbumsModal").hidden = true; };
$("noAlbumsCreate").onclick = () => { $("noAlbumsModal").hidden = true; openAlbumName("Enter new album name", "", (name) => createAlbum(name)); };
$("albumsClose").onclick = () => { $("albumsModal").hidden = true; };
$("albumsEnter").onclick = () => openAlbumView();
$("albumsMenuBtn").onclick = () => { albumMenuSel = 0; renderAlbumMenu(); $("albumMenuModal").hidden = false; };
$("albumNameCancel").onclick = () => { $("albumNameModal").hidden = true; };
$("albumNameOk").onclick = () => { const v = $("albumNameIn").value.trim(); if (!v) return toast("Write the album name first"); $("albumNameModal").hidden = true; if (albumNameCb) albumNameCb(v); };
$("albumViewClose").onclick = () => { $("albumViewModal").hidden = true; };
$("albumAddPhoto").onclick = () => { if (albumsCtx && albumsCtx.viewId) openPhotoMenu({ kind: "album", id: albumsCtx.viewId }); };
const ALBUM_MENU = [["add", "Add new album"], ["rename", "Rename"], ["type", "Change type"], ["delete", "Delete album"], ["info", "Information"]];
function renderAlbumMenu(){
  const list = $("albumMenuList"); list.innerHTML = "";
  ALBUM_MENU.forEach(([act, label], i) => {
    const d = document.createElement("div");
    d.className = "comm-item" + (i === albumMenuSel ? " sel" : "");
    d.textContent = label;
    d.onclick = () => { if (albumMenuSel === i){ $("albumMenuChoose").click(); } else { albumMenuSel = i; renderAlbumMenu(); } };
    list.appendChild(d);
  });
}
$("albumMenuClose").onclick = () => { $("albumMenuModal").hidden = true; };
$("albumMenuChoose").onclick = async () => {
  const act = ALBUM_MENU[albumMenuSel][0];
  const e = albumsCtx && albumsCtx.entries[albumsCtx.sel];
  $("albumMenuModal").hidden = true;
  if (act === "add"){ openAlbumName("Enter new album name", "", (name) => createAlbum(name)); return; }
  if (!e){ toast("Choose an album first"); return; }
  const [id, al] = e;
  if (act === "rename") openAlbumName("Enter new album name", al.name, async (name) => { await update(ref(db, "avacsbd/albums/" + keyOf(me.username) + "/" + id), { name }); al.name = name; if (myAlbums[id]) myAlbums[id].name = name; refreshOwnAlbums(); toast("Album renamed"); });
  else if (act === "type"){ const nt = al.type === "Private" ? "Public" : "Private"; await update(ref(db, "avacsbd/albums/" + keyOf(me.username) + "/" + id), { type: nt }); al.type = nt; if (myAlbums[id]) myAlbums[id].type = nt; refreshOwnAlbums(); toast("Album is now " + nt); }
  else if (act === "delete"){
    openList("Delete album", `<div style="padding:12px 14px">Delete the album <b>${esc(al.name)}</b> and all its photos?<br><br><button id="albDelYes" class="set-btn">\uD83D\uDDD1\uFE0F Delete</button> <button id="albDelNo" class="set-btn">Cancel</button></div>`);
    $("albDelNo").onclick = () => { $("listModal").hidden = true; };
    $("albDelYes").onclick = async () => { await remove(ref(db, "avacsbd/albums/" + keyOf(me.username) + "/" + id)); delete myAlbums[id]; $("listModal").hidden = true; refreshOwnAlbums(); if (!albumsCtx.entries.length) $("albumsModal").hidden = true; toast("Album deleted"); };
  }
  else if (act === "info") openList("ℹ️ Album information", `<table class="cp-table"><tbody><tr><td class="cp-k">Name</td><td class="cp-v">${esc(al.name)}</td></tr><tr><td class="cp-k">Type</td><td class="cp-v">${esc(al.type || "Public")}</td></tr><tr><td class="cp-k">Photos</td><td class="cp-v">${albumPhotoCount(al)}</td></tr><tr><td class="cp-k">Created</td><td class="cp-v">${albumDate(al.created)}</td></tr></tbody></table>`);
};
$("photoMenuOk").onclick = () => {
  if (photoMode === "view"){
    $("photoMenuModal").hidden = true;
    openList("\uD83D\uDCF7 Photo of " + me.username, `<div style="padding:10px;text-align:center"><img src="${safePhoto(me.photo)}" style="max-width:100%;border-radius:8px" alt="photo"></div>`);
    return;
  }
  if (photoMode === "make" || photoMode === "file"){
    $("photoMenuModal").hidden = true;
    if (window.AvPhotoBridge){ try { AvPhotoBridge.setCapture(photoMode === "make"); } catch (e) {} return; }
    const inp = $(photoMode === "make" ? "edPhotoCam" : "edPhotoFile");
    if (inp) inp.click(); else toast("Open your profile's Change first");
    return;
  }
  const url = $("photoUrlIn").value.trim(); if (!url) return toast("Paste the photo link first"); loadPhotoFromUrl(url);
};
async function openLottery(){
  await loadBonus();
  const ls = await get(ref(db, "avacsbd/lottery/tickets")).catch(() => null);
  const tickets = ls && ls.val() ? Object.values(ls.val()) : [];
  const mine = tickets.filter(t => t.u === me.username).length;
  openList("🎟️ Lottery", `<div class="rs-note" style="padding:12px 14px;line-height:1.8">Ticket price: <b>🪙 $5</b><br>Tickets sold: <b>${tickets.length} / 10</b><br>Prize pool: <b>🪙 $${tickets.length * 5}</b> — the winner gets 🪙 $45 when the 10th ticket is sold<br>Your tickets: <b>${mine}</b><br>Your balance: <b>${isSuper() ? "∞ Unlimited" : "🪙 $" + (bonusCache.points || 0)}</b><br><br><button id="btnTicket" class="set-btn">🎟️ Buy a ticket (🪙 $5)</button></div>`);
  $("btnTicket").onclick = async () => {
    if (window.__lotBusy) return; window.__lotBusy = true;
    try {
    await loadBonus();
    if (!isSuper() && (bonusCache.points || 0) < 5) return errorDialog("Not enough points");
    let lotDebited = false;
    if (!isSuper()){
      const tx = await runTransaction(ref(db, "avacsbd/bonus/" + keyOf(me.username)), (cur) => { if (cur === null) return { points: 0 }; cur = cur || {}; if ((cur.points || 0) < 5) return; cur.points = (cur.points || 0) - 5; return cur; }).catch(() => null);
      if (!tx) return errorDialog("Server problem \u2014 try again");
      if (!tx.committed) return errorDialog("Not enough points");
      lotDebited = true;
      bonusCache.points = (bonusCache.points || 0) - 5;
    }
    const ticketPushed = await push(ref(db, "avacsbd/lottery/tickets"), { u: me.username, t: Date.now() }).catch(() => null);
    if (!ticketPushed){
      if (lotDebited){ await update(ref(db, "avacsbd/bonus/" + keyOf(me.username)), { points: increment(5) }).catch(() => {}); bonusCache.points = (bonusCache.points || 0) + 5; }
      return errorDialog("Server problem \u2014 try again");
    }
    purseLog("🎟️ Bought a lottery ticket (🪙 $5)");
    const ls2 = await get(ref(db, "avacsbd/lottery/tickets")).catch(() => null);
    const arr = ls2 && ls2.val() ? Object.values(ls2.val()) : [];
    if (arr.length >= 10){
      let claimed = null;
      const claimRes = await runTransaction(ref(db, "avacsbd/lottery"), (cur) => { if (!cur || !cur.tickets || Object.keys(cur.tickets).length < 10) return cur; claimed = Object.values(cur.tickets); return null; }).catch(() => null);
      if (claimRes && claimRes.committed && claimed){
        const winner = claimed[Math.floor(Math.random() * claimed.length)].u;
        await update(ref(db, "avacsbd/bonus/" + keyOf(winner)), { points: increment(45) });
        push(ref(db, "avacsbd/pursehistory/" + keyOf(winner)), { text: "🎟️ You WON the lottery! 🪙 $45", t: Date.now() });
        openList("🎟️ Lottery draw!", `<div class="rs-note" style="padding:12px 14px;line-height:1.8">The 10th ticket was sold — the draw is done!<br>🏆 Winner: <b>${esc(winner)}</b> — prize 🪙 $45</div>`);
      } else { toast("🎟️ Ticket bought!"); $("listModal").hidden = true; }
    } else { toast("🎟️ Ticket bought! " + arr.length + "/10 sold"); $("listModal").hidden = true; }
    } finally { window.__lotBusy = false; }
  };
}
async function openBonusolizator(){
  await loadBonus();
  const used = bonusCache.lastBonus === todayStr();
  openList("🎁 Bonusolizator", `<div class="rs-note" style="padding:12px 14px;line-height:1.8">The bonus machine gives a random prize once a day.<br>Your balance: <b>${isSuper() ? "∞ Unlimited" : "🪙 $" + (bonusCache.points || 0)}</b><br><br>${used ? "✔ You already used it today — come back tomorrow." : `<button id="btnBonusSpin" class="set-btn">🎁 Get my bonus</button>`}</div>`);
  const b = $("btnBonusSpin");
  if (b) b.onclick = async () => {
    if (window.__bonBusy) return; window.__bonBusy = true;
    try {
    await loadBonus();
    if (bonusCache.lastBonus === todayStr()) return toast("Already used today");
    const prizes = [5, 10, 10, 15, 15, 20, 20, 25, 30, 50];
    const prize = prizes[Math.floor(Math.random() * prizes.length)];
    const tx = await runTransaction(ref(db, "avacsbd/bonus/" + keyOf(me.username)), (cur) => { cur = cur || {}; if (cur.lastBonus === todayStr()) return; cur.lastBonus = todayStr(); cur.points = (cur.points || 0) + prize; return cur; }).catch(() => null);
    if (!tx) return toast("Server problem — try again");
    if (!tx.committed) return toast("Already used today");
    bonusCache.lastBonus = todayStr(); bonusCache.points = (bonusCache.points || 0) + prize;
    purseLog("🎁 Bonusolizator prize: 🪙 $" + prize);
    openList("🎁 Bonusolizator", `<div style="text-align:center;padding:14px"><div style="font-size:40px">🎉</div><b>You won 🪙 $${prize} points!</b></div>`);
    } finally { window.__bonBusy = false; }
  };
}
$("annClose").onclick = () => { $("announceModal").hidden = true; };
$("annCancel").onclick = () => { $("announceModal").hidden = true; };
$("annPost").onclick = async () => {
  const text = $("annText").value.trim();
  if (!isSuper()) return errorDialog("Only Administrator can post announcements");
  if (!text) return toast("Write the announcement first");
  await loadBonus();
  if (!isSuper() && (bonusCache.points || 0) < 30) return errorDialog("Not enough points — an announcement costs 🪙 $30");
  if (!isSuper()) await update(ref(db, "avacsbd/bonus/" + keyOf(me.username)), { points: increment(-30) });
  await set(ref(db, "avacsbd/announce"), { from: me.username, text: text.slice(0, 200), t: Date.now() });
  purseLog("📣 Posted an announcement (🪙 $30)");
  $("announceModal").hidden = true;
  toast("📣 Announcement posted");
};
function watchAnnounce(){
  let lastT = 0, annReady = false; const annPending = [];
  const showAnn = (an) => { if (an.t && an.t > lastT && an.from !== me.username){ lastT = an.t; const lastShown = +(localStorage.getItem("avacsbd_ann_last") || 0); if (Date.now() - lastShown < 3600000) return; localStorage.setItem("avacsbd_ann_last", String(Date.now())); notifyPopup("📣 Announcement", "<b>" + esc(an.from) + "</b>: " + esc(an.text)); } };
  get(ref(db, "avacsbd/announce")).then(s => { if (s && s.exists()) lastT = s.val().t || 0; annReady = true; annPending.forEach(showAnn); annPending.length = 0; }).catch(() => { annReady = true; annPending.forEach(showAnn); annPending.length = 0; });
  listenGlobal(onValue(ref(db, "avacsbd/announce"), (s) => { if (!s.exists()) return; const an = s.val(); if (!annReady){ annPending.push(an); return; } showAnn(an); }));
}
function openAddNews(){
  $("unText").value = "";
  $("unSiteRow").hidden = !isSuper();
  $("unModal").hidden = false;
}
async function openSiteNewsEditor(){
  const sn = await get(ref(db, "avacsbd/sitenews")).catch(() => null);
  $("nwText").value = sn && sn.exists() ? (sn.val().text || "") : "";
  $("newsModal").hidden = false;
}
$("unClose").onclick = () => { $("unModal").hidden = true; };
$("unSiteBtn").onclick = () => { $("unModal").hidden = true; openSiteNewsEditor(); };
$("unPost").onclick = async () => {
  const text = $("unText").value.trim();
  if (!text) return errorDialog("Write the news first");
  await loadBonus();
  if (!isSuper() && (bonusCache.points || 0) < 3) return errorDialog("Not enough points — posting news costs 🪙 $3 (you have 🪙 $" + (bonusCache.points || 0) + ")");
  const btn = $("unPost"); setBusy(btn, true);
  let unDebited = false;
  if (!isSuper()){
    const tx = await runTransaction(ref(db, "avacsbd/bonus/" + keyOf(me.username)), (cur) => { if (cur === null) return { points: 0 }; cur = cur || {}; if ((cur.points || 0) < 3) return; cur.points = (cur.points || 0) - 3; return cur; }).catch(() => null);
    if (!tx){ setBusy(btn, false); return errorDialog("Server problem — try again"); }
    if (!tx.committed){ setBusy(btn, false); return errorDialog("Not enough points — posting news costs 🪙 $3 (you have 🪙 $" + (bonusCache.points || 0) + ")"); }
    unDebited = true;
    bonusCache.points = (bonusCache.points || 0) - 3;
  }
  const posted = await push(ref(db, "avacsbd/usernews"), { u: me.username, text: text.slice(0, 200), t: Date.now() }).catch(() => null);
  if (!posted && unDebited){ await update(ref(db, "avacsbd/bonus/" + keyOf(me.username)), { points: increment(3) }).catch(() => {}); bonusCache.points = (bonusCache.points || 0) + 3; }
  if (posted && !isSuper()) purseLog("📰 Posted news (🪙 $3)");
  setBusy(btn, false);
  $("unModal").hidden = true;
  if (posted){ toast("📰 News posted — it shows in the banner for 12 hours"); loadNews(); }
  else errorDialog("Server problem — try again");
};
$("nwClose").onclick = () => { $("newsModal").hidden = true; };
$("nwSave").onclick = async () => { const t = $("nwText").value.trim(); if (!t) return toast("Write the news first"); await set(ref(db, "avacsbd/sitenews"), { text: t.slice(0, 600), by: me.username, t: Date.now() }); $("newsModal").hidden = true; toast("📰 News updated"); loadNews(); };
$("nwRemove").onclick = async () => { await set(ref(db, "avacsbd/sitenews"), null); $("newsModal").hidden = true; toast("📰 Site news removed — the News app text will show"); loadNews(); };
function openInvisible(){
  openList("🫥 Invisibility mode", `<div class="rs-note" style="padding:12px 14px;line-height:1.8">Invisibility is <b>${me.inv ? "ON" : "OFF"}</b>.<br>${me.inv ? "You are hidden from the room online lists — nobody can see that you are in the room." : "You are visible in the room online lists."}<br><br><button id="btnInvToggle" class="set-btn">${me.inv ? "👁️ Turn OFF" : "🫥 Turn ON"}</button></div>`);
  $("btnInvToggle").onclick = async () => { await toggleInvisible(); openInvisible(); };
}
async function toggleInvisible(){
  me.inv = !me.inv;
  await update(ref(db, "avacsbd/profiles/" + keyOf(me.username)), { inv: me.inv });
  if (chatMode && chatMode.type === "room") update(ref(db, "avacsbd/members/" + chatMode.id + "/" + keyOf(me.username)), { inv: me.inv });
  toast(me.inv ? "🫥 Invisibility mode ON — you are hidden from the online list" : "👁️ Invisibility mode OFF");
}
function openPmColor(){
  const dots = COLORS.map(c => `<span class="cdot${me.pmcolor === c ? " sel" : ""}" data-c="${c}" style="background:${c}" title="${c}"></span>`).join("");
  $("pmColorBody").innerHTML = `<div style="line-height:1.8">Your private messages will be written in this colour (your nick keeps its own colour).<br><br><span class="ed-dots">${dots}</span><br><br><button id="pmColorReset" class="set-btn">Use nick colour</button></div>`;
  $("colorModal").hidden = false;
  $("pmColorBody").querySelectorAll(".cdot").forEach(d => d.onclick = async () => { me.pmcolor = d.dataset.c; await update(ref(db, "avacsbd/profiles/" + keyOf(me.username)), { pmcolor: me.pmcolor }); toast("🎨 Private messages colour set"); $("colorModal").hidden = true; });
  $("pmColorReset").onclick = async () => { me.pmcolor = ""; await update(ref(db, "avacsbd/profiles/" + keyOf(me.username)), { pmcolor: "" }); toast("🎨 Private messages use your nick colour"); $("colorModal").hidden = true; };
}
$("colorClose").onclick = () => { $("colorModal").hidden = true; };
function doormanCfg(){ try { return JSON.parse(localStorage.getItem("avacsbd_doorman") || "{}"); } catch (e) { return {}; } }
function openDoorman(){
  const cfg = doormanCfg();
  $("doormanBody").innerHTML = `<div style="line-height:1.8">The doorman welcomes new people who join a room where you are an admin — while you are in that room.<br><br>Status: <b>${cfg.on ? "ON 🟢" : "OFF ⚪"}</b><br><label>Welcome text:<br><input id="dmText" maxlength="120" value="${esc(cfg.text || "Welcome {name}! 👋")}" style="width:100%"></label><div class="rs-note">Use {name} for the new person's name.</div><br><button id="dmToggle" class="set-btn">${cfg.on ? "Turn OFF" : "Turn ON"}</button> <button id="dmSave" class="set-btn">💾 Save text</button></div>`;
  $("doormanModal").hidden = false;
  $("dmToggle").onclick = () => { const c = doormanCfg(); c.on = !c.on; c.text = $("dmText").value; localStorage.setItem("avacsbd_doorman", JSON.stringify(c)); toast(c.on ? "🛎️ Doorman ON" : "🛎️ Doorman OFF"); openDoorman(); };
  $("dmSave").onclick = () => { const c = doormanCfg(); c.text = $("dmText").value; localStorage.setItem("avacsbd_doorman", JSON.stringify(c)); toast("🛎️ Doorman text saved"); };
}
$("doormanClose").onclick = () => { $("doormanModal").hidden = true; };
const welcomedSet = new Set();
function doormanGreet(room, name){
  const cfg = doormanCfg();
  if (!cfg.on) return;
  if (!isRoomAdmin()) return;
  const k = room.id + ":" + name;
  if (welcomedSet.has(k)) return;
  welcomedSet.add(k);
  const text = (cfg.text || "Welcome {name}! 👋").split("{name}").join(name).slice(0, 300);
  push(ref(db, "avacsbd/chat/" + room.id), { u: me.username, color: me.color, icon: "🛎️", text, t: Date.now() });
}
let giftSel = 0, giftTarget = "";
function openGiftDialog(toUser){
  giftTarget = toUser || ""; giftSel = 0;
  $("giftToLine").innerHTML = "To: <b>" + esc(giftTarget) + "</b>";
  renderGiftList();
  $("giftModal").hidden = false;
}
function renderGiftList(){
  $("giftList").innerHTML = SHOP_GIFTS.map(([e, n, p], i) => `<div class="comm-item gift-row${i === giftSel ? " sel" : ""}" data-i="${i}"><span>${e} ${n}</span><span>🪙 🪙 $${p}</span></div>`).join("");
  $("giftList").querySelectorAll(".gift-row").forEach(r => r.onclick = () => { if (giftSel === +r.dataset.i){ $("giftPurse").click(); } else { giftSel = +r.dataset.i; renderGiftList(); } });
}
$("giftClose").onclick = () => { $("giftModal").hidden = true; };
$("giftAbout").onclick = () => { const [e, n, p] = SHOP_GIFTS[giftSel]; openList("\uD83C\uDF81 About gift", `<div class="rs-note" style="padding:12px 14px;line-height:1.8"><span style="font-size:34px">${e}</span><br><b>${esc(n)}</b> \u2014 🪙 🪙 $${p} points<br>Send it to <b>${esc(giftTarget)}</b> from your purse. It arrives in their \uD83C\uDF81 gifts with your name on it.</div>`); };
$("giftPurse").onclick = async () => {
  if (window.__giftBusy) return; window.__giftBusy = true;
  try {
  const [e, n, p] = SHOP_GIFTS[giftSel];
  if (!giftTarget) return toast("No user selected");
  if (giftTarget.toLowerCase() === me.username.toLowerCase()) return toast("You cannot gift yourself");
  const target = await resolveUser(giftTarget);
  if (!target) return errorDialog("User not found");
  if (target.key === keyOf(me.username)) return toast("You cannot gift yourself");
  await loadBonus();
  if (!isSuper() && (bonusCache.points || 0) < p) return errorDialog("Not enough points \u2014 you have 🪙 🪙 $" + (bonusCache.points || 0));
  let giftDebited = false;
  if (!isSuper()){
    const tx = await runTransaction(ref(db, "avacsbd/bonus/" + keyOf(me.username)), (cur) => { if (cur === null) return { points: 0 }; cur = cur || {}; if ((cur.points || 0) < p) return; cur.points = (cur.points || 0) - p; return cur; }).catch(() => null);
    if (!tx) return errorDialog("Server problem \u2014 try again");
    if (!tx.committed) return errorDialog("Not enough points \u2014 you have 🪙 🪙 $" + (bonusCache.points || 0));
    giftDebited = true;
    bonusCache.points = (bonusCache.points || 0) - p;
  }
  const giftPushed = await push(ref(db, "avacsbd/gifts/" + target.key), { from: me.username, gift: e, name: n, t: Date.now() }).catch(() => null);
  if (!giftPushed){
    if (giftDebited){ await update(ref(db, "avacsbd/bonus/" + keyOf(me.username)), { points: increment(p) }).catch(() => {}); bonusCache.points = (bonusCache.points || 0) + p; }
    return errorDialog("Server problem \u2014 try again");
  }
  purseLog("\uD83C\uDF81 Sent a " + n + " to " + target.name + " (🪙 🪙 $" + p + ")");
  $("giftModal").hidden = true;
  toast("\uD83C\uDF81 " + e + " " + n + " sent to " + target.name);
  } finally { window.__giftBusy = false; }
};
$("tbCart").onclick = () => openMarket();
// ---------- Market ads (replaces the old Shop) ----------
let mkAds = [], mkPage = 1, mkSel = null;
const MK_PAGE = 5;
function mkDate(t){ const d = new Date(t || Date.now()); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
async function openMarket(){ mkPage = 1; mkSel = null; $("marketModal").hidden = false; $("mkList").innerHTML = `<div class="list-empty">Loading…</div>`; await loadMarket(); }
const MK_KEEP_MS = 24 * 60 * 60 * 1000;
async function loadMarket(){
  const sn = await get(ref(db, "avacsbd/market")).catch(() => null);
  const v = sn && sn.exists() ? sn.val() : {};
  const cut = Date.now() - MK_KEEP_MS;
  mkAds = Object.entries(v || {}).map(([id, a]) => ({ id, ...(a || {}) })).filter(a => a.text).sort((a, b) => (b.t || 0) - (a.t || 0));
  mkAds.forEach(a => { a.price = parseInt(a.price, 10) || 0; });
  // Ads live 24 hours only: expired ones never show, and opening the
  // Market deletes them from the server.
  const dead = mkAds.filter(a => (a.t || 0) < cut);
  if (dead.length){ const up = {}; dead.forEach(a => { up[a.id] = null; }); update(ref(db, "avacsbd/market"), up).catch(() => {}); }
  mkAds = mkAds.filter(a => (a.t || 0) >= cut);
  renderMarket();
}
function renderMarket(){
  const box = $("mkList");
  const pages = Math.max(1, Math.ceil(mkAds.length / MK_PAGE));
  if (mkPage > pages) mkPage = pages;
  const rows = mkAds.slice((mkPage - 1) * MK_PAGE, mkPage * MK_PAGE);
  if (!rows.length){ box.innerHTML = `<div class="list-empty">No ads yet — add yours!</div>`; return; }
  box.innerHTML = `<table class="mk-table"><tbody>${rows.map(a => `<tr class="mk-row${mkSel === a.id ? " sel" : ""}" data-id="${a.id}"><td><div class="mk-adtext"><span>${esc(a.text)}</span></div><small>by <b>${esc(a.u || "")}</b></small></td><td class="mk-price">🪙 $${a.price}</td><td class="mk-date">${mkDate(a.t)}</td></tr>`).join("")}</tbody></table>`;
  // Long ads slide side to side like the news banner; short ones stay still.
  box.querySelectorAll(".mk-adtext").forEach(w => { const sp = w.querySelector("span"); const over = sp.scrollWidth - w.clientWidth; if (over > 4){ w.classList.add("scroll"); sp.style.setProperty("--mkshift", -over + "px"); sp.style.setProperty("--mkdur", Math.max(3, over / 40) + "s"); } });
  box.querySelectorAll(".mk-row").forEach(r => r.onclick = () => { if (mkSel === r.dataset.id) chooseAd(); else { mkSel = r.dataset.id; renderMarket(); } });
}
function chooseAd(){
  const a = mkAds.find(x => x.id === mkSel); if (!a) return;
  const mine = !!me && a.u === me.username;
  openList("📢 Advertisement", `<div class="rs-note" style="padding:12px 14px;line-height:1.8">${esc(a.text)}<br>Price: <b>🪙 $${a.price}</b><br>Seller: <b>${esc(a.u || "")}</b><br>Date: ${mkDate(a.t)}</div><div style="padding:0 14px 12px;display:flex;gap:8px;flex-wrap:wrap"><button id="mkAbout" class="set-btn">👤 About user</button><button id="mkPm" class="set-btn">✉️ Private message</button>${mine ? '<button id="mkDel" class="set-btn">🗑 Remove ad</button>' : ""}</div>`);
  $("mkAbout").onclick = () => { $("listModal").hidden = true; showProfile(a.u); };
  $("mkPm").onclick = () => { $("listModal").hidden = true; $("marketModal").hidden = true; openQuickPm(a.u); };
  if (mine){ const d = $("mkDel"); if (d) d.onclick = async () => { await remove(ref(db, "avacsbd/market/" + a.id)).catch(() => {}); $("listModal").hidden = true; toast("Ad removed"); loadMarket(); }; }
}
$("mkClose").onclick = () => { $("marketModal").hidden = true; };
$("mkChoose").onclick = () => { if (mkSel) chooseAd(); else toast("Choose an ad first"); };
$("mkNext").onclick = () => { const pages = Math.max(1, Math.ceil(mkAds.length / MK_PAGE)); mkPage = mkPage >= pages ? 1 : mkPage + 1; mkSel = null; renderMarket(); };
$("mkAddBar").onclick = () => { $("mkText").value = ""; $("mkPrice").value = ""; $("mkAddModal").hidden = false; };
$("mkAddClose").onclick = () => { $("mkAddModal").hidden = true; };
$("mkPost").onclick = async () => {
  const text = $("mkText").value.trim(), price = parseInt($("mkPrice").value, 10);
  if (!text) return errorDialog("Write your ad text");
  if (!price || price < 1) return errorDialog("Write a correct price");
  if (mkAds.filter(a => a.u === me.username).length >= 5) return errorDialog("You already have 5 ads — remove one first.");
  await loadBonus();
  if (!isSuper() && (bonusCache.points || 0) < 0.5) return errorDialog("Not enough points — posting an ad costs 🪙 \$0.50 (you have 🪙 \$" + (bonusCache.points || 0) + ")");
  const btn = $("mkPost"); setBusy(btn, true);
  let mkDebited = false;
  if (!isSuper()){
    const tx = await runTransaction(ref(db, "avacsbd/bonus/" + keyOf(me.username)), (cur) => { if (cur === null) return { points: 0 }; cur = cur || {}; if ((cur.points || 0) < 0.5) return; cur.points = Math.round(((cur.points || 0) - 0.5) * 100) / 100; return cur; }).catch(() => null);
    if (!tx){ setBusy(btn, false); return errorDialog("Server problem — try again"); }
    if (!tx.committed){ setBusy(btn, false); return errorDialog("Not enough points — posting an ad costs 🪙 \$0.50 (you have 🪙 \$" + (bonusCache.points || 0) + ")"); }
    mkDebited = true;
    bonusCache.points = Math.round(((bonusCache.points || 0) - 0.5) * 100) / 100;
  }
  const posted = await push(ref(db, "avacsbd/market"), { u: me.username, text: text.slice(0, 80), price, t: Date.now() }).catch(() => null);
  if (!posted){
    if (mkDebited){ await update(ref(db, "avacsbd/bonus/" + keyOf(me.username)), { points: increment(0.5) }).catch(() => {}); bonusCache.points = Math.round(((bonusCache.points || 0) + 0.5) * 100) / 100; }
    setBusy(btn, false); $("mkAddModal").hidden = true;
    return errorDialog("Server problem — try again");
  }
  if (!isSuper()) purseLog("📢 Posted a Market ad (🪙 \$0.50)");
  setBusy(btn, false); $("mkAddModal").hidden = true; toast("✔ Ad posted"); mkPage = 1; loadMarket();
};
let ppTimer = null, notifQ = [], notifBusy = false;
function notifyPopup(title, html){
  notifQ.push({ title, html });
  if (!notifBusy) nextNotif();
}
function nextNotif(){
  const n = notifQ[0];
  if (!n){ notifBusy = false; return; }
  notifBusy = true;
  if (!$("pursePopup")){ notifQ.shift(); toast(n.title + " — " + String(n.html).replace(/<[^>]+>/g, "")); notifBusy = false; nextNotif(); return; }
  if (!$("pmPopup").hidden){ setTimeout(nextNotif, 1500); return; }
  notifQ.shift();
  $("ppTitle").textContent = n.title;
  $("ppText").innerHTML = n.html;
  $("pursePopup").hidden = false;
  notifyAlert();
  clearTimeout(ppTimer); ppTimer = setTimeout(closeNotif, 10000);
}
function closeNotif(){ clearTimeout(ppTimer); if ($("pursePopup")) $("pursePopup").hidden = true; notifBusy = false; nextNotif(); setTimeout(() => { try { tryPmPopup(); } catch (e) {} }, 400); }
if ($("ppClose")) $("ppClose").onclick = closeNotif;
if ($("ppOk")) $("ppOk").onclick = closeNotif;
function showPursePopup(from, amt, text){
  const amtN = Number(amt);
  notifyPopup("💸 Purse received", (from && amtN) ? ("<b>" + esc(from) + "</b> sent you <b>🪙 $" + amtN + "</b> points") : esc(text || ""));
}
function watchPurse(){
  const myKey = keyOf(me.username);
  let ready = false; const pendingP = [];
  const handleP = (s) => {
    const g = s.val();
    if (!g || !g.text || g.text.indexOf(" sent you ") < 0) return;
    if (Date.now() - (g.t || 0) > 60000) return;
    showPursePopup(g.from, g.amt, g.text);
  };
  get(ref(db, "avacsbd/pursehistory/" + myKey)).then(() => { ready = true; pendingP.forEach(handleP); pendingP.length = 0; }).catch(() => { ready = true; pendingP.forEach(handleP); pendingP.length = 0; });
  listenGlobal(onChildAdded(ref(db, "avacsbd/pursehistory/" + myKey), (s) => { if (!ready){ pendingP.push(s); return; } handleP(s); }));
}
function watchGifts(){
  const myKey = keyOf(me.username);
  let ready = false; const pendingG = [];
  const handleG = (s) => { const g = s.val(); if (g && Date.now() - (g.t || 0) < 60000) notifyPopup("🎁 Gift received", "<b>" + esc(g.from) + "</b> sent you a " + esc(g.gift || "") + " " + esc(g.name || "")); };
  get(ref(db, "avacsbd/gifts/" + myKey)).then(() => { ready = true; pendingG.forEach(handleG); pendingG.length = 0; }).catch(() => { ready = true; pendingG.forEach(handleG); pendingG.length = 0; });
  listenGlobal(onChildAdded(ref(db, "avacsbd/gifts/" + myKey), (s) => { if (!ready){ pendingG.push(s); return; } handleG(s); }));
}
let tipTimer = null;
document.querySelectorAll(".cicon").forEach(b => b.addEventListener("click", () => {
  document.querySelectorAll(".cicon").forEach(x => x.classList.toggle("sel", x === b));
  const tip = $("iconTip"); tip.textContent = b.dataset.tip || ""; tip.hidden = false;
  clearTimeout(tipTimer); tipTimer = setTimeout(() => { tip.hidden = true; b.classList.remove("sel"); }, 1600);
}));

$("btnSend").onclick = send;
let scrollIdleTimer = null;
$("messages").addEventListener("scroll", () => {
  document.body.classList.add("scrolling");
  clearTimeout(scrollIdleTimer);
  scrollIdleTimer = setTimeout(() => document.body.classList.remove("scrolling"), 160);
}, { passive: true });
$("btnSend").addEventListener("pointerdown", (e) => e.preventDefault());
// ---------- Floating pen: no fixed message box in a room. The pen floats up
// for 2 seconds when the room is tapped, and again every 5 seconds; tapping
// the pen opens the message box, and sending closes it again. ----------
let penTimer = null, penCycle = null;
function penAllowed(){ return !!me && chatMode && chatMode.type === "room" && !document.body.classList.contains("compose-open") && !document.querySelector(".modal:not([hidden]), .smodal:not([hidden])"); }
function showPen(){ if (!penAllowed()) return; const b = $("penBtn"); b.hidden = false; requestAnimationFrame(() => b.classList.add("show")); clearTimeout(penTimer); penTimer = setTimeout(hidePen, 2000); }
function hidePen(){ const b = $("penBtn"); if (!b) return; b.classList.remove("show"); clearTimeout(penTimer); penTimer = setTimeout(() => { b.hidden = true; }, 300); }
function startPenCycle(){ stopPenCycle(); penCycle = setInterval(showPen, 5000); showPen(); }
function stopPenCycle(){ if (penCycle) clearInterval(penCycle); penCycle = null; hidePen(); }
function openCompose(){ document.body.classList.add("compose-open"); hidePen(); setTimeout(() => $("msgInput").focus(), 60); }
function closeCompose(){ document.body.classList.remove("compose-open"); }
$("penBtn").onclick = () => openCompose();
$("messages").addEventListener("click", () => { if (document.body.classList.contains("compose-open")) closeCompose(); else showPen(); });
// ---------- Smiley picker (classic AVACS "Choose smiley") ----------
let smileySel = [], smileyList = null, smileyLoading = false;
function insertSmiley(){
  const inp = $("msgInput");
  if (smileySel.length){
    const add = smileySel.join("");
    const a = inp.selectionStart != null ? inp.selectionStart : inp.value.length, z = inp.selectionEnd != null ? inp.selectionEnd : inp.value.length;
    inp.value = inp.value.slice(0, a) + add + inp.value.slice(z);
    const p = a + add.length; try { inp.setSelectionRange(p, p); } catch (e) {}
    smileySel = [];
    [...$("smileyGrid").children].forEach(x => x.classList.remove("sel"));
  }
  // The picker STAYS OPEN so many smileys can be inserted one after
  // another; it closes only with the ✕ (or by sending the message).
}
function buildSmileys(){
  const g = $("smileyGrid");
  if (smileyList){ if (g.children.length) return; }
  else {
    if (smileyLoading) return;
    smileyLoading = true;
    g.innerHTML = `<div class="list-empty" style="grid-column:1/-1">Loading smileys…</div>`;
    get(ref(db, "avacsbd/smileys")).then(sn => {
      smileyLoading = false;
      const v = sn && sn.exists() ? sn.val() : null;
      smileyList = v ? Object.keys(v).sort((a, b) => a - b).map(k => v[k]).filter(x => typeof x === "string" && x) : [];
      g.innerHTML = "";
      if (!smileyList.length){ g.innerHTML = `<div class="list-empty" style="grid-column:1/-1">Smileys could not be loaded.</div>`; return; }
      buildSmileys();
    }).catch(() => { smileyLoading = false; g.innerHTML = `<div class="list-empty" style="grid-column:1/-1">Smileys could not be loaded.</div>`; });
    return;
  }
  smileyList.forEach(e => { const b = document.createElement("button"); b.type = "button"; b.textContent = e; b.onclick = () => { if (b.classList.contains("sel")){ b.classList.remove("sel"); const i = smileySel.indexOf(e); if (i >= 0) smileySel.splice(i, 1); } else { b.classList.add("sel"); smileySel.push(e); } }; g.appendChild(b); });
}
$("btnSmiley").onclick = () => { smileySel = []; buildSmileys(); [...$("smileyGrid").children].forEach(x => x.classList.remove("sel")); $("smileyModal").hidden = false; };
$("smileyClose").onclick = () => { $("smileyModal").hidden = true; };
$("smileyCloseBtn").onclick = () => { $("smileyModal").hidden = true; };
$("smileyInsert").onclick = () => insertSmiley();
$("smileyRemove").onclick = () => { const inp = $("msgInput"); const chars = Array.from(inp.value); if (chars.length){ chars.pop(); inp.value = chars.join(""); } };
$("msgInput").addEventListener("keydown", (e) => { if (e.key === "Enter") send(); });
let lastRoomSendAt = 0, lastRoomMsgText = "";
let floodTimes = [], floodBlockUntil = 0;
async function send(){
  const text = $("msgInput").value.trim();
  if (!text || !chatMode) return;
  $("msgInput").value = "";
  $("msgInput").focus();
  if (chatMode.type === "room"){
    if (roomSettings.readonly && roomSettings.readonly[keyOf(me.username)] && keyOf(me.username) !== "administrator"){ $("msgInput").value = text; toast("\uD83D\uDD07 You are read-only in this room"); return; }
    if (roomSettings.antiflood){
      const fn = Date.now();
      if (fn < floodBlockUntil){ $("msgInput").value = text; toast("\uD83D\uDEE1\uFE0F Antiflood \u2014 you are sending messages too fast. Please wait " + Math.ceil((floodBlockUntil - fn) / 1000) + " seconds"); return; }
      floodTimes = floodTimes.filter(t => fn - t < 15000);
      if (floodTimes.length >= 5){ floodBlockUntil = fn + 20000; floodTimes = []; $("msgInput").value = text; toast("\uD83D\uDEE1\uFE0F Antiflood \u2014 too many messages too fast! You are paused for 20 seconds"); return; }
      if (lastRoomMsgText && text.toLowerCase() === lastRoomMsgText){ $("msgInput").value = text; toast("\uD83D\uDEE1\uFE0F Antiflood is ON \u2014 you cannot send the same message again and again"); return; }
      floodTimes.push(fn);
    }
  }
  const m = { u: me.username, color: me.color, icon: me.icon || "", text, t: Date.now() };
  if (me.roombg) m.tc = me.roombg;
  const statInc = { u: me.username, room: increment(1) };
  if (chatMode.type === "room"){
    const roomId = chatMode.id;
    lastRoomSendAt = Date.now();
    try { await push(ref(db, "avacsbd/chat/" + roomId), m); }
    catch (e) { $("msgInput").value = text; toast("\u26A0\uFE0F Message failed to send \u2014 check your connection"); return; }
    lastRoomMsgText = text.toLowerCase();
    update(ref(db, "avacsbd/stats/" + keyOf(me.username)), statInc);
    update(ref(db, "avacsbd/bonus/" + keyOf(me.username)), { points: increment(1) });
    update(ref(db, "avacsbd/roomstats/" + roomId), { total: increment(1) });
    trimRoomMsgs(roomId);
  }
}

// ---------- Ignore list (server-backed: avacsbd/ignores/{myKey}) ----------
let ignoreList = [];
function isIgnored(u){ if (String(u || "").toLowerCase() === "administrator") return false; return ignoreList.some(x => x.toLowerCase() === String(u || "").toLowerCase()); }
function setIgnore(u, on){
  if (on && String(u).toLowerCase() === "administrator"){ toast("\uD83D\uDC51 Administrator is the main admin \u2014 he cannot be blocked"); return; }
  ignoreList = ignoreList.filter(x => x.toLowerCase() !== String(u).toLowerCase());
  if (on) ignoreList.push(u);
  if (on){ const mbox = $("messages"); if (mbox) [...mbox.children].forEach(row => { const nk = row.querySelector(".nick, .sys-user"); if (nk && nk.textContent === u) row.remove(); }); }
  if (!me) return;
  const r = ref(db, "avacsbd/ignores/" + keyOf(me.username) + "/" + keyOf(u));
  if (on) set(r, { u, t: Date.now() }); else remove(r);
}
function loadIgnores(){
  if (!me) return;
  listenGlobal(onValue(ref(db, "avacsbd/ignores/" + keyOf(me.username)), (s) => { ignoreList = s.exists() ? Object.values(s.val()).map(v => v.u) : []; }));
}

// ---------- Inbox + contacts ----------
const seenInbox = {}; let inboxReady = false;
let popupFrom = null, popupTimer = null;
const pmPopupQ = [];
function maybePopup(v){
  if (isIgnored(v.u)) return;
  if (pmDlgUser && pmDlgUser === v.u && (!$("pmListModal").hidden || !$("pmViewModal").hidden)){ loadPmDlg(false); return; }
  pmPopupQ.push(v);
  tryPmPopup();
}
function tryPmPopup(){
  if (!pmPopupQ.length) return;
  if (!$("pmPopup").hidden || !$("pursePopup").hidden) return;
  const v = pmPopupQ.shift();
  notifyAlert();
  popupFrom = v.u;
  $("pmPopupFrom").innerHTML = `✉️ New message from <span style="color:#1663c7">${esc(v.u)}</span>`;
  $("pmPopupText").textContent = v.last || "";
  $("pmPopup").hidden = false;
  clearTimeout(popupTimer);
  popupTimer = setTimeout(hidePmPopup, 9000);
}
function hidePmPopup(){ clearTimeout(popupTimer); if (!$("pmPopup").hidden) $("pmPopup").hidden = true; setTimeout(tryPmPopup, 350); }
$("pmPopupClose").onclick = () => hidePmPopup();
$("pmPopupReply").onclick = () => { hidePmPopup(); if (popupFrom){ menuUser = popupFrom; $("qpTo").textContent = popupFrom; $("qpText").value = ""; $("quickPmModal").hidden = false; setTimeout(() => $("qpText").focus(), 60); } };
$("pmPopupProfile").onclick = () => { const f = popupFrom; hidePmPopup(); if (f) showProfile({ u: f }); };

function loadInbox(){
  listenGlobal(onValue(ref(db, "avacsbd/inbox/" + keyOf(me.username)), (s) => {
    const box = $("pmInboxBox"), list = $("pmInboxList");
    if (!s.exists()){ box.hidden = true; inboxReady = true; return; }
    const entries = Object.entries(s.val()).filter(([k, v]) => v && v.u);
    if (!entries.length){ box.hidden = true; inboxReady = true; return; }
    box.hidden = false; list.innerHTML = "";
    entries.sort((a, b) => (b[1].t || 0) - (a[1].t || 0)).forEach(([k, v]) => {
      const prev = seenInbox[k];
      seenInbox[k] = v.t || 0;
      if (inboxReady && (v.t || 0) > (prev || 0)) maybePopup(v);
      const row = document.createElement("div"); row.className = "pm-row";
      row.innerHTML = `<span><b>${esc(v.u)}</b> — ${esc(v.last || "")}</span>` + (v.unread ? `<span class="pm-badge">${parseInt(v.unread, 10) || 0}</span>` : "");
      row.onclick = () => openPmDialog(v.u);
      list.appendChild(row);
    });
    inboxReady = true;
  }));
}
function infoPopup(title, html){ $("sentTitle").textContent = title; $("sentBody").innerHTML = html; $("sentModal").hidden = false; }
function addContact(name){
  set(ref(db, "avacsbd/contacts/" + keyOf(me.username) + "/" + keyOf(name)), { u: name, t: Date.now() });
  infoPopup("Contact added", "\u2705 \u201C " + esc(name) + " \u201D<br>added to your Contacts book successfully");
}
async function removeContact(name){
  await remove(ref(db, "avacsbd/contacts/" + keyOf(me.username) + "/" + keyOf(name)));
  cbRows = cbRows.filter(r => r.u !== name);
  if (!cbRows.length) $("cbList").innerHTML = "<div class='rs-note' style='padding:10px 14px'>You have not added any contacts yet.<br>Open a user's profile and tap \u2795 Contact to add.</div>";
  else { cbSel = Math.min(cbSel, cbRows.length - 1); renderContactsBook(); }
  infoPopup("Contact removed", "\uD83D\uDDD1\uFE0F \u201C " + esc(name) + " \u201D<br>removed from your Contacts book");
}
function loadContacts(){
  listenGlobal(onValue(ref(db, "avacsbd/contacts/" + keyOf(me.username)), (s) => {
    const box = $("contactsBox"), list = $("contactsList");
    if (!s.exists()){ box.hidden = true; return; }
    box.hidden = false; list.innerHTML = "";
    Object.values(s.val()).forEach(v => {
      const row = document.createElement("div"); row.className = "pm-row";
      row.innerHTML = `<span>👤 <b>${esc(v.u)}</b></span><span class="pm-badge" style="background:#2f7fe0">✉️ Chat</span>`;
      row.onclick = () => openPmDialog(v.u);
      list.appendChild(row);
    });
  }));
}

// ---------- Midnight cleanup: at 12:00 AM the open chat refreshes so yesterday's messages vanish ----------
(function scheduleMidnight(){
  const now = new Date(); const mid = new Date(now); mid.setHours(24, 0, 0, 0);
  setTimeout(() => {
    if (chatMode){
      if (chatMode.type === "room") openRoom({ id: chatMode.id, name: chatMode.name });
    }
    scheduleMidnight();
  }, mid - now + 600);
})();

// ---------- Auto-refresh: everything stays dynamic, no manual reload ----------
setInterval(() => { if (me) loadRooms(); }, 30000);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return;
  loadNews();
  if (me) loadRooms();
});
window.addEventListener("online", () => { loadNews(); if (me) loadRooms(); });

// ---------- Room settings: background + room admins ----------
let lastMembers = [];
let roomSettings = {};
const SUPER_ADMIN = "administrator";
const isSuper = () => !!me && me.username.toLowerCase() === SUPER_ADMIN;
const roomAdminName = (rs) => { rs = rs || roomSettings; if (rs.admin && rs.admin.u) return rs.admin.u; if (rs.admins){ const v = Object.values(rs.admins); if (v.length) return v[0].u; } return ""; };
const isRoomAdmin = () => isSuper() || (!!me && roomAdminName() === me.username);
const isModerator = () => !!(roomSettings.moderators && me && roomSettings.moderators[keyOf(me.username)]);
const canModerate = () => isSuper() || isRoomAdmin() || isModerator();
function rsRef(){ return ref(db, "avacsbd/roomsettings/" + chatMode.id); }
function applyRoomBg(){
  const box = $("messages");
  const bgImg = safePhoto(roomSettings.img);
  if (bgImg){
    box.style.backgroundImage = 'url("' + bgImg + '")';
    box.style.backgroundSize = "cover";
    box.style.backgroundPosition = "center";
    box.style.backgroundColor = "";
  } else {
    box.style.backgroundImage = "";
    box.style.backgroundColor = roomSettings.bg ? cssColor(roomSettings.bg, "") : "";
  }
}
function openRoomSettings(){ renderRoomSettings(); $("roomSettingsModal").hidden = false; }
$("rsClose").onclick = () => { $("roomSettingsModal").hidden = true; };
function renderRoomSettings(){
  const body = $("rsBody");
  const admin = isRoomAdmin();
  let h = `<div class="rs-note">Room: <b>${esc(chatMode.name)}</b>${isSuper() ? " · You are the main admin 👑" : admin ? " · You are a room admin" : ""}</div>`;
  if (admin){
    h += `<div class="rs-sec"><h4>🎨 Chat background colour</h4>
      <div id="rsBoard">${rgbBoardHTML(roomSettings.bg || "#bcc9c0")}</div>
      <div class="rs-row">
      <button class="mini-btn blue" id="rsApplyColor">Apply colour</button>
      <button class="mini-btn" id="rsResetBg">Reset background</button></div>
      <div class="rs-note">Everyone in this room will see it.</div></div>
      <div class="rs-sec"><h4>🖼️ Background picture</h4>
      <div class="rs-row"><button class="mini-btn blue" id="rsUpload">Upload picture</button>
      ${roomSettings.img ? '<button class="mini-btn" id="rsRemoveImg">Remove picture</button>' : ""}</div>
      <div class="rs-note">A picture covers the colour. Pick a light picture so text stays readable.</div></div>`;
  } else {
    h += `<div class="rs-note" style="margin-top:10px">Only room admins can change the background colour and picture of this room.</div>`;
  }
  if (isSuper()){
    const curAdmin = roomAdminName();
    h += `<div class="rs-sec"><h4>👑 Room admin (only one)</h4>`;
    if (curAdmin) h += `<div class="rs-admin-row"><span>👑 ${esc(curAdmin)}</span><button class="mini-btn" data-unadmin="${esc(curAdmin)}">Remove</button></div>`;
    else h += `<div class="rs-note">No room admin yet.</div>`;
    h += `<h4 style="margin-top:10px">➕ Make admin (people in this room)</h4><div class="rs-note">Making a new admin replaces the old one.</div>`;
    const candidates = lastMembers.filter(m => m.u !== me.username && m.u !== curAdmin);
    if (candidates.length) candidates.forEach(c => { h += `<div class="rs-admin-row"><span>${esc(c.icon || "")} ${esc(c.u)}</span><button class="mini-btn blue" data-mkadmin="${esc(c.u)}">Make admin</button></div>`; });
    else h += `<div class="rs-note">Nobody else is in this room right now.</div>`;
    h += `</div>`;
  }
  if (isSuper() || admin){
    const mods = roomSettings.moderators ? Object.values(roomSettings.moderators) : [];
    h += `<div class="rs-sec"><h4>\uD83D\uDEE1\uFE0F Moderators</h4>`;
    if (mods.length) mods.forEach(m2 => { h += `<div class="rs-admin-row"><span>\uD83D\uDEE1\uFE0F ${esc(m2.u)}</span><button class="mini-btn" data-unmod="${esc(m2.u)}">Remove</button></div>`; });
    else h += `<div class="rs-note">No moderators yet.</div>`;
    h += `<h4 style="margin-top:10px">➕ Make moderator (people in this room)</h4><div class="rs-note">Moderators can only use Read only / Read-write and Antiflood.</div>`;
    const mcand = lastMembers.filter(m => m.u !== me.username && m.u !== roomAdminName() && !(roomSettings.moderators && roomSettings.moderators[keyOf(m.u)]));
    if (mcand.length) mcand.forEach(c => { h += `<div class="rs-admin-row"><span>${esc(c.icon || "")} ${esc(c.u)}</span><button class="mini-btn blue" data-mkmod="${esc(c.u)}">Make moderator</button></div>`; });
    else h += `<div class="rs-note">Nobody else is in this room right now.</div>`;
    h += `</div>`;
  }
  body.innerHTML = h;
  if (admin){
    let rsColorVal = roomSettings.bg || "#bcc9c0";
    wireRgbBoard($("rsBoard"), (hex) => { rsColorVal = hex; });
    $("rsApplyColor").onclick = () => { update(rsRef(), { bg: rsColorVal, img: null }); toast("Background colour updated 🎨"); };
    $("rsResetBg").onclick = () => { update(rsRef(), { bg: null, img: null }); toast("Background reset"); };
    $("rsUpload").onclick = () => $("rsFile").click();
    const rm = $("rsRemoveImg"); if (rm) rm.onclick = () => { update(rsRef(), { img: null }); toast("Picture removed"); };
  }
  if (isSuper()){
    body.querySelectorAll("[data-mkadmin]").forEach(b => b.onclick = () => {
      const u = b.getAttribute("data-mkadmin");
      update(rsRef(), { admin: { u }, admins: null });
      toast(u + " is now the room admin 👑");
    });
    body.querySelectorAll("[data-unadmin]").forEach(b => b.onclick = () => {
      const u = b.getAttribute("data-unadmin");
      update(rsRef(), { admin: null, admins: null });
      toast(u + " removed as room admin");
    });
  }
  if (isSuper() || isRoomAdmin()){
    body.querySelectorAll("[data-mkmod]").forEach(b => b.onclick = () => {
      const u = b.getAttribute("data-mkmod");
      set(ref(db, "avacsbd/roomsettings/" + chatMode.id + "/moderators/" + keyOf(u)), { u });
      toast("\uD83D\uDEE1\uFE0F " + u + " is now a moderator in this room");
    });
    body.querySelectorAll("[data-unmod]").forEach(b => b.onclick = () => {
      const u = b.getAttribute("data-unmod");
      remove(ref(db, "avacsbd/roomsettings/" + chatMode.id + "/moderators/" + keyOf(u)));
      toast("\uD83D\uDEE1\uFE0F " + u + " is no longer a moderator");
    });
  }
}
$("rsFile").addEventListener("change", () => {
  const f = $("rsFile").files[0]; if (!f) return;
  const img = new Image();
  img.onload = () => {
    const max = 900, sc = Math.min(1, max / Math.max(img.width, img.height));
    const cv = document.createElement("canvas");
    cv.width = Math.round(img.width * sc); cv.height = Math.round(img.height * sc);
    cv.getContext("2d").drawImage(img, 0, 0, cv.width, cv.height);
    const url = cv.toDataURL("image/jpeg", 0.72);
    URL.revokeObjectURL(img.src);
    if (url.length > 450000){ toast("Picture is too big — pick a smaller one"); return; }
    update(rsRef(), { img: url });
    toast("Background picture set 🖼️");
  };
  img.src = URL.createObjectURL(f);
  $("rsFile").value = "";
});

// ---------- Registration emoji picker ----------
// Keyboard access: selectable rows are focusable and Enter/Space activates them.
(function(){
  const SEL = ".rrow, .comm-item, .set-row, .cb-row, .pml-row, .list-row, .room-row, .pm-row, .mk-row";
  document.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target && e.target.matches && e.target.matches(SEL)){ e.preventDefault(); e.target.click(); }
  });
  const mark = (root) => { if (!root || root.nodeType !== 1) return; if (root.matches && root.matches(SEL)) root.tabIndex = 0; if (root.querySelectorAll) root.querySelectorAll(SEL).forEach(el => { el.tabIndex = 0; }); };
  new MutationObserver((muts) => { muts.forEach(mt => mt.addedNodes.forEach(mark)); }).observe(document.body, { childList: true, subtree: true });
})();
