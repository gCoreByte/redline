# redline

Disclaimer: This software is almost fully vibe-coded and should not be opened to the Internet. It is intended to be used locally.

---

Review your git changes in the browser, leave line comments, and hand them to a coding agent such as Claude Code or Codex. The agent reads your comments with the `redline` command, fixes them, and replies or resolves them. It can also review the changes itself and flag what it finds.

- Comment on lines, ranges, whole files, unchanged files and screenshots, and suggest exact code changes.
- Review uncommitted changes, a branch or a single commit, in one repository or several together.
- Run Claude Code, Codex or any other command-line agent from the page, or use the `/redline` and `/redline-review` commands in any agent.
- Screenshot your app before and after a change, signed in, and compare the two side by side, with a slider or as a difference.
- Attach sketches from the imagination sketchpad to show what you mean.

redline runs only on your machine and never writes into the repositories it reviews. Everything it keeps lives in `~/.redline/`. The hub listens on `127.0.0.1` only, every API call needs a token, and the page loads nothing from the internet.

## Requirements

- Node.js 20 or newer, and git
- Google Chrome or Chromium, for screenshots
- A command-line coding agent such as Claude Code or Codex, for the **Send** button. Any agent can also work through the `redline` command.
- macOS, for the launchd service and the menu bar app. The hub itself also runs on Linux and in Docker.

## Install

```bash
git clone <redline repository URL> ~/redline
cd ~/redline
npm install
```

### Add redline to your shell

Link the command so every shell finds it:

```bash
npm link
```

To remove it later, run `npm unlink -g redline`. If `npm link` can't write to npm's global folder, add redline's `bin` folder to your `PATH` instead.

If you use a version manager such as mise or asdf, `npm link` installs redline into one Node version only, and repositories that pin another version won't find it. Put a small launcher on your `PATH` instead, pinned to a Node version that redline supports:

```sh
#!/bin/sh
exec "$HOME/.local/share/mise/installs/node/22/bin/node" "$HOME/redline/bin/redline" "$@"
```

Save it as `~/.local/bin/redline` and run `chmod +x ~/.local/bin/redline`.

For zsh, add this line to `~/.zshrc`, and for bash to `~/.bashrc`:

```bash
export PATH="$HOME/redline/bin:$PATH"
```

For fish, run this once:

```bash
fish_add_path ~/redline/bin
```

Open a new terminal and run `redline --help` to check it.

## Quick start

In any git repository, run:

```bash
redline
```

This starts the hub in the background if it isn't running, and opens the repository at http://127.0.0.1:4711/. The hub's front page lists every repository under `~/dev` with uncommitted changes. Set `REDLINE_ROOTS=~/dev:~/work` to look in other folders.

To keep the hub running after you log in, let launchd manage it:

```bash
redline service install
```

Run `redline service install --dry-run` first to see the launch agent it writes, and `redline service uninstall` to remove it. Without the service, use `redline start`, `redline stop` and `redline status`.

To see every feature on a small example, run `node demo/seed.js` in the redline folder. It creates `~/dev/redline-demo` with a commit, uncommitted changes, comments, replies, sketches and screenshots. Run it with `--reset` to start over.

## Set up your agent

Open **Help** on the hub page for copyable setup for each agent. In short:

- **Claude Code:** run `redline setup claude` to install `/redline` (work through the open comments) and `/redline-review` (review the changes and flag problems). To let Claude read sketches, run `claude mcp add --scope user imagination -- imagination mcp`.
- **Codex:** run `redline setup codex` to install the same two prompts in `~/.codex/prompts`.
- **Any other agent:** run `redline setup guide` and paste what it prints into the agent's `AGENTS.md` or instructions file.

Comments, replies and resolves from an agent are tagged with its name. redline takes the name from `--as <name>`, then from the `REDLINE_AGENT` environment variable. Without either, it uses `claude` inside Claude Code and `agent` everywhere else.

## Review

