'use strict';

const path = require('node:path');
const hljs = require('highlight.js');

const MAX_BYTES = 1024 * 1024;
const MAX_LINES = 20000;
const FILENAMES = {
  dockerfile: 'dockerfile',
  makefile: 'makefile',
  gemfile: 'ruby',
  rakefile: 'ruby',
  guardfile: 'ruby',
  podfile: 'ruby',
  brewfile: 'ruby',
  procfile: 'bash',
  '.zshrc': 'bash',
  '.bashrc': 'bash',
};
const EXTENSIONS = {
  jbuilder: 'ruby',
  rake: 'ruby',
  gemspec: 'ruby',
  ru: 'ruby',
  mjs: 'javascript',
  cjs: 'javascript',
  tsx: 'typescript',
  vue: 'xml',
  svelte: 'xml',
  env: 'bash',
};

function languageFor(file) {
  const base = path.basename(file).toLowerCase();
  if (FILENAMES[base]) return FILENAMES[base];
  const ext = path.extname(base).slice(1);
  if (!ext) return null;
  const lang = EXTENSIONS[ext] || ext;
  return hljs.getLanguage(lang) ? lang : null;
}

function escapeHtml(text) {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function splitHighlighted(html) {
  const lines = [];
  const open = [];
  let current = '';
  const tokens = html.match(/<span[^>]*>|<\/span>|[^<]+/g) || [];
  for (const token of tokens) {
    if (token.startsWith('</')) {
      open.pop();
      current += token;
    } else if (token.startsWith('<')) {
      open.push(token);
      current += token;
    } else {
      const parts = token.split('\n');
      parts.forEach((part, i) => {
        if (i > 0) {
          lines.push(current + '</span>'.repeat(open.length));
          current = open.join('');
        }
        current += part;
      });
    }
  }
  lines.push(current + '</span>'.repeat(open.length));
  return lines;
}

function highlightLines(content, file) {
  if (content == null || content.length > MAX_BYTES || content.includes('\0')) return null;
  if (content === '') return [];
  let text = content.endsWith('\n') ? content.slice(0, -1) : content;
  if (text.split('\n', MAX_LINES + 1).length > MAX_LINES) return null;
  text = text.replace(/\r$/gm, '');
  const lang = languageFor(file);
  if (!lang) return text.split('\n').map(escapeHtml);
  try {
    return splitHighlighted(hljs.highlight(text, { language: lang, ignoreIllegals: true }).value);
  } catch {
    return text.split('\n').map(escapeHtml);
  }
}

module.exports = { highlightLines, languageFor };
