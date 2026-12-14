'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { HOME } = require('./config');

const HISTORY_DIR = path.join(HOME, 'history');
const PATTERNS_FILE = path.join(HOME, 'patterns.md');

async function archive(info, comments, reason) {
  if (!comments.length) return null;
  await fs.mkdir(HISTORY_DIR, { recursive: true });
  const archivedAt = new Date().toISOString();
  const id = `${archivedAt.slice(0, 19).replace(/[:T]/g, '-')}-${info.name.replace(/[^\w.-]/g, '_')}-${crypto.randomBytes(2).toString('hex')}`;
  const entry = {
    id,
    archivedAt,
    reason,
    repo: info.name,
    root: info.root,
    branch: info.branch,
    label: info.label,
    comments,
  };
  await fs.writeFile(path.join(HISTORY_DIR, `${id}.json`), `${JSON.stringify(entry, null, 2)}\n`);
  return entry;
}

async function list() {
  let names = [];
  try {
    names = (await fs.readdir(HISTORY_DIR)).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  const entries = await Promise.all(names.map(async (n) => {
    try {
      return JSON.parse(await fs.readFile(path.join(HISTORY_DIR, n), 'utf8'));
    } catch {
      return null;
    }
  }));
  return entries.filter(Boolean).sort((a, b) => b.archivedAt.localeCompare(a.archivedAt));
}

function digest(entries, maxBytes = 200 * 1024) {
  const lines = [];
  let size = 0;
  for (const e of entries) {
    for (const c of e.comments) {
      if (c.author && c.author !== 'reviewer') continue;
      const where = c.file ? `${c.file}${c.startLine ? `:${c.startLine}` : ''}` : 'general';
      const code = c.snippet?.length ? ` | code: ${c.snippet.join(' ⏎ ').slice(0, 200)}` : '';
      const line = `- [${e.repo} · ${e.archivedAt.slice(0, 10)}] ${where}: ${c.body.replace(/\s+/g, ' ')}${code}`;
      size += line.length;
      if (size > maxBytes) return lines.join('\n');
      lines.push(line);
    }
  }
  return lines.join('\n');
}

async function readPatterns() {
  try {
    const [text, stat] = await Promise.all([fs.readFile(PATTERNS_FILE, 'utf8'), fs.stat(PATTERNS_FILE)]);
    return { text, updatedAt: stat.mtime.toISOString(), path: PATTERNS_FILE };
  } catch {
    return { text: null, updatedAt: null, path: PATTERNS_FILE };
  }
}

async function writePatterns(text) {
  await fs.mkdir(HOME, { recursive: true });
  await fs.writeFile(PATTERNS_FILE, text.endsWith('\n') ? text : `${text}\n`);
}

module.exports = { HISTORY_DIR, archive, list, digest, readPatterns, writePatterns };
