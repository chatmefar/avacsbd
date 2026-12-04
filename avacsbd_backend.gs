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
function hash_(pass, userLower) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, pass + "|" + userLower);
  var out = "";
  for (var i = 0; i < bytes.length; i++) {
    var b = (bytes[i] + 256) % 256;
    out += (b < 16 ? "0" : "") + b.toString(16);
  }
  return out;
}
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
    var users = ush.getDataRange().getValues();
    if (users.length === 0) { ush.appendRow(["Username","PassHash","Color","Gender","Country","About","Created","LastLogin","Token","Icon","PinHash","Email","ResetHash","ResetExpiry","City","FamStatus","Siblings"]); users = ush.getDataRange().getValues(); }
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
        var pinHash = p.pin ? hash_(String(p.pin), ul) : "";
        var email = String(p.email || "").trim().toLowerCase();
        if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) out = { ok: false, error: "Gmail address looks wrong" };
        else {
          ush.appendRow([user, hash_(p.pass, ul), p.color || "#1663c7", p.gender || "Secret", p.country || "", p.about || "", now, now, token, icon, pinHash, email, "", "", "", "", ""]);
          out = { ok: true, token: token, profile: { username: user, color: p.color || "#1663c7", gender: p.gender || "Secret", country: p.country || "", about: p.about || "", icon: icon, email: email, id: users.length } };
        }
      }
    }
    else if (action === "login") {
      var ul2 = String(p.user || "").trim().toLowerCase();
      var idx = findUser_(users, ul2);
      if (idx < 0) out = { ok: false, error: "User not found" };
      else if (users[idx][1] !== hash_(String(p.pass || ""), ul2)) out = { ok: false, error: "Wrong password" };
      else {
        var token2 = Utilities.getUuid();
        ush.getRange(idx + 1, 8).setValue(new Date());
        ush.getRange(idx + 1, 9).setValue(token2);
        out = { ok: true, token: token2, profile: profileOf_(users[idx], idx) };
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
      if (idx4 < 0 || users[idx4][8] !== p.token) out = { ok: false, error: "Session expired" };
      else {
        if (p.color) ush.getRange(idx4 + 1, 3).setValue(p.color);
        if (p.gender !== undefined) ush.getRange(idx4 + 1, 4).setValue(p.gender);
        if (p.country !== undefined) ush.getRange(idx4 + 1, 5).setValue(p.country);
        if (p.about !== undefined) ush.getRange(idx4 + 1, 6).setValue(p.about);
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
      if (idx6 < 0 || users[idx6][8] !== p.token) out = { ok: false, error: "Session expired" };
      else if (!/^\d{4,6}$/.test(String(p.pin || ""))) out = { ok: false, error: "PIN must be 4-6 digits" };
      else { ush.getRange(idx6 + 1, 11).setValue(hash_(String(p.pin), ul6)); out = { ok: true }; }
    }
    else if (action === "changepass") {
      var ul9 = String(p.user || "").trim().toLowerCase();
      var idx9 = findUser_(users, ul9);
      if (idx9 < 0 || users[idx9][8] !== p.token) out = { ok: false, error: "Session expired" };
      else if (String(p.newpass || "").length < 6) out = { ok: false, error: "New password must be at least 6 characters" };
      else { ush.getRange(idx9 + 1, 2).setValue(hash_(String(p.newpass), ul9)); out = { ok: true }; }
    }
    else if (action === "sendreset") {
      var ul8 = String(p.user || "").trim().toLowerCase();
      var idx8 = findUser_(users, ul8);
      if (idx8 < 0) out = { ok: false, error: "User not found" };
      else if (!users[idx8][11]) out = { ok: false, error: "No Gmail saved for this account — use your PIN or contact the admin" };
      else {
        var code = String(Math.floor(100000 + Math.random() * 900000));
        ush.getRange(idx8 + 1, 13).setValue(hash_(code, ul8));
        ush.getRange(idx8 + 1, 14).setValue(Date.now() + 10 * 60 * 1000);
        MailApp.sendEmail(users[idx8][11], "AVACSBD password reset code", "Your AVACSBD password reset code is: " + code + "\nIt works for 10 minutes. If you did not ask for this, ignore this email.");
        var em = String(users[idx8][11]);
        out = { ok: true, hint: em.charAt(0) + "***@" + em.split("@")[1] };
      }
    }
    else if (action === "resetpass") {
      var ul7 = String(p.user || "").trim().toLowerCase();
      var idx7 = findUser_(users, ul7);
      if (idx7 < 0) out = { ok: false, error: "User not found" };
      else if (String(p.newpass || "").length < 6) out = { ok: false, error: "New password must be at least 6 characters" };
      else if (p.code) {
        if (!users[idx7][12] || Number(users[idx7][13] || 0) < Date.now()) out = { ok: false, error: "Code expired — send a new code" };
        else if (users[idx7][12] !== hash_(String(p.code), ul7)) out = { ok: false, error: "Wrong code" };
        else {
          ush.getRange(idx7 + 1, 2).setValue(hash_(String(p.newpass), ul7));
          ush.getRange(idx7 + 1, 9).setValue(Utilities.getUuid());
          ush.getRange(idx7 + 1, 13).setValue("");
          ush.getRange(idx7 + 1, 14).setValue("");
          out = { ok: true };
        }
      }
      else if (!users[idx7][10]) out = { ok: false, error: "No recovery PIN set for this account — contact the admin" };
      else if (users[idx7][10] !== hash_(String(p.pin || ""), ul7)) out = { ok: false, error: "Wrong recovery PIN" };
      else {
        ush.getRange(idx7 + 1, 2).setValue(hash_(String(p.newpass), ul7));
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
      if (p.pass !== "Faruk9911") out = { ok: false, error: "Wrong admin password" };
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
      if (idx5 < 0 || users[idx5][8] !== p.token) out = { ok: false, error: "Session expired" };
      else if (!p.name) out = { ok: false, error: "Room name needed" };
      else {
        var nameNorm = normName_(p.name);
        var dupRoom = ["bangladesh", "general chat", "friendship", "music adda", "fun zone"].indexOf(nameNorm) >= 0;
        if (!dupRoom) { var rr2 = rsh.getDataRange().getValues(); for (var j = 1; j < rr2.length; j++) { if (normName_(rr2[j][1]) === nameNorm) { dupRoom = true; break; } } }
        if (dupRoom) out = { ok: false, error: "A room with this name already exists" };
        else {
          var rid = String(5 + rsh.getLastRow()); // serial Room ID: default rooms are 1-5, custom rooms continue 6, 7, 8...
          rsh.appendRow([rid, p.name, p.topic || "", users[idx5][0], new Date()]);
          out = { ok: true, room: { id: rid, name: p.name, topic: p.topic || "", owner: users[idx5][0] } };
        }
      }
    }
  } catch (err) {
    out = { ok: false, error: String(err) };
  }
  var body = JSON.stringify(out);
  if (p.callback) return ContentService.createTextOutput(p.callback + "(" + body + ")").setMimeType(ContentService.MimeType.JAVASCRIPT);
  return ContentService.createTextOutput(body).setMimeType(ContentService.MimeType.JSON);
}
