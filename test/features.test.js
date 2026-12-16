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
const history = require('../lib/history');

const BIN = path.join(__dirname, '..', 'bin', 'redline');
const cli = (cwd, args, input) => execFileSync(process.execPath, [BIN, ...args], { cwd, input, stdio: 'pipe', env: process.env }).toString();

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

test('Claude can flag lines, removed lines, files and the whole change with redline comment', async () => {
  const { dir } = sandbox();
  fs.writeFileSync(path.join(dir, 'a.rb'), 'def a\n  2\nend\n');
  fs.writeFileSync(path.join(dir, 'b.rb'), 'b = 1\n');

  const diff = cli(dir, ['diff']);
  assert.match(diff, /Uncommitted changes · 2 files/);
  assert.match(diff, /\+\+\+ b\/b\.rb/);
  assert.doesNotMatch(cli(dir, ['diff', 'a.rb']), /b\.rb/);

  assert.match(cli(dir, ['comment', 'a.rb:2', '--kind', 'issue', 'Two is wrong.']), /Added comment \w{4}/);
  cli(dir, ['comment', 'a.rb:2', '--old', '--kind', 'question'], 'Why drop `1`?\n```suggestion\n  1\n```\n');
  cli(dir, ['comment', 'b.rb', 'Rename this file.', '--kind', 'nit']);
  cli(dir, ['comment', '--general', '--as', 'bot', 'Add a spec.']);
  for (const args of [['a.rb:9', 'x'], ['../a.rb:1', 'x'], ['nope.rb:1', 'x'], ['a.rb:1', '--kind', 'bad', 'x'], ['a.rb:1']]) {
    assert.throws(() => cli(dir, ['comment', ...args], ''), (err) => /redline: /.test(err.stderr.toString()));
  }

  const { comments } = await store.load(dir);
  assert.deepEqual(comments.map((c) => [c.author, c.kind, c.file, c.side, c.startLine, c.endLine]), [
    ['claude', 'issue', 'a.rb', 'new', 2, 2],
    ['claude', 'question', 'a.rb', 'old', 2, 2],
    ['claude', 'nit', 'b.rb', 'new', null, null],
    ['bot', 'issue', null, 'new', null, null],
  ]);
  assert.deepEqual(comments[0].snippet, ['  2']);
  assert.deepEqual(comments[1].snippet, ['  1']);
  assert.match(comments[1].body, /```suggestion\n {2}1\n```/);

  const md = cli(dir, ['list']);
  assert.match(md, /### \[\w{4}\] `a\.rb:2` · line 2 · issue flagged by Claude/);
  assert.match(md, /line 2 \(old, removed\) · question flagged by Claude/);
  assert.match(md, /general · issue flagged by bot/);
  assert.match(md, /Comments "flagged by Claude" or "flagged by bot" came from an earlier review by that agent/);
});

test('the review history summary only covers the reviewer\'s own comments', () => {
  const text = history.digest([{
    repo: 'r',
    archivedAt: '2026-01-01T12:00:00Z',
    comments: [
      { file: 'a.rb', startLine: 1, body: 'Mine' },
      { file: 'a.rb', startLine: 2, body: 'Also mine', author: 'reviewer' },
      { file: 'a.rb', startLine: 3, body: 'Flagged', author: 'claude', kind: 'issue' },
    ],
  }]);
  assert.match(text, /Mine/);
  assert.match(text, /Also mine/);
  assert.doesNotMatch(text, /Flagged/);
});

test('unchanged files with comments or added by the reviewer show as file cards', async () => {
  const { dir, run } = sandbox();
  fs.writeFileSync(path.join(dir, 'big.rb'), Array.from({ length: 40 }, (_, i) => `line_${i + 1}`).join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'pin.rb'), 'p = 1\n');
  run('add', '.');
  run('commit', '-qm', 'more');
  fs.writeFileSync(path.join(dir, 'a.rb'), 'def a\n  2\nend\n');
  cli(dir, ['comment', 'big.rb:20', 'Affected by the change in a.rb.']);
  cli(dir, ['comment', 'big.rb:22', 'This too.']);

  const { createRepoApp } = require('../lib/repo-app');
  const app = createRepoApp({ root: dir, context: 3, config: { claude: {} } });
  const call = async (method, apiPath, body) => {
    let out = null;
    const req = Object.assign(require('node:stream').Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), { method });
    const res = { writeHead: (status) => { out = { status }; }, end: (text) => { out.body = JSON.parse(text); } };
    await app.handleApi(req, res, apiPath, new URL(`http://x/api${apiPath}`)).catch((err) => { out = { status: err.status, body: { error: err.message } }; });
    return out;
  };

  let { files } = await app.core.review(null);
  assert.deepEqual(files.map((f) => [f.path, f.status, Boolean(f.unchanged)]), [['a.rb', 'M', false], ['big.rb', '=', true]]);
  const big = files[1];
  assert.deepEqual(big.hunks.map((h) => [h.newStart, h.lines.length]), [[17, 9]]);
  assert.deepEqual(big.hunks[0].lines[0], { t: 'ctx', o: 17, n: 17, s: 'line_17' });

  assert.equal((await call('POST', '/pinned', { path: '../outside.rb' })).status, 422);
  assert.equal((await call('POST', '/pinned', { path: 'missing.rb' })).status, 422);
  assert.deepEqual((await call('POST', '/pinned', { path: 'pin.rb' })).body, { pinned: ['pin.rb'] });
  assert.ok((await call('GET', '/files')).body.files.includes('pin.rb'));
  ({ files } = await app.core.review(null));
  const pin = files.find((f) => f.path === 'pin.rb');
  assert.equal(pin.pinned, true);
  assert.deepEqual(pin.hunks[0].lines.map((l) => l.s), ['p = 1']);

  await call('POST', '/pinned', { path: 'pin.rb', pinned: false });
  ({ files } = await app.core.review(null));
  assert.ok(!files.some((f) => f.path === 'pin.rb'));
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
  const app = createRepoApp({ root: dir, context: 3, config: { claude: {} } });
  await app.initForCli({ mode: 'worktree', ref: null });
  await app.core.createRound({ label: 'x' });
  const data = await store.load(dir);
  data.comments.push({ id: 'abcd', file: 'a.rb', side: 'new', startLine: 2, endLine: 2, snippet: ['  2'], body: 'x', status: 'open' });
  await store.save(dir, data, await app.core.info());
  await app.core.review(1);
  await app.core.fingerprint();
  cli(dir, ['diff']);
  cli(dir, ['comment', 'a.rb:2', 'Flagged.']);
  cli(dir, ['list']);

  assert.equal(run('--no-optional-locks', 'status', '--porcelain=v1', '--ignored', '--untracked-files=all'), before.status);
  assert.equal(fs.readFileSync(path.join(dir, '.git', 'info', 'exclude'), 'utf8'), before.exclude);
  assert.equal(fs.statSync(path.join(dir, '.git', 'index')).mtimeMs, before.index);
  assert.ok(!fs.existsSync(path.join(dir, '.redline')));
  assert.ok(store.storePaths(dir).dir.startsWith(process.env.REDLINE_HOME));
  assert.ok(fs.existsSync(store.storePaths(dir).comments));
});
