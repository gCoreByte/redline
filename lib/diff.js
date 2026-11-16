'use strict';

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/;

function parseHunks(text) {
  const hunks = [];
  let binary = false;
  let additions = 0;
  let deletions = 0;
  let hunk = null;
  let oldNo = 0;
  let newNo = 0;

  for (const line of text.split('\n')) {
    if (line.startsWith('@@')) {
      const m = HUNK_RE.exec(line);
      if (!m) continue;
      oldNo = Number(m[1]);
      newNo = Number(m[2]);
      hunk = { header: line.replace(/ @@.*$/, ' @@'), section: m[3], oldStart: oldNo, newStart: newNo, lines: [] };
      hunks.push(hunk);
      continue;
    }
    if (!hunk) {
      if (line.startsWith('Binary files ') || line === 'GIT binary patch') binary = true;
      continue;
    }
    const sign = line[0];
    const body = line.slice(1);
    if (sign === '+') {
      hunk.lines.push({ t: 'add', n: newNo++, s: body });
      additions++;
    } else if (sign === '-') {
      hunk.lines.push({ t: 'del', o: oldNo++, s: body });
      deletions++;
    } else if (sign === ' ') {
      hunk.lines.push({ t: 'ctx', o: oldNo++, n: newNo++, s: body });
    } else if (sign === '\\') {
      const last = hunk.lines[hunk.lines.length - 1];
      if (last) last.noEol = true;
    }
  }

  return { hunks, binary, additions, deletions };
}

module.exports = { parseHunks };
