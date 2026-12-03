# BD Live Chat

AVACS-style live chat: username/password accounts, chat rooms, private
messages, contacts and colourful nicknames.

- **Accounts & profiles** live in a Google Sheet ("BD Live Chat Data") through a
  Google Apps Script Web App (`avacsbd_backend.gs`). Passwords are stored
  SHA-256 hashed, never in plain text.
- **Live chat** (rooms, PMs, presence) runs on Firebase Realtime Database
  (project `random-chat-world`) for speed; see `firebase-config.js`.
- **Hosting:** GitHub Pages — repo `chatmefar/avacsbd`,
  site https://chatmefar.github.io/avacsbd/
- Set the deployed Apps Script URL in `backend-url.js`.
