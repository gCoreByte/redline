'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const store = require('./store');
const browserLib = require('./browser');
const logins = require('./logins');

const DEFAULT_SIZE = { width: 1440, height: 900 };
const RUNNING = new Map();

function invalid(message) {
  return Object.assign(new Error(message), { status: 422 });
}

function paths(root) {
  const dir = path.join(store.storePaths(root).dir, 'screens');
  return { dir, config: path.join(dir, 'screens.json'), captures: path.join(dir, 'captures') };
}

const emptyConfig = () => ({ baseUrl: '', login: null, referenceUrl: '', referenceLogin: null, pages: [], suggestions: [] });

async function readConfig(root) {
  try {
    return { ...emptyConfig(), ...JSON.parse(await fs.readFile(paths(root).config, 'utf8')) };
  } catch (err) {
    if (err.code === 'ENOENT') return emptyConfig();
    throw err;
  }
}

async function writeConfig(root, config) {
  const p = paths(root);
  await fs.mkdir(p.dir, { recursive: true });
  const tmp = `${p.config}.${process.pid}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(config, null, 2)}\n`);
  await fs.rename(tmp, p.config);
  return config;
}

function cleanUrl(value, label) {
  const text = typeof value === 'string' ? value.trim().replace(/\/+$/, '') : '';
  if (!text) return '';
  try {
    const u = new URL(text);
    if (!['http:', 'https:'].includes(u.protocol)) throw new Error('protocol');
  } catch {
    throw invalid(`${label} must be a full URL, for example http://localhost:3000`);
  }
  return text;
}

function cleanPath(value) {
  let text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw invalid('Give the page\'s path, for example /settings');
  if (/^https?:\/\//.test(text)) {
    const u = new URL(text);
    text = `${u.pathname}${u.search}${u.hash}`;
  }
  return text.startsWith('/') ? text : `/${text}`;
}

const dim = (v, fallback) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= 320 && n <= 3840 ? n : fallback;
};

function pageId(pages, name) {
  const base = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 32) || 'page';
  const ids = new Set(pages.map((p) => p.id));
  let id = base;
  for (let i = 2; ids.has(id); i++) id = `${base}-${i}`;
  return id;
}

function cleanSketch(value) {
  if (!value) return null;
  const id = typeof value === 'string' ? value : value.id;
  if (typeof id !== 'string' || !/^[a-z0-9-]+$/i.test(id)) throw invalid('Invalid sketch id');
  const title = typeof value === 'object' && typeof value.title === 'string' ? value.title.trim().slice(0, 120) : '';
  return { id, title: title || null };
}

function cleanPage(body, existing = {}) {
  const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim() : existing.name;
  const page = {
    ...existing,
    name: name || null,
    path: body.path !== undefined ? cleanPath(body.path) : existing.path,
    login: body.login !== undefined ? (body.login || null) : existing.login ?? null,
    width: dim(body.width ?? existing.width, DEFAULT_SIZE.width),
    height: dim(body.height ?? existing.height, DEFAULT_SIZE.height),
    fullPage: body.fullPage !== undefined ? body.fullPage !== false : existing.fullPage !== false,
    sketch: body.sketch !== undefined ? cleanSketch(body.sketch) : existing.sketch || null,
    steps: body.steps !== undefined ? browserLib.cleanSteps(body.steps) : existing.steps || [],
    only: body.only !== undefined ? (typeof body.only === 'string' && body.only.trim() ? body.only.trim() : null) : existing.only || null,
  };
  if (!page.path) throw invalid('Give the page\'s path, for example /settings');
  if (!page.name) page.name = page.path === '/' ? 'Home' : page.path;
  return page;
}

async function checkLogin(id) {
  if (id) await logins.get(id);
}

async function saveSettings(root, body) {
  const config = await readConfig(root);
  if (body.baseUrl !== undefined) config.baseUrl = cleanUrl(body.baseUrl, 'The app URL');
  if (body.referenceUrl !== undefined) config.referenceUrl = cleanUrl(body.referenceUrl, 'The reference URL');
  if (body.login !== undefined) {
    await checkLogin(body.login);
    config.login = body.login || null;
  }
  if (body.referenceLogin !== undefined) {
    await checkLogin(body.referenceLogin);
    config.referenceLogin = body.referenceLogin || null;
  }
  return writeConfig(root, config);
}

async function addPage(root, body) {
  const config = await readConfig(root);
  await checkLogin(body.login);
  const page = cleanPage(body);
  const suggestion = body.suggestion && config.suggestions.find((s) => s.id === body.suggestion);
  if (config.pages.some((p) => p.path === page.path && p.login === page.login && p.width === page.width && String(p.steps || []) === String(page.steps) && (p.only || null) === page.only)) {
    throw invalid(`${page.path} is already in the page list.`);
  }
  page.id = pageId(config.pages, page.name);
  config.pages.push(page);
  if (body.suggestion) config.suggestions = config.suggestions.filter((s) => s.id !== body.suggestion);
  if (suggestion && suggestion.baseUrl && !config.baseUrl) config.baseUrl = suggestion.baseUrl;
  await writeConfig(root, config);
  return page;
}

