'use strict';

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');

const MAX_LOG = 400;
const BIN_DIR = path.join(__dirname, '..', 'bin');
const PERMISSION_MCP = path.join(__dirname, 'permission-mcp.js');
const PERMISSION_TIMEOUT_MS = 20 * 60 * 1000;
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS']);
const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
const RUNS = new Map();
const START_MESSAGES = {
  review: 'Sending the open comments to Claude Code…',
  audit: 'Asking Claude Code to review the changes…',
  sketch: 'Asking Claude Code to build what the sketches show…',
  pages: 'Asking Claude Code which pages the change affects…',
  look: 'Asking Claude Code to look at the screenshots…',
  'sketch-comments': 'Sending your sketch comments to Claude Code…',
  patterns: 'Asking Claude Code to summarize your review history…',
};
let permissionEndpoint = null;

function setPermissionEndpoint(url) {
  permissionEndpoint = url;
}

function handlePermissionRequest(secret, body) {
  const runner = typeof secret === 'string' ? RUNS.get(secret) : null;
  if (!runner) return Promise.resolve({ behavior: 'deny', message: 'This Claude run is no longer active in redline.' });
  return runner.requestPermission(body || {});
}

function inputPath(tool, input) {
  if (tool === 'Grep' || tool === 'Glob' || tool === 'LS') return input.path || null;
  return input.file_path || input.notebook_path || null;
}

function describeRequest(tool, input, rel) {
  const p = inputPath(tool, input);
  if (READ_TOOLS.has(tool)) {
    const dir = p ? (tool === 'Read' ? path.dirname(p) : p) : null;
    const what = tool === 'Read' ? 'read a file' : `search files${input.pattern ? ` for ${short(input.pattern, 80)}` : ''}`;
    return {
      title: `Claude wants to ${what}`,
      detail: rel(p) || short(JSON.stringify(input), 200),
      rule: dir ? { group: 'read', dir } : null,
      ruleLabel: dir ? `Allow reading in ${rel(dir)} for this run` : null,
    };
  }
  if (EDIT_TOOLS.has(tool)) {
    const dir = p ? path.dirname(p) : null;
    return {
      title: 'Claude wants to edit a file',
      detail: rel(p) || short(JSON.stringify(input), 200),
      rule: dir ? { group: 'edit', dir } : null,
      ruleLabel: dir ? `Allow edits in ${rel(dir)} for this run` : null,
    };
  }
  if (tool === 'Bash') {
    return {
      title: 'Claude wants to run a command',
      detail: String(input.command || ''),
      rule: { tool: 'Bash', command: String(input.command || '') },
      ruleLabel: 'Allow this exact command for this run',
    };
  }
  return {
    title: `Claude wants to use ${tool}`,
    detail: short(JSON.stringify(input), 300),
    rule: { tool },
    ruleLabel: `Allow ${tool} for this run`,
  };
}

