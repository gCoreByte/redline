'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const path = require('node:path');
const { readSide } = require('./git');
const { HOME } = require('./config');

const COMMENTS_FILE = 'comments.json';
const REVIEW_FILE = 'REVIEW.md';
const KINDS = ['issue', 'suggestion', 'question', 'nit', 'note'];
const LOCK_STALE_MS = 30000;
const LOCK_TIMEOUT_MS = 15000;
const LOCK_RETRY_MS = 20;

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
    lock: path.join(dir, 'lock'),
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function acquireLock(lock) {
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      await fs.mkdir(lock);
      return;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
    const stat = await fs.stat(lock).catch(() => null);
    if (stat && Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
      await fs.rm(lock, { recursive: true, force: true });
      continue;
    }
    if (Date.now() > deadline) throw new Error(`timed out waiting for the comments lock at ${lock}`);
    await sleep(LOCK_RETRY_MS);
  }
}

const heldLocks = new Set();
process.on('exit', () => {
  for (const lock of heldLocks) fsSync.rmSync(lock, { recursive: true, force: true });
});

async function withLock(root, fn) {
  const p = storePaths(root);
  await fs.mkdir(p.dir, { recursive: true });
  await acquireLock(p.lock);
  heldLocks.add(p.lock);
  try {
    return await fn();
  } finally {
    heldLocks.delete(p.lock);
    await fs.rm(p.lock, { recursive: true, force: true });
  }
}

