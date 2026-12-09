import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import worker from './worker.mjs';

const SITE = 'https://ahollowbubble.com';
const API = 'https://art-gallery-owner.tippy1d17.workers.dev';
const seed = [{ title: 'Original', alt: 'Description', category: 'characters', image: 'art/original.png', thumbnail: 'thumbnails/original.jpg' }];
// Small, structurally valid examples; the Worker does not decode pixel data.
const jpeg = Buffer.from([255,216,255,192,0,8,8,0,1,0,1,1,255,218,0,2,1,255,217]).toString('base64');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==', 'base64').toString('base64');
const image = { type: 'image/png', content: png, thumbnail: jpeg };
const item = { title: 'New artwork', alt: 'A new artwork', category: 'uploads' };

function setup(t, options = {}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
  const DB = {
    withSession(mode) {
      assert.equal(mode, 'first-primary');
      return {
        prepare(sql) {
          return {
            bind(...args) {
              return {
                async first() { return sqlite.prepare(sql).get(...args) || null; },
                async run() { return { meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } }; }
              };
            },
            async first() { return sqlite.prepare(sql).get() || null; }
          };
        }
      };
    }
  };
  const values = new Map();
  const IMAGES = {
    async put(key, value, { metadata }) {
      if (options.failPut) throw new Error('injected KV failure');
      values.set(key, { value: Uint8Array.from(value), metadata });
    },
    async getWithMetadata(key) {
      const entry = values.get(key);
      return entry ? { value: entry.value.buffer, metadata: entry.metadata } : { value: null, metadata: null };
    }
  };
  const env = { DB, IMAGES, OWNER_USERNAME: 'example-owner', OWNER_PASSWORD: 'example-password', SESSION_SECRET: 'example-session-secret-at-least-32-bytes' };
  const originalFetch = globalThis.fetch;
  let fetchCount = 0;
  globalThis.fetch = async (url, opts) => {
    assert.equal(url, `${SITE}/gallery.json`);
    assert.equal(opts.redirect, 'manual');
    fetchCount++;
    if (options.seedFails) return new Response('unavailable', { status: 503 });
    return Response.json(seed);
  };
  t.after(() => { globalThis.fetch = originalFetch; sqlite.close(); });
  return { env, values, sqlite, fetchCount: () => fetchCount };
}

async function call(env, path, { method = 'GET', body, token, origin = SITE, ip = '192.0.2.1', headers = {} } = {}) {
  const requestHeaders = { ...headers };
  if (origin) requestHeaders.Origin = origin;
  if (ip) requestHeaders['CF-Connecting-IP'] = ip;
  if (token) requestHeaders.Authorization = `Bearer ${token}`;
  if (body !== undefined) requestHeaders['Content-Type'] = 'application/json';
  return worker.fetch(new Request(`${API}${path}`, {
    method, headers: requestHeaders, ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  }), env);
}
async function signin(env, ip) {
  const response = await call(env, '/api/login', { method: 'POST', body: { username: 'example-owner', password: 'example-password' }, ip });
  assert.equal(response.status, 200);
  return response.json();
}

test('initializes once and serves the real persisted gallery with absolute original paths', async t => {
  const { env, fetchCount } = setup(t);
  const [a, b] = await Promise.all([call(env, '/api/gallery'), call(env, '/api/gallery')]);
  const [one, two] = await Promise.all([a.json(), b.json()]);
  assert.deepEqual(one, two);
  assert.equal(one.items[0].image, `${SITE}/art/original.png`);
  assert.equal(one.items[0].thumbnail, `${SITE}/thumbnails/original.jpg`);
  const before = fetchCount();
  await call(env, '/api/gallery');
  assert.equal(fetchCount(), before);
  assert.equal(a.headers.get('access-control-allow-origin'), SITE);
});

test('login, image save, public retrieval, metadata edit, conflict and logout', async t => {
  const { env, values } = setup(t);
  const { token, revision } = await signin(env);
  const save = await call(env, '/api/artwork', { method: 'POST', token, body: { index: -1, item, image, revision } });
  assert.equal(save.status, 200);
  const saved = await save.json();
  assert.notEqual(saved.revision, revision);
  assert.equal(saved.items[0].title, item.title);
  assert.equal(values.size, 2);
  const url = new URL(saved.items[0].image);
  assert.equal(url.origin, API);
  const media = await call(env, url.pathname);
  assert.equal(media.status, 200);
  assert.equal(media.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await media.arrayBuffer()), Buffer.from(png, 'base64'));
  const thumbnail = await call(env, new URL(saved.items[0].thumbnail).pathname);
  assert.equal(thumbnail.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual((await (await call(env, '/api/gallery')).json()).items, saved.items);
  const stale = await call(env, '/api/artwork', { method: 'POST', token, body: { index: 0, item, revision } });
  assert.equal(stale.status, 409);
  const edit = await call(env, '/api/artwork', { method: 'POST', token, body: { index: 0, item: { ...item, title: 'Edited' }, image: null, revision: saved.revision } });
  const edited = await edit.json();
  assert.equal(edited.items[0].title, 'Edited');
  assert.equal(edited.items[0].image, saved.items[0].image);
  assert.equal((await call(env, '/api/logout', { method: 'POST', token })).status, 200);
  assert.equal((await call(env, '/api/artwork', { method: 'POST', token, body: { index: 0, item, revision: edited.revision } })).status, 401);
  assert.equal((await call(env, '/api/logout', { method: 'POST', token })).status, 401);
});

