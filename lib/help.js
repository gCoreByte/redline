'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const COMMANDS_DIR = path.join(ROOT, 'prompts', 'commands');
const COMMANDS = ['redline', 'redline-review'];

const AGENT_GUIDE = `## redline reviews

This machine uses redline for code review. The reviewer leaves comments in the redline page, and you work through them with the \`redline\` command:

- \`redline list\` prints the open comments on the changes in this repository, with file, line and id. \`redline list --ids\` prints one line per comment.
- After you handle a comment, run \`redline resolve <id>...\`, or \`redline reply <id> "what you did" --resolve\` to explain.
- When a comment is unclear or needs the reviewer to decide, run \`redline reply <id> "your question"\` without \`--resolve\` and leave it open.
- To review changes yourself, run \`redline diff\` and flag each problem with \`redline comment <file>:<line> --kind issue|suggestion|question|nit "text"\`. Don't edit files during a review.
- Comments of kind \`note\` ask for no change. To explain code without flagging a problem, for example to show where it meets a requirement, use \`--kind note\`.
- If \`redline list\` mentions sketches, read them with the imagination MCP tool \`read_sketch\` before you change any UI.
- Comments, replies and resolves you make are tagged with your name. Pass \`--as <your name>\`, for example \`--as codex\`, unless REDLINE_AGENT is already set.
`;

async function commandText(name) {
  return fs.readFile(path.join(COMMANDS_DIR, `${name}.md`), 'utf8');
}

function stripFrontmatter(text) {
  return text.replace(/^---\n[\s\S]*?\n---\n+/, '');
}

function targets(home = os.homedir()) {
  return {
    claude: path.join(home, '.claude', 'commands'),
    codex: path.join(home, '.codex', 'prompts'),
  };
}

async function helpData() {
  const commands = {};
  for (const name of COMMANDS) commands[name] = await commandText(name);
  const dirs = targets();
  return {
    root: ROOT,
    bin: path.join(ROOT, 'bin', 'redline'),
    home: os.homedir(),
    commands,
    agentGuide: AGENT_GUIDE,
    claudeCommandsDir: dirs.claude,
    codexPromptsDir: dirs.codex,
    allow: ['Bash(redline list:*)', 'Bash(redline diff:*)', 'Bash(redline comment:*)', 'Bash(redline reply:*)', 'Bash(redline resolve:*)', 'Bash(redline reopen:*)', 'Bash(redline shots:*)', 'Bash(redline logins:*)'],
  };
}

async function install(agent, { home = os.homedir() } = {}) {
  const dir = targets(home)[agent];
  if (!dir) throw new Error(`Unknown agent ${agent}. Use claude or codex.`);
  await fs.mkdir(dir, { recursive: true });
  const written = [];
  for (const name of COMMANDS) {
    const text = await commandText(name);
    const file = path.join(dir, `${name}.md`);
    await fs.writeFile(file, agent === 'codex' ? stripFrontmatter(text).replace(/\$ARGUMENTS\s*$/, '').trimEnd() + '\n\nPass --as codex to the redline commands that write comments, replies or resolves.\n' : text);
    written.push(file);
  }
  return written;
}

module.exports = { helpData, install, AGENT_GUIDE, COMMANDS };
