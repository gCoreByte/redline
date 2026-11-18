#!/usr/bin/env node
'use strict';

// Minimal stdio MCP server that Claude Code calls (via --permission-prompt-tool) whenever a
// headless run needs a permission. It forwards the request to the redline server and waits
// for the reviewer's decision in the browser.

const http = require('node:http');
const readline = require('node:readline');

const ENDPOINT = process.env.REDLINE_PERMISSION_URL;
const SECRET = process.env.REDLINE_PERMISSION_SECRET;
const TOOL = {
  name: 'approve',
  description: 'Asks the reviewer in redline to allow or deny a tool use.',
  inputSchema: {
    type: 'object',
    properties: {
      tool_name: { type: 'string' },
      input: { type: 'object' },
      tool_use_id: { type: 'string' },
    },
    required: ['tool_name', 'input'],
  },
};

function write(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function ask(args) {
  return new Promise((resolve) => {
    const deny = (message) => resolve({ behavior: 'deny', message });
    if (!ENDPOINT || !SECRET) return deny('redline could not reach the reviewer.');
    const body = JSON.stringify({ tool_name: args.tool_name, input: args.input || {}, tool_use_id: args.tool_use_id });
    const url = new URL(ENDPOINT);
    const req = http.request({
      hostname: url.hostname,
      port: url.port,
      path: url.pathname,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'X-Redline-Run': SECRET },
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try {
          const decision = JSON.parse(data);
          if (decision.behavior === 'allow') resolve({ behavior: 'allow', updatedInput: args.input || {} });
          else deny(decision.message || 'The reviewer denied this.');
        } catch {
          deny('redline sent an unreadable answer.');
        }
      });
    });
    req.on('error', () => deny('redline could not reach the reviewer.'));
    req.end(body);
    return undefined;
  });
}

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined) return;
  switch (method) {
    case 'initialize':
      write({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: params?.protocolVersion || '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'redline', version: '1' },
        },
      });
      return;
    case 'ping':
      write({ jsonrpc: '2.0', id, result: {} });
      return;
    case 'tools/list':
      write({ jsonrpc: '2.0', id, result: { tools: [TOOL] } });
      return;
    case 'tools/call': {
      if (params?.name !== TOOL.name) {
        write({ jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool ${params?.name}` } });
        return;
      }
      const decision = await ask(params.arguments || {});
      write({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(decision) }] } });
      return;
    }
    default:
      write({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  handle(msg).catch(() => {});
});
