const SITE = 'https://ahollowbubble.com';
const API_ORIGIN = 'https://art-gallery-owner.tippy1d17.workers.dev';
const SEED = `${SITE}/gallery.json`;
const CATEGORIES = new Set(['characters', 'horror', 'animals', 'tattoos', 'seasonal', 'sketchbook', 'uploads']);
const MAX_IMAGE = 20 * 1024 * 1024;
const MAX_THUMB = 2 * 1024 * 1024;
const MAX_BODY = 30 * 1024 * 1024;
const SESSION_SECONDS = 8 * 60 * 60;
const WINDOW_SECONDS = 15 * 60;
const encoder = new TextEncoder();

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function fail(status, message) { throw new HttpError(status, message); }

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
  });
}

async function boundedBytes(stream, limit) {
  if (!stream) return new Uint8Array();
  const reader = stream.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) {
        await reader.cancel();
        fail(413, 'Request is too large.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}

async function readJson(request, limit) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type') || '')) fail(415, 'Expected JSON.');
  const length = request.headers.get('Content-Length');
  if (length && Number(length) > limit) fail(413, 'Request is too large.');
  const bytes = await boundedBytes(request.body, limit);
  try {
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch { fail(400, 'Invalid JSON.'); }
}

function validDetails(item) {
  return item && typeof item === 'object' && !Array.isArray(item)
    && typeof item.title === 'string' && item.title.trim().length > 0 && item.title.length <= 200
    && typeof item.alt === 'string' && item.alt.trim().length > 0 && item.alt.length <= 500
    && CATEGORIES.has(item.category);
}

function seedUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) fail(502, 'Invalid initial gallery.');
  let url;
  try { url = new URL(value, `${SITE}/`); } catch { fail(502, 'Invalid initial gallery.'); }
  if (url.origin !== SITE || url.username || url.password || !/^\/(?:art|thumbnails)\/[^/]+$/i.test(url.pathname)) fail(502, 'Invalid initial gallery.');
  return url.href;
}

async function gallery(db) {
  let row = await db.prepare('SELECT items, revision FROM gallery WHERE id = 1').first();
  if (!row) {
    try {
      const response = await fetch(SEED, { redirect: 'manual' });
      if (!response.ok) throw new Error('Seed fetch failed');
      const bytes = await boundedBytes(response.body, 2 * 1024 * 1024);
      const source = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes));
      if (!Array.isArray(source) || source.length > 10000) throw new Error('Invalid seed');
      const items = source.map(item => {
        if (!validDetails(item)) throw new Error('Invalid seed item');
        return { title: item.title, alt: item.alt, category: item.category, image: seedUrl(item.image), thumbnail: seedUrl(item.thumbnail) };
      });
      await db.prepare('INSERT OR IGNORE INTO gallery (id, items, revision) VALUES (1, ?, ?)').bind(JSON.stringify(items), crypto.randomUUID()).run();
    } catch (error) {
      console.error('Gallery initialization failed', error);
      // Another initializer may have succeeded while this fetch failed.
      row = await db.prepare('SELECT items, revision FROM gallery WHERE id = 1').first();
      if (!row) throw new HttpError(502, 'Could not initialize the gallery from the public site.');
    }
    if (!row) row = await db.prepare('SELECT items, revision FROM gallery WHERE id = 1').first();
  }
  if (!row) throw new Error('Missing gallery row');
  const items = JSON.parse(row.items);
  if (!Array.isArray(items) || typeof row.revision !== 'string') throw new Error('Invalid gallery row');
  return { items, revision: row.revision };
}

function hex(bytes) { return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(''); }
function randomId() { return hex(crypto.getRandomValues(new Uint8Array(32))); }
async function digest(value) { return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))); }
async function equalStrings(a, b) {
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  let difference = 0;
  for (let i = 0; i < x.length; i++) difference |= x[i] ^ y[i];
  return difference === 0;
}
async function signature(secret, text) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(text))));
}

function requireSecrets(env) {
  if (typeof env.OWNER_USERNAME !== 'string' || !env.OWNER_USERNAME || typeof env.OWNER_PASSWORD !== 'string' || !env.OWNER_PASSWORD
    || typeof env.SESSION_SECRET !== 'string' || encoder.encode(env.SESSION_SECRET).length < 32) {
    throw new Error('Missing or invalid secret bindings');
  }
}

async function authenticate(request, env, db) {
  const match = /^Bearer ([a-f0-9]{64})\.(\d{1,12})\.([a-f0-9]{64})$/.exec(request.headers.get('Authorization') || '');
  if (!match) fail(401, 'Please sign in again.');
  const [, id, expiry, mac] = match;
  const now = Math.floor(Date.now() / 1000);
  if (Number(expiry) <= now || !await equalStrings(mac, await signature(env.SESSION_SECRET, `${id}.${expiry}`))) fail(401, 'Please sign in again.');
  const row = await db.prepare('SELECT id FROM sessions WHERE id = ? AND expires = ? AND expires > ?').bind(id, Number(expiry), now).first();
  if (!row) fail(401, 'Please sign in again.');
  return { id, expiry: Number(expiry) };
}

