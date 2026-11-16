#!/usr/bin/env bash
set -euo pipefail

MENUBAR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$MENUBAR/.." && pwd)"
APP="$MENUBAR/build/Redline.app"
CLI="${REDLINE_CLI:-$REPO/bin/redline}"

resolve_node() {
  if [[ -n "${REDLINE_NODE:-}" ]]; then
    echo "$REDLINE_NODE"
  elif command -v asdf >/dev/null 2>&1 && (cd "$REPO" && asdf which node) >/dev/null 2>&1; then
    (cd "$REPO" && asdf which node)
  else
    command -v node || true
  fi
}

NODE="$(resolve_node)"
if [[ -z "$NODE" ]]; then
  echo "warning: node not found; set \"node\" in ~/.config/redline/menubar.json" >&2
elif [[ "$NODE" == */shims/* ]]; then
  echo "warning: $NODE is a version-manager shim and may not work from a GUI app" >&2
fi

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"

swiftc \
  -O \
  -swift-version 6 \
  -parse-as-library \
  -target arm64-apple-macosx14.0 \
  -framework AppKit \
  -o "$APP/Contents/MacOS/Redline" \
  "$MENUBAR/RedlineMenuBar.swift"

PLIST="$APP/Contents/Info.plist"
cat > "$PLIST" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>Redline</string>
  <key>CFBundleExecutable</key>
  <string>Redline</string>
  <key>CFBundleIdentifier</key>
  <string>local.redline.menubar</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>Redline</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>0.1.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSMinimumSystemVersion</key>
  <string>14.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
  </dict>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>RedlineCLIPath</key>
  <string></string>
  <key>RedlineNodePath</key>
  <string></string>
</dict>
</plist>
PLIST
plutil -replace RedlineCLIPath -string "$CLI" "$PLIST"
plutil -replace RedlineNodePath -string "$NODE" "$PLIST"
plutil -lint "$PLIST" >/dev/null

codesign --force --sign - "$APP" >/dev/null 2>&1 || echo "warning: ad-hoc codesign failed" >&2

echo "Built $APP"
echo "  cli:  $CLI"
echo "  node: ${NODE:-(not found)}"
