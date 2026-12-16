'use strict';

const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const gitLib = require('./git');
const store = require('./store');
const rounds = require('./rounds');
const history = require('./history');
const contextLib = require('./context');
const { HOME } = require('./config');
const agents = require('./agents');
const { HttpError, send, readBody } = require('./http');
const imaginationLib = require('./imagination');
const screens = require('./screens');
const logins = require('./logins');

const PROMPTS_DIR = path.join(__dirname, '..', 'prompts');

async function promptFile(name) {
  const text = await fs.readFile(path.join(PROMPTS_DIR, name), 'utf8');
  return text.replace(/^---\n[\s\S]*?\n---\n/, '').replace('$ARGUMENTS', '').trim();
}

function createRepoApp({ root, context, config, agent }) {
  const runner = agent ? new agents.AgentRunner({ root, config }) : null;
  const imagination = imaginationLib.createClient(config);
  const serverFile = store.storePaths(root).server;
  let info = null;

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

  function mutate(fn) {
    return store.withLock(root, async () => {
      const data = await loadWithInfo();
      const result = await fn(data);
      await store.save(root, data, info);
      return result;
    });
  }

  const agentSnapshot = () => (runner ? runner.snapshot() : { status: 'disabled', log: [] });

  function ensureIdle() {
    if (runner.snapshot().running) throw new HttpError(409, `${agent.name} is already running`);
  }

  async function guardEdits(task) {
    if (agent.editsEnforced) return task;
    const before = JSON.stringify(await gitLib.fingerprint(root, info));
    return {
      ...task,
      onDone: async () => {
        if (JSON.stringify(await gitLib.fingerprint(root, info)) !== before) {
          runner.note(`${agent.name} changed files in a run that should only add comments. Check the changes before you keep them.`);
        }
      },
    };
  }

  async function review(since) {
    await loadWithInfo();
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
    const fresh = await store.withLock(root, async () => {
      const latest = await store.load(root);
      if (await store.reconcile(info, latest) && latest.comments.length) await store.save(root, latest, info);
      return latest;
    });
    const skip = new Set(files.flatMap((f) => [f.path, f.oldPath]).filter(Boolean));
    if (round) for (const f of await gitLib.listChanges(root, info)) skip.add(f.path);
    const extra = await contextLib.contextFiles(root, info, { comments: fresh.comments, pinned: fresh.pinned || [], skip, context: Math.max(context, 3) });
    const sketchIds = [...(fresh.sketches || []).map((sk) => sk.id), ...fresh.comments.map((c) => c.sketch && c.sketch.id)];
    return {
      repo: info,
      files: [...files, ...extra],
      comments: fresh.comments,
      sketches: fresh.sketches || [],
      sketchInfo: await imagination.describe(sketchIds),
      viewed: fresh.viewed,
      rounds: await rounds.listRounds(root),
      view: { since: round ? round.n : null },
      agent: agentSnapshot(),
    };
  }

  async function createComment(body) {
    const fields = { ...body, author: 'reviewer', kind: undefined, strict: false, shot: undefined };
    if (body.shot && typeof body.shot === 'object') {
      const capture = await screens.getCapture(root, String(body.shot.capture || ''));
      fields.shot = screens.shotRef(root, capture, body.shot, await screens.readConfig(root));
      fields.file = null;
    }
    return mutate((data) => store.addComment(data, info, fields));
  }

  function updateComment(id, body) {
    return mutate(async (data) => {
      const c = store.findComment(data, id);
      if (!c) throw new HttpError(404, 'Comment not found');
      if (typeof body.body === 'string') {
        if (!body.body.trim()) throw new HttpError(422, 'Comment text is required');
        c.body = body.body.trim();
      }
      if (body.status === 'open' || body.status === 'resolved') {
        await store.reconcile(info, data);
        await store.setStatus(info, c, body.status, 'reviewer');
      }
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

  async function setPinned(body) {
    if (typeof body.path !== 'string' || !body.path.trim()) throw new HttpError(422, 'path is required');
    const file = path.posix.normalize(body.path.trim()).replace(/^\.\//, '');
    if (file.startsWith('/') || file === '..' || file.startsWith('../')) throw new HttpError(422, 'Give a path inside the repository');
    return mutate(async (data) => {
      const pinned = new Set(data.pinned || []);
      if (body.pinned === false) {
        pinned.delete(file);
      } else {
        if (await gitLib.readSide(root, info, file, 'new') == null) throw new HttpError(422, `${file} isn't a file in this repository`);
        pinned.add(file);
      }
      data.pinned = [...pinned].sort();
      return { pinned: data.pinned };
    });
  }

  function sketchTitle(base) {
    const title = String(base || '').replace(/\s+/g, ' ').trim();
    return (title.length > 80 ? `${title.slice(0, 77)}...` : title) || `${path.basename(root)} sketch`;
  }

  async function sketchRef(body, fallbackTitle, source) {
    if (typeof body.id === 'string' && body.id.trim()) {
      const full = await imagination.get(body.id.trim());
      return { id: full.meta.id, title: full.meta.title };
    }
    const meta = await imagination.create({ title: sketchTitle(body.title || fallbackTitle), source });
    return { id: meta.id, title: meta.title };
  }

  async function attachSketch(body) {
    await loadWithInfo();
    const ref = await sketchRef(body, `${info.name} sketch`, { app: 'redline', repo: info.name, root, branch: info.branch });
    return mutate((data) => {
      data.sketches = data.sketches || [];
      if (!data.sketches.some((sk) => sk.id === ref.id)) data.sketches.push({ ...ref, addedAt: new Date().toISOString() });
      return { sketch: ref, url: imagination.sketchUrl(ref.id), sketches: data.sketches };
    });
  }

  function detachSketch(id) {
    return mutate((data) => {
      data.sketches = (data.sketches || []).filter((sk) => sk.id !== id);
      return { sketches: data.sketches };
    });
  }

  async function linkCommentSketch(id, body) {
    const current = await store.load(root);
    const c = store.findComment(current, id);
    if (!c) throw new HttpError(404, 'Comment not found');
    if (c.sketch && !body.id) return { sketch: c.sketch, url: imagination.sketchUrl(c.sketch.id), comment: c };
    const where = c.file ? `${c.file}${c.startLine != null ? `:${c.startLine}` : ''}: ` : '';
    const source = { app: 'redline', repo: path.basename(root), root, file: c.file, line: c.startLine, commentId: c.id };
    const ref = await sketchRef(body, `${where}${firstLine(c.body)}`, source);
    return mutate((data) => {
      const target = store.findComment(data, id);
      if (!target) throw new HttpError(404, 'Comment not found');
      target.sketch = ref;
      target.updatedAt = new Date().toISOString();
      return { sketch: ref, url: imagination.sketchUrl(ref.id), comment: target };
    });
  }

  function unlinkCommentSketch(id) {
    return mutate((data) => {
      const c = store.findComment(data, id);
      if (!c) throw new HttpError(404, 'Comment not found');
      delete c.sketch;
      c.updatedAt = new Date().toISOString();
      return c;
    });
  }

  async function repoFiles() {
    await loadWithInfo();
    return { files: await contextLib.listFiles(root, info) };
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
      data.pinned = [];
      data.sketches = [];
      await rounds.removeRounds(root);
      await screens.clearCaptures(root);
      return { archived, historyId: entry && entry.id };
    });
  }

  async function createRound(body) {
    await loadWithInfo();
    if (info.target) throw new HttpError(422, 'Review rounds only work when comparing against the working tree');
    return rounds.createRound(root, info, body.label);
  }

  async function startAgent(body) {
    if (!runner) throw new HttpError(422, 'Running an agent from redline is turned off here. Copy the prompt from the ⋯ menu and paste it into your agent instead.');
    const instructions = typeof body.instructions === 'string' ? body.instructions.trim() : '';
    if (body.kind === 'patterns') {
      const entries = await history.list();
      if (!entries.length) throw new HttpError(422, 'There are no archived reviews yet. Click Finish review on a review to archive it.');
      const prompt = [await promptFile('tasks/patterns.md'), instructions, '<review-comments>', history.digest(entries), '</review-comments>'].filter(Boolean).join('\n\n');
      await fs.mkdir(HOME, { recursive: true });
      ensureIdle();
      return runner.start(agent, {
        kind: 'patterns',
        prompt,
        cwd: HOME,
        edits: false,
        onDone: async (snap) => {
          if (snap.status === 'done' && snap.result) await history.writePatterns(snap.result);
        },
      });
    }

    if (body.kind === 'audit') return startAudit(body, instructions);
    if (body.kind === 'sketch') return startSketchBuild(body, instructions);
    if (body.kind === 'pages' || body.kind === 'look') return startScreens(body, instructions);

    await store.withLock(root, async () => {
      const data = await loadWithInfo();
      if (!data.comments.some((c) => c.status !== 'resolved')) throw new HttpError(422, 'There are no open comments to send.');
      ensureIdle();
      await store.save(root, data, info);
    });
    let round = null;
    if (!info.target) round = await rounds.createRound(root, info, `Sent to ${agent.name}`);
    const extra = instructions ? `Extra instructions from the reviewer:\n${instructions}` : '';
    const mode = agent.resolveMode(body.permissionMode, 'review', config);
    const mcpServers = (await imagination.mcpServer()) || {};
    const screensDir = screens.paths(root).dir;
    await fs.mkdir(screensDir, { recursive: true });
    const snap = runner.start(agent, {
      kind: 'review',
      mode,
      prompt: [await promptFile('commands/redline.md'), agent.permissionNote(mode, 'this repository'), extra].filter(Boolean).join('\n\n'),
      commands: [...agents.COMMENT_COMMANDS, ...agents.SCREEN_COMMANDS],
      readDirs: [screensDir],
      mcpTools: mcpServers.imagination ? [...imaginationLib.READ_TOOLS, ...imaginationLib.COMMENT_TOOLS] : [],
      mcpServers,
    });
    return { ...snap, round };
  }

  async function startSketchBuild(body, instructions) {
    if (typeof body.sketchId === 'string' && body.sketchId) await attachSketch({ id: body.sketchId });
    const data = await loadWithInfo();
    if (!(data.sketches || []).length) throw new HttpError(422, 'Attach a sketch first.');
    ensureIdle();
    const mcpServers = await imagination.mcpServer();
    if (!mcpServers) throw new HttpError(422, `imagination isn't set up on this machine, so ${agent.name} can't read the sketches.`);
    let round = null;
    if (!info.target) round = await rounds.createRound(root, info, `Sketch sent to ${agent.name}`);
    const mode = agent.resolveMode(body.permissionMode, 'sketch', config);
    const list = data.sketches.map((sk) => `- ${sk.title ? `"${sk.title}" ` : ''}(id \`${sk.id}\`)`).join('\n');
    const extra = instructions ? `Extra instructions from the reviewer:\n${instructions}` : '';
    const snap = runner.start(agent, {
      kind: 'sketch',
      mode,
      prompt: [await promptFile('tasks/sketch.md'), `Sketches:\n${list}`, agent.permissionNote(mode, 'this repository'), extra].filter(Boolean).join('\n\n'),
      commands: agents.COMMENT_COMMANDS,
      mcpTools: [...imaginationLib.READ_TOOLS, ...imaginationLib.COMMENT_TOOLS],
      mcpServers,
    });
    return { ...snap, round };
  }

  async function startScreens(body, instructions) {
    await loadWithInfo();
    ensureIdle();
    const looking = body.kind === 'look';
    const captures = await screens.listCaptures(root);
    if (looking && !captures.length) throw new HttpError(422, 'Capture the pages first.');
    if (!looking && !(await gitLib.listChanges(root, info)).length) throw new HttpError(422, 'There are no changes to find pages for.');
    const mode = agent.resolveMode(body.permissionMode, body.kind, config);
    const extra = instructions ? `Extra instructions from the reviewer:\n${instructions}` : '';
    await fs.mkdir(screens.paths(root).dir, { recursive: true });
    const latest = looking ? screens.latestShots(await screens.readConfig(root), captures).filter((s) => s.file) : [];
    const context = latest.length
      ? `Look at the newest screenshot of each page. They can come from different captures, because the reviewer retakes only the pages that changed:\n${latest.map((s) => `- ${s.page} (${s.name}), shot ref \`${s.capture}/${s.page}\`: \`${screens.imageFile(root, s.capture, s.page)}\``).join('\n')}`
      : '';
    const mcpServers = looking ? ((await imagination.mcpServer()) || {}) : {};
    return runner.start(agent, await guardEdits({
      kind: body.kind,
      mode,
      mcpServers,
      prompt: [await promptFile(looking ? 'tasks/screens-review.md' : 'tasks/screens-pages.md'), context, agent.auditNote(mode, 'this repository'), extra].filter(Boolean).join('\n\n'),
      commands: [...agents.AUDIT_COMMANDS, ...agents.SCREEN_COMMANDS],
      readDirs: [screens.paths(root).dir],
      mcpTools: mcpServers.imagination ? imaginationLib.READ_TOOLS : [],
      edits: false,
    }));
  }

  async function screensState() {
    const data = await loadWithInfo();
    const base = await screens.state(root, root);
    const ids = base.config.pages.map((p) => p.sketch && p.sketch.id).filter(Boolean);
    let sketches = null;
    if (!process.env.REDLINE_DOCKER) {
      try {
        sketches = (await imagination.list()).map((sk) => ({ id: sk.id, title: sk.title, updatedAt: sk.updatedAt }));
      } catch {
        sketches = null;
      }
    }
    return {
      ...base,
      comments: data.comments.filter((c) => c.shot),
      sketches,
      sketchInfo: sketches ? await imagination.describe(ids) : {},
      repo: info,
      agent: agentSnapshot(),
    };
  }

  async function setPageSketch(id, body) {
    const config = await screens.readConfig(root);
    const page = config.pages.find((p) => p.id === id);
    if (!page) throw new HttpError(404, `No page ${id}`);
    if (!body.id && !body.new) return screens.updatePage(root, id, { sketch: null });
    await loadWithInfo();
    const ref = body.new
      ? await imagination.create({ title: `${page.name} (${info.name})`, source: { app: 'redline', repo: info.name, root, page: page.path } })
      : (await imagination.get(String(body.id))).meta;
    const updated = await screens.updatePage(root, id, { sketch: { id: ref.id, title: ref.title } });
    return { page: updated, url: imagination.sketchUrl(ref.id) };
  }

  async function sendImage(res, captureId, page) {
    let png;
    try {
      png = await fs.readFile(screens.imageFile(root, captureId, page));
    } catch {
      throw new HttpError(404, 'No such screenshot');
    }
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
    res.end(png);
  }

  async function screensApi(req, res, apiPath) {
    const parts = apiPath.split('/').filter(Boolean);
    const [, what, id, extra] = parts;
    const m = req.method;
    if (what === 'image' && m === 'GET') return sendImage(res, id, extra);
    if (!what && m === 'GET') return send(res, 200, await screensState());
    if (what === 'settings' && m === 'POST') return send(res, 200, await screens.saveSettings(root, await readBody(req)));
    if (what === 'pages' && !id && m === 'POST') return send(res, 201, await screens.addPage(root, await readBody(req)));
    if (what === 'pages' && id && extra === 'sketch' && m === 'POST') return send(res, 200, await setPageSketch(id, await readBody(req)));
    if (what === 'pages' && id && m === 'PATCH') return send(res, 200, await screens.updatePage(root, id, await readBody(req)));
    if (what === 'pages' && id && m === 'DELETE') return send(res, 200, await screens.removePage(root, id));
    if (what === 'suggestions' && id && m === 'DELETE') return send(res, 200, await screens.dismissSuggestion(root, id));
    if (what === 'capture' && m === 'POST') {
      const body = await readBody(req);
      return send(res, 201, await screens.capture(root, { reference: Boolean(body.reference), label: body.label, only: Array.isArray(body.only) ? body.only : null, config }));
    }
    if (what === 'captures' && id && m === 'DELETE') return send(res, 200, await screens.removeCapture(root, id));
    throw new HttpError(404, 'Not found');
  }

  async function loginsApi(req, res, apiPath) {
    const id = apiPath.split('/')[2];
    if (req.method === 'GET' && !id) return send(res, 200, { logins: await logins.list() });
    if (req.method === 'POST' && !id) return send(res, 201, await logins.create(await readBody(req)));
    if (req.method === 'PATCH' && id) return send(res, 200, await logins.update(id, await readBody(req)));
    if (req.method === 'DELETE' && id) return send(res, 200, await logins.remove(id));
    throw new HttpError(404, 'Not found');
  }

  async function startAudit(body, instructions) {
    await loadWithInfo();
    ensureIdle();
    if (!(await gitLib.listChanges(root, info)).length) throw new HttpError(422, 'There are no changes to review.');
    const mode = agent.resolveMode(body.permissionMode, 'audit', config);
    const extra = instructions ? `Extra instructions from the reviewer:\n${instructions}` : '';
    return runner.start(agent, await guardEdits({
      kind: 'audit',
      mode,
      prompt: [await promptFile('commands/redline-review.md'), agent.auditNote(mode, 'this repository'), extra].filter(Boolean).join('\n\n'),
      commands: agents.AUDIT_COMMANDS,
      edits: false,
    }));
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
    const run = agentSnapshot();
    const sketchIds = [...(data.sketches || []).map((sk) => sk.id), ...data.comments.map((c) => c.sketch && c.sketch.id).filter(Boolean)];
    return {
      screens: await screens.stamp(root),
      sketches: await imagination.stamp(sketchIds),
      files: await gitLib.fingerprint(root, info),
      comments: commentsStamp,
      compare: JSON.stringify(data.compare),
      agent: `${run.status}:${run.log.length}`,
    };
  }

  async function handleApi(req, res, apiPath, url) {
    if (apiPath === '/screens' || apiPath.startsWith('/screens/')) return screensApi(req, res, apiPath);
    if (apiPath === '/logins' || apiPath.startsWith('/logins/')) return loginsApi(req, res, apiPath);
    const m = /^\/comments\/([a-z0-9]+)(\/sketch)?$/.exec(apiPath);
    const sk = /^\/sketches\/([a-z0-9-]+)$/.exec(apiPath);
    const key = `${req.method} ${m ? `/comments/:id${m[2] || ''}` : sk ? '/sketches/:id' : apiPath}`;
    switch (key) {
      case 'GET /review': return send(res, 200, await review(Number(url.searchParams.get('since')) || null));
      case 'GET /fingerprint': return send(res, 200, await fingerprint());
      case 'GET /refs': return send(res, 200, await gitLib.refs(root));
      case 'POST /compare': return send(res, 200, await setCompare(await readBody(req)));
      case 'POST /comments': return send(res, 201, await createComment(await readBody(req)));
      case 'PATCH /comments/:id': return send(res, 200, await updateComment(m[1], await readBody(req)));
      case 'DELETE /comments/:id': return send(res, 200, await deleteComment(m[1]));
      case 'POST /comments/:id/sketch': return send(res, 200, await linkCommentSketch(m[1], await readBody(req)));
      case 'DELETE /comments/:id/sketch': return send(res, 200, await unlinkCommentSketch(m[1]));
      case 'GET /sketches': return send(res, 200, { sketches: await imagination.list() });
      case 'POST /sketches': return send(res, 200, await attachSketch(await readBody(req)));
      case 'DELETE /sketches/:id': return send(res, 200, await detachSketch(sk[1]));
      case 'POST /pinned': return send(res, 200, await setPinned(await readBody(req)));
      case 'GET /files': return send(res, 200, await repoFiles());
      case 'POST /viewed': return send(res, 200, await setViewed(await readBody(req)));
      case 'POST /clear-resolved': return send(res, 200, await clearResolved());
      case 'POST /finish': return send(res, 200, await finishReview());
      case 'POST /rounds': return send(res, 201, await createRound(await readBody(req)));
      case 'GET /history': return send(res, 200, { entries: await history.list(), patterns: await history.readPatterns(), repo: path.basename(root) });
      case 'GET /agent': return send(res, 200, agentSnapshot());
      case 'POST /agent/start': return send(res, 202, await startAgent(await readBody(req)));
      case 'POST /agent/stop': return send(res, 200, runner ? runner.stop() : agentSnapshot());
      case 'POST /agent/permission': {
        const body = await readBody(req);
        return send(res, 200, runner ? runner.decide(String(body.id), body.decision) : agentSnapshot());
      }
      default: throw new HttpError(404, 'Not found');
    }
  }

  async function initForCli(compare) {
    info = await gitLib.repoInfo(root, compare);
    await store.withLock(root, async () => {
      const data = await store.load(root);
      data.compare = info.compare;
      await store.save(root, data, info);
    });
    return info;
  }

  async function writeServerFile(details) {
    await fs.mkdir(path.dirname(serverFile), { recursive: true });
    await fs.writeFile(serverFile, `${JSON.stringify({ pid: process.pid, root, startedAt: new Date().toISOString(), ...details }, null, 2)}\n`);
  }

  function cleanup() {
    if (runner) runner.stop();
    try {
      const current = JSON.parse(fsSync.readFileSync(serverFile, 'utf8'));
      if (current.pid === process.pid) fsSync.unlinkSync(serverFile);
    } catch {
      // already gone
    }
  }

  const core = {
    review,
    fingerprint,
    clearResolved,
    finishReview,
    createRound,
    setCompare,
    info: async () => {
      await loadWithInfo();
      return info;
    },
  };

  return { root, core, handleApi, initForCli, writeServerFile, cleanup };
}

function firstLine(text) {
  return String(text || '').replace(/```[\s\S]*?```/g, '').split('\n').find((l) => l.trim()) || '';
}

module.exports = { createRepoApp };
