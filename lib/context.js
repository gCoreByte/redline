'use strict';

const crypto = require('node:crypto');
const { git, readSide } = require('./git');
const { highlightLines } = require('./highlight');

const MAX_BYTES = 2 * 1024 * 1024;

function windows(ranges, context, total) {
  const spans = ranges
    .map(([a, b]) => [Math.max(1, a - context), Math.min(total, b + context)])
    .filter(([a, b]) => a <= b)
    .sort((x, y) => x[0] - y[0]);
  const merged = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (last && span[0] <= last[1] + 1) last[1] = Math.max(last[1], span[1]);
    else merged.push([...span]);
  }
  return merged;
}

function hunkFor(lines, from, to) {
  return {
    header: `Lines ${from}–${to}`,
    section: '',
    oldStart: from,
    newStart: from,
    lines: lines.slice(from - 1, to).map((s, i) => ({ t: 'ctx', o: from + i, n: from + i, s })),
  };
}

async function contextFile(root, info, filePath, { comments, pinned, context }) {
  const base = { status: '=', path: filePath, unchanged: true, pinned, hunks: [], additions: 0, deletions: 0 };
  const content = await readSide(root, info, filePath, 'new');
  if (content == null) return null;
  base.hash = `same:${crypto.createHash('sha1').update(content).digest('hex').slice(0, 12)}`;
  if (Buffer.byteLength(content) > MAX_BYTES) return { ...base, note: 'File is larger than 2 MB; not shown.' };
  if (content.includes('\0')) return { ...base, note: 'Binary file.' };
  if (content === '') return { ...base, note: 'Empty file.' };
  const lines = content.replace(/\n$/, '').split('\n').map((l) => l.replace(/\r$/, ''));
  const ranges = comments.filter((c) => c.startLine != null).map((c) => [c.startLine, c.endLine]);
  const spans = pinned || !ranges.length ? [[1, lines.length]] : windows(ranges, context, lines.length);
  const src = highlightLines(content, filePath);
  return { ...base, src: src || undefined, hunks: spans.map(([a, b]) => hunkFor(lines, a, b)) };
}

async function listFiles(root, info) {
  const out = info.target
    ? await git(root, ['ls-tree', '-r', '-z', '--name-only', info.target])
    : await git(root, ['ls-files', '-z']);
  return out.split('\0').filter(Boolean);
}

async function contextFiles(root, info, { comments, pinned = [], skip, context }) {
  const paths = new Set(pinned);
  for (const c of comments) if (c.file) paths.add(c.file);
  const wanted = [...paths].filter((p) => !skip.has(p)).sort();
  const files = await Promise.all(wanted.map((p) => contextFile(root, info, p, {
    comments: comments.filter((c) => c.file === p),
    pinned: pinned.includes(p),
    context,
  })));
  return files.filter(Boolean);
}

module.exports = { contextFiles, listFiles, windows };
