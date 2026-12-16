'use strict';

process.env.REDLINE_HOME = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'redline-home-'));

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createHub } = require('../lib/hub');
const { isLocalHost } = require('../lib/http');

function repo(dir) {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: dir });
}

test('hub finds repos, counts changes and only resolves ids inside its roots', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'redline-hub-')));
  repo(path.join(root, 'app'));
  repo(path.join(root, 'group', 'service'));
  repo(path.join(root, 'node_modules', 'ignored'));
  repo(path.join(root, '.hidden', 'ignored'));
  fs.writeFileSync(path.join(root, 'app', 'a.txt'), 'a\n');
  const store = require('../lib/store');
  fs.mkdirSync(store.storePaths(path.join(root, 'app')).dir, { recursive: true });
  fs.writeFileSync(store.storePaths(path.join(root, 'app')).comments, '{"comments":[{"id":"x","status":"open"}]}');

  const hub = createHub({ roots: [root] });
  const { repos } = await hub.list();
  assert.deepEqual(repos.map((r) => [r.rel, r.changed, r.open]), [['app', 1, 1], ['group/service', 0, 0]]);
  assert.equal(await hub.resolve(encodeURIComponent('group/service')), path.join(root, 'group', 'service'));
  assert.equal(await hub.resolve(encodeURIComponent('../etc')), null);
  assert.equal(await hub.resolve('%E0%A4%A'), null);
  assert.equal(await hub.resolve(encodeURIComponent('node_modules/ignored')), null);
});

test('only local Host headers are accepted', () => {
  assert.ok(isLocalHost('127.0.0.1:4711'));
  assert.ok(isLocalHost('localhost:4798'));
  assert.ok(isLocalHost('[::1]:4711'));
  assert.ok(!isLocalHost('evil.example:4711'));
  assert.ok(!isLocalHost('127.0.0.1.evil.example'));
  assert.ok(!isLocalHost(undefined));
});

test('hub registers repositories only through the token-protected API', async () => {
  const { createServer } = require('../lib/server');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'redline-hub-')));
  const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'redline-outside-')));
  repo(outside);
  const app = createServer({ mode: 'hub', roots: [root], context: 3, config: { claude: { bin: 'claude', allowedTools: [] } }, claudeEnabled: false });
  const { url } = await app.listen({ port: 0, host: '127.0.0.1' });
  try {
    const open = await fetch(`${url}open?path=${encodeURIComponent(outside)}`, { redirect: 'manual' });
    assert.equal(open.status, 404);
    const api = await fetch(`${url}api/hub/open`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: outside }) });
    assert.equal(api.status, 403);
    const repos = await (await fetch(`${url}api/ping`)).json();
    assert.deepEqual(repos.roots, [root]);
    assert.equal(fs.existsSync(path.join(process.env.REDLINE_HOME, 'hub-extras.json')), false);
  } finally {
    app.server.close();
  }
});
