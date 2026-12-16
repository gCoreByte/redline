'use strict';

process.env.REDLINE_HOME = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'redline-home-'));

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const agents = require('../lib/agents');

const claude = agents.choose({ agent: 'claude' }, {});

function running() {
  const runner = new agents.AgentRunner({ root: '/repo', config: { claude: {} } });
  runner.adapter = claude;
  runner.state.status = 'running';
  runner.cwd = '/repo';
  return runner;
}

function fakeAgent(dir, name, lines) {
  const argsFile = path.join(dir, `${name}-args.json`);
  const stdinFile = path.join(dir, `${name}-stdin.txt`);
  const bin = path.join(dir, name);
  fs.writeFileSync(bin, `#!${process.execPath}
const fs = require('fs');
fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));
fs.writeFileSync(${JSON.stringify(`${dir}/${name}-env.json`)}, JSON.stringify({ REDLINE_AGENT: process.env.REDLINE_AGENT }));
let input = '';
process.stdin.on('data', (c) => { input += c; });
process.stdin.on('end', () => {
  fs.writeFileSync(${JSON.stringify(stdinFile)}, input);
  for (const line of ${JSON.stringify(lines)}) console.log(typeof line === 'string' ? line : JSON.stringify(line));
});
`, { mode: 0o755 });
  return {
    bin,
    args: () => JSON.parse(fs.readFileSync(argsFile, 'utf8')),
    stdin: () => fs.readFileSync(stdinFile, 'utf8'),
    env: () => JSON.parse(fs.readFileSync(path.join(dir, `${name}-env.json`), 'utf8')),
  };
}

function run(adapter, config, task) {
  const runner = new agents.AgentRunner({ root: task.cwd, config });
  return new Promise((resolve) => {
    runner.start(adapter, { ...task, onDone: () => resolve(runner.snapshot()) });
  });
}

test('a permission request waits for the reviewer and can be allowed for the run', async () => {
  const runner = running();
  const file = path.join(os.homedir(), 'dev', 'fm_utils', 'lib', 'arel_helper.rb');
  const first = runner.requestPermission({ tool_name: 'Read', input: { file_path: file } });
  const [pending] = runner.snapshot().pending;
  assert.equal(pending.title, 'Claude wants to read a file');
  assert.equal(pending.detail, '~/dev/fm_utils/lib/arel_helper.rb');
  assert.equal(pending.ruleLabel, 'Allow reading in ~/dev/fm_utils/lib for this run');

  runner.decide(pending.id, 'allow-run');
  assert.deepEqual(await first, { behavior: 'allow' });
  assert.deepEqual(await runner.requestPermission({ tool_name: 'Grep', input: { pattern: 'x', path: path.dirname(file) } }), { behavior: 'allow' });
  assert.equal(runner.snapshot().pending.length, 0);

  const edit = runner.requestPermission({ tool_name: 'Edit', input: { file_path: file } });
  assert.equal(runner.snapshot().pending.length, 1, 'reading permission must not cover edits');
  runner.decide(runner.snapshot().pending[0].id, 'deny');
  assert.equal((await edit).behavior, 'deny');
});

test('bash rules match the exact command only, and the run end denies what is left', async () => {
  const runner = running();
  const first = runner.requestPermission({ tool_name: 'Bash', input: { command: 'bundle exec rspec' } });
  runner.decide(runner.snapshot().pending[0].id, 'allow-run');
  await first;
  assert.deepEqual(await runner.requestPermission({ tool_name: 'Bash', input: { command: 'bundle exec rspec' } }), { behavior: 'allow' });
  const other = runner.requestPermission({ tool_name: 'Bash', input: { command: 'rm -rf tmp' } });
  assert.equal(runner.snapshot().pending.length, 1);
  runner.finish(0, null);
  assert.equal((await other).behavior, 'deny');
  assert.equal((await agents.handlePermissionRequest('unknown', { tool_name: 'Read', input: {} })).behavior, 'deny');
});

