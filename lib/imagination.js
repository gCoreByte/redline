'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const READ_TOOLS = ['read_sketch', 'list_sketches', 'list_versions', 'compare_versions'].map((tool) => ({ server: 'imagination', tool }));
const COMMENT_TOOLS = ['reply_comment', 'resolve_comment', 'add_comment'].map((tool) => ({ server: 'imagination', tool }));

function settings(config = {}) {
  const own = config.imagination || {};
  const home = process.env.IMAGINATION_HOME || path.join(os.homedir(), '.imagination');
  const port = Number(process.env.IMAGINATION_PORT) || 4747;
  return {
    home,
    url: (own.url || process.env.IMAGINATION_URL || `http://127.0.0.1:${port}`).replace(/\/$/, ''),
    bin: own.bin || 'imagination',
  };
}

function unavailable(message) {
  return Object.assign(new Error(message), { status: 422 });
}

function createClient(config) {
  const s = settings(config);

  async function token() {
    try {
      return (await fs.readFile(path.join(s.home, 'token'), 'utf8')).trim();
    } catch {
      return null;
    }
  }

  async function launcher() {
    try {
      const hub = JSON.parse(await fs.readFile(path.join(s.home, 'hub.json'), 'utf8'));
      if (hub.node && hub.bin) return { command: hub.node, args: [hub.bin] };
    } catch {
      // not started from this machine yet
    }
    return { command: s.bin, args: [] };
  }

  async function healthy() {
    try {
      const res = await fetch(`${s.url}/health`, { signal: AbortSignal.timeout(800) });
      return (await res.json()).app === 'imagination';
    } catch {
      return false;
    }
  }

  async function ensureRunning() {
    if (await healthy()) return;
    const run = await launcher();
    await new Promise((resolve) => {
      execFile(run.command, [...run.args, 'start'], { timeout: 10000 }, () => resolve());
    });
    if (!(await healthy())) throw unavailable(`imagination isn't running at ${s.url}. Start it with \`imagination start\`.`);
  }

  async function request(method, url, body, { start = false } = {}) {
    if (start) await ensureRunning();
    const t = await token();
    if (!t) throw unavailable('imagination isn\'t set up on this machine. Install it, then run `imagination start`.');
    let res;
    try {
      res = await fetch(`${s.url}${url}`, {
        method,
        headers: { 'Content-Type': 'application/json', 'X-Imagination-Token': t },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      throw unavailable(`imagination isn't running at ${s.url}. Start it with \`imagination start\`.`);
    }
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json().catch(() => ({})) : await res.text();
    if (!res.ok) throw Object.assign(new Error(data.error || `imagination answered ${res.status}`), { status: res.status === 404 ? 404 : 422 });
    return data;
  }

  const sketchUrl = (id) => `${s.url}/s/${id}`;

  async function describe(ids) {
    const unique = [...new Set(ids.filter(Boolean))];
    const out = {};
    if (!unique.length) return out;
    let list = null;
    try {
      list = await request('GET', '/api/sketches');
    } catch {
      list = null;
    }
    await Promise.all(unique.map(async (id) => {
      const meta = list && list.find((x) => x.id === id);
      if (!meta) {
        out[id] = { id, missing: true, url: sketchUrl(id), reason: list ? 'deleted' : 'offline' };
        return;
      }
      let thumbnail = null;
      try {
        const svg = await request('GET', `/api/sketches/${id}/thumbnail`);
        thumbnail = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
      } catch {
        thumbnail = null;
      }
      out[id] = { id, title: meta.title, head: meta.head, dirty: meta.dirty, openComments: meta.openComments, updatedAt: meta.updatedAt, url: sketchUrl(id), thumbnail };
    }));
    return out;
  }

  async function stamp(ids) {
    if (!ids.length) return 'none';
    try {
      const list = await request('GET', '/api/sketches');
      return ids.map((id) => {
        const m = list.find((x) => x.id === id);
        return m ? `${id}:${m.updatedAt}` : `${id}:gone`;
      }).join(',');
    } catch {
      return 'offline';
    }
  }

  async function mcpServer() {
    if (!(await token())) return null;
    const run = await launcher();
    return { imagination: { command: run.command, args: [...run.args, 'mcp'] } };
  }

  return {
    settings: s,
    sketchUrl,
    list: () => request('GET', '/api/sketches', undefined, { start: true }),
    create: (fields) => request('POST', '/api/sketches', fields, { start: true }),
    get: (id) => request('GET', `/api/sketches/${encodeURIComponent(id)}`, undefined, { start: true }),
    describe,
    stamp,
    mcpServer,
  };
}

module.exports = { createClient, READ_TOOLS, COMMENT_TOOLS };
