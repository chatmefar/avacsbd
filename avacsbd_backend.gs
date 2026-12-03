// ============================================================
// AVACSBD Backend — Google Apps Script
// Sheet "AVACSBD Data":
//   Users tab: A Username | B PassHash | C Color | D Gender |
//              E Country | F About | G Created | H LastLogin | I Token | J Icon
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
function findUser_(users, userLower) {
  for (var r = 1; r < users.length; r++) {
    if (String(users[r][0]).toLowerCase() === userLower) return r; // row index in array
  }
  return -1;
}
function profileOf_(row) {
  return { username: row[0], color: row[2], gender: row[3], country: row[4], about: row[5], created: row[6], icon: row[9] || "" };
}
function doGet(e) {
  var p = e.parameter || {};
  var action = p.action || "";
  var out = { ok: false, error: "unknown action" };
  try {
    var ush = sheet_("Users");
    var users = ush.getDataRange().getValues();
    if (users.length === 0) { ush.appendRow(["Username","PassHash","Color","Gender","Country","About","Created","LastLogin","Token","Icon"]); users = ush.getDataRange().getValues(); }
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
        ush.appendRow([user, hash_(p.pass, ul), p.color || "#1663c7", p.gender || "Secret", p.country || "", p.about || "", now, now, token, icon]);
        out = { ok: true, token: token, profile: { username: user, color: p.color || "#1663c7", gender: p.gender || "Secret", country: p.country || "", about: p.about || "", icon: icon } };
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
        out = { ok: true, token: token2, profile: profileOf_(users[idx]) };
      }
    }
    else if (action === "checksession") {
      var ul3 = String(p.user || "").trim().toLowerCase();
      var idx3 = findUser_(users, ul3);
      if (idx3 >= 0 && users[idx3][8] && users[idx3][8] === p.token) {
        ush.getRange(idx3 + 1, 8).setValue(new Date());
        out = { ok: true, profile: profileOf_(users[idx3]) };
      } else out = { ok: false, error: "Session expired" };
    }
    else if (action === "updateprofile") {
      var ul4 = String(p.user || "").trim().toLowerCase();
      var idx4 = findUser_(users, ul4);
      if (idx4 < 0 || users[idx4][8] !== p.token) out = { ok: false, error: "Session expired" };
      else {
        if (p.color) ush.getRange(idx4 + 1, 3).setValue(p.color);
        if (p.country !== undefined) ush.getRange(idx4 + 1, 5).setValue(p.country);
        if (p.about !== undefined) ush.getRange(idx4 + 1, 6).setValue(p.about);
        if (p.icon !== undefined) ush.getRange(idx4 + 1, 10).setValue(String(p.icon).slice(0, 10));
        var row = ush.getRange(idx4 + 1, 1, 1, 10).getValues()[0];
        out = { ok: true, profile: profileOf_(row) };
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
      if (p.pass !== "242500") out = { ok: false, error: "Wrong admin password" };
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
        var rid = "r" + new Date().getTime();
        rsh.appendRow([rid, p.name, p.topic || "", users[idx5][0], new Date()]);
        out = { ok: true, room: { id: rid, name: p.name, topic: p.topic || "", owner: users[idx5][0] } };
      }
    }
  } catch (err) {
    out = { ok: false, error: String(err) };
  }
  var body = JSON.stringify(out);
  if (p.callback) return ContentService.createTextOutput(p.callback + "(" + body + ")").setMimeType(ContentService.MimeType.JAVASCRIPT);
  return ContentService.createTextOutput(body).setMimeType(ContentService.MimeType.JSON);
}
