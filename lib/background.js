'use strict';

const { execFile, execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { HOME, loadConfig } = require('./config');
const agents = require('./agents');
const { liveHub, ping } = require('./hubfile');

const CLI = path.join(__dirname, '..', 'bin', 'redline');
const LOG_FILE = path.join(HOME, 'hub.log');
const LABEL = 'local.redline.hub';
const PLIST = path.join(os.homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

class CliError extends Error {}

async function waitFor(check, timeoutMs) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const value = await check();
    if (value) return value;
    await sleep(200);
  }
  return null;
}

function hubArgs(opts) {
  return [CLI, 'hub', '--no-open', '--roots', opts.roots, '--port', String(opts.port)];
}

async function ensureHub(opts) {
  const live = await liveHub();
  if (live) return { hub: live, started: false };
  await fs.mkdir(HOME, { recursive: true });
  const log = fsSync.openSync(LOG_FILE, 'a');
  const child = spawn(process.execPath, hubArgs(opts), { detached: true, stdio: ['ignore', log, log], env: process.env });
  child.unref();
  fsSync.closeSync(log);
  const started = await waitFor(liveHub, 8000);
  if (!started) throw new CliError(`The hub didn't start. See ${LOG_FILE} for details.`);
  return { hub: started, started: true };
}

async function hubCall(hub, method, apiPath, body) {
  const res = await fetch(new URL(apiPath, hub.url), {
    method,
    headers: { 'X-Redline-Token': hub.token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new CliError(data.error || `The hub answered ${res.status}`);
  return data;
}

function openBrowser(url) {
  execFile(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], () => {});
}

function describeHub(hub) {
  if (hub.docker) return `in Docker at ${hub.url}`;
  if (hub.launchd) return `as a launchd service at ${hub.url}`;
  return `in the background at ${hub.url} (pid ${hub.pid})`;
}

async function openRepo(opts, root) {
  const { hub, started } = await ensureHub(opts);
  if (started) console.log(`Started the redline hub ${describeHub(hub)}.`);
  const { url } = await hubCall(hub, 'POST', 'api/hub/open', { path: root, compare: opts.compare });
  const full = new URL(url, hub.url).href;
  console.log(`Reviewing ${root}`);
  console.log(`  ${full}`);
  if (opts.open) openBrowser(full);
}

async function together(opts, roots) {
  const { hub } = await ensureHub(opts);
  const set = await hubCall(hub, 'POST', 'api/hub/sets', { paths: roots, name: opts.name });
  const full = new URL(set.url, hub.url).href;
  console.log(`Reviewing ${roots.length} repositories together as "${set.name}"`);
  console.log(`  ${full}`);
  if (opts.open) openBrowser(full);
}

async function startHub(opts) {
  const { hub, started } = await ensureHub(opts);
  console.log(`${started ? 'Started' : 'Already running:'} the redline hub ${describeHub(hub)}.`);
}

async function stopHub() {
  const hub = await liveHub();
  if (!hub) return console.log('No redline hub is running.');
  if (hub.docker) throw new CliError('The hub runs in Docker. Stop it with `docker compose down` in the redline folder.');
  if (hub.launchd) throw new CliError('launchd keeps the hub running. Run `redline service uninstall` to stop it for good.');
  try {
    process.kill(hub.pid, 'SIGTERM');
  } catch {
    throw new CliError(`Couldn't stop process ${hub.pid}.`);
  }
  const gone = await waitFor(async () => !(await ping(hub.url, 500)), 5000);
  console.log(gone ? 'Stopped the redline hub.' : `Sent a stop signal to process ${hub.pid}, but the hub still answers.`);
  return undefined;
}

async function hubStatus() {
  const hub = await liveHub();
  if (!hub) {
    console.log('No redline hub is running. Run `redline` in a repository, or `redline start`, to start one.');
    return;
  }
  console.log(`The redline hub is running ${describeHub(hub)}.`);
  console.log(`  Roots:  ${(hub.roots || []).join(', ')}`);
  console.log(`  Agent:  ${hub.ping.agent ? `the Send button runs ${hub.ping.agent}` : 'running agents from the page is off'}`);
}

function plistXml(opts) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const config = loadConfig();
  const agentDirs = Object.values(agents.ADAPTERS).map((a) => a.bin(config)).filter(Boolean).map((bin) => {
    try {
      return path.dirname(execFileSync('/bin/sh', ['-lc', 'command -v "$1"', 'sh', bin], { encoding: 'utf8' }).trim());
    } catch {
      return '';
    }
  });
  const pathEnv = [...agentDirs, path.dirname(process.execPath), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']
    .filter((p, i, all) => p && all.indexOf(p) === i).join(':');
  const env = { REDLINE_LAUNCHD: '1', PATH: pathEnv };
  if (process.env.REDLINE_HOME) env.REDLINE_HOME = process.env.REDLINE_HOME;
  const args = [process.execPath, ...hubArgs(opts)];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((a) => `    <string>${esc(a)}</string>`).join('\n')}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${Object.entries(env).map(([k, v]) => `    <key>${k}</key>\n    <string>${esc(v)}</string>`).join('\n')}
  </dict>
  <key>WorkingDirectory</key>
  <string>${esc(os.homedir())}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${esc(LOG_FILE)}</string>
  <key>StandardErrorPath</key>
  <string>${esc(LOG_FILE)}</string>
</dict>
</plist>
`;
}

function launchctl(args) {
  return new Promise((resolve) => {
    execFile('launchctl', args, (err, stdout, stderr) => resolve({ ok: !err, out: `${stdout}${stderr}`.trim() }));
  });
}

async function service(opts, action, dryRun) {
  if (process.platform !== 'darwin') throw new CliError('The launchd service is only available on macOS.');
  const domain = `gui/${process.getuid()}`;
  switch (action) {
    case 'install': {
      const xml = plistXml(opts);
      if (dryRun) {
        console.log(`Would write ${PLIST}:\n`);
        console.log(xml);
        return;
      }
      const live = await liveHub();
      if (live && !live.launchd && !live.docker) {
        throw new CliError('A background hub is already running. Run `redline stop` first, then install the service.');
      }
      await fs.mkdir(path.dirname(PLIST), { recursive: true });
      await fs.mkdir(HOME, { recursive: true });
      await launchctl(['bootout', `${domain}/${LABEL}`]);
      await fs.writeFile(PLIST, xml);
      const res = await launchctl(['bootstrap', domain, PLIST]);
      if (!res.ok) throw new CliError(`launchctl couldn't load the service: ${res.out}`);
      const hub = await waitFor(liveHub, 8000);
      console.log(hub ? `Installed. launchd now keeps the hub running ${describeHub(hub)}, including after you log in.` : `Installed ${PLIST}, but the hub hasn't answered yet. See ${LOG_FILE}.`);
      return;
    }
    case 'uninstall': {
      await launchctl(['bootout', `${domain}/${LABEL}`]);
      await fs.rm(PLIST, { force: true });
      console.log('Removed the launchd service. The hub is stopped.');
      return;
    }
    case 'status': {
      const loaded = await launchctl(['print', `${domain}/${LABEL}`]);
      const installed = fsSync.existsSync(PLIST);
      console.log(installed ? `Installed at ${PLIST}${loaded.ok ? ' and loaded.' : ', but not loaded.'}` : 'The launchd service isn\'t installed. Run `redline service install` to install it.');
      return;
    }
    default:
      throw new CliError('usage: redline service install [--dry-run] | uninstall | status');
  }
}

module.exports = { CliError, ensureHub, openRepo, together, startHub, stopHub, hubStatus, service };
