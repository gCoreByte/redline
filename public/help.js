'use strict';

(() => {
  const { api, esc, toast } = window.Redline;
  const $ = (s) => document.querySelector(s);
  let data = null;
  let tab = (location.hash || '#shell').slice(1);

  const block = (code, label = 'Copy') => `<div class="help-code"><pre><code>${esc(code)}</code></pre><button class="ghost sm" data-copy="${esc(code)}">${esc(label)}</button></div>`;

  function shell() {
    const bin = `${data.root}/bin`;
    return `
      <h2>Put redline on your PATH</h2>
      <p>Install the dependencies once, then link the command so every shell finds it:</p>
      ${block(`cd ${data.root}\nnpm install\nnpm link`)}
      <p>If <code>npm link</code> can't write to its global folder, add the <code>bin</code> folder to your PATH instead.</p>
      <h3>zsh or bash</h3>
      <p>Add this line to <code>~/.zshrc</code> or <code>~/.bashrc</code>, then open a new terminal:</p>
      ${block(`export PATH="${bin}:$PATH"`)}
      <h3>fish</h3>
      ${block(`fish_add_path ${bin}`)}
      <h2>Check it</h2>
      ${block('redline --help')}
      <p>Run <code>redline</code> in a repository to open it in the hub, which starts in the background if it isn't running.</p>`;
  }

  function claude() {
    const settings = JSON.stringify({ permissions: { allow: data.allow } }, null, 2);
    return `
      <h2>Add the slash commands</h2>
      <p>Run this to copy <code>/redline</code> (work through the open comments) and <code>/redline-review</code> (review the changes and flag problems) into <code>${esc(data.claudeCommandsDir)}</code>:</p>
      ${block('redline setup claude')}
      <p>Run it again after you update redline to get the newest commands.</p>
      <h2>Connect imagination</h2>
      <p>To let Claude read and comment on sketches, add the imagination MCP server:</p>
      ${block('claude mcp add --scope user imagination -- imagination mcp')}
      <h2>Allow the redline commands</h2>
      <p>To stop Claude Code asking before each <code>redline</code> command, add these rules to <code>~/.claude/settings.json</code>:</p>
      ${block(settings)}
      <h2>Tell Claude about redline</h2>
      <p>To have Claude check redline without a slash command, add this to <code>~/.claude/CLAUDE.md</code>:</p>
      ${block(data.agentGuide)}
      <h2>Run Claude Code from redline</h2>
      <p>When Claude Code is installed, the Send button runs it. To choose it even when Codex is installed too, add this to <code>~/.config/redline/config.json</code>:</p>
      ${block('{\n  "agent": "claude"\n}')}
      <details><summary>Show /redline</summary>${block(data.commands.redline)}</details>
      <details><summary>Show /redline-review</summary>${block(data.commands['redline-review'])}</details>`;
  }

  function codex() {
    return `
      <h2>Add the prompts</h2>
      <p>Run this to copy <code>/redline</code> and <code>/redline-review</code> into <code>${esc(data.codexPromptsDir)}</code>. The Codex versions tag everything Codex writes with <code>--as codex</code>:</p>
      ${block('redline setup codex')}
      <h2>Connect imagination</h2>
      <p>Add this to <code>~/.codex/config.toml</code>:</p>
      ${block('[mcp_servers.imagination]\ncommand = "imagination"\nargs = ["mcp"]')}
      <h2>Tell Codex about redline</h2>
      <p>Add this to <code>~/.codex/AGENTS.md</code>, or to <code>AGENTS.md</code> in a repository:</p>
      ${block(data.agentGuide.replace('Pass `--as <your name>`, for example `--as codex`, unless REDLINE_AGENT is already set.', 'Pass `--as codex` to every redline command that writes.'))}
      <h2>Run Codex from redline</h2>
      <p>To have the Send button run Codex, add this to <code>~/.config/redline/config.json</code>. Codex runs in its <code>workspace-write</code> sandbox and doesn't ask you before it acts, so redline can't show approval prompts for it:</p>
      ${block('{\n  "agent": "codex",\n  "codex": { "model": null, "sandbox": "workspace-write" }\n}')}`;
  }

  function other() {
    return `
      <h2>Any agent that can run shell commands</h2>
      <p>redline works with any agent that can run commands. Put this in the file your agent reads for instructions, such as <code>AGENTS.md</code>:</p>
      ${block(data.agentGuide)}
      <h2>Name the agent</h2>
      <p>Comments, replies and resolves are tagged with the agent's name. Set it with <code>--as &lt;name&gt;</code> on each command, or once in the agent's environment:</p>
      ${block('export REDLINE_AGENT=my-local-model')}
      <p>Without either, redline uses <b>claude</b> inside Claude Code and <b>agent</b> everywhere else.</p>
      <h2>Connect imagination</h2>
      <p>If your agent speaks MCP, start imagination's server over stdio with this command:</p>
      ${block('imagination mcp')}
      <p>Run <code>imagination claude-config</code> to print the full paths and an HTTP address for clients that connect to a URL.</p>
      <h2>Run your agent from redline</h2>
      <p>To have the Send button run any command-line agent, add this to <code>~/.config/redline/config.json</code>. redline writes the task to the command's standard input. If the agent takes the task as an argument instead, write <code>{prompt}</code> in that argument:</p>
      ${block('{\n  "agent": "command",\n  "command": {\n    "name": "Gemini",\n    "command": ["gemini"]\n  }\n}')}
      <p>The agent runs in your repository, and redline shows each line it prints. redline can't show approval prompts for it, so check your agent's options for which commands it may run without asking, for example to let it run <code>redline</code>. redline sets <code>REDLINE_AGENT</code> from the name, so its comments are tagged with it.</p>`;
  }

  function render() {
    for (const b of document.querySelectorAll('[data-tab]')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
    const views = { shell, claude, codex, other };
    $('#help-body').innerHTML = (views[tab] || shell)();
  }

  document.addEventListener('click', async (e) => {
    const t = e.target.closest('[data-tab], [data-copy]');
    if (!t) return;
    if (t.dataset.tab) {
      tab = t.dataset.tab;
      history.replaceState(null, '', `#${tab}`);
      render();
      return;
    }
    try {
      await navigator.clipboard.writeText(t.dataset.copy);
      toast('Copied.');
    } catch {
      toast('Select the text and copy it yourself.', 4000);
    }
  });

  api('GET', '/api/help', undefined, '').then((d) => {
    data = d;
    render();
  }).catch((err) => {
    $('#help-body').innerHTML = `<p class="error">${esc(err.message)}</p>`;
  });
})();
