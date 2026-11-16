'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const HOME = process.env.REDLINE_HOME || path.join(os.homedir(), '.redline');
const CONFIG_FILE = process.env.REDLINE_CONFIG || path.join(os.homedir(), '.config', 'redline', 'config.json');

const DEFAULTS = {
  claude: {
    bin: 'claude',
    permissionMode: 'acceptEdits',
    allowedTools: [],
    model: null,
  },
};

function loadConfig() {
  let user = {};
  try {
    user = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch {
    // no config file, or unreadable: use defaults
  }
  return { ...DEFAULTS, ...user, claude: { ...DEFAULTS.claude, ...(user.claude || {}) } };
}

module.exports = { HOME, CONFIG_FILE, loadConfig };
