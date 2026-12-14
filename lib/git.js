'use strict';

const { execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { parseHunks } = require('./diff');
const { highlightLines } = require('./highlight');

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const MAX_BUFFER = 64 * 1024 * 1024;
const MAX_DIFF_BYTES = 2 * 1024 * 1024;
const STORE_DIR = '.redline';
const CONCURRENCY = 8;

function git(cwd, args, { okCodes = [0] } = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      ['--no-optional-locks', '-c', 'core.quotepath=off', '-c', 'color.ui=never', ...args],
      { cwd, maxBuffer: MAX_BUFFER, encoding: 'utf8' },
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === 'number' ? err.code : -1) : 0;
        if (okCodes.includes(code)) return resolve(stdout);
        reject(new Error(`git ${args.join(' ')}: ${(stderr || (err && err.message) || '').trim()}`));
      },
    );
  });
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

const sha1 = (text) => crypto.createHash('sha1').update(text).digest('hex').slice(0, 12);

async function repoRoot(cwd) {
  return (await git(cwd, ['rev-parse', '--show-toplevel'])).trim();
}

async function verifyCommit(root, ref) {
  if (typeof ref !== 'string' || !ref.trim() || ref.startsWith('-')) throw new Error('Give a branch, tag or commit');
  const sha = (await git(root, ['rev-parse', '--verify', '-q', '--end-of-options', `${ref.trim()}^{commit}`], { okCodes: [0, 1] })).trim();
  if (!sha) throw new Error(`Unknown branch, tag or commit: ${ref}`);
  return sha;
}

function normalizeCompare(compare) {
  if (!compare || !['branch', 'commit'].includes(compare.mode)) return { mode: 'worktree', ref: null };
  return { mode: compare.mode, ref: compare.ref };
}

async function repoInfo(root, compareSpec) {
  const compare = normalizeCompare(compareSpec);
  const head = (await git(root, ['rev-parse', '--verify', '-q', 'HEAD'], { okCodes: [0, 1] })).trim();
  const branch = (await git(root, ['symbolic-ref', '--short', '-q', 'HEAD'], { okCodes: [0, 1] })).trim();
  const info = {
    root,
    name: path.basename(root),
    branch: branch || '(detached)',
    hasHead: Boolean(head),
    compare,
    base: head || EMPTY_TREE,
    target: null,
  };

  if (compare.mode === 'branch') {
    if (!head) throw new Error('This repository has no commits yet');
    const refSha = await verifyCommit(root, compare.ref);
    info.base = (await git(root, ['merge-base', refSha, head], { okCodes: [0, 1] })).trim() || EMPTY_TREE;
    info.label = `Everything since ${compare.ref}`;
  } else if (compare.mode === 'commit') {
    const sha = await verifyCommit(root, compare.ref);
    const parent = (await git(root, ['rev-parse', '--verify', '-q', `${sha}^`], { okCodes: [0, 1] })).trim();
    const subject = (await git(root, ['log', '-1', '--format=%s', sha])).trim();
    info.base = parent || EMPTY_TREE;
    info.target = sha;
    info.targetShort = sha.slice(0, 7);
    info.label = `Commit ${sha.slice(0, 7)}: ${subject}`;
  } else {
    info.label = 'Uncommitted changes';
  }
  info.baseShort = info.base === EMPTY_TREE ? '(empty)' : info.base.slice(0, 7);
  return info;
}

function isStorePath(p) {
  return p === STORE_DIR || p.startsWith(`${STORE_DIR}/`);
}

function revArgs(info) {
  return info.target ? [info.base, info.target] : [info.base];
}

async function listChanges(root, info) {
  const out = await git(root, ['diff', ...revArgs(info), '--name-status', '-z', '-M', '--no-ext-diff']);
  const parts = out.split('\0');
  const files = [];
  for (let i = 0; i < parts.length && parts[i];) {
    const code = parts[i++][0];
    if (code === 'R' || code === 'C') {
      const oldPath = parts[i++];
      files.push({ status: code, path: parts[i++], oldPath });
    } else {
      files.push({ status: code, path: parts[i++] });
    }
  }
  if (!info.target) {
    const untracked = await git(root, ['ls-files', '--others', '--exclude-standard', '-z']);
    for (const p of untracked.split('\0')) {
      if (p) files.push({ status: '?', path: p });
    }
  }
  return files
    .filter((f) => !isStorePath(f.path))
    .sort((a, b) => a.path.localeCompare(b.path));
}

function rawDiff(root, info, file, context) {
  const ctx = `-U${context}`;
  if (file.status === '?') {
    return git(root, ['diff', '--no-index', '--no-ext-diff', ctx, '--', '/dev/null', file.path], { okCodes: [0, 1] });
  }
  const paths = file.oldPath ? [file.oldPath, file.path] : [file.path];
  return git(root, ['diff', ...revArgs(info), '-M', '--no-ext-diff', ctx, '--', ...paths]);
}

