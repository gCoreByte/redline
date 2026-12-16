'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { HOME } = require('./config');
const browserLib = require('./browser');
const otp = require('./otp');
const secrets = require('./secrets');

const FILE = () => path.join(HOME, 'logins.json');
const FIELDS = ['name', 'url', 'project', 'username', 'password', 'usernameSelector', 'passwordSelector', 'submitSelector'];

function invalid(message) {
  return Object.assign(new Error(message), { status: 422 });
}

async function readFile() {
  try {
    return JSON.parse(await fs.readFile(FILE(), 'utf8')).logins || [];
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

async function readAll() {
  const logins = await readFile();
  if (secrets.backend() !== 'keychain' || !logins.some((l) => l.password || l.otpSecret)) return logins;
  const moved = [];
  for (const login of logins) moved.push(login.password || login.otpSecret ? await stash(login) : login);
  await writeAll(moved);
  return moved;
}

async function stash(login) {
  if (secrets.backend() !== 'keychain') return login;
  const { password, otpSecret, hasOtp, ...rest } = login;
  await secrets.save(login.id, otpSecret ? { password, otpSecret } : { password });
  return { ...rest, keychain: true, hasOtp: Boolean(otpSecret) };
}

async function hydrate(login) {
  if (!login.keychain) return login;
  const { keychain, hasOtp, ...rest } = login;
  return { ...rest, ...(await secrets.load(login.id)) };
}

async function writeAll(logins) {
  await fs.mkdir(HOME, { recursive: true });
  const tmp = `${FILE()}.${process.pid}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify({ logins }, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(tmp, FILE());
  await fs.chmod(FILE(), 0o600);
}

function publicView(login) {
  const { password, otpSecret, keychain, hasOtp, ...rest } = login;
  return { ...rest, hasPassword: Boolean(password || keychain), hasOtp: Boolean(otpSecret || hasOtp) };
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
  if (body.clearOtp === true || body.clearOtp === 'true') {
    delete out.otpSecret;
  } else if (typeof body.otpSecret === 'string' && body.otpSecret.trim()) {
    out.otpSecret = otp.parseSecret(body.otpSecret);
  }
  if (body.steps !== undefined) {
    const steps = browserLib.cleanSteps(body.steps);
    if (steps.length) out.steps = steps;
    else delete out.steps;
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
  if (out.steps && out.steps.some((s) => s.includes(out.password))) {
    throw invalid('Write {password} in the steps instead of the password itself, so it stays hidden.');
  }
  if (out.steps && out.steps.some((s) => s.includes('{otp}')) && !out.otpSecret) {
    throw invalid('The steps use {otp}, so add the one-time code secret too.');
  }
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
  return hydrate(login);
}

async function create(body) {
  const logins = await readAll();
  const login = clean(body);
  const ids = new Set(logins.map((l) => l.id));
  let id = slug(login.name);
  for (let i = 2; ids.has(id); i++) id = `${slug(login.name)}-${i}`;
  const now = new Date().toISOString();
  logins.push(await stash({ id, ...login, createdAt: now, updatedAt: now }));
  await writeAll(logins);
  return publicView(logins[logins.length - 1]);
}

async function update(id, body) {
  const logins = await readAll();
  const i = logins.findIndex((l) => l.id === id);
  if (i === -1) throw Object.assign(new Error(`No login with id ${id}`), { status: 404 });
  logins[i] = await stash({ ...clean(body, await hydrate(logins[i])), id, createdAt: logins[i].createdAt, updatedAt: new Date().toISOString() });
  await writeAll(logins);
  return publicView(logins[i]);
}

async function remove(id) {
  const logins = await readAll();
  const next = logins.filter((l) => l.id !== id);
  if (next.length === logins.length) throw Object.assign(new Error(`No login with id ${id}`), { status: 404 });
  await writeAll(next);
  if (secrets.backend() === 'keychain') await secrets.remove(id);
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

function signInPage(login) {
  try {
    const u = new URL(login.url);
    return `${u.origin}${u.pathname.replace(/\/$/, '')}`;
  } catch {
    return null;
  }
}

async function needsSignIn(page, login) {
  if (await page.evaluate(NEEDS_LOGIN)) return true;
  const at = login && signInPage(login);
  if (!at) return false;
  return page.evaluate(`(location.origin + location.pathname).replace(/\\/$/, '') === ${JSON.stringify(at)}`);
}

async function signInWithSteps(page, login) {
  const fill = async (text) => {
    let out = text.replace(/\{username\}/g, login.username).replace(/\{password\}/g, login.password);
    if (out.includes('{otp}')) out = out.replace(/\{otp\}/g, await currentCode(login));
    return out;
  };
  for (const line of login.steps) {
    const step = browserLib.parseStep(line);
    try {
      if (step.action === 'press') await page.press(step.key);
      else await page.runStep(step.text != null ? { ...step, text: await fill(step.text) } : step);
    } catch (err) {
      throw invalid(`Signing in as ${login.username} failed at step "${line}": ${err.message}`);
    }
  }
  await page.settle(10000);
  if (login.otpSecret && !login.steps.some((s) => s.includes('{otp}'))) await fillOtp(page, login);
  if (await needsSignIn(page, login)) {
    throw invalid(`Signing in as ${login.username} on ${login.url} didn't work: the sign-in page is still showing after the steps. Check the steps, username and password.`);
  }
  return { ok: true };
}

async function currentCode(login) {
  if (!login.otpSecret) throw invalid(`The login ${login.name} has no one-time code secret.`);
  let { code, waitMs } = otp.freshCode(login.otpSecret);
  if (waitMs) {
    await new Promise((r) => { setTimeout(r, waitMs); });
    code = otp.freshCode(login.otpSecret).code;
  }
  return code;
}

const OTP_SELECTOR = ['input[autocomplete="one-time-code"]', 'input[name*="otp" i]', 'input[id*="otp" i]', 'input[name*="mfa" i]', 'input[name*="2fa" i]', 'input[name*="code" i]', 'input[id*="code" i]'].join(', ');

const OTP_FIELD = `(() => {
  const sel = ${JSON.stringify(OTP_SELECTOR)};
  return [...document.querySelectorAll(sel)].some((el) => el.offsetParent !== null && !el.disabled && el.type !== 'hidden');
})()`;

function otpFillScript(code) {
  return `(() => {
    const sel = ${JSON.stringify(OTP_SELECTOR)};
    const field = [...document.querySelectorAll(sel)].find((el) => el.offsetParent !== null && !el.disabled && el.type !== 'hidden');
    if (!field) return { ok: false };
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set;
    field.focus();
    setter.call(field, ${JSON.stringify(code)});
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
    const scope = field.form || document;
    const submit = scope.querySelector('button[type=submit], input[type=submit]') || [...scope.querySelectorAll('button')].find((el) => el.offsetParent !== null);
    if (submit) submit.click();
    else if (field.form) field.form.requestSubmit();
    return { ok: true };
  })()`;
}

async function fillOtp(page, login) {
  await page.settle(10000);
  if (!(await page.evaluate(OTP_FIELD))) return;
  if (!login.otpSecret) {
    throw invalid(`${login.url} asks for a one-time code after the password. Add the login's one-time code secret.`);
  }
  const navigated = page.waitForNavigation(15000);
  await page.evaluate(otpFillScript(await currentCode(login)));
  await navigated;
  await page.settle(10000);
  if (await page.evaluate(OTP_FIELD)) {
    throw invalid(`Signing in as ${login.username} on ${login.url} didn't work: the one-time code was not accepted. Check the login's one-time code secret.`);
  }
}

async function signIn(page, login, { here = false } = {}) {
  if (!here) await page.goto(login.url);
  if (login.steps && login.steps.length) {
    if (!here && !(await needsSignIn(page, login))) return { ok: true, already: true };
    return signInWithSteps(page, login);
  }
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
  await fillOtp(page, login);
  return { ok: true };
}

module.exports = { list, get, create, update, remove, signIn, needsSignIn, publicView, NEEDS_LOGIN, matchesProject };
