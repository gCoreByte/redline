'use strict';

const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const gitLib = require('./git');
const store = require('./store');
const rounds = require('./rounds');
const history = require('./history');
const { HOME } = require('./config');
const { ClaudeRunner } = require('./claude');
const { HttpError, send, readBody } = require('./http');

const PROMPTS_DIR = path.join(__dirname, '..', 'claude');
const REVIEW_TOOLS = ['Bash(redline list:*)', 'Bash(redline resolve:*)', 'Bash(redline reply:*)'];
const HEADLESS_NOTE = "The reviewer has to approve, in redline, anything beyond the `redline` commands and edits inside this repository, and may be slow to answer or say no. So don't run git or other shell commands just to look around: the comments already show the code they refer to, and you can read and search files with the Read, Grep and Glob tools. Ask only when you need it, for example to read a file in another repository.";

const positiveInt = (value) => Number.isInteger(value) && value > 0;

async function promptFile(name) {
  const text = await fs.readFile(path.join(PROMPTS_DIR, name), 'utf8');
  return text.replace(/^---\n[\s\S]*?\n---\n/, '').replace('$ARGUMENTS', '').trim();
}

function createRepoApp({ root, context, config, claudeEnabled }) {
  const runner = claudeEnabled ? new ClaudeRunner({ root, config }) : null;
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

  async function mutate(fn) {
    const data = await loadWithInfo();
    const result = await fn(data);
    await store.save(root, data, info);
    return result;
  }

  const claudeSnapshot = () => (runner ? runner.snapshot() : { status: 'disabled', log: [] });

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
    if (await store.reconcile(info, data) && data.comments.length) await store.save(root, data, info);
    return {
      repo: info,
      files,
      comments: data.comments,
      viewed: data.viewed,
      rounds: await rounds.listRounds(root),
      view: { since: round ? round.n : null },
      claude: claudeSnapshot(),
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

  async function createRound(body) {
    await loadWithInfo();
    if (info.target) throw new HttpError(422, 'Review rounds only work when comparing against the working tree');
    return rounds.createRound(root, info, body.label);
  }

  async function startClaude(body) {
    if (!runner) throw new HttpError(422, 'Send to Claude is turned off here. Use the /redline slash command or the copied prompt in Claude Code instead.');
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
      prompt: [await promptFile('commands/redline.md'), HEADLESS_NOTE, extra].filter(Boolean).join('\n\n'),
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
    const claude = claudeSnapshot();
    return {
      files: await gitLib.fingerprint(root, info),
      comments: commentsStamp,
      compare: JSON.stringify(data.compare),
      claude: `${claude.status}:${claude.log.length}`,
    };
  }

  async function handleApi(req, res, apiPath, url) {
    const m = /^\/comments\/([a-z0-9]+)$/.exec(apiPath);
    const key = `${req.method} ${m ? '/comments/:id' : apiPath}`;
    switch (key) {
      case 'GET /review': return send(res, 200, await review(Number(url.searchParams.get('since')) || null));
      case 'GET /fingerprint': return send(res, 200, await fingerprint());
      case 'GET /refs': return send(res, 200, await gitLib.refs(root));
      case 'POST /compare': return send(res, 200, await setCompare(await readBody(req)));
      case 'POST /comments': return send(res, 201, await createComment(await readBody(req)));
      case 'PATCH /comments/:id': return send(res, 200, await updateComment(m[1], await readBody(req)));
      case 'DELETE /comments/:id': return send(res, 200, await deleteComment(m[1]));
      case 'POST /viewed': return send(res, 200, await setViewed(await readBody(req)));
      case 'POST /clear-resolved': return send(res, 200, await clearResolved());
      case 'POST /finish': return send(res, 200, await finishReview());
      case 'POST /rounds': return send(res, 201, await createRound(await readBody(req)));
      case 'GET /history': return send(res, 200, { entries: await history.list(), patterns: await history.readPatterns(), repo: path.basename(root) });
      case 'GET /claude': return send(res, 200, claudeSnapshot());
      case 'POST /claude/start': return send(res, 202, await startClaude(await readBody(req)));
      case 'POST /claude/stop': return send(res, 200, runner ? runner.stop() : claudeSnapshot());
      case 'POST /claude/permission': {
        const body = await readBody(req);
        return send(res, 200, runner ? runner.decide(String(body.id), body.decision) : claudeSnapshot());
      }
      default: throw new HttpError(404, 'Not found');
    }
  }

  async function initForCli(compare) {
    info = await gitLib.repoInfo(root, compare);
    const data = await store.load(root);
    data.compare = info.compare;
    await store.save(root, data, info);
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

module.exports = { createRepoApp };
