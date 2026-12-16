'use strict';

(() => {
  const { BASE, FEATURES, AGENT_NAME, api, esc, renderText, ago, fragment, toast, agentLogHtml, authorTags } = window.Redline;
  const TOKEN = document.querySelector('meta[name="redline-token"]').content;
  const $ = (sel, root = document) => root.querySelector(sel);
  const POLL_MS = 3000;
  const state = {
    data: null,
    capture: null,
    compare: null,
    mode: 'side',
    draft: null,
    images: new Map(),
    busy: false,
    stamp: null,
  };

  const SKETCH = '__sketch';
  const LATEST = '__latest';
  const captures = () => state.data?.captures || [];
  const hasLocal = () => captures().some((c) => c.source !== 'reference');
  const latestCapture = () => ({ id: LATEST, label: 'Latest of each page', latest: true, shots: state.data?.latest || [] });
  const pageById = (id) => state.data?.config.pages.find((p) => p.id === id) || null;
  const hasSketches = () => Boolean(state.data?.sketches) && state.data.config.pages.some((p) => p.sketch);
  const captureById = (id) => (id === LATEST ? (hasLocal() ? latestCapture() : null) : captures().find((c) => c.id === id) || null);
  const capOf = (current, shot) => shot.capture || current.id;
  const loginName = (id) => state.data?.logins.find((l) => l.id === id)?.name || id;

  async function image(captureId, page) {
    const key = `${captureId}/${page}`;
    if (!state.images.has(key)) {
      state.images.set(key, fetch(`${BASE}/api/screens/image/${captureId}/${page}`, { headers: { 'X-Redline-Token': TOKEN } })
        .then((res) => (res.ok ? res.blob() : null))
        .then((blob) => (blob ? URL.createObjectURL(blob) : null)));
    }
    return state.images.get(key);
  }

  async function load() {
    state.data = await api('GET', '/api/screens');
    const ids = [...captures().map((c) => c.id), ...(hasLocal() ? [LATEST] : [])];
    if (!ids.includes(state.capture)) state.capture = hasLocal() ? LATEST : ids[ids.length - 1] || null;
    if (state.compare && state.compare !== SKETCH && !ids.includes(state.compare)) state.compare = null;
    if (state.compare === SKETCH && !hasSketches()) state.compare = null;
    if (state.compare === null) state.compare = defaultCompare();
    render();
  }

  function defaultCompare() {
    const current = captureById(state.capture);
    if (!current) return '';
    const reference = [...captures()].reverse().find((c) => c.source === 'reference');
    if (reference && reference.id !== current.id) return reference.id;
    if (current.latest) return '';
    const first = captures().find((c) => c.source === 'local');
    if (first && first.id !== current.id) return first.id;
    return hasSketches() ? SKETCH : '';
  }

  function render() {
    const d = state.data;
    $('#repo').innerHTML = `<strong>Screens</strong> <span class="dim">· ${esc(d.repo.name)} · ${esc(d.repo.branch || '')}</span>`;
    renderSettings();
    renderPages();
    renderLogins();
    renderToolbar();
    renderShots();
    renderAgent();
  }

  function loginOptions(selected, placeholder) {
    return [`<option value="">${esc(placeholder)}</option>`, ...state.data.logins.map((l) => `<option value="${esc(l.id)}"${l.id === selected ? ' selected' : ''}>${esc(l.name)} (${esc(l.username)})</option>`)].join('');
  }

  function renderSettings() {
    const form = $('#settings-form');
    if (form.contains(document.activeElement)) return;
    const c = state.data.config;
    form.baseUrl.value = c.baseUrl || '';
    form.referenceUrl.value = c.referenceUrl || '';
    form.login.innerHTML = loginOptions(c.login, 'No login');
    form.referenceLogin.innerHTML = loginOptions(c.referenceLogin, 'No login');
    const pageLogin = $('#page-form').login;
    const keep = pageLogin.value;
    pageLogin.innerHTML = loginOptions(keep, 'Default login');
    const sketchSel = $('#page-form').sketch;
    const keepSketch = sketchSel.value;
    $('#sketch-field').hidden = !state.data.sketches;
    sketchSel.innerHTML = ['<option value="">None</option>', '<option value="__new">Draw a new sketch</option>',
      ...(state.data.sketches || []).map((sk) => `<option value="${esc(sk.id)}">${esc(sk.title || sk.id)}</option>`)].join('');
    sketchSel.value = keepSketch;
  }

  function stepsHtml(p) {
    if (!p.steps || !p.steps.length) return '';
    return `<ol class="pl-steps">${p.steps.map((st) => `<li><code>${esc(st)}</code></li>`).join('')}</ol>`;
  }

  function renderPages() {
    const { pages, suggestions } = state.data.config;
    $('#page-list').innerHTML = pages.length ? pages.map((p) => `<li data-page="${esc(p.id)}">
        <div class="pl-main"><b>${esc(p.name)}</b> <code>${esc(p.path)}</code></div>
        <div class="pl-meta">${p.width}×${p.height}${p.only ? ` · only <code>${esc(p.only)}</code>` : p.fullPage ? ' · full page' : ''}${p.login ? ` · ${esc(loginName(p.login))}` : ''}</div>
        ${stepsHtml(p)}
        ${p.sketch ? `<div class="pl-meta">Target sketch: <a href="${esc(state.data.sketchInfo[p.sketch.id]?.url || '#')}" target="_blank" rel="noreferrer">${esc(p.sketch.title || p.sketch.id)}</a></div>` : ''}
        <div class="pl-actions"><button class="ghost sm" data-act="edit-page">Edit</button><button class="ghost sm danger" data-act="remove-page">Remove</button></div>
      </li>`).join('') : '<li class="muted small">No pages yet.</li>';
    $('#suggestions').innerHTML = suggestions.length ? `<h3 class="sub">Suggested pages</h3><ul class="page-list suggestions">${suggestions.map((s) => `<li data-suggestion="${esc(s.id)}">
        <div class="pl-main"><b>${esc(s.name)}</b> <code>${esc(s.path)}</code></div>
        ${s.by ? `<div class="pl-meta">Suggested by ${esc(window.Redline.authorLabel(s.by))}</div>` : ''}
        ${s.reason ? `<div class="pl-meta">${esc(s.reason)}</div>` : ''}
        ${s.login ? `<div class="pl-meta">Login: ${esc(loginName(s.login))}</div>` : ''}
        ${s.baseUrl && !state.data.config.baseUrl ? `<div class="pl-meta">Adding it sets the app URL to <code>${esc(s.baseUrl)}</code>.</div>` : ''}
        ${stepsHtml(s)}${s.only ? `<div class="pl-meta">Only <code>${esc(s.only)}</code></div>` : ''}
        <div class="pl-actions"><button class="primary sm" data-act="accept">Add</button><button class="ghost sm" data-act="dismiss">Dismiss</button></div>
      </li>`).join('')}</ul>` : '';
  }

  function renderLogins() {
    const list = state.data.logins;
    $('#login-list').innerHTML = list.length ? list.map((l) => `<li data-login="${esc(l.id)}">
        <div class="pl-main"><b>${esc(l.name)}</b> <span class="dim">${esc(l.username)}</span></div>
        <div class="pl-meta"><code>${esc(l.id)}</code> · ${esc(l.url)}${l.project ? ` · ${esc(l.project)}` : ''}${l.steps?.length ? ' · sign-in steps' : ''}${l.hasOtp ? ' · one-time code' : ''}</div>
        <div class="pl-actions"><button class="ghost sm" data-act="edit-login">Edit</button></div>
      </li>`).join('') : '<li class="muted small">No logins yet.</li>';
  }

  function captureLabel(c) {
    if (c.latest) return c.label;
    return `${c.label} · ${new Date(c.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}${c.source === 'reference' ? ' · reference' : ''}`;
  }

  function renderToolbar() {
    const list = captures();
    const running = state.data.running;
    $('#btn-capture').disabled = state.busy || Boolean(running);
    $('#btn-capture').textContent = running ? 'Capturing…' : 'Capture pages';
    $('#btn-capture-ref').hidden = !state.data.config.referenceUrl;
    $('#btn-capture-ref').disabled = state.busy || Boolean(running);
    $('#sel-capture').innerHTML = list.length ? [...(hasLocal() ? [latestCapture()] : []), ...[...list].reverse()].map((c) => `<option value="${esc(c.id)}"${c.id === state.capture ? ' selected' : ''}>${esc(captureLabel(c))}</option>`).join('') : '<option value="">No captures yet</option>';
    $('#sel-compare').innerHTML = ['<option value="">Nothing</option>',
      ...(hasSketches() ? [`<option value="${SKETCH}"${state.compare === SKETCH ? ' selected' : ''}>Target sketches</option>`] : []),
      ...[...list].reverse().filter((c) => c.id !== state.capture)
        .map((c) => `<option value="${esc(c.id)}"${c.id === state.compare ? ' selected' : ''}>${esc(captureLabel(c))}</option>`)].join('');
    $('#seg-mode').hidden = !state.compare;
    $('#mode-diff').hidden = state.compare === SKETCH;
    if (state.compare === SKETCH && state.mode === 'diff') {
      state.mode = 'side';
      $('#seg-mode').querySelector('input[value=side]').checked = true;
    }
    $('#btn-delete-capture').hidden = !state.capture || state.capture === LATEST;
    $('#btn-look').disabled = !list.length;
  }

  function shotComments(page) {
    return (state.data.comments || []).filter((c) => c.shot.page === page);
  }

  function commentHtml(c, n, captureId) {
    const resolved = c.status === 'resolved';
    const other = c.shot.capture !== captureId ? `<span class="tag" title="Left on ${esc(c.shot.captureLabel || c.shot.capture)}">${esc(c.shot.captureLabel || c.shot.capture)}</span>` : '';
    return `<div class="comment${resolved ? ' is-resolved' : ''}${c.author !== 'reviewer' ? ' from-agent' : ''}" data-id="${esc(c.id)}">
      <div class="c-head">
        ${n ? `<span class="shot-pin">${n}</span>` : ''}
        <span class="c-id">#${esc(c.id)}</span>
        ${authorTags(c)}
        ${other}
        ${c.shot.rect ? '' : '<span class="tag">Whole page</span>'}
        ${resolved ? '<span class="tag ok">Resolved</span>' : ''}
        <span class="c-time" title="${esc(c.createdAt)}">${ago(c.createdAt)}</span>
        <span class="grow"></span>
        <button class="ghost sm" data-act="${resolved ? 'reopen' : 'resolve'}">${resolved ? 'Reopen' : 'Resolve'}</button>
        <button class="ghost sm danger" data-act="delete">Delete</button>
      </div>
      <div class="c-body">${renderText(c.body, c)}</div>
      ${(c.replies || []).map((r) => `<div class="reply${r.author === 'reviewer' ? '' : ' from-agent'}"><div class="r-head"><strong>${esc(r.author)}</strong> <span class="c-time">${ago(r.at)}</span></div><div class="c-body">${renderText(r.body)}</div></div>`).join('')}
    </div>`;
  }

  function emptyShots() {
    const { config } = state.data;
    if (!config.baseUrl) return '<div class="empty">Enter your app\'s URL in the App panel.</div>';
    if (!config.pages.length) return `<div class="empty">Add a page in the Pages panel${FEATURES.has('agent') ? `, or click Suggest with ${esc(AGENT_NAME)}` : ''}.</div>`;
    return '<div class="empty">Click Capture pages to take the first screenshots.</div>';
  }

  function renderShots() {
    closeTip();
    const current = captureById(state.capture);
    if (!current) {
      $('#shots').innerHTML = emptyShots();
      return;
    }
    const sketchMode = state.compare === SKETCH;
    const compare = sketchMode ? null : captureById(state.compare);
    const running = Boolean(state.busy || state.data.running);
    const cards = current.shots.map((shot) => {
      const capId = capOf(current, shot);
      const own = captureById(capId);
      const sketch = sketchMode ? pageById(shot.page)?.sketch : null;
      const info = sketch ? state.data.sketchInfo[sketch.id] : null;
      const before = sketchMode
        ? (info && info.thumbnail ? { isSketch: true, src: info.thumbnail, label: `Sketch: ${info.title || sketch.title || sketch.id}`, url: info.url } : null)
        : compare && compare.shots.find((s) => s.page === shot.page && s.file);
      const beforeLabel = before && before.isSketch ? `<a href="${esc(before.url)}" target="_blank" rel="noreferrer">${esc(before.label)}</a>` : compare ? esc(captureLabel(compare)) : '';
      const beforeImg = before && before.isSketch ? `<img alt="" class="sketch-img" src="${esc(before.src)}">` : before ? `<img alt="" data-cap="${esc(compare.id)}" data-page="${esc(shot.page)}">` : '';
      const mine = shotComments(shot.page);
      const pinned = mine.filter((c) => c.shot.capture === capId && c.shot.rect && c.status !== 'resolved');
      let body;
      if (shot.error) {
        body = `<div class="shot-error">${esc(shot.error)}</div>`;
      } else if (!before) {
        const missing = sketchMode ? (sketch ? 'imagination isn\'t running, so the target sketch can\'t be shown.' : 'This page has no target sketch. Pick one in the page\'s settings.') : compare ? `${esc(compare.label)} has no screenshot of this page.` : '';
        body = `<div class="shot-frame" data-role="current">${frameHtml()}</div>${missing ? `<p class="muted small">${missing}</p>` : ''}`;
      } else if (state.mode === 'side') {
        body = `<div class="shot-pair">
          <figure><figcaption><span>${beforeLabel}</span>${before.isSketch ? '' : shotButtons(compare.id, shot.page)}</figcaption><div class="shot-frame${before.isSketch ? ' is-sketch' : ''}" data-role="before">${beforeImg}</div></figure>
          <figure><figcaption>${esc(captureLabel(own || current))}</figcaption><div class="shot-frame" data-role="current">${frameHtml()}</div></figure>
        </div>`;
      } else {
        body = `<div class="shot-stack mode-${state.mode}">
          ${beforeImg.replace('<img alt=""', '<img alt="" class="under"')}
          <div class="shot-frame over" data-role="current">${frameHtml()}</div>
          ${state.mode === 'slider' ? '<input type="range" class="slider" min="0" max="100" value="50" aria-label="Move the divider">' : ''}
        </div>`;
      }
      return `<section class="panel shot-card" data-page="${esc(shot.page)}">
        <div class="shot-head">
          <h2>${esc(shot.name)}</h2>
          <a class="dim small" href="${esc(shot.finalUrl || shot.url)}" target="_blank" rel="noreferrer">${esc(shot.url)}</a>
          ${shot.finalUrl && shot.finalUrl !== shot.url ? `<span class="tag warn" title="Ended up on ${esc(shot.finalUrl)}">Redirected</span>` : ''}
          ${shot.login ? `<span class="tag">${esc(loginName(shot.login))}</span>` : ''}
          ${current.latest && own ? `<span class="tag" title="Taken ${esc(new Date(own.at).toLocaleString())}">${esc(captureLabel(own))}</span>` : ''}
          <span class="grow"></span>
          ${shot.file ? `${shotButtons(capId, shot.page)}<button class="ghost sm" data-act="whole">Comment on the page</button>` : ''}
          ${pageById(shot.page) ? `<button class="ghost sm" data-act="retake"${running ? ' disabled' : ''}>Retake</button>` : ''}
        </div>
        ${body}
        <div class="shot-draft"></div>
        <div class="shot-comments">${mine.map((c) => commentHtml(c, pinned.indexOf(c) + 1, capId)).join('')}</div>
      </section>`;
    });
    $('#shots').innerHTML = cards.join('') || `<div class="empty">${current.latest ? 'Add a page in the Pages panel.' : 'This capture has no pages.'}</div>`;
    hydrate(current);
  }

  function shotButtons(captureId, page) {
    return `<button class="ghost sm" data-act="shot-fullscreen" data-cap="${esc(captureId)}" data-page="${esc(page)}">Full screen</button><button class="ghost sm" data-act="shot-download" data-cap="${esc(captureId)}" data-page="${esc(page)}">Download</button>`;
  }

  function shotFileName(captureId, page) {
    const c = captureById(captureId);
    const shot = c?.shots.find((s) => s.page === page);
    const at = c ? new Date(c.at) : null;
    const two = (n) => String(n).padStart(2, '0');
    const stamp = at ? `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}-${two(at.getHours())}-${two(at.getMinutes())}` : captureId;
    const slug = (text) => String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    return `${[slug(shot?.name || page), c?.source === 'reference' ? 'reference' : '', stamp].filter(Boolean).join('-')}.png`;
  }

  async function downloadShot(captureId, page) {
    const url = await image(captureId, page);
    if (!url) return toast('That screenshot is no longer available.');
    const a = document.createElement('a');
    a.href = url;
    a.download = shotFileName(captureId, page);
    document.body.append(a);
    a.click();
    a.remove();
  }

  async function openViewer(captureId, page) {
    const url = await image(captureId, page);
    if (!url) return toast('That screenshot is no longer available.');
    const c = captureById(captureId);
    const shot = c?.shots.find((s) => s.page === page);
    const viewer = document.createElement('div');
    viewer.className = 'shot-viewer is-fit';
    viewer.setAttribute('role', 'dialog');
    viewer.setAttribute('aria-modal', 'true');
    viewer.setAttribute('aria-label', shot?.name || page);
    viewer.innerHTML = `<div class="shot-viewer-bar">
        <strong>${esc(shot?.name || page)}</strong>
        <span class="dim small">${c ? esc(captureLabel(c)) : ''}</span>
        <span class="grow"></span>
        <button class="ghost sm" data-viewer="size">Actual size</button>
        <button class="ghost sm" data-viewer="download">Download</button>
        <button class="primary sm" data-viewer="close">Close</button>
      </div>
      <div class="shot-viewer-body"><img alt="${esc(shot?.name || page)}" src="${esc(url)}"></div>`;
    document.body.append(viewer);
    document.body.classList.add('has-viewer');
    const close = () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('fullscreenchange', onFullscreen);
      if (document.fullscreenElement === viewer) document.exitFullscreen().catch(() => {});
      viewer.remove();
      document.body.classList.remove('has-viewer');
    };
    const onKey = (e) => {
      if (e.key === 'Escape') close();
    };
    const onFullscreen = () => {
      if (!document.fullscreenElement) close();
    };
    viewer.addEventListener('click', (e) => {
      const act = e.target.closest('[data-viewer]')?.dataset.viewer;
      if (act === 'close') close();
      if (act === 'download') downloadShot(captureId, page);
      if (act === 'size') {
        const fit = viewer.classList.toggle('is-fit');
        e.target.textContent = fit ? 'Actual size' : 'Fit to width';
      }
    });
    document.addEventListener('keydown', onKey);
    $('[data-viewer="close"]', viewer).focus();
    if (viewer.requestFullscreen) {
      try {
        await viewer.requestFullscreen();
        document.addEventListener('fullscreenchange', onFullscreen);
      } catch {
        // fall back to the overlay
      }
    }
  }

  function frameHtml() {
    return '<img alt="" class="current"><div class="shot-overlay"></div>';
  }

  async function hydrate(current) {
    for (const card of document.querySelectorAll('.shot-card')) {
      const page = card.dataset.page;
      const shot = current.shots.find((s) => s.page === page);
      const img = $('img.current', card);
      if (img && shot) img.src = (await image(capOf(current, shot), page)) || '';
      for (const other of card.querySelectorAll('img[data-cap]')) other.src = (await image(other.dataset.cap, other.dataset.page)) || '';
      const overlay = $('.shot-overlay', card);
      if (overlay) drawPins(overlay, current, page);
      const slider = $('.slider', card);
      if (slider) setSlider(card, slider.value);
      if (state.draft && state.draft.page === page) showDraft(card);
    }
  }

  function drawPins(overlay, current, page) {
    const shot = current.shots.find((s) => s.page === page);
    overlay.innerHTML = '';
    if (!shot || !shot.width) return;
    const pins = shotComments(page).filter((c) => c.shot.capture === capOf(current, shot) && c.shot.rect && c.status !== 'resolved');
    pins.forEach((c, i) => placeBox(overlay, shot, c.shot.rect, `shot-box${c.author !== 'reviewer' ? ' from-agent' : ''}`, String(i + 1), c.id));
    if (state.draft && state.draft.page === page && state.draft.rect) placeBox(overlay, shot, state.draft.rect, 'shot-box is-draft', '');
  }

  function placeBox(overlay, shot, r, cls, label, id) {
    const el = document.createElement('div');
    el.className = cls;
    el.style.left = `${(r.x / shot.width) * 100}%`;
    el.style.top = `${(r.y / shot.height) * 100}%`;
    el.style.width = `${(r.w / shot.width) * 100}%`;
    el.style.height = `${(r.h / shot.height) * 100}%`;
    if (label) el.dataset.label = label;
    if (id) el.dataset.comment = id;
    overlay.append(el);
    return el;
  }

  function boxAt(overlay, x, y) {
    let best = null;
    for (const el of overlay.querySelectorAll('.shot-box[data-comment]')) {
      const r = el.getBoundingClientRect();
      if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
      const area = r.width * r.height;
      if (!best || area < best.area) best = { el, area };
    }
    return best ? best.el : null;
  }

  function closeTip() {
    document.querySelector('.shot-tip')?.remove();
    document.querySelectorAll('.shot-box.is-active').forEach((el) => el.classList.remove('is-active'));
  }

  function openTip(box, x, y) {
    closeTip();
    const c = (state.data?.comments || []).find((item) => item.id === box.dataset.comment);
    if (!c) return;
    const replies = (c.replies || []).length;
    const tip = fragment(`<div class="shot-tip${c.author !== 'reviewer' ? ' from-agent' : ''}" role="dialog" aria-label="Comment ${esc(box.dataset.label)}">
      <div class="c-head"><span class="shot-pin">${esc(box.dataset.label)}</span><span class="c-id">#${esc(c.id)}</span>${authorTags(c)}</div>
      <div class="c-body">${renderText(c.body, c)}</div>
      ${replies ? `<div class="muted small">${replies} repl${replies === 1 ? 'y' : 'ies'} in the comment list</div>` : ''}
    </div>`);
    document.body.append(tip);
    box.classList.add('is-active');
    const gap = 12;
    const { width, height } = tip.getBoundingClientRect();
    const below = y + gap + height <= innerHeight - 8;
    tip.style.top = `${Math.max(8, below ? y + gap : y - gap - height)}px`;
    tip.style.left = `${Math.max(8, Math.min(x - 16, innerWidth - width - 8))}px`;
  }

  function setSlider(card, value) {
    const over = $('.over', card);
    if (over) over.style.clipPath = `inset(0 0 0 ${value}%)`;
  }

  function showDraft(card) {
    const slot = $('.shot-draft', card);
    if (slot.firstChild) return;
    slot.append(fragment(`<div class="draft">
      <div class="draft-label">${state.draft.rect ? 'Comment on the marked region' : 'Comment on the whole page'}</div>
      <textarea rows="3" placeholder="What should change here?"></textarea>
      <div class="draft-actions"><span class="hint">Press ⌘Enter to save or Esc to cancel.</span><span class="grow"></span><button class="ghost sm" data-act="draft-cancel">Cancel</button><button class="primary sm" data-act="draft-save">Save comment</button></div>
    </div>`));
    $('textarea', slot).focus();
  }

  function startDraft(page, rect) {
    state.draft = { page, rect };
    document.querySelectorAll('.shot-draft').forEach((el) => { el.innerHTML = ''; });
    const card = document.querySelector(`.shot-card[data-page="${CSS.escape(page)}"]`);
    const overlay = $('.shot-overlay', card);
    if (overlay) drawPins(overlay, captureById(state.capture), page);
    showDraft(card);
  }

  function cancelDraft() {
    state.draft = null;
    renderShots();
  }

  async function saveDraft(card) {
    const text = $('.shot-draft textarea', card).value.trim();
    if (!text) return toast('Write a comment first.');
    try {
      const current = captureById(state.capture);
      const shot = current?.shots.find((s) => s.page === state.draft.page);
      if (!shot) return toast('That screenshot is no longer available.');
      await api('POST', '/api/comments', { body: text, shot: { capture: capOf(current, shot), page: state.draft.page, rect: state.draft.rect } });
      state.draft = null;
      await load();
      toast('Comment saved.');
    } catch (err) {
      toast(err.message);
    }
  }

  function bindDrawing() {
    let drag = null;
    document.addEventListener('pointerdown', (e) => {
      if (!e.target.closest('.shot-tip')) closeTip();
      const overlay = e.target.closest('.shot-overlay');
      if (!overlay || e.button !== 0) return;
      const card = overlay.closest('.shot-card');
      const shot = captureById(state.capture)?.shots.find((s) => s.page === card.dataset.page);
      if (!shot?.width) return;
      e.preventDefault();
      overlay.setPointerCapture(e.pointerId);
      const box = overlay.getBoundingClientRect();
      const toImg = (ev) => ({
        x: Math.min(Math.max(ev.clientX - box.left, 0), box.width) * (shot.width / box.width),
        y: Math.min(Math.max(ev.clientY - box.top, 0), box.height) * (shot.height / box.height),
      });
      drag = { overlay, card, shot, start: toImg(e), toImg, el: null };
    });
    document.addEventListener('pointermove', (e) => {
      if (!drag) {
        const overlay = e.target.closest && e.target.closest('.shot-overlay');
        if (overlay) overlay.classList.toggle('over-pin', Boolean(boxAt(overlay, e.clientX, e.clientY)));
        return;
      }
      const p = drag.toImg(e);
      const r = { x: Math.min(p.x, drag.start.x), y: Math.min(p.y, drag.start.y), w: Math.abs(p.x - drag.start.x), h: Math.abs(p.y - drag.start.y) };
      drag.rect = r;
      if (!drag.el) drag.el = placeBox(drag.overlay, drag.shot, r, 'shot-box is-draft', '');
      drag.el.style.left = `${(r.x / drag.shot.width) * 100}%`;
      drag.el.style.top = `${(r.y / drag.shot.height) * 100}%`;
      drag.el.style.width = `${(r.w / drag.shot.width) * 100}%`;
      drag.el.style.height = `${(r.h / drag.shot.height) * 100}%`;
    });
    document.addEventListener('mousedown', (e) => {
      if (e.target.closest('.shot-overlay')) e.preventDefault();
    });
    document.addEventListener('pointercancel', () => {
      if (!drag) return;
      drag.el?.remove();
      drag = null;
    });
    document.addEventListener('pointerup', (e) => {
      if (!drag) return;
      const { rect, card } = drag;
      drag = null;
      if (!rect || rect.w < 8 || rect.h < 8) {
        const c = captureById(state.capture);
        const overlay = $('.shot-overlay', card);
        if (!overlay) return;
        drawPins(overlay, c, card.dataset.page);
        const box = boxAt(overlay, e.clientX, e.clientY);
        if (box) openTip(box, e.clientX, e.clientY);
        return;
      }
      startDraft(card.dataset.page, { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.w), h: Math.round(rect.h) });
    });
  }

  async function capture(reference, only) {
    state.busy = true;
    renderToolbar();
    renderShots();
    toast(reference ? 'Capturing the reference host…' : only ? 'Retaking the page…' : 'Capturing pages…', 60000);
    try {
      const result = await api('POST', '/api/screens/capture', { reference, only: only || null, label: only ? `Retake of ${only.map((id) => pageById(id)?.name || id).join(', ')}` : undefined });
      state.capture = reference ? state.capture || result.id : only ? LATEST : result.id;
      state.compare = null;
      const failed = result.shots.filter((s) => s.error).length;
      toast(failed ? `Captured ${result.shots.length - failed} of ${result.shots.length} pages. Check the failed ones below.` : `Captured ${result.shots.length} page${result.shots.length === 1 ? '' : 's'}.`);
    } catch (err) {
      toast(err.message, 6000);
    } finally {
      state.busy = false;
      await load();
    }
  }

  function formData(form) {
    const out = {};
    for (const el of form.elements) {
      if (!el.name) continue;
      out[el.name] = el.type === 'checkbox' ? el.checked : el.value;
    }
    return out;
  }

  function resetPageForm() {
    const form = $('#page-form');
    form.reset();
    form.id.value = '';
    $('#page-submit').textContent = 'Add page';
    $('#page-cancel').hidden = true;
  }

  function editPage(id) {
    const p = state.data.config.pages.find((x) => x.id === id);
    const form = $('#page-form');
    form.id.value = p.id;
    form.path.value = p.path;
    form.name.value = p.name;
    form.login.value = p.login || '';
    form.width.value = p.width;
    form.height.value = p.height;
    form.fullPage.checked = p.fullPage !== false;
    form.steps.value = (p.steps || []).join('\n');
    form.only.value = p.only || '';
    form.sketch.value = p.sketch?.id || '';
    $('#page-submit').textContent = 'Save page';
    $('#page-cancel').hidden = false;
    form.path.focus();
  }

  function openLoginForm(id) {
    const form = $('#login-form');
    form.reset();
    form.hidden = false;
    const l = id ? state.data.logins.find((x) => x.id === id) : null;
    form.id.value = l ? l.id : '';
    for (const key of ['name', 'url', 'project', 'username', 'usernameSelector', 'passwordSelector', 'submitSelector']) form[key].value = l?.[key] || '';
    form.password.placeholder = l?.hasPassword ? 'Leave empty to keep the saved password' : '';
    form.password.required = !l;
    form.steps.value = (l?.steps || []).join('\n');
    form.otpSecret.placeholder = l?.hasOtp ? 'Leave empty to keep the saved secret' : 'JBSWY3DPEHPK3PXP or otpauth://…';
    $('#login-clear-otp').hidden = !l?.hasOtp;
    $('#login-steps-box').open = Boolean(l?.steps?.length);
    $('#login-delete').hidden = !l;
    form.name.focus();
  }

  let agentTimer = null;
  function renderAgent() {
    const run = state.data.agent;
    const box = $('#agent-box');
    if (!run || run.status === 'idle' || run.status === 'disabled' || !['pages', 'look'].includes(run.kind)) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    $('#agent-status').textContent = run.running ? 'Working…' : run.status === 'done' ? 'Done' : run.status;
    $('#agent-stop').hidden = !run.running;
    $('#agent-log').innerHTML = agentLogHtml(run.log.slice(-40));
    clearTimeout(agentTimer);
    if (run.running) agentTimer = setTimeout(pollAgent, 1500);
  }

  async function pollAgent() {
    const run = await api('GET', '/api/agent').catch(() => null);
    if (!run) return;
    const finished = state.data.agent?.running && !run.running;
    state.data.agent = run;
    if (finished) await load();
    else renderAgent();
  }

  async function startAgent(kind) {
    try {
      state.data.agent = await api('POST', '/api/agent/start', { kind });
      renderAgent();
    } catch (err) {
      toast(err.message, 5000);
    }
  }

  document.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-act]');
    if (!t) return;
    const act = t.dataset.act;
    const card = t.closest('.shot-card');
    const cid = t.closest('.comment')?.dataset.id;
    try {
      if (act === 'shot-fullscreen') return openViewer(t.dataset.cap, t.dataset.page);
      if (act === 'shot-download') return downloadShot(t.dataset.cap, t.dataset.page);
      if (act === 'whole') return startDraft(card.dataset.page, null);
      if (act === 'retake') return capture(false, [card.dataset.page]);
      if (act === 'draft-cancel') return cancelDraft();
      if (act === 'draft-save') return saveDraft(card);
      if (act === 'resolve' || act === 'reopen') {
        await api('PATCH', `/api/comments/${cid}`, { status: act === 'resolve' ? 'resolved' : 'open' });
        return load();
      }
      if (act === 'delete') {
        if (!window.confirm('Delete this comment?')) return;
        await api('DELETE', `/api/comments/${cid}`);
        return load();
      }
      if (act === 'edit-page') return editPage(t.closest('[data-page]').dataset.page);
      if (act === 'remove-page') {
        await api('DELETE', `/api/screens/pages/${t.closest('[data-page]').dataset.page}`);
        return load();
      }
      if (act === 'accept' || act === 'dismiss') {
        const sid = t.closest('[data-suggestion]').dataset.suggestion;
        const s = state.data.config.suggestions.find((x) => x.id === sid);
        if (act === 'accept') await api('POST', '/api/screens/pages', { name: s.name, path: s.path, login: s.login, steps: s.steps || [], only: s.only || null, suggestion: s.id });
        else await api('DELETE', `/api/screens/suggestions/${sid}`);
        return load();
      }
      if (act === 'edit-login') return openLoginForm(t.closest('[data-login]').dataset.login);
    } catch (err) {
      toast(err.message, 5000);
    }
    return null;
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && document.querySelector('.shot-tip')) return closeTip();
    if (!e.target.closest('.shot-draft')) return;
    if (e.key === 'Escape') cancelDraft();
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) saveDraft(e.target.closest('.shot-card'));
  });

  document.addEventListener('scroll', closeTip, { capture: true, passive: true });
  window.addEventListener('resize', closeTip);

  document.addEventListener('input', (e) => {
    if (e.target.classList.contains('slider')) setSlider(e.target.closest('.shot-card'), e.target.value);
  });

  $('#settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('POST', '/api/screens/settings', formData(e.target));
      document.activeElement.blur();
      toast('Saved.');
      await load();
    } catch (err) {
      toast(err.message, 5000);
    }
  });

  $('#page-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = formData(e.target);
    const sketchChoice = body.sketch;
    delete body.sketch;
    try {
      const page = body.id ? await api('PATCH', `/api/screens/pages/${body.id}`, body) : await api('POST', '/api/screens/pages', body);
      if (sketchChoice !== undefined && sketchChoice !== (page.sketch?.id || '')) {
        const res = await api('POST', `/api/screens/pages/${page.id}/sketch`, sketchChoice === '__new' ? { new: true } : { id: sketchChoice || null });
        if (sketchChoice === '__new' && res.url) window.open(res.url, '_blank', 'noopener');
      }
      resetPageForm();
      await load();
    } catch (err) {
      toast(err.message, 5000);
    }
  });
  $('#page-cancel').addEventListener('click', resetPageForm);

  $('#btn-add-login').addEventListener('click', () => openLoginForm(null));
  $('#login-cancel').addEventListener('click', () => { $('#login-form').hidden = true; });
  $('#login-delete').addEventListener('click', async () => {
    const id = $('#login-form').id.value;
    if (!window.confirm('Delete this login? Pages that use it will need another one.')) return;
    try {
      await api('DELETE', `/api/logins/${id}`);
      $('#login-form').hidden = true;
      await load();
    } catch (err) {
      toast(err.message, 5000);
    }
  });
  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = formData(e.target);
    try {
      if (body.id) await api('PATCH', `/api/logins/${body.id}`, body);
      else await api('POST', '/api/logins', body);
      e.target.hidden = true;
      await load();
      toast('Login saved.');
    } catch (err) {
      toast(err.message, 5000);
    }
  });

  $('#btn-capture').addEventListener('click', () => capture(false));
  $('#btn-capture-ref').addEventListener('click', () => capture(true));
  $('#btn-suggest').addEventListener('click', () => startAgent('pages'));
  $('#btn-look').addEventListener('click', () => startAgent('look'));
  $('#agent-stop').addEventListener('click', async () => {
    state.data.agent = await api('POST', '/api/agent/stop');
    renderAgent();
  });
  $('#btn-delete-capture').addEventListener('click', async () => {
    if (!window.confirm('Delete this capture and its screenshots?')) return;
    try {
      await api('DELETE', `/api/screens/captures/${state.capture}`);
      state.capture = null;
      state.compare = null;
      await load();
    } catch (err) {
      toast(err.message, 5000);
    }
  });
  $('#sel-capture').addEventListener('change', (e) => {
    state.capture = e.target.value;
    state.compare = null;
    state.draft = null;
    state.compare = defaultCompare();
    render();
  });
  $('#sel-compare').addEventListener('change', (e) => {
    state.compare = e.target.value;
    renderToolbar();
    renderShots();
  });
  $('#seg-mode').addEventListener('change', (e) => {
    state.mode = e.target.value;
    renderShots();
  });

  async function poll() {
    try {
      const fp = await api('GET', '/api/fingerprint');
      const stamp = `${fp.screens}|${fp.comments}`;
      if (state.stamp && stamp !== state.stamp && !state.draft && !state.busy && !document.querySelector('form:focus-within')) await load();
      state.stamp = stamp;
    } catch {
      // hub restarting
    }
    setTimeout(poll, POLL_MS);
  }

  if (!FEATURES.has('screens')) {
    $('#shots').innerHTML = '<div class="empty">Screenshots need Chrome on your Mac, so they don\'t work in the Docker hub.</div>';
    return;
  }
  bindDrawing();
  load().then(poll).catch((err) => {
    $('#shots').innerHTML = `<div class="empty">${esc(err.message)}</div>`;
  });
})();
