# Redline menu bar app

A macOS menu bar app that lists the git repos with uncommitted changes and starts or opens a redline review for each one.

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

To check discovery without the UI, run the binary with `--dump`. It prints every repo it finds and its change count, then exits:

```sh
menubar/build/Redline.app/Contents/MacOS/Redline --dump
```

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

Click **Edit settings…** in the menu to open the file, and click **Refresh** to apply your changes. Server logs go to `~/Library/Logs/redline/<repo>.log`; click **Open logs folder** to see them.