- **Choose what to review** with the button next to the repository name: uncommitted changes against `HEAD` (the default), everything on the branch since it left another branch, or a single commit. From the command line, run `redline --base main` or `redline --commit <sha>`.
- **Comment** by clicking a line number, or the `+` that appears when you hover over a line. Shift-click another line number to cover a range. To comment on a whole file, click **Comment on file**. For a general comment, open the ⋯ menu.
- **Suggest code:** in a line comment, click **± Suggest change** and edit the inserted block. The agent is told to apply it exactly.
- **Show more context** with the ↓ ↑ ↕ buttons between changes, or click a hunk header to show the whole gap.
- **Flag code you didn't change:** open the ⋯ menu, click **Add an unchanged file**, and pick the file. Comment on it like any other file.
- **Mark files as viewed** to collapse them. redline un-ticks a file if it changes again.
- **Use the keyboard:** press `j` / `k` to move between files, `n` / `p` to move between open comments, `⌘Enter` to save a comment and `Esc` to cancel it.

The page notices when files change on disk and picks up replies and resolves from the agent.

Comments follow their code. If the lines move, redline finds them again. If they change, the comment is marked **Outdated** and keeps a copy of the original lines. If a fix is changed again after you resolved its comment, `redline list` shows the comment under **Changed since resolved**.

### Review repositories together

When a change spans several repositories, such as an API and its frontend, review them on one page. Tick them on the hub page and click **Review together**, or run:

```bash
redline together ~/dev/api ~/dev/web --name "Orders API + web"
```

Each comment still belongs to its own repository. The **Send** button gives one run access to all of them.

## Hand the review to an agent

- **Click Send.** redline runs your agent headless and streams what it does into a side panel. When it finishes, click **Show what … changed** to see only the agent's edits. The button names the agent it runs (see [Choose the agent](#choose-the-agent)).
- **Run `/redline`** in Claude Code, or in Codex after `redline setup codex`.
- **Copy a prompt:** open the ⋯ menu, click **Copy prompt for your agent**, and paste it into any agent.

The agent reads the comments with `redline list`. They aren't in the repository, so it can't find them by browsing files.

### Choose the agent

The Send button runs one of these, set with `"agent"` in `~/.config/redline/config.json`:

| `"agent"` | Runs | Approvals |
|---|---|---|
| `"claude"` | Claude Code (`claude -p`) | Asks you in the panel, or uses Claude Code's auto mode |
| `"codex"` | Codex (`codex exec`) in its `workspace-write` sandbox | None: the sandbox limits what it can do |
| `"command"` | Any command you give, with the task on standard input | None: the agent decides |
| `"off"` | Nothing: the Send button is hidden | |

Without `"agent"`, redline runs Claude Code or Codex, whichever it finds first on your `PATH`. To run any other agent, give its command:

```json
{
  "agent": "command",
  "command": { "name": "Gemini", "command": ["gemini"] }
}
```

If the agent takes the task as an argument instead of on standard input, write `{prompt}` in that argument, for example `["my-agent", "--message", "{prompt}"]`. The name labels the button and the panel, and tags the agent's comments.

Codex and command agents can't be stopped from editing files during **Review the changes**. redline tells them not to, and warns you in the panel when files changed during the run.

### Permissions when Claude Code runs

Claude can always run the `redline` commands and edit files in the repositories under review. When it wants anything else, the run pauses and asks you in the Claude panel. Choose **Allow once**, **Allow … for this run** or **Deny**. A request that gets no answer within 20 minutes is denied.

To skip the questions, pick **Auto mode** before you click **Start**. The run then uses Claude Code's auto mode: Claude runs commands without asking, and Claude Code blocks actions that look risky or go beyond what your comments ask for. Your comments count as the request, so anything they ask for is allowed. Pick **Ask me** to approve each step yourself.

To allow a command in every run, add it to `claude.allowedTools` in the config.

## Let an agent review the changes

Open the ⋯ menu and click **Review with …** (named after your agent), or run `/redline-review` in your agent. The agent flags what it finds as comments and edits no files.

