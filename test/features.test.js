'use strict';

process.env.REDLINE_HOME = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'redline-home-'));

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { highlightLines, languageFor } = require('../lib/highlight');
const gitLib = require('../lib/git');
const rounds = require('../lib/rounds');
const store = require('../lib/store');

function sandbox() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'redline-feat-')));
  const run = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' }).toString();
  run('init', '-q', '-b', 'main');
  run('config', 'user.email', 'test@example.com');
  run('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(dir, 'a.rb'), 'def a\n  1\nend\n');
  run('add', '.');
  run('commit', '-qm', 'one');
  return { dir, run };
}

test('highlightLines keeps multi-line tokens balanced per line', () => {
  const lines = highlightLines('x = "a\nb"\n# done\n', 'x.rb');
  assert.equal(lines.length, 3);
  for (const line of lines) {
    assert.equal((line.match(/<span/g) || []).length, (line.match(/<\/span>/g) || []).length);
  }
  assert.match(lines[1], /^<span class="hljs-string">b&quot;<\/span>/);
  assert.equal(languageFor('Gemfile'), 'ruby');
  assert.equal(languageFor('notes.unknownext'), null);
  assert.deepEqual(highlightLines('', 'x.rb'), []);
  assert.deepEqual(highlightLines('<b>\n', 'README'), ['&lt;b&gt;']);
});

test('commit and branch comparisons pick the right base and target', async () => {
  const { dir, run } = sandbox();
  run('checkout', '-qb', 'feature');
  fs.writeFileSync(path.join(dir, 'b.rb'), 'b = 2\n');
  run('add', '.');
  run('commit', '-qm', 'two');
  const sha = run('rev-parse', 'HEAD').trim();
  fs.writeFileSync(path.join(dir, 'c.rb'), 'c = 3\n');

  const commit = await gitLib.repoInfo(dir, { mode: 'commit', ref: sha });
  assert.equal(commit.target, sha);
  assert.deepEqual((await gitLib.collectDiffs(dir, commit, 3)).map((f) => f.path), ['b.rb']);

  const branch = await gitLib.repoInfo(dir, { mode: 'branch', ref: 'main' });
  const files = await gitLib.collectDiffs(dir, branch, 3);
  assert.deepEqual(files.map((f) => [f.status, f.path]), [['A', 'b.rb'], ['?', 'c.rb']]);
  assert.equal(files[0].src[0], 'b = <span class="hljs-number">2</span>');

  await assert.rejects(gitLib.repoInfo(dir, { mode: 'commit', ref: '--output=x' }));
  await assert.rejects(gitLib.repoInfo(dir, { mode: 'branch', ref: 'nope' }));
});

test('rounds show only what changed after the snapshot', async () => {
  const { dir } = sandbox();
  fs.writeFileSync(path.join(dir, 'a.rb'), 'def a\n  2\nend\n');
  fs.writeFileSync(path.join(dir, 'new.rb'), 'n = 1\n');
  const info = await gitLib.repoInfo(dir);
  const round = await rounds.createRound(dir, info, 'test');
  assert.equal(round.n, 1);

  let since = await rounds.collectSince(dir, info, 1, 3);
  assert.deepEqual(since.files, []);

  fs.writeFileSync(path.join(dir, 'new.rb'), 'n = 1\nm = 2\n');
  fs.writeFileSync(path.join(dir, 'a.rb'), 'def a\n  1\nend\n');
  since = await rounds.collectSince(dir, info, 1, 3);
  assert.deepEqual(since.files.map((f) => [f.path, f.additions, f.deletions]), [['a.rb', 1, 1], ['new.rb', 1, 0]]);
  assert.equal(fs.readdirSync(store.storePaths(dir).tmp).length, 0);
});

test('suggestions render as exact replacements in REVIEW.md', async () => {
  const { dir } = sandbox();
  const info = await gitLib.repoInfo(dir);
  const md = store.renderMarkdown({
    comments: [{
      id: 'abcd',
      file: 'a.rb',
      side: 'new',
      startLine: 2,
      endLine: 2,
      snippet: ['  1'],
      body: 'Use two.\n```suggestion\n  2\n```',
      status: 'open',
    }],
  }, info);
  assert.match(md, /Suggested change: replace line 2 of `a\.rb` with exactly this/);
  assert.match(md, /```ruby\n {2}2\n```/);
  assert.doesNotMatch(md, /```suggestion/);
});

test('redline leaves no trace inside the repository', async () => {
  const { dir, run } = sandbox();
  fs.writeFileSync(path.join(dir, 'a.rb'), 'def a\n  2\nend\n');
  const before = {
    status: run('--no-optional-locks', 'status', '--porcelain=v1', '--ignored', '--untracked-files=all'),
    exclude: fs.readFileSync(path.join(dir, '.git', 'info', 'exclude'), 'utf8'),
    index: fs.statSync(path.join(dir, '.git', 'index')).mtimeMs,
  };
  const { createRepoApp } = require('../lib/repo-app');
  const app = createRepoApp({ root: dir, context: 3, config: { claude: {} }, claudeEnabled: false });
  await app.initForCli({ mode: 'worktree', ref: null });
  await app.core.createRound({ label: 'x' });
  const data = await store.load(dir);
  data.comments.push({ id: 'abcd', file: 'a.rb', side: 'new', startLine: 2, endLine: 2, snippet: ['  2'], body: 'x', status: 'open' });
  await store.save(dir, data, await app.core.info());
  await app.core.review(1);
  await app.core.fingerprint();

  assert.equal(run('--no-optional-locks', 'status', '--porcelain=v1', '--ignored', '--untracked-files=all'), before.status);
  assert.equal(fs.readFileSync(path.join(dir, '.git', 'info', 'exclude'), 'utf8'), before.exclude);
  assert.equal(fs.statSync(path.join(dir, '.git', 'index')).mtimeMs, before.index);
  assert.ok(!fs.existsSync(path.join(dir, '.redline')));
  assert.ok(store.storePaths(dir).dir.startsWith(process.env.REDLINE_HOME));
  assert.ok(fs.existsSync(store.storePaths(dir).comments));
});
