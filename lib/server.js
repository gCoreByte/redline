'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const gitLib = require('./git');
const store = require('./store');
const rounds = require('./rounds');
const history = require('./history');
const { HOME } = require('./config');
const { ClaudeRunner } = require('./claude');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const PROMPTS_DIR = path.join(__dirname, '..', 'claude');
const PAGES = { '/': 'index.html', '/history': 'history.html' };
const STATIC = {
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/history.js': ['history.js', 'text/javascript; charset=utf-8'],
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
const MAX_BODY = 1024 * 1024;
const REVIEW_TOOLS = ['Bash(redline list:*)', 'Bash(redline resolve:*)', 'Bash(redline reply:*)'];

class HttpError extends Error {

  constructor(status, message) {
    super(message);
    this.status = status;
  }

}

function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, 'Request body too large'));
        req.destroy();
      } else {
        chunks.push(chunk);
      }
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

const positiveInt = (value) => Number.isInteger(value) && value > 0;

async function promptFile(name) {
  const text = await fs.readFile(path.join(PROMPTS_DIR, name), 'utf8');
  return text.replace(/^---\n[\s\S]*?\n---\n/, '').replace('$ARGUMENTS', '').trim();
}

function createServer({ root, context, compare, config }) {
  const token = crypto.randomBytes(24).toString('hex');
  const runner = new ClaudeRunner({ root, config });
  const serverFile = path.join(root, gitLib.STORE_DIR, 'server.json');
  let info = null;
  let allowedHosts = new Set();

  async function loadWithInfo() {
    const data = await store.load(root);
    try {
      info = await gitLib.repoInfo(root, data.compare);
    } catch {
      data.compare = { mode: 'worktree', ref: null };
      info = await gitLib.repoInfo(root, data.compare);
    }
    return data;
  }

  async function mutate(fn) {
    const data = await loadWithInfo();
    const result = await fn(data);
    await store.save(root, data, info);
    return result;
  }

  async function review(since) {
    const data = await loadWithInfo();
    let files;
    let round = null;
    if (since && !info.target) {
      try {
        ({ files, round } = await rounds.collectSince(root, info, since, context));
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
      }
    }
    if (!files) files = await gitLib.collectDiffs(root, info, context);
    if (await store.reconcile(info, data)) await store.save(root, data, info);
    return {
      repo: info,
      files,
      comments: data.comments,
      viewed: data.viewed,
      rounds: await rounds.listRounds(root),
      view: { since: round ? round.n : null },
      claude: runner.snapshot(),
    };
  }

  async function createComment(body) {
    const text = typeof body.body === 'string' ? body.body.trim() : '';
    if (!text) throw new HttpError(422, 'Comment text is required');
    const file = typeof body.file === 'string' && body.file ? body.file : null;
    const side = body.side === 'old' ? 'old' : 'new';
    let startLine = null;
    let endLine = null;
    if (file && body.startLine != null) {
      if (!positiveInt(body.startLine) || !positiveInt(body.endLine) || body.endLine < body.startLine) {
        throw new HttpError(422, 'Invalid line range');
      }
      startLine = body.startLine;
      endLine = body.endLine;
    }
    return mutate(async (data) => {
      const now = new Date().toISOString();
      const comment = {
        id: store.newId(data.comments),
        file,
        oldFile: typeof body.oldFile === 'string' && body.oldFile ? body.oldFile : undefined,
        side,
        startLine,
        endLine,
        snippet: null,
        body: text,
        status: 'open',
        outdated: false,
        replies: [],
        createdAt: now,
        updatedAt: now,
      };
      if (file && startLine != null) comment.snippet = await store.snippetFor(info, comment);
      data.comments.push(comment);
      return comment;
    });
  }

  function updateComment(id, body) {
    return mutate((data) => {
      const c = store.findComment(data, id);
      if (!c) throw new HttpError(404, 'Comment not found');
      if (typeof body.body === 'string') {
        if (!body.body.trim()) throw new HttpError(422, 'Comment text is required');
        c.body = body.body.trim();
      }
      if (body.status === 'open' || body.status === 'resolved') c.status = body.status;
      if (typeof body.reply === 'string' && body.reply.trim()) {
        c.replies = c.replies || [];
        c.replies.push({ author: 'reviewer', body: body.reply.trim(), at: new Date().toISOString() });
      }
      c.updatedAt = new Date().toISOString();
      return c;
    });
  }

  function deleteComment(id) {
    return mutate((data) => {
      const before = data.comments.length;
      data.comments = data.comments.filter((c) => c.id !== id);
      if (data.comments.length === before) throw new HttpError(404, 'Comment not found');
      return { ok: true };
    });
  }

  function setViewed(body) {
    if (typeof body.path !== 'string') throw new HttpError(422, 'path is required');
    return mutate((data) => {
      if (body.viewed) data.viewed[body.path] = String(body.hash || '');
      else delete data.viewed[body.path];
      return { ok: true };
    });
  }

  async function setCompare(body) {
    const spec = { mode: body.mode, ref: typeof body.ref === 'string' ? body.ref.trim() : null };
    if (!['worktree', 'branch', 'commit'].includes(spec.mode)) throw new HttpError(422, 'Unknown comparison');
    if (spec.mode === 'worktree') spec.ref = null;
    try {
      await gitLib.repoInfo(root, spec);
    } catch (err) {
      throw new HttpError(422, err.message);
    }
    return mutate((data) => {
      data.compare = spec;
      return { ok: true };
    });
  }

  function clearResolved() {
    return mutate(async (data) => {
      const done = data.comments.filter((c) => c.status === 'resolved');
      await history.archive(info, done, 'cleared-resolved');
      data.comments = data.comments.filter((c) => c.status !== 'resolved');
      return { removed: done.length };
    });
  }

  function finishReview() {
    return mutate(async (data) => {
      const entry = await history.archive(info, data.comments, 'finished');
      const archived = data.comments.length;
      data.comments = [];
      data.viewed = {};
      await rounds.removeRounds(root);
      return { archived, historyId: entry && entry.id };
    });
  }

  async function startClaude(body) {
    const instructions = typeof body.instructions === 'string' ? body.instructions.trim() : '';
    if (body.kind === 'patterns') {
      const entries = await history.list();
      if (!entries.length) throw new HttpError(422, 'There are no archived reviews yet. Click Finish review on a review to archive it.');
      const prompt = [await promptFile('prompts/patterns.md'), instructions, '<review-comments>', history.digest(entries), '</review-comments>'].filter(Boolean).join('\n\n');
      await fs.mkdir(HOME, { recursive: true });
      return runner.start({
        kind: 'patterns',
        prompt,
        cwd: HOME,
        onDone: async (snap) => {
          if (snap.status === 'done' && snap.result) await history.writePatterns(snap.result);
        },
      });
    }

    const data = await loadWithInfo();
    if (!data.comments.some((c) => c.status !== 'resolved')) throw new HttpError(422, 'There are no open comments to send.');
    if (runner.snapshot().running) throw new HttpError(409, 'Claude is already running');
    await store.save(root, data, info);
    let round = null;
    if (!info.target) round = await rounds.createRound(root, info, 'Sent to Claude');
    const extra = instructions ? `Extra instructions from the reviewer:\n${instructions}` : '';
    const snap = runner.start({
      kind: 'review',
      prompt: [await promptFile('commands/redline.md'), extra].filter(Boolean).join('\n\n'),
      allowedTools: REVIEW_TOOLS,
      permissionMode: config.claude.permissionMode,
    });
    return { ...snap, round };
  }

  async function fingerprint() {
    const data = await loadWithInfo();
    let commentsStamp = 'none';
    try {
      const stat = await fs.stat(store.storePaths(root).comments);
      commentsStamp = `${stat.mtimeMs}:${stat.size}`;
    } catch {
      // no comments yet
    }
    const claude = runner.snapshot();
    return {
      files: await gitLib.fingerprint(root, info),
      comments: commentsStamp,
      compare: JSON.stringify(data.compare),
      claude: `${claude.status}:${claude.log.length}`,
    };
  }

  async function route(req, res) {
    const url = new URL(req.url, 'http://localhost');
    if (!allowedHosts.has(req.headers.host)) throw new HttpError(403, 'Unexpected Host header');

    if (req.method === 'GET' && PAGES[url.pathname]) {
      const html = await fs.readFile(path.join(PUBLIC_DIR, PAGES[url.pathname]), 'utf8');
      return send(res, 200, html.replace('__REDLINE_TOKEN__', token), 'text/html; charset=utf-8');
    }
    if (req.method === 'GET' && STATIC[url.pathname]) {
      const [file, type] = STATIC[url.pathname];
      return send(res, 200, await fs.readFile(path.join(PUBLIC_DIR, file), 'utf8'), type);
    }
    if (req.method === 'GET' && FONTS[url.pathname]) {
      res.writeHead(200, { 'Content-Type': 'font/woff2', 'Cache-Control': 'max-age=86400', 'X-Content-Type-Options': 'nosniff' });
      return res.end(await fs.readFile(path.join(FONT_DIR, FONTS[url.pathname])));
    }
    if (!url.pathname.startsWith('/api/')) throw new HttpError(404, 'Not found');
    if (req.headers['x-redline-token'] !== token) throw new HttpError(403, 'Missing or invalid token');

    const m = /^\/api\/comments\/([a-z0-9]+)$/.exec(url.pathname);
    const key = `${req.method} ${m ? '/api/comments/:id' : url.pathname}`;
    switch (key) {
      case 'GET /api/review': return send(res, 200, await review(Number(url.searchParams.get('since')) || null));
      case 'GET /api/fingerprint': return send(res, 200, await fingerprint());
      case 'GET /api/refs': return send(res, 200, await gitLib.refs(root));
      case 'POST /api/compare': return send(res, 200, await setCompare(await readBody(req)));
      case 'POST /api/comments': return send(res, 201, await createComment(await readBody(req)));
      case 'PATCH /api/comments/:id': return send(res, 200, await updateComment(m[1], await readBody(req)));
      case 'DELETE /api/comments/:id': return send(res, 200, await deleteComment(m[1]));
      case 'POST /api/viewed': return send(res, 200, await setViewed(await readBody(req)));
      case 'POST /api/clear-resolved': return send(res, 200, await clearResolved());
      case 'POST /api/finish': return send(res, 200, await finishReview());
      case 'POST /api/rounds': {
        await loadWithInfo();
        if (info.target) throw new HttpError(422, 'Review rounds only work when comparing against the working tree');
        return send(res, 201, await rounds.createRound(root, info, (await readBody(req)).label));
      }
      case 'GET /api/history': return send(res, 200, { entries: await history.list(), patterns: await history.readPatterns(), repo: path.basename(root) });
      case 'GET /api/claude': return send(res, 200, runner.snapshot());
      case 'POST /api/claude/start': return send(res, 202, await startClaude(await readBody(req)));
      case 'POST /api/claude/stop': return send(res, 200, runner.stop());
      default: throw new HttpError(404, 'Not found');
    }
  }

  const server = http.createServer((req, res) => {
    route(req, res).catch((err) => {
      const status = err.status || 500;
      if (status === 500) console.error(err);
      send(res, status, { error: err.message });
    });
  });

  function cleanup() {
    runner.stop();
    try {
      const current = JSON.parse(fsSync.readFileSync(serverFile, 'utf8'));
      if (current.pid === process.pid) fsSync.unlinkSync(serverFile);
    } catch {
      // already gone
    }
  }

  async function listen(port) {
    info = await gitLib.repoInfo(root, compare);
    await gitLib.excludeStoreDir(root);
    const data = await store.load(root);
    data.compare = info.compare;
    await store.save(root, data, info);
    for (let attempt = 0; attempt < 20; attempt++) {
      const tryPort = port === 0 ? 0 : port + attempt;
      try {
        await new Promise((resolve, reject) => {
          server.once('error', reject);
          server.listen(tryPort, '127.0.0.1', () => {
            server.off('error', reject);
            resolve();
          });
        });
        const actual = server.address().port;
        allowedHosts = new Set([`127.0.0.1:${actual}`, `localhost:${actual}`]);
        const url = `http://127.0.0.1:${actual}/`;
        await fs.writeFile(serverFile, `${JSON.stringify({ pid: process.pid, port: actual, url, root, startedAt: new Date().toISOString() }, null, 2)}\n`);
        return { port: actual, url, info };
      } catch (err) {
        if (err.code !== 'EADDRINUSE' || port === 0) throw err;
      }
    }
    throw new Error(`No free port found from ${port} to ${port + 19}`);
  }

  return { listen, cleanup, server };
}

module.exports = { createServer };
