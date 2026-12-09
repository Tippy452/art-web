'use strict';

const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');

const scrypt = promisify(crypto.scrypt);
const root = path.resolve(__dirname, '..');
const categories = new Set(['characters', 'horror', 'animals', 'tattoos', 'seasonal', 'sketchbook', 'uploads']);
const sessions = new Map();
const sessionDuration = 8 * 60 * 60 * 1000;
const maxBody = 30 * 1024 * 1024;
let attempts = [];
let saving = false;

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function reply(res, status, data, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(data));
}

async function readJson(req, limit) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) throw new RequestError(415, 'Expected JSON.');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new RequestError(413, 'Request is too large.');
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid object');
    return data;
  } catch {
    throw new RequestError(400, 'Invalid JSON.');
  }
}

async function gallery() {
  const bytes = await fs.readFile(path.join(root, 'gallery.json'));
  const items = JSON.parse(bytes.toString('utf8'));
  if (!Array.isArray(items)) throw new Error('Invalid gallery data.');
  return { items, revision: crypto.createHash('sha256').update(bytes).digest('hex') };
}

function sessionId(req) {
  const match = (req.headers.cookie || '').match(/(?:^|;\s*)owner_session=([a-f0-9]{64})(?:;|$)/);
  if (!match) return null;
  const expires = sessions.get(match[1]);
  if (!expires || expires <= Date.now()) {
    sessions.delete(match[1]);
    return null;
  }
  return match[1];
}

function cookie(value, maxAge) {
  return `owner_session=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${process.env.SECURE_COOKIE === '1' ? '; Secure' : ''}`;
}

function decodeImage(encoded, type, limit) {
  if (typeof encoded !== 'string' || encoded.length > Math.ceil(limit / 3) * 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
    throw new RequestError(400, 'Invalid image data.');
  }
  const bytes = Buffer.from(encoded, 'base64');
  const valid = type === 'image/jpeg' ? bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))
    : type === 'image/png' ? bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      : type === 'image/webp' && bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP';
  if (!valid || bytes.length > limit) throw new RequestError(400, 'Invalid or oversized image.');
  return bytes;
}

async function saveArtwork(data) {
  if (saving) throw new RequestError(409, 'Another save is in progress.');
  saving = true;
  const created = [];
  let temp;
  try {
    const current = await gallery();
    if (data.revision !== current.revision) throw new RequestError(409, 'The gallery changed elsewhere.');
    const { index, item, image } = data;
    if (!Number.isInteger(index) || index < -1 || index >= current.items.length || !item || typeof item !== 'object'
      || typeof item.title !== 'string' || !item.title.trim() || item.title.length > 200
      || typeof item.alt !== 'string' || !item.alt.trim() || item.alt.length > 500 || !categories.has(item.category)) {
      throw new RequestError(400, 'Invalid artwork details.');
    }
    if (index === -1 && !image) throw new RequestError(400, 'A new artwork requires an image.');
    const updated = index === -1 ? {} : { ...current.items[index] };
    Object.assign(updated, { title: item.title.trim(), alt: item.alt.trim(), category: item.category });
    if (image) {
      const extensions = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
      if (!image || typeof image !== 'object' || !Object.hasOwn(extensions, image.type)) throw new RequestError(400, 'Unsupported image type.');
      const original = decodeImage(image.content, image.type, 20 * 1024 * 1024);
      const thumbnail = decodeImage(image.thumbnail, 'image/jpeg', 2 * 1024 * 1024);
      const id = crypto.randomUUID();
      updated.image = `art/${id}.${extensions[image.type]}`;
      updated.thumbnail = `thumbnails/${id}.jpg`;
      for (const [file, bytes] of [[updated.image, original], [updated.thumbnail, thumbnail]]) {
        const destination = path.join(root, file);
        await fs.writeFile(destination, bytes, { flag: 'wx' });
        created.push(destination);
      }
    }
    if (index === -1) current.items.unshift(updated);
    else current.items[index] = updated;
    const bytes = Buffer.from(JSON.stringify(current.items, null, 2) + '\n');
    temp = path.join(root, `gallery-${crypto.randomUUID()}.tmp`);
    await fs.writeFile(temp, bytes, { flag: 'wx' });
    await fs.rename(temp, path.join(root, 'gallery.json'));
    temp = null;
    return { items: current.items, revision: crypto.createHash('sha256').update(bytes).digest('hex') };
  } catch (error) {
    for (const file of [...created, ...(temp ? [temp] : [])]) {
      await fs.unlink(file).catch(cleanupError => console.error(`Could not remove ${file}: ${cleanupError.message}`));
    }
    throw error;
  } finally {
    saving = false;
  }
}