function ruleMatches(rule, tool, input) {
  if (rule.group) {
    const group = READ_TOOLS.has(tool) ? 'read' : EDIT_TOOLS.has(tool) ? 'edit' : null;
    const p = inputPath(tool, input);
    return group === rule.group && Boolean(p) && (p === rule.dir || p.startsWith(rule.dir + path.sep));
  }
  if (rule.tool !== tool) return false;
  return rule.command === undefined || rule.command === String(input.command || '');
}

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
    this.state = { status: 'idle', kind: null, log: [], pending: [], startedAt: null, endedAt: null, result: null, error: null, costUsd: null };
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

  start({ kind, prompt, cwd, addDirs = [], allowedTools = [], disallowedTools = [], permissionMode, mcpServers = {}, onDone }) {
    if (this.child) throw Object.assign(new Error('Claude is already running'), { status: 409 });
    const { claude } = this.config;
    const args = ['-p', '--output-format', 'stream-json', '--verbose'];
    if (permissionMode) args.push('--permission-mode', permissionMode);
    if (claude.model) args.push('--model', claude.model);
    if (addDirs.length) args.push('--add-dir', ...addDirs);
    this.secret = null;
    this.rules = [];
    const extraServers = Object.keys(mcpServers).length ? mcpServers : null;
    if (extraServers && !permissionEndpoint) args.push('--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers: extraServers }));
    if (permissionEndpoint) {
      this.secret = crypto.randomBytes(18).toString('hex');
      RUNS.set(this.secret, this);
      const mcp = {
        mcpServers: {
          ...mcpServers,
          redline: {
            command: process.execPath,
            args: [PERMISSION_MCP],
            env: { REDLINE_PERMISSION_URL: permissionEndpoint, REDLINE_PERMISSION_SECRET: this.secret },
          },
        },
      };
      args.push('--strict-mcp-config', '--mcp-config', JSON.stringify(mcp), '--permission-prompt-tool', 'mcp__redline__approve');
    }
    const tools = [...allowedTools, ...(kind === 'patterns' ? [] : claude.allowedTools || [])];
    if (tools.length) args.push('--allowedTools', tools.join(','));
    if (disallowedTools.length) args.push('--disallowedTools', disallowedTools.join(','));

    this.state = { status: 'running', kind, permissionMode: permissionMode || null, log: [], pending: [], startedAt: new Date().toISOString(), endedAt: null, result: null, error: null, costUsd: null };
    this.cwd = cwd || this.root;
    const env = {
      ...process.env,
      PATH: `${BIN_DIR}${path.delimiter}${process.env.PATH || ''}`,
      MCP_TOOL_TIMEOUT: String(PERMISSION_TIMEOUT_MS + 60000),
    };
    let child;
    try {
      child = spawn(claude.bin, args, { cwd: cwd || this.root, env, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      this.finish(null, `Could not start ${claude.bin}: ${err.message}`, onDone);
      return this.snapshot();
    }
    this.child = child;
    this.push({ t: 'info', text: START_MESSAGES[kind] || 'Starting Claude Code…' });
    if (permissionMode === 'auto') this.push({ t: 'info', text: 'Running in auto mode. Claude Code decides for itself whether to allow or block each action.' });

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

  requestPermission({ tool_name: tool, input = {} }) {
    if (this.state.status !== 'running') return Promise.resolve({ behavior: 'deny', message: 'The run has ended.' });
    if (this.rules.some((r) => ruleMatches(r, tool, input))) {
      this.push({ t: 'info', text: `Allowed ${tool} ${short(inputPath(tool, input) || input.command || '', 160)} (you allowed this for the run)` });
      return Promise.resolve({ behavior: 'allow' });
    }
    const home = os.homedir();
    const rel = (p) => {
      if (!p) return p;
      if (p.startsWith(this.cwd + path.sep)) return path.relative(this.cwd, p);
      return p === home || p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p;
    };
    const desc = describeRequest(tool, input, rel);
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

const REVIEW_MODES = ['acceptEdits', 'auto'];
const COMMENT_TOOLS = ['Bash(redline list:*)', 'Bash(redline resolve:*)', 'Bash(redline reopen:*)', 'Bash(redline reply:*)'];
const AUDIT_TOOLS = ['Bash(redline list:*)', 'Bash(redline diff:*)', 'Bash(redline comment:*)'];
const SCREEN_TOOLS = ['Bash(redline shots:*)', 'Bash(redline logins:*)'];
const NO_EDITS = ['Edit', 'MultiEdit', 'Write', 'NotebookEdit'];

function reviewMode(requested, config) {
  if (REVIEW_MODES.includes(requested)) return requested;
  return config.claude.permissionMode || null;
}

function auditMode(requested, config) {
  return reviewMode(requested, config) === 'auto' ? 'auto' : 'default';
}

function auditNote(mode, scope) {
  if (mode === 'auto') {
    return `This run uses Claude Code's auto mode. You may read files and run read-only commands (such as the test suite) in ${scope} if that helps you judge a change, but you can't edit files: your only output is redline comments.`;
  }
  return `You can't edit files in this run: your only output is redline comments. The reviewer has to approve, in redline, any command other than \`redline\`, and may be slow to answer or say no, so read and search files with the Read, Grep and Glob tools instead of shell commands.`;
}

function permissionNote(mode, scope) {
  if (mode === 'auto') {
    return `This run uses Claude Code's auto mode, which checks every action against what the reviewer asked for. Stay within what the comments ask for in ${scope}, and don't run git or other shell commands just to look around: the comments already show the code they refer to, and you can read and search files with the Read, Grep and Glob tools.`;
  }
  return `The reviewer has to approve, in redline, anything beyond the \`redline\` commands and edits inside ${scope}, and may be slow to answer or say no. So don't run git or other shell commands just to look around: the comments already show the code they refer to, and you can read and search files with the Read, Grep and Glob tools. Ask only when you need it, for example to read a file in another repository.`;
}

module.exports = {
  ClaudeRunner,
  REVIEW_MODES,
  COMMENT_TOOLS,
  AUDIT_TOOLS,
  SCREEN_TOOLS,
  NO_EDITS,
  reviewMode,
  auditMode,
  permissionNote,
  auditNote,
  setPermissionEndpoint,
  handlePermissionRequest,
};
