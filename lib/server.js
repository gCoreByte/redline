'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { createRepoApp } = require('./repo-app');
const { createSetApp } = require('./set-app');
const { createHub } = require('./hub');
const { writeHubFile, removeHubFileSync } = require('./hubfile');
const agents = require('./agents');
const { HttpError, send, redirect, readBody, isLocalHost } = require('./http');
const { version } = require('../package.json');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const helpLib = require('./help');
const STATIC = {
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/history.js': ['history.js', 'text/javascript; charset=utf-8'],
  '/screens.js': ['screens.js', 'text/javascript; charset=utf-8'],
  '/hub.js': ['hub.js', 'text/javascript; charset=utf-8'],
  '/help.js': ['help.js', 'text/javascript; charset=utf-8'],
  '/common.js': ['common.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};
const FONT_DIR = path.dirname(require.resolve('@gitlab/fonts/package.json'));
const FONTS = {
  '/fonts/GitLabSans.woff2': 'gitlab-sans/GitLabSans.woff2',
  '/fonts/GitLabSans-Italic.woff2': 'gitlab-sans/GitLabSans-Italic.woff2',
  '/fonts/GitLabMono.woff2': 'gitlab-mono/GitLabMono.woff2',
  '/fonts/GitLabMono-Italic.woff2': 'gitlab-mono/GitLabMono-Italic.woff2',
};

function createServer({ mode, root, roots, context, config, agent = null }) {
  const token = crypto.randomBytes(24).toString('hex');
  const hub = mode === 'hub' ? createHub({ roots }) : null;
  const apps = new Map();
  const setApps = new Map();
  const baseFeatures = [agent ? 'agent' : null, hub ? 'hub' : null, process.env.REDLINE_DOCKER ? null : 'sketches', process.env.REDLINE_DOCKER ? null : 'screens'].filter(Boolean);
  const agentInfo = agents.info(agent, config);
  const attr = (value) => String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  function appFor(repoRoot) {
    if (!apps.has(repoRoot)) apps.set(repoRoot, createRepoApp({ root: repoRoot, context, config, agent }));
    return apps.get(repoRoot);
  }
  function setAppFor(setId) {
    if (!setApps.has(setId)) setApps.set(setId, createSetApp({ setId, hub, appFor, config, agent }));
    return setApps.get(setId);
  }
  const single = mode === 'hub' ? null : appFor(root);

  async function page(res, file, base, extra = []) {
    const html = await fs.readFile(path.join(PUBLIC_DIR, file), 'utf8');
    send(res, 200, html
      .replace('__REDLINE_TOKEN__', token)
      .replace('__REDLINE_BASE__', base)
      .replace('__REDLINE_FEATURES__', [...baseFeatures, ...extra].join(','))
      .replace('__REDLINE_AGENT__', attr(JSON.stringify(agentInfo)))
      .replaceAll('__AGENT_NAME__', attr(agent ? agent.name : 'your agent')), 'text/html; charset=utf-8');
  }

  async function openRepo(inputPath, compare) {
    const { root: repoRoot, id } = await hub.register(inputPath);
    if (compare && compare.mode) await appFor(repoRoot).core.setCompare(compare);
    return { id, url: `/r/${id}/` };
  }

  async function hubApi(req, res, url) {
    const { pathname } = url;
    const setMatch = /^\/api\/hub\/sets\/([a-z0-9-]+)$/.exec(pathname);
    if (req.method === 'GET' && pathname === '/api/hub/repos') return send(res, 200, await hub.list({ force: url.searchParams.get('rescan') === '1' }));
    if (req.method === 'POST' && pathname === '/api/hub/open') {
      const body = await readBody(req);
      return send(res, 200, await openRepo(body.path, body.compare));
    }
    if (req.method === 'POST' && pathname === '/api/hub/sets') {
      const body = await readBody(req);
      const paths = [];
      for (const id of Array.isArray(body.ids) ? body.ids : []) {
        const p = await hub.resolve(id);
        if (!p) throw new HttpError(422, `Unknown repository ${id}`);
        paths.push(p);
      }
      for (const p of Array.isArray(body.paths) ? body.paths : []) paths.push(p);
      const set = await hub.createSet({ name: body.name, paths });
      return send(res, 201, { id: set.id, name: set.name, url: `/s/${set.id}/` });
    }
    if (req.method === 'DELETE' && setMatch) {
      setApps.get(setMatch[1])?.cleanup();
      setApps.delete(setMatch[1]);
      return send(res, 200, await hub.deleteSet(setMatch[1]));
    }
    throw new HttpError(404, 'Not found');
  }

  function requireToken(req) {
    if (req.headers['x-redline-token'] !== token) throw new HttpError(403, 'Missing or invalid token');
  }

  async function repoRoute(req, res, app, base, sub, url) {
    if (req.method === 'GET' && (sub === '/' || sub === '')) return page(res, 'index.html', base);
    if (req.method === 'GET' && sub === '/history') return page(res, 'history.html', base);
    if (req.method === 'GET' && sub === '/screens') return page(res, 'screens.html', base);
    if (sub.startsWith('/api/')) {
      requireToken(req);
      return app.handleApi(req, res, sub.slice(4), url);
    }
    throw new HttpError(404, 'Not found');
  }

  async function route(req, res) {
    if (!isLocalHost(req.headers.host)) throw new HttpError(403, 'Unexpected Host header');
    const url = new URL(req.url, 'http://localhost');
    const { pathname } = url;

    if (req.method === 'POST' && pathname === '/api/agent-permission') {
      return send(res, 200, await agents.handlePermissionRequest(req.headers['x-redline-run'], await readBody(req)));
    }
    if (req.method === 'GET' && STATIC[pathname]) {
      const [file, type] = STATIC[pathname];
      return send(res, 200, await fs.readFile(path.join(PUBLIC_DIR, file), 'utf8'), type);
    }
    if (req.method === 'GET' && FONTS[pathname]) {
      res.writeHead(200, { 'Content-Type': 'font/woff2', 'Cache-Control': 'max-age=86400', 'X-Content-Type-Options': 'nosniff' });
      return res.end(await fs.readFile(path.join(FONT_DIR, FONTS[pathname])));
    }

    if (single) return repoRoute(req, res, single, '', pathname, url);

    if (req.method === 'GET' && pathname === '/') return page(res, 'hub.html', '');
    if (req.method === 'GET' && pathname === '/help') return page(res, 'help.html', '');
    if (req.method === 'GET' && pathname === '/api/help') return send(res, 200, await helpLib.helpData());
    if (req.method === 'GET' && pathname === '/api/ping') {
      return send(res, 200, { redline: true, version, roots: hub.roots, docker: Boolean(process.env.REDLINE_DOCKER), agent: agent ? agent.name : null });
    }
    if (pathname.startsWith('/api/hub/')) {
      requireToken(req);
      return hubApi(req, res, url);
    }
    const s = /^\/s\/([a-z0-9-]+)(\/.*)?$/.exec(pathname);
    if (s) {
      if (!(await hub.getSet(s[1]))) throw new HttpError(404, 'No such review set');
      if (s[2] === undefined) return redirect(res, `/s/${s[1]}/`);
      const sub = s[2];
      if (req.method === 'GET' && sub === '/') return page(res, 'index.html', `/s/${s[1]}`, ['set']);
      if (req.method === 'GET' && sub === '/history') return page(res, 'history.html', `/s/${s[1]}`, ['set']);
      if (sub.startsWith('/api/')) {
        requireToken(req);
        return setAppFor(s[1]).handleApi(req, res, sub.slice(4), url);
      }
      throw new HttpError(404, 'Not found');
    }
    const m = /^\/r\/([^/]+)(\/.*)?$/.exec(pathname);
    if (m) {
      const repoRoot = await hub.resolve(m[1]);
      if (!repoRoot) throw new HttpError(404, 'No such repository under the configured roots');
      if (m[2] === undefined) return redirect(res, `/r/${m[1]}/`);
      return repoRoute(req, res, appFor(repoRoot), `/r/${m[1]}`, m[2], url);
    }
    throw new HttpError(404, 'Not found');
  }

  const server = http.createServer((req, res) => {
    route(req, res).catch((err) => {
      const status = err.status || 500;
      if (status === 500) console.error(err);
      if (!res.headersSent) send(res, status, { error: err.message });
      else res.end();
    });
  });

  async function listen({ port, host }) {
    for (let attempt = 0; attempt < 20; attempt++) {
      const tryPort = port === 0 ? 0 : port + attempt;
      try {
        await new Promise((resolve, reject) => {
          server.once('error', reject);
          server.listen(tryPort, host, () => {
            server.off('error', reject);
            resolve();
          });
        });
        const actual = server.address().port;
        const url = process.env.REDLINE_PUBLIC_URL || `http://127.0.0.1:${actual}/`;
        if (agent) agents.setPermissionEndpoint(`http://127.0.0.1:${actual}/api/agent-permission`);
        if (single) await single.writeServerFile({ port: actual, url });
        if (hub) {
          await writeHubFile({
            url,
            token,
            roots: hub.roots,
            docker: Boolean(process.env.REDLINE_DOCKER),
            launchd: Boolean(process.env.REDLINE_LAUNCHD),
            version,
          });
        }
        return { port: actual, url };
      } catch (err) {
        if (err.code !== 'EADDRINUSE' || port === 0) throw err;
      }
    }
    throw new Error(`No free port found from ${port} to ${port + 19}`);
  }

  function cleanup() {
    for (const app of apps.values()) app.cleanup();
    for (const app of setApps.values()) app.cleanup();
    if (hub) removeHubFileSync(token);
  }

  return { listen, cleanup, server, single, hub };
}

module.exports = { createServer };
