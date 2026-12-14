#!/usr/bin/env node
'use strict';

const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { HOME } = require('../lib/config');

const DEFAULT_ROOT = path.join(os.homedir(), 'dev', 'redline-demo');
const APP_PORT = 4810;
const REF_PORT = 4811;

function exportHead(root) {
  const dir = path.join(HOME, 'demo-head');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const tar = execFileSync('git', ['--no-optional-locks', 'archive', '--format=tar', 'HEAD'], { cwd: root, maxBuffer: 64 * 1024 * 1024 });
  execFileSync('tar', ['-x', '-C', dir], { input: tar });
  return dir;
}

function run(dir, port) {
  return spawn(process.execPath, ['server.js'], { cwd: dir, env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
}

async function waitUp(port) {
  for (let i = 0; i < 50; i++) {
    try {
      await fetch(`http://127.0.0.1:${port}/style.css`);
      return;
    } catch {
      await new Promise((r) => { setTimeout(r, 100); });
    }
  }
  throw new Error(`The demo app on port ${port} didn't start.`);
}

async function start(root = DEFAULT_ROOT) {
  const children = [run(root, APP_PORT), run(exportHead(root), REF_PORT)];
  await Promise.all([waitUp(APP_PORT), waitUp(REF_PORT)]);
  return {
    appUrl: `http://127.0.0.1:${APP_PORT}`,
    refUrl: `http://127.0.0.1:${REF_PORT}`,
    stop: () => children.forEach((c) => c.kill()),
  };
}

if (require.main === module) {
  start(path.resolve(process.argv[2] || DEFAULT_ROOT)).then((s) => {
    console.log(`Uncommitted version: ${s.appUrl}`);
    console.log(`Last commit:         ${s.refUrl}`);
    console.log('Press Ctrl+C to stop.');
    for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { s.stop(); process.exit(0); });
  }).catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}

module.exports = { start, DEFAULT_ROOT, APP_PORT, REF_PORT };
