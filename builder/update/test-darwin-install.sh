#!/bin/sh
# darwin-install subcommand test (A3/D15 rev13) — real hdiutil, fake bundle,
# pinned destination. Runs on macOS only.
#
#   sh builder/update/test-darwin-install.sh
#
# Covers: wait-for-exit (already-dead pid), mount parsing, /Applications
# override, bundle replace, dmg cleanup, log creation. Relaunch is pinned
# off (AISHELL_MAC_RELAUNCH=0); state goes to a throwaway dir.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d /tmp/aishell-darwin-install-test.XXXXXX)"
STATE="$WORK/state"
DEST="$WORK/Applications"
trap 'rm -rf "$WORK"' EXIT

[ "$(uname -s)" = "Darwin" ] || { echo "macOS-only test"; exit 1; }

# Old install at the destination: a bundle carrying the old version file.
mkdir -p "$DEST/AI Shell.app/Contents/Resources/aishell-update"
cp "$HERE/aishell-update.mjs" "$DEST/AI Shell.app/Contents/Resources/aishell-update/"
cp "$HERE/update-lib.mjs" "$DEST/AI Shell.app/Contents/Resources/aishell-update/"
printf '0.0.1-test.old\n' > "$DEST/AI Shell.app/Contents/Resources/aishell-version"
echo old > "$DEST/AI Shell.app/Contents/OLD-MARKER"

# New version: a dmg built from a fake bundle (real hdiutil create).
NEW="$WORK/new"
mkdir -p "$NEW/AI Shell.app/Contents/Resources"
printf '0.0.1-test.new\n' > "$NEW/AI Shell.app/Contents/Resources/aishell-version"
echo new > "$NEW/AI Shell.app/Contents/NEW-MARKER"
hdiutil create -quiet -srcfolder "$NEW" -format UDZO "$WORK/update.dmg"

# A pid that is already dead: spawn and reap a short-lived process.
sleep 0 &
DEAD_PID=$!
wait $DEAD_PID

# Run the subcommand exactly as the app would (node, pinned dest/state).
# /dev/null stdin keeps any accidental tty read from hanging the test.
AISHELL_STATE_DIR="$STATE" AISHELL_MAC_DEST_DIR="$DEST" AISHELL_MAC_RELAUNCH=0 \
  AISHELL_UPGRADE_LOCALE=zh \
  node "$HERE/aishell-update.mjs" darwin-install "$WORK/update.dmg" 0.0.1-test.new "$DEAD_PID" \
  >"$WORK/out.log" 2>&1 || { cat "$WORK/out.log"; echo "FAIL: subcommand exited non-zero"; exit 1; }

[ ! -e "$WORK/update.dmg" ] || { echo "FAIL: dmg not cleaned up"; exit 1; }
[ "$(cat "$DEST/AI Shell.app/Contents/Resources/aishell-version")" = "0.0.1-test.new" ] \
  || { echo "FAIL: version file not replaced"; exit 1; }
[ "$(cat "$DEST/AI Shell.app/Contents/NEW-MARKER")" = "new" ] \
  || { echo "FAIL: new bundle content missing"; exit 1; }
[ ! -e "$DEST/AI Shell.app/Contents/OLD-MARKER" ] \
  || { echo "FAIL: old bundle content survived"; exit 1; }
[ -d "$STATE" ] || { echo "FAIL: state dir not created"; exit 1; }
LOG="$(find "$STATE" -name 'upgrade-*.log' | head -1)"
[ -n "$LOG" ] && grep -q "installed: 0.0.1-test.new" "$LOG" \
  || { echo "FAIL: install not logged"; exit 1; }

echo "PASS: darwin-install (mount/replace/cleanup/log)"
