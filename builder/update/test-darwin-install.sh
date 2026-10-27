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

# --- leg 2: relaunch env law (2026-10-27 incident regression) ------------------
# darwin-install runs with the env the app's D15 spawn would give it
# (ELECTRON_RUN_AS_NODE=1 + the AISHELL_* pins). The dmg carries a probe
# bundle whose "executable" is a shell script dumping its LAUNCH
# environment: `open` must hand it a scrubbed env. Pre-fix,
# ELECTRON_RUN_AS_NODE=1 leaked through LaunchServices and the relaunched
# app booted as bare node (instant exit, no window) — the alpha.39→40
# no-relaunch incident, reproduced here without a real Electron app.
ENVLOG="$WORK/launch-env.txt"
rm -f "$ENVLOG"
PROBE="$WORK/probe"
PROBE_ID="$(date +%s)$RANDOM"
mkdir -p "$PROBE/AI Shell.app/Contents/MacOS"
printf '#!/bin/sh\nenv > "%s"\n' "$ENVLOG" > "$PROBE/AI Shell.app/Contents/MacOS/probe"
chmod +x "$PROBE/AI Shell.app/Contents/MacOS/probe"
cat > "$PROBE/AI Shell.app/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>com.aishell.envprobe.$PROBE_ID</string>
  <key>CFBundleExecutable</key><string>probe</string>
  <key>CFBundleName</key><string>AI Shell</string>
</dict>
</plist>
EOF
hdiutil create -quiet -srcfolder "$PROBE" -format UDZO "$WORK/update2.dmg"

# A fresh dead pid for the wait-for-exit step.
sleep 0 &
DEAD_PID=$!
wait $DEAD_PID

# AISHELL_MAC_RELAUNCH deliberately UNSET — this leg exercises the real
# relaunch path. Destination stays pinned to the throwaway dir.
ELECTRON_RUN_AS_NODE=1 AISHELL_UPGRADE_LOCALE=zh AISHELL_MAC_DEST_DIR="$DEST" \
  AISHELL_STATE_DIR="$STATE" \
  node "$HERE/aishell-update.mjs" darwin-install "$WORK/update2.dmg" 0.0.1-test.new "$DEAD_PID" \
  >"$WORK/out2.log" 2>&1 || { cat "$WORK/out2.log"; echo "FAIL: leg-2 subcommand exited non-zero"; exit 1; }

[ -f "$ENVLOG" ] || { echo "FAIL: probe never launched — open refused the script bundle?"; cat "$WORK/out2.log"; exit 1; }
for VAR in ELECTRON_RUN_AS_NODE AISHELL_UPGRADE_LOCALE AISHELL_MAC_RELAUNCH AISHELL_MAC_DEST_DIR AISHELL_STATE_DIR; do
  ! grep -q "^$VAR=" "$ENVLOG" || { echo "FAIL: $VAR leaked into the relaunched app"; exit 1; }
done
grep -q '^HOME=' "$ENVLOG" || { echo "FAIL: scrub dropped legitimate env (HOME)"; exit 1; }
# The lsappinfo confirm probe matches ANY running app named "AI Shell" —
# on a dev machine the real app may be running (attempt 1 confirms), on a
# clean VM the probe bundle never registers (3 misses). Either way the
# retry loop must leave a verdict line; only a silent gauge matches none.
LOG2="$(find "$STATE" -name 'upgrade-*.log' | sort | tail -1)"
grep -Eq 'relaunch (confirmed|attempt 1 not confirmed)' "$LOG2" \
  || { echo "FAIL: relaunch loop left no verdict in $LOG2"; exit 1; }

echo "PASS: darwin-install (relaunch env scrub + attempt diagnostics)"
