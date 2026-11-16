'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { readSide } = require('./git');
const { HOME } = require('./config');

const COMMENTS_FILE = 'comments.json';
const REVIEW_FILE = 'REVIEW.md';

const LANGS = {
  rb: 'ruby', js: 'javascript', mjs: 'javascript', cjs: 'javascript', ts: 'typescript', tsx: 'tsx', jsx: 'jsx',
  py: 'python', go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', swift: 'swift', php: 'php', cs: 'csharp',
  c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', sh: 'bash', zsh: 'bash', bash: 'bash', sql: 'sql', yml: 'yaml',
  yaml: 'yaml', json: 'json', md: 'markdown', html: 'html', erb: 'erb', css: 'css', scss: 'scss', vue: 'vue',
  svelte: 'svelte', toml: 'toml', xml: 'xml', dockerfile: 'dockerfile',
};

function realRoot(root) {
  try {
    return fsSync.realpathSync(root);
  } catch {
    return path.resolve(root);
  }
}

function repoKey(root) {
  const real = realRoot(root);
  const name = path.basename(real).replace(/[^A-Za-z0-9._-]/g, '_') || 'repo';
  return `${name}-${crypto.createHash('sha1').update(real).digest('hex').slice(0, 8)}`;
}

function storePaths(root) {
  const dir = path.join(HOME, 'repos', repoKey(root));
  return {
    dir,
    comments: path.join(dir, COMMENTS_FILE),
    review: path.join(dir, REVIEW_FILE),
    meta: path.join(dir, 'repo.json'),
    rounds: path.join(dir, 'rounds'),
    tmp: path.join(dir, 'tmp'),
    server: path.join(dir, 'server.json'),
  };
}

async function load(root) {
  try {
    const data = JSON.parse(await fs.readFile(storePaths(root).comments, 'utf8'));
    return { version: 1, comments: [], viewed: {}, compare: { mode: 'worktree', ref: null }, ...data };
  } catch (err) {
    if (err.code === 'ENOENT') return { version: 1, comments: [], viewed: {}, compare: { mode: 'worktree', ref: null } };
    throw err;
  }
}

async function writeAtomic(file, content) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, content);
  await fs.rename(tmp, file);
}

async function save(root, data, info) {
  const p = storePaths(root);
  await fs.mkdir(p.dir, { recursive: true });
  await writeAtomic(p.meta, `${JSON.stringify({ root: realRoot(root), name: path.basename(realRoot(root)) }, null, 2)}\n`);
  await writeAtomic(p.comments, `${JSON.stringify(data, null, 2)}\n`);
  await writeAtomic(p.review, renderMarkdown(data, info));
}

function newId(existing) {
  const ids = new Set(existing.map((c) => c.id));
  for (;;) {
    const id = crypto.randomBytes(3).toString('hex').slice(0, 4);
    if (!ids.has(id) && !/^\d+$/.test(id)) return id;
  }
}

