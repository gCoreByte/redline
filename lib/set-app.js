'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const history = require('./history');
const { HOME } = require('./config');
const agents = require('./agents');
const { HttpError, send, readBody } = require('./http');

const PROMPTS_DIR = path.join(__dirname, '..', 'prompts');

function createSetApp({ setId, hub, appFor, config, agent }) {
  let runner = null;

  async function load() {
    const set = await hub.getSet(setId);
    if (!set) throw new HttpError(404, 'This review set no longer exists');
    return set;
  }

  function agentSnapshot() {
    return runner ? runner.snapshot() : { status: agent ? 'idle' : 'disabled', log: [] };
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
      agent: agentSnapshot(),
    };
  }

  async function fingerprint() {
    const set = await load();
    const prints = await Promise.all(set.repos.map((root) => appFor(root).core.fingerprint()));
    const hash = (key) => crypto.createHash('sha1').update(prints.map((p) => p[key]).join('|')).digest('hex').slice(0, 16);
    const run = agentSnapshot();
    return {
      files: hash('files'),
      comments: hash('comments'),
      compare: hash('compare'),
      agent: `${run.status}:${run.log.length}`,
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

  async function startAgent(body) {
    if (!agent) throw new HttpError(422, 'Running an agent from redline is turned off here. Copy the prompt from the ⋯ menu and paste it into your agent instead.');
    const set = await load();
    const [first, ...rest] = set.repos;
    if (!runner) runner = new agents.AgentRunner({ root: path.dirname(first), config });
    if (runner.snapshot().running) throw new HttpError(409, `${agent.name} is already running`);
    const instructions = typeof body.instructions === 'string' ? body.instructions.trim() : '';

    if (body.kind === 'patterns') {
      const entries = await history.list();
      if (!entries.length) throw new HttpError(422, 'There are no archived reviews yet.');
      const template = await fs.readFile(path.join(PROMPTS_DIR, 'tasks', 'patterns.md'), 'utf8');
      await fs.mkdir(HOME, { recursive: true });
      return runner.start(agent, {
        kind: 'patterns',
        edits: false,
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
      const mode = agent.resolveMode(body.permissionMode, 'audit', config);
      const template = await fs.readFile(path.join(PROMPTS_DIR, 'tasks', 'set-review.md'), 'utf8');
      const prompt = template.replace('{{REPOS}}', list).replace('{{PERMISSIONS}}', agent.auditNote(mode, 'these repositories')).trim();
      return runner.start(agent, {
        kind: 'audit',
        mode,
        prompt: [prompt, extra].filter(Boolean).join('\n\n'),
        cwd: first,
        dirs: rest,
        commands: agents.AUDIT_COMMANDS,
        edits: false,
      });
    }

    const data = await review(null);
    if (!data.comments.some((c) => c.status !== 'resolved')) throw new HttpError(422, 'There are no open comments to send.');
    const round = await createRound(`Sent to ${agent.name}`);
    const template = await fs.readFile(path.join(PROMPTS_DIR, 'tasks', 'set.md'), 'utf8');
    const mode = agent.resolveMode(body.permissionMode, 'review', config);
    const prompt = template.replace('{{REPOS}}', list).replace('{{PERMISSIONS}}', agent.permissionNote(mode, 'these repositories')).trim();
    const snap = runner.start(agent, {
      kind: 'review',
      mode,
      prompt: [prompt, extra].filter(Boolean).join('\n\n'),
      cwd: first,
      dirs: rest,
      commands: agents.COMMENT_COMMANDS,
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

  function cleanup() {
    if (runner) runner.stop();
  }

  return { handleApi, cleanup };
}

module.exports = { createSetApp };
