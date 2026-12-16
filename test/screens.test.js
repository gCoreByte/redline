'use strict';

process.env.REDLINE_HOME = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'redline-home-'));
process.env.REDLINE_SECRETS = 'keychain';
process.env.REDLINE_SECURITY_BIN = require('node:path').join(__dirname, 'fixtures', 'fake-security.js');

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const store = require('../lib/store');
const gitLib = require('../lib/git');
const screens = require('../lib/screens');
const logins = require('../lib/logins');
const otp = require('../lib/otp');
const browserLib = require('../lib/browser');
const { findChrome } = browserLib;

const BIN = path.join(__dirname, '..', 'bin', 'redline');
const cli = (cwd, args) => execFileSync(process.execPath, [BIN, ...args], { cwd, stdio: 'pipe', env: process.env }).toString();

function sandbox() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'redline-shots-')));
  const run = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' }).toString();
  run('init', '-q', '-b', 'main');
  run('config', 'user.email', 'test@example.com');
  run('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(dir, 'page.html'), '<h1>Hi</h1>\n');
  run('add', '.');
  run('commit', '-qm', 'one');
  fs.writeFileSync(path.join(dir, 'page.html'), '<h1>Hello</h1>\n');
  return { dir, run };
}

const OTP_SECRET = 'JBSWY3DPEHPK3PXP';

