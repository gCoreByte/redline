'use strict';

const { HOME } = require('../config');
const { short, relTo } = require('./text');

const SANDBOXES = ['workspace-write', 'danger-full-access'];

const START_MESSAGES = {
  review: 'Sending the open comments to Codex…',
  audit: 'Asking Codex to review the changes…',
  sketch: 'Asking Codex to build what the sketches show…',
  pages: 'Asking Codex which pages the change affects…',
  look: 'Asking Codex to look at the screenshots…',
  patterns: 'Asking Codex to summarize your review history…',
};

const SANDBOX_NOTE = 'It runs in Codex\'s sandbox and doesn\'t ask you before it acts: it can run commands and edit files in this repository, but can\'t use the network or write anywhere else. To change this, set <code>codex.sandbox</code> in <code>~/.config/redline/config.json</code>.';

const HELP = {
  review: { sandbox: `Codex edits files and resolves or replies to each comment. ${SANDBOX_NOTE}` },
  audit: { sandbox: `Codex reads the changes and flags bugs, risks and questions as comments marked <b>Codex</b>. ${SANDBOX_NOTE} redline tells it not to edit files, and warns you here if it did. Reply to a flag, resolve it to dismiss it, or leave it open and send it back to Codex to fix.` },
  sketch: { sandbox: `Codex reads each attached sketch and its comments in imagination, builds it in this repository, and replies on the sketch when something is unclear. ${SANDBOX_NOTE}` },
};

function settings(config) {
  const own = { bin: 'codex', model: null, sandbox: 'workspace-write', ...(config.codex || {}) };
  if (!SANDBOXES.includes(own.sandbox)) own.sandbox = 'workspace-write';
  return own;
}

function toml(value) {
  if (Array.isArray(value)) return `[${value.map(toml).join(', ')}]`;
  if (value && typeof value === 'object') return `{ ${Object.entries(value).map(([k, v]) => `${JSON.stringify(k)} = ${toml(v)}`).join(', ')} }`;
  return JSON.stringify(String(value));
}

function mcpOverrides(servers) {
  const out = [];
  for (const [name, server] of Object.entries(servers || {})) {
    if (!/^[A-Za-z0-9_-]+$/.test(name)) continue;
    out.push('-c', `mcp_servers.${name}.command=${toml(server.command)}`);
    if (server.args) out.push('-c', `mcp_servers.${name}.args=${toml(server.args)}`);
    if (server.env) out.push('-c', `mcp_servers.${name}.env=${toml(server.env)}`);
  }
  return out;
}

function build(task, { config }) {
  const own = settings(config);
  const sandbox = task.kind === 'patterns' ? 'read-only' : own.sandbox;
  const args = ['exec', '--json', '--skip-git-repo-check', '--cd', task.cwd, '--sandbox', sandbox, '-c', 'approval_policy="never"'];
  if (own.model) args.push('--model', own.model);
  if (sandbox === 'workspace-write') {
    for (const dir of [...(task.edits === false ? [] : task.dirs || []), HOME]) args.push('--add-dir', dir);
  }
  args.push(...mcpOverrides(task.mcpServers));
  args.push('-');
  return { bin: own.bin, args, env: {}, stdin: task.prompt };
}

function commandText(command) {
  return Array.isArray(command) ? command.join(' ') : String(command || '');
}

function createParser({ root }) {
  const rel = relTo(root);
  let last = null;
  const parser = {
    result: null,
    error: null,
    costUsd: null,
    line(raw) {
      const line = raw.trim();
      if (!line) return [];
      let evt;
      try {
        evt = JSON.parse(line);
      } catch {
        return [{ t: 'text', text: short(line) }];
      }
      const item = evt.item || {};
      if (evt.type === 'thread.started') return [{ t: 'info', text: 'Codex started' }];
      if (evt.type === 'turn.failed') {
        parser.error = evt.error?.message || 'Codex reported an error';
        return [];
      }
      if (evt.type === 'error') {
        parser.error = evt.message || 'Codex reported an error';
        return [];
      }
      if (evt.type === 'item.started') {
        if (item.type === 'command_execution') return [{ t: 'tool', name: 'Shell', text: short(commandText(item.command)) }];
        if (item.type === 'mcp_tool_call') return [{ t: 'tool', name: item.server || 'MCP', text: item.tool || '' }];
        if (item.type === 'web_search') return [{ t: 'tool', name: 'Search', text: short(item.query) }];
        if (item.type === 'todo_list') return [{ t: 'tool', name: 'Plan', text: 'updated its task list' }];
        return [];
      }
      if (evt.type !== 'item.completed') return [];
      if (item.type === 'agent_message' && item.text?.trim()) {
        last = item.text.trim();
        return [{ t: 'text', text: last }];
      }
      if (item.type === 'file_change') {
        const files = (item.changes || []).map((c) => rel(c.path)).join(', ');
        return [{ t: 'tool', name: 'Edit', text: short(files, 300) }];
      }
      if (item.type === 'command_execution' && item.status === 'declined') {
        return [{ t: 'error', text: `The sandbox blocked: ${short(commandText(item.command), 200)}` }];
      }
      if (item.type === 'mcp_tool_call' && item.error?.message) return [{ t: 'error', text: short(item.error.message, 400) }];
      if (item.type === 'error' && item.message) return [{ t: item.severity === 'warning' ? 'info' : 'error', text: short(item.message, 400) }];
      return [];
    },
    end() {
      parser.result = last;
      return [];
    },
  };
  return parser;
}

function permissionNote(_mode, scope) {
  return `You run in a sandbox without network access, and nobody approves your actions while you work. Stay within what the comments ask for in ${scope}, and don't run git or other commands just to look around: the comments already show the code they refer to.`;
}

function auditNote(_mode, scope) {
  return `Don't edit any files in this run: your only output is redline comments. You may read files and run read-only commands (such as the test suite) in ${scope} if that helps you judge a change.`;
}

module.exports = {
  id: 'codex',
  name: 'Codex',
  product: 'Codex',
  approvals: false,
  editsEnforced: false,
  settings,
  bin: (config) => settings(config).bin,
  author: () => 'codex',
  modes: () => [{ id: 'sandbox', label: 'Sandboxed' }],
  defaultMode: () => 'sandbox',
  help: () => HELP,
  resolveMode: (_requested, kind) => (kind === 'patterns' ? null : 'sandbox'),
  permissionNote,
  auditNote,
  startMessage: (kind) => START_MESSAGES[kind] || 'Starting Codex…',
  runNotes: (task) => (task.kind === 'patterns' ? [] : ['Codex runs in its sandbox and doesn\'t ask before it acts.']),
  missingMessage: (bin) => `Couldn't find the Codex CLI (${bin}). Set "codex": { "bin": "/path/to/codex" } in ~/.config/redline/config.json.`,
  build,
  createParser,
  toml,
};
