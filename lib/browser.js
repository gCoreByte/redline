'use strict';

const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { HOME } = require('./config');

const CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
];
const ON_PATH = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

function unavailable(message) {
  return Object.assign(new Error(message), { status: 422 });
}

function findChrome(config = {}) {
  const own = (config.screens && config.screens.chrome) || process.env.REDLINE_CHROME;
  if (own) return own;
  for (const p of CANDIDATES) if (fsSync.existsSync(p)) return p;
  for (const name of ON_PATH) {
    try {
      return execFileSync('which', [name], { stdio: 'pipe' }).toString().trim();
    } catch {
      // not installed
    }
  }
  return null;
}

function profileDir(profile) {
  return path.join(HOME, 'browser', String(profile || 'default').replace(/[^A-Za-z0-9._-]/g, '_'));
}

async function readPort(dir, child, timeoutMs) {
  const file = path.join(dir, 'DevToolsActivePort');
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (child.exitCode != null) throw unavailable('Chrome quit before it was ready. Close other windows that use the same redline profile and try again.');
    try {
      const [port, wsPath] = (await fs.readFile(file, 'utf8')).trim().split('\n');
      if (port && wsPath) return `ws://127.0.0.1:${port}${wsPath}`;
    } catch {
      // not written yet
    }
    await sleep(100);
  }
  throw unavailable('Chrome took too long to start.');
}

class Cdp {

  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Set();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const fn of this.listeners) fn(msg);
      }
    });
    ws.addEventListener('close', () => {
      for (const { reject } of this.pending.values()) reject(new Error('Chrome closed the connection'));
      this.pending.clear();
    });
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  waitFor(predicate, timeoutMs) {
    return new Promise((resolve) => {
      const done = (value) => {
        clearTimeout(timer);
        this.listeners.delete(listener);
        resolve(value);
      };
      const listener = (msg) => { if (predicate(msg)) done(msg); };
      const timer = setTimeout(() => done(null), timeoutMs);
      this.listeners.add(listener);
    });
  }

}

async function launch({ config, profile, headless = true }) {
  const chrome = findChrome(config);
  if (!chrome) throw unavailable('No Chrome found. Install Google Chrome, or set screens.chrome in the redline config to the browser binary.');
  const dir = profileDir(profile);
  await fs.mkdir(dir, { recursive: true });
  await fs.rm(path.join(dir, 'DevToolsActivePort'), { force: true });
  const args = [
    `--user-data-dir=${dir}`,
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--disable-sync',
    '--hide-scrollbars',
    '--mute-audio',
    ...(headless ? ['--headless=new'] : []),
    'about:blank',
  ];
  const child = spawn(chrome, args, { stdio: 'ignore' });
  const wsUrl = await readPort(dir, child, 15000);
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(unavailable('Couldn\'t connect to Chrome.')), { once: true });
  });
  const cdp = new Cdp(ws);

  async function newPage({ width = 1440, height = 900 } = {}) {
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const call = (method, params) => cdp.send(method, params, sessionId);
    await call('Page.enable');
    await call('Network.enable');
    await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
    const inflight = new Set();
    let lastActivity = Date.now();
    cdp.listeners.add((msg) => {
      if (msg.sessionId !== sessionId) return;
      if (msg.method === 'Network.requestWillBeSent') inflight.add(msg.params.requestId);
      if (msg.method === 'Network.loadingFinished' || msg.method === 'Network.loadingFailed') inflight.delete(msg.params.requestId);
      if (/^Network\.(requestWillBeSent|loadingFinished|loadingFailed|responseReceived)$/.test(msg.method)) lastActivity = Date.now();
    });

    async function settle(timeoutMs = 15000) {
      const until = Date.now() + timeoutMs;
      while (Date.now() < until) {
        if (inflight.size <= 2 && Date.now() - lastActivity > 500) return;
        await sleep(100);
      }
    }

    async function evaluate(expression) {
      const { result, exceptionDetails } = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
      return result.value;
    }

    async function goto(url, timeoutMs = 30000) {
      inflight.clear();
      const loaded = cdp.waitFor((m) => m.sessionId === sessionId && m.method === 'Page.loadEventFired', timeoutMs);
      const nav = await call('Page.navigate', { url });
      if (nav.errorText) throw unavailable(`Couldn't open ${url}: ${nav.errorText}. Check that the app is running.`);
      await loaded;
      await settle();
      return evaluate('location.href');
    }

    async function waitForNavigation(timeoutMs = 15000) {
      await cdp.waitFor((m) => m.sessionId === sessionId && m.method === 'Page.loadEventFired', timeoutMs);
      await settle();
    }

    async function screenshot({ fullPage = true } = {}) {
      await evaluate('document.fonts ? document.fonts.ready.then(() => true) : true');
      const params = { format: 'png', captureBeyondViewport: fullPage };
      if (fullPage) {
        const { cssContentSize } = await call('Page.getLayoutMetrics');
        const h = Math.min(Math.ceil(cssContentSize.height), 12000);
        params.clip = { x: 0, y: 0, width: width, height: Math.max(h, height), scale: 1 };
      }
      const { data } = await call('Page.captureScreenshot', params);
      return Buffer.from(data, 'base64');
    }

    async function close() {
      await cdp.send('Target.closeTarget', { targetId }).catch(() => {});
    }

    return { goto, evaluate, waitForNavigation, settle, screenshot, close };
  }

  async function close() {
    try {
      await cdp.send('Browser.close');
    } catch {
      // already gone
    }
    try {
      ws.close();
    } catch {
      // already closed
    }
    const exited = new Promise((r) => { if (child.exitCode != null) r(); else child.once('exit', r); });
    await Promise.race([exited, sleep(3000)]);
    if (child.exitCode == null) child.kill('SIGKILL');
  }

  return { newPage, close };
}

module.exports = { launch, findChrome, profileDir };