async function updatePage(root, id, body) {
  const config = await readConfig(root);
  const i = config.pages.findIndex((p) => p.id === id);
  if (i === -1) throw Object.assign(new Error(`No page ${id}`), { status: 404 });
  if (body.login !== undefined) await checkLogin(body.login);
  config.pages[i] = { ...cleanPage(body, config.pages[i]), id };
  await writeConfig(root, config);
  return config.pages[i];
}

async function removePage(root, id) {
  const config = await readConfig(root);
  const before = config.pages.length;
  config.pages = config.pages.filter((p) => p.id !== id);
  if (config.pages.length === before) throw Object.assign(new Error(`No page ${id}`), { status: 404 });
  await writeConfig(root, config);
  return { ok: true };
}

async function suggest(root, body, by = store.agentName()) {
  const config = await readConfig(root);
  const p = cleanPath(body.path);
  const baseUrl = /^https?:\/\//.test(String(body.path).trim()) ? cleanUrl(new URL(body.path.trim()).origin, 'The app URL') : '';
  if (body.login) await checkLogin(body.login);
  const steps = browserLib.cleanSteps(body.steps);
  const only = typeof body.only === 'string' && body.only.trim() ? body.only.trim() : null;
  const same = (x) => x.path === p && String(x.steps || []) === String(steps) && (x.only || null) === only;
  if (config.pages.some(same) || config.suggestions.some(same)) {
    return { duplicate: true, path: p };
  }
  const suggestion = {
    id: crypto.randomBytes(3).toString('hex'),
    name: typeof body.name === 'string' && body.name.trim() ? body.name.trim() : p,
    path: p,
    baseUrl: baseUrl || null,
    login: body.login || null,
    steps,
    only,
    reason: typeof body.reason === 'string' ? body.reason.trim() : '',
    by,
    at: new Date().toISOString(),
  };
  config.suggestions.push(suggestion);
  await writeConfig(root, config);
  return suggestion;
}

async function dismissSuggestion(root, id) {
  const config = await readConfig(root);
  config.suggestions = config.suggestions.filter((s) => s.id !== id);
  await writeConfig(root, config);
  return { ok: true };
}

