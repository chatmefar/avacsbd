// ============================================================
// AVACSBD Backend — Google Apps Script
// Sheet "AVACSBD Data":
//   Users tab: A Username | B PassHash | C Color | D Gender |
//              E Country | F About | G Created | H LastLogin | I Token | J Icon | K PinHash |
//              L Email | M ResetHash | N ResetExpiry
//   Rooms tab: A RoomId | B Name | C Topic | D Owner | E Created
// All calls are GET with ?callback= for JSONP.
// ============================================================
function sheet_(name) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(name);
  if (!sh) { sh = ss.insertSheet(name); }
  return sh;
}
function sha256hex_(str) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, str);
  var out = "";
  for (var i = 0; i < bytes.length; i++) {
    var b = (bytes[i] + 256) % 256;
    out += (b < 16 ? "0" : "") + b.toString(16);
  }
  return out;
}
function hash_(pass, userLower) { return sha256hex_(pass + "|" + userLower); } // legacy v1 — verify only
function hashV2_(pass) {
  var salt = Utilities.getUuid().replace(/-/g, "").slice(0, 16);
  var h = sha256hex_(salt + "|" + pass);
  for (var i = 0; i < 999; i++) h = sha256hex_(h + "|" + salt);
  return "v2$" + salt + "$" + h;
}
function verifyHash_(stored, pass, userLower) {
  stored = String(stored || "");
  if (stored.indexOf("v2$") === 0) {
    var parts = stored.split("$");
    if (parts.length !== 3) return false;
    var h = sha256hex_(parts[1] + "|" + pass);
    for (var i = 0; i < 999; i++) h = sha256hex_(h + "|" + parts[1]);
    return ("v2$" + parts[1] + "$" + h) === stored;
  }
  return stored !== "" && stored === hash_(pass, userLower);
}
function sessionOk_(row, token) { return !!row[8] && !!token && row[8] === token; }
// Brute-force guards (script cache, 10-minute window)
function failCount_(key) { return Number(CacheService.getScriptCache().get("fail_" + key) || 0); }
function bumpFail_(key) { var c = CacheService.getScriptCache(); var n = Number(c.get("fail_" + key) || 0) + 1; c.put("fail_" + key, String(n), 600); return n; }
function clearFail_(key) { CacheService.getScriptCache().remove("fail_" + key); }
function normName_(s) { return String(s || "").toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim(); }
function findUser_(users, userLower) {
  for (var r = 1; r < users.length; r++) {
    if (String(users[r][0]).toLowerCase() === userLower) return r; // row index in array
  }
  return -1;
}
function profileOf_(row, id) {
  return { username: row[0], color: row[2], gender: row[3], country: row[4], about: row[5], created: row[6], icon: row[9] || "", email: row[11] || "", id: id || 0, city: row[14] || "", fam: row[15] || "", sib: (row[16] === undefined || row[16] === null) ? "" : row[16] };
}
function doGet(e) {
  var p = e.parameter || {};
  var action = p.action || "";
  var out = { ok: false, error: "unknown action" };
  try {
    var ush = sheet_("Users");
    var NEEDS_USERS = { register: 1, login: 1, checksession: 1, updateprofile: 1, setpin: 1, changepass: 1, sendreset: 1, resetpass: 1, createroom: 1, deleteroom: 1 };
    var users = [];
    if (NEEDS_USERS[action]) {
      users = ush.getDataRange().getValues();
      if (users.length === 0) { ush.appendRow(["Username","PassHash","Color","Gender","Country","About","Created","LastLogin","Token","Icon","PinHash","Email","ResetHash","ResetExpiry","City","FamStatus","Siblings"]); users = ush.getDataRange().getValues(); }
    }
    var rsh = sheet_("Rooms");
    if (rsh.getLastRow() === 0) rsh.appendRow(["RoomId","Name","Topic","Owner","Created"]);

    if (action === "register") {
      var user = String(p.user || "").trim();
      var ul = user.toLowerCase();
      if (!/^[a-zA-Z0-9_]{3,20}$/.test(user)) out = { ok: false, error: "Username: 3-20 letters/numbers/_ only" };
      else if (String(p.pass || "").length < 6) out = { ok: false, error: "Password must be at least 6 characters" };
      else if (findUser_(users, ul) >= 0) out = { ok: false, error: "Username already taken" };
      else {
        var now = new Date();
        var token = Utilities.getUuid();
        var icon = String(p.icon || "").slice(0, 10);
        var pinHash = p.pin ? hashV2_(String(p.pin)) : "";
        var email = String(p.email || "").trim().toLowerCase();
        if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) out = { ok: false, error: "Gmail address looks wrong" };
        else {
          var lockR = LockService.getScriptLock(); lockR.waitLock(10000);
          try {
            var fresh = ush.getDataRange().getValues();
            if (findUser_(fresh, ul) >= 0) out = { ok: false, error: "Username already taken" };
            else {
              ush.appendRow([user, hashV2_(String(p.pass)), p.color || "#1663c7", p.gender || "Secret", p.country || "", p.about || "", now, now, token, icon, pinHash, email, "", "", "", "", ""]);
              out = { ok: true, token: token, profile: { username: user, color: p.color || "#1663c7", gender: p.gender || "Secret", country: p.country || "", about: p.about || "", icon: icon, email: email, id: fresh.length } };
            }
          } finally { lockR.releaseLock(); }
        }
      }
    }
    else if (action === "login") {
      var ul2 = String(p.user || "").trim().toLowerCase();
      var idx = findUser_(users, ul2);
      if (idx < 0 && /^\d+$/.test(ul2)) { var byId = parseInt(ul2, 10); if (byId >= 1 && byId < users.length && String(users[byId][0] || "").trim() !== "") idx = byId; }
      if (idx < 0) { bumpFail_("login_" + ul2); out = { ok: false, error: "User not found" }; }
      else {
        var fkey = "login_" + String(users[idx][0]).toLowerCase();
        if (failCount_(fkey) >= 10) out = { ok: false, error: "Too many wrong tries — wait 10 minutes and try again" };
        else if (!verifyHash_(users[idx][1], String(p.pass || ""), String(users[idx][0]).toLowerCase())) { bumpFail_(fkey); out = { ok: false, error: "Wrong password" }; }
        else {
          clearFail_(fkey);
          if (String(users[idx][1]).indexOf("v2$") !== 0) ush.getRange(idx + 1, 2).setValue(hashV2_(String(p.pass || ""))); // migrate to v2
          var token2 = users[idx][8] || Utilities.getUuid();
          ush.getRange(idx + 1, 8).setValue(new Date());
          if (!users[idx][8]) ush.getRange(idx + 1, 9).setValue(token2);
          out = { ok: true, token: token2, profile: profileOf_(users[idx], idx) };
        }
      }
    }
    else if (action === "checksession") {
      var ul3 = String(p.user || "").trim().toLowerCase();
      var idx3 = findUser_(users, ul3);
      if (idx3 >= 0 && users[idx3][8] && users[idx3][8] === p.token) {
        ush.getRange(idx3 + 1, 8).setValue(new Date());
        out = { ok: true, profile: profileOf_(users[idx3], idx3) };
      } else out = { ok: false, error: "Session expired" };
    }
    else if (action === "updateprofile") {
      var ul4 = String(p.user || "").trim().toLowerCase();
      var idx4 = findUser_(users, ul4);
      if (idx4 < 0 || !sessionOk_(users[idx4], p.token)) out = { ok: false, error: "Session expired" };
      else if (p.email !== undefined && String(p.email).trim() !== "" && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(p.email).trim())) out = { ok: false, error: "Gmail address looks wrong" };
      else {
        if (p.color) ush.getRange(idx4 + 1, 3).setValue(String(p.color).slice(0, 30));
        if (p.gender !== undefined) ush.getRange(idx4 + 1, 4).setValue(String(p.gender).slice(0, 20));
        if (p.country !== undefined) ush.getRange(idx4 + 1, 5).setValue(String(p.country).slice(0, 60));
        if (p.about !== undefined) ush.getRange(idx4 + 1, 6).setValue(String(p.about).slice(0, 300));
        if (p.icon !== undefined) ush.getRange(idx4 + 1, 10).setValue(String(p.icon).slice(0, 10));
        if (p.email !== undefined) ush.getRange(idx4 + 1, 12).setValue(String(p.email).trim().toLowerCase());
        if (p.city !== undefined) ush.getRange(idx4 + 1, 15).setValue(String(p.city).slice(0, 60));
        if (p.fam !== undefined) ush.getRange(idx4 + 1, 16).setValue(String(p.fam).slice(0, 30));
        if (p.sib !== undefined) ush.getRange(idx4 + 1, 17).setValue(String(p.sib).slice(0, 3));
        var row = ush.getRange(idx4 + 1, 1, 1, 17).getValues()[0];
        out = { ok: true, profile: profileOf_(row, idx4) };
      }
    }
    else if (action === "setpin") {
      var ul6 = String(p.user || "").trim().toLowerCase();
      var idx6 = findUser_(users, ul6);
      if (idx6 < 0 || !sessionOk_(users[idx6], p.token)) out = { ok: false, error: "Session expired" };
      else if (!/^\d{4,6}$/.test(String(p.pin || ""))) out = { ok: false, error: "PIN must be 4-6 digits" };
      else { ush.getRange(idx6 + 1, 11).setValue(hashV2_(String(p.pin))); out = { ok: true }; }
    }
    else if (action === "changepass") {
      var ul9 = String(p.user || "").trim().toLowerCase();
      var idx9 = findUser_(users, ul9);
      if (idx9 < 0 || !sessionOk_(users[idx9], p.token)) out = { ok: false, error: "Session expired" };
      else if (String(p.newpass || "").length < 6) out = { ok: false, error: "New password must be at least 6 characters" };
      else {
        var newTok9 = Utilities.getUuid();
        ush.getRange(idx9 + 1, 2).setValue(hashV2_(String(p.newpass)));
        ush.getRange(idx9 + 1, 9).setValue(newTok9);
        out = { ok: true, token: newTok9 };
      }
    }
    else if (action === "sendreset") {
      var ul8 = String(p.user || "").trim().toLowerCase();
      var idx8 = findUser_(users, ul8);
      if (idx8 < 0) out = { ok: false, error: "User not found" };
      else if (!users[idx8][11]) out = { ok: false, error: "No Gmail saved for this account — use your PIN or contact the admin" };
      else if (CacheService.getScriptCache().get("src_" + ul8)) out = { ok: false, error: "A code was just sent — wait a minute and try again" };
      else if (Number(CacheService.getScriptCache().get("src_all") || 0) >= 30) out = { ok: false, error: "Too many reset requests right now — try again later" };
      else {
        var scache = CacheService.getScriptCache();
        scache.put("src_" + ul8, "1", 60);
        scache.put("src_all", String(Number(scache.get("src_all") || 0) + 1), 3600);
        var digits = (Utilities.getUuid() + Utilities.getUuid()).replace(/[^0-9]/g, "");
        var code = String(100000 + (parseInt(digits.slice(0, 9), 10) % 900000));
        ush.getRange(idx8 + 1, 13).setValue(hashV2_(code));
        ush.getRange(idx8 + 1, 14).setValue(Date.now() + 10 * 60 * 1000);
        MailApp.sendEmail(users[idx8][11], "BD Live Chat password reset code", "Your BD Live Chat password reset code is: " + code + "\nIt works for 10 minutes. If you did not ask for this, ignore this email.", { name: "BD Live Chat" });
        var em = String(users[idx8][11]);
        out = { ok: true, hint: em.charAt(0) + "***@" + em.split("@")[1] };
      }
    }
    else if (action === "resetpass") {
      var ul7 = String(p.user || "").trim().toLowerCase();
      var idx7 = findUser_(users, ul7);
      if (idx7 < 0) out = { ok: false, error: "User not found" };
      else if (String(p.newpass || "").length < 6) out = { ok: false, error: "New password must be at least 6 characters" };
      else if (failCount_("reset_" + ul7) >= 5) out = { ok: false, error: "Too many wrong tries — send a new code and try again" };
      else if (p.code) {
        if (!users[idx7][12] || Number(users[idx7][13] || 0) < Date.now()) out = { ok: false, error: "Code expired — send a new code" };
        else if (!verifyHash_(users[idx7][12], String(p.code), ul7)) { if (bumpFail_("reset_" + ul7) >= 5) { ush.getRange(idx7 + 1, 13).setValue(""); ush.getRange(idx7 + 1, 14).setValue(""); } out = { ok: false, error: "Wrong code" }; }
        else {
          clearFail_("reset_" + ul7);
          ush.getRange(idx7 + 1, 2).setValue(hashV2_(String(p.newpass)));
          ush.getRange(idx7 + 1, 9).setValue(Utilities.getUuid());
          ush.getRange(idx7 + 1, 13).setValue("");
          ush.getRange(idx7 + 1, 14).setValue("");
          out = { ok: true };
        }
      }
      else if (!users[idx7][10]) out = { ok: false, error: "No recovery PIN set for this account — contact the admin" };
      else if (!verifyHash_(users[idx7][10], String(p.pin || ""), ul7)) { bumpFail_("reset_" + ul7); out = { ok: false, error: "Wrong recovery PIN" }; }
      else {
        clearFail_("reset_" + ul7);
        if (String(users[idx7][10]).indexOf("v2$") !== 0) ush.getRange(idx7 + 1, 11).setValue(hashV2_(String(p.pin || "")));
        ush.getRange(idx7 + 1, 2).setValue(hashV2_(String(p.newpass)));
        ush.getRange(idx7 + 1, 9).setValue(Utilities.getUuid());
        out = { ok: true };
      }
    }
    else if (action === "news") {
      var ssh = sheet_("Settings");
      var srows = ssh.getDataRange().getValues();
      var ntext = "";
      for (var si = 0; si < srows.length; si++) if (srows[si][0] === "news") ntext = srows[si][1];
      out = { ok: true, news: ntext };
    }
    else if (action === "setnews") {
      var newsPass = PropertiesService.getScriptProperties().getProperty("NEWS_ADMIN_PASS");
      if (!newsPass || p.pass !== newsPass) out = { ok: false, error: "Wrong admin password" };
      else {
        var ssh2 = sheet_("Settings");
        var srows2 = ssh2.getDataRange().getValues();
        var done = false;
        for (var sj = 0; sj < srows2.length; sj++) if (srows2[sj][0] === "news") { ssh2.getRange(sj + 1, 2).setValue(p.text || ""); done = true; }
        if (!done) ssh2.appendRow(["news", p.text || ""]);
        out = { ok: true };
      }
    }
    else if (action === "rooms") {
      var rows = rsh.getDataRange().getValues();
      var list = [];
      for (var i = 1; i < rows.length; i++) list.push({ id: rows[i][0], name: rows[i][1], topic: rows[i][2], owner: rows[i][3] });
      out = { ok: true, rooms: list };
    }
    else if (action === "createroom") {
      var ul5 = String(p.user || "").trim().toLowerCase();
      var idx5 = findUser_(users, ul5);
      if (idx5 < 0 || !sessionOk_(users[idx5], p.token)) out = { ok: false, error: "Session expired" };
      else if (!p.name) out = { ok: false, error: "Room name needed" };
      else {
        var lockC = LockService.getScriptLock(); lockC.waitLock(10000);
        try {
          var nameNorm = normName_(p.name);
          var dupRoom = ["bangladesh", "general chat", "friendship", "music adda", "fun zone"].indexOf(nameNorm) >= 0;
          var rr2 = rsh.getDataRange().getValues();
          if (!dupRoom) { for (var j = 1; j < rr2.length; j++) { if (normName_(rr2[j][1]) === nameNorm) { dupRoom = true; break; } } }
          if (dupRoom) out = { ok: false, error: "A room with this name already exists" };
          else {
            var propsC = PropertiesService.getScriptProperties();
            var nextId = Number(propsC.getProperty("nextRoomId") || 0);
            if (!nextId) { var mx = 5; for (var j2 = 1; j2 < rr2.length; j2++) { var nn = parseInt(rr2[j2][0], 10); if (nn > mx) mx = nn; } nextId = mx + 1; }
            var rid = String(nextId); // serial Room ID from a persistent counter — never reused, even after a room is deleted
            propsC.setProperty("nextRoomId", String(nextId + 1));
            rsh.appendRow([rid, p.name, p.topic || "", users[idx5][0], new Date()]);
            out = { ok: true, room: { id: rid, name: p.name, topic: p.topic || "", owner: users[idx5][0] } };
          }
        } finally { lockC.releaseLock(); }
      }
    }
    else if (action === "deleteroom") {
      var ul6 = String(p.user || "").trim().toLowerCase();
      var idx6 = findUser_(users, ul6);
      if (idx6 < 0 || !sessionOk_(users[idx6], p.token)) out = { ok: false, error: "Session expired" };
      else if (ul6 !== "faruk8") out = { ok: false, error: "Only Faruk8 can delete rooms" };
      else {
        var rr3 = rsh.getDataRange().getValues();
        var found6 = false;
        for (var k6 = rr3.length - 1; k6 >= 1; k6--) { if (String(rr3[k6][0]) === String(p.roomid)) { rsh.deleteRow(k6 + 1); found6 = true; } }
        out = { ok: true, removed: found6 };
      }
    }
  } catch (err) {
    Logger.log("doGet error: " + (err && err.stack ? err.stack : String(err)));
    out = { ok: false, error: "Server problem — try again" };
  }
  var body = JSON.stringify(out);
  var cbName = String(p.callback || "");
  if (/^[A-Za-z_$][A-Za-z0-9_$]*(\.[A-Za-z_$][A-Za-z0-9_$]*)*$/.test(cbName)) return ContentService.createTextOutput(cbName + "(" + body + ")").setMimeType(ContentService.MimeType.JAVASCRIPT);
  return ContentService.createTextOutput(body).setMimeType(ContentService.MimeType.JSON);
}

