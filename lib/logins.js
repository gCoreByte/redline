'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { HOME } = require('./config');

const FILE = () => path.join(HOME, 'logins.json');
const FIELDS = ['name', 'url', 'project', 'username', 'password', 'usernameSelector', 'passwordSelector', 'submitSelector'];

function invalid(message) {
  return Object.assign(new Error(message), { status: 422 });
}

async function readAll() {
  try {
    return JSON.parse(await fs.readFile(FILE(), 'utf8')).logins || [];
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

async function writeAll(logins) {
  await fs.mkdir(HOME, { recursive: true });
  const tmp = `${FILE()}.${process.pid}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify({ logins }, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(tmp, FILE());
  await fs.chmod(FILE(), 0o600);
}

function publicView(login) {
  const { password, ...rest } = login;
  return { ...rest, hasPassword: Boolean(password) };
}

function slug(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'login';
}

function clean(body, existing = {}) {
  const out = { ...existing };
  for (const key of FIELDS) {
    if (body[key] === undefined) continue;
    const value = typeof body[key] === 'string' ? body[key].trim() : '';
    if (key === 'password' && !value && existing.password) continue;
    if (value) out[key] = key === 'password' ? body[key] : value;
    else delete out[key];
  }
  if (!out.name) throw invalid('Give the login a name, for example "Admin on localhost".');
  if (!out.url) throw invalid('Give the URL of the sign-in page.');
  try {
    const u = new URL(out.url);
    if (!['http:', 'https:'].includes(u.protocol)) throw new Error('protocol');
  } catch {
    throw invalid('The sign-in URL must start with http:// or https://');
  }
  if (!out.username) throw invalid('Give the username or email to sign in with.');
  if (!out.password) throw invalid('Give the password to sign in with.');
  return out;
}

async function list({ project } = {}) {
  const all = (await readAll()).map(publicView);
  if (!project) return all;
  return all.filter((l) => !l.project || matchesProject(l.project, project));
}

function matchesProject(pattern, project) {
  const p = pattern.replace(/\/$/, '');
  return project === p || path.basename(project) === p || project.startsWith(`${p}/`);
}

async function get(id) {
  const login = (await readAll()).find((l) => l.id === id);
  if (!login) throw Object.assign(new Error(`No login with id ${id}. Run \`redline logins\` to see them.`), { status: 404 });
  return login;
}

async function create(body) {
  const logins = await readAll();
  const login = clean(body);
  const ids = new Set(logins.map((l) => l.id));
  let id = slug(login.name);
  for (let i = 2; ids.has(id); i++) id = `${slug(login.name)}-${i}`;
  const now = new Date().toISOString();
  logins.push({ id, ...login, createdAt: now, updatedAt: now });
  await writeAll(logins);
  return publicView(logins[logins.length - 1]);
}

async function update(id, body) {
  const logins = await readAll();
  const i = logins.findIndex((l) => l.id === id);
  if (i === -1) throw Object.assign(new Error(`No login with id ${id}`), { status: 404 });
  logins[i] = { ...clean(body, logins[i]), id, createdAt: logins[i].createdAt, updatedAt: new Date().toISOString() };
  await writeAll(logins);
  return publicView(logins[i]);
}

async function remove(id) {
  const logins = await readAll();
  const next = logins.filter((l) => l.id !== id);
  if (next.length === logins.length) throw Object.assign(new Error(`No login with id ${id}`), { status: 404 });
  await writeAll(next);
  return { ok: true };
}

function fillScript(login) {
  const data = JSON.stringify({
    username: login.username,
    password: login.password,
    userSel: login.usernameSelector || null,
    passSel: login.passwordSelector || null,
    submitSel: login.submitSelector || null,
  });
  return `(() => {
    const d = ${data};
    const visible = (el) => el && el.offsetParent !== null && !el.disabled && el.type !== 'hidden';
    const pass = d.passSel ? document.querySelector(d.passSel) : [...document.querySelectorAll('input[type=password]')].find(visible);
    if (!pass) return { ok: false, reason: 'no-password-field' };
    const scope = pass.form || document;
    let user = d.userSel ? document.querySelector(d.userSel) : null;
    if (!user) {
      const inputs = [...scope.querySelectorAll('input')].filter((el) => visible(el) && /^(text|email|tel|)$/.test(el.type || ''));
      const before = inputs.filter((el) => el.compareDocumentPosition(pass) & Node.DOCUMENT_POSITION_FOLLOWING);
      user = before[before.length - 1] || inputs[0] || null;
    }
    const set = (el, value) => {
      const proto = Object.getPrototypeOf(el);
      const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
      el.focus();
      setter.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    };
    if (user) set(user, d.username);
    set(pass, d.password);
    const submit = d.submitSel ? document.querySelector(d.submitSel)
      : scope.querySelector('button[type=submit], input[type=submit]') || [...scope.querySelectorAll('button')].find(visible);
    if (submit) submit.click();
    else if (pass.form) pass.form.requestSubmit ? pass.form.requestSubmit() : pass.form.submit();
    else return { ok: false, reason: 'no-submit' };
    return { ok: true, user: Boolean(user) };
  })()`;
}

const NEEDS_LOGIN = `(() => [...document.querySelectorAll('input[type=password]')].some((el) => el.offsetParent !== null))()`;

async function signIn(page, login, { here = false } = {}) {
  if (!here) await page.goto(login.url);
  if (!(await page.evaluate(NEEDS_LOGIN))) return { ok: true, already: true };
  const navigated = page.waitForNavigation(15000);
  const result = await page.evaluate(fillScript(login));
  if (!result.ok) {
    throw invalid(result.reason === 'no-password-field'
      ? `There's no password field on ${login.url}. Check the login's URL, or set its password selector.`
      : `redline couldn't find the sign-in button on ${login.url}. Set the login's submit selector.`);
  }
  await navigated;
  if (await page.evaluate(NEEDS_LOGIN)) {
    throw invalid(`Signing in as ${login.username} on ${login.url} didn't work: the sign-in form is still showing. Check the username and password, or set the login's selectors.`);
  }
  return { ok: true };
}

module.exports = { list, get, create, update, remove, signIn, publicView, NEEDS_LOGIN, matchesProject };
