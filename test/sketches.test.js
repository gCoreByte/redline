'use strict';

const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

process.env.REDLINE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'redline-home-'));
process.env.IMAGINATION_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'imagination-home-'));

const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const { execFileSync } = require('node:child_process');
const { createServer } = require('../lib/server');
const agents = require('../lib/agents');
const store = require('../lib/store');

const TOKEN = 'a'.repeat(48);
fs.writeFileSync(path.join(process.env.IMAGINATION_HOME, 'token'), TOKEN);

function fakeImagination() {
  const sketches = new Map();
  const created = [];
  const server = http.createServer((req, res) => {
    const reply = (status, body, type = 'application/json') => {
      res.writeHead(status, { 'Content-Type': type });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    if (req.url === '/health') return reply(200, { ok: true, app: 'imagination' });
    if (req.headers['x-imagination-token'] !== TOKEN) return reply(403, { error: 'token' });
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      const m = /^\/api\/sketches(?:\/([a-z0-9]+)(\/thumbnail)?)?$/.exec(req.url);
      if (!m) return reply(404, { error: 'nope' });
      if (!m[1] && req.method === 'GET') return reply(200, [...sketches.values()]);
      if (!m[1] && req.method === 'POST') {
        const meta = { id: `sk${sketches.size + 1}`, title: body.title, head: 0, dirty: false, openComments: 0, updatedAt: new Date().toISOString() };
        sketches.set(meta.id, meta);
        created.push(body);
        return reply(201, meta);
      }
      const meta = sketches.get(m[1]);
      if (!meta) return reply(404, { error: `No sketch "${m[1]}"` });
      if (m[2]) return reply(200, '<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'image/svg+xml');
      return reply(200, { meta, draft: { elements: [] }, versions: [], comments: [] });
    });
    return undefined;
  });
  return { server, sketches, created };
}

function sandbox() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'redline-sketch-')));
  const run = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' }).toString();
  run('init', '-q', '-b', 'main');
  run('config', 'user.email', 'test@example.com');
  run('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(dir, 'a.rb'), 'def a\n  1\nend\n');
  run('add', '.');
  run('commit', '-qm', 'one');
  fs.writeFileSync(path.join(dir, 'a.rb'), 'def a\n  2\nend\n');
  return dir;
}

test('sketches attach to a review, link to comments and reach Claude through redline list', async () => {
  const fake = fakeImagination();
  await new Promise((r) => fake.server.listen(0, '127.0.0.1', r));
  process.env.IMAGINATION_URL = `http://127.0.0.1:${fake.server.address().port}`;
  const dir = sandbox();
  const app = createServer({ mode: 'single', root: dir, context: 3, config: { claude: { bin: 'claude', allowedTools: [] } } });
  const { url } = await app.listen({ port: 0, host: '127.0.0.1' });
  try {
    const page = await fetch(url).then((r) => r.text());
    const token = /name="redline-token" content="([^"]+)"/.exec(page)[1];
    assert.match(page, /sketches/, 'the page gets the sketches feature');
    const call = (method, p, body) => fetch(new URL(`api${p}`, url), {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Redline-Token': token },
      body: body && JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, body: await r.json() }));

    const attached = await call('POST', '/sketches', { title: 'Checkout page' });
    assert.equal(attached.status, 200);
    assert.equal(attached.body.sketch.title, 'Checkout page');
    assert.match(attached.body.url, /\/s\/sk1$/);
    assert.equal(fake.created[0].source.app, 'redline');

    const comment = (await call('POST', '/comments', { file: 'a.rb', startLine: 2, endLine: 2, body: 'Show the total here' })).body;
    const linked = await call('POST', `/comments/${comment.id}/sketch`, {});
    assert.equal(linked.body.comment.sketch.id, 'sk2');
    assert.equal(fake.created[1].title, 'a.rb:2: Show the total here');
    assert.equal(fake.created[1].source.commentId, comment.id);
    assert.equal((await call('POST', `/comments/${comment.id}/sketch`, {})).body.sketch.id, 'sk2', 'a second click reuses the sketch');

    const review = (await call('GET', '/review')).body;
    assert.deepEqual(review.sketches.map((sk) => sk.id), ['sk1']);
    assert.match(review.sketchInfo.sk1.thumbnail, /^data:image\/svg\+xml;base64,/);
    assert.equal(review.sketchInfo.sk2.title, 'a.rb:2: Show the total here');

    const markdown = fs.readFileSync(store.storePaths(dir).review, 'utf8');
    assert.match(markdown, /## Sketches/);
    assert.match(markdown, /"Checkout page" \(id `sk1`\)/);
    assert.match(markdown, /The reviewer drew a sketch for this comment: "a\.rb:2: Show the total here" \(id `sk2`\)\. Look at it with the imagination MCP tool `read_sketch`/);

    const fp1 = (await call('GET', '/fingerprint')).body.sketches;
    fake.sketches.get('sk1').updatedAt = new Date(Date.now() + 1000).toISOString();
    assert.notEqual((await call('GET', '/fingerprint')).body.sketches, fp1, 'drawing in imagination reloads the review');

    assert.equal((await call('DELETE', '/sketches/sk1')).body.sketches.length, 0);
    assert.equal((await call('DELETE', `/comments/${comment.id}/sketch`)).body.sketch, undefined);
    assert.equal((await call('POST', '/sketches', { id: 'missing' })).status, 404);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['.git', 'a.rb'], 'sketches leave no trace in the repository');
  } finally {
    app.cleanup();
    app.server.close();
    fake.server.close();
  }
});

test('Claude runs get the imagination MCP server and only the tools they need', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'redline-mcp-'));
  const argsFile = path.join(dir, 'args.json');
  const bin = path.join(dir, 'fake-claude');
  fs.writeFileSync(bin, `#!${process.execPath}\nrequire('fs').writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));\nprocess.stdin.resume();\nprocess.stdin.on('end', () => console.log(JSON.stringify({ type: 'result', result: 'ok' })));\n`, { mode: 0o755 });
  const config = { claude: { bin } };
  const runner = new agents.AgentRunner({ root: dir, config });
  await new Promise((resolve) => {
    runner.start(agents.choose({ ...config, agent: 'claude' }, {}), {
      kind: 'sketch', prompt: 'x', cwd: dir, mcpServers: { imagination: { command: 'imagination', args: ['mcp'] } }, mcpTools: [{ server: 'imagination', tool: 'read_sketch' }], onDone: resolve,
    });
  });
  const args = JSON.parse(fs.readFileSync(argsFile, 'utf8'));
  assert.ok(args.includes('--strict-mcp-config'));
  assert.deepEqual(JSON.parse(args[args.indexOf('--mcp-config') + 1]).mcpServers.imagination, { command: 'imagination', args: ['mcp'] });
  assert.equal(args[args.indexOf('--allowedTools') + 1], 'mcp__imagination__read_sketch');
  assert.match(runner.snapshot().log[0].text, /build what the sketches show/);
  fs.rmSync(dir, { recursive: true, force: true });
});
