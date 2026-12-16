'use strict';

(() => {
  const { AGENT_NAME, FEATURES, api, esc, renderText, renderMarkdown, ago, toast, agentLogHtml, isAgent, authorTags } = window.Redline;
  const $ = (sel) => document.querySelector(sel);
  const state = { entries: [], patterns: null, agent: null, filter: '', repo: '' };
  let timer = null;

  function where(c) {
    if (!c.file) return 'General';
    if (c.startLine == null) return esc(c.file);
    return `${esc(c.file)}:${c.startLine}${c.endLine !== c.startLine ? `–${c.endLine}` : ''}`;
  }

  function highlight(html) {
    if (!state.filter) return html;
    const q = state.filter.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return html.replace(/(>[^<]*)/g, (seg) => seg.replace(new RegExp(`(${esc(q)})`, 'gi'), '<mark>$1</mark>'));
  }

  function matches(c) {
    if (!state.filter) return true;
    const hay = `${c.file || ''} ${c.body} ${(c.replies || []).map((r) => r.body).join(' ')} ${(c.snippet || []).join(' ')}`.toLowerCase();
    return hay.includes(state.filter.toLowerCase());
  }

  function renderList() {
    const entries = state.entries
      .filter((e) => !state.repo || e.repo === state.repo)
      .map((e) => ({ ...e, comments: e.comments.filter(matches) }))
      .filter((e) => e.comments.length);
    if (!entries.length) {
      $('#h-list').innerHTML = state.entries.length
        ? '<div class="empty">No past comments match.</div>'
        : '<div class="empty"><strong>No archived reviews yet.</strong><br>In a review, open the ⋯ menu and click Finish review to archive its comments here.</div>';
      return;
    }
    $('#h-list').innerHTML = entries.map((e) => `<section class="panel h-entry">
      <h3>${esc(e.repo)} <span class="dim">· ${esc(e.branch)}</span></h3>
      <div class="meta">${esc(e.label || '')} · ${new Date(e.archivedAt).toLocaleString()} (${ago(e.archivedAt)}) · ${e.comments.length} comment${e.comments.length === 1 ? '' : 's'}${e.reason === 'cleared-resolved' ? ' · resolved comments cleared mid-review' : ''}</div>
      ${e.comments.map((c) => highlight(`<div class="comment${c.status === 'resolved' ? ' is-resolved-plain' : ''}${isAgent(c) ? ' from-agent' : ''}">
        <div class="c-head"><span class="c-id">#${esc(c.id)}</span> ${authorTags(c)} <span class="c-where">${where(c)}</span>
          ${c.status === 'resolved' ? '<span class="tag ok">Resolved</span>' : '<span class="tag">Open when archived</span>'}</div>
        ${c.snippet?.length ? `<pre class="snippet">${esc(c.snippet.join('\n'))}</pre>` : ''}
        <div class="c-body">${renderText(c.body, c)}</div>
        ${(c.replies || []).map((r) => `<div class="reply${r.author === 'reviewer' ? '' : ' from-agent'}"><div class="r-head"><strong>${esc(r.author)}</strong></div><div class="c-body">${renderText(r.body)}</div></div>`).join('')}
      </div>`)).join('')}
    </section>`).join('');
  }

  function renderPatterns() {
    const c = state.agent;
    const running = c?.status === 'running' && c.kind === 'patterns';
    const p = state.patterns;
    $('#p-body').innerHTML = p?.text
      ? `${renderMarkdown(p.text)}<p class="hint">Updated ${ago(p.updatedAt)} · saved to <code>${esc(p.path)}</code></p>`
      : FEATURES.has('agent')
        ? `<p class="muted">Ask ${esc(AGENT_NAME)} to read your archived comments and list the feedback you give most often, with rules you can paste into CLAUDE.md or AGENTS.md.</p>`
        : '<p class="muted">Running an agent from redline is turned off in this setup. To turn it on, set <code>"agent"</code> in <code>~/.config/redline/config.json</code>, or run <code>redline</code> on your computer instead of in Docker.</p>';
    $('#p-log').innerHTML = running || (c?.kind === 'patterns' && c.status === 'failed') ? agentLogHtml(c.log || []) : '';
    $('#p-run').disabled = running || !state.entries.length;
    $('#p-run').textContent = running ? `${AGENT_NAME} is reading…` : p?.text ? 'Summarize again' : `Summarize with ${AGENT_NAME}`;
    const total = state.entries.reduce((n, e) => n + e.comments.length, 0);
    $('#p-hint').textContent = running ? '' : `${total} archived comment${total === 1 ? '' : 's'}`;
  }

  async function load() {
    try {
      const data = await api('GET', '/api/history');
      state.entries = data.entries;
      state.patterns = data.patterns;
      state.agent = await api('GET', '/api/agent');
      const repos = [...new Set(state.entries.map((e) => e.repo))].sort();
      $('#h-repo').innerHTML = `<option value="">All repositories</option>${repos.map((r) => `<option${r === state.repo ? ' selected' : ''}>${esc(r)}</option>`).join('')}`;
      renderList();
      renderPatterns();
      if (state.agent.status === 'running' && state.agent.kind === 'patterns') watch();
    } catch (err) {
      $('#h-list').innerHTML = `<div class="empty">Could not load history: ${esc(err.message)}</div>`;
    }
  }

  function watch() {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        state.agent = await api('GET', '/api/agent');
        if (state.agent.status === 'running') {
          renderPatterns();
          watch();
        } else {
          if (state.agent.status === 'failed') toast(state.agent.error || `${AGENT_NAME} stopped before finishing.`, 5000);
          await load();
        }
      } catch {
        watch();
      }
    }, 1500);
  }

  $('#p-run').addEventListener('click', async () => {
    try {
      state.agent = await api('POST', '/api/agent/start', { kind: 'patterns' });
      renderPatterns();
      watch();
    } catch (err) {
      toast(err.message);
    }
  });
  $('#h-filter').addEventListener('input', (e) => {
    state.filter = e.target.value.trim();
    renderList();
  });
  $('#h-repo').addEventListener('change', (e) => {
    state.repo = e.target.value;
    renderList();
  });
  load();
})();
