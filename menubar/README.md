# Redline menu bar app

A macOS menu bar app that lists the git repos with uncommitted changes or open review comments, and opens them in the redline hub: one background server that serves every repo.

The app never writes anything inside your repos. It only runs a read-only `git status --no-optional-locks` in each one. All redline state lives in `~/.redline/` (or `$REDLINE_HOME`):

- `hub.json`: the address of the running hub
- `repos/<name>-<hash>/comments.json`: review comments for each repo

## Build

```sh
./menubar/build.sh
```

This compiles `menubar/RedlineMenuBar.swift` with `swiftc` into `menubar/build/Redline.app`. The build bakes two absolute paths into `Info.plist`:

- the CLI: `<repo>/bin/redline` (set `REDLINE_CLI` to override)
- the node binary: `asdf which node` if asdf is installed, otherwise `command -v node` (set `REDLINE_NODE` to override)

Rebuild after you switch node versions, or set `"node"` in the config.

## Run

```sh
open menubar/build/Redline.app
```

To start it at login, copy it to `/Applications`, then add it in System Settings → General → Login Items:

```sh
cp -R menubar/build/Redline.app /Applications/
```

To check discovery without the UI, run the binary with `--dump`. It prints the hub status, then every repo it finds with its change count, open comment count and store key, then exits:

```sh
menubar/build/Redline.app/Contents/MacOS/Redline --dump
```

## Menu

The top of the menu shows whether the hub is running, and where.

- **Open all repositories**: opens the hub's repo list in your browser. If the hub isn't running, the app runs `redline start` first and waits up to 5 seconds for it.
- **Stop hub**: runs `redline stop`. It only appears for a hub this machine started in the background. A hub running in Docker or kept alive by launchd has to be stopped there.

Each repo shows its changed files and open comments, for example `shop-api — 7 files · 2 comments`. Repos with open comments are listed even when they have no changes. Point at a repo to see:

- **Open review**: opens the repo in the running hub, or runs `redline open <repo>` to start the hub and open it.
- **Reveal in Finder** and **Copy path**.

## Config

The app creates `~/.config/redline/menubar.json` on first launch:

```json
{
  "roots": ["~/dev"],
  "node": null,
  "cli": null
}
```

- `roots`: folders to search for git repos (up to 4 levels deep; `node_modules`, `vendor`, `tmp` and hidden folders are skipped).
- `node`, `cli`: absolute paths that override the values baked in at build time. Leave them `null` to use the build-time values.

Click **Edit settings…** in the menu to open the file, and click **Refresh** to apply your changes. Output from the commands the app runs goes to `~/Library/Logs/redline/hub.log`; click **Open logs folder** to see it.
