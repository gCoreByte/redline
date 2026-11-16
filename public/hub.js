'use strict';

(() => {
  const { api, esc, toast, ago } = window.Redline;
  const $ = (sel) => document.querySelector(sel);
  const REFRESH_MS = 20000;
  const state = { repos: [], sets: [], roots: [], scannedAt: null, q: '', showAll: false, picked: new Set() };

  function load(rescan = false) {
    return api('GET', `/api/hub/repos${rescan ? '?rescan=1' : ''}`)
      .then((data) => {
        Object.assign(state, { repos: data.repos, sets: data.sets || [], roots: data.roots, scannedAt: data.scannedAt });
        render();
      })
      .catch((err) => toast(err.message));
  }

  function renderSets() {
    $('#sets-wrap').hidden = !state.sets.length;
    $('#sets').innerHTML = state.sets.map((s) => {
      const open = s.repos.reduce((n, r) => n + (r.open || 0), 0);
      const changed = s.repos.reduce((n, r) => n + (r.changed || 0), 0);
      return `<li class="repo-item"><a class="repo-row" href="/s/${esc(s.id)}/">
          <span class="repo-avatar set-avatar" aria-hidden="true">${s.repos.length}</span>
          <span class="repo-main">
            <span class="repo-name">${esc(s.name)}</span>
            <span class="repo-meta">${s.repos.map((r) => esc(r.name)).join(' · ')}</span>
          </span>
          ${open ? `<span class="pill pill-comments">${open} open</span>` : ''}
          <span class="pill ${changed ? 'pill-changed' : ''}">${changed ? `${changed} changed` : 'clean'}</span>
        </a><button class="ghost sm row-action" data-delete-set="${esc(s.id)}" title="Delete this set. Comments stay with each repository.">Delete</button></li>`;
    }).join('');
  }

  function render() {
    $('#roots').textContent = `under ${state.roots.join(', ')}`;
    renderSets();
    const q = state.q.toLowerCase();
    const rows = state.repos
      .filter((r) => state.showAll || r.changed || r.open || state.picked.has(r.id))
      .filter((r) => !q || r.rel.toLowerCase().includes(q))
      .sort((a, b) => (b.open - a.open) || (b.changed > 0) - (a.changed > 0) || a.rel.localeCompare(b.rel));
    const hidden = state.repos.length - state.repos.filter((r) => r.changed || r.open).length;
    if (!rows.length) {
      $('#list').innerHTML = `<li class="empty">${state.repos.length
        ? (q ? 'No repositories match.' : 'No repositories have uncommitted changes. Tick Show repositories without changes to review a branch or a commit.')
        : 'No git repositories found under the roots.'}</li>`;
    } else {
      $('#list').innerHTML = rows.map((r) => {
        const dir = !r.extra && r.rel.includes('/') ? r.rel.slice(0, r.rel.lastIndexOf('/') + 1) : '';
        const name = r.extra ? r.path : r.name;
        return `<li class="repo-item">
          <label class="pick" title="Select to review together with other repositories"><input type="checkbox" data-pick="${esc(r.id)}"${state.picked.has(r.id) ? ' checked' : ''}></label>
          <a class="repo-row" href="/r/${r.id}/">
            <span class="repo-avatar" aria-hidden="true">${esc(r.name[0] || '?').toUpperCase()}</span>
            <span class="repo-main">
              <span class="repo-name"><span class="dim">${esc(dir)}</span>${esc(name)}</span>
              <span class="repo-meta"><code>${esc(r.branch)}</code>${r.extra ? ' · added from outside the roots' : ''}${r.error ? ' · <span class="minus">git status failed</span>' : ''}</span>
            </span>
            ${r.open ? `<span class="pill pill-comments" title="Open review comments">${r.open} open</span>` : ''}
            <span class="pill ${r.changed ? 'pill-changed' : ''}" title="Changed and untracked files">${r.changed ? `${r.changed} changed` : 'clean'}</span>
          </a></li>`;
      }).join('');
    }
    $('#scanned').textContent = `${state.repos.length} repositories · ${state.showAll ? '' : `${hidden} without changes hidden · `}scanned ${ago(state.scannedAt)}`;
    const n = state.picked.size;
    $('#together').hidden = n === 0;
    $('#together-count').textContent = n === 1 ? 'Select one more repository to review them together.' : `${n} repositories selected`;
    $('#together-go').disabled = n < 2;
  }

  $('#q').addEventListener('input', (e) => {
    state.q = e.target.value.trim();
    render();
  });
  $('#show-all').addEventListener('change', (e) => {
    state.showAll = e.target.checked;
    render();
  });
  document.addEventListener('change', (e) => {
    const id = e.target.dataset?.pick;
    if (!id) return;
    if (e.target.checked) state.picked.add(id);
    else state.picked.delete(id);
    render();
  });
  document.addEventListener('click', async (e) => {
    const del = e.target.closest('[data-delete-set]');
    if (!del) return;
    const set = state.sets.find((s) => s.id === del.dataset.deleteSet);
    if (!confirm(`Delete the review set "${set?.name}"? Its comments stay with each repository.`)) return;
    try {
      await api('DELETE', `/api/hub/sets/${encodeURIComponent(del.dataset.deleteSet)}`);
      await load();
    } catch (err) {
      toast(err.message);
    }
  });
  $('#together-clear').addEventListener('click', () => {
    state.picked.clear();
    render();
  });
  $('#together-go').addEventListener('click', async () => {
    try {
      const set = await api('POST', '/api/hub/sets', { ids: [...state.picked], name: $('#together-name').value });
      window.location.href = set.url;
    } catch (err) {
      toast(err.message);
    }
  });
  $('#rescan').addEventListener('click', async () => {
    $('#rescan').disabled = true;
    await load(true);
    $('#rescan').disabled = false;
    toast('Rescanned.');
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !e.target.matches('input')) {
      e.preventDefault();
      $('#q').focus();
    } else if (e.key === 'Enter' && document.activeElement === $('#q')) {
      const first = document.querySelector('#list .repo-row');
      if (first) window.location.href = first.href;
    }
  });
  setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
  load();
})();
