'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const { once } = require('node:events');

test('owner login protects persistent gallery edits and sign-out', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'art-gallery-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'server', 'data'), { recursive: true });
  await fs.mkdir(path.join(root, 'art'));
  await fs.mkdir(path.join(root, 'thumbnails'));
  await fs.copyFile(path.join(__dirname, 'server.js'), path.join(root, 'server', 'server.js'));
  await fs.writeFile(path.join(root, 'index.html'), 'test');
  await fs.writeFile(path.join(root, 'gallery.json'), '[]\n');
  const salt = crypto.randomBytes(16).toString('hex');
  await fs.writeFile(path.join(root, 'server', 'data', 'owner.json'), JSON.stringify({
    username: 'owner', salt, hash: crypto.scryptSync('long-test-password', salt, 64).toString('hex')
  }));
  const child = spawn(process.execPath, [path.join(root, 'server', 'server.js')], {
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0' }, stdio: ['ignore', 'pipe', 'pipe']
  });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill();
      await once(child, 'exit');
    }
  });
  const lines = readline.createInterface({ input: child.stdout });
  const [line] = await once(lines, 'line');
  const base = line.match(/http:\/\/\S+$/)[0];
  const post = (route, body, cookie, origin = base) => fetch(base + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body)
  });

  assert.equal((await fetch(base + '/server/data/owner.json')).status, 404);
  assert.equal((await post('/api/artwork', {})).status, 401);
  assert.equal((await post('/api/login', { username: 'owner', password: 'wrong' })).status, 401);
  assert.equal((await post('/api/login', { username: 'owner', password: 'long-test-password' }, null, 'https://other.example')).status, 403);
  const login = await post('/api/login', { username: 'owner', password: 'long-test-password' });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const { revision } = await login.json();
  const item = { title: 'Test art', alt: 'A test image', category: 'uploads' };
  const image = {
    type: 'image/png',
    content: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64'),
    thumbnail: Buffer.from([0xff, 0xd8, 0xff]).toString('base64')
  };
  assert.equal((await post('/api/artwork', { index: -1, item, revision }, cookie)).status, 400);
  const saved = await post('/api/artwork', { index: -1, item, revision, image }, cookie);
  assert.equal(saved.status, 200);
  const result = await saved.json();
  assert.equal(result.items[0].title, item.title);
  assert.equal((await (await fetch(base + '/gallery.json')).json())[0].title, item.title);
  assert.equal((await fetch(base + '/' + result.items[0].image)).status, 200);
  assert.equal((await post('/api/artwork', { index: 0, item, revision }, cookie)).status, 409);
  const edited = await post('/api/artwork', { index: 0, item: { ...item, title: 'Edited' }, revision: result.revision }, cookie);
  assert.equal((await edited.json()).items[0].title, 'Edited');
  assert.equal((await post('/api/logout', {}, cookie)).status, 200);
  assert.equal((await post('/api/artwork', {}, cookie)).status, 401);
  assert.equal((await post('/api/logout', {}, cookie)).status, 200);
});
