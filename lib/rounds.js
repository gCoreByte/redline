'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const gitLib = require('./git');
const { storePaths } = require('./store');

const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024;

function roundsDir(root) {
  return storePaths(root).rounds;
}

async function listRounds(root) {
  let entries = [];
  try {
    entries = await fs.readdir(roundsDir(root));
  } catch {
    return [];
  }
  const metas = await Promise.all(entries.filter((e) => /^\d+$/.test(e)).map(async (e) => {
    try {
      const meta = JSON.parse(await fs.readFile(path.join(roundsDir(root), e, 'meta.json'), 'utf8'));
      return { n: meta.n, createdAt: meta.createdAt, label: meta.label, fileCount: Object.keys(meta.files).length };
    } catch {
      return null;
    }
  }));
  return metas.filter(Boolean).sort((a, b) => a.n - b.n);
}

async function loadRound(root, n) {
  const dir = path.join(roundsDir(root), String(Number(n)));
  const meta = JSON.parse(await fs.readFile(path.join(dir, 'meta.json'), 'utf8'));
  return { ...meta, dir };
}

async function createRound(root, info, label) {
  if (info.target) throw new Error('Review rounds only work when comparing against the working tree');
  const existing = await listRounds(root);
  const n = existing.length ? existing[existing.length - 1].n + 1 : 1;
  const dir = path.join(roundsDir(root), String(n));
  const files = {};
  await fs.mkdir(path.join(dir, 'files'), { recursive: true });
  for (const f of await gitLib.listChanges(root, info)) {
    if (f.path.endsWith('/')) continue;
    if (f.status === 'D') {
      files[f.path] = 'deleted';
      continue;
    }
    const src = path.join(root, f.path);
    const stat = await fs.stat(src).catch(() => null);
    if (!stat || !stat.isFile() || stat.size > MAX_SNAPSHOT_BYTES) {
      files[f.path] = 'skipped';
      continue;
    }
    const dest = path.join(dir, 'files', f.path);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.copyFile(src, dest);
    files[f.path] = 'stored';
  }
  const meta = { n, createdAt: new Date().toISOString(), label: label || null, base: info.base, files };
  await fs.writeFile(path.join(dir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`);
  return { n, createdAt: meta.createdAt, label: meta.label, fileCount: Object.keys(files).length };
}

async function removeRounds(root) {
  await fs.rm(roundsDir(root), { recursive: true, force: true });
}

async function collectSince(root, info, n, context) {
  const round = await loadRound(root, n);
  const current = new Map((await gitLib.listChanges(root, info)).map((f) => [f.path, f]));
  const paths = [...new Set([...current.keys(), ...Object.keys(round.files)])].filter((p) => !p.endsWith('/')).sort();
  const tmpDir = path.join(storePaths(root).tmp, crypto.randomBytes(4).toString('hex'));
  await fs.mkdir(tmpDir, { recursive: true });

  try {
    const files = await gitLib.mapLimit(paths, 8, async (p) => {
      const snap = round.files[p];
      const cur = current.get(p);
      if (!snap || snap === 'skipped') {
        if (!cur) return null;
        return gitLib.buildFile(cur, gitLib.standardLoaders(root, info, cur, context));
      }

      const leftFile = snap === 'stored' ? path.join(round.dir, 'files', p) : '/dev/null';
      let rightFile;
      if (cur && cur.status !== 'D') {
        rightFile = path.join(root, p);
      } else if (cur) {
        rightFile = '/dev/null';
      } else {
        const baseContent = await gitLib.readSide(root, info, p, 'old');
        if (baseContent == null) {
          rightFile = '/dev/null';
        } else {
          rightFile = path.join(tmpDir, crypto.randomBytes(6).toString('hex'));
          await fs.writeFile(rightFile, baseContent);
        }
      }
      if (leftFile === rightFile) return null;
      let status = 'M';
      if (leftFile === '/dev/null') status = 'A';
      else if (rightFile === '/dev/null') status = 'D';

      const read = (file) => (file === '/dev/null' ? Promise.resolve(null) : fs.readFile(file, 'utf8').catch(() => null));
      const built = await gitLib.buildFile({ status, path: p }, {
        loadDiff: () => gitLib.noIndexDiff(root, leftFile, rightFile, context),
        loadLeft: () => read(leftFile),
        loadRight: () => read(rightFile),
      });
      if (!built.hunks.length && !built.binary) return null;
      return built;
    });
    return { files: files.filter(Boolean), round: { n: round.n, createdAt: round.createdAt, label: round.label } };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

module.exports = { listRounds, createRound, removeRounds, collectSince };