async function login(request, env, db) {
  const data = await readJson(request, 8192);
  const now = Math.floor(Date.now() / 1000);
  // Cloudflare supplies this header; missing addresses share one conservative bucket.
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const key = hex(await digest(ip));
  const attempt = await db.prepare(`INSERT INTO login_attempts (key, window_start, attempts) VALUES (?, ?, 1)
    ON CONFLICT(key) DO UPDATE SET
      window_start = CASE WHEN window_start <= ? THEN excluded.window_start ELSE window_start END,
      attempts = CASE WHEN window_start <= ? THEN 1 ELSE attempts + 1 END
    RETURNING attempts`).bind(key, now, now - WINDOW_SECONDS, now - WINDOW_SECONDS).first();
  if (!attempt || attempt.attempts > 10) fail(429, 'Too many sign-in attempts. Try again later.');
  if (typeof data.username !== 'string' || typeof data.password !== 'string' || data.username.length > 1024 || data.password.length > 1024) fail(400, 'Invalid credentials.');
  const [usernameOk, passwordOk] = await Promise.all([equalStrings(data.username, env.OWNER_USERNAME), equalStrings(data.password, env.OWNER_PASSWORD)]);
  if (!usernameOk || !passwordOk) fail(401, 'Incorrect username or password.');
  const result = await gallery(db);
  const id = randomId();
  const expiry = now + SESSION_SECONDS;
  const token = `${id}.${expiry}.${await signature(env.SESSION_SECRET, `${id}.${expiry}`)}`;
  await db.prepare('INSERT INTO sessions (id, expires) VALUES (?, ?)').bind(id, expiry).run();
  return json({ ...result, token });
}

function decodeImage(encoded, type, limit) {
  if (typeof encoded !== 'string' || encoded.length === 0 || encoded.length > Math.ceil(limit / 3) * 4
    || encoded.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(encoded)
    || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) fail(400, 'Invalid image data.');
  let raw;
  try { raw = atob(encoded); } catch { fail(400, 'Invalid image data.'); }
  if (raw.length > limit || btoa(raw) !== encoded) fail(400, 'Invalid or oversized image.');
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  const jpeg = type === 'image/jpeg' && validJpeg(bytes);
  const png = type === 'image/png' && validPng(bytes);
  const webp = type === 'image/webp' && validWebp(bytes);
  if (!jpeg && !png && !webp) fail(400, 'Invalid or unsupported image.');
  return bytes;
}
function startsAt(bytes, offset, signature) { return signature.every((v, i) => bytes[offset + i] === v); }
function u32be(b, i) { return (b[i] * 0x1000000 + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3]); }
function u32le(b, i) { return (b[i] + (b[i + 1] << 8) + (b[i + 2] << 16) + b[i + 3] * 0x1000000); }

function validPng(b) {
  if (b.length < 45 || !startsAt(b, 0, [137, 80, 78, 71, 13, 10, 26, 10])) return false;
  let pos = 8, header = false, data = false;
  while (pos + 12 <= b.length) {
    const length = u32be(b, pos);
    if (length > b.length - pos - 12) return false;
    const type = String.fromCharCode(...b.subarray(pos + 4, pos + 8));
    if (!header) {
      if (type !== 'IHDR' || length !== 13 || !u32be(b, pos + 8) || !u32be(b, pos + 12)) return false;
      header = true;
    } else if (type === 'IHDR') return false;
    if (type === 'IDAT' && length) data = true;
    pos += length + 12;
    if (type === 'IEND') return length === 0 && data && pos === b.length;
  }
  return false;
}

function validWebp(b) {
  if (b.length < 20 || !startsAt(b, 0, [82, 73, 70, 70]) || !startsAt(b, 8, [87, 69, 66, 80]) || u32le(b, 4) + 8 !== b.length) return false;
  let pos = 12, image = false;
  while (pos + 8 <= b.length) {
    const type = String.fromCharCode(...b.subarray(pos, pos + 4));
    const size = u32le(b, pos + 4);
    if (size > b.length - pos - 8 || size + (size % 2) > b.length - pos - 8) return false;
    if (['VP8 ', 'VP8L', 'ANMF'].includes(type) && size > 0) image = true;
    pos += 8 + size + (size % 2);
  }
  return image && pos === b.length;
}

function validJpeg(b) {
  if (b.length < 12 || !startsAt(b, 0, [255, 216])) return false;
  let pos = 2, frame = false, scan = false;
  while (pos < b.length) {
    if (b[pos++] !== 255) return false;
    while (pos < b.length && b[pos] === 255) pos++;
    const marker = b[pos++];
    if (marker === 0xd9) return frame && scan && pos === b.length;
    if (marker === 0 || marker === 0xd8 || pos + 2 > b.length) return false;
    const length = b[pos] * 256 + b[pos + 1];
    if (length < 2 || pos + length > b.length) return false;
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      if (length < 8 || !(b[pos + 3] || b[pos + 4]) || !(b[pos + 5] || b[pos + 6])) return false;
      frame = true;
    }
    pos += length;
    if (marker === 0xda) {
      scan = true;
      while (pos + 1 < b.length) {
        if (b[pos] !== 255) { pos++; continue; }
        const next = b[pos + 1];
        if (next === 0 || (next >= 0xd0 && next <= 0xd7)) { pos += 2; continue; }
        break;
      }
    }
  }
  return false;
}

