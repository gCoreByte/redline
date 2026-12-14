'use strict';

(() => {
  const { FEATURES, api, esc, renderText, ago, fragment, toast, claudeLogHtml, isAgent, authorLabel, authorTags } = window.Redline;
  const SET = FEATURES.has('set');
  const SKETCHES = FEATURES.has('sketches') && !SET;
  if (SET) document.getElementById('screens-link')?.setAttribute('hidden', '');
  const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';
  const LARGE_FILE_LINES = 1500;
  const EXPAND_STEP = 20;
  const POLL_MS = 3000;
  const CLAUDE_POLL_MS = 1500;
  const CLAUDE_PROMPT = 'Run `redline list` in this repository and address every open review comment it prints. After handling a comment, run `redline resolve <id>`. If you disagree or need more information, run `redline reply <id> "<your note>"` instead and leave the comment open.';
  const REVIEW_PROMPT = 'Review the changes in this repository and flag problems for me as redline comments. Don\'t edit any files. Run `redline diff` to see the changes under review and `redline list --json --all` to see the comments already left. For each problem, run `redline comment <file>:<line> --kind issue|suggestion|question|nit \'<text>\'` (add `--old` for removed lines, leave out the line for a whole-file comment, or use `--general`). Run `redline --help` for details.';
  const STATUS = {
    M: ['M', 'mod', 'Modified'],
    A: ['A', 'add', 'Added'],
    D: ['D', 'del', 'Deleted'],
    R: ['R', 'ren', 'Renamed'],
    C: ['C', 'ren', 'Copied'],
    T: ['T', 'mod', 'Type changed'],
    U: ['U', 'del', 'Unmerged'],
    '?': ['N', 'new', 'Untracked (new file)'],
    '=': ['·', 'same', 'Unchanged file, added to the review'],
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const state = {
    repo: null,
    files: [],
    comments: [],
    viewed: {},
    rounds: [],
    navKey: null,
    repos: [],
    since: null,
    claude: null,
    lastRound: null,
    collapsed: new Set(),
    expanded: new Set(),
    reveal: new Map(),
    draft: null,
    sketches: [],
    sketchInfo: {},
    fp: null,
    filter: '',
  };

  const status = (f) => STATUS[f.status] || [f.status, 'mod', f.status];
  const fkey = (f) => `${f.repoId || ''}\u0000${f.path}`;
  const ckey = (c) => (c.repoId ? `${c.repoId}/${c.id}` : c.id);
  const sameFile = (c, f) => c.file === f.path && (c.repoId || '') === (f.repoId || '');
  const repoApi = (repoId, method, url, body) => (repoId ? api(method, url, body, `/r/${repoId}`) : api(method, url, body));
  const repoName = (repoId) => state.repos.find((r) => r.id === repoId)?.name || '';
  const isViewed = (f) => (SET ? state.viewed[f.repoId]?.[f.path] : state.viewed[f.path]) === f.hash;
  const isCollapsed = (f) => state.collapsed.has(fkey(f)) || (isViewed(f) && !state.expanded.has(fkey(f)));
  const lineCount = (f) => f.hunks.reduce((n, h) => n + h.lines.length, 0);
  const openComments = () => state.comments.filter((c) => c.status !== 'resolved');
  const changedFiles = () => state.files.filter((f) => !f.unchanged);
  const fileIndexOf = (c) => state.files.findIndex((f) => sameFile(c, f));
  const commentByKey = (key) => state.comments.find((c) => ckey(c) === key);
  const openCountFor = (f) => state.comments.filter((c) => sameFile(c, f) && c.status !== 'resolved').length;
  const htmlToText = (html) => {
    const t = document.createElement('template');
    t.innerHTML = html;
    return t.content.textContent;
  };

  function pathHtml(p) {
    const cut = p.lastIndexOf('/', p.length - 2);
    return cut === -1 ? `<b>${esc(p)}</b>` : `<span class="dir">${esc(p.slice(0, cut + 1))}</span><b>${esc(p.slice(cut + 1))}</b>`;
  }

  function rangeLabel(c) {
    if (c.startLine == null) return c.file ? 'Whole file' : c.shot ? 'Screenshot' : 'General';
    const r = c.startLine === c.endLine ? `Line ${c.startLine}` : `Lines ${c.startLine}–${c.endLine}`;
    return c.side === 'old' ? `${r} (old)` : r;
  }

  function newLineText(f, n) {
    for (const h of f.hunks) {
      const hit = h.lines.find((l) => l.n === n);
      if (hit) return hit.s;
    }
    return f.src && f.src[n - 1] != null ? htmlToText(f.src[n - 1]) : '';
  }

  // ---------- rendering ----------

  function render() {
    renderHeader();
    renderSidebar();
    renderMain();
  }

  function renderHeader() {
    const { repo } = state;
    const files = changedFiles();
    $('#repo').innerHTML = SET
      ? `<strong>${esc(repo.name)}</strong> <span class="dim">· ${state.repos.length} repositories reviewed together</span>`
      : `<strong>${esc(repo.name)}</strong> <span class="dim">on</span> <code>${esc(repo.branch)}</code>`;
    $('#btn-compare').hidden = SET;
    $('#btn-compare').innerHTML = `${esc(repo.label)} <span class="caret">▾</span>`;
    const adds = files.reduce((n, f) => n + f.additions, 0);
    const dels = files.reduce((n, f) => n + f.deletions, 0);
    const open = openComments().length;
    $('#stats').innerHTML = `${files.length} file${files.length === 1 ? '' : 's'} <span class="plus">+${adds}</span> <span class="minus">−${dels}</span>`;
    renderCommentNav();

    const select = $('#view-select');
    const showRounds = state.rounds.length && !repo.target;
    select.hidden = !showRounds;
    if (showRounds) {
      select.innerHTML = `<option value="">All changes</option>${state.rounds.map((r) => {
        const when = new Date(r.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        return `<option value="${r.n}">Since round ${r.n}${r.label ? ` · ${esc(r.label)}` : ''} (${when})</option>`;
      }).join('')}`;
      select.value = state.since ? String(state.since) : '';
    }
    renderClaudeButton();
  }

  function renderSidebar() {
    const q = state.filter.toLowerCase();
    const viewedCount = state.files.filter(isViewed).length;
    $('#progress').innerHTML = state.files.length ? `<div class="bar"><span></span></div>${viewedCount} of ${state.files.length} viewed` : '';
    $('#progress .bar span')?.style.setProperty('width', `${(viewedCount / Math.max(1, state.files.length)) * 100}%`);
    $('#file-list').innerHTML = state.files
      .map((f, i) => ({ f, i }))
      .filter(({ f }) => !q || f.path.toLowerCase().includes(q))
      .map(({ f, i }) => {
        const [letter, cls, title] = status(f);
        const count = openCountFor(f);
        const group = SET && (i === 0 || state.files[i - 1].repoId !== f.repoId) ? `<li class="side-group">${esc(repoName(f.repoId))}</li>` : '';
        return `${group}<li><a href="#file-${i}" data-act="goto" data-i="${i}" class="${isViewed(f) ? 'is-viewed' : ''}">
          <span class="badge s-${cls}" title="${esc(title)}">${letter}</span>
          <span class="p">${pathHtml(f.path)}</span>
          ${count ? `<span class="ccount" title="${count} open comment${count === 1 ? '' : 's'}">${count}</span>` : ''}
          ${isViewed(f) ? '<span class="check" title="Viewed">✓</span>' : ''}
        </a></li>`;
      })
      .join('');
  }

  function renderMain() {
    const general = state.comments.filter((c) => !c.file);
    const orphans = state.comments.filter((c) => c.file && fileIndexOf(c) === -1);
    let html = '';
    if (state.since) {
      const r = state.rounds.find((x) => x.n === state.since);
      html += `<div class="since-note">Showing only what changed since round ${state.since}${r ? ` (${esc(new Date(r.createdAt).toLocaleString())})` : ''}. Removed lines show the round's version. <button class="ghost sm" data-act="view-all">Show all changes</button></div>`;
    }
    if (SKETCHES && state.sketches.length) html += sketchPanelHtml();
    if (general.length || state.draft?.kind === 'general') {
      html += '<section class="panel"><h2>General comments</h2><div id="general-threads"></div></section>';
    }
    if (orphans.length) {
      html += `<section class="panel"><h2>Comments on files not in this ${state.since ? 'view' : 'diff'}</h2><div id="orphan-threads"></div></section>`;
    }
    if (!changedFiles().length) {
      html += state.since
        ? '<div class="empty"><strong>Nothing changed since this round.</strong></div>'
        : '<div class="empty"><strong>No changes to review.</strong><br>Edit or add files in this repository, then click Reload diff in the ⋯ menu.</div>';
    }
    state.files.forEach((f, i) => {
      if (SET && (i === 0 || state.files[i - 1].repoId !== f.repoId)) {
        const r = state.repos.find((x) => x.id === f.repoId);
        html += `<h2 class="repo-group"><a href="/r/${r.id}/" title="Open this repository on its own">${esc(r.name)}</a> <span class="dim">on</span> <code>${esc(r.branch)}</code> <span class="dim">· ${esc(r.label)}</span></h2>`;
      }
      if (f.unchanged && (i === 0 || !state.files[i - 1].unchanged || state.files[i - 1].repoId !== f.repoId)) {
        html += '<h3 class="unchanged-group">Unchanged files</h3>';
      }
      html += renderFile(f, i);
    });
    $('#main').innerHTML = html;
    placeThreads();
    mountDraft();
  }

  function sketchCardHtml(ref, { detach = false, unlink = false } = {}) {
    const info = state.sketchInfo[ref.id] || { id: ref.id, title: ref.title, missing: true, reason: 'offline' };
    const title = info.title || ref.title || 'Sketch';
    let meta;
    if (info.missing) meta = info.reason === 'deleted' ? 'This sketch was deleted in imagination.' : 'Start imagination to see this sketch.';
    else {
      meta = [info.head ? `v${info.head}` : 'not saved yet', info.dirty && info.head ? 'unsaved changes' : null,
        info.openComments ? `${info.openComments} open comment${info.openComments === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ');
    }
    const thumb = info.thumbnail ? `<img src="${esc(info.thumbnail)}" alt="">` : '<span class="sk-empty">✎</span>';
    return `<div class="sketch-card${info.missing ? ' is-missing' : ''}" data-sketch="${esc(ref.id)}">
      <a class="sk-thumb" href="${esc(info.url || '#')}" target="_blank" rel="noopener" title="Open in imagination">${thumb}</a>
      <div class="sk-body">
        <a class="sk-title" href="${esc(info.url || '#')}" target="_blank" rel="noopener">${esc(title)}</a>
        <span class="sk-meta">${esc(meta)}</span>
        <span class="sk-actions">
          <a class="ghost-link" href="${esc(info.url || '#')}" target="_blank" rel="noopener">Open sketch</a>
          ${detach ? '<button class="ghost sm" data-act="detach-sketch">Remove from review</button>' : ''}
          ${unlink ? '<button class="ghost sm" data-act="unlink-sketch">Remove sketch</button>' : ''}
        </span>
      </div>
    </div>`;
  }

  function sketchPanelHtml() {
    return `<section class="panel sketches"><h2>Sketches</h2>
      <p class="muted">Claude reads these sketches when you send the review to it. Click Build the sketches in the Claude panel to have Claude build them.</p>
      <div class="sketch-grid">${state.sketches.map((sk) => sketchCardHtml(sk, { detach: true })).join('')}</div></section>`;
  }

  function renderFile(f, i) {
    const [letter, cls, title] = status(f);
    const collapsed = isCollapsed(f);
    const viewed = isViewed(f);
    const count = openCountFor(f);
    const big = lineCount(f) > LARGE_FILE_LINES;
    return `<section class="file${viewed ? ' is-viewed' : ''}${collapsed ? ' is-collapsed' : ''}" id="file-${i}" data-i="${i}">
      <header class="file-head">
        <button class="icon" data-act="toggle" aria-label="${collapsed ? 'Expand' : 'Collapse'} file" aria-expanded="${!collapsed}">${collapsed ? '▸' : '▾'}</button>
        <span class="badge s-${cls}" title="${esc(title)}">${letter}</span>
        <span class="path" data-act="toggle">${pathHtml(f.path)}${f.oldPath ? ` <span class="from">from ${esc(f.oldPath)}</span>` : ''}</span>
        <span class="delta">${f.additions ? `<span class="plus">+${f.additions}</span>` : ''}${f.deletions ? `<span class="minus">−${f.deletions}</span>` : ''}</span>
        ${f.unchanged ? '<span class="tag">Unchanged</span>' : ''}
        ${count && collapsed ? `<span class="ccount" title="Open comments">${count}</span>` : ''}
        <span class="grow"></span>
        ${f.pinned ? `<button class="ghost sm" data-act="unpin" title="Remove this file from the review. Its comments stay.">Remove</button>` : ''}
        <button class="ghost sm" data-act="file-comment">Comment on file</button>
        <label class="viewed"><input type="checkbox" data-viewed ${viewed ? 'checked' : ''}> Viewed</label>
      </header>
      ${collapsed ? (big && !viewed ? `<div class="note">Large ${f.unchanged ? 'file' : 'diff'} (${lineCount(f)} lines) is collapsed. Click the file name to show it.</div>` : '') : `<div class="file-body">
        <div class="file-threads"></div>
        ${f.note ? `<div class="note">${esc(f.note)}</div>` : ''}
        ${f.hunks.length ? renderTable(f) : ''}
      </div>`}
    </section>`;
  }

  function revealedFor(f) {
    const set = new Set(state.reveal.get(fkey(f)) || []);
    for (const c of state.comments) {
      if (sameFile(c, f) && c.side === 'new' && c.startLine != null && !c.outdated) {
        for (let n = c.startLine; n <= c.endLine; n++) set.add(n);
      }
    }
    return set;
  }

  function lineRow(f, l) {
    const sign = l.t === 'add' ? '+' : l.t === 'del' ? '-' : ' ';
    let code;
    if (l.t === 'del') code = l.h ?? esc(l.s);
    else code = f.src && f.src[l.n - 1] != null ? f.src[l.n - 1] : esc(l.s);
    return `<tr class="line ${l.t}"${l.o != null ? ` data-o="${l.o}"` : ''}${l.n != null ? ` data-n="${l.n}"` : ''}>`
      + `<td class="num" data-act="line">${l.o ?? ''}</td><td class="num" data-act="line">${l.n ?? ''}</td>`
      + `<td class="code hljs"><button class="add-c" data-act="line" tabindex="-1" aria-label="Comment on this line">+</button>`
      + `<span class="sign">${sign}</span>${code}${l.noEol ? '<span class="noeol" title="No newline at end of file">⏎̸</span>' : ''}</td></tr>`;
  }

  function expanderRow(from, to, header) {
    const count = to - from + 1;
    const buttons = count <= EXPAND_STEP
      ? `<button class="exp" data-act="expand" data-from="${from}" data-to="${to}" title="Show ${count} hidden line${count === 1 ? '' : 's'}">↕</button>`
      : `<button class="exp" data-act="expand" data-from="${from}" data-to="${from + EXPAND_STEP - 1}" title="Show the next ${EXPAND_STEP} lines">↓</button>`
        + `<button class="exp" data-act="expand" data-from="${to - EXPAND_STEP + 1}" data-to="${to}" title="Show the previous ${EXPAND_STEP} lines">↑</button>`;
    const label = header || `${count} unchanged line${count === 1 ? '' : 's'}`;
    return `<tr class="hunk expander"><td class="num exp-cell" colspan="2">${buttons}</td>`
      + `<td class="hunk-h"><button class="link" data-act="expand" data-from="${from}" data-to="${to}" title="Show all ${count} hidden lines">${label}</button></td></tr>`;
  }

  function renderGap(f, from, to, delta, reveal, header) {
    const out = [];
    let x = from;
    while (x <= to) {
      if (reveal.has(x)) {
        out.push(lineRow(f, { t: 'ctx', o: x + delta, n: x, s: newLineText(f, x) }));
        x++;
      } else {
        let y = x;
        while (y + 1 <= to && !reveal.has(y + 1)) y++;
        out.push(expanderRow(x, y, y === to ? header : null));
        x = y + 1;
      }
    }
    return out.join('');
  }

  function hunkHeader(h) {
    return `${esc(h.header)} <span class="section">${esc(h.section)}</span>`;
  }

  function renderTable(f) {
    const rows = ['<table class="diff"><colgroup><col class="c-num"><col class="c-num"><col></colgroup><tbody>'];
    const canExpand = Array.isArray(f.src) && f.src.length > 0;
    const reveal = canExpand ? revealedFor(f) : new Set();
    let nextNew = 1;
    let nextOld = 1;
    for (const h of f.hunks) {
      const oldCount = h.lines.filter((l) => l.t !== 'add').length;
      const newCount = h.lines.filter((l) => l.t !== 'del').length;
      const oldStart = oldCount ? h.oldStart : h.oldStart + 1;
      const newStart = newCount ? h.newStart : h.newStart + 1;
      if (canExpand && newStart - 1 >= nextNew) rows.push(renderGap(f, nextNew, newStart - 1, oldStart - newStart, reveal, hunkHeader(h)));
      else if (!canExpand) rows.push(`<tr class="hunk"><td class="num" colspan="2"></td><td class="hunk-h">${hunkHeader(h)}</td></tr>`);
      for (const l of h.lines) rows.push(lineRow(f, l));
      nextNew = newStart + newCount;
      nextOld = oldStart + oldCount;
    }
    if (canExpand && f.src.length >= nextNew) rows.push(renderGap(f, nextNew, f.src.length, nextOld - nextNew, reveal, null));
    rows.push('</tbody></table>');
    return rows.join('');
  }

  function snippetHtml(c) {
    const rows = c.snippet.map((line, i) => `<span class="sn-num">${c.startLine + i}</span><span class="sn-line">${esc(line) || ' '}</span>`);
    return `<div class="snippet sn-grid${c.outdated ? '' : ' is-current'}">${rows.join('')}</div>`;
  }

  function commentHtml(c, { showFile = false, outside = false, unchanged = false } = {}) {
    const resolved = c.status === 'resolved';
    const replies = (c.replies || []).map((r) => `<div class="reply${r.author === 'reviewer' ? '' : ' from-agent'}">
        <div class="r-head"><strong>${esc(r.author === 'reviewer' ? 'reviewer' : authorLabel(r.author))}</strong> <span class="c-time" title="${esc(r.at)}">${ago(r.at)}</span></div>
        <div class="c-body">${renderText(r.body)}</div>
      </div>`).join('');
    const stale = c.outdated && !resolved;
    return `<div class="comment${resolved ? ' is-resolved' : ''}${stale ? ' is-outdated' : ''}${isAgent(c) ? ' from-agent' : ''}" data-id="${esc(ckey(c))}">
      <div class="c-head">
        <span class="c-id" title="Comment id">#${esc(c.id)}</span>
        ${authorTags(c)}
        ${SET && c.repoId && (showFile || !c.file) ? `<span class="tag">${esc(repoName(c.repoId))}</span>` : ''}
        <span class="c-where">${showFile ? `${esc(c.file)} · ` : ''}${rangeLabel(c)}</span>
        ${stale ? '<span class="tag warn" title="The commented lines changed after this comment was written">Outdated</span>' : ''}
        ${outside ? '<span class="tag">Outside the visible diff</span>' : ''}
        ${unchanged ? `<span class="tag" title="This file has no changes${state.since ? ' since this round' : ''}, so it has no diff to show the comment in">${state.since ? 'Not in this view' : 'Unchanged file'}</span>` : ''}
        ${resolved ? '<span class="tag ok">Resolved</span>' : ''}
        <span class="c-time" title="${esc(c.createdAt)}">${ago(c.createdAt)}</span>
        <span class="grow"></span>
        <button class="ghost sm" data-act="reply">Reply</button>
        ${SKETCHES && !c.sketch && !resolved ? '<button class="ghost sm" data-act="sketch" title="Draw what you mean in imagination">Sketch</button>' : ''}
        <button class="ghost sm" data-act="edit">Edit</button>
        <button class="ghost sm" data-act="${resolved ? 'reopen' : 'resolve'}">${resolved ? 'Reopen' : 'Resolve'}</button>
        <button class="ghost sm danger" data-act="delete">Delete</button>
      </div>
      ${(stale || ((outside || unchanged) && !resolved)) && c.snippet?.length && c.startLine != null ? snippetHtml(c) : ''}
      ${c.shot ? `<a class="shot-link" href="screens">Open the ${esc(c.shot.name)} screenshot in Screens</a>` : ''}
      <div class="c-body">${renderText(c.body, c)}</div>
      ${SKETCHES && c.sketch ? sketchCardHtml(c.sketch, { unlink: !resolved }) : ''}
      ${replies}
      <div class="c-draft-slot"></div>
    </div>`;
  }

  function findRow(section, side, line) {
    return section.querySelector(`tr.line[data-${side === 'old' ? 'o' : 'n'}="${line}"]`);
  }

  function insertAfterRow(row, node) {
    let ref = row;
    while (ref.nextElementSibling?.classList.contains('thread-row')) ref = ref.nextElementSibling;
    ref.after(node);
  }

  function threadRow(innerHtml, extraClass = '') {
    return fragment(`<tr class="thread-row ${extraClass}"><td colspan="3"><div class="thread">${innerHtml}</div></td></tr>`);
  }

  function placeThreads() {
    const sorted = [...state.comments].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const c of sorted) {
      if (!c.file) {
        $('#general-threads')?.append(fragment(commentHtml(c)));
        continue;
      }
      const i = fileIndexOf(c);
      if (i === -1) {
        $('#orphan-threads')?.append(fragment(commentHtml(c, { showFile: true, unchanged: true })));
        continue;
      }
      const section = document.getElementById(`file-${i}`);
      if (isCollapsed(state.files[i])) continue;
      const usable = c.startLine != null && !c.outdated && !(state.since && c.side === 'old');
      const row = usable && findRow(section, c.side, c.endLine);
      if (row) insertAfterRow(row, threadRow(commentHtml(c)));
      else $('.file-threads', section).append(fragment(commentHtml(c, { outside: c.startLine != null && !c.outdated })));
    }
  }

  // ---------- drafts ----------

  function draftLabel(d) {
    switch (d.kind) {
      case 'line': {
        const r = d.start === d.end ? `line ${d.start}` : `lines ${d.start}–${d.end}`;
        return `Comment on ${r}${d.side === 'old' ? ' (old)' : ''}. Shift-click another line number to extend the range.`;
      }
      case 'file': return `Comment on ${esc(state.files[d.fileIdx].path)}`;
      case 'general': return 'General comment about the whole change';
      case 'edit': return `Edit comment #${esc(d.id)}`;
      case 'reply': return `Reply to #${esc(d.id)}`;
      default: return '';
    }
  }

  function draftHtml(d) {
    const submit = d.kind === 'edit' ? 'Save' : d.kind === 'reply' ? 'Reply' : 'Add comment';
    const canSuggest = (d.kind === 'line' && d.side === 'new') || (d.kind === 'edit' && commentByKey(d.id)?.side === 'new' && commentByKey(d.id)?.startLine != null);
    return `<div class="draft">
      <div class="draft-label">${draftLabel(d)}${SET && d.kind === 'general' ? ` in <select class="draft-repo" aria-label="Repository">${state.repos.map((r) => `<option value="${esc(r.id)}"${r.id === (d.repoId || state.repos[0]?.id) ? ' selected' : ''}>${esc(r.name)}</option>`).join('')}</select>` : ''}</div>
      <textarea rows="4" placeholder="What should Claude change here? Markdown \`code\` and code fences are fine.">${esc(d.text)}</textarea>
      <div class="draft-actions">
        ${canSuggest ? `<button class="ghost sm" data-act="suggest" title="Insert the selected lines as an editable suggestion">± Suggest change</button>` : ''}
        <span class="hint">Press ${MOD}+Enter to save or Esc to cancel.</span>
        <span class="grow"></span>
        <button class="ghost" data-act="draft-cancel">Cancel</button>
        <button class="primary" data-act="draft-save">${submit}</button>
      </div>
    </div>`;
  }

  function clearDraftDom() {
    document.querySelectorAll('.draft-row, #main .draft').forEach((el) => el.remove());
    document.querySelectorAll('tr.line.selected').forEach((el) => el.classList.remove('selected'));
    document.querySelectorAll('.comment.is-editing').forEach((el) => el.classList.remove('is-editing'));
  }

  function mountDraft() {
    const d = state.draft;
    if (!d) return;
    let mounted = null;
    const section = d.fileIdx != null ? document.getElementById(`file-${d.fileIdx}`) : null;

    if (d.kind === 'line' && section) {
      const row = findRow(section, d.side, d.end);
      if (row) {
        const attr = d.side === 'old' ? 'o' : 'n';
        section.querySelectorAll(`tr.line[data-${attr}]`).forEach((r) => {
          const v = Number(r.dataset[attr]);
          if (v >= d.start && v <= d.end) r.classList.add('selected');
        });
        mounted = threadRow(draftHtml(d), 'draft-row');
        insertAfterRow(row, mounted);
      }
    }
    if (!mounted && (d.kind === 'file' || d.kind === 'line') && section) {
      mounted = fragment(draftHtml(d));
      $('.file-threads', section)?.append(mounted);
    }
    if (d.kind === 'general') {
      mounted = fragment(draftHtml(d));
      $('#general-threads')?.append(mounted);
    }
    if (d.kind === 'edit' || d.kind === 'reply') {
      const el = document.querySelector(`.comment[data-id="${CSS.escape(d.id)}"]`);
      if (el) {
        if (d.kind === 'edit') el.classList.add('is-editing');
        mounted = fragment(draftHtml(d));
        $('.c-draft-slot', el).append(mounted);
      }
    }
    if (!mounted) {
      state.draft = null;
      if (d.text.trim()) {
        navigator.clipboard?.writeText(d.text).catch(() => {});
        toast('The place this draft belonged to is gone. Your text is on the clipboard.');
      }
      return;
    }
    const ta = $('textarea', mounted);
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
    if (!isInView(mounted)) mounted.scrollIntoView({ block: 'nearest' });
  }

  function isInView(el) {
    const r = el.getBoundingClientRect();
    return r.top >= 60 && r.bottom <= window.innerHeight;
  }

  function openDraft(next, { keepText = false } = {}) {
    const cur = state.draft;
    if (!keepText && cur?.text.trim() && !confirm('Discard the comment you are writing?')) return;
    state.draft = { ...next, text: keepText && cur ? cur.text : next.text || '' };
    const f = next.fileIdx != null ? state.files[next.fileIdx] : null;
    if ((f && isCollapsed(f)) || next.kind === 'general') {
      if (f) {
        state.collapsed.delete(fkey(f));
        state.expanded.add(fkey(f));
      }
      render();
    } else {
      clearDraftDom();
      mountDraft();
    }
  }

  function cancelDraft() {
    if (!state.draft) return;
    if (state.draft.text.trim() && !confirm('Discard the comment you are writing?')) return;
    const wasGeneral = state.draft.kind === 'general';
    state.draft = null;
    if (wasGeneral) render();
    else clearDraftDom();
  }

  function insertSuggestion() {
    const d = state.draft;
    const ta = $('#main .draft textarea');
    if (!d || !ta) return;
    let f;
    let start;
    let end;
    if (d.kind === 'edit') {
      const c = commentByKey(d.id);
      f = state.files[fileIndexOf(c)];
      start = c.startLine;
      end = c.endLine;
    } else {
      f = state.files[d.fileIdx];
      start = d.start;
      end = d.end;
    }
    const lines = [];
    for (let n = start; n <= end; n++) lines.push(f ? newLineText(f, n) : '');
    const block = `\`\`\`suggestion\n${lines.join('\n')}\n\`\`\``;
    const before = ta.value.slice(0, ta.selectionStart);
    const after = ta.value.slice(ta.selectionEnd);
    const prefix = before && !before.endsWith('\n') ? '\n' : '';
    ta.value = `${before}${prefix}${block}\n${after}`;
    d.text = ta.value;
    const caret = before.length + prefix.length + '```suggestion\n'.length;
    ta.focus();
    ta.setSelectionRange(caret, caret + lines.join('\n').length);
  }

  async function saveDraft() {
    const d = state.draft;
    if (!d) return;
    const text = d.text.trim();
    if (!text) return toast('Write a comment first.');
    try {
      if (d.kind === 'edit' || d.kind === 'reply') {
        const c = commentByKey(d.id);
        const updated = await repoApi(c.repoId, 'PATCH', `/api/comments/${c.id}`, d.kind === 'edit' ? { body: text } : { reply: text });
        replaceComment(c, updated);
      } else {
        const f = d.fileIdx != null ? state.files[d.fileIdx] : null;
        const payload = { body: text };
        if (f) {
          payload.file = f.path;
          if (f.oldPath) payload.oldFile = f.oldPath;
        }
        if (d.kind === 'line') Object.assign(payload, { side: d.side, startLine: d.start, endLine: d.end });
        const repoId = f ? f.repoId : (SET ? d.repoId || state.repos[0]?.id : undefined);
        const created = await repoApi(repoId, 'POST', '/api/comments', payload);
        state.comments.push(repoId ? { ...created, repoId } : created);
      }
      state.draft = null;
      render();
      await syncFingerprint();
    } catch (err) {
      toast(err.message);
    }
  }

  function replaceComment(old, updated) {
    const i = state.comments.indexOf(old);
    if (i !== -1) state.comments[i] = old.repoId ? { ...updated, repoId: old.repoId } : updated;
  }

  // ---------- actions ----------

  function onLineClick(row, fileIdx, shift) {
    const o = row.dataset.o ? Number(row.dataset.o) : null;
    const n = row.dataset.n ? Number(row.dataset.n) : null;
    const d = state.draft;
    if (shift && d?.kind === 'line' && d.fileIdx === fileIdx) {
      const num = d.side === 'old' ? o : n;
      if (num != null) {
        openDraft({ ...d, start: Math.min(d.anchor, num), end: Math.max(d.anchor, num) }, { keepText: true });
        return;
      }
    }
    const side = row.classList.contains('del') ? 'old' : 'new';
    if (side === 'old' && state.since) {
      toast('Switch to All changes to comment on removed lines.');
      return;
    }
    const num = side === 'old' ? o : n;
    openDraft({ kind: 'line', fileIdx, side, start: num, end: num, anchor: num });
  }

  function expand(fileIdx, from, to) {
    const f = state.files[fileIdx];
    const set = state.reveal.get(fkey(f)) || new Set();
    for (let n = from; n <= to; n++) set.add(n);
    state.reveal.set(fkey(f), set);
    const y = window.scrollY;
    render();
    window.scrollTo(0, y);
  }

  function toggleFile(i) {
    const f = state.files[i];
    if (isCollapsed(f)) {
      state.collapsed.delete(fkey(f));
      state.expanded.add(fkey(f));
    } else {
      if (state.draft?.fileIdx === i) {
        if (state.draft.text.trim() && !confirm('Discard the comment you are writing?')) return;
        state.draft = null;
      }
      state.collapsed.add(fkey(f));
      state.expanded.delete(fkey(f));
    }
    render();
  }

  async function setViewed(i, viewed) {
    const f = state.files[i];
    try {
      await repoApi(f.repoId, 'POST', '/api/viewed', { path: f.path, viewed, hash: f.hash });
      const map = SET ? (state.viewed[f.repoId] ||= {}) : state.viewed;
      if (viewed) {
        map[f.path] = f.hash;
        state.expanded.delete(fkey(f));
      } else {
        delete map[f.path];
      }
      render();
      if (viewed) document.getElementById(`file-${i}`)?.scrollIntoView({ block: 'start' });
      await syncFingerprint();
    } catch (err) {
      toast(err.message);
    }
  }

  async function commentAction(act, key) {
    const c = commentByKey(key);
    if (!c) return;
    try {
      if (act === 'delete') {
        if (!confirm(`Delete comment #${c.id}? This can't be undone.`)) return;
        await repoApi(c.repoId, 'DELETE', `/api/comments/${c.id}`);
        state.comments = state.comments.filter((x) => x !== c);
      } else {
        replaceComment(c, await repoApi(c.repoId, 'PATCH', `/api/comments/${c.id}`, { status: act === 'resolve' ? 'resolved' : 'open' }));
      }
      if (state.draft?.id === key) state.draft = null;
      render();
      await syncFingerprint();
    } catch (err) {
      toast(err.message);
    }
  }

  function currentFileIndex() {
    let idx = -1;
    for (const s of document.querySelectorAll('section.file')) {
      if (s.getBoundingClientRect().top <= 80) idx = Number(s.dataset.i);
    }
    return idx;
  }

  function orderedOpenComments() {
    const where = (c) => {
      if (!c.file) return [0, 0, 0];
      const i = fileIndexOf(c);
      if (i === -1) return [1, 0, 0];
      return [2, i, c.startLine ?? 0];
    };
    return openComments()
      .map((c) => ({ c, w: where(c) }))
      .sort((a, b) => a.w[0] - b.w[0] || a.w[1] - b.w[1] || a.w[2] - b.w[2] || a.c.createdAt.localeCompare(b.c.createdAt))
      .map((x) => x.c);
  }

  const commentEl = (c) => document.querySelector(`.comment[data-id="${CSS.escape(ckey(c))}"]`);

  function commentTop(c) {
    const el = commentEl(c);
    if (el) return el.getBoundingClientRect().top;
    const i = fileIndexOf(c);
    const section = i === -1 ? null : document.getElementById(`file-${i}`);
    return section ? section.getBoundingClientRect().top : null;
  }

  function renderCommentNav() {
    const list = orderedOpenComments();
    $('#comment-nav').hidden = !list.length;
    if (!list.length) return;
    const at = state.navKey ? list.findIndex((c) => ckey(c) === state.navKey) : -1;
    $('#comment-nav-label').textContent = at === -1 ? `${list.length} open` : `${at + 1} of ${list.length} open`;
  }

  function jumpToComment(dir) {
    const list = orderedOpenComments();
    if (!list.length) return toast('There are no open comments.');
    let target = null;
    const cur = state.navKey ? list.findIndex((c) => ckey(c) === state.navKey) : -1;
    const curEl = cur === -1 ? null : commentEl(list[cur]);
    const curRect = curEl?.getBoundingClientRect();
    if (curRect && curRect.bottom > 60 && curRect.top < window.innerHeight) {
      target = list[(cur + dir + list.length) % list.length];
    } else {
      const middle = window.innerHeight / 2;
      if (dir > 0) target = list.find((c) => (commentTop(c) ?? -Infinity) > middle + 5) || list[0];
      else target = [...list].reverse().find((c) => (commentTop(c) ?? Infinity) < middle - 5) || list[list.length - 1];
    }
    state.navKey = ckey(target);
    const i = fileIndexOf(target);
    if (i !== -1 && isCollapsed(state.files[i])) {
      state.collapsed.delete(fkey(state.files[i]));
      state.expanded.add(fkey(state.files[i]));
      render();
    } else {
      renderCommentNav();
    }
    const el = commentEl(target);
    if (!el) return undefined;
    el.scrollIntoView({ block: 'center' });
    document.querySelectorAll('.comment.is-flash').forEach((x) => x.classList.remove('is-flash'));
    void el.offsetWidth;
    el.classList.add('is-flash');
    return undefined;
  }

  function gotoFile(delta) {
    if (!state.files.length) return;
    const next = Math.min(state.files.length - 1, Math.max(0, currentFileIndex() + delta));
    document.getElementById(`file-${next}`)?.scrollIntoView({ block: 'start' });
  }

  async function setView(since) {
    if (state.draft?.text.trim() && !confirm('Discard the comment you are writing?')) {
      renderHeader();
      return;
    }
    state.draft = null;
    state.since = since;
    state.reveal.clear();
    window.scrollTo(0, 0);
    await load();
  }

  // ---------- compare picker ----------

  async function openCompare() {
    const pop = $('#compare-pop');
    if (!pop.hidden) {
      pop.hidden = true;
      return;
    }
    const { compare } = state.repo;
    try {
      const { branches, commits } = await api('GET', '/api/refs');
      $('#cmp-branches').innerHTML = branches.map((b) => `<option value="${esc(b)}"></option>`).join('');
      const defaultBranch = branches.find((b) => b === 'main') || branches.find((b) => b === 'master') || branches.find((b) => b === 'origin/main') || branches[0] || '';
      $('#cmp-branch').value = compare.mode === 'branch' ? compare.ref : defaultBranch;
      $('#cmp-commit').innerHTML = commits.length
        ? commits.map((c) => `<option value="${c.sha}">${esc(c.short)} ${esc(c.subject.slice(0, 70))} · ${esc(c.when)}</option>`).join('')
        : '<option value="">No commits yet</option>';
      if (compare.mode === 'commit') {
        const sel = $('#cmp-commit');
        if (![...sel.options].some((o) => o.value === state.repo.target)) {
          sel.insertAdjacentHTML('afterbegin', `<option value="${esc(state.repo.target)}">${esc(state.repo.label)}</option>`);
        }
        sel.value = state.repo.target;
      }
    } catch (err) {
      toast(err.message);
    }
    document.querySelector(`input[name="cmp"][value="${compare.mode}"]`).checked = true;
    const btn = $('#btn-compare').getBoundingClientRect();
    pop.style.setProperty('left', `${Math.max(8, btn.left)}px`);
    pop.hidden = false;
  }

  async function applyCompare() {
    const mode = document.querySelector('input[name="cmp"]:checked')?.value || 'worktree';
    const ref = mode === 'branch' ? $('#cmp-branch').value.trim() : mode === 'commit' ? $('#cmp-commit').value : null;
    if (mode !== 'worktree' && !ref) return toast(mode === 'branch' ? 'Type the branch to compare against.' : 'Pick a commit.');
    try {
      await api('POST', '/api/compare', { mode, ref });
      $('#compare-pop').hidden = true;
      state.since = null;
      state.reveal.clear();
      state.collapsed.clear();
      state.expanded.clear();
      state.draft = null;
      state.repo = null;
      window.scrollTo(0, 0);
      await load();
    } catch (err) {
      toast(err.message);
    }
  }

  // ---------- unchanged files ----------

  async function loadPinFiles() {
    const repoId = SET ? $('#pin-repo').value : null;
    try {
      const { files } = await repoApi(repoId, 'GET', '/api/files');
      $('#pin-files').innerHTML = files.map((p) => `<option value="${esc(p)}"></option>`).join('');
    } catch (err) {
      toast(err.message);
    }
  }

  async function openPinPicker() {
    const pop = $('#pin-pop');
    $('#pin-repo').hidden = !SET;
    if (SET) $('#pin-repo').innerHTML = state.repos.map((r) => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('');
    $('#pin-path').value = '';
    pop.hidden = false;
    $('#pin-path').focus();
    await loadPinFiles();
  }

  async function applyPin() {
    const file = $('#pin-path').value.trim();
    if (!file) return toast('Type the path of a file in the repository.');
    const repoId = SET ? $('#pin-repo').value : null;
    try {
      await repoApi(repoId, 'POST', '/api/pinned', { path: file, pinned: true });
      $('#pin-pop').hidden = true;
      await load();
      const i = state.files.findIndex((f) => f.path === file && (f.repoId || null) === repoId);
      if (i !== -1) document.getElementById(`file-${i}`)?.scrollIntoView({ block: 'start' });
      else toast(`${file} has changes, so it's already in the diff.`);
    } catch (err) {
      toast(err.message);
    }
    return undefined;
  }

  async function unpin(fileIdx) {
    const f = state.files[fileIdx];
    try {
      await repoApi(f.repoId, 'POST', '/api/pinned', { path: f.path, pinned: false });
      await load();
    } catch (err) {
      toast(err.message);
    }
  }

  // ---------- menu actions ----------

  function openTab() {
    const tab = window.open('', '_blank');
    if (tab) tab.document.title = 'Opening sketch…';
    return tab;
  }

  function showIn(tab, url) {
    if (tab) tab.location.href = url;
    else toast('Your browser blocked the new tab. Open the sketch from its card.', 5000);
  }

  async function sketchForComment(key) {
    const c = commentByKey(key);
    if (!c) return;
    const tab = openTab();
    try {
      const { url } = await repoApi(c.repoId, 'POST', `/api/comments/${c.id}/sketch`, {});
      showIn(tab, url);
      await load();
    } catch (err) {
      if (tab) tab.close();
      toast(err.message, 5000);
    }
  }

  async function unlinkSketch(key) {
    const c = commentByKey(key);
    if (!c) return;
    try {
      replaceComment(c, await repoApi(c.repoId, 'DELETE', `/api/comments/${c.id}/sketch`));
      render();
      toast('Removed the sketch from this comment. It is still in imagination.');
    } catch (err) {
      toast(err.message);
    }
  }

  async function detachSketch(id) {
    try {
      state.sketches = (await api('DELETE', `/api/sketches/${id}`)).sketches;
      render();
      toast('Removed the sketch from this review. It is still in imagination.');
    } catch (err) {
      toast(err.message);
    }
  }

  async function openSketchPicker() {
    const pop = $('#sketch-pop');
    $('#sketch-title').value = '';
    $('#sketch-existing').innerHTML = '<option value="">Loading sketches…</option>';
    pop.hidden = false;
    $('#sketch-title').focus();
    try {
      const { sketches } = await api('GET', '/api/sketches');
      const attached = new Set(state.sketches.map((sk) => sk.id));
      const options = sketches.filter((sk) => !attached.has(sk.id));
      $('#sketch-existing').innerHTML = options.length
        ? options.map((sk) => `<option value="${esc(sk.id)}">${esc(sk.title)} · ${sk.head ? `v${sk.head}` : 'not saved yet'}</option>`).join('')
        : '<option value="">No other sketches yet</option>';
    } catch (err) {
      $('#sketch-existing').innerHTML = `<option value="">${esc(err.message)}</option>`;
    }
  }

  async function applySketch() {
    const existing = document.querySelector('input[name="sketch-src"]:checked').value === 'existing';
    const body = existing ? { id: $('#sketch-existing').value } : { title: $('#sketch-title').value.trim() };
    if (existing && !body.id) return toast('Pick a sketch first.');
    const tab = existing ? null : openTab();
    try {
      const res = await api('POST', '/api/sketches', body);
      $('#sketch-pop').hidden = true;
      if (!existing) showIn(tab, res.url);
      else toast(`Attached "${res.sketch.title}".`);
      await load();
    } catch (err) {
      if (tab) tab.close();
      toast(err.message, 5000);
    }
    return undefined;
  }

  async function menuAction(action) {
    $('#menu').hidden = true;
    $('#btn-menu').setAttribute('aria-expanded', 'false');
    try {
      switch (action) {
        case 'general':
          openDraft({ kind: 'general' });
          break;
        case 'pin':
          await openPinPicker();
          break;
        case 'sketch':
          await openSketchPicker();
          break;
        case 'copy':
          await navigator.clipboard.writeText(SET
            ? `These review comments cover several repositories:\n${state.repos.map((r) => `- ${r.name}: ${r.root}`).join('\n')}\n\nFor each repository, run \`redline list -C <path>\` and address every open review comment it prints. After handling a comment, run \`redline resolve -C <path> <id>\`. If you disagree or need more information, run \`redline reply -C <path> <id> "<your note>"\` instead and leave the comment open.`
            : CLAUDE_PROMPT);
          toast('Prompt copied. Paste it into Claude Code in this repository.');
          break;
        case 'copy-review':
          await navigator.clipboard.writeText(SET
            ? `${REVIEW_PROMPT.replace(/`redline (diff|list|comment)/g, '`redline $1 -C <path>')}\n\nThe changes span these repositories:\n${state.repos.map((r) => `- ${r.name}: ${r.root}`).join('\n')}`
            : REVIEW_PROMPT);
          toast('Review prompt copied. Paste it into Claude Code in this repository.');
          break;
        case 'claude-review':
          setClaudeTask('audit');
          openClaudePanel();
          break;
        case 'round': {
          if (state.repo.target) return toast('Review rounds only work when reviewing the working tree.');
          const r = await api('POST', '/api/rounds', { label: 'Manual' });
          state.rounds.push(r);
          renderHeader();
          toast(`Started round ${r.n}. Later, pick "Since round ${r.n}" next to the comparison to see only newer changes.`, 5000);
          break;
        }
        case 'clear': {
          if (!state.comments.some((c) => c.status === 'resolved')) return toast('There are no resolved comments.');
          if (!confirm('Archive resolved comments to your review history and remove them from this review?')) return;
          const { removed } = await api('POST', '/api/clear-resolved');
          state.comments = state.comments.filter((c) => c.status !== 'resolved');
          render();
          toast(`Archived ${removed} resolved comment${removed === 1 ? '' : 's'}.`);
          await syncFingerprint();
          break;
        }
        case 'finish': {
          const open = openComments().length;
          const msg = `Finish this review? All ${state.comments.length} comments${open ? ` (${open} still open)` : ''} go to your review history, and viewed marks and review rounds are cleared.`;
          if (!confirm(msg)) return;
          const { archived } = await api('POST', '/api/finish');
          state.since = null;
          await load();
          toast(`Archived ${archived} comment${archived === 1 ? '' : 's'}. Open Review history in the ⋯ menu to see them.`, 4000);
          break;
        }
        case 'reload':
          await load();
          break;
        default:
          break;
      }
    } catch (err) {
      toast(err.message);
    }
  }

  // ---------- Claude ----------

  let claudeTimer = null;

  const seenPermissions = new Set();

  function renderClaudeButton() {
    const btn = $('#btn-claude');
    const running = state.claude?.status === 'running' && ['review', 'audit', 'sketch'].includes(state.claude.kind);
    const waiting = running && state.claude.pending?.length > 0;
    btn.classList.toggle('is-running', running && !waiting);
    btn.classList.toggle('is-waiting', waiting);
    btn.textContent = waiting ? 'Claude needs your approval' : running ? ({ audit: 'Claude is reviewing…', sketch: 'Claude is building…' }[state.claude.kind] || 'Claude is working…') : 'Send to Claude';
    const base = document.title.replace(/^\(!\) /, '');
    document.title = waiting ? `(!) ${base}` : base;
  }

  function renderPermissions() {
    const pending = state.claude?.status === 'running' ? state.claude.pending || [] : [];
    const signature = pending.map((p) => p.id).join(',');
    if ($('#claude-perms').dataset.signature === signature) return;
    $('#claude-perms').dataset.signature = signature;
    $('#claude-perms').innerHTML = pending.map((p) => `<div class="perm" data-perm="${esc(p.id)}">
        <div class="perm-title">${esc(p.title)}</div>
        <code class="perm-detail">${esc(p.detail)}</code>
        <div class="perm-actions">
          <button class="primary sm" data-perm-decision="allow">Allow once</button>
          ${p.ruleLabel ? `<button class="ghost sm" data-perm-decision="allow-run">${esc(p.ruleLabel)}</button>` : ''}
          <span class="grow"></span>
          <button class="ghost sm danger" data-perm-decision="deny">Deny</button>
        </div>
      </div>`).join('');
    const fresh = pending.filter((p) => !seenPermissions.has(p.id));
    fresh.forEach((p) => seenPermissions.add(p.id));
    if (fresh.length) {
      if ($('#claude-panel').hidden) openClaudePanel();
      toast('Claude is waiting for your approval in the Claude panel.', 5000);
    }
  }

  async function decidePermission(id, decision) {
    try {
      state.claude = await api('POST', '/api/claude/permission', { id, decision });
      renderClaudeButton();
      renderClaudePanel();
    } catch (err) {
      toast(err.message);
    }
  }

  function renderClaudePanel() {
    const c = state.claude || { status: 'idle', log: [] };
    const running = c.status === 'running';
    $('#claude-form').hidden = running;
    renderPermissions();
    $('#claude-status').textContent = { idle: '', running: c.kind === 'audit' ? 'Reviewing…' : 'Working…', done: 'Finished', failed: 'Failed' }[c.status] || '';
    $('#claude-status').className = `claude-status st-${c.status}`;
    const ready = { audit: changedFiles().length, sketch: state.sketches.length }[claudeTask()] ?? openComments().length;
    $('#claude-hint').textContent = claudeHint();
    $('#claude-start').disabled = !ready || running;
    const log = $('#claude-log');
    const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
    log.innerHTML = ['review', 'audit', 'sketch'].includes(c.kind) || running ? claudeLogHtml(c.log || []) : '';
    if (atBottom) log.scrollTop = log.scrollHeight;
    const actions = [];
    if (running) actions.push('<button class="ghost" data-claude="stop">Stop Claude</button>');
    if (!running && (c.kind === 'review' || c.kind === 'sketch') && c.status !== 'idle' && state.lastRound && !state.repo.target) {
      actions.push(`<button class="primary" data-claude="show-changes">Show what Claude changed</button>`);
    }
    if (!running && c.costUsd != null) actions.push(`<span class="hint">Cost: $${c.costUsd.toFixed(2)}</span>`);
    $('#claude-actions').innerHTML = actions.join('');
  }

  function claudeHint() {
    if (claudeTask() === 'sketch') {
      const n = state.sketches.length;
      return n ? `Claude will build what ${n === 1 ? 'the attached sketch shows' : `the ${n} attached sketches show`}, and handle open comments too.` : 'Attach a sketch first: open the ⋯ menu and click Attach a sketch.';
    }
    if (claudeTask() === 'audit') {
      const n = changedFiles().length;
      return n ? `Claude will review ${n} changed file${n === 1 ? '' : 's'}.` : 'There are no changes to review.';
    }
    const open = openComments();
    if (!open.length) return 'Add a comment first.';
    const flagged = open.filter(isAgent).length;
    return `${open.length} open comment${open.length === 1 ? '' : 's'}${flagged ? ` (${flagged} flagged by Claude)` : ''} will be sent.`;
  }

  function openClaudePanel() {
    if (!taskPicked) setClaudeTask(openComments().some((c) => !isAgent(c)) ? 'review' : 'audit');
    $('#claude-panel').hidden = false;
    document.body.classList.add('has-drawer');
    renderClaudePanel();
    if (state.claude?.status !== 'running') $('#claude-instructions').focus();
  }

  function closeClaudePanel() {
    $('#claude-panel').hidden = true;
    document.body.classList.remove('has-drawer');
  }

  const MODE_KEY = 'redline.claudeMode';
  const MODE_HELP = {
    acceptEdits: 'Claude edits files and resolves or replies to each comment. For anything else, such as running a command or reading another repository, it asks you here first. To allow something in every run, add it to <code>claude.allowedTools</code> in <code>~/.config/redline/config.json</code>.',
    auto: 'Claude edits files and resolves or replies to each comment. Claude Code\'s auto mode lets it run commands and read other files without asking you, and blocks actions that look risky or go beyond what your comments ask for.',
  };
  const AUDIT_HELP = {
    acceptEdits: 'Claude reads the changes and flags bugs, risks and questions as comments marked <b>Claude</b>. It can\'t edit files. For anything beyond reading the repository, such as running a command, it asks you here first. Reply to a flag, resolve it to dismiss it, or leave it open and send it back to Claude to fix.',
    auto: 'Claude reads the changes and flags bugs, risks and questions as comments marked <b>Claude</b>. It can\'t edit files, but auto mode lets it run read-only commands such as your tests without asking you. Reply to a flag, resolve it to dismiss it, or leave it open and send it back to Claude to fix.',
  };
  const SKETCH_HELP = {
    acceptEdits: 'Claude reads each attached sketch and its comments in imagination, builds it in this repository, and replies on the sketch when something is unclear. For anything beyond editing files here, it asks you first.',
    auto: 'Claude reads each attached sketch and its comments in imagination, builds it in this repository, and replies on the sketch when something is unclear. Claude Code\'s auto mode lets it run commands without asking you, and blocks actions that look risky.',
  };
  const TASK_PLACEHOLDER = {
    sketch: 'Extra instructions (optional), e.g. Put the new page under the settings section.',
    review: 'Extra instructions (optional), e.g. Run the specs for anything you touch.',
    audit: 'What to focus on (optional), e.g. Check the migration and the error handling.',
  };
  let taskPicked = false;

  function claudeMode() {
    return $('#claude-mode input:checked')?.value || 'acceptEdits';
  }

  function claudeTask() {
    return $('#claude-task input:checked')?.value || 'review';
  }

  function renderClaudeHelp() {
    const task = claudeTask();
    $('#claude-mode-help').innerHTML = ({ audit: AUDIT_HELP, sketch: SKETCH_HELP }[task] || MODE_HELP)[claudeMode()];
    $('#claude-instructions').placeholder = TASK_PLACEHOLDER[task];
    $('#claude-start').textContent = { audit: 'Start review', sketch: 'Start building' }[task] || 'Start';
  }

  function setClaudeTask(task) {
    taskPicked = true;
    $(`#claude-task input[value="${task}"]`).checked = true;
    renderClaudeHelp();
    if (!$('#claude-panel').hidden) renderClaudePanel();
  }

  function initClaudeMode() {
    let saved = null;
    try {
      saved = localStorage.getItem(MODE_KEY);
    } catch {
      saved = null;
    }
    const mode = MODE_HELP[saved] ? saved : (FEATURES.has('auto-mode') ? 'auto' : 'acceptEdits');
    $(`#claude-mode input[value="${mode}"]`).checked = true;
    renderClaudeHelp();
    $('#claude-task').addEventListener('change', () => setClaudeTask(claudeTask()));
    $('#claude-mode').addEventListener('change', () => {
      renderClaudeHelp();
      try {
        localStorage.setItem(MODE_KEY, claudeMode());
      } catch {
        // per-browser convenience only
      }
    });
  }

  async function startClaude() {
    try {
      const snap = await api('POST', '/api/claude/start', { kind: claudeTask(), instructions: $('#claude-instructions').value, permissionMode: claudeMode() });
      state.claude = snap;
      if (snap.round) {
        state.lastRound = snap.round.n;
        state.rounds.push(snap.round);
      }
      renderHeader();
      renderClaudePanel();
      watchClaude();
    } catch (err) {
      toast(err.message);
    }
  }

  function watchClaude() {
    clearTimeout(claudeTimer);
    claudeTimer = setTimeout(async () => {
      try {
        const prev = state.claude?.status;
        state.claude = await api('GET', '/api/claude');
        renderClaudeButton();
        renderClaudePanel();
        if (state.claude.status === 'running') {
          watchClaude();
        } else if (prev === 'running') {
          const done = state.claude.status === 'done';
          if (state.claude.kind === 'sketch') toast(done ? 'Claude finished building. Click Show what Claude changed in the Claude panel to review its edits.' : 'Claude stopped before finishing.', 5000);
          else if (state.claude.kind === 'audit') toast(done ? 'Claude finished its review. Press N to step through its comments.' : 'Claude stopped before finishing its review.', 5000);
          else toast(done ? 'Claude finished. Click Show what Claude changed in the Claude panel to review its edits.' : 'Claude stopped before finishing.', 5000);
          if (!state.draft) await load();
        }
      } catch {
        watchClaude();
      }
    }, CLAUDE_POLL_MS);
  }

  // ---------- events ----------

  document.addEventListener('click', (e) => {
    if (!e.target.closest('#compare-pop, #btn-compare')) $('#compare-pop').hidden = true;
    if (!e.target.closest('#pin-pop, [data-menu="pin"]')) $('#pin-pop').hidden = true;
    if (!e.target.closest('#sketch-pop, [data-menu="sketch"]')) $('#sketch-pop').hidden = true;
    if (!e.target.closest('.menu-wrap')) $('#menu').hidden = true;

    const menuItem = e.target.closest('[data-menu]');
    if (menuItem && !['history', 'help'].includes(menuItem.dataset.menu)) return menuAction(menuItem.dataset.menu);
    const permBtn = e.target.closest('[data-perm-decision]');
    if (permBtn) {
      permBtn.disabled = true;
      return decidePermission(permBtn.closest('[data-perm]').dataset.perm, permBtn.dataset.permDecision);
    }
    const claudeBtn = e.target.closest('[data-claude]');
    if (claudeBtn) {
      if (claudeBtn.dataset.claude === 'stop') api('POST', '/api/claude/stop').catch((err) => toast(err.message));
      if (claudeBtn.dataset.claude === 'show-changes') setView(state.lastRound);
      return undefined;
    }

    const t = e.target.closest('[data-act]');
    if (!t) return undefined;
    const section = t.closest('section.file');
    const fileIdx = section ? Number(section.dataset.i) : null;
    const id = t.closest('.comment')?.dataset.id;
    switch (t.dataset.act) {
      case 'toggle': return toggleFile(fileIdx);
      case 'line': return onLineClick(t.closest('tr.line'), fileIdx, e.shiftKey);
      case 'expand': return expand(fileIdx, Number(t.dataset.from), Number(t.dataset.to));
      case 'file-comment': return openDraft({ kind: 'file', fileIdx });
      case 'unpin': return unpin(fileIdx);
      case 'reply': return openDraft({ kind: 'reply', id });
      case 'edit': return openDraft({ kind: 'edit', id, text: commentByKey(id).body });
      case 'resolve':
      case 'reopen':
      case 'delete':
        return commentAction(t.dataset.act, id);
      case 'sketch': return sketchForComment(id);
      case 'unlink-sketch': return unlinkSketch(id);
      case 'detach-sketch': return detachSketch(t.closest('[data-sketch]').dataset.sketch);
      case 'suggest': return insertSuggestion();
      case 'draft-cancel': return cancelDraft();
      case 'draft-save': return saveDraft();
      case 'view-all': return setView(null);
      case 'next-comment': return jumpToComment(1);
      case 'prev-comment': return jumpToComment(-1);
      case 'goto':
        e.preventDefault();
        return document.getElementById(`file-${t.dataset.i}`)?.scrollIntoView({ block: 'start' });
      default:
        return undefined;
    }
  });

  document.addEventListener('change', (e) => {
    if (e.target.matches('[data-viewed]')) setViewed(Number(e.target.closest('section.file').dataset.i), e.target.checked);
    if (e.target.id === 'view-select') setView(e.target.value ? Number(e.target.value) : null);
    if (e.target.id === 'cmp-commit') document.querySelector('input[name="cmp"][value="commit"]').checked = true;
    if (e.target.matches('.draft-repo') && state.draft) state.draft.repoId = e.target.value;
  });

  document.addEventListener('input', (e) => {
    if (e.target.matches('#main .draft textarea') && state.draft) state.draft.text = e.target.value;
    if (e.target.id === 'cmp-branch') document.querySelector('input[name="cmp"][value="branch"]').checked = true;
    if (e.target.id === 'filter') {
      state.filter = e.target.value;
      renderSidebar();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.target.matches('#main .draft textarea')) {
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelDraft();
      } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        saveDraft();
      }
      return;
    }
    if (e.target.id === 'claude-instructions' && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      startClaude();
      return;
    }
    if (e.key === 'Escape') {
      if (!$('#compare-pop').hidden) return void ($('#compare-pop').hidden = true);
      if (!$('#pin-pop').hidden) return void ($('#pin-pop').hidden = true);
      if (!$('#menu').hidden) return void ($('#menu').hidden = true);
      if (!$('#claude-panel').hidden) return closeClaudePanel();
    }
    if (e.target.matches('input, textarea, select')) {
      if (e.key === 'Escape') e.target.blur();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'j') gotoFile(1);
    else if (e.key === 'k') gotoFile(-1);
    else if (e.key === 'n') jumpToComment(1);
    else if (e.key === 'p') jumpToComment(-1);
    else if (e.key === 'Escape') {
      if (!$('#claude-panel').hidden) closeClaudePanel();
      else cancelDraft();
    }
  });

  $('#btn-banner-reload').addEventListener('click', () => load());
  $('#btn-compare').addEventListener('click', openCompare);
  $('#cmp-apply').addEventListener('click', applyCompare);
  $('#cmp-cancel').addEventListener('click', () => { $('#compare-pop').hidden = true; });
  $('#pin-cancel').addEventListener('click', () => { $('#pin-pop').hidden = true; });
  $('#sketch-cancel').addEventListener('click', () => { $('#sketch-pop').hidden = true; });
  $('#sketch-apply').addEventListener('click', applySketch);
  $('#sketch-title').addEventListener('focus', () => { document.querySelector('input[name="sketch-src"][value="new"]').checked = true; });
  $('#sketch-existing').addEventListener('focus', () => { document.querySelector('input[name="sketch-src"][value="existing"]').checked = true; });
  $('#sketch-title').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      applySketch();
    }
  });
  if (!SKETCHES) document.querySelectorAll('[data-feature="sketches"]').forEach((el) => { el.hidden = true; });
  $('#pin-apply').addEventListener('click', applyPin);
  $('#pin-repo').addEventListener('change', loadPinFiles);
  $('#pin-path').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      applyPin();
    }
  });
  $('#btn-menu').addEventListener('click', () => {
    const menu = $('#menu');
    menu.hidden = !menu.hidden;
    $('#btn-menu').setAttribute('aria-expanded', String(!menu.hidden));
  });
  $('#btn-claude').addEventListener('click', () => ($('#claude-panel').hidden ? openClaudePanel() : closeClaudePanel()));
  $('#claude-close').addEventListener('click', closeClaudePanel);
  $('#claude-start').addEventListener('click', startClaude);
  initClaudeMode();

  // ---------- loading & live updates ----------

  async function syncFingerprint() {
    state.fp = await api('GET', '/api/fingerprint').catch(() => state.fp);
  }

  async function load() {
    const y = window.scrollY;
    try {
      const data = await api('GET', `/api/review${state.since ? `?since=${state.since}` : ''}`);
      const first = !state.repo;
      state.repo = data.repo;
      state.files = data.files;
      state.comments = data.comments;
      state.viewed = data.viewed || {};
      state.repos = data.repos || [];
      state.rounds = data.rounds || [];
      state.since = data.view.since;
      state.claude = data.claude;
      state.sketches = data.sketches || [];
      state.sketchInfo = data.sketchInfo || {};
      if (!state.lastRound && state.rounds.length) state.lastRound = state.rounds[state.rounds.length - 1].n;
      if (first) state.files.filter((f) => lineCount(f) > LARGE_FILE_LINES).forEach((f) => state.collapsed.add(fkey(f)));
      document.title = `redline · ${data.repo.name}`;
      render();
      if (!$('#claude-panel').hidden) renderClaudePanel();
      if (state.claude?.status === 'running') watchClaude();
      if (first && location.hash === '#claude' && FEATURES.has('claude')) {
        window.history.replaceState(null, '', location.pathname + location.search);
        if (state.claude?.kind === 'sketch') setClaudeTask('sketch');
        openClaudePanel();
      }
      window.scrollTo(0, y);
      $('#banner').hidden = true;
      await syncFingerprint();
    } catch (err) {
      $('#main').innerHTML = `<div class="empty">Could not load changes: ${esc(err.message)}</div>`;
    }
  }

  async function poll() {
    if (document.hidden || !state.fp) return;
    try {
      const fp = await api('GET', '/api/fingerprint');
      if (fp.compare !== state.fp.compare && !state.draft) {
        state.repo = null;
        state.since = null;
        await load();
        return;
      }
      if ((fp.comments !== state.fp.comments || fp.sketches !== state.fp.sketches) && !state.draft) {
        await load();
        return;
      }
      if (fp.files !== state.fp.files && state.claude?.status !== 'running') {
        $('#banner-text').textContent = 'Files changed on disk since this diff was loaded.';
        $('#btn-banner-reload').hidden = false;
        $('#banner').hidden = false;
      }
    } catch {
      $('#banner-text').textContent = "Can't reach the redline server. Start it again (redline, or docker compose up -d).";
      $('#btn-banner-reload').hidden = true;
      $('#banner').hidden = false;
    }
  }

  setInterval(poll, POLL_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
  load();
})();
