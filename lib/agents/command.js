'use strict';

const { short } = require('./text');

const MAX_RESULT = 20000;

function settings(config) {
  const own = { name: 'Agent', command: null, author: null, ...(config.command || {}) };
  if (typeof own.command === 'string') own.command = own.command.trim().split(/\s+/);
  if (!Array.isArray(own.command) || !own.command.length || own.command.some((a) => typeof a !== 'string')) own.command = null;
  own.name = String(own.name || 'Agent').trim().slice(0, 40) || 'Agent';
  return own;
}

function author(config) {
  const own = settings(config);
  return String(own.author || own.name).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '') || 'agent';
}

function build(task, { config }) {
  const own = settings(config);
  if (!own.command) {
    throw Object.assign(new Error('Set "command": { "command": ["your-agent", "--flag"] } in ~/.config/redline/config.json to run your agent from redline.'), { status: 422 });
  }
  const [bin, ...rest] = own.command;
  const inArgs = rest.some((a) => a.includes('{prompt}'));
  const args = rest.map((a) => a.split('{prompt}').join(task.prompt));
  return { bin, args, env: {}, stdin: inArgs ? '' : task.prompt };
}

function createParser({ kind } = {}) {
  let output = '';
  const parser = {
    result: null,
    error: null,
    costUsd: null,
    line(raw) {
      output = (output + raw + '\n').slice(-MAX_RESULT);
      const text = raw.trimEnd();
      return text.trim() ? [{ t: 'text', text: short(text, 2000) }] : [];
    },
    end() {
      parser.result = kind === 'patterns' ? output.trim() || null : null;
      return [];
    },
  };
  return parser;
}

function help(config) {
  const own = settings(config);
  const cmd = own.command ? own.command.join(' ') : 'your agent';
  const how = `redline runs <code>${cmd.replace(/[&<>"']/g, '')}</code> in this repository and gives it the task. It can do whatever that command allows, and redline can't ask you before it acts.`;
  return {
    review: { default: `${own.name} edits files and resolves or replies to each comment with the <code>redline</code> command. ${how}` },
    audit: { default: `${own.name} reads the changes and flags bugs, risks and questions as redline comments. ${how} redline tells it not to edit files, and warns you here if it did.` },
    sketch: { default: `${own.name} reads each attached sketch and builds it in this repository. ${how}` },
  };
}

function permissionNote(_mode, scope) {
  return `Nobody approves your actions while you work. Stay within what the comments ask for in ${scope}, and don't run git or other commands just to look around: the comments already show the code they refer to.`;
}

function auditNote(_mode, scope) {
  return `Don't edit any files in this run: your only output is redline comments, which you add with \`redline comment\`. You may read files and run read-only commands (such as the test suite) in ${scope} if that helps you judge a change.`;
}

module.exports = {
  id: 'command',
  approvals: false,
  editsEnforced: false,
  settings,
  name: (config) => settings(config).name,
  product: (config) => settings(config).name,
  bin: (config) => (settings(config).command || [null])[0],
  author,
  modes: () => [{ id: 'default', label: 'Default' }],
  defaultMode: () => 'default',
  help,
  resolveMode: (_requested, kind) => (kind === 'patterns' ? null : 'default'),
  permissionNote,
  auditNote,
  startMessage: (_kind, name) => `Starting ${name}…`,
  runNotes: () => [],
  missingMessage: (bin) => `Couldn't find ${bin}. Check "command" in ~/.config/redline/config.json.`,
  build,
  createParser,
};