async function load(root) {
  try {
    const data = JSON.parse(await fs.readFile(storePaths(root).comments, 'utf8'));
    return { version: 1, comments: [], viewed: {}, sketches: [], compare: { mode: 'worktree', ref: null }, ...data };
  } catch (err) {
    if (err.code === 'ENOENT') return { version: 1, comments: [], viewed: {}, sketches: [], compare: { mode: 'worktree', ref: null } };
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

function invalid(message) {
  return Object.assign(new Error(message), { status: 422 });
}

function cleanFile(file) {
  if (typeof file !== 'string' || !file.trim()) return null;
  const rel = path.posix.normalize(file.trim()).replace(/^\.\//, '');
  if (rel.startsWith('/') || rel === '..' || rel.startsWith('../')) throw invalid(`File path must be relative to the repository root: ${file}`);
  return rel;
}

async function addComment(data, info, fields) {
  const text = typeof fields.body === 'string' ? fields.body.trim() : '';
  if (!text) throw invalid('Comment text is required');
  const author = typeof fields.author === 'string' && fields.author.trim() ? fields.author.trim() : 'reviewer';
  if (fields.kind != null && !KINDS.includes(fields.kind)) throw invalid(`Kind must be one of: ${KINDS.join(', ')}`);
  const file = cleanFile(fields.file);
  const side = fields.side === 'old' ? 'old' : 'new';
  let startLine = null;
  let endLine = null;
  if (file && fields.startLine != null) {
    const ok = (n) => Number.isInteger(n) && n > 0;
    if (!ok(fields.startLine) || !ok(fields.endLine) || fields.endLine < fields.startLine) throw invalid('Invalid line range');
    startLine = fields.startLine;
    endLine = fields.endLine;
  }
  const now = new Date().toISOString();
  const comment = {
    id: newId(data.comments),
    author,
    kind: author === 'reviewer' ? undefined : fields.kind || 'issue',
    file,
    oldFile: typeof fields.oldFile === 'string' && fields.oldFile ? fields.oldFile : undefined,
    side,
    startLine,
    endLine,
    snippet: null,
    body: text,
    status: 'open',
    outdated: false,
    replies: [],
    createdAt: now,
    updatedAt: now,
  };
  if (fields.shot && !file) comment.shot = fields.shot;
  if (file && startLine != null) {
    const lines = await snippetFor(info, comment);
    if (fields.strict) {
      if (!lines) throw invalid(`${file} doesn't exist in the ${side === 'old' ? 'base' : 'reviewed'} version`);
      if (lines.length < endLine - startLine + 1) throw invalid(`${file} has fewer than ${endLine} lines in the ${side === 'old' ? 'base' : 'reviewed'} version`);
      if (lines.every((line) => !line.trim())) throw invalid(`${lineLabel({ startLine, endLine, side })} of ${file} ${startLine === endLine ? 'is' : 'are'} blank. Anchor the comment on the line with the code or text it is about`);
    }
    comment.snippet = lines;
  }
  data.comments.push(comment);
  return comment;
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

async function setStatus(info, comment, status, by) {
  const now = new Date().toISOString();
  if (status === 'resolved' && comment.status !== 'resolved') {
    comment.resolvedSnippet = comment.file && comment.startLine != null && !comment.outdated ? await snippetFor(info, comment) : null;
    comment.changedSinceResolved = false;
    delete comment.reopenedAt;
    delete comment.reopenedBy;
  } else if (status === 'open' && comment.status === 'resolved') {
    comment.reopenedAt = now;
    comment.reopenedBy = by;
    delete comment.resolvedSnippet;
    delete comment.changedSinceResolved;
  }
  comment.status = status;
  comment.updatedAt = now;
}

function stillThere(lines, c) {
  if (!lines) return false;
  if (sameLines(lines.slice(c.startLine - 1, c.endLine), c.resolvedSnippet)) return true;
  return findSnippet(lines, c.resolvedSnippet).length > 0;
}

async function reconcile(info, data) {
  const cache = new Map();
  let changed = false;
  for (const c of data.comments) {
    if (c.status === 'resolved') {
      if (!c.file || c.startLine == null || !c.resolvedSnippet || !c.resolvedSnippet.length) continue;
      const moved = !stillThere(await sourceLines(info, c, cache), c);
      if (Boolean(c.changedSinceResolved) !== moved) changed = true;
      c.changedSinceResolved = moved;
      continue;
    }
    if (!c.file || c.startLine == null || !c.snippet) continue;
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

const KNOWN_AGENTS = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', agent: 'Agent' };

function authorLabel(author) {
  return KNOWN_AGENTS[String(author).toLowerCase()] || author;
}

function agentName(given, env = process.env) {
  const name = String(given || env.REDLINE_AGENT || (env.CLAUDECODE ? 'claude' : 'agent')).trim().slice(0, 40);
  if (!name || name.toLowerCase() === 'reviewer') return 'agent';
  return name;
}

function sameAnchor(a, b) {
  return Boolean(a && b && a.file === b.file && a.side === b.side && a.startLine === b.startLine && a.endLine === b.endLine
    && a.snippet && b.snippet && sameLines(a.snippet, b.snippet));
}

function sketchLine(sketch, lead) {
  const title = sketch.title ? `"${sketch.title}" ` : '';
  return `${lead}: ${title}(id \`${sketch.id}\`). Look at it with the imagination MCP tool \`read_sketch\` (sketch: \`${sketch.id}\`) before you act on this.`;
}

function renderSketches(data) {
  const sketches = data.sketches || [];
  if (!sketches.length) return [];
  const out = ['## Sketches', ''];
  out.push('The reviewer attached these sketches to the review. They show what the result should look like. Read each one with the imagination MCP tool `read_sketch`: it returns a picture, the elements and the reviewer\'s comments on the sketch. Build to match the sketch where the code comments don\'t say otherwise, and treat its open comments as requests too. Reply on the sketch with `reply_comment` when you need to explain a deviation.', '');
  for (const sk of sketches) out.push(`- ${sk.title ? `"${sk.title}" ` : ''}(id \`${sk.id}\`)`);
  out.push('');
  return out;
}

function shotLines(shot) {
  const r = shot.rect;
  const size = shot.width ? `, which is ${shot.width}×${shot.height} pixels` : '';
  const where = r ? `the region at x ${r.x}–${r.x + r.w}, y ${r.y}–${r.y + r.h} (pixels from the image's top-left corner${size})` : `the whole page${size}`;
  return [
    `The reviewer marked ${where} on the screenshot of **${shot.name}** (${shot.url ? `\`${shot.url}\`` : 'page'}) from ${shot.captureLabel || 'a capture'}.`,
    `Look at the image before you act on this: \`${shot.file}\`. After your change, run \`redline shots capture --page ${shot.page}\` and look at the new image it prints to check the result.`,
    ...(shot.sketch ? [`The reviewer drew how this page should look in the sketch ${shot.sketch.title ? `"${shot.sketch.title}" ` : ''}(id \`${shot.sketch.id}\`). Read it with the imagination MCP tool \`read_sketch\` and build towards it.`] : []),
  ];
}

function renderComment(c, previous) {
  const out = [];
  const where = c.file && c.startLine != null ? `\`${c.file}:${c.startLine}\` · ${lineLabel(c)}` : c.file ? 'whole file' : c.shot ? `screenshot of ${c.shot.name}` : 'general';
  const by = c.author && c.author !== 'reviewer' ? ` · ${c.kind || 'issue'} ${c.kind === 'note' ? 'added' : 'flagged'} by ${authorLabel(c.author)}` : '';
  out.push(`### [${c.id}] ${where}${by}`);
  if (c.reopenedAt) out.push('', `> Reopened by ${authorLabel(c.reopenedBy || 'reviewer')} after it was resolved. Read the latest reply before acting on it.`);
  if (c.outdated) out.push('', '> Outdated: these lines changed after the comment was written. The snippet shows what was commented on.');
  if (sameAnchor(c, previous)) {
    out.push('', `Same lines as [${previous.id}] above.`);
  } else if (c.snippet && c.snippet.length) {
    const fence = fenceFor(c.snippet);
    const width = String(c.endLine).length;
    out.push('', `${fence}${langFor(c.file)}`);
    c.snippet.forEach((line, i) => out.push(`${String(c.startLine + i).padStart(width)}  ${line}`));
    out.push(fence);
  }
  if (c.shot) out.push('', ...shotLines(c.shot));
  out.push('', renderBody(c), '');
  if (c.sketch) out.push(sketchLine(c.sketch, 'The reviewer drew a sketch for this comment'), '');
  for (const r of c.replies || []) {
    out.push(`**Reply from ${authorLabel(r.author)}:**`, '', r.body.trim(), '');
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
    'For the coding agent: address every open comment below. After handling comments, run `redline resolve <id>...` from the repository root',
    '(or `redline reply <id> "<note>"` when you need to explain or ask something instead; add `--resolve` to reply and resolve in one step).',
    'This file is regenerated, so don\'t edit it.',
    '',
    `**${open.length} open** · ${resolved} resolved`,
    '',
  ];

  const flaggers = [...new Set(open.filter((c) => c.author && c.author !== 'reviewer').map((c) => authorLabel(c.author)))];
  if (flaggers.length) {
    out.push(`Comments "flagged by ${flaggers.join('" or "flagged by ')}" came from an earlier review by that agent. The reviewer kept them open, so treat them as requests too, and read any replies for what the reviewer decided.`, '');
  }
  if (open.some((c) => c.kind === 'note')) {
    out.push('Comments of kind "note" explain the code and ask for no change. Leave them as they are unless a reply asks for something.', '');
  }

  const regressed = data.comments.filter((c) => c.status === 'resolved' && c.changedSinceResolved);
  if (regressed.length) {
    out.push('## Changed since resolved', '');
    out.push('The code under these resolved comments has changed since they were resolved. Check that each fix is still in place, and run `redline reopen <id>` if a later edit undid it.', '');
    for (const c of regressed) out.push(`- [${c.id}] \`${c.file}:${c.startLine}\`: ${firstSentence(c.body)}`);
    out.push('');
  }

  out.push(...renderSketches(data));

  if (!open.length) {
    out.push('No open comments.', '');
    return out.join('\n');
  }

  const shots = open.filter((c) => !c.file && c.shot);
  if (shots.length) {
    out.push('## Screenshots', '');
    out.push('These comments are about how pages look. Read each image with your Read tool to see what the reviewer marked.', '');
    shots.forEach((c) => out.push(renderComment(c)));
  }

  const general = open.filter((c) => !c.file && !c.shot);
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
      .forEach((c, i, all) => out.push(renderComment(c, all[i - 1])));
  }
  return out.join('\n');
}

function firstSentence(body) {
  const text = body.trim().replace(/```[\s\S]*?```/g, '').replace(/\s+/g, ' ').trim();
  const m = /^(.{1,160}?[.?!])(\s|$)/.exec(text);
  return m ? m[1] : text.length > 160 ? `${text.slice(0, 157)}...` : text;
}

function renderSummary(data) {
  const open = data.comments.filter((c) => c.status !== 'resolved');
  const regressed = data.comments.filter((c) => c.status === 'resolved' && c.changedSinceResolved);
  const sketches = data.sketches || [];
  const lines = [`${open.length} open · ${data.comments.length - open.length} resolved${regressed.length ? ` · ${regressed.length} changed since resolved` : ''}${sketches.length ? ` · ${sketches.length} sketch${sketches.length === 1 ? '' : 'es'} attached` : ''}`];
  for (const sk of sketches) lines.push(`sketch ${sk.id}  ${sk.title || ''}  (read it with the imagination tool read_sketch)`);
  for (const c of open) {
    const where = c.file && c.startLine != null ? `${c.file}:${c.startLine}` : c.file || (c.shot ? `screenshot ${c.shot.page}` : 'general');
    const flags = [c.kind || (c.author === 'reviewer' ? 'reviewer' : 'issue'), c.sketch ? 'sketch' : null, c.shot ? `image ${c.shot.file}` : null, c.reopenedAt ? 'reopened' : null, c.outdated ? 'outdated' : null, c.replies && c.replies.length ? `${c.replies.length} repl${c.replies.length === 1 ? 'y' : 'ies'}` : null].filter(Boolean);
    lines.push(`${c.id}  ${where}  [${flags.join(', ')}]  ${firstSentence(c.body)}`);
  }
  for (const c of regressed) lines.push(`${c.id}  ${c.file}:${c.startLine}  [resolved, changed since]  ${firstSentence(c.body)}`);
  return lines.join('\n');
}

function findComment(data, id) {
  return data.comments.find((c) => c.id === id);
}

module.exports = {
  KINDS,
  authorLabel,
  agentName,
  storePaths,
  repoKey,
  realRoot,
  load,
  save,
  withLock,
  setStatus,
  renderSummary,
  newId,
  addComment,
  snippetFor,
  reconcile,
  renderMarkdown,
  findComment,
};