// ---------- PM auto-delete sweep (Faruk, 2026-12-04) ----------
// Private messages live exactly 5 days. This runs daily (time-driven
// trigger created by setupPmSweep) and permanently deletes every PM
// older than 5 days from the Firebase server, for all users.
var PM_SWEEP_API_KEY = "AIzaSyBTAGRUp-iP5CHR0t9ez7mVq3_dP-9p6Is";
var PM_SWEEP_DB = "https://random-chat-world-default-rtdb.firebaseio.com";
var PM_KEEP_MS_ = 5 * 24 * 3600 * 1000;

function pmSweepToken_() {
  var res = UrlFetchApp.fetch("https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=" + PM_SWEEP_API_KEY, {
    method: "post", contentType: "application/json",
    payload: JSON.stringify({ returnSecureToken: true }), muteHttpExceptions: true
  });
  return JSON.parse(res.getContentText()).idToken;
}

function sweepOldPms() {
  var startedAt = Date.now();
  var overBudget = function () { return Date.now() - startedAt > 270000; }; // stop before the ~6 min Apps Script limit; the rest waits for tomorrow
  var token = pmSweepToken_();
  if (!token) return;
  var cut = Date.now() - PM_KEEP_MS_;
  var head = { method: "get", muteHttpExceptions: true };
  var pairsRes = UrlFetchApp.fetch(PM_SWEEP_DB + "/avacsbd/pm.json?auth=" + token + "&shallow=true", head);
  var pairs = JSON.parse(pairsRes.getContentText() || "{}");
  var deleted = 0, noT = 0, partial = false;
  var pairKeys = Object.keys(pairs || {});
  for (var pi = 0; pi < pairKeys.length; pi++) {
    if (overBudget()) { partial = true; break; }
    var pair = pairKeys[pi];
    var r = UrlFetchApp.fetch(PM_SWEEP_DB + "/avacsbd/pm/" + pair + ".json?auth=" + token, head);
    var msgs = JSON.parse(r.getContentText() || "{}");
    var patch = {};
    Object.keys(msgs || {}).forEach(function (k) {
      var m = msgs[k];
      if (m && m.t && m.t < cut) patch[k] = null;
      else if (m && !m.t) noT++;
    });
    var nPatch = Object.keys(patch).length;
    if (nPatch) {
      var pr = UrlFetchApp.fetch(PM_SWEEP_DB + "/avacsbd/pm/" + pair + ".json?auth=" + token, {
        method: "patch", contentType: "application/json",
        payload: JSON.stringify(patch), muteHttpExceptions: true
      });
      if (pr.getResponseCode() === 200) deleted += nPatch;
      else Logger.log("sweepOldPms: PATCH failed for pm/" + pair + " (HTTP " + pr.getResponseCode() + ")");
    }
  }
  // Room invites also live only 5 days (Faruk, 2026-12-04)
  var invDeleted = 0;
  if (!partial) {
    var invRes = UrlFetchApp.fetch(PM_SWEEP_DB + "/avacsbd/invites.json?auth=" + token + "&shallow=true", head);
    var invUsers = JSON.parse(invRes.getContentText() || "{}");
    var invKeys = Object.keys(invUsers || {});
    for (var ii = 0; ii < invKeys.length; ii++) {
      if (overBudget()) { partial = true; break; }
      var uk = invKeys[ii];
      var r2 = UrlFetchApp.fetch(PM_SWEEP_DB + "/avacsbd/invites/" + uk + ".json?auth=" + token, head);
      var invs = JSON.parse(r2.getContentText() || "{}");
      var patch2 = {};
      Object.keys(invs || {}).forEach(function (k) {
        var iv = invs[k];
        if (iv && iv.t && iv.t < cut) patch2[k] = null;
      });
      var nPatch2 = Object.keys(patch2).length;
      if (nPatch2) {
        var pr2 = UrlFetchApp.fetch(PM_SWEEP_DB + "/avacsbd/invites/" + uk + ".json?auth=" + token, {
          method: "patch", contentType: "application/json",
          payload: JSON.stringify(patch2), muteHttpExceptions: true
        });
        if (pr2.getResponseCode() === 200) invDeleted += nPatch2;
        else Logger.log("sweepOldPms: PATCH failed for invites/" + uk + " (HTTP " + pr2.getResponseCode() + ")");
      }
    }
  }
  Logger.log("sweepOldPms deleted " + deleted + " expired PMs and " + invDeleted + " expired invites" + (noT ? "; " + noT + " PM records have no timestamp and were kept" : "") + (partial ? "; STOPPED EARLY (time budget) — remaining pairs continue tomorrow" : ""));
}

function setupPmSweep() {
  var exists = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === "sweepOldPms"; });
  if (!exists) ScriptApp.newTrigger("sweepOldPms").timeBased().everyDays(1).atHour(3).create();
  Logger.log("setupPmSweep done");
}