Agent comments have a purple edge, the agent's name and a kind: **Issue**, **Suggestion**, **Question**, **Nit** or **Note**. A note explains the code and asks for no change. Click **Resolve** to dismiss one, **Reply** to push back, or leave it open and send it back to have it fixed.

## Screens

When a change affects how pages look, click **Screens** in the top bar. redline screenshots the pages with headless Chrome so you can compare them and comment on them.

1. **Set up the app.** Enter the URL your app runs on, for example `http://localhost:3000`. To compare against the old code, also enter a reference URL, such as a staging host.
2. **Add logins** for pages that need someone signed in: a name, the sign-in page URL, a username and a password. Give a login a project to offer it only in that repository. redline finds the sign-in form by itself.
   - **Sign-in steps:** when the sign-in is spread over several screens, write the steps yourself, for example `type #email = {username}`, `click text:Next`, `type #password = {password}`, `press Enter`.
   - **One-time codes:** when the sign-in asks for a code from an authenticator app, enter the key or `otpauth://` link from the app's setup page. redline fills the code field after the password, and you can write `{otp}` in the steps.
   - On macOS, passwords and code secrets are stored in your login Keychain, and `~/.redline/logins.json` keeps only the rest. Elsewhere, and in Docker, they stay in `logins.json`, which only you can read. Logins saved by an older redline move to the Keychain the next time redline reads them. Agents see a login's id and username, never its password or code secret.
3. **Add pages:** a path, a name, a login and a window size. Click **Suggest with …** to have your agent work out which pages the diff changes.
   - **Steps before the screenshot** open a modal, a tab or a menu first: `click text:New project`, `wait .modal`, `type #name = Acme`, `press Enter`, `hover .menu` or `wait 500`. A selector is CSS or `text:` followed by the visible text.
   - **Capture only this element** takes a selector, such as `.modal`, and captures just that element.
4. **Click Capture pages.** Each capture is kept. Pick what to **Compare with**: an earlier capture, a reference capture, or the pages' target sketches.
5. **Comment** by dragging across a screenshot, or click **Comment on the page**. The agent gets the image and the marked region, and can capture the page again to check its fix.
6. **Click Look with …** to have your agent flag visual problems on the screenshots.

From the command line:

- `redline shots` lists the pages and captures, with the path of every image.
- `redline shots capture [--page <id>] [--reference]` takes new screenshots.
- `redline shots url <url> [--login <id>] [--step <step>]... [--only <selector>]` screenshots any URL.
- `redline shots suggest <path> [--step <step>]... [--only <selector>]` suggests a page.
- `redline logins` lists the logins, without passwords.
- `redline comment --shot <capture>/<page>@x,y,w,h '<text>'` comments on a screenshot.

## Sketches

Draw what you mean in the imagination sketchpad and hand the sketch over with the review. imagination has its own repository. redline starts imagination when you need it, if it is installed.

- **Attach a sketch to the review:** open the ⋯ menu and click **Attach a sketch**.
- **Draw from a comment:** click **Sketch** on a comment. Its thumbnail shows in the comment and updates as you draw.
- **Set a target sketch for a page** in Screens to compare the screenshot with it.

`redline list` tells the agent to read the sketches with imagination's `read_sketch` tool. Pick **Build the sketches** in the agent panel to have your agent build what they show.

## Review rounds and history

Sending a review to your agent starts a new round. To start one yourself, open the ⋯ menu and click **Start a new review round**. Then pick **Since round N** in the top bar to see only what changed after that point.

When you're done, open the ⋯ menu and click **Finish review**. This archives the comments to `~/.redline/history/`. **Review history** lists past reviews, and **Summarize with …** has your agent write a report of the feedback you give most often, with rules you can paste into `CLAUDE.md` or `AGENTS.md`.

## Run it in Docker

```bash
docker compose up -d
```

This runs the hub in a container that restarts with Docker. `~/dev` and `~/.redline` are mounted at the same paths, so the `redline` command on your machine uses the container's hub. Set `REDLINE_ROOT`, `REDLINE_PORT` or `REDLINE_STATE` to change the folder, port or state folder. Rebuild with `docker compose up -d --build`.

