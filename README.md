# Art gallery

The gallery and owner editor run on a Node.js server; GitHub is not needed. Install Node.js 18 or newer, open a terminal in this folder, and run:

```powershell
node server\setup.js
node server\server.js
```

Choose an owner username and a unique password of at least 12 characters during setup. Asterisks appear instead of the password as you type. Visit http://127.0.0.1:3000 and use **Owner login** to edit or add artwork. Do not open the HTML file directly or use a static-only host: the editor requires this server.

The account's salted password hash is stored in `server\data\owner.json`; the password itself is not stored. Keep that folder private and back it up securely. To change the account, stop the server, remove that specific file, run setup again, and restart the server. Restarting also signs out all active sessions.

Changes are stored in `gallery.json`, `art`, and `thumbnails` on the server and appear immediately. Back up these files and folders along with the owner account. Use persistent writable storage: deployments that replace or reset the application folder can lose edits.

For a public site, run the server behind a properly configured HTTPS reverse proxy that preserves the original `Host` header. Set `SECURE_COOKIE=1` in the server's environment so the login cookie is only sent over HTTPS. The server listens on `127.0.0.1:3000` by default; `HOST` and `PORT` can change this. Do not expose the backend directly over the internet without HTTPS. Restrict access to server files and logs to trusted administrators.

Sign-in attempts are limited in memory and sessions expire after eight hours. Both reset on server restart. This simple server is intended for a single running instance.

Run the focused server tests with `node --test server\server.test.js`.
