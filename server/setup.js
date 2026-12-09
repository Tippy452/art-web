'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const readline = require('node:readline');
const { Writable } = require('node:stream');

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Run setup in an interactive terminal.');
  let muted = false;
  const output = new Writable({
    write(chunk, encoding, callback) {
      if (!muted) process.stdout.write(chunk, encoding);
      callback();
    }
  });
  const rl = readline.createInterface({ input: process.stdin, output, terminal: true });
  const question = text => new Promise(resolve => rl.question(text, resolve));
  let username, password, confirmation;
  try {
    username = (await question('Owner username: ')).trim();
    process.stdout.write('Owner password (at least 12 characters): ');
    muted = true;
    password = await question('');
    muted = false;
    process.stdout.write('\nConfirm password: ');
    muted = true;
    confirmation = await question('');
    muted = false;
    process.stdout.write('\n');
  } finally {
    rl.close();
  }
  if (!username || username.length > 200) throw new Error('Choose a username between 1 and 200 characters.');
  if (password.length < 12 || password.length > 1024) throw new Error('Password must be between 12 and 1024 characters.');
  if (password !== confirmation) throw new Error('Passwords do not match.');
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  const directory = path.join(__dirname, 'data');
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  await fs.writeFile(path.join(directory, 'owner.json'), JSON.stringify({ username, salt, hash }) + '\n', { flag: 'wx', mode: 0o600 });
  console.log('Owner account created. Start the server with node server\\server.js.');
}

main().catch(error => {
  console.error(`Setup failed: ${error.message}`);
  process.exitCode = 1;
});
