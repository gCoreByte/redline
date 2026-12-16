'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { AgentRunner, setPermissionEndpoint, handlePermissionRequest } = require('./runner');

const ADAPTERS = {
  claude: require('./claude'),
  codex: require('./codex'),
  command: require('./command'),
};
const DETECT_ORDER = ['claude', 'codex'];
const OFF = ['off', 'none', '0', 'false', 'no'];

const COMMENT_COMMANDS = ['redline list', 'redline resolve', 'redline reopen', 'redline reply'];
const AUDIT_COMMANDS = ['redline list', 'redline diff', 'redline comment'];
const SCREEN_COMMANDS = ['redline shots', 'redline logins'];

function onPath(bin, env = process.env) {
  if (!bin) return false;
  const executable = (p) => {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  };
  if (bin.includes('/')) return executable(bin);
  return String(env.PATH || '').split(path.delimiter).filter(Boolean).some((dir) => executable(path.join(dir, bin)));
}

function bind(adapter, config) {
  const value = (v) => (typeof v === 'function' ? v(config) : v);
  return { ...adapter, name: value(adapter.name), product: value(adapter.product) };
}

function choose(config, env = process.env) {
  const legacyOff = OFF.includes(String(env.REDLINE_CLAUDE || '').toLowerCase());
  const pick = String(env.REDLINE_RUNNER || config.agent || (legacyOff ? 'off' : '')).trim().toLowerCase();
  if (OFF.includes(pick)) return null;
  if (pick) {
    if (!ADAPTERS[pick]) throw new Error(`Unknown agent "${pick}" in redline's settings. Use claude, codex, command or off.`);
    return bind(ADAPTERS[pick], config);
  }
  const found = DETECT_ORDER.find((id) => onPath(ADAPTERS[id].bin(config), env));
  if (found) return bind(ADAPTERS[found], config);
  if (ADAPTERS.command.settings(config).command) return bind(ADAPTERS.command, config);
  return bind(ADAPTERS.claude, config);
}

function info(agent, config) {
  if (!agent) return null;
  return {
    id: agent.id,
    name: agent.name,
    product: agent.product,
    approvals: agent.approvals,
    costs: agent.id === 'claude',
    modes: agent.modes(config),
    defaultMode: agent.defaultMode(config),
    help: agent.help(config),
  };
}

function installedBins(config, env = process.env) {
  return [...DETECT_ORDER.map((id) => ADAPTERS[id].bin(config)), ADAPTERS.command.bin(config)]
    .filter((bin) => bin && onPath(bin, env));
}

module.exports = {
  ADAPTERS,
  AgentRunner,
  COMMENT_COMMANDS,
  AUDIT_COMMANDS,
  SCREEN_COMMANDS,
  choose,
  info,
  installedBins,
  onPath,
  setPermissionEndpoint,
  handlePermissionRequest,
};