function noIndexDiff(root, left, right, context) {
  return git(root, ['diff', '--no-index', '--no-ext-diff', `-U${context}`, '--', left, right], { okCodes: [0, 1] });
}

async function readSide(root, info, filePath, side) {
  try {
    if (side === 'old') {
      if (info.base === EMPTY_TREE) return null;
      return await git(root, ['show', `${info.base}:${filePath}`]);
    }
    if (info.target) return await git(root, ['show', `${info.target}:${filePath}`]);
    return await fs.readFile(path.join(root, filePath), 'utf8');
  } catch {
    return null;
  }
}

async function addHighlighting(result, loadLeft, loadRight) {
  const src = highlightLines(await loadRight(), result.path);
  if (src) result.src = src;
  if (!result.deletions) return;
  const old = highlightLines(await loadLeft(), result.oldPath || result.path);
  if (!old) return;
  for (const hunk of result.hunks) {
    for (const line of hunk.lines) {
      if (line.t === 'del' && old[line.o - 1] != null) line.h = old[line.o - 1];
    }
  }
}

async function buildFile(file, { loadDiff, loadLeft, loadRight }) {
  const result = { ...file, hunks: [], additions: 0, deletions: 0 };
  try {
    if (file.path.endsWith('/')) {
      result.hash = 'dir';
      result.note = 'Nested repository or directory; not diffed.';
      return result;
    }
    const text = await loadDiff();
    result.hash = sha1(text);
    if (Buffer.byteLength(text) > MAX_DIFF_BYTES) {
      result.note = 'Diff is larger than 2 MB; not shown.';
      result.tooLarge = true;
      return result;
    }
    Object.assign(result, parseHunks(text));
    if (result.binary) result.note = 'Binary file.';
    else if (!result.hunks.length) result.note = file.oldPath ? 'Renamed without content changes.' : 'No content changes (mode change or empty file).';
    else await addHighlighting(result, loadLeft, loadRight);
  } catch (err) {
    result.note = `Could not diff this file: ${err.message}`;
    result.hash = 'error';
  }
  return result;
}

function standardLoaders(root, info, file, context) {
  return {
    loadDiff: () => rawDiff(root, info, file, context),
    loadLeft: () => readSide(root, info, file.oldPath || file.path, 'old'),
    loadRight: () => readSide(root, info, file.path, 'new'),
  };
}

async function collectDiffs(root, info, context) {
  const files = await listChanges(root, info);
  return mapLimit(files, CONCURRENCY, (f) => buildFile(f, standardLoaders(root, info, f, context)));
}

async function unifiedDiff(root, info, context, only = []) {
  const files = (await listChanges(root, info)).filter((f) => !only.length || only.includes(f.path) || only.includes(f.oldPath));
  const parts = await mapLimit(files, CONCURRENCY, async (f) => {
    if (f.path.endsWith('/')) return `# ${f.path}: nested repository or directory, not diffed\n`;
    try {
      const text = await rawDiff(root, info, f, context);
      if (Buffer.byteLength(text) > MAX_DIFF_BYTES) return `# ${f.path}: diff is larger than 2 MB, not shown\n`;
      return text || `# ${f.path}: no content changes\n`;
    } catch (err) {
      return `# ${f.path}: could not diff (${err.message})\n`;
    }
  });
  return { files, text: parts.join('') };
}

async function fingerprint(root, info) {
  if (info.target) return `${info.base}:${info.target}`;
  const status = await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const hash = crypto.createHash('sha1').update(info.base).update(status);
  const paths = status.split('\0').filter(Boolean).map((entry) => entry.slice(3)).filter((p) => p && !isStorePath(p));
  const stats = await Promise.all(paths.map((p) => fs.stat(path.join(root, p)).then((s) => `${p}:${s.mtimeMs}:${s.size}`, () => `${p}:gone`)));
  for (const s of stats) hash.update(s);
  return hash.digest('hex').slice(0, 16);
}

async function refs(root) {
  const branches = (await git(root, ['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/heads', 'refs/remotes'], { okCodes: [0] }))
    .split('\n')
    .filter((b) => b && !b.endsWith('/HEAD'));
  const log = await git(root, ['log', '-40', '--format=%H%x1f%s%x1f%cr%x1f%an'], { okCodes: [0, 128] });
  const commits = log.split('\n').filter(Boolean).map((line) => {
    const [sha, subject, when, author] = line.split('\x1f');
    return { sha, short: sha.slice(0, 7), subject, when, author };
  });
  return { branches: branches.slice(0, 60), commits };
}

module.exports = {
  EMPTY_TREE,
  STORE_DIR,
  git,
  mapLimit,
  repoRoot,
  repoInfo,
  listChanges,
  rawDiff,
  noIndexDiff,
  buildFile,
  standardLoaders,
  collectDiffs,
  unifiedDiff,
  readSide,
  fingerprint,
  refs,
};
