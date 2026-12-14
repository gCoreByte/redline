'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const history = require('./history');
const { HOME } = require('./config');
const { ClaudeRunner, COMMENT_TOOLS, AUDIT_TOOLS, NO_EDITS, reviewMode, auditMode, permissionNote, auditNote } = require('./claude');
const { HttpError, send, readBody } = require('./http');

const PROMPTS_DIR = path.join(__dirname, '..', 'claude');

function createSetApp({ setId, hub, appFor, config, claudeEnabled }) {
  let runner = null;

  async function load() {
    const set = await hub.getSet(setId);
    if (!set) throw new HttpError(404, 'This review set no longer exists');
    return set;
  }

  function claudeSnapshot() {
    return runner ? runner.snapshot() : { status: claudeEnabled ? 'idle' : 'disabled', log: [] };
  }

  async function review(since) {
    const set = await load();
    const round = since ? set.rounds.find((r) => r.n === since) : null;
    const parts = await Promise.all(set.repos.map(async (root) => {
      const app = appFor(root);
      const repoRound = round ? round.perRepo[root] : null;
      const data = await app.core.review(repoRound || null);
      return { root, id: hub.idFor(root), data };
    }));
    const files = [];
    const comments = [];
    const viewed = {};
    const repos = [];
    for (const { root, id, data } of parts) {
      repos.push({ id, root, name: data.repo.name, branch: data.repo.branch, label: data.repo.label, target: data.repo.target || null });
      for (const f of data.files) files.push({ ...f, repoId: id });
      for (const c of data.comments) comments.push({ ...c, repoId: id });
      viewed[id] = data.viewed || {};
    }
    return {
      set: { id: set.id, name: set.name },
      repo: {
        name: set.name,
        branch: `${repos.length} repositories`,
        label: 'Uncommitted changes',
        compare: { mode: 'worktree', ref: null },
        target: null,
      },
      repos,
      files,
      comments,
      viewed,
      rounds: set.rounds.map((r) => ({ n: r.n, createdAt: r.createdAt, label: r.label })),
      view: { since: round ? round.n : null },
      claude: claudeSnapshot(),
    };
  }

  async function fingerprint() {
    const set = await load();
    const prints = await Promise.all(set.repos.map((root) => appFor(root).core.fingerprint()));
    const hash = (key) => crypto.createHash('sha1').update(prints.map((p) => p[key]).join('|')).digest('hex').slice(0, 16);
    const claude = claudeSnapshot();
    return {
      files: hash('files'),
      comments: hash('comments'),
      compare: hash('compare'),
      claude: `${claude.status}:${claude.log.length}`,
    };
  }

  async function createRound(label) {
    const set = await load();
    const perRepo = {};
    for (const root of set.repos) {
      const info = await appFor(root).core.info();
      if (info.target) continue;
      perRepo[root] = (await appFor(root).core.createRound({ label })).n;
    }
    const n = set.rounds.length ? set.rounds[set.rounds.length - 1].n + 1 : 1;
    const round = { n, createdAt: new Date().toISOString(), label: label || null, perRepo };
    set.rounds.push(round);
    await hub.saveSet(set);
    return { n, createdAt: round.createdAt, label: round.label };
  }

  async function eachRepo(fn) {
    const set = await load();
    const results = [];
    for (const root of set.repos) results.push(await fn(appFor(root).core));
    return results;
  }

  async function startClaude(body) {
    if (!claudeEnabled) throw new HttpError(422, 'Send to Claude is turned off here. Use the copied prompt in Claude Code instead.');
    const set = await load();
    const [first, ...rest] = set.repos;
    if (!runner) runner = new ClaudeRunner({ root: path.dirname(first), config });
    if (runner.snapshot().running) throw new HttpError(409, 'Claude is already running');
    const instructions = typeof body.instructions === 'string' ? body.instructions.trim() : '';

    if (body.kind === 'patterns') {
      const entries = await history.list();
      if (!entries.length) throw new HttpError(422, 'There are no archived reviews yet.');
      const template = await fs.readFile(path.join(PROMPTS_DIR, 'prompts', 'patterns.md'), 'utf8');
      await fs.mkdir(HOME, { recursive: true });
      return runner.start({
        kind: 'patterns',
        prompt: [template.trim(), '<review-comments>', history.digest(entries), '</review-comments>'].join('\n\n'),
        cwd: HOME,
        onDone: async (snap) => {
          if (snap.status === 'done' && snap.result) await history.writePatterns(snap.result);
        },
      });
    }

    const list = set.repos.map((r) => `- ${path.basename(r)}: ${r}`).join('\n');
    const extra = instructions ? `Extra instructions from the reviewer:\n${instructions}` : '';

    if (body.kind === 'audit') {
      const data = await review(null);
      if (!data.files.length) throw new HttpError(422, 'There are no changes to review.');
      const mode = auditMode(body.permissionMode, config);
      const template = await fs.readFile(path.join(PROMPTS_DIR, 'prompts', 'set-review.md'), 'utf8');
      const prompt = template.replace('{{REPOS}}', list).replace('{{PERMISSIONS}}', auditNote(mode, 'these repositories')).trim();
      return runner.start({
        kind: 'audit',
        prompt: [prompt, extra].filter(Boolean).join('\n\n'),
        cwd: first,
        addDirs: rest,
        allowedTools: AUDIT_TOOLS,
        disallowedTools: NO_EDITS,
        permissionMode: mode,
      });
    }

    const data = await review(null);
    if (!data.comments.some((c) => c.status !== 'resolved')) throw new HttpError(422, 'There are no open comments to send.');
    const round = await createRound('Sent to Claude');
    const template = await fs.readFile(path.join(PROMPTS_DIR, 'prompts', 'set.md'), 'utf8');
    const mode = reviewMode(body.permissionMode, config);
    const prompt = template.replace('{{REPOS}}', list).replace('{{PERMISSIONS}}', permissionNote(mode, 'these repositories')).trim();
    const snap = runner.start({
      kind: 'review',
      prompt: [prompt, extra].filter(Boolean).join('\n\n'),
      cwd: first,
      addDirs: rest,
      allowedTools: COMMENT_TOOLS,
      permissionMode: mode,
    });
    return { ...snap, round };
  }

  async function handleApi(req, res, apiPath, url) {
    switch (`${req.method} ${apiPath}`) {
      case 'GET /review': return send(res, 200, await review(Number(url.searchParams.get('since')) || null));
      case 'GET /fingerprint': return send(res, 200, await fingerprint());
      case 'POST /rounds': return send(res, 201, await createRound((await readBody(req)).label));
      case 'POST /clear-resolved': {
        const results = await eachRepo((core) => core.clearResolved());
        return send(res, 200, { removed: results.reduce((n, r) => n + r.removed, 0) });
      }
      case 'POST /finish': {
        const results = await eachRepo((core) => core.finishReview());
        const set = await load();
        set.rounds = [];
        await hub.saveSet(set);
        return send(res, 200, { archived: results.reduce((n, r) => n + r.archived, 0) });
      }
      case 'GET /history': return send(res, 200, { entries: await history.list(), patterns: await history.readPatterns() });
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

  function cleanup() {
    if (runner) runner.stop();
  }

  return { handleApi, cleanup };
}

module.exports = { createSetApp };
