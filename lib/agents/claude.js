'use strict';

const path = require('node:path');
const { short, relTo } = require('./text');

const PERMISSION_MCP = path.join(__dirname, '..', 'permission-mcp.js');
const READ_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS']);
const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
const NO_EDITS = [...EDIT_TOOLS];
const EDIT_MODES = ['acceptEdits', 'auto'];
const AUDIT_KINDS = new Set(['audit', 'pages', 'look']);

const START_MESSAGES = {
  review: 'Sending the open comments to Claude Code…',
  audit: 'Asking Claude Code to review the changes…',
  sketch: 'Asking Claude Code to build what the sketches show…',
  pages: 'Asking Claude Code which pages the change affects…',
  look: 'Asking Claude Code to look at the screenshots…',
  patterns: 'Asking Claude Code to summarize your review history…',
};

const HELP = {
  review: {
    acceptEdits: 'Claude edits files and resolves or replies to each comment. For anything else, such as running a command or reading another repository, it asks you here first. To allow something in every run, add it to <code>claude.allowedTools</code> in <code>~/.config/redline/config.json</code>.',
    auto: 'Claude edits files and resolves or replies to each comment. Claude Code\'s auto mode lets it run commands and read other files without asking you, and blocks actions that look risky or go beyond what your comments ask for.',
  },
  audit: {
    acceptEdits: 'Claude reads the changes and flags bugs, risks and questions as comments marked <b>Claude</b>. It can\'t edit files. For anything beyond reading the repository, such as running a command, it asks you here first. Reply to a flag, resolve it to dismiss it, or leave it open and send it back to Claude to fix.',
    auto: 'Claude reads the changes and flags bugs, risks and questions as comments marked <b>Claude</b>. It can\'t edit files, but auto mode lets it run read-only commands such as your tests without asking you. Reply to a flag, resolve it to dismiss it, or leave it open and send it back to Claude to fix.',
  },
  sketch: {
    acceptEdits: 'Claude reads each attached sketch and its comments in imagination, builds it in this repository, and replies on the sketch when something is unclear. For anything beyond editing files here, it asks you first.',
    auto: 'Claude reads each attached sketch and its comments in imagination, builds it in this repository, and replies on the sketch when something is unclear. Claude Code\'s auto mode lets it run commands without asking you, and blocks actions that look risky.',
  },
};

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

