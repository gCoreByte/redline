'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const seed = require('./data/seed.json');
const tasks = require('./lib/tasks');
const views = require('./lib/views');

const PORT = Number(process.env.PORT) || 4810;
const COOKIE = `orbit_sid_${PORT}`;
const sessions = new Map();

function currentUser(req) {
  const m = new RegExp(`${COOKIE}=([a-f0-9]+)`).exec(req.headers.cookie || '');
  return m ? sessions.get(m[1]) || null : null;
}

function html(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(body);
}

function redirect(res, location, headers = {}) {
  res.writeHead(302, { Location: location, ...headers });
  res.end();
}

function readForm(req) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => resolve(new URLSearchParams(body)));
  });
}

async function route(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const user = currentUser(req);

  if (url.pathname === '/style.css') {
    res.writeHead(200, { 'Content-Type': 'text/css' });
    return res.end(fs.readFileSync(path.join(__dirname, 'public', 'style.css')));
  }
  if (url.pathname === '/login' && req.method === 'POST') {
    const form = await readForm(req);
    const found = seed.users.find((u) => u.email === form.get('email') && u.password === form.get('password'));
    if (!found) return html(res, 401, views.login('That email and password don\'t match.'));
    const sid = crypto.randomBytes(16).toString('hex');
    sessions.set(sid, found);
    return redirect(res, url.searchParams.get('back') || '/', { 'Set-Cookie': `${COOKIE}=${sid}; Path=/; HttpOnly` });
  }
  if (url.pathname === '/login') return html(res, 200, views.login());
  if (url.pathname === '/') return html(res, 200, views.board(tasks.byStatus(), user));

  const task = /^\/tasks\/(\d+)$/.exec(url.pathname);
  if (task) {
    const found = tasks.find(task[1]);
    return found ? html(res, 200, views.taskPage(found, user)) : html(res, 404, 'Not found');
  }
  const priority = /^\/tasks\/(\d+)\/priority$/.exec(url.pathname);
  if (priority && req.method === 'POST') {
    const form = await readForm(req);
    tasks.setPriority(priority[1], form.get('priority'));
    return redirect(res, `/tasks/${priority[1]}`);
  }
  if (url.pathname === '/settings') {
    if (!user) return redirect(res, `/login?back=${encodeURIComponent('/settings')}`);
    return html(res, 200, views.settings(user));
  }
  return html(res, 404, 'Not found');
}

http.createServer((req, res) => {
  route(req, res).catch((err) => html(res, 500, views.esc(err.message)));
}).listen(PORT, '127.0.0.1', () => console.log(`Orbit is running at http://localhost:${PORT}`));
