# redline

Review your git changes in the browser, leave line comments, and hand them to Claude Code. You can review one repository or several together.

redline runs only on your laptop, and it never writes anything into the repositories it reviews. Comments, review rounds and everything else live in `~/.redline/`, and redline doesn't touch `.git/info/exclude` or the git index. It listens on `127.0.0.1` only, and every API call needs a token generated when the hub starts, so other sites open in your browser can't read or change your reviews. It has two dependencies: [highlight.js](https://highlightjs.org/), which highlights code on the server, and `@gitlab/fonts` (GitLab Sans and GitLab Mono, OFL), which the server serves itself. The page loads nothing from the internet.

## Install

```bash
cd ~/dev/private/redline && npm install && npm link
```

`npm link` puts `redline` on your `PATH`. To remove it, run `npm unlink -g redline`.

## Use

One hub serves all your repositories at http://127.0.0.1:4711/. In any git repository, run:

```bash
redline
```

If no hub is running, this starts one in the background. Then it opens the repository in your browser. The hub's front page lists every repository under `~/dev` with uncommitted changes. Click one to review it, or tick **Show repositories without changes** to review a branch or a commit in a clean repository.

To keep the hub running all the time, including after you log in, let launchd manage it:

```bash
redline service install
```

Run `redline service install --dry-run` to see the launch agent it writes first. To remove it, run `redline service uninstall`. Without the service, use `redline start`, `redline stop` and `redline status`.

The hub looks for repositories under `~/dev`. Set `REDLINE_ROOTS=~/dev:~/work` to change that. If you run `redline` in a repository outside the roots, it's added to the hub anyway.

### Review repositories together

When a change spans several repositories, such as an API and the frontend that uses it, review them on one page:

- On the hub page, tick the repositories, then click **Review together**.
- Or run `redline together ~/dev/api ~/dev/web --name "Orders API + web"`.

The page groups files by repository. Each comment still belongs to its own repository, so `redline list` in either repository shows only its own comments. **Send to Claude** gives one Claude Code run access to all the repositories, so it can keep changes consistent across them. Review rounds cover the whole set. Saved sets appear at the top of the hub page.

## Run it in Docker

```bash
cd ~/dev/private/redline && docker compose up -d
```

This runs the same hub in a container that restarts with Docker.

- `~/dev` and `~/.redline` are mounted at the same paths inside the container, so the file paths match your Mac, and the `redline` CLI on your Mac uses the container's hub automatically.
- The port is published on `127.0.0.1` only.
- To use another folder, port or state folder, set `REDLINE_ROOT`, `REDLINE_PORT` or `REDLINE_STATE` before running the command.
- After pulling changes, rebuild with `docker compose up -d --build`. To stop it, run `docker compose down`.

**Send to Claude** and **Summarize with Claude** are turned off in Docker, because the container can't use your Claude Code login. Hand reviews to Claude from your Mac with `/redline` and `/redline-review`, or with the **Copy prompt** items in the ⋯ menu. You also can't add repositories from outside the mounted folder.

The menu bar app ([menubar/README.md](menubar/README.md)) lists repositories with changes and opens them in whichever hub is running.

## Review

- **Choose what to review** with the button next to the repository name:
  - uncommitted changes against `HEAD` (the default)
  - everything on the branch since it left another branch, including uncommitted changes
  - a single commit

  From the command line, use `redline --base main` or `redline --commit <sha>`.
- **Comment** by clicking a line number, or the `+` that appears when you hover over a line. Shift-click another line number to cover a range. You can also comment on a whole file, or add a general comment from the ⋯ menu.
- **Suggest code:** in a line comment, click **± Suggest change** and edit the inserted block. Claude is told to apply it exactly.
- **Show more context** with the ↓ ↑ ↕ buttons between changes, or click the hunk header to show the whole gap.
- **Flag code you didn't change:** to point out code the change might affect, open the ⋯ menu, click **Add an unchanged file**, and pick the file. It shows up under **Unchanged files** with its whole content, and you comment on it like any other file. Files that only have comments, for example from a Claude review, show the lines around each comment. To take a file you added out of the review, click **Remove**. Its comments stay.
- **Mark files as viewed** to collapse them. A file is un-ticked automatically if it changes again.
- **Shortcuts:** press `j` / `k` to move between files, `⌘Enter` to save a comment and `Esc` to cancel it.

Code is syntax-highlighted. The page notices when files change on disk, and picks up comments that Claude resolves or replies to.

## Hand the review to Claude Code

There are three ways to do this:

1. **Click Send to Claude.** redline runs Claude Code headless (`claude -p`) and streams what it does into a side panel. Claude can edit files and run `redline list`, `redline resolve`, `redline reopen` and `redline reply`. For anything else, it asks you first (see below), unless you pick **Auto mode**. When it finishes, click **Show what Claude changed** to see only Claude's edits.
2. **Run `/redline` in Claude Code.** Install the slash command once:
   ```bash
   mkdir -p ~/.claude/commands && cp ~/dev/private/redline/claude/commands/redline.md ~/.claude/commands/
   ```
3. **Copy a prompt.** Open the ⋯ menu, click **Copy prompt for Claude**, and paste it into any Claude Code session.

### When Claude needs a permission

During a Send to Claude run, Claude can always run the `redline` commands and edit files in the repositories under review. If it wants anything else, such as reading a file in another repository or running a command, the run pauses and asks you in the Claude panel. The panel opens by itself, and the button and tab title show that Claude is waiting. Choose one of these:

- **Allow once**
- **Allow … for this run**: allows reading or editing in that folder, or that exact command, until the run ends
- **Deny**: Claude carries on without it and mentions it in its summary

A request that gets no answer within 20 minutes is denied. Requests still open when the run ends are denied too. To allow something in every run without being asked, add it to `claude.allowedTools` in the config.

### Auto mode

To skip the questions, pick **Auto mode** above the instructions box before you click **Start**. The run then uses Claude Code's auto mode (`--permission-mode auto`): Claude runs commands and reads files outside the repository without asking you, and Claude Code blocks actions that look risky or go beyond what your comments ask for. Your comments and extra instructions count as the request, so anything they ask for is allowed, including commands that delete files or send data elsewhere. Use **Ask me** when you want to approve each step yourself.

redline remembers your choice in this browser. To make auto mode the default, set `claude.permissionMode` to `"auto"` in the config.

In all three ways of handing over a review, Claude reads the comments with `redline list`. The comments don't live in the repository, so Claude can't find them by browsing files.

## Let Claude review the changes

Claude can review the changes too, and flag what it finds as comments for you. It doesn't edit any files during a review.

- **In redline:** open the ⋯ menu and click **Review with Claude**, or click **Send to Claude** and pick **Review the changes**. Optionally say what to focus on, then click **Start review**. Claude's comments appear on the page as it works.
- **In Claude Code:** run `/redline-review`. Install the slash command once:
  ```bash
  mkdir -p ~/.claude/commands && cp ~/dev/private/redline/claude/commands/redline-review.md ~/.claude/commands/
  ```
- **Anywhere else:** open the ⋯ menu, click **Copy review prompt for Claude**, and paste it into a Claude Code session.

Claude's comments have a purple edge, a **Claude** tag and a kind: **Issue** (a bug or risk), **Suggestion**, **Question** or **Nit**. Press `n` to step through them. For each one:

- To dismiss it, click **Resolve** or **Delete**.
- To answer or push back, click **Reply**.
- To have it fixed, leave it open and click **Send to Claude** with **Fix my comments**. Claude treats its own open flags as requests, and reads your replies to them.

Claude runs `redline list` first, so it doesn't repeat comments that are already there when you review again. Review history leaves Claude's comments out of **Summarize with Claude**, so the report covers only the feedback you give.

With **Ask me**, a review can read the repositories under review, and asks you before it runs any other command. With **Auto mode**, it can also run read-only commands, such as your tests, without asking.

## Sketches

When code is easier to show than describe, draw it in [imagination](../imagination) and hand the sketch to Claude with the review. Both hubs have to be running. redline starts imagination when you need it, if imagination is installed.

- **Attach a sketch to the review:** open the ⋯ menu, click **Attach a sketch**, and draw a new one or pick an existing one. Attached sketches show at the top of the review. Click **Remove from review** to take one off. The sketch stays in imagination.
- **Draw from a comment:** click **Sketch** on a comment. A new sketch opens in imagination, linked to that comment. Its thumbnail shows in the comment and updates as you draw.
- **Hand them to Claude:** `redline list` and `REVIEW.md` list the sketches and tell Claude to read them with imagination's `read_sketch` tool. **Send to Claude** runs get imagination's tools, so Claude can look at the sketches and reply on them. Pick **Build the sketches** in the Claude panel to have Claude build what the attached sketches show.

You can also start a build from imagination: click **Send to Claude** on the sketch, pick **Build it in a repository**, and pick the repository. The review opens here with the run in the Claude panel.

Sketches aren't available in review sets or in Docker. Finishing a review removes its sketches from the review, but they stay in imagination.

## Screens

When a change affects how pages look, open **Screens** in the top bar. redline screenshots the pages with Chrome (headless, with its own profiles under `~/.redline/browser`), so you can compare them and comment on what you see.

1. **Set up the app.** Enter the URL your app runs on, for example `http://localhost:3000`. To compare against the old code, also enter a reference URL such as your staging host.
2. **Add logins** for pages that need someone signed in. A login has a name, the sign-in page URL, a username and a password, and optionally a project so it's offered only in that repository. redline finds the sign-in form by itself; fill in the selectors only when it can't. Only you can read the logins file, `~/.redline/logins.json`. Passwords never leave redline: Claude sees only the login's id and username.
3. **Add pages:** a path, a name, a login and a window size. Click **Suggest with Claude** to have Claude read the diff, work out which pages it changes and suggest them with the right login. Click **Add** on the suggestions you want.
   For a modal, a tab or a menu that opens only after a click, add **Steps before the screenshot**, one per line: `click text:New client`, `wait .modal`, `type #name = Acme`, `press Enter`, `hover .menu` or `wait 500`. A selector is CSS or `text:` followed by the visible text. Enter a selector in **Capture only this element** to capture just the modal. Claude adds steps to its suggestions when a change is only visible after a click, and tries them first.
4. **Click Capture pages.** If a page shows a sign-in form, redline signs in with the page's login and tries again. Each capture is kept, so capture again after a change and pick what to **Compare with**: an earlier capture or a reference capture. View the two **side by side**, with a **slider**, or as a **difference** that lights up only what changed.
5. **Compare with a sketch:** give a page a target sketch from imagination in its settings, or pick **Draw a new sketch**. Then pick **Target sketches** in **Compare with** to see the sketch next to the screenshot. Claude reads a page's target sketch when it works on a screenshot comment or looks at the screenshots.
6. **Comment** by dragging across a screenshot to mark a region, or click **Comment on the page**. Screenshot comments show in the review like any other, and **Send to Claude** hands them over with the image and the marked region. Claude can recapture the page to check its fix.
7. **Click Look with Claude** to have Claude look at the screenshots and flag visual problems on them.

From the command line, and for Claude Code:

- `redline shots` lists the pages and captures with the path of every image.
- `redline shots capture [--page <id>] [--reference]` takes new screenshots.
- `redline shots url <url> --login <id> [--step <step>]... [--only <selector>]` screenshots any URL, signed in, after running the steps.
- `redline logins` lists the logins for the repository, without passwords.
- `redline comment --shot <capture>/<page>@x,y,w,h '<text>'` flags something on a screenshot.

Finishing a review deletes its captures but keeps the page list. Screens aren't available in Docker, because they need Chrome on your Mac.

## Demo

To see everything redline does on a small example, run:

```bash
node ~/dev/private/redline/demo/seed.js
```

It creates `~/dev/redline-demo`, a small task board with one commit and uncommitted changes, and fills its review with comments from you and Claude, replies, sketches in imagination, and screenshots of the last commit and the changes. Start imagination first so the sketches are created. Run it again with `--reset` to start over. To take new screenshots, run `node ~/dev/private/redline/demo/serve.js` so both versions of the app are running.

## Review rounds

Sending a review to Claude starts a new round automatically. To start one yourself, open the ⋯ menu and click **Start a new review round**. Then pick **Since round N** from the dropdown in the top bar to see only what changed after that point. Lines removed in that view show the round's version, so comment on removed lines from **All changes**.

## History

When you're done, open the ⋯ menu and click **Finish review**. This archives every comment to `~/.redline/history/` and clears the review. **Clear resolved comments** archives only the resolved ones.

**Review history** (in the ⋯ menu) lists past reviews across all repositories, with search. Click **Summarize with Claude** to get a report of the feedback you give most often, with rules you can paste into CLAUDE.md. The report is saved to `~/.redline/patterns.md`.

## Where things are stored

Everything lives under `~/.redline/` (move it with `REDLINE_HOME`):

| Path | What |
|---|---|
| `repos/<name>-<hash>/comments.json` | One repository's comments, viewed marks and current comparison. This is the source of truth. |
| `repos/<name>-<hash>/REVIEW.md` | The same comments as Markdown, as `redline list` prints them |
| `repos/<name>-<hash>/rounds/` | File snapshots for review rounds |
| `sets/` | Review sets |
| `hub.json`, `hub.log` | The running hub's address and token (readable only by you), and its log |
| `hub-extras.json` | Repositories added from outside the roots |
| `history/`, `patterns.md` | Archived reviews and the summary report |

Sketches live in imagination (`~/.imagination/`). redline stores only which sketches a review or comment points at, in `comments.json`.

Settings go in `~/.config/redline/config.json`. `<hash>` is taken from the repository's full path, so two checkouts with the same name don't share comments.

Comments follow their code. If the lines you commented on move, redline finds them again. If they change, the comment is marked **Outdated** and keeps a copy of the original snippet.

Resolving a comment also keeps a copy of its lines. If a later edit changes them, `redline list` lists the comment under **Changed since resolved**, so you can check that the fix survived. A comment that's reopened after being resolved is marked **Reopened**. Comments can't point at blank lines: anchor them on the line they're about.

The hub, the page and the `redline` commands take turns writing `comments.json` (they wait on `repos/<name>-<hash>/lock`), so a resolve or reply from Claude can't be lost while the page is saving.

### Config

```json
{
  "claude": {
    "bin": "claude",
    "permissionMode": "acceptEdits",
    "allowedTools": ["Bash(bundle exec rspec:*)", "Bash(bundle exec rubocop:*)"],
    "model": null
  }
}
```

## CLI

| Command | What it does |
|---|---|
| `redline [path] [--base <branch> \| --commit <sha>]` | Open a repository in the hub, starting the hub if needed (`--no-open`) |
| `redline together <path> <path>... [--name <name>]` | Review several repositories on one page |
| `redline start` / `stop` / `status` | Manage the background hub |
| `redline service install [--dry-run]` / `uninstall` / `status` | Let launchd keep the hub running |
| `redline hub [--roots a:b] [--host] [--port]` | Run the hub in the foreground (what Docker and launchd run) |
| `redline [path] --standalone` | Run a separate server for one repository in the foreground |
| `redline list` | Print the open comments as Markdown (`--ids` for one line per comment, `--json`, `--json --all`) |
| `redline resolve <id>...` | Mark comments as resolved |
| `redline reopen <id>...` | Reopen comments |
| `redline reply <id> <text>` | Reply to a comment (the author is `claude`; set another with `--as <name>`). Add `--resolve` to resolve it as well. |
| `redline path` | Print where the repository's `REVIEW.md` is stored |
| `redline diff [file...]` | Print the diff under review, the same one the page shows |
| `redline comment <file>[:<line>[-<end>]] <text>` | Add a comment (the author is `claude`; set another with `--as <name>`). Add `--old` for removed lines, `--kind issue\|suggestion\|question\|nit` (default `issue`), or use `--general` instead of a file. Leave out the text to read it from stdin. |

Add `-C <path>` to the comment commands to work on another repository.

## Develop

```bash
npm test
```

The tests include a check that redline leaves no trace in a repository. Keep it passing (see [CLAUDE.md](CLAUDE.md)).
