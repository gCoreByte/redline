'use strict';

const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { HOME } = require('./config');

const SECURITY = () => process.env.REDLINE_SECURITY_BIN || '/usr/bin/security';
const SERVICE = () => `redline-login-${crypto.createHash('sha256').update(HOME).digest('hex').slice(0, 12)}`;
const NOT_FOUND = 44;

function backend() {
  if (process.env.REDLINE_SECRETS === 'file' || process.env.REDLINE_DOCKER) return 'file';
  if (process.env.REDLINE_SECRETS === 'keychain' || process.platform === 'darwin') return 'keychain';
  return 'file';
}

function run(args, input) {
  return new Promise((resolve, reject) => {
    const child = execFile(SECURITY(), args, { encoding: 'utf8' }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(new Error(`Keychain: ${(stderr || err.message).split('\n')[0].trim()}`), { code: err.code }));
      else resolve(stdout);
    });
    if (input !== undefined) child.stdin.end(input);
  });
}

function account(id) {
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error(`Invalid login id ${id}`);
  return id;
}

function asciiJson(value) {
  return JSON.stringify(value).replace(/[\u007f-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

async function save(id, secret) {
  const hex = Buffer.from(asciiJson(secret), 'utf8').toString('hex');
  await run(['-i'], `add-generic-password -U -s ${SERVICE()} -a ${account(id)} -l redline-login-${account(id)} -X ${hex}\n`);
}

async function load(id) {
  let out;
  try {
    out = (await run(['find-generic-password', '-s', SERVICE(), '-a', account(id), '-w'])).trim();
  } catch (err) {
    if (err.code === NOT_FOUND) return {};
    throw err;
  }
  if (/^[0-9a-f]+$/i.test(out)) out = Buffer.from(out, 'hex').toString('utf8');
  return JSON.parse(out);
}

async function remove(id) {
  try {
    await run(['delete-generic-password', '-s', SERVICE(), '-a', account(id)]);
  } catch (err) {
    if (err.code !== NOT_FOUND) throw err;
  }
}

module.exports = { backend, save, load, remove };