async function saveArtwork(data, request, env, db, session) {
  if (typeof data.revision !== 'string' || data.revision.length > 100) fail(400, 'Invalid revision.');
  const current = await gallery(db);
  if (data.revision !== current.revision) fail(409, 'The gallery changed elsewhere.');
  const { index, item, image } = data;
  if (!Number.isInteger(index) || index < -1 || index >= current.items.length || !validDetails(item)) fail(400, 'Invalid artwork details.');
  if (index === -1 && !image) fail(400, 'A new artwork requires an image.');
  const updated = index === -1 ? {} : { ...current.items[index] };
  Object.assign(updated, { title: item.title.trim(), alt: item.alt.trim(), category: item.category });
  if (image !== null && image !== undefined) {
    if (!image || typeof image !== 'object' || Array.isArray(image) || !['image/jpeg', 'image/png', 'image/webp'].includes(image.type)) fail(400, 'Unsupported image type.');
    const original = decodeImage(image.content, image.type, MAX_IMAGE);
    const thumbnail = decodeImage(image.thumbnail, 'image/jpeg', MAX_THUMB);
    const imageId = randomId();
    const thumbId = randomId();
    await env.IMAGES.put(imageId, original, { metadata: { type: image.type } });
    await env.IMAGES.put(thumbId, thumbnail, { metadata: { type: 'image/jpeg' } });
    updated.image = `${API_ORIGIN}/media/${imageId}`;
    updated.thumbnail = `${API_ORIGIN}/media/${thumbId}`;
  }
  if (index === -1) current.items.unshift(updated); else current.items[index] = updated;
  const revision = crypto.randomUUID();
  const result = await db.prepare(`UPDATE gallery SET items = ?, revision = ? WHERE id = 1 AND revision = ?
    AND EXISTS (SELECT 1 FROM sessions WHERE id = ? AND expires = ? AND expires > ?)`)
    .bind(JSON.stringify(current.items), revision, current.revision, session.id, session.expiry, Math.floor(Date.now() / 1000)).run();
  if (result.meta.changes !== 1) {
    await authenticate(request, env, db);
    fail(409, 'The gallery changed elsewhere.');
  }
  return json({ items: current.items, revision });
}

async function media(path, env) {
  const id = path.slice('/media/'.length);
  if (!/^[a-f0-9]{64}$/.test(id)) fail(404, 'Not found.');
  const { value, metadata } = await env.IMAGES.getWithMetadata(id, { type: 'arrayBuffer' });
  if (!value) fail(404, 'Image not found.');
  if (!metadata || !['image/jpeg', 'image/png', 'image/webp'].includes(metadata.type)) throw new Error('Invalid media metadata');
  return new Response(value, { headers: { 'Content-Type': metadata.type, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' } });
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    let response;
    try {
      if (origin && origin !== SITE) fail(403, 'Origin not allowed.');
      const path = new URL(request.url).pathname;
      if (request.method === 'OPTIONS') {
        if (origin !== SITE || !['/api/login', '/api/logout', '/api/artwork', '/api/gallery'].includes(path)) fail(403, 'Origin not allowed.');
        response = new Response(null, { status: 204, headers: { 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Max-Age': '600' } });
      } else if (request.method === 'GET' && path.startsWith('/media/')) {
        response = await media(path, env);
      } else if (request.method === 'GET' && path === '/api/gallery') {
        response = json(await gallery(env.DB.withSession('first-primary')));
      } else if (request.method === 'POST' && ['/api/login', '/api/logout', '/api/artwork'].includes(path)) {
        requireSecrets(env);
        const db = env.DB.withSession('first-primary');
        if (path === '/api/login') response = await login(request, env, db);
        else {
          const session = await authenticate(request, env, db);
          if (path === '/api/logout') {
            await db.prepare('DELETE FROM sessions WHERE id = ?').bind(session.id).run();
            response = json({ message: 'Signed out.' });
          } else {
            response = await saveArtwork(await readJson(request, MAX_BODY), request, env, db, session);
          }
        }
      } else fail(404, 'Not found.');
    } catch (error) {
      if (!(error instanceof HttpError)) console.error('Gallery backend error', error);
      response = json({ message: error instanceof HttpError ? error.message : 'Server error.' }, error instanceof HttpError ? error.status : 500);
    }
    response.headers.set('Vary', 'Origin');
    if (origin === SITE) response.headers.set('Access-Control-Allow-Origin', SITE);
    return response;
  }
};
