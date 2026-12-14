'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { ClaudeRunner, handlePermissionRequest, reviewMode, auditMode, auditNote, permissionNote, AUDIT_TOOLS, NO_EDITS } = require('../lib/claude');

function running() {
  const runner = new ClaudeRunner({ root: '/repo', config: { claude: {} } });
  runner.state.status = 'running';
  runner.cwd = '/repo';
  return runner;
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
  assert.equal((await handlePermissionRequest('unknown', { tool_name: 'Read', input: {} })).behavior, 'deny');
});

test('the reviewer can pick auto mode for a run, and other values fall back to the config', async () => {
  const config = { claude: { permissionMode: 'acceptEdits', allowedTools: [] } };
  assert.equal(reviewMode('auto', config), 'auto');
  assert.equal(reviewMode('acceptEdits', { claude: { permissionMode: 'auto' } }), 'acceptEdits');
  assert.equal(reviewMode('bypassPermissions', config), 'acceptEdits');
  assert.equal(reviewMode(undefined, { claude: { permissionMode: 'dontAsk' } }), 'dontAsk');
  assert.match(permissionNote('auto', 'this repository'), /auto mode/);
  assert.match(permissionNote('acceptEdits', 'this repository'), /has to approve, in redline/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redline-mode-'));
  const argsFile = path.join(dir, 'args.json');
  const bin = path.join(dir, 'fake-claude');
  fs.writeFileSync(bin, `#!${process.execPath}\nrequire('fs').writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));\nprocess.stdin.resume();\nprocess.stdin.on('end', () => console.log(JSON.stringify({ type: 'result', result: 'ok' })));\n`, { mode: 0o755 });
  const runner = new ClaudeRunner({ root: dir, config: { claude: { ...config.claude, bin } } });
  const done = new Promise((resolve) => {
    runner.start({ kind: 'review', prompt: 'x', cwd: dir, permissionMode: 'auto', onDone: resolve });
  });
  await done;
  const args = JSON.parse(fs.readFileSync(argsFile, 'utf8'));
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'auto');
  assert.equal(runner.snapshot().permissionMode, 'auto');
  assert.ok(runner.snapshot().log.some((e) => /auto mode/.test(e.text || '')));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a Claude review can only comment, never edit files', async () => {
  assert.equal(auditMode('auto', { claude: {} }), 'auto');
  assert.equal(auditMode('acceptEdits', { claude: { permissionMode: 'auto' } }), 'default');
  assert.equal(auditMode(undefined, { claude: { permissionMode: 'acceptEdits' } }), 'default');
  assert.match(auditNote('default', 'this repository'), /can't edit files/);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redline-audit-'));
  const argsFile = path.join(dir, 'args.json');
  const bin = path.join(dir, 'fake-claude');
  fs.writeFileSync(bin, `#!${process.execPath}\nrequire('fs').writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));\nprocess.stdin.resume();\nprocess.stdin.on('end', () => console.log(JSON.stringify({ type: 'result', result: 'ok' })));\n`, { mode: 0o755 });
  const runner = new ClaudeRunner({ root: dir, config: { claude: { bin, allowedTools: ['Bash(npm test)'] } } });
  await new Promise((resolve) => {
    runner.start({ kind: 'audit', prompt: 'x', cwd: dir, allowedTools: AUDIT_TOOLS, disallowedTools: NO_EDITS, permissionMode: 'default', onDone: resolve });
  });
  const args = JSON.parse(fs.readFileSync(argsFile, 'utf8'));
  assert.equal(args[args.indexOf('--disallowedTools') + 1], 'Edit,MultiEdit,Write,NotebookEdit');
  assert.equal(args[args.indexOf('--allowedTools') + 1], 'Bash(redline list:*),Bash(redline diff:*),Bash(redline comment:*),Bash(npm test)');
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'default');
  assert.equal(runner.snapshot().kind, 'audit');
  assert.match(runner.snapshot().log[0].text, /review the changes/);
  fs.rmSync(dir, { recursive: true, force: true });
});
