# redline

Review your git changes in the browser, leave line comments, and hand them to Claude Code.

redline runs only on your laptop. It listens on `127.0.0.1` only, and every API call needs a token generated when the server starts, so other sites open in your browser can't read or change your review. It has two dependencies: [highlight.js](https://highlightjs.org/), which highlights code on the server, and `@gitlab/fonts` (GitLab Sans and GitLab Mono, OFL), which the server serves itself. The page loads nothing from the internet.

## Install

```bash
cd ~/dev/private/redline && npm install && npm link
```

`npm link` puts `redline` on your `PATH`. To remove it, run `npm unlink -g redline`.

For the menu bar launcher, see [menubar/README.md](menubar/README.md).

## Review

In any git repository, run:

```bash
redline
```

The review page opens in your browser.

- **Choose what to review** with the button next to the repository name:
  - uncommitted changes against `HEAD` (the default)
  - everything on the branch since it left another branch, including uncommitted changes
  - a single commit

  From the command line, use `redline --base main` or `redline --commit <sha>`.
- **Comment** by clicking a line number, or the `+` that appears when you hover over a line. Shift-click another line number to cover a range. You can also comment on a whole file, or add a general comment from the ⋯ menu.
- **Suggest code:** in a line comment, click **± Suggest change** and edit the inserted block. Claude is told to apply it exactly.
- **Show more context** with the ↓ ↑ ↕ buttons between changes, or click the hunk header to show the whole gap.
- **Mark files as viewed** to collapse them. A file is un-ticked automatically if it changes again.
- **Shortcuts:** press `j` / `k` to move between files, `⌘Enter` to save a comment and `Esc` to cancel it.

Code is syntax-highlighted. The page notices when files change on disk, and picks up comments that Claude resolves or replies to.

## Hand the review to Claude Code

There are three ways to do this:

1. **Click Send to Claude.** redline runs Claude Code headless (`claude -p`) in the repository and streams what it does into a side panel. Claude can edit files and run `redline list`, `redline resolve` and `redline reply`. Nothing else is allowed unless you add it to `claude.allowedTools` in the config (see below). When it finishes, click **Show what Claude changed** to see only Claude's edits.
2. **Run `/redline` in Claude Code.** Install the slash command once:
   ```bash
   mkdir -p ~/.claude/commands && cp ~/dev/private/redline/claude/commands/redline.md ~/.claude/commands/
   ```
3. **Copy a prompt.** Open the ⋯ menu, click **Copy prompt for Claude**, and paste it into any Claude Code session.

## Review rounds

Sending a review to Claude starts a new round automatically. To start one yourself, open the ⋯ menu and click **Start a new review round**. Then pick **Since round N** from the dropdown in the top bar to see only what changed after that point. Lines removed in that view show the round's version, so comment on removed lines from **All changes**.

## History

When you're done, open the ⋯ menu and click **Finish review**. This archives every comment to `~/.redline/history/` and clears the review. **Clear resolved comments** archives only the resolved ones.

**Review history** (in the ⋯ menu) lists past reviews across all repositories, with search. Click **Summarize with Claude** to get a report of the feedback you give most often, with rules you can paste into CLAUDE.md. The report is saved to `~/.redline/patterns.md`.

## Where things are stored

| Path | What |
|---|---|
| `<repo>/.redline/comments.json` | Comments, viewed marks and the current comparison. This file is the source of truth. |
| `<repo>/.redline/REVIEW.md` | The comments as Markdown written for Claude Code. It's regenerated on every change. |
| `<repo>/.redline/rounds/` | File snapshots for review rounds |
| `<repo>/.redline/server.json` | Port and pid of a running server, used by the menu bar app |
| `~/.redline/history/`, `~/.redline/patterns.md` | Archived reviews and the summary report (move them with `REDLINE_HOME`) |
| `~/.config/redline/config.json` | Optional settings |

`.redline/` is added to `.git/info/exclude`, so it never shows up in `git status` or gets committed.

Comments follow their code. If the lines you commented on move, redline finds them again. If they change, the comment is marked **Outdated** and keeps a copy of the original snippet.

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
| `redline [path] [--base <branch> \| --commit <sha>]` | Start the review UI (`--port`, `--context`, `--no-open`) |
| `redline list` | Print the open comments as Markdown (`--json`, `--json --all`) |
| `redline resolve <id>...` | Mark comments as resolved |
| `redline reopen <id>...` | Reopen comments |
| `redline reply <id> <text>` | Reply to a comment (the author is `claude`; set another with `--as <name>`) |
| `redline path` | Print the path to `REVIEW.md` |

Add `-C <path>` to run any command against another repository.

## Develop

```bash
npm test
```
