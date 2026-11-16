'use strict';

const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { HOME } = require('./config');

const HUB_FILE = path.join(HOME, 'hub.json');

async function writeHubFile(details) {
  await fs.mkdir(HOME, { recursive: true });
  const tmp = `${HUB_FILE}.${process.pid}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), ...details }, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(tmp, HUB_FILE);
}

async function readHubFile() {
  try {
    return JSON.parse(await fs.readFile(HUB_FILE, 'utf8'));
  } catch {
    return null;
  }
}

function removeHubFileSync(token) {
  try {
    const current = JSON.parse(fsSync.readFileSync(HUB_FILE, 'utf8'));
    if (current.token === token) fsSync.unlinkSync(HUB_FILE);
  } catch {
    // already gone
  }
}

async function ping(url, timeoutMs = 1000) {
  try {
    const res = await fetch(new URL('api/ping', url), { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const body = await res.json();
    return body && body.redline === true ? body : null;
  } catch {
    return null;
  }
}

async function liveHub() {
  const file = await readHubFile();
  if (!file || !file.url) return null;
  const info = await ping(file.url);
  return info ? { ...file, ping: info } : null;
}

module.exports = { HUB_FILE, writeHubFile, readHubFile, removeHubFileSync, ping, liveHub };