test('parallel saves use an atomic compare-and-swap', async t => {
  const { env } = setup(t);
  const { token, revision } = await signin(env);
  const responses = await Promise.all(['One', 'Two'].map(title => call(env, '/api/artwork', {
    method: 'POST', token, body: { index: 0, item: { ...item, title }, revision }
  })));
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
  const result = await (await call(env, '/api/gallery')).json();
  assert.ok(['One', 'Two'].includes(result.items[0].title));
});

test('logout during an upload prevents the metadata commit', async t => {
  const { env } = setup(t);
  const { token, revision } = await signin(env);
  const originalPut = env.IMAGES.put;
  let first = true;
  env.IMAGES.put = async (...args) => {
    await originalPut(...args);
    if (first) {
      first = false;
      assert.equal((await call(env, '/api/logout', { method: 'POST', token })).status, 200);
    }
  };
  const save = await call(env, '/api/artwork', { method: 'POST', token, body: { index: -1, item, image, revision } });
  assert.equal(save.status, 401);
  assert.equal((await (await call(env, '/api/gallery')).json()).revision, revision);
});

test('accepts a 20 MiB image and rejects one byte more', async t => {
  const { env } = setup(t);
  const { token, revision } = await signin(env);
  const bytes = Buffer.alloc(20 * 1024 * 1024);
  Buffer.from([137,80,78,71,13,10,26,10]).copy(bytes);
  bytes.writeUInt32BE(13, 8);
  bytes.write('IHDR', 12);
  bytes.writeUInt32BE(1, 16);
  bytes.writeUInt32BE(1, 20);
  bytes.writeUInt32BE(bytes.length - 57, 33);
  bytes.write('IDAT', 37);
  bytes.writeUInt32BE(0, bytes.length - 12);
  bytes.write('IEND', bytes.length - 8);
  const oversized = Buffer.concat([bytes, Buffer.alloc(1)]).toString('base64');
  const tooLarge = await call(env, '/api/artwork', { method: 'POST', token, body: { index: -1, item, image: { ...image, content: oversized }, revision } });
  assert.equal(tooLarge.status, 400);
  const accepted = await call(env, '/api/artwork', { method: 'POST', token, body: { index: -1, item, image: { ...image, content: bytes.toString('base64') }, revision } });
  assert.equal(accepted.status, 200);
});

test('rejects invalid credentials, token changes, expired/revoked sessions and rate limits atomically', async t => {
  const { env, sqlite } = setup(t);
  const bad = await call(env, '/api/login', { method: 'POST', body: { username: 'example-owner', password: 'wrong' } });
  assert.equal(bad.status, 401);
  const { token } = await signin(env, '192.0.2.2');
  assert.equal((await call(env, '/api/logout', { method: 'POST', token: `${token.slice(0, -1)}${token.endsWith('0') ? '1' : '0'}` })).status, 401);
  sqlite.prepare('UPDATE sessions SET expires = 1').run();
  assert.equal((await call(env, '/api/logout', { method: 'POST', token })).status, 401);
  const attempts = await Promise.all(Array.from({ length: 11 }, () => call(env, '/api/login', {
    method: 'POST', ip: '192.0.2.3', body: { username: 'bad', password: 'bad' }
  })));
  assert.equal(attempts.filter(r => r.status === 401).length, 10);
  assert.equal(attempts.filter(r => r.status === 429).length, 1);
});

test('validates input, prevents unauthenticated writes, and restricts CORS', async t => {
  const { env } = setup(t);
  const { token, revision } = await signin(env);
  assert.equal((await call(env, '/api/artwork', { method: 'POST', body: {} })).status, 401);
  assert.equal((await call(env, '/api/gallery', { origin: 'https://evil.example' })).status, 403);
  const preflight = await call(env, '/api/artwork', { method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('access-control-allow-headers'), /Authorization/);
  assert.equal((await call(env, '/media/not-an-id')).status, 404);
  for (const body of [
    { index: -1, item, revision },
    { index: 99, item, image, revision },
    { index: -1, item: { ...item, category: 'invalid' }, image, revision },
    { index: -1, item, image: { ...image, content: 'aGVsbG8=' }, revision },
    { index: -1, item, image: { ...image, thumbnail: 'not-base64' }, revision }
  ]) {
    assert.equal((await call(env, '/api/artwork', { method: 'POST', token, body })).status, 400);
  }
  assert.equal((await call(env, '/api/artwork', { method: 'POST', token, headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal((await call(env, '/api/artwork', { method: 'POST', token, headers: { 'Content-Type': 'application/json', 'Content-Length': String(31 * 1024 * 1024) } })).status, 413);
  assert.equal((await (await call(env, '/api/gallery')).json()).revision, revision);
});

test('failed seed and KV writes surface errors without changing metadata', async t => {
  const setupResult = setup(t, { failPut: true });
  const { env } = setupResult;
  const { token, revision } = await signin(env);
  const oldLog = console.error;
  console.error = () => {};
  try {
    const response = await call(env, '/api/artwork', { method: 'POST', token, body: { index: -1, item, image, revision } });
    assert.equal(response.status, 500);
    assert.equal((await (await call(env, '/api/gallery')).json()).revision, revision);
  } finally { console.error = oldLog; }
});

test('unavailable initial public gallery is an error, not an empty gallery', async t => {
  const { env } = setup(t, { seedFails: true });
  assert.equal((await call(env, '/api/gallery')).status, 502);
});