Running an agent from the page, sketches and screens are off in Docker, because the container can't use your agent's login, imagination or Chrome. Use the slash commands from your machine instead.

## Menu bar app

On macOS, the menu bar app lists repositories with changes or open comments and opens them in the hub. See [menubar/README.md](menubar/README.md).

## Configuration

Settings go in `~/.config/redline/config.json`:

```json
{
  "agent": "claude",
  "claude": {
    "bin": "claude",
    "permissionMode": "acceptEdits",
    "allowedTools": ["Bash(npm test:*)"],
    "model": null
  },
  "codex": {
    "bin": "codex",
    "model": null,
    "sandbox": "workspace-write"
  },
  "command": {
    "name": "Agent",
    "command": ["my-agent"],
    "author": null
  }
}
```

Only the section for the agent you run matters. `codex.sandbox` also accepts `danger-full-access`. `command.author` sets the name its comments are tagged with, when it should differ from `name`.

Environment variables:

| Variable | What it sets |
|---|---|
| `REDLINE_ROOTS` | Folders the hub looks in for repositories, separated by `:` (default `~/dev`) |
| `REDLINE_PORT`, `REDLINE_HOST` | Where the hub listens (default `127.0.0.1:4711`) |
| `REDLINE_HOME` | The state folder (default `~/.redline`) |
| `REDLINE_CONFIG` | The config file |
| `REDLINE_AGENT` | The name agent comments are tagged with |
| `REDLINE_RUNNER` | The agent the Send button runs: `claude`, `codex`, `command` or `off`. Overrides `"agent"` |

## Where things are stored

| Path under `~/.redline/` | What |
|---|---|
| `repos/<name>-<hash>/comments.json` | One repository's comments, viewed marks and comparison |
| `repos/<name>-<hash>/REVIEW.md` | The same comments as Markdown |
| `repos/<name>-<hash>/rounds/` | File snapshots for review rounds |
| `repos/<name>-<hash>/screens/` | Pages and captures |
| `logins.json` | Logins for screenshots, without their passwords on macOS (readable only by you) |
| `browser/` | Chrome profiles for screenshots |
| `sets/` | Review sets |
| `hub.json`, `hub.log` | The running hub's address, token and log |
| `history/`, `patterns.md` | Archived reviews and the summary report |

`<hash>` comes from the repository's full path, so two checkouts with the same name keep separate comments. Sketches live in imagination; redline keeps only their ids.

## CLI

| Command | What it does |
|---|---|
| `redline [path] [--base <branch> \| --commit <sha>]` | Open a repository in the hub (`--no-open` to skip the browser) |
| `redline together <path> <path>... [--name <name>]` | Review several repositories on one page |
| `redline start` / `stop` / `status` | Manage the background hub |
| `redline service install [--dry-run]` / `uninstall` / `status` | Let launchd keep the hub running |
| `redline hub [--roots a:b] [--host] [--port]` | Run the hub in the foreground |
| `redline setup claude` / `codex` / `guide` | Install the agent commands, or print agent instructions |
| `redline list` | Print the open comments (`--ids`, `--json`, `--json --all`) |
| `redline diff [file...]` | Print the diff under review |
| `redline comment <file>[:<line>[-<end>]] <text>` | Add a comment (`--old`, `--kind issue\|suggestion\|question\|nit\|note`, `--general`, `--shot`) |
| `redline reply <id> <text> [--resolve]` | Reply to a comment |
| `redline resolve <id>...` / `reopen <id>...` | Resolve or reopen comments |
| `redline path` | Print where the repository's `REVIEW.md` is stored |
| `redline shots ...`, `redline logins` | Screenshots and logins (see [Screens](#screens)) |

The comment commands write as the agent. Add `--as reviewer` to write as yourself, and `-C <path>` to work on another repository.

## Develop

```bash
npm test
```

The tests include a check that redline leaves no trace in a repository. Keep it passing (see [CLAUDE.md](CLAUDE.md)).

## License

MIT. See [LICENSE](LICENSE). The software comes as is, without warranty of any kind.
