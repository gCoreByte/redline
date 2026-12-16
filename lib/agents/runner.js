'use strict';

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');
const { short } = require('./text');

const MAX_LOG = 400;
const BIN_DIR = path.join(__dirname, '..', '..', 'bin');
const PERMISSION_TIMEOUT_MS = 20 * 60 * 1000;
const RUNS = new Map();
let permissionEndpoint = null;

function setPermissionEndpoint(url) {
  permissionEndpoint = url;
}

function handlePermissionRequest(secret, body) {
  const runner = typeof secret === 'string' ? RUNS.get(secret) : null;
  if (!runner) return Promise.resolve({ behavior: 'deny', message: 'This agent run is no longer active in redline.' });
  return runner.requestPermission(body || {});
}

class AgentRunner {

  constructor({ root, config }) {
    this.root = root;
    this.config = config;
    this.child = null;
    this.adapter = null;
    this.state = { status: 'idle', agent: null, kind: null, log: [], pending: [], startedAt: null, endedAt: null, result: null, error: null, costUsd: null };
    this.seq = 0;
    this.waiters = new Map();
    this.rules = [];
    this.secret = null;
  }

  snapshot() {
    return { ...this.state, running: this.state.status === 'running' };
  }

  push(entry) {
    this.state.log.push({ i: this.seq++, at: new Date().toISOString(), ...entry });
    if (this.state.log.length > MAX_LOG) this.state.log.splice(0, this.state.log.length - MAX_LOG);
  }

  busy() {
    if (this.child) throw Object.assign(new Error(`${this.adapter ? this.adapter.name : 'The agent'} is already running`), { status: 409 });
  }

  start(adapter, task) {
    this.busy();
    const { onDone } = task;
    this.adapter = adapter;
    this.rules = [];
    this.secret = null;
    this.cwd = task.cwd || this.root;
    if (adapter.approvals && permissionEndpoint) {
      this.secret = crypto.randomBytes(18).toString('hex');
      RUNS.set(this.secret, this);
    }
    const permission = this.secret ? { url: permissionEndpoint, secret: this.secret } : null;
    const { bin, args, env: extraEnv, stdin } = adapter.build({ ...task, cwd: this.cwd }, { config: this.config, permission, timeoutMs: PERMISSION_TIMEOUT_MS });
    const parser = adapter.createParser({ root: this.root, kind: task.kind });

    this.state = { status: 'running', agent: adapter.id, kind: task.kind, mode: task.mode || null, log: [], pending: [], startedAt: new Date().toISOString(), endedAt: null, result: null, error: null, costUsd: null };
    const env = {
      ...process.env,
      PATH: `${BIN_DIR}${path.delimiter}${process.env.PATH || ''}`,
      REDLINE_AGENT: adapter.author(this.config),
      ...extraEnv,
    };
    let child;
    try {
      child = spawn(bin, args, { cwd: this.cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      this.finish(null, `Could not start ${bin}: ${err.message}`, onDone);
      return this.snapshot();
    }
    this.child = child;
    this.push({ t: 'info', text: adapter.startMessage(task.kind, adapter.name) });
    for (const note of adapter.runNotes(task)) this.push({ t: 'info', text: note });

    const take = (entries) => {
      for (const entry of entries) this.push(entry);
    };
    let buffer = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        take(parser.line(line));
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    child.on('error', (err) => {
      this.finish(null, err.code === 'ENOENT' ? adapter.missingMessage(bin) : err.message, onDone);
    });
    child.on('close', (code, signal) => {
      if (buffer) take(parser.line(buffer));
      take(parser.end ? parser.end() : []);
      this.state.result = parser.result ?? null;
      this.state.costUsd = parser.costUsd ?? null;
      if (parser.error) this.state.error = parser.error;
      let error = null;
      if (signal) error = 'Stopped.';
      else if (code !== 0) error = this.state.error || short(stderr, 600) || `${adapter.name} exited with code ${code}`;
      else if (parser.error) error = parser.error;
      this.finish(code, error, onDone);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(stdin);
    return this.snapshot();
  }

  note(text) {
    this.push({ t: 'error', text });
  }

  requestPermission({ tool_name: tool, input = {} }) {
    if (this.state.status !== 'running' || !this.adapter) return Promise.resolve({ behavior: 'deny', message: 'The run has ended.' });
    const { adapter } = this;
    if (this.rules.some((r) => adapter.ruleMatches(r, tool, input))) {
      this.push({ t: 'info', text: `Allowed ${tool} ${short(adapter.requestTarget(tool, input), 160)} (you allowed this for the run)` });
      return Promise.resolve({ behavior: 'allow' });
    }
    const home = os.homedir();
    const rel = (p) => {
      if (!p) return p;
      if (p.startsWith(this.cwd + path.sep)) return path.relative(this.cwd, p);
      return p === home || p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p;
    };
    const desc = adapter.describeRequest(tool, input, rel);
    const id = crypto.randomBytes(4).toString('hex');
    const entry = { id, tool, title: desc.title, detail: desc.detail, ruleLabel: desc.ruleLabel, at: new Date().toISOString() };
    this.state.pending.push(entry);
    this.push({ t: 'ask', text: `${desc.title}: ${short(desc.detail, 300)}` });
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.decide(id, 'deny', 'Nobody answered in redline in time.'), PERMISSION_TIMEOUT_MS);
      this.waiters.set(id, { resolve, timer, rule: desc.rule });
    });
  }

  decide(id, decision, reason) {
    const waiter = this.waiters.get(id);
    const entry = this.state.pending.find((p) => p.id === id);
    if (!waiter || !entry) return this.snapshot();
    clearTimeout(waiter.timer);
    this.waiters.delete(id);
    this.state.pending = this.state.pending.filter((p) => p.id !== id);
    if (decision === 'allow' || decision === 'allow-run') {
      if (decision === 'allow-run' && waiter.rule) this.rules.push(waiter.rule);
      this.push({ t: 'info', text: decision === 'allow-run' ? `You allowed this for the rest of the run: ${entry.ruleLabel}` : `You allowed: ${short(entry.detail, 160)}` });
      waiter.resolve({ behavior: 'allow' });
    } else {
      this.push({ t: 'info', text: reason || `You denied: ${short(entry.detail, 160)}` });
      waiter.resolve({ behavior: 'deny', message: reason || 'The reviewer denied this in redline. Continue without it, and mention it in your summary if it blocked you.' });
    }
    return this.snapshot();
  }

  finish(code, error, onDone) {
    if (this.state.status !== 'running') return;
    for (const id of [...this.waiters.keys()]) this.decide(id, 'deny', 'The run ended before you answered.');
    if (this.secret) RUNS.delete(this.secret);
    this.child = null;
    this.state.status = error ? 'failed' : 'done';
    this.state.error = error || this.state.error;
    this.state.endedAt = new Date().toISOString();
    if (this.state.result) this.push({ t: 'result', text: this.state.result });
    if (error) this.push({ t: 'error', text: error });
    if (onDone) Promise.resolve(onDone(this.snapshot())).catch(() => {});
  }

  stop() {
    if (this.child) this.child.kill('SIGTERM');
    return this.snapshot();
  }

}

module.exports = { AgentRunner, setPermissionEndpoint, handlePermissionRequest, PERMISSION_TIMEOUT_MS };
