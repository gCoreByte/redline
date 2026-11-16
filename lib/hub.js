'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const gitLib = require('./git');
const store = require('./store');
const { HOME } = require('./config');

const MAX_DEPTH = 4;
const SKIP = new Set(['node_modules', 'vendor', 'tmp', 'log', 'dist', 'build', 'coverage', 'Pods', 'DerivedData']);
const DISCOVERY_TTL_MS = 10 * 60 * 1000;
const EXTRAS_FILE = path.join(HOME, 'hub-extras.json');
const SETS_DIR = path.join(HOME, 'sets');

async function findRepos(roots) {
  const found = [];
  async function walk(dir, depth) {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (entries.some((e) => e.name === '.git')) {
      found.push(dir);
      return;
    }
    if (depth >= MAX_DEPTH) return;
    await Promise.all(entries
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !SKIP.has(e.name))
      .map((e) => walk(path.join(dir, e.name), depth + 1)));
  }
  await Promise.all(roots.map((r) => walk(r, 0)));
  return [...new Set(found)].sort();
}

async function openCount(root) {
  try {
    await fs.stat(store.storePaths(root).comments);
    return (await store.load(root)).comments.filter((c) => c.status !== 'resolved').length;
  } catch {
    return 0;
  }
}

async function repoStatus(root) {
  const [status, branch, open] = await Promise.all([
    gitLib.git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']).catch(() => null),
    gitLib.git(root, ['symbolic-ref', '--short', '-q', 'HEAD'], { okCodes: [0, 1] }).catch(() => ''),
    openCount(root),
  ]);
  let changed = 0;
  if (status != null) {
    const parts = status.split('\0');
    for (let i = 0; i < parts.length; i++) {
      const entry = parts[i];
      if (!entry) continue;
      if (entry[0] === 'R' || entry[0] === 'C') i++;
      const p = entry.slice(3);
      if (p !== '.redline/' && !p.startsWith('.redline/')) changed++;
    }
  }
  return { changed, open, branch: branch.trim() || '(detached)', error: status == null };
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}

async function writeJson(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`);
  await fs.rename(tmp, file);
}

function createHub({ roots }) {
  let repos = [];
  let discoveredAt = 0;

  async function extras() {
    const list = await readJson(EXTRAS_FILE, []);
    return Array.isArray(list) ? list.filter((p) => typeof p === 'string') : [];
  }

  async function discover(force = false) {
    if (force || !repos.length || Date.now() - discoveredAt > DISCOVERY_TTL_MS) {
      repos = await findRepos(roots);
      discoveredAt = Date.now();
    }
    const extra = (await extras()).filter((p) => !repos.includes(p));
    return [...repos, ...extra];
  }

  function underRoot(repoPath) {
    return roots.find((r) => repoPath === r || repoPath.startsWith(r + path.sep)) || null;
  }

  function idFor(repoPath) {
    const r = underRoot(repoPath);
    if (r) return encodeURIComponent(repoPath === r ? path.basename(r) : path.relative(r, repoPath));
    return `~${store.repoKey(repoPath)}`;
  }

  async function resolve(id) {
    if (typeof id !== 'string' || !id) return null;
    let decoded;
    try {
      decoded = decodeURIComponent(id);
    } catch {
      return null;
    }
    if (decoded.split('/').some((seg) => seg === '..' || seg === '.')) return null;
    const match = (list) => list.find((p) => idFor(p) === id);
    return match(await discover()) || match(await discover(true)) || null;
  }

  async function register(inputPath) {
    if (typeof inputPath !== 'string' || !path.isAbsolute(inputPath)) throw Object.assign(new Error('Give an absolute repository path'), { status: 422 });
    let real;
    try {
      real = await fs.realpath(inputPath);
    } catch {
      throw Object.assign(new Error(process.env.REDLINE_DOCKER
        ? `${inputPath} isn't visible inside the Docker container. It can only see ${roots.join(', ')}.`
        : `${inputPath} doesn't exist`), { status: 422 });
    }
    let root;
    try {
      root = await gitLib.repoRoot(real);
    } catch {
      throw Object.assign(new Error(`${inputPath} isn't inside a git repository`), { status: 422 });
    }
    const known = await discover();
    if (!known.includes(root) && !underRoot(root)) {
      await writeJson(EXTRAS_FILE, [...new Set([...(await extras()), root])].sort());
    } else if (!known.includes(root)) {
      await discover(true);
    }
    return { root, id: idFor(root) };
  }

  async function listSets() {
    let names = [];
    try {
      names = (await fs.readdir(SETS_DIR)).filter((n) => n.endsWith('.json'));
    } catch {
      return [];
    }
    const sets = await Promise.all(names.map((n) => readJson(path.join(SETS_DIR, n), null)));
    return sets.filter((s) => s && s.id && Array.isArray(s.repos)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async function getSet(id) {
    if (!/^[a-z0-9-]{1,60}$/.test(id)) return null;
    const set = await readJson(path.join(SETS_DIR, `${id}.json`), null);
    return set && Array.isArray(set.repos) ? set : null;
  }

  async function saveSet(set) {
    await writeJson(path.join(SETS_DIR, `${set.id}.json`), set);
    return set;
  }

  async function createSet({ name, paths }) {
    const unique = [];
    for (const p of paths) {
      const { root } = await register(p);
      if (!unique.includes(root)) unique.push(root);
    }
    if (unique.length < 2) throw Object.assign(new Error('Pick at least two repositories'), { status: 422 });
    const label = (typeof name === 'string' && name.trim()) || unique.map((r) => path.basename(r)).join(' + ');
    const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'set';
    const set = { id: `${slug}-${crypto.randomBytes(2).toString('hex')}`, name: label, repos: unique, createdAt: new Date().toISOString(), rounds: [] };
    return saveSet(set);
  }

  async function deleteSet(id) {
    if (!(await getSet(id))) throw Object.assign(new Error('No such review set'), { status: 404 });
    await fs.rm(path.join(SETS_DIR, `${id}.json`), { force: true });
    return { ok: true };
  }

  async function list({ force = false } = {}) {
    const all = await discover(force);
    const rows = await gitLib.mapLimit(all, 8, async (p) => {
      const r = underRoot(p);
      return {
        id: idFor(p),
        name: path.basename(p),
        path: p,
        rel: r ? (p === r ? path.basename(r) : path.relative(r, p)) : p,
        extra: !r,
        ...(await repoStatus(p)),
      };
    });
    const byPath = new Map(rows.map((r) => [r.path, r]));
    const sets = (await listSets()).map((s) => ({
      id: s.id,
      name: s.name,
      createdAt: s.createdAt,
      repos: s.repos.map((p) => ({ path: p, name: path.basename(p), id: idFor(p), changed: byPath.get(p)?.changed ?? null, open: byPath.get(p)?.open ?? 0 })),
    }));
    return { roots, scannedAt: new Date().toISOString(), repos: rows, sets };
  }

  return { list, resolve, discover, idFor, register, listSets, getSet, saveSet, createSet, deleteSet, roots };
}

module.exports = { createHub, findRepos };
