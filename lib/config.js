'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const HOME = process.env.REDLINE_HOME || path.join(os.homedir(), '.redline');
const CONFIG_FILE = process.env.REDLINE_CONFIG || path.join(os.homedir(), '.config', 'redline', 'config.json');

const DEFAULTS = {
  agent: null,
  claude: {
    bin: 'claude',
    permissionMode: 'acceptEdits',
    allowedTools: [],
    model: null,
  },
  codex: {
    bin: 'codex',
    model: null,
    sandbox: 'workspace-write',
  },
  command: {
    name: 'Agent',
    command: null,
    author: null,
  },
};
const SECTIONS = ['claude', 'codex', 'command'];

function loadConfig() {
  let user = {};
  try {
    user = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch {
    // no config file, or unreadable: use defaults
  }
  const merged = { ...DEFAULTS, ...user };
  for (const key of SECTIONS) merged[key] = { ...DEFAULTS[key], ...(user[key] || {}) };
  return merged;
}

module.exports = { HOME, CONFIG_FILE, loadConfig };