function fakeApp() {
  const server = http.createServer((req, res) => {
    const signedIn = /session=ok/.test(req.headers.cookie || '');
    if (req.url.startsWith('/login?') && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const form = new URLSearchParams(body);
        const ok = form.get('email') === 'tester@example.com' && form.get('pw') === 'local-test-pw';
        const back = new URL(req.url, 'http://x').searchParams.get('back') || '/';
        res.writeHead(302, ok ? { 'Set-Cookie': 'session=ok; Path=/', Location: back } : { Location: req.url });
        res.end();
      });
      return;
    }
    if (req.url.startsWith('/login?') || req.url === '/login') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<form method="post" action="${req.url}"><input name="email" type="email"><input name="pw" type="password"><button type="submit">Sign in</button></form>`);
      return;
    }
    if (req.url === '/login3' && req.method === 'POST') {
      res.writeHead(302, { 'Set-Cookie': 'pending=1; Path=/', Location: '/otp' });
      res.end();
      return;
    }
    if (req.url === '/login3') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<form method="post" action="/login3"><input name="email" type="email"><input name="pw" type="password"><button type="submit">Sign in</button></form>');
      return;
    }
    if (req.url === '/otp' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const code = new URLSearchParams(body).get('otp_code');
        const ok = [0, -30000].some((d) => otp.totp(OTP_SECRET, Date.now() + d) === code);
        res.writeHead(302, ok ? { 'Set-Cookie': 'session=ok; Path=/', Location: '/private' } : { Location: '/otp' });
        res.end();
      });
      return;
    }
    if (req.url === '/otp') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<form method="post" action="/otp"><input name="otp_code" autocomplete="one-time-code" inputmode="numeric"><button type="submit">Verify</button></form>');
      return;
    }
    if (req.url === '/private3' && !signedIn) {
      res.writeHead(302, { Location: '/login3' });
      res.end();
      return;
    }
    if (req.url.startsWith('/login2')) {
      const back = new URL(req.url, 'http://x').searchParams.get('back') || '/';
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<form method="post" action="/login?back=${back}"><div id="step1"><input name="email" type="email"><button type="button" onclick="setTimeout(() => { step1.hidden = true; step2.hidden = false; }, 200)">Next</button></div>
        <div id="step2" hidden><input name="pw" type="password"><button type="submit">Sign in</button></div></form>`);
      return;
    }
    if (req.url === '/private2' && !signedIn) {
      res.writeHead(302, { Location: '/login2?back=/private2' });
      res.end();
      return;
    }
    if (req.url === '/private' && !signedIn) {
      res.writeHead(302, { Location: '/login?back=/private' });
      res.end();
      return;
    }
    if (req.url === '/clients') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(`<body style="margin:0;font:16px sans-serif"><h1>Clients</h1><button onclick="setTimeout(() => { document.querySelector('.modal').hidden = false; }, 300)">New client</button>
        <div class="modal" hidden style="position:fixed;left:100px;top:120px;width:320px;height:180px;background:#fff;border:2px solid #333">
          <label>Name <input id="client-name"></label><p id="echo"></p></div>
        <script>document.getElementById('client-name').addEventListener('input', (e) => { document.getElementById('echo').textContent = 'Typed ' + e.target.value; });</script></body>`);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(`<body style="margin:0;font:16px sans-serif"><div style="height:1400px;background:linear-gradient(#fff,#ccd)"><h1>${req.url === '/private' ? 'Secret dashboard' : 'Public home'}</h1></div></body>`);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` })));
}

test('logins never expose passwords and are stored privately', async () => {
  const login = await logins.create({ name: 'Admin local', url: 'http://localhost:4000/login', project: 'shop-api', username: 'bot', password: 'secret-value' });
  assert.equal(login.id, 'admin-local');
  assert.equal(login.password, undefined);
  assert.equal(login.hasPassword, true);
  const file = path.join(process.env.REDLINE_HOME, 'logins.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /secret-value/);
  assert.equal((await logins.list({ project: '/Users/x/dev/shop-api' })).length, 1);
  assert.equal((await logins.list({ project: '/Users/x/dev/blog' })).length, 0);
  const updated = await logins.update('admin-local', { username: 'bot2', password: '' });
  assert.equal(updated.username, 'bot2');
  assert.equal((await logins.get('admin-local')).password, 'secret-value');
  await assert.rejects(logins.create({ name: 'x', url: 'ftp://nope', username: 'a', password: 'b' }), /http/);
  await logins.remove('admin-local');
  assert.doesNotMatch(fs.readFileSync(path.join(process.env.REDLINE_HOME, 'fake-keychain.json'), 'utf8'), /secret-value/);
});

test('logins move plaintext passwords and one-time code secrets into the Keychain', async () => {
  const file = path.join(process.env.REDLINE_HOME, 'logins.json');
  const before = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).logins : [];
  const old = { id: 'old-plain', name: 'Old plain', url: 'http://localhost:4000/login', username: 'bot', password: 'plain-pw', otpSecret: 'JBSWY3DPEHPK3PXP' };
  fs.writeFileSync(file, JSON.stringify({ logins: [...before, old] }), { mode: 0o600 });
  const listed = (await logins.list()).find((l) => l.id === 'old-plain');
  assert.equal(listed.hasPassword, true);
  assert.equal(listed.hasOtp, true);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /plain-pw|JBSWY3DPEHPK3PXP/);
  const full = await logins.get('old-plain');
  assert.equal(full.password, 'plain-pw');
  assert.equal(full.otpSecret, 'JBSWY3DPEHPK3PXP');
  assert.equal((await logins.update('old-plain', { clearOtp: true })).hasOtp, false);
  assert.equal((await logins.get('old-plain')).otpSecret, undefined);
  await logins.remove('old-plain');
  await assert.rejects(logins.get('old-plain'), /No login/);
});

test('pages, suggestions and screenshot comments', async () => {
  const { dir } = sandbox();
  await screens.saveSettings(dir, { baseUrl: 'http://localhost:3000/' });
  assert.equal((await screens.readConfig(dir)).baseUrl, 'http://localhost:3000');
  const page = await screens.addPage(dir, { path: 'settings', name: 'Settings' });
  assert.deepEqual([page.id, page.path, page.width], ['settings', '/settings', 1440]);
  await assert.rejects(screens.addPage(dir, { path: '/settings' }), /already/);
  const s = await screens.suggest(dir, { path: 'http://localhost:3000/orders?x=1', name: 'Orders', reason: 'New table' });
  assert.equal(s.path, '/orders?x=1');
  assert.equal((await screens.suggest(dir, { path: '/settings' })).duplicate, true);
  await screens.addPage(dir, { path: s.path, name: s.name, suggestion: s.id });
  assert.equal((await screens.readConfig(dir)).suggestions.length, 0);
  assert.match(cli(dir, ['shots']), /settings {2}\/settings/);

  const { dir: fresh } = sandbox();
  const hosted = await screens.suggest(fresh, { path: 'http://localhost:4040/blog/1', name: 'Blog post' });
  assert.equal(hosted.baseUrl, 'http://localhost:4040');
  await assert.rejects(screens.capture(fresh), /app URL/);
  await screens.saveSettings(fresh, { baseUrl: 'http://localhost:4040' });
  await assert.rejects(screens.capture(fresh), /waiting for the reviewer/);
  await screens.saveSettings(fresh, { baseUrl: '' });
  await screens.addPage(fresh, { path: hosted.path, name: hosted.name, suggestion: hosted.id });
  assert.equal((await screens.readConfig(fresh)).baseUrl, 'http://localhost:4040');
  cli(dir, ['shots', 'suggest', '/profile', '--name', 'Profile', '--reason', 'Avatar moved']);
  assert.equal((await screens.readConfig(dir)).suggestions[0].by, 'claude');

  const capDir = path.join(screens.paths(dir).captures, 'c1-abcd');
  fs.mkdirSync(capDir, { recursive: true });
  fs.writeFileSync(path.join(capDir, 'settings.png'), 'png');
  fs.writeFileSync(path.join(capDir, 'capture.json'), JSON.stringify({ id: 'c1-abcd', n: 1, label: 'Capture 1', source: 'local', shots: [{ page: 'settings', name: 'Settings', url: 'http://localhost:3000/settings', file: 'settings.png', width: 1440, height: 2000 }] }));
  const capDir2 = path.join(screens.paths(dir).captures, 'c2-ef01');
  fs.mkdirSync(capDir2, { recursive: true });
  fs.writeFileSync(path.join(capDir2, 'orders.png'), 'png');
  fs.writeFileSync(path.join(capDir2, 'capture.json'), JSON.stringify({ id: 'c2-ef01', n: 2, label: 'Retake of Orders', source: 'local', at: '2026-12-15T12:00:00Z', shots: [{ page: 'orders', name: 'Orders', url: 'http://localhost:3000/orders?x=1', file: 'orders.png', width: 1440, height: 900 }] }));
  const ref = path.join(screens.paths(dir).captures, 'c3-aaaa');
  fs.mkdirSync(ref, { recursive: true });
  fs.writeFileSync(path.join(ref, 'capture.json'), JSON.stringify({ id: 'c3-aaaa', n: 3, label: 'Reference', source: 'reference', shots: [{ page: 'settings', name: 'Settings', file: 'settings.png', width: 1440, height: 900 }] }));
  const { latest } = await screens.state(dir, dir);
  assert.deepEqual(latest.map((s) => [s.page, s.capture]), [['settings', 'c1-abcd'], ['orders', 'c2-ef01']]);
  const listing = cli(dir, ['shots', 'latest']);
  assert.ok(listing.includes(path.join(capDir, 'settings.png')));
  assert.ok(listing.includes(path.join(capDir2, 'orders.png')));
  await screens.addPage(dir, { path: '/billing', name: 'Billing' });
  assert.equal((await screens.state(dir, dir)).latest[2].error, 'Not captured yet.');
  fs.rmSync(ref, { recursive: true });

  cli(dir, ['comment', '--shot', 'c1-abcd/settings@10,20,300,40', '--kind', 'issue', 'Tabs overlap the heading']);
  const md = cli(dir, ['list']);
  assert.match(md, /## Screenshots/);
  assert.match(md, /region at x 10–310, y 20–60/);
  assert.ok(md.includes(path.join(capDir, 'settings.png')));
  assert.match(md, /redline shots capture --page settings/);
  assert.match(cli(dir, ['list', '--ids']), /screenshot settings/);
  assert.throws(() => cli(dir, ['comment', '--shot', 'c1-abcd/missing', 'x']), /doesn't exist/);

  await screens.updatePage(dir, 'settings', { sketch: { id: 'sk-123', title: 'Settings target' } });
  assert.deepEqual((await screens.readConfig(dir)).pages[0].sketch, { id: 'sk-123', title: 'Settings target' });
  await assert.rejects(screens.updatePage(dir, 'settings', { sketch: '../bad' }), /Invalid sketch id/);
  cli(dir, ['comment', '--shot', 'c1-abcd/settings', 'Match the sketch']);
  const withSketch = cli(dir, ['list']);
  assert.match(withSketch, /sketch "Settings target" \(id `sk-123`\)/);
  assert.match(cli(dir, ['shots']), /target sketch sk-123 "Settings target"/);
  await screens.updatePage(dir, 'settings', { sketch: null });
  assert.equal((await screens.readConfig(dir)).pages[0].sketch, null);

  const data = await store.load(dir);
  const info = await gitLib.repoInfo(dir);
  await assert.rejects(store.withLock(dir, async () => screens.shotRef(dir, await screens.getCapture(dir, 'nope'), { page: 'settings' })), /No capture/);
  assert.equal(data.comments[0].shot.rect.w, 300);
  assert.ok(info);
});

test('capturing signs in with a saved login and leaves the repository untouched', { skip: !findChrome() && 'Chrome is not installed' }, async () => {
  const { dir, run } = sandbox();
  const before = run('status', '--porcelain', '--ignored');
  const app = await fakeApp();
  try {
    await logins.create({ name: 'Tester', url: `${app.url}/login`, username: 'tester@example.com', password: 'local-test-pw' });
    await screens.saveSettings(dir, { baseUrl: app.url });
    await screens.addPage(dir, { path: '/', name: 'Home', width: 800, height: 600 });
    await screens.addPage(dir, { path: '/private', name: 'Dashboard', login: 'tester', width: 800, height: 600, fullPage: false });
    const capture = await screens.capture(dir, {});
    assert.deepEqual(capture.shots.map((s) => s.error || null), [null, null]);
    const [home, dash] = capture.shots;
    assert.equal(home.width, 800);
    assert.ok(home.height >= 1400, `full-page height was ${home.height}`);
    assert.equal(dash.height, 600);
    assert.match(dash.finalUrl, /\/private$/);
    const png = fs.readFileSync(screens.imageFile(dir, capture.id, 'dashboard'));
    assert.equal(png.subarray(1, 4).toString(), 'PNG');
    assert.equal(run('status', '--porcelain', '--ignored'), before);
  } finally {
    app.server.close();
  }
});

test('steps open a modal before the screenshot and only captures the element', { skip: !findChrome() && 'Chrome is not installed' }, async () => {
  const { dir } = sandbox();
  const app = await fakeApp();
  try {
    assert.throws(() => browserLib.cleanSteps('jump .x'), /Unknown step/);
    assert.deepEqual(browserLib.parseStep('type #a = x = y'), { action: 'type', selector: '#a', text: 'x = y' });
    await screens.saveSettings(dir, { baseUrl: app.url });
    const page = await screens.addPage(dir, { path: '/clients', name: 'New client modal', width: 800, height: 600, steps: 'click text:New client\nwait .modal\ntype #client-name = Acme', only: '.modal' });
    assert.deepEqual(page.steps, ['click text:New client', 'wait .modal', 'type #client-name = Acme']);
    await screens.addPage(dir, { path: '/clients', name: 'Broken step', width: 800, height: 600, steps: ['click text:Nothing here'] });
    const capture = await screens.capture(dir, {});
    const [modal, broken] = capture.shots;
    assert.equal(modal.error, undefined);
    assert.equal(modal.width, 324 + 16);
    assert.equal(modal.height, 184 + 16);
    assert.match(broken.error, /Step "click text:Nothing here" failed: Couldn't find text:Nothing here/);

    const browser = await browserLib.launch({ config: {}, profile: 'steps-check' });
    try {
      const tab = await browser.newPage({ width: 800, height: 600 });
      await tab.goto(`${app.url}/clients`);
      await browserLib.runSteps(tab, page.steps);
      assert.equal(await tab.evaluate("document.getElementById('echo').textContent"), 'Typed Acme');
    } finally {
      await browser.close();
    }
  } finally {
    app.server.close();
  }
});

test('a login with steps signs in across several screens', { skip: !findChrome() && 'Chrome is not installed' }, async () => {
  const { dir } = sandbox();
  const app = await fakeApp();
  try {
    await assert.rejects(logins.create({ name: 'Leaky', url: `${app.url}/login2`, username: 'a', password: 'local-test-pw', steps: 'type #step2 input = local-test-pw' }), /\{password\}/);
    const login = await logins.create({
      name: 'Two screens',
      url: `${app.url}/login2`,
      username: 'tester@example.com',
      password: 'local-test-pw',
      steps: 'type input[name=email] = {username}\nclick text:Next\ntype input[name=pw] = {password}\nclick text:Sign in',
    });
    assert.equal(login.steps.length, 4);
    assert.equal((await logins.list()).find((l) => l.id === login.id).password, undefined);
    await screens.saveSettings(dir, { baseUrl: app.url });
    await screens.addPage(dir, { path: '/private2', name: 'Two-screen dashboard', login: login.id, width: 800, height: 600, fullPage: false });
    const capture = await screens.capture(dir, {});
    assert.equal(capture.shots[0].error, undefined);
    assert.match(capture.shots[0].finalUrl, /\/private2$/);
  } finally {
    app.server.close();
  }
});

test('a login fills the one-time code that follows the password', { skip: !findChrome() && 'Chrome is not installed' }, async () => {
  const { dir } = sandbox();
  const app = await fakeApp();
  try {
    assert.throws(() => otp.parseSecret('not base32!'), /base32/);
    assert.equal(otp.parseSecret(`otpauth://totp/App:me?secret=${OTP_SECRET.toLowerCase()}&issuer=App`), OTP_SECRET);
    assert.equal(otp.totp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 59000), '287082');
    await assert.rejects(logins.create({ name: 'No secret', url: `${app.url}/login3`, username: 'a', password: 'pw', steps: 'type #code = {otp}' }), /\{otp\}/);
    const login = await logins.create({ name: 'With code', url: `${app.url}/login3`, username: 'tester@example.com', password: 'local-test-pw', otpSecret: `otpauth://totp/App:me?secret=${OTP_SECRET}` });
    const shown = (await logins.list()).find((l) => l.id === login.id);
    assert.equal(shown.otpSecret, undefined);
    assert.equal(shown.hasOtp, true);
    await screens.saveSettings(dir, { baseUrl: app.url });
    await screens.addPage(dir, { path: '/private3', name: 'Code dashboard', login: login.id, width: 800, height: 600, fullPage: false });
    const capture = await screens.capture(dir, {});
    assert.equal(capture.shots[0].error, undefined);
    assert.match(capture.shots[0].finalUrl, /\/private3$/);
    await logins.update(login.id, { clearOtp: true });
    assert.equal((await logins.list()).find((l) => l.id === login.id).hasOtp, false);
  } finally {
    app.server.close();
  }
});
