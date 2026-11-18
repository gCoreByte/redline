'use strict';

const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { ClaudeRunner, handlePermissionRequest } = require('../lib/claude');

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
