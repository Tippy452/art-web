# Cloudflare gallery backend

This Worker does **not** update GitHub or `gallery.json`. Public edits are durable in D1, and uploaded images are in Workers KV. The accompanying frontend reads this API; it must be published before visitors see edits. No GitHub token is used.

## Provision and deploy

1. In a Cloudflare account with Workers, D1 and KV enabled, create a D1 database and a KV namespace. Install/use Wrangler separately only when you are ready to deploy. From this directory, the commands are `wrangler d1 create gallery` and `wrangler kv namespace create IMAGES`. Copy the returned IDs into `wrangler.toml` (keep binding names `DB` and `IMAGES`).
2. Apply the schema to the **remote** database: `wrangler d1 execute gallery --remote --file=.\schema.sql`. For local development use `--local` instead. Do not execute a schema reset on an existing gallery.
3. Configure three independent Worker secrets using `wrangler secret put OWNER_USERNAME`, `wrangler secret put OWNER_PASSWORD`, and `wrangler secret put SESSION_SECRET`. Enter them interactively; never put their values in files, shell history, source, or `wrangler.toml`. Use a strong unique username and password and an independently generated random session secret of at least 32 bytes. Rotating `SESSION_SECRET` invalidates every existing token.
4. Deploy with `wrangler deploy`. This configuration assumes the Worker is available at `https://art-gallery-owner.tippy1d17.workers.dev`, which is also the fixed absolute origin used for uploaded media URLs. If your deployment address changes, update `API_ORIGIN` in `worker.mjs` and the frontend API base **before** creating any uploads; previously saved URLs still refer to the old address. No R2 subscription is required.

On the first gallery request, the Worker fetches **only** `https://ahollowbubble.com/gallery.json` without redirects, validates it, converts the old art paths to absolute public-site URLs, and inserts the initial D1 row with `INSERT OR IGNORE`. Concurrent initializers converge on the first successful insert. A failed initialization returns an error, never an empty replacement. Once initialized, the seed is not fetched again; subsequent changes to the static JSON are not imported.

## API

All JSON responses, including errors, use `Cache-Control: no-store`; errors include `{ "message": "..." }`. Browser CORS is restricted to `https://ahollowbubble.com` (other origins receive 403). Requests without an Origin are allowed for non-browser clients; CORS is not authentication. OPTIONS supports `Authorization` and `Content-Type`.

* `GET /api/gallery` returns `{ items, revision }`. This is the source of truth for **all visitors**.
* `POST /api/login`, JSON `{ username, password }`, returns `{ items, revision, token }`. Login attempts are limited to 10 per 15-minute fixed window per Cloudflare connecting IP, including successful attempts; missing IPs share one bucket. The counter is atomic in D1. A shared IP can therefore lock out the owner temporarily. Place additional Cloudflare WAF protections in front of login if needed.
* `POST /api/artwork`, with `Authorization: Bearer <token>` and JSON `{ index, item, image, revision }`, returns the new `{ items, revision }`. `index: -1` adds an item at the beginning; a nonnegative index edits an existing item. `item` contains `title`, `alt`, and `category`. `image` is `null` for a metadata-only edit, or `{ type, content, thumbnail }` with canonical base64 original bytes and JPEG thumbnail bytes. JPEG, PNG and WebP originals are limited to 20 MiB; JPEG thumbnails to 2 MiB. The JSON request limit is 30 MiB. Invalid input returns 400/413/415; a stale revision returns 409 and requires reloading the gallery and retrying deliberately. The revision is opaque.
* `POST /api/logout`, with the same bearer token, invalidates the session in D1. Later mutations with that token fail with 401. Tokens are HMAC-signed and expire after eight hours; D1 records also allow immediate revocation. A save is atomically conditioned on both the revision and the session still being valid, so a logout that wins the race prevents that save.
* `GET /media/<id>` returns uploaded image bytes, with their image MIME type and immutable caching, or 404.

Image validation checks canonical base64, size, file signature and basic container structure; it is **not** a full pixel decoder, antivirus scan, or proof that a file can be rendered. The original and thumbnail are written under separate random immutable keys before the D1 compare-and-swap. KV write failure or a D1 conflict is reported, not silently accepted. Such failures (or replacing images) can leave unreferenced KV objects; no automatic deletion is attempted because an object might still be in use. Account for storage and use a carefully verified administrative cleanup process if needed.

Workers KV is eventually consistent: newly written images can temporarily return 404 from other locations even after a successful metadata save, especially where a missing key was cached. Retrying later may be necessary (Cloudflare documents propagation potentially taking 60 seconds or longer). Metadata reads and compare-and-swap use D1 Sessions with `first-primary`, not KV; D1 success does not imply immediate global image visibility. Media 404 responses are not given immutable cache headers. Existing D1 and KV data should be backed up using Cloudflare's documented tools.

Large base64 uploads require substantial Worker memory and CPU. Cloudflare plan limits, request-size limits, CPU limits, KV quotas, and billing still apply; the free Worker CPU allowance may be insufficient for large images. Verify the limits of your chosen Workers plan before relying on 20 MiB uploads.

Expired session and old login-attempt rows are not automatically deleted. Periodically, if needed, use D1 administrative SQL to delete expired `sessions` and `login_attempts` with `window_start` older than 15 minutes. Keep current session rows and current rate-limit windows. Protect D1/KV administrative access as it bypasses application authorization.

## Connect the existing static page

The accompanying `gallery.js` reads the Worker API and keeps the owner session token in memory. Publish it together with `index.html` after configuring the Worker secrets. On an expired session the editor returns to the sign-in form; a stale edit requires signing in again before retrying.

Publish the updated static site separately, then verify both anonymous gallery viewing and an owner edit from the actual public origin. Until publication, even successfully saved backend edits are not visible in the existing static site. The initial static HTML may briefly show its original cards until the API response replaces them; handle API errors visibly rather than reporting a successful save.

## Local checks

No dependencies or secrets are needed. Node.js 22.13 or newer is required for the built-in SQLite test adapter (some versions print an experimental SQLite warning):

```powershell
node --check .\worker.mjs
node --check .\worker.test.mjs
node --test .\worker.test.mjs
```

Tests use in-memory SQLite, a KV mock, a fixed mocked seed response and example-only credentials. They do not connect to Cloudflare or the live site. They cannot establish production KV propagation behavior or replace an end-to-end check after deployment.