function splitLines(content) {
  if (content == null) return null;
  const lines = content.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function sameLines(a, b) {
  return a.length === b.length && a.every((line, i) => line.trimEnd() === b[i].trimEnd());
}

function findSnippet(lines, snippet) {
  const hits = [];
  for (let i = 0; i + snippet.length <= lines.length; i++) {
    if (sameLines(lines.slice(i, i + snippet.length), snippet)) hits.push(i + 1);
    if (hits.length > 1) break;
  }
  return hits;
}

async function sourceLines(info, comment, cache) {
  const key = `${comment.side}:${comment.file}`;
  if (!cache.has(key)) {
    const file = comment.side === 'old' ? comment.oldFile || comment.file : comment.file;
    cache.set(key, splitLines(await readSide(info.root, info, file, comment.side)));
  }
  return cache.get(key);
}

async function snippetFor(info, comment) {
  const lines = await sourceLines(info, comment, new Map());
  if (!lines) return null;
  return lines.slice(comment.startLine - 1, comment.endLine);
}

async function reconcile(info, data) {
  const cache = new Map();
  let changed = false;
  for (const c of data.comments) {
    if (!c.file || c.startLine == null || !c.snippet || c.status === 'resolved') continue;
    const lines = await sourceLines(info, c, cache);
    let outdated = true;
    if (lines) {
      if (sameLines(lines.slice(c.startLine - 1, c.endLine), c.snippet)) {
        outdated = false;
      } else {
        const hits = findSnippet(lines, c.snippet);
        if (hits.length === 1) {
          const span = c.endLine - c.startLine;
          c.startLine = hits[0];
          c.endLine = hits[0] + span;
          outdated = false;
          changed = true;
        }
      }
    }
    if (Boolean(c.outdated) !== outdated) changed = true;
    c.outdated = outdated;
  }
  return changed;
}

function fenceFor(lines) {
  const longest = Math.max(2, ...lines.map((l) => (l.match(/`+/g) || []).reduce((m, r) => Math.max(m, r.length), 0)));
  return '`'.repeat(longest + 1);
}

function langFor(file) {
  const base = path.basename(file).toLowerCase();
  if (base === 'dockerfile' || base === 'gemfile' || base === 'rakefile') return base === 'dockerfile' ? 'dockerfile' : 'ruby';
  return LANGS[path.extname(base).slice(1)] || '';
}

function lineLabel(c) {
  const range = c.startLine === c.endLine ? `line ${c.startLine}` : `lines ${c.startLine}-${c.endLine}`;
  return c.side === 'old' ? `${range} (old, removed)` : range;
}

function renderBody(c) {
  return c.body.trim().replace(/```suggestion[^\n]*\n([\s\S]*?)```/g, (_, code) => {
    const lines = code.replace(/\n$/, '').split('\n');
    const fence = fenceFor(lines);
    const target = c.side === 'new' && c.startLine != null ? `${lineLabel(c)} of \`${c.file}\`` : 'the code above';
    return `Suggested change: replace ${target} with exactly this (keep the indentation):\n\n${fence}${langFor(c.file || '')}\n${lines.join('\n')}\n${fence}`;
  });
}

function renderComment(c) {
  const out = [];
  const where = c.file && c.startLine != null ? `\`${c.file}:${c.startLine}\` · ${lineLabel(c)}` : c.file ? 'whole file' : 'general';
  out.push(`### [${c.id}] ${where}`);
  if (c.outdated) out.push('', '> Outdated: these lines changed after the comment was written. The snippet shows what was commented on.');
  if (c.snippet && c.snippet.length) {
    const fence = fenceFor(c.snippet);
    const width = String(c.endLine).length;
    out.push('', `${fence}${langFor(c.file)}`);
    c.snippet.forEach((line, i) => out.push(`${String(c.startLine + i).padStart(width)}  ${line}`));
    out.push(fence);
  }
  out.push('', renderBody(c), '');
  for (const r of c.replies || []) {
    out.push(`**Reply from ${r.author}:**`, '', r.body.trim(), '');
  }
  return out.join('\n');
}

function renderMarkdown(data, info) {
  const open = data.comments.filter((c) => c.status !== 'resolved');
  const resolved = data.comments.length - open.length;
  const out = [
    '# Code review notes',
    '',
    `Repository \`${info.name}\` · branch \`${info.branch}\` · reviewing: ${info.label}`,
    '',
    info.target
      ? `These are review comments on commit \`${info.targetShort}\`. Line numbers refer to the file as of that commit; apply the changes to the matching code in the working tree.`
      : `These are review comments on the working tree compared with \`${info.baseShort}\`${info.compare.mode === 'branch' ? ` (where this branch left \`${info.compare.ref}\`)` : ''}, plus untracked files. Line numbers refer to the current working-tree file.`,
    'Comments marked "old" point at lines that were removed, numbered as in the base version.',
    'Each comment shows the commented code first, then the reviewer\'s note. Apply "Suggested change" blocks exactly as written.',
    '',
    'For Claude Code: address every open comment below. After handling one, run `redline resolve <id>` from the repository root',
    '(or `redline reply <id> "<note>"` when you need to explain or ask something instead). This file is regenerated, so don\'t edit it.',
    '',
    `**${open.length} open** · ${resolved} resolved`,
    '',
  ];

  if (!open.length) {
    out.push('No open comments.', '');
    return out.join('\n');
  }

  const general = open.filter((c) => !c.file);
  if (general.length) {
    out.push('## General', '');
    general.forEach((c) => out.push(renderComment(c)));
  }

  const byFile = new Map();
  for (const c of open.filter((x) => x.file)) {
    if (!byFile.has(c.file)) byFile.set(c.file, []);
    byFile.get(c.file).push(c);
  }
  for (const file of [...byFile.keys()].sort()) {
    out.push(`## ${file}`, '');
    byFile.get(file)
      .sort((a, b) => (a.startLine ?? 0) - (b.startLine ?? 0))
      .forEach((c) => out.push(renderComment(c)));
  }
  return out.join('\n');
}

function findComment(data, id) {
  return data.comments.find((c) => c.id === id);
}

module.exports = {
  storePaths,
  repoKey,
  realRoot,
  load,
  save,
  newId,
  snippetFor,
  reconcile,
  renderMarkdown,
  findComment,
};
