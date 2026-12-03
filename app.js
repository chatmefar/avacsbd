// ============================================================
// AVACSBD — AVACS-style chat rooms
// Accounts/profiles/rooms: Google Sheet via Apps Script.
// Live chat transport: Firebase Realtime Database (fast).
// ============================================================
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, signInAnonymously } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { getDatabase, ref, set, get, push, remove, onValue, onChildAdded, onDisconnect, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

const $ = (id) => document.getElementById(id);
const BACKEND = window.AVACS_BACKEND_URL;
const COLORS = ["#1663c7", "#e0342b", "#177245", "#a259d9", "#f08c00", "#e0218a", "#00838f", "#5d4037"];
const DEFAULT_ROOMS = [
  { id: "bangladesh", name: "🇧🇩 Bangladesh", topic: "Bangladeshi adda — sobai welcome" },
  { id: "general", name: "🌍 General Chat", topic: "Talk about anything" },
  { id: "friendship", name: "❤️ Friendship", topic: "Make new friends" },
  { id: "music", name: "🎵 Music Adda", topic: "Songs, lyrics and favourites" },
  { id: "fun", name: "😂 Fun Zone", topic: "Jokes and fun" }
];

let me = null;            // {username, color, gender, country, about}
let token = null;
let selColor = COLORS[0], selGender = "Male";
let chatMode = null;      // {type:"room", id, name} | {type:"pm", key, other, otherKey}
let listeners = [];
let customRooms = [];

const keyOf = (name) => name.toLowerCase().replace(/[.#$\[\]\/]/g, "_");
function toast(msg){ const t = $("toast"); t.textContent = msg; t.hidden = false; setTimeout(() => t.hidden = true, 2600); }
function show(view){ ["login","rooms","chat"].forEach(v => $("view-" + v).hidden = v !== view); document.body.classList.toggle("in-chat", view === "chat"); }
function listen(u){ listeners.push(u); return u; }
function clearListeners(){ listeners.forEach(u => { try{ u(); }catch(e){} }); listeners = []; }

// ---------- JSONP call to the Sheet backend ----------
function api(params){
  return new Promise((resolve, reject) => {
    const cb = "avcb_" + Math.random().toString(36).slice(2);
    const qs = Object.entries({ ...params, callback: cb }).map(([k, v]) => k + "=" + encodeURIComponent(v ?? "")).join("&");
    const s = document.createElement("script");
    window[cb] = (data) => { delete window[cb]; s.remove(); resolve(data); };
    s.onerror = () => { delete window[cb]; s.remove(); reject(new Error("Network error")); };
    s.src = BACKEND + "?" + qs;
    document.body.appendChild(s);
  });
}

// ---------- Firebase ----------
const fb = initializeApp(window.AVACS_FIREBASE_CONFIG);
const auth = getAuth(fb);
const db = getDatabase(fb);

// ---------- Login / register UI ----------
COLORS.forEach((c, i) => {
  const d = document.createElement("button");
  d.className = "color-dot" + (i === 0 ? " sel" : ""); d.style.background = c; d.type = "button";
  d.onclick = () => { selColor = c; document.querySelectorAll(".color-dot").forEach(x => x.classList.remove("sel")); d.classList.add("sel"); };
  $("colorRow").appendChild(d);
});
document.querySelectorAll(".gbtn").forEach(b => b.onclick = () => { selGender = b.dataset.g; document.querySelectorAll(".gbtn").forEach(x => x.classList.remove("sel")); b.classList.add("sel"); });
$("tabLogin").onclick = () => { $("tabLogin").classList.add("sel"); $("tabRegister").classList.remove("sel"); $("formLogin").hidden = false; $("formRegister").hidden = true; };
$("tabRegister").onclick = () => { $("tabRegister").classList.add("sel"); $("tabLogin").classList.remove("sel"); $("formRegister").hidden = false; $("formLogin").hidden = true; };

$("btnRegister").onclick = async () => {
  const user = $("regUser").value.trim(), pass = $("regPass").value;
  if (!user || !pass) return toast("Username and password needed");
  const icon = [...$("regIcon").value.trim()].slice(0, 2).join("");
  const r = await api({ action: "register", user, pass, color: selColor, gender: selGender, country: $("regCountry").value.trim(), about: $("regAbout").value.trim(), icon }).catch(() => null);
  if (!r) return toast("Server problem — try again");
  if (!r.ok) return toast(r.error);
  startSession(r.profile, r.token);
  toast("Account created — welcome, " + r.profile.username + "! 🎉");
};
$("btnLogin").onclick = async () => {
  const user = $("loginUser").value.trim(), pass = $("loginPass").value;
  if (!user || !pass) return toast("Username and password needed");
  const r = await api({ action: "login", user, pass }).catch(() => null);
  if (!r) return toast("Server problem — try again");
  if (!r.ok) return toast(r.error);
  startSession(r.profile, r.token);
  toast("Welcome back, " + r.profile.username + "! 👋");
};
$("btnLogout").onclick = () => { localStorage.removeItem("avacsbd_session"); location.reload(); };

async function startSession(profile, tok){
  me = profile; token = tok;
  localStorage.setItem("avacsbd_session", JSON.stringify({ username: profile.username, token: tok }));
  await signInAnonymously(auth).catch(() => {});
  const myKey = keyOf(me.username);
  const pres = ref(db, "avacsbd/presence/" + myKey);
  set(pres, { u: me.username, t: serverTimestamp() });
  set(ref(db, "avacsbd/profiles/" + myKey), { u: me.username, color: me.color || "", icon: me.icon || "", gender: me.gender || "", country: me.country || "", about: me.about || "" });
  onDisconnect(pres).remove();
  $("meNick").textContent = me.username;
  $("meNick").style.color = me.color;
  renderProfile();
  loadRooms();
  loadInbox();
  loadContacts();
  show("rooms");
  openRoom(DEFAULT_ROOMS[0]);
}

// restore session
(async () => {
  const saved = JSON.parse(localStorage.getItem("avacsbd_session") || "null");
  if (saved && BACKEND.indexOf("http") === 0){
    const r = await api({ action: "checksession", user: saved.username, token: saved.token }).catch(() => null);
    if (r && r.ok) startSession(r.profile, saved.token);
  }
})();

// ---------- News banner ----------
async function loadNews(){
  if (BACKEND.indexOf("http") !== 0) return;
  const r = await api({ action: "news" }).catch(() => null);
  if (r && r.ok && r.news){ $("newsText").textContent = r.news; $("newsBanner").hidden = false; }
  else $("newsBanner").hidden = true;
}
loadNews();
setInterval(loadNews, 60000);

// online counter (public)
onValue(ref(db, "avacsbd/presence"), (s) => { $("onlineCount").textContent = s.exists() ? Object.keys(s.val()).length : 0; });

// ---------- Profile ----------
function renderProfile(){
  $("profileBox").innerHTML =
    `<div class="prow"><span>Username</span><b>${esc(me.username)}</b></div>` +
    `<div class="prow"><span>Gender</span><span>${esc(me.gender || "")}</span></div>` +
    `<div class="prow"><span>Country</span><span>${esc(me.country || "—")}</span></div>` +
    `<div class="prow"><span>About</span><span>${esc(me.about || "—")}</span></div>` +
    `<div class="prow"><span>Nick colour</span><span style="color:${me.color};font-weight:800">■ ${esc(me.color)}</span></div>` +
    `<p style="margin-top:8px;font-size:12.5px;color:#7a8ea6">Your info is saved in your AVACSBD account — it stays even after you log out and come back.</p>`;
}
$("btnProfile").onclick = () => { $("profileBox").hidden = !$("profileBox").hidden; };

// ---------- Rooms ----------
async function loadRooms(){
  const r = await api({ action: "rooms" }).catch(() => null);
  customRooms = r && r.ok ? r.rooms : [];
  renderRooms();
}
const roomCountWatched = {};
function renderRooms(){
  const list = $("roomList"); list.innerHTML = "";
  [...DEFAULT_ROOMS, ...customRooms].forEach(room => {
    const row = document.createElement("div"); row.className = "room-row";
    row.innerHTML = `<div><div class="room-name">${esc(room.name)}</div><div class="room-topic">${esc(room.topic || "")}</div></div><div class="room-count" id="rc-${room.id}">…</div>`;
    row.onclick = () => openRoom(room);
    list.appendChild(row);
    if (!roomCountWatched[room.id]){
      roomCountWatched[room.id] = true;
      onValue(ref(db, "avacsbd/members/" + room.id), (s) => {
        const el = $("rc-" + room.id); if (el) el.textContent = "👥 " + (s.exists() ? Object.keys(s.val()).length : 0);
      });
    }
  });
}
$("btnCreateRoom").onclick = () => $("roomModal").hidden = false;
$("btnRoomCancel").onclick = () => $("roomModal").hidden = true;
$("btnRoomCreate").onclick = async () => {
  const name = $("newRoomName").value.trim(); if (!name) return toast("Room name needed");
  const r = await api({ action: "createroom", user: me.username, token, name, topic: $("newRoomTopic").value.trim() }).catch(() => null);
  if (!r || !r.ok) return toast(r ? r.error : "Server problem");
  $("roomModal").hidden = true;
  customRooms.push(r.room); renderRooms();
  openRoom(r.room);
  toast("Room created! 🎉");
};

// ---------- Chat (room + PM share this view) ----------
function esc(t){ const d = document.createElement("div"); d.textContent = t ?? ""; return d.innerHTML; }
function todayStart(){ const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime(); }
function freshMsg(s){ const m = s.val(); if (!m) return null; if (m.t && m.t < todayStart()){ remove(s.ref); return null; } return m; }
function sysMsg(text){ const d = document.createElement("div"); d.className = "msg sys"; d.textContent = text; $("messages").appendChild(d); $("messages").scrollTop = $("messages").scrollHeight; }
const NICK_ICONS = ["⭐", "😊", "👑", "🌹", "💎", "🔥", "🎵", "⚡", "🦋", "🍀"];
function nickIcon(name){ let h = 0; for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0; return NICK_ICONS[h % NICK_ICONS.length]; }
function addMsg(m){
  const box = $("messages");
  const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 180;
  const own = me && m.u === me.username;
  const d = document.createElement("div"); d.className = "msg";
  const col = m.color || "#1663c7";
  const time = m.t ? new Date(m.t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
  d.innerHTML = `${esc(m.icon || nickIcon(m.u))} <span class="nick" style="color:${col}">${esc(m.u)}</span> <span style="color:${col}">${esc(m.text)}</span><span class="time">${time}</span>`;
  d.querySelector(".nick").onclick = () => { if (m.u !== me.username) openPM(m.u); };
  box.appendChild(d);
  if (own || nearBottom){ box.scrollTop = box.scrollHeight; requestAnimationFrame(() => { box.scrollTop = box.scrollHeight; }); }
}
let chatPushed = false;
function pushChatState(){ if (!chatPushed){ history.pushState({ av: "chat" }, ""); chatPushed = true; } }
window.addEventListener("popstate", () => { chatPushed = false; if (chatMode){ leaveChat(); show("rooms"); } });
function openRoom(room){
  leaveChat();
  chatMode = { type: "room", id: room.id, name: room.name };
  $("chatTitle").textContent = room.name;
  $("messages").innerHTML = "";
  show("chat");
  const myKey = keyOf(me.username);
  const seat = ref(db, "avacsbd/members/" + room.id + "/" + myKey);
  set(seat, { u: me.username, color: me.color, icon: me.icon || "", gender: me.gender || "", country: me.country || "", about: me.about || "", t: Date.now() });
  onDisconnect(seat).remove();
  let prevMembers = null;
  listen(onValue(ref(db, "avacsbd/members/" + room.id), (s) => {
    const members = s.exists() ? Object.values(s.val()) : [];
    $("roomCount").textContent = members.length;
    renderUsers(members);
    const nowNames = new Set(members.map(x => x.u));
    if (prevMembers){
      nowNames.forEach(u => { if (!prevMembers.has(u) && u !== me.username) sysMsg(u + " [joined room]"); });
      prevMembers.forEach(u => { if (!nowNames.has(u) && u !== me.username) sysMsg(u + " [left room]"); });
    }
    prevMembers = nowNames;
  }));
  listen(onChildAdded(ref(db, "avacsbd/chat/" + room.id), (s) => { const m = freshMsg(s); if (m) addMsg(m); }));
  pushChatState();
  sysMsg("You joined " + room.name + " 👋");
}
function renderUsers(members){
  const p = $("usersPanel"); p.innerHTML = "";
  const head = document.createElement("div"); head.className = "users-head";
  head.innerHTML = `<span>👥 Online in this room</span>`;
  const x = document.createElement("button"); x.className = "users-close"; x.textContent = "✕"; x.title = "Close";
  x.onclick = () => { p.hidden = true; };
  head.appendChild(x); p.appendChild(head);
  members.forEach(mb => {
    const row = document.createElement("div"); row.className = "user-row";
    if (mb.icon){ const ic = document.createElement("span"); ic.textContent = mb.icon + " "; row.appendChild(ic); }
    const nm = document.createElement("span");
    nm.style.cssText = `color:${mb.color || "#1663c7"};font-weight:700;cursor:pointer;text-decoration:underline dotted`;
    nm.textContent = mb.u; nm.title = "See profile";
    nm.onclick = () => showProfile(mb);
    row.appendChild(nm);
    if (mb.u !== me.username){
      const b = document.createElement("button"); b.className = "mini-btn blue"; b.textContent = "✉️ Private";
      b.onclick = () => openPM(mb.u);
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
async function showProfile(mb){
  let info = { ...mb };
  if (!info.gender && !info.country && !info.about){
    const s = await get(ref(db, "avacsbd/profiles/" + keyOf(mb.u))).catch(() => null);
    if (s && s.exists()) info = { ...s.val(), ...Object.fromEntries(Object.entries(info).filter(([, v]) => v)) };
  }
  profUser = info.u;
  const row = (k, v) => `<div class="prow"><span>${k}</span><b>${esc(v || "—")}</b></div>`;
  $("profBody").innerHTML =
    `<div class="prow"><span>Username</span><b style="color:${info.color || "#1663c7"}">${esc(info.u)}</b></div>` +
    row("Gender", info.gender) + row("Country", info.country) + row("About", info.about) +
    `<div class="prow"><span>Nick colour</span><b>■ ${esc(info.color || "")}</b></div>`;
  $("profMsg").style.display = info.u === me.username ? "none" : "";
  $("profAdd").style.display = info.u === me.username ? "none" : "";
  $("profileModal").hidden = false;
}
$("profClose").onclick = () => { $("profileModal").hidden = true; };
$("profMsg").onclick = () => { $("profileModal").hidden = true; $("usersPanel").hidden = true; if (profUser) openPM(profUser); };
$("profAdd").onclick = () => { if (profUser) addContact(profUser); };

$("btnUsers").onclick = () => { if (chatMode && chatMode.type === "room") $("usersPanel").hidden = !$("usersPanel").hidden; };

function pairKey(a, b){ return [keyOf(a), keyOf(b)].sort().join("__"); }
function openPM(otherName){
  leaveChat();
  const pk = pairKey(me.username, otherName);
  chatMode = { type: "pm", id: pk, name: "✉️ " + otherName, other: otherName };
  $("chatTitle").textContent = "✉️ Private: " + otherName;
  $("roomCount").textContent = "1";
  $("messages").innerHTML = "";
  show("chat");
  listen(onChildAdded(ref(db, "avacsbd/pm/" + pk), (s) => { const m = freshMsg(s); if (m) addMsg(m); }));
  pushChatState();
  set(ref(db, "avacsbd/inbox/" + keyOf(me.username) + "/" + keyOf(otherName) + "/unread"), 0);
  sysMsg("Private chat with " + otherName + " 🔒");
}
function leaveChat(){
  clearListeners();
  if (chatMode && chatMode.type === "room" && me) remove(ref(db, "avacsbd/members/" + chatMode.id + "/" + keyOf(me.username)));
  chatMode = null;
  $("usersPanel").hidden = true;
}
$("btnBack").onclick = () => { if (chatPushed) history.back(); else { leaveChat(); show("rooms"); } };
$("tbRooms").onclick = () => $("btnBack").click();
$("tbContacts").onclick = () => { if (chatPushed) history.back(); else { leaveChat(); show("rooms"); } setTimeout(() => { const b = $("contactsBox"); if (b && !b.hidden) b.scrollIntoView({ behavior: "smooth" }); }, 350); };
$("tbProfile").onclick = () => { if (chatPushed) history.back(); else { leaveChat(); show("rooms"); } setTimeout(() => { $("profileBox").hidden = false; $("profileBox").scrollIntoView({ behavior: "smooth" }); }, 350); };

$("btnSend").onclick = send;
$("btnSend").addEventListener("pointerdown", (e) => e.preventDefault());
$("msgInput").addEventListener("keydown", (e) => { if (e.key === "Enter") send(); });
function send(){
  const text = $("msgInput").value.trim();
  if (!text || !chatMode) return;
  $("msgInput").value = "";
  $("msgInput").focus();
  const m = { u: me.username, color: me.color, icon: me.icon || "", text, t: Date.now() };
  if (chatMode.type === "room"){
    push(ref(db, "avacsbd/chat/" + chatMode.id), m);
  } else {
    push(ref(db, "avacsbd/pm/" + chatMode.id), m);
    const otherKey = keyOf(chatMode.other);
    set(ref(db, "avacsbd/inbox/" + otherKey + "/" + keyOf(me.username)), { u: me.username, last: text.slice(0, 60), t: Date.now() });
    get(ref(db, "avacsbd/inbox/" + otherKey + "/" + keyOf(me.username) + "/unread")).then(s => set(ref(db, "avacsbd/inbox/" + otherKey + "/" + keyOf(me.username) + "/unread"), (s.val() || 0) + 1));
  }
}

// ---------- Inbox + contacts ----------
const seenInbox = {}; let inboxReady = false;
let popupFrom = null, popupTimer = null;
function maybePopup(v){
  if (chatMode && chatMode.type === "pm" && chatMode.other === v.u) return;
  popupFrom = v.u;
  $("pmPopupFrom").innerHTML = `✉️ New message from <span style="color:#1663c7">${esc(v.u)}</span>`;
  $("pmPopupText").textContent = v.last || "";
  $("pmPopup").hidden = false;
  clearTimeout(popupTimer);
  popupTimer = setTimeout(() => { $("pmPopup").hidden = true; }, 9000);
}
$("pmPopupClose").onclick = () => { $("pmPopup").hidden = true; };
$("pmPopupReply").onclick = () => { $("pmPopup").hidden = true; if (popupFrom) openPM(popupFrom); };
$("pmPopupProfile").onclick = () => { $("pmPopup").hidden = true; if (popupFrom) showProfile({ u: popupFrom }); };

function loadInbox(){
  onValue(ref(db, "avacsbd/inbox/" + keyOf(me.username)), (s) => {
    const box = $("pmInboxBox"), list = $("pmInboxList");
    if (!s.exists()){ box.hidden = true; inboxReady = true; return; }
    box.hidden = false; list.innerHTML = "";
    Object.entries(s.val()).sort((a, b) => (b[1].t || 0) - (a[1].t || 0)).forEach(([k, v]) => {
      const prev = seenInbox[k];
      seenInbox[k] = v.t || 0;
      if (inboxReady && prev !== undefined && (v.t || 0) > prev) maybePopup(v);
      const row = document.createElement("div"); row.className = "pm-row";
      row.innerHTML = `<span><b>${esc(v.u)}</b> — ${esc(v.last || "")}</span>` + (v.unread ? `<span class="pm-badge">${v.unread}</span>` : "");
      row.onclick = () => openPM(v.u);
      list.appendChild(row);
    });
    inboxReady = true;
  });
}
function addContact(name){
  set(ref(db, "avacsbd/contacts/" + keyOf(me.username) + "/" + keyOf(name)), { u: name, t: Date.now() });
  toast(name + " added to your contacts 📇");
}
function loadContacts(){
  onValue(ref(db, "avacsbd/contacts/" + keyOf(me.username)), (s) => {
    const box = $("contactsBox"), list = $("contactsList");
    if (!s.exists()){ box.hidden = true; return; }
    box.hidden = false; list.innerHTML = "";
    Object.values(s.val()).forEach(v => {
      const row = document.createElement("div"); row.className = "pm-row";
      row.innerHTML = `<span>👤 <b>${esc(v.u)}</b></span><span class="pm-badge" style="background:#2f7fe0">✉️ Chat</span>`;
      row.onclick = () => openPM(v.u);
      list.appendChild(row);
    });
  });
}

// ---------- Midnight cleanup: at 12:00 AM the open chat refreshes so yesterday's messages vanish ----------
(function scheduleMidnight(){
  const now = new Date(); const mid = new Date(now); mid.setHours(24, 0, 0, 0);
  setTimeout(() => {
    if (chatMode){
      if (chatMode.type === "room") openRoom({ id: chatMode.id, name: chatMode.name });
      else if (chatMode.other) openPM(chatMode.other);
    }
    scheduleMidnight();
  }, mid - now + 600);
})();

// ---------- Auto-refresh: everything stays dynamic, no manual reload ----------
setInterval(() => { if (me) loadRooms(); }, 30000);
let hiddenAt = 0;
document.addEventListener("visibilitychange", () => {
  if (document.hidden){ hiddenAt = Date.now(); return; }
  loadNews();
  if (me) loadRooms();
  if (hiddenAt && Date.now() - hiddenAt > 5 * 60 * 1000) location.reload();
});
window.addEventListener("online", () => { loadNews(); if (me) loadRooms(); });
