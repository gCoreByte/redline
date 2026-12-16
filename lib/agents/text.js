'use strict';

function short(text, max = 240) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function relTo(root) {
  return (p) => (p && p.startsWith(root) ? require('node:path').relative(root, p) : p);
}

module.exports = { short, relTo };
