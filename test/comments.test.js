'use strict';

process.env.REDLINE_HOME = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'redline-home-'));

const assert = require('node:assert/strict');
const { execFile, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { promisify } = require('node:util');
const gitLib = require('../lib/git');
const store = require('../lib/store');

const BIN = path.join(__dirname, '..', 'bin', 'redline');
const cli = (cwd, args) => execFileSync(process.execPath, [BIN, ...args], { cwd, stdio: 'pipe', env: process.env }).toString();
const cliAsync = (cwd, args) => promisify(execFile)(process.execPath, [BIN, ...args], { cwd, env: process.env });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function sandbox() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'redline-comments-')));
  const run = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' }).toString();
  run('init', '-q', '-b', 'main');
  run('config', 'user.email', 'test@example.com');
  run('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(dir, 'a.rb'), 'def a\n  1\nend\n\ndef b\n  2\nend\n');
  run('add', '.');
  run('commit', '-qm', 'one');
  return dir;
}

const openIds = (dir) => JSON.parse(cli(dir, ['list', '--json'])).map((c) => c.id);
const comment = (dir, id) => JSON.parse(cli(dir, ['list', '--json', '--all'])).find((c) => c.id === id);

test('a resolve during a slow hub save is not lost', async () => {
  const dir = sandbox();
  cli(dir, ['comment', 'a.rb:2', 'Return 2 here.']);
  const [id] = openIds(dir);
  const info = await gitLib.repoInfo(dir);

  let resolving = null;
  await store.withLock(dir, async () => {
    const stale = await store.load(dir);
    resolving = cliAsync(dir, ['resolve', id]);
    await sleep(400);
    await store.save(dir, stale, info);
  });
  const { stdout } = await resolving;

  assert.match(stdout, new RegExp(`Resolved: ${id}`));
  assert.equal(comment(dir, id).status, 'resolved');
  assert.equal(fs.existsSync(store.storePaths(dir).lock), false);
});

test('resolve takes several ids, and reply --resolve replies and resolves in one step', () => {
  const dir = sandbox();
  cli(dir, ['comment', 'a.rb:2', 'One.']);
  cli(dir, ['comment', 'a.rb:6', 'Two.']);
  cli(dir, ['comment', '--general', 'Three.']);
  const [first, second, third] = openIds(dir);

  assert.match(cli(dir, ['resolve', first, second]), new RegExp(`Resolved: ${first}, ${second}`));
  assert.match(cli(dir, ['reply', third, 'Done', 'in', 'a.rb.', '--resolve']), new RegExp(`Replied to and resolved ${third}`));

  assert.deepEqual(openIds(dir), []);
  assert.equal(comment(dir, third).replies.at(-1).body, 'Done in a.rb.');
});

test('list --ids prints one line per open comment', () => {
  const dir = sandbox();
  cli(dir, ['comment', 'a.rb:2', '--kind', 'nit', 'Rename this. It reads badly.']);
  cli(dir, ['comment', '--general', 'Add a changelog entry.']);
  const [first, second] = openIds(dir);
  cli(dir, ['reply', second, 'Will do.']);

  const lines = cli(dir, ['list', '--ids']).trim().split('\n');
  assert.equal(lines[0], '2 open · 0 resolved');
  assert.equal(lines[1], `${first}  a.rb:2  [nit]  Rename this.`);
  assert.equal(lines[2], `${second}  general  [issue, 1 reply]  Add a changelog entry.`);
});

test('a note asks for no change', () => {
  const dir = sandbox();
  cli(dir, ['comment', 'a.rb:2', '--kind', 'note', 'This returns the value the spec expects.']);
  const [id] = openIds(dir);

  assert.equal(comment(dir, id).kind, 'note');
  assert.equal(cli(dir, ['list', '--ids']).trim().split('\n')[1], `${id}  a.rb:2  [note]  This returns the value the spec expects.`);
  const md = cli(dir, ['list']);
  assert.match(md, /`a\.rb:2` · line 2 · note added by Claude/);
  assert.match(md, /Comments of kind "note" explain the code and ask for no change/);
});

test('a second comment on the same lines does not repeat the snippet', () => {
  const dir = sandbox();
  cli(dir, ['comment', 'a.rb:2', 'First point.']);
  cli(dir, ['comment', 'a.rb:2', 'Second point.']);
  const [first] = openIds(dir);

  const markdown = cli(dir, ['list']);
  assert.equal(markdown.match(/^2 {2}\s*1$/gm).length, 1);
  assert.match(markdown, new RegExp(`Same lines as \\[${first}\\] above\\.`));
});

test('comments on blank lines are rejected', () => {
  const dir = sandbox();
  assert.throws(() => cli(dir, ['comment', 'a.rb:4', 'About the gap.']), (err) => /line 4 of a\.rb is blank/.test(err.stderr.toString()));
  assert.throws(() => cli(dir, ['comment', 'a.rb:4-4', 'About the gap.']), /Command failed/);
  cli(dir, ['comment', 'a.rb:3-5', 'A range that includes a blank line is fine.']);
  assert.equal(openIds(dir).length, 1);
});

test('a reopened comment says it was reopened', () => {
  const dir = sandbox();
  cli(dir, ['comment', 'a.rb:2', 'Return 2 here.']);
  const [id] = openIds(dir);
  cli(dir, ['resolve', id]);
  cli(dir, ['reopen', id, '--as', 'reviewer']);

  assert.match(cli(dir, ['list']), /> Reopened by reviewer after it was resolved\./);
  assert.match(cli(dir, ['list', '--ids']), /\[issue, reopened\]/);
  cli(dir, ['resolve', id]);
  assert.equal(comment(dir, id).reopenedAt, undefined);
});

test('list flags resolved comments whose code changed since they were resolved', () => {
  const dir = sandbox();
  fs.writeFileSync(path.join(dir, 'a.rb'), 'def a\n  10\nend\n\ndef b\n  2\nend\n');
  cli(dir, ['comment', 'a.rb:2', 'Use 10.']);
  const [id] = openIds(dir);
  cli(dir, ['resolve', id]);
  assert.doesNotMatch(cli(dir, ['list']), /Changed since resolved/);

  fs.writeFileSync(path.join(dir, 'a.rb'), '# moved down\ndef a\n  10\nend\n\ndef b\n  2\nend\n');
  assert.doesNotMatch(cli(dir, ['list']), /Changed since resolved/);

  fs.writeFileSync(path.join(dir, 'a.rb'), 'def a\n  1\nend\n\ndef b\n  2\nend\n');
  const markdown = cli(dir, ['list']);
  assert.match(markdown, /## Changed since resolved/);
  assert.match(markdown, new RegExp(`- \\[${id}\\] \`a\\.rb:2\`: Use 10\\.`));
  assert.match(cli(dir, ['list', '--ids']), new RegExp(`${id}  a\\.rb:2  \\[resolved, changed since\\]`));

  fs.writeFileSync(path.join(dir, 'a.rb'), 'def a\n  10\nend\n\ndef b\n  2\nend\n');
  assert.doesNotMatch(cli(dir, ['list']), /Changed since resolved/);
});