async function listCaptures(root) {
  const dir = paths(root).captures;
  let names = [];
  try {
    names = await fs.readdir(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    try {
      out.push(JSON.parse(await fs.readFile(path.join(dir, name, 'capture.json'), 'utf8')));
    } catch {
      // half-written capture: skip it
    }
  }
  return out.sort((a, b) => a.n - b.n);
}

function latestShots(config, captures) {
  const local = captures.filter((c) => c.source !== 'reference').reverse();
  return config.pages.map((page) => {
    for (const c of local) {
      const shot = c.shots.find((x) => x.page === page.id);
      if (shot) return { ...shot, name: page.name, capture: c.id, captureLabel: c.label, at: c.at };
    }
    return { page: page.id, name: page.name, path: page.path, url: config.baseUrl ? `${config.baseUrl}${page.path}` : page.path, login: page.login || null, capture: null, error: 'Not captured yet.' };
  });
}

async function getCapture(root, id) {
  const capture = (await listCaptures(root)).find((c) => c.id === id);
  if (!capture) throw Object.assign(new Error(`No capture ${id}`), { status: 404 });
  return capture;
}

function imageFile(root, captureId, page) {
  if (!/^[a-z0-9-]+$/.test(captureId) || !/^[a-z0-9-]+$/.test(page)) throw invalid('Invalid capture or page id');
  return path.join(paths(root).captures, captureId, `${page}.png`);
}

async function shootPage(browserPage, { url, login, steps }) {
  let finalUrl = await browserPage.goto(url);
  if (await logins.needsSignIn(browserPage, login)) {
    if (!login) return { error: `${url} shows a sign-in form. Pick a login for this page.`, finalUrl };
    await logins.signIn(browserPage, login, { here: true });
    finalUrl = await browserPage.goto(url);
    if (await logins.needsSignIn(browserPage, login)) {
      return { error: `${url} still shows a sign-in form after signing in as ${login.username}.`, finalUrl };
    }
  }
  if (steps && steps.length) {
    try {
      await browserLib.runSteps(browserPage, steps);
    } catch (err) {
      return { error: err.message, finalUrl };
    }
    finalUrl = await browserPage.evaluate('location.href');
  }
  return { finalUrl };
}

async function capture(root, { reference = false, label, config: appConfig = {}, only } = {}) {
  if (RUNNING.has(root)) throw Object.assign(new Error('A capture is already running for this repository.'), { status: 409 });
  const config = await readConfig(root);
  const base = reference ? config.referenceUrl : config.baseUrl;
  if (!base) throw invalid(reference ? 'Set the reference URL first, for example your staging host.' : 'Set the app URL first, for example http://localhost:3000');
  const pages = only ? config.pages.filter((p) => only.includes(p.id)) : config.pages;
  if (!pages.length) {
    throw invalid(config.suggestions.length && !only
      ? `No pages to capture yet. ${config.suggestions.length === 1 ? 'A suggested page is' : `${config.suggestions.length} suggested pages are`} waiting for the reviewer to add them in redline's Screens page. Until then, use \`redline shots url\`.`
      : 'Add a page to capture first.');
  }

  const all = await listCaptures(root);
  const n = (all.length ? Math.max(...all.map((c) => c.n)) : 0) + 1;
  const id = `c${n}-${crypto.randomBytes(2).toString('hex')}`;
  const dir = path.join(paths(root).captures, id);
  const record = {
    id,
    n,
    label: label || (reference ? 'Reference' : `Capture ${n}`),
    source: reference ? 'reference' : 'local',
    base,
    at: new Date().toISOString(),
    shots: [],
  };
  const job = (async () => {
    await fs.mkdir(dir, { recursive: true });
    const groups = new Map();
    for (const page of pages) {
      const loginId = reference ? (config.referenceLogin || null) : (page.login || config.login || null);
      if (!groups.has(loginId)) groups.set(loginId, []);
      groups.get(loginId).push(page);
    }
    for (const [loginId, group] of groups) {
      const login = loginId ? await logins.get(loginId) : null;
      const browser = await browserLib.launch({ config: appConfig, profile: loginId || 'default' });
      try {
        for (const page of group) {
          const shot = { page: page.id, name: page.name, path: page.path, url: `${base}${page.path}`, login: loginId, width: page.width, sketch: page.sketch || null, steps: page.steps || [], only: page.only || null };
          const tab = await browser.newPage({ width: page.width, height: page.height });
          try {
            const result = await shootPage(tab, { url: shot.url, login, steps: page.steps });
            shot.finalUrl = result.finalUrl;
            if (result.error) {
              shot.error = result.error;
            } else {
              const png = await tab.screenshot({ fullPage: page.fullPage, only: page.only });
              await fs.writeFile(path.join(dir, `${page.id}.png`), png);
              shot.file = `${page.id}.png`;
              shot.height = png.readUInt32BE(20);
              shot.width = png.readUInt32BE(16);
            }
          } catch (err) {
            shot.error = err.message;
          } finally {
            await tab.close();
          }
          record.shots.push(shot);
        }
      } finally {
        await browser.close();
      }
    }
    record.finishedAt = new Date().toISOString();
    await fs.writeFile(path.join(dir, 'capture.json'), `${JSON.stringify(record, null, 2)}\n`);
    return record;
  })();
  RUNNING.set(root, record);
  try {
    return await job;
  } catch (err) {
    await fs.rm(dir, { recursive: true, force: true });
    throw err;
  } finally {
    RUNNING.delete(root);
  }
}

async function removeCapture(root, id) {
  await getCapture(root, id);
  await fs.rm(path.join(paths(root).captures, id), { recursive: true, force: true });
  return { ok: true };
}

async function clearCaptures(root) {
  await fs.rm(paths(root).captures, { recursive: true, force: true });
}

async function state(root, project) {
  const config = await readConfig(root);
  const captures = await listCaptures(root);
  return {
    config,
    captures,
    latest: latestShots(config, captures),
    running: RUNNING.get(root) || null,
    logins: await logins.list({ project }),
  };
}

async function stamp(root) {
  const parts = [];
  for (const file of [paths(root).config, paths(root).captures]) {
    const stat = await fs.stat(file).catch(() => null);
    parts.push(stat ? stat.mtimeMs : 0);
  }
  return `${parts.join(':')}:${RUNNING.has(root) ? 'run' : 'idle'}`;
}

function shotRef(root, capture, body, config) {
  const shot = capture.shots.find((x) => x.page === body.page);
  const page = config && config.pages.find((p) => p.id === body.page);
  if (!shot || !shot.file) throw invalid('That screenshot doesn\'t exist. Capture the page again.');
  let rect = null;
  if (body.rect) {
    const n = (v) => Math.max(0, Math.round(Number(v) || 0));
    rect = { x: n(body.rect.x), y: n(body.rect.y), w: Math.max(1, n(body.rect.w)), h: Math.max(1, n(body.rect.h)) };
  }
  return {
    capture: capture.id,
    captureLabel: capture.label,
    page: shot.page,
    name: shot.name,
    url: shot.url,
    width: shot.width,
    height: shot.height,
    file: imageFile(root, capture.id, shot.page),
    rect,
    sketch: (page && page.sketch) || shot.sketch || null,
  };
}

module.exports = {
  paths,
  readConfig,
  saveSettings,
  addPage,
  updatePage,
  removePage,
  suggest,
  dismissSuggestion,
  listCaptures,
  getCapture,
  latestShots,
  capture,
  removeCapture,
  clearCaptures,
  imageFile,
  state,
  stamp,
  shotRef,
};
