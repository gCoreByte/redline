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

const STEP_HELP = 'Write one step per line: click <selector>, type <selector> = <text>, press Enter|Escape|Tab|ArrowDown|ArrowUp|Space, hover <selector>, wait <selector> or wait <milliseconds>. A selector can be CSS or text:<visible text>.';

function parseStep(line) {
  const text = String(line || '').trim();
  const m = /^(click|type|press|hover|wait)\s+(.+)$/i.exec(text);
  if (!m) throw unavailable(`Unknown step "${text}". ${STEP_HELP}`);
  const action = m[1].toLowerCase();
  const rest = m[2].trim();
  if (action === 'press') {
    const key = rest.charAt(0).toUpperCase() + rest.slice(1);
    if (!['Enter', 'Escape', 'Tab', 'Arrowdown', 'Arrowup', 'Space'].includes(key) && !['ArrowDown', 'ArrowUp'].includes(rest)) throw unavailable(`Unknown key "${rest}" in "${text}". ${STEP_HELP}`);
    return { action, key: { Arrowdown: 'ArrowDown', Arrowup: 'ArrowUp' }[key] || key };
  }
  if (action === 'wait' && /^\d+$/.test(rest)) return { action, ms: Math.min(Number(rest), 30000) };
  if (action === 'type') {
    const i = rest.indexOf(' = ');
    if (i === -1) throw unavailable(`Write "${text}" as type <selector> = <text>.`);
    return { action, selector: rest.slice(0, i).trim(), text: rest.slice(i + 3) };
  }
  return { action, selector: rest };
}

function cleanSteps(value) {
  const lines = (Array.isArray(value) ? value : String(value || '').split('\n')).map((l) => String(l).trim()).filter(Boolean);
  if (lines.length > 30) throw unavailable('A page can have at most 30 steps.');
  lines.forEach(parseStep);
  return lines;
}

async function runSteps(tab, lines) {
  for (const line of lines) {
    const step = parseStep(line);
    try {
      if (step.action === 'press') await tab.press(step.key);
      else await tab.runStep(step);
    } catch (err) {
      throw unavailable(`Step "${line}" failed: ${err.message}`);
    }
  }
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

    const FIND = `(sel) => {
      const visible = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
      if (sel.startsWith('text:')) {
        const want = sel.slice(5).trim().toLowerCase();
        const els = [...document.querySelectorAll('button, a, [role=button], [role=tab], [role=menuitem], summary, label, input[type=submit], input[type=button]')].filter(visible);
        return els.find((el) => (el.innerText || el.value || '').trim().toLowerCase() === want)
          || els.find((el) => (el.innerText || el.value || '').trim().toLowerCase().includes(want)) || null;
      }
      return [...document.querySelectorAll(sel)].find(visible) || null;
    }`;

    async function rectOf(selector) {
      return evaluate(`(() => {
        const el = (${FIND})(${JSON.stringify(selector)});
        if (!el) return null;
        el.scrollIntoView({ block: 'center', inline: 'center' });
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height, sx: scrollX, sy: scrollY };
      })()`);
    }

    async function waitFor(selector, timeoutMs = 10000) {
      const until = Date.now() + timeoutMs;
      while (Date.now() < until) {
        const r = await rectOf(selector).catch(() => null);
        if (r) return r;
        await sleep(150);
      }
      return null;
    }

    async function mouse(type, x, y) {
      await call('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1 });
    }

    async function afterAction() {
      await sleep(200);
      await settle(10000);
      await sleep(300);
    }

    async function runStep(step) {
      if (step.action === 'wait' && step.ms != null) {
        await sleep(step.ms);
        return;
      }
      const r = await waitFor(step.selector, step.action === 'wait' ? 15000 : 10000);
      if (!r) throw unavailable(`Couldn't find ${step.selector} on the page.`);
      if (step.action === 'wait') return;
      const x = r.x + r.w / 2;
      const y = r.y + r.h / 2;
      if (step.action === 'hover') {
        await mouse('mouseMoved', x, y);
      } else if (step.action === 'click') {
        await mouse('mouseMoved', x, y);
        await mouse('mousePressed', x, y);
        await mouse('mouseReleased', x, y);
      } else if (step.action === 'type') {
        await mouse('mousePressed', x, y);
        await mouse('mouseReleased', x, y);
        await evaluate(`(() => { const el = document.activeElement; if (el && 'select' in el) el.select(); })()`);
        await call('Input.insertText', { text: step.text });
      }
      await afterAction();
    }

    async function press(key) {
      const KEYS = { Enter: 13, Escape: 27, Tab: 9, ArrowDown: 40, ArrowUp: 38, Space: 32 };
      const code = KEYS[key];
      const params = { key: key === 'Space' ? ' ' : key, code: key === 'Space' ? 'Space' : key, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code };
      await call('Input.dispatchKeyEvent', { type: 'keyDown', ...params, ...(key === 'Enter' ? { text: '\r' } : {}) });
      await call('Input.dispatchKeyEvent', { type: 'keyUp', ...params });
      await afterAction();
    }

    async function screenshot({ fullPage = true, only = null } = {}) {
      await evaluate('document.fonts ? document.fonts.ready.then(() => true) : true');
      if (only) {
        const r = await waitFor(only, 5000);
        if (!r) throw unavailable(`Couldn't find ${only} on the page to capture.`);
        const pad = 8;
        const clip = { x: Math.max(0, r.x + r.sx - pad), y: Math.max(0, r.y + r.sy - pad), width: r.w + pad * 2, height: r.h + pad * 2, scale: 1 };
        const { data } = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip });
        return Buffer.from(data, 'base64');
      }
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

    return { goto, evaluate, waitForNavigation, settle, screenshot, runStep, press, close };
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

module.exports = { launch, findChrome, profileDir, parseStep, cleanSteps, runSteps, STEP_HELP };
