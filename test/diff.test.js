'use strict';

process.env.REDLINE_HOME = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'redline-home-'));

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { parseHunks } = require('../lib/diff');
const gitLib = require('../lib/git');
const store = require('../lib/store');

test('parseHunks numbers lines on both sides', () => {
  const diff = [
    'diff --git a/x b/x',
    '--- a/x',
    '+++ b/x',
    '@@ -1,3 +1,3 @@ def foo',
    ' one',
    '-two',
    '+TWO',
    ' three',
    '\\ No newline at end of file',
    '',
  ].join('\n');
  const { hunks, additions, deletions } = parseHunks(diff);
  assert.equal(additions, 1);
  assert.equal(deletions, 1);
  assert.equal(hunks[0].section, 'def foo');
  assert.deepEqual(hunks[0].lines.map((l) => [l.t, l.o, l.n]), [
    ['ctx', 1, 1],
    ['del', 2, undefined],
    ['add', undefined, 2],
    ['ctx', 3, 3],
  ]);
  assert.equal(hunks[0].lines[3].noEol, true);
});

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redline-test-'));
  const run = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  run('init', '-q');
  run('config', 'user.email', 'test@example.com');
  run('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'alpha\nbeta\ngamma\n');
  fs.writeFileSync(path.join(dir, 'old.txt'), 'keep\n');
  run('add', '.');
  run('commit', '-qm', 'init');
  return { dir, run };
}

test('collectDiffs lists modified, renamed and untracked files', async () => {
  const { dir, run } = sandbox();
  fs.writeFileSync(path.join(dir, 'a.txt'), 'alpha\nBETA\ngamma\n');
  run('mv', 'old.txt', 'new.txt');
  fs.writeFileSync(path.join(dir, 'fresh file.rb'), 'puts 1\n');
  const root = fs.realpathSync(dir);
  const info = await gitLib.repoInfo(root);
  const files = await gitLib.collectDiffs(root, info, 3);
  assert.deepEqual(files.map((f) => [f.status, f.path, f.oldPath]), [
    ['M', 'a.txt', undefined],
    ['?', 'fresh file.rb', undefined],
    ['R', 'new.txt', 'old.txt'],
  ]);
  assert.equal(files[1].hunks[0].lines[0].s, 'puts 1');
});

test('reconcile follows moved snippets and flags changed ones', async () => {
  const { dir } = sandbox();
  const root = fs.realpathSync(dir);
  const info = await gitLib.repoInfo(root);
  const data = {
    comments: [
      { id: 'aaaa', file: 'a.txt', side: 'new', startLine: 2, endLine: 2, snippet: ['beta'], body: 'Rename this.', status: 'open' },
      { id: 'bbbb', file: 'a.txt', side: 'new', startLine: 3, endLine: 3, snippet: ['gamma'], body: 'Explain.', status: 'open' },
    ],
  };
  fs.writeFileSync(path.join(dir, 'a.txt'), 'intro\nalpha\nbeta\nGAMMA\n');
  await store.reconcile(info, data);
  assert.equal(data.comments[0].startLine, 3);
  assert.equal(data.comments[0].outdated, false);
  assert.equal(data.comments[1].outdated, true);
  const md = store.renderMarkdown(data, info);
  assert.match(md, /### \[aaaa\] `a\.txt:3`/);
  assert.match(md, /Outdated/);
});
