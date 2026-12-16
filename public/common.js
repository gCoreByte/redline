'use strict';

(() => {
  const TOKEN = document.querySelector('meta[name="redline-token"]').content;
  const BASE = document.querySelector('meta[name="redline-base"]')?.content || '';
  const FEATURES = new Set((document.querySelector('meta[name="redline-features"]')?.content || '').split(',').filter(Boolean));
  let AGENT = null;
  try {
    AGENT = JSON.parse(document.querySelector('meta[name="redline-agent"]')?.content || 'null');
  } catch {
    AGENT = null;
  }
  const AGENT_NAME = AGENT ? AGENT.name : 'your agent';

  async function api(method, url, body, base = BASE) {
    const headers = { 'X-Redline-Token': TOKEN };
    if (body) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${base}${url}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }

  function inline(text) {
    return esc(text)
      .replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  }

  function suggestionHtml(code, comment) {
    const before = comment?.side === 'new' && comment.snippet?.length && !comment.outdated ? comment.snippet : [];
    const rows = [
      ...before.map((l) => `<tr class="del"><td class="sign">-</td><td>${esc(l)}</td></tr>`),
      ...code.split('\n').map((l) => `<tr class="add"><td class="sign">+</td><td>${esc(l)}</td></tr>`),
    ];
    return `<div class="suggestion"><div class="sg-head">Suggested change</div><table>${rows.join('')}</table></div>`;
  }

  function renderText(text, comment) {
    let out = '';
    let last = 0;
    for (const m of text.matchAll(/```([^\n`]*)\n([\s\S]*?)(?:```|$)/g)) {
      out += inline(text.slice(last, m.index).replace(/\n$/, ''));
      const code = m[2].replace(/\n$/, '');
      out += m[1].trim() === 'suggestion' ? suggestionHtml(code, comment) : `<pre>${esc(code)}</pre>`;
      last = m.index + m[0].length;
      if (text[last] === '\n') last++;
    }
    return out + inline(text.slice(last));
  }

  const KIND_LABELS = { issue: 'Issue', suggestion: 'Suggestion', question: 'Question', nit: 'Nit', note: 'Note' };
  const isAgent = (c) => Boolean(c.author) && c.author !== 'reviewer';
  const KNOWN_AGENTS = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', agent: 'Agent' };
  const authorLabel = (author) => KNOWN_AGENTS[String(author).toLowerCase()] || author;

  function authorTags(c) {
    if (!isAgent(c)) return '';
    const who = authorLabel(c.author);
    const kind = KIND_LABELS[c.kind] ? c.kind : 'issue';
    return `<span class="tag by-agent" title="${kind === 'note' ? 'Added' : 'Flagged'} by ${esc(who)} during a review">${esc(who)}</span><span class="tag kind-${kind}">${KIND_LABELS[kind]}</span>`;
  }

  function renderMarkdown(md) {
    const out = [];
    let list = null;
    let code = null;
    const closeList = () => {
      if (list) out.push(`</${list}>`);
      list = null;
    };
    for (const line of md.split('\n')) {
      if (code !== null) {
        if (line.startsWith('```')) {
          out.push(`<pre>${esc(code.join('\n'))}</pre>`);
          code = null;
        } else {
          code.push(line);
        }
        continue;
      }
      if (line.startsWith('```')) {
        closeList();
        code = [];
        continue;
      }
      const h = /^(#{1,4})\s+(.*)$/.exec(line);
      const ul = /^\s*[-*]\s+(.*)$/.exec(line);
      const ol = /^\s*\d+\.\s+(.*)$/.exec(line);
      if (h) {
        closeList();
        out.push(`<h${h[1].length + 1}>${inline(h[2])}</h${h[1].length + 1}>`);
      } else if (ul || ol) {
        const kind = ul ? 'ul' : 'ol';
        if (list !== kind) {
          closeList();
          out.push(`<${kind}>`);
          list = kind;
        }
        out.push(`<li>${inline((ul || ol)[1])}</li>`);
      } else if (line.startsWith('>')) {
        closeList();
        out.push(`<blockquote>${inline(line.replace(/^>\s?/, ''))}</blockquote>`);
      } else if (line.trim()) {
        closeList();
        out.push(`<p>${inline(line)}</p>`);
      } else {
        closeList();
      }
    }
    closeList();
    if (code !== null) out.push(`<pre>${esc(code.join('\n'))}</pre>`);
    return out.join('');
  }

  function applyChrome() {
    const brand = document.getElementById('brand');
    if (brand) {
      brand.href = FEATURES.has('hub') ? '/' : `${BASE}/`;
      brand.title = FEATURES.has('hub') ? 'All repositories' : 'Back to the review';
    }
    document.querySelectorAll('[data-feature]').forEach((el) => {
      if (!FEATURES.has(el.dataset.feature)) el.hidden = true;
    });
  }

  function ago(iso) {
    const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
    return `${Math.floor(s / 86400)}d ago`;
  }

  function fragment(html) {
    const t = document.createElement('template');
    t.innerHTML = html.trim();
    return t.content.firstElementChild;
  }

  let toastTimer;
  function toast(message, ms = 2800) {
    const el = document.getElementById('toast');
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, ms);
  }

  function agentLogHtml(entries) {
    return entries.map((e) => {
      if (e.t === 'tool') return `<li class="lg-tool"><span class="lg-name">${esc(e.name)}</span> ${esc(e.text)}</li>`;
      if (e.t === 'error') return `<li class="lg-error">${esc(e.text)}</li>`;
      if (e.t === 'result') return `<li class="lg-result">${renderMarkdown(e.text)}</li>`;
      if (e.t === 'info') return `<li class="lg-info">${esc(e.text)}</li>`;
      if (e.t === 'ask') return `<li class="lg-ask">${esc(e.text)}</li>`;
      return `<li class="lg-text">${renderMarkdown(e.text)}</li>`;
    }).join('');
  }

  applyChrome();
  window.Redline = { BASE, FEATURES, AGENT, AGENT_NAME, api, esc, inline, renderText, isAgent, authorLabel, authorTags, renderMarkdown, ago, fragment, toast, agentLogHtml };
})();