test('the reviewer can pick auto mode for a Claude run, and other values fall back to the config', async () => {
  const config = { claude: { permissionMode: 'acceptEdits', allowedTools: [] } };
  assert.equal(claude.resolveMode('auto', 'review', config), 'auto');
  assert.equal(claude.resolveMode('acceptEdits', 'review', { claude: { permissionMode: 'auto' } }), 'acceptEdits');
  assert.equal(claude.resolveMode('bypassPermissions', 'review', config), 'acceptEdits');
  assert.equal(claude.resolveMode(undefined, 'review', { claude: { permissionMode: 'dontAsk' } }), 'dontAsk');
  assert.match(claude.permissionNote('auto', 'this repository'), /auto mode/);
  assert.match(claude.permissionNote('acceptEdits', 'this repository'), /has to approve, in redline/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redline-mode-'));
  const fake = fakeAgent(dir, 'fake-claude', [{ type: 'result', result: 'ok', total_cost_usd: 0.12 }]);
  const snap = await run(claude, { claude: { ...config.claude, bin: fake.bin } }, { kind: 'review', mode: 'auto', prompt: 'x', cwd: dir });
  const args = fake.args();
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'auto');
  assert.equal(snap.mode, 'auto');
  assert.equal(snap.agent, 'claude');
  assert.equal(snap.result, 'ok');
  assert.equal(snap.costUsd, 0.12);
  assert.equal(fake.env().REDLINE_AGENT, 'claude');
  assert.ok(snap.log.some((e) => /auto mode/.test(e.text || '')));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a Claude review can only comment, never edit files', async () => {
  assert.equal(claude.resolveMode('auto', 'audit', { claude: {} }), 'auto');
  assert.equal(claude.resolveMode('acceptEdits', 'audit', { claude: { permissionMode: 'auto' } }), 'default');
  assert.equal(claude.resolveMode(undefined, 'audit', { claude: { permissionMode: 'acceptEdits' } }), 'default');
  assert.match(claude.auditNote('default', 'this repository'), /can't edit files/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redline-audit-'));
  const fake = fakeAgent(dir, 'fake-claude', [{ type: 'result', result: 'ok' }]);
  const snap = await run(claude, { claude: { bin: fake.bin, allowedTools: ['Bash(npm test)'] } }, {
    kind: 'audit', mode: 'default', prompt: 'x', cwd: dir, commands: agents.AUDIT_COMMANDS, edits: false,
  });
  const args = fake.args();
  assert.equal(args[args.indexOf('--disallowedTools') + 1], 'Edit,MultiEdit,Write,NotebookEdit');
  assert.equal(args[args.indexOf('--allowedTools') + 1], 'Bash(redline list:*),Bash(redline diff:*),Bash(redline comment:*),Bash(npm test)');
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'default');
  assert.equal(snap.kind, 'audit');
  assert.match(snap.log[0].text, /review the changes/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Codex runs in its sandbox, gets the MCP servers and reports its messages and edits', async () => {
  const codex = agents.choose({ agent: 'codex' }, {});
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'redline-codex-')));
  const other = path.join(dir, 'other');
  const fake = fakeAgent(dir, 'fake-codex', [
    { type: 'thread.started', thread_id: 't1' },
    { type: 'turn.started' },
    { type: 'item.started', item: { id: 'i1', type: 'command_execution', command: 'redline list', aggregated_output: '', exit_code: null, status: 'in_progress' } },
    { type: 'item.completed', item: { id: 'i1', type: 'command_execution', command: 'redline list', aggregated_output: 'x', exit_code: 0, status: 'completed' } },
    { type: 'item.completed', item: { id: 'i2', type: 'file_change', changes: [{ path: path.join(dir, 'a.rb'), kind: 'update' }], status: 'completed' } },
    { type: 'item.completed', item: { id: 'i3', type: 'command_execution', command: 'curl example.com', aggregated_output: '', exit_code: null, status: 'declined' } },
    { type: 'item.completed', item: { id: 'i4', type: 'agent_message', text: 'Fixed both comments.' } },
    { type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 5, reasoning_output_tokens: 0 } },
  ]);
  const snap = await run(codex, { codex: { bin: fake.bin } }, {
    kind: 'review',
    mode: 'sandbox',
    prompt: 'Fix the comments',
    cwd: dir,
    dirs: [other],
    commands: agents.COMMENT_COMMANDS,
    mcpServers: { imagination: { command: 'imagination', args: ['mcp'], env: { TOKEN_FILE: '/x "y"' } } },
  });
  const args = fake.args();
  assert.deepEqual(args.slice(0, 3), ['exec', '--json', '--skip-git-repo-check']);
  assert.equal(args[args.indexOf('--cd') + 1], dir);
  assert.equal(args[args.indexOf('--sandbox') + 1], 'workspace-write');
  assert.ok(args.includes('approval_policy="never"'));
  const addDirs = args.flatMap((a, i) => (a === '--add-dir' ? [args[i + 1]] : []));
  assert.deepEqual(addDirs, [other, process.env.REDLINE_HOME]);
  assert.ok(args.includes('mcp_servers.imagination.command="imagination"'));
  assert.ok(args.includes('mcp_servers.imagination.args=["mcp"]'));
  assert.ok(args.includes('mcp_servers.imagination.env={ "TOKEN_FILE" = "/x \\"y\\"" }'));
  assert.equal(args[args.length - 1], '-');
  assert.equal(fake.stdin(), 'Fix the comments');
  assert.equal(fake.env().REDLINE_AGENT, 'codex');

  assert.equal(snap.status, 'done');
  assert.equal(snap.result, 'Fixed both comments.');
  assert.equal(snap.costUsd, null);
  const log = snap.log.map((e) => [e.t, e.name || null, e.text]);
  assert.ok(log.some(([t, name, text]) => t === 'tool' && name === 'Shell' && text === 'redline list'));
  assert.ok(log.some(([t, name, text]) => t === 'tool' && name === 'Edit' && text === 'a.rb'));
  assert.ok(log.some(([t, , text]) => t === 'error' && /blocked: curl example\.com/.test(text)));
  assert.ok(log.some(([t, , text]) => t === 'result' && text === 'Fixed both comments.'));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a failed Codex turn fails the run with its message', async () => {
  const codex = agents.choose({ agent: 'codex' }, {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redline-codex-'));
  const fake = fakeAgent(dir, 'fake-codex', [{ type: 'turn.failed', error: { message: 'Usage limit reached' } }]);
  const snap = await run(codex, { codex: { bin: fake.bin } }, { kind: 'patterns', prompt: 'x', cwd: dir, edits: false });
  assert.equal(fake.args()[fake.args().indexOf('--sandbox') + 1], 'read-only');
  assert.ok(!fake.args().includes('--add-dir'));
  assert.equal(snap.status, 'failed');
  assert.equal(snap.error, 'Usage limit reached');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('any command-line agent runs with the prompt on stdin or in its arguments', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redline-cmd-'));
  const fake = fakeAgent(dir, 'my-agent', ['Looking at the comments', '', 'Done: resolved 2 comments']);
  const config = { agent: 'command', command: { name: 'Gemini', command: [fake.bin, '--yolo'] } };
  const agent = agents.choose(config, {});
  assert.equal(agent.name, 'Gemini');
  assert.equal(agents.info(agent, config).name, 'Gemini');
  let snap = await run(agent, config, { kind: 'review', mode: 'default', prompt: 'Fix them', cwd: dir });
  assert.deepEqual(fake.args(), ['--yolo']);
  assert.equal(fake.stdin(), 'Fix them');
  assert.equal(fake.env().REDLINE_AGENT, 'gemini');
  assert.deepEqual(snap.log.filter((e) => e.t === 'text').map((e) => e.text), ['Looking at the comments', 'Done: resolved 2 comments']);
  assert.equal(snap.status, 'done');

  const inArgs = { agent: 'command', command: { name: 'Local model', author: 'llama', command: [fake.bin, '-m', 'task: {prompt}'] } };
  snap = await run(agents.choose(inArgs, {}), inArgs, { kind: 'patterns', prompt: 'Summarize', cwd: dir });
  assert.deepEqual(fake.args(), ['-m', 'task: Summarize']);
  assert.equal(fake.stdin(), '');
  assert.equal(fake.env().REDLINE_AGENT, 'llama');
  assert.match(snap.result, /Looking at the comments\n\nDone: resolved 2 comments/);

  const unset = { agent: 'command', command: {} };
  assert.throws(() => new agents.AgentRunner({ root: dir, config: unset }).start(agents.choose(unset, {}), { kind: 'review', prompt: 'x', cwd: dir }), /"command"/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('redline picks the configured agent, else the first one it finds, and can turn runs off', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redline-path-'));
  const env = { PATH: dir };
  assert.equal(agents.choose({}, env).id, 'claude', 'falls back to Claude Code when nothing is installed');
  fs.writeFileSync(path.join(dir, 'codex'), '#!/bin/sh\n', { mode: 0o755 });
  assert.equal(agents.choose({}, env).id, 'codex');
  fs.writeFileSync(path.join(dir, 'claude'), '#!/bin/sh\n', { mode: 0o755 });
  assert.equal(agents.choose({}, env).id, 'claude');
  assert.equal(agents.choose({ agent: 'codex' }, env).id, 'codex');
  assert.equal(agents.choose({ agent: 'codex' }, { ...env, REDLINE_RUNNER: 'claude' }).id, 'claude');
  assert.equal(agents.choose({}, { ...env, REDLINE_RUNNER: 'off' }), null);
  assert.equal(agents.choose({}, { ...env, REDLINE_CLAUDE: 'off' }), null);
  assert.equal(agents.choose({ agent: 'off' }, env), null);
  assert.throws(() => agents.choose({ agent: 'copilot' }, env), /Unknown agent "copilot"/);
  const info = agents.info(agents.choose({ agent: 'codex' }, env), {});
  assert.deepEqual(info.modes, [{ id: 'sandbox', label: 'Sandboxed' }]);
  assert.equal(info.approvals, false);
  assert.match(info.help.audit.sandbox, /warns you here if it did/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a review-only run warns when an agent without enforced read-only access edits files', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'redline-guard-')));
  const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' }).toString();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(dir, 'a.rb'), 'a = 1\n');
  git('add', '.');
  git('commit', '-qm', 'init');
  fs.writeFileSync(path.join(dir, 'a.rb'), 'a = 2\n');
  const bin = path.join(dir, '..', `${path.basename(dir)}-codex`);
  fs.writeFileSync(bin, `#!${process.execPath}\nprocess.stdin.resume();\nprocess.stdin.on('end', () => { require('fs').writeFileSync('a.rb', 'a = 3\\n'); console.log(JSON.stringify({ type: 'item.completed', item: { id: 'x', type: 'agent_message', text: 'Reviewed.' } })); });\n`, { mode: 0o755 });
  const config = { agent: 'codex', claude: {}, codex: { bin } };
  const { createRepoApp } = require('../lib/repo-app');
  const app = createRepoApp({ root: dir, context: 3, config, agent: agents.choose(config, {}) });
  const call = async (method, apiPath, body) => {
    let out = null;
    const req = Object.assign(require('node:stream').Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), { method });
    const res = { writeHead: (status) => { out = { status }; }, end: (text) => { out.body = JSON.parse(text); } };
    await app.handleApi(req, res, apiPath, new URL(`http://x/api${apiPath}`)).catch((err) => { out = { status: err.status, body: { error: err.message } }; });
    return out;
  };
  assert.equal((await call('POST', '/agent/start', { kind: 'audit' })).status, 202);
  let snap;
  for (let i = 0; i < 100; i++) {
    snap = (await call('GET', '/agent')).body;
    if (snap.log.some((e) => /changed files/.test(e.text))) break;
    await new Promise((r) => { setTimeout(r, 50); });
  }
  assert.equal(snap.status, 'done');
  assert.ok(snap.log.some((e) => e.t === 'error' && /Codex changed files in a run that should only add comments/.test(e.text)));
  app.cleanup();
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(bin, { force: true });
});
