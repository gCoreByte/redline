#!/usr/bin/env node
'use strict';

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const store = require('../lib/store');
const screens = require('../lib/screens');
const logins = require('../lib/logins');
const browserLib = require('../lib/browser');
const imaginationLib = require('../lib/imagination');
const { loadConfig } = require('../lib/config');
const serve = require('./serve');

const BIN = path.join(__dirname, '..', 'bin', 'redline');
const LOGIN = { name: 'Orbit demo user', project: 'redline-demo', username: 'demo@redline.test', password: 'orbit-demo-1' };

function args() {
  const out = { root: serve.DEFAULT_ROOT, reset: false };
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--reset') out.reset = true;
    else if (argv[i] === '--path') out.root = path.resolve(argv[++i]);
    else if (argv[i] === '-h' || argv[i] === '--help') out.help = true;
  }
  return out;
}

const git = (root, ...a) => execFileSync('git', a, { cwd: root, stdio: 'pipe' }).toString();
const cli = (root, ...a) => execFileSync(process.execPath, [BIN, ...a, '-C', root], { stdio: 'pipe' }).toString().trim();
const step = (text) => console.log(`· ${text}`);

function copyTree(from, to) {
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) {
      fs.mkdirSync(dst, { recursive: true });
      copyTree(src, dst);
    } else {
      fs.copyFileSync(src, dst);
    }
  }
}

function lineOf(root, file, needle) {
  const lines = fs.readFileSync(path.join(root, file), 'utf8').split('\n');
  const i = lines.findIndex((l) => l.includes(needle));
  if (i === -1) throw new Error(`"${needle}" isn't in ${file}`);
  return i + 1;
}

function commentId(output) {
  const m = /Added comment (\w+)/.exec(output);
  if (!m) throw new Error(`Unexpected output: ${output}`);
  return m[1];
}

