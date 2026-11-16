'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');

const MAX_LOG = 400;
const BIN_DIR = path.join(__dirname, '..', 'bin');

function short(text, max = 240) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function describeTool(name, input, root) {
  const rel = (p) => (p && p.startsWith(root) ? path.relative(root, p) : p);
  switch (name) {
    case 'Bash': return short(input.command);
    case 'Read':
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
    case 'NotebookEdit':
      return rel(input.file_path || input.notebook_path) || '';
    case 'Grep':
    case 'Glob':
      return short(`${input.pattern || ''}${input.path ? ` in ${rel(input.path)}` : ''}`);
    case 'TodoWrite': return 'updated its task list';
    default: return short(JSON.stringify(input || {}), 160);
  }
}

class ClaudeRunner {

  constructor({ root, config }) {
    this.root = root;
    this.config = config;
    this.child = null;
    this.state = { status: 'idle', kind: null, log: [], startedAt: null, endedAt: null, result: null, error: null, costUsd: null };
    this.seq = 0;
  }

  snapshot() {
    return { ...this.state, running: this.state.status === 'running' };
  }

  push(entry) {
    this.state.log.push({ i: this.seq++, at: new Date().toISOString(), ...entry });
    if (this.state.log.length > MAX_LOG) this.state.log.splice(0, this.state.log.length - MAX_LOG);
  }

  handleEvent(evt) {
    if (evt.type === 'system' && evt.subtype === 'init') {
      this.push({ t: 'info', text: `Claude started (${evt.model || 'default model'})` });
    } else if (evt.type === 'assistant' && evt.message?.content) {
      for (const block of evt.message.content) {
        if (block.type === 'text' && block.text?.trim()) this.push({ t: 'text', text: block.text.trim() });
        if (block.type === 'tool_use') this.push({ t: 'tool', name: block.name, text: describeTool(block.name, block.input || {}, this.root) });
      }
    } else if (evt.type === 'user' && Array.isArray(evt.message?.content)) {
      for (const block of evt.message.content) {
        if (block.type === 'tool_result' && block.is_error) {
          const content = Array.isArray(block.content) ? block.content.map((c) => c.text || '').join(' ') : block.content;
          this.push({ t: 'error', text: short(content, 400) });
        }
      }
    } else if (evt.type === 'result') {
      this.state.result = typeof evt.result === 'string' ? evt.result : null;
      this.state.costUsd = evt.total_cost_usd ?? null;
      if (evt.is_error) this.state.error = this.state.result || evt.subtype || 'Claude reported an error';
    }
  }

  start({ kind, prompt, cwd, addDirs = [], allowedTools = [], permissionMode, onDone }) {
    if (this.child) throw Object.assign(new Error('Claude is already running'), { status: 409 });
    const { claude } = this.config;
    const args = ['-p', '--output-format', 'stream-json', '--verbose'];
    if (permissionMode) args.push('--permission-mode', permissionMode);
    if (claude.model) args.push('--model', claude.model);
    if (addDirs.length) args.push('--add-dir', ...addDirs);
    const tools = [...allowedTools, ...(kind === 'review' ? claude.allowedTools : [])];
    if (tools.length) args.push('--allowedTools', tools.join(','));

    this.state = { status: 'running', kind, log: [], startedAt: new Date().toISOString(), endedAt: null, result: null, error: null, costUsd: null };
    const env = { ...process.env, PATH: `${BIN_DIR}${path.delimiter}${process.env.PATH || ''}` };
    let child;
    try {
      child = spawn(claude.bin, args, { cwd: cwd || this.root, env, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      this.finish(null, `Could not start ${claude.bin}: ${err.message}`, onDone);
      return this.snapshot();
    }
    this.child = child;
    this.push({ t: 'info', text: kind === 'review' ? 'Sending the open comments to Claude Code…' : 'Asking Claude Code to summarize your review history…' });

    let buffer = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        try {
          this.handleEvent(JSON.parse(line));
        } catch {
          this.push({ t: 'text', text: short(line) });
        }
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    child.on('error', (err) => {
      this.finish(null, err.code === 'ENOENT'
        ? `Couldn't find the Claude Code CLI (${claude.bin}). Set "claude": { "bin": "/path/to/claude" } in ~/.config/redline/config.json.`
        : err.message, onDone);
    });
    child.on('close', (code, signal) => {
      let error = null;
      if (signal) error = 'Stopped.';
      else if (code !== 0) error = this.state.error || short(stderr, 600) || `Claude exited with code ${code}`;
      this.finish(code, error, onDone);
    });
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
    return this.snapshot();
  }

  finish(code, error, onDone) {
    if (this.state.status !== 'running') return;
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

module.exports = { ClaudeRunner };