async function serveFile(req, res, pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { throw new RequestError(400, 'Invalid path.'); }
  if (decoded === '/') decoded = '/index.html';
  const allowed = ['/index.html', '/gallery.js', '/gallery.json'].includes(decoded)
    || /^\/(?:art|thumbnails)\/[^/\\]+$/i.test(decoded);
  if (!allowed || decoded.includes('\0')) throw new RequestError(404, 'Not found.');
  const file = path.join(root, decoded);
  let bytes;
  try { bytes = await fs.readFile(file); } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EISDIR') throw new RequestError(404, 'Not found.');
    throw error;
  }
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };
  res.writeHead(200, { 'Content-Type': types[path.extname(file).toLowerCase()] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache' });
  res.end(bytes);
}

async function main() {
  const credentials = JSON.parse(await fs.readFile(path.join(__dirname, 'data', 'owner.json'), 'utf8'));
  if (typeof credentials.username !== 'string' || !/^[a-f0-9]{32}$/.test(credentials.salt) || !/^[a-f0-9]{128}$/.test(credentials.hash)) {
    throw new Error('Invalid owner account. Run server setup again.');
  }
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET') return await serveFile(req, res, url.pathname);
      if (req.method !== 'POST' || !['/api/login', '/api/logout', '/api/artwork'].includes(url.pathname)) throw new RequestError(404, 'Not found.');
      let origin;
      try { origin = new URL(req.headers.origin); } catch { throw new RequestError(403, 'Invalid request origin.'); }
      if (!['http:', 'https:'].includes(origin.protocol) || origin.host !== req.headers.host) throw new RequestError(403, 'Invalid request origin.');
      const data = await readJson(req, url.pathname === '/api/artwork' ? maxBody : 8192);
      if (url.pathname === '/api/login') {
        attempts = attempts.filter(time => time > Date.now() - 15 * 60 * 1000);
        if (attempts.length >= 10) throw new RequestError(429, 'Too many sign-in attempts. Try again in 15 minutes.');
        attempts.push(Date.now());
        if (typeof data.username !== 'string' || typeof data.password !== 'string' || data.password.length > 1024) throw new RequestError(400, 'Invalid credentials.');
        const actual = await scrypt(data.password, credentials.salt, 64);
        if (data.username !== credentials.username || !crypto.timingSafeEqual(actual, Buffer.from(credentials.hash, 'hex'))) throw new RequestError(401, 'Incorrect username or password.');
        const result = await gallery();
        const oldSession = sessionId(req);
        if (oldSession) sessions.delete(oldSession);
        for (const [id, expires] of sessions) if (expires <= Date.now()) sessions.delete(id);
        const id = crypto.randomBytes(32).toString('hex');
        sessions.set(id, Date.now() + sessionDuration);
        attempts = [];
        return reply(res, 200, result, { 'Set-Cookie': cookie(id, sessionDuration / 1000) });
      }
      const id = sessionId(req);
      if (url.pathname === '/api/logout') {
        if (id) sessions.delete(id);
        return reply(res, 200, { message: 'Signed out.' }, { 'Set-Cookie': cookie('', 0) });
      }
      if (!id) throw new RequestError(401, 'Please sign in again.');
      return reply(res, 200, await saveArtwork(data));
    } catch (error) {
      if (!(error instanceof RequestError)) console.error(error);
      if (!res.headersSent) reply(res, error.status || 500, { message: error.status ? error.message : 'Server error. Check server logs.' });
      else res.destroy();
    }
  });
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '127.0.0.1';
  server.listen(port, host, () => console.log(`Gallery server listening on http://${host}:${server.address().port}`));
}

main().catch(error => {
  console.error(`Server failed to start: ${error.message}. Run node server\\setup.js first.`);
  process.exitCode = 1;
});