async function imaginationApi() {
  const client = imaginationLib.createClient(loadConfig());
  await client.list();
  const home = client.settings.home;
  const token = fs.readFileSync(path.join(home, 'token'), 'utf8').trim();
  const call = async (method, url, body) => {
    const res = await fetch(`${client.settings.url}${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Imagination-Token': token },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `imagination answered ${res.status}`);
    return data;
  };
  return { client, call };
}

async function reset(root) {
  if (fs.existsSync(root)) {
    const pkg = path.join(root, 'package.json');
    const name = fs.existsSync(pkg) ? JSON.parse(fs.readFileSync(pkg, 'utf8')).name : null;
    if (name !== 'redline-demo') throw new Error(`${root} isn't a redline demo, so it won't be deleted.`);
    fs.rmSync(store.storePaths(root).dir, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
  for (const l of await logins.list()) if (l.project === LOGIN.project) await logins.remove(l.id);
  try {
    const { call } = await imaginationApi();
    for (const sk of await call('GET', '/api/sketches')) {
      if (sk.source && sk.source.app === 'redline' && sk.source.repo === 'redline-demo') await call('DELETE', `/api/sketches/${sk.id}`);
    }
  } catch {
    // imagination isn't running: nothing to clean up there
  }
}

function makeRepo(root) {
  fs.mkdirSync(root, { recursive: true });
  copyTree(path.join(__dirname, 'v1'), root);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 'Orbit Demo');
  git(root, 'config', 'user.email', 'demo@redline.test');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'Task board with columns, task pages and settings');
  copyTree(path.join(__dirname, 'v2'), root);
}

function seedCode(root) {
  const c = (...a) => commentId(cli(root, 'comment', ...a));

  const sortId = c(`lib/tasks.js:${lineOf(root, 'lib/tasks.js', 'return list.sort(')}`, '--as', 'reviewer',
    'sort() sorts in place, so this reorders the shared list behind byStatus(). Copy it first.\n```suggestion\n  return [...list].sort((a, b) => PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority));\n```');
  const tasksFile = path.join(root, 'lib/tasks.js');
  fs.writeFileSync(tasksFile, fs.readFileSync(tasksFile, 'utf8').replace('return list.sort(', 'return [...list].sort('));
  cli(root, 'reply', sortId, '--as', 'claude', '--resolve', 'Applied the suggestion: sortByPriority now sorts a copy, so the shared task list keeps its order.');

  const roundId = c(`lib/format.js:${lineOf(root, 'lib/format.js', 'Math.round')}`, '--as', 'reviewer',
    'Math.round shows "Due in 1 day" from 12 hours before. Count whole days instead.');
  cli(root, 'reply', roundId, '--as', 'claude', 'Should whole days follow the workspace\'s timezone or the viewer\'s? The due dates have no time, so they parse as midnight UTC.');
  cli(root, 'reply', roundId, '--as', 'reviewer', 'The viewer\'s timezone for now. We\'ll add a workspace setting later.');

  const badgeId = c(`lib/views.js:${lineOf(root, 'lib/views.js', 'function badge(priority)')}-${lineOf(root, 'lib/views.js', 'function badge(priority)') + 2}`, '--as', 'reviewer',
    'Show translated labels here instead of the raw values. The sketch shows how the card should look.');

  c('--general', '--as', 'reviewer', 'Good direction. Add tests for `lib/format.js` before this goes in.');

  const authId = c(`server.js:${lineOf(root, 'server.js', 'tasks.setPriority(priority[1]')}`, '--kind', 'issue',
    'Anyone can change a priority: this route doesn\'t check that someone is signed in, and it saves any value it gets. Check `user` and that the value is one of `tasks.PRIORITIES`.');
  cli(root, 'reply', authId, '--as', 'reviewer', 'Agreed. Fix this in the next round.');

  c(`lib/tasks.js:${lineOf(root, 'lib/tasks.js', 'task.priority = priority;')}`, '--kind', 'issue',
    '`find()` returns null for an unknown id, so this throws and the request ends in a 500. Return a 404 instead.');
  c(`lib/tasks.js:${lineOf(root, 'lib/tasks.js', 'new Date(task.due) < new Date()')}`, '--kind', 'question',
    '`new Date(\'2026-12-12\')` is midnight UTC, so in Tallinn a task turns overdue at 02:00 on its due day. Is that intended?');
  c(`public/style.css:${lineOf(root, 'public/style.css', '.danger-button {')}`, '--kind', 'nit',
    '`font: 700 18px/1 sans-serif` drops the app\'s font stack. Use `font-weight` and `font-size` instead.');
  return { badgeId };
}

const SETTINGS_SKETCH = [
  { type: 'rect', x: 0, y: 0, w: 820, h: 56, fill: '#1f2430', label: 'top bar' },
  { type: 'text', x: 24, y: 16, text: 'Orbit      Board    Settings', fontSize: 18, color: '#ffffff', label: 'navigation' },
  { type: 'text', x: 40, y: 80, text: 'Settings', fontSize: 30, label: 'page heading' },
  { type: 'text', x: 40, y: 138, text: 'Profile', fontSize: 18, label: 'active tab' },
  { type: 'line', points: [[36, 168], [112, 168]], strokeWidth: 4, color: '#3456d1', label: 'active tab underline' },
  { type: 'text', x: 150, y: 138, text: 'Notifications', fontSize: 18, color: '#59607a', label: 'tab' },
  { type: 'text', x: 300, y: 138, text: 'Workspace', fontSize: 18, color: '#59607a', label: 'tab' },
  { type: 'line', points: [[36, 172], [780, 172]], color: '#9ca3af', label: 'tab rule' },
  { type: 'rect', x: 40, y: 196, w: 460, h: 250, label: 'profile form' },
  { type: 'text', x: 60, y: 216, text: 'Name', fontSize: 16, label: 'name label' },
  { type: 'rect', x: 60, y: 240, w: 420, h: 34, label: 'name field' },
  { type: 'text', x: 60, y: 286, text: 'Email', fontSize: 16, label: 'email label' },
  { type: 'rect', x: 60, y: 310, w: 420, h: 34, label: 'email field' },
  { type: 'rect', x: 60, y: 390, w: 80, h: 36, fill: '#3456d1', text: 'Save', fontSize: 16, label: 'save button' },
  { type: 'text', x: 40, y: 476, text: 'Delete this workspace…', fontSize: 16, color: '#b42318', label: 'quiet delete link' },
  { type: 'text', x: 560, y: 420, text: 'A plain link is enough.\nAsk to confirm on the next page.', fontSize: 16, color: '#7c3aed', label: 'note' },
  { type: 'arrow', points: [[600, 470], [250, 486]], color: '#7c3aed', label: 'points at the delete link' },
];

const CARD_SKETCH = [
  { type: 'rect', x: 40, y: 40, w: 340, h: 150, label: 'task card' },
  { type: 'line', points: [[42, 42], [42, 188]], strokeWidth: 6, color: '#d92d20', label: 'overdue edge' },
  { type: 'rect', x: 60, y: 56, w: 76, h: 24, fill: '#fdb022', text: 'Hoch', fontSize: 13, label: 'priority badge, translated' },
  { type: 'text', x: 220, y: 58, text: 'Overdue by 2 days', fontSize: 14, color: '#d92d20', label: 'due text' },
  { type: 'text', x: 60, y: 100, text: 'Fix the login redirect', fontSize: 20, label: 'title' },
  { type: 'text', x: 60, y: 146, text: 'Sam', fontSize: 15, color: '#6b7185', label: 'owner' },
  { type: 'text', x: 420, y: 60, text: 'Badge text comes from\nthe translations, not\nthe raw value', fontSize: 15, color: '#7c3aed', label: 'note' },
  { type: 'arrow', points: [[416, 70], [142, 68]], color: '#7c3aed', label: 'points at the badge' },
];

async function seedSketches(root) {
  let api;
  try {
    api = await imaginationApi();
  } catch (err) {
    step(`Skipping sketches: ${err.message}`);
    return null;
  }
  const make = async (title, elements, message) => {
    const meta = await api.call('POST', '/api/sketches', { title, source: { app: 'redline', repo: 'redline-demo', root } });
    await api.call('POST', `/api/sketches/${meta.id}/ops`, { ops: elements.map((element) => ({ op: 'add', element })) });
    await api.call('POST', `/api/sketches/${meta.id}/versions`, { message });
    return { id: meta.id, title: meta.title };
  };
  const settingsSketch = await make('Orbit settings page', SETTINGS_SKETCH, 'Tabs, and a quiet delete link');
  const cardSketch = await make('Orbit task card', CARD_SKETCH, 'Card with a translated badge');
  await api.call('POST', `/api/sketches/${cardSketch.id}/comments`, { body: 'Keep the overdue edge, but use a darker red than the Urgent badge.', x: 46, y: 120 });
  return { settingsSketch, cardSketch, url: (id) => api.client.sketchUrl(id) };
}

async function attachSketches(root, sketches, badgeId) {
  await store.withLock(root, async () => {
    const data = await store.load(root);
    const info = await require('../lib/git').repoInfo(root, data.compare);
    data.sketches = [{ ...sketches.settingsSketch, addedAt: new Date().toISOString() }];
    const c = store.findComment(data, badgeId);
    c.sketch = sketches.cardSketch;
    await store.save(root, data, info);
  });
}

async function rectsOf(url, login, selectors) {
  const browser = await browserLib.launch({ config: loadConfig(), profile: login.id });
  try {
    const tab = await browser.newPage({ width: 1440, height: 900 });
    await tab.goto(url);
    if (await tab.evaluate(logins.NEEDS_LOGIN)) {
      await logins.signIn(tab, await logins.get(login.id), { here: true });
      await tab.goto(url);
    }
    return await tab.evaluate(`(${JSON.stringify(selectors)}).map((s) => {
      const r = document.querySelector(s).getBoundingClientRect();
      return { x: Math.round(r.x) - 8, y: Math.round(r.y + scrollY) - 8, w: Math.round(r.width) + 16, h: Math.round(r.height) + 16 };
    })`);
  } finally {
    await browser.close();
  }
}

async function seedScreens(root, servers, sketches) {
  const login = await logins.create({ ...LOGIN, url: `${servers.appUrl}/login` });
  await screens.saveSettings(root, { baseUrl: servers.appUrl, login: login.id, referenceUrl: servers.refUrl, referenceLogin: login.id });
  await screens.addPage(root, { path: '/', name: 'Board' });
  await screens.addPage(root, { path: '/tasks/2', name: 'Task page' });
  const settingsPage = await screens.addPage(root, { path: '/settings', name: 'Settings' });
  if (sketches) await screens.updatePage(root, settingsPage.id, { sketch: sketches.settingsSketch });
  await screens.suggest(root, { path: '/login', name: 'Sign-in page', reason: 'The header padding changed in public/style.css, and the sign-in page uses the same header.' });

  step('Capturing the last commit');
  await screens.capture(root, { reference: true, label: 'Last commit', config: loadConfig() });
  step('Capturing the uncommitted version');
  const after = await screens.capture(root, { label: 'Uncommitted changes', config: loadConfig() });
  const failed = after.shots.filter((s) => s.error);
  if (failed.length) throw new Error(`Capturing failed: ${failed.map((s) => `${s.page}: ${s.error}`).join('; ')}`);

  const [danger] = await rectsOf(`${servers.appUrl}/settings`, login, ['.danger']);
  const [overdue] = await rectsOf(`${servers.appUrl}/`, login, ['.card.overdue']);
  const shot = (page, r) => `${after.id}/${page}@${r.x},${r.y},${r.w},${r.h}`;
  cli(root, 'comment', '--shot', shot('settings', danger), '--as', 'reviewer',
    'The danger zone takes over the page. Make it a quiet link under the form, like in the sketch.');
  cli(root, 'comment', '--shot', shot('board', overdue), '--kind', 'suggestion',
    'The overdue edge and the Urgent badge use the same red, so an overdue task and an urgent one look alike at a glance. Use a darker red for overdue.');
}

async function main() {
  const opts = args();
  if (opts.help) {
    console.log('Usage: node demo/seed.js [--path ~/dev/redline-demo] [--reset]\n\nCreates the Orbit demo repository and fills redline with comments, sketches and screenshots.\nRun it again with --reset to start over.');
    return;
  }
  const root = opts.root;
  if (fs.existsSync(root) && !opts.reset) throw new Error(`${root} already exists. Run again with --reset to rebuild it.`);
  step('Removing the previous demo');
  await reset(root);
  step(`Creating the demo repository in ${root}`);
  makeRepo(root);
  step('Adding review comments');
  const { badgeId } = seedCode(root);
  step('Drawing sketches in imagination');
  const sketches = await seedSketches(root);
  if (sketches) await attachSketches(root, sketches, badgeId);
  step('Starting both versions of the app');
  const servers = await serve.start(root);
  try {
    await seedScreens(root, servers, sketches);
  } finally {
    servers.stop();
  }
  console.log(`\nDone. Open it with: redline ${root}`);
  console.log(`To take new screenshots, run "node ${path.join(__dirname, 'serve.js')}" first, so both versions of the app are running.`);
}

main().catch((err) => {
  console.error(`seed: ${err.message}`);
  process.exit(1);
});