function describeTool(name, input, root) {
  const rel = relTo(root);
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

function settings(config) {
  return { bin: 'claude', permissionMode: 'acceptEdits', allowedTools: [], model: null, ...(config.claude || {}) };
}

function resolveMode(requested, kind, config) {
  if (kind === 'patterns') return null;
  const chosen = EDIT_MODES.includes(requested) ? requested : settings(config).permissionMode || null;
  if (AUDIT_KINDS.has(kind)) return chosen === 'auto' ? 'auto' : 'default';
  return chosen;
}

function permissionNote(mode, scope) {
  if (mode === 'auto') {
    return `This run uses Claude Code's auto mode, which checks every action against what the reviewer asked for. Stay within what the comments ask for in ${scope}, and don't run git or other shell commands just to look around: the comments already show the code they refer to, and you can read and search files with the Read, Grep and Glob tools.`;
  }
  return `The reviewer has to approve, in redline, anything beyond the \`redline\` commands and edits inside ${scope}, and may be slow to answer or say no. So don't run git or other shell commands just to look around: the comments already show the code they refer to, and you can read and search files with the Read, Grep and Glob tools. Ask only when you need it, for example to read a file in another repository.`;
}

function auditNote(mode, scope) {
  if (mode === 'auto') {
    return `This run uses Claude Code's auto mode. You may read files and run read-only commands (such as the test suite) in ${scope} if that helps you judge a change, but you can't edit files: your only output is redline comments.`;
  }
  return 'You can\'t edit files in this run: your only output is redline comments. The reviewer has to approve, in redline, any command other than `redline`, and may be slow to answer or say no, so read and search files with the Read, Grep and Glob tools instead of shell commands.';
}

function build(task, { config, permission, timeoutMs }) {
  const own = settings(config);
  const args = ['-p', '--output-format', 'stream-json', '--verbose'];
  if (task.mode) args.push('--permission-mode', task.mode);
  if (own.model) args.push('--model', own.model);
  const addDirs = [...(task.dirs || []), ...(task.readDirs || [])];
  if (addDirs.length) args.push('--add-dir', ...addDirs);
  const mcpServers = task.mcpServers || {};
  if (permission) {
    const mcp = {
      mcpServers: {
        ...mcpServers,
        redline: {
          command: process.execPath,
          args: [PERMISSION_MCP],
          env: { REDLINE_PERMISSION_URL: permission.url, REDLINE_PERMISSION_SECRET: permission.secret },
        },
      },
    };
    args.push('--strict-mcp-config', '--mcp-config', JSON.stringify(mcp), '--permission-prompt-tool', 'mcp__redline__approve');
  } else if (Object.keys(mcpServers).length) {
    args.push('--strict-mcp-config', '--mcp-config', JSON.stringify({ mcpServers }));
  }
  const tools = [
    ...(task.commands || []).map((c) => `Bash(${c}:*)`),
    ...(task.readDirs || []).map((d) => `Read(${d}/**)`),
    ...(task.mcpTools || []).map((t) => `mcp__${t.server}__${t.tool}`),
    ...(task.kind === 'patterns' ? [] : own.allowedTools || []),
  ];
  if (tools.length) args.push('--allowedTools', tools.join(','));
  if (task.edits === false) args.push('--disallowedTools', NO_EDITS.join(','));
  return { bin: own.bin, args, env: { MCP_TOOL_TIMEOUT: String(timeoutMs + 60000) }, stdin: task.prompt };
}

function createParser({ root }) {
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
      const out = [];
      if (evt.type === 'system' && evt.subtype === 'init') {
        out.push({ t: 'info', text: `Claude started (${evt.model || 'default model'})` });
      } else if (evt.type === 'assistant' && evt.message?.content) {
        for (const block of evt.message.content) {
          if (block.type === 'text' && block.text?.trim()) out.push({ t: 'text', text: block.text.trim() });
          if (block.type === 'tool_use') out.push({ t: 'tool', name: block.name, text: describeTool(block.name, block.input || {}, root) });
        }
      } else if (evt.type === 'user' && Array.isArray(evt.message?.content)) {
        for (const block of evt.message.content) {
          if (block.type === 'tool_result' && block.is_error) {
            const content = Array.isArray(block.content) ? block.content.map((c) => c.text || '').join(' ') : block.content;
            out.push({ t: 'error', text: short(content, 400) });
          }
        }
      } else if (evt.type === 'result') {
        parser.result = typeof evt.result === 'string' ? evt.result : null;
        parser.costUsd = evt.total_cost_usd ?? null;
        if (evt.is_error) parser.error = parser.result || evt.subtype || 'Claude reported an error';
      }
      return out;
    },
  };
  return parser;
}

module.exports = {
  id: 'claude',
  name: 'Claude',
  product: 'Claude Code',
  approvals: true,
  editsEnforced: true,
  settings,
  bin: (config) => settings(config).bin,
  author: () => 'claude',
  modes: () => [{ id: 'acceptEdits', label: 'Ask me' }, { id: 'auto', label: 'Auto mode' }],
  defaultMode: (config) => (settings(config).permissionMode === 'auto' ? 'auto' : 'acceptEdits'),
  help: () => HELP,
  resolveMode,
  permissionNote,
  auditNote,
  startMessage: (kind) => START_MESSAGES[kind] || 'Starting Claude Code…',
  runNotes: (task) => (task.mode === 'auto' ? ['Running in auto mode. Claude Code decides for itself whether to allow or block each action.'] : []),
  missingMessage: (bin) => `Couldn't find the Claude Code CLI (${bin}). Set "claude": { "bin": "/path/to/claude" } in ~/.config/redline/config.json.`,
  build,
  createParser,
  describeRequest,
  ruleMatches,
  requestTarget: (tool, input) => inputPath(tool, input) || input.command || '',
  NO_EDITS,
};
