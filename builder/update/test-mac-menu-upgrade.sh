#!/bin/sh
# macOS menu-upgrade acceptance stand-in (D15 rev13) — a local fake OBS that
# publishes a fake "alpha.36" re-stamped from a freshly built dmg, so the
# installed app's menu 下载更新 click runs the REAL full chain (pinned
# re-check → curl download → streamed sha256 → darwin-install → relaunch)
# against a fake channel. Nothing on the real OBS is touched.
#
# Usage (after the real dmg exists in builder/out/<V>/):
#   bash builder/update/test-mac-menu-upgrade.sh <V>          # e.g. 0.0.1-alpha.35
#
# What it does:
#   1. mounts the built dmg read-only, copies AI Shell.app out, re-stamps
#      Resources/aishell-version to a FAKE-NEWER version (alpha.N+1 of <V>),
#      packs a NEW dmg from it + its sha256 sidecar;
#   2. lays out <workdir>/pkg/{fake-new,latest}/ with update.json pointing
#      at the fake dmg, starts python http.server on 127.0.0.1:18766;
#   3. prints the ONE manual step left: with the REAL <V> app installed in
#      /Applications, launch it with AISHELL_BUCKET_BASE exported, click
#      Application → Check for Updates… → 下载更新, and watch:
#      notification → app quits → dmg mounts → app reopens as the fake-new
#      version (About → 应用版本 shows it);
#   4. on Ctrl-C: server stops, workdir kept for log inspection
#      (~/Library/Application Support/AI Shell/upgrade-*.log carries the
#      install chain's own log).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
DIST_REPO="$(cd "$HERE/../.." && pwd)"
V="${1:?usage: test-mac-menu-upgrade.sh <version> (e.g. 0.0.1-alpha.35)}"
DMG="$DIST_REPO/builder/out/$V/ai-shell-mac-x64.dmg"
[ -f "$DMG" ] || { echo "no dmg at $DMG — build $V first" >&2; exit 1; }

[ "$(uname -s)" = "Darwin" ] || { echo "macOS-only acceptance" >&2; exit 1; }

# Fake-newer version: alpha.N → alpha.(N+1) (the channel convention).
FAKE_NEW="$(printf '%s' "$V" | python3 -c '
import sys, re
v = sys.stdin.read().strip()
m = re.match(r"^(.*?)(\d+)$", v)
print(m.group(1) + str(int(m.group(2)) + 1) if m else "")')"
[ -n "$FAKE_NEW" ] || { echo "cannot derive a newer sibling of $V" >&2; exit 1; }
echo "fake channel version: $FAKE_NEW (from $V)"

WORK="$(mktemp -d /tmp/aishell-mac-acceptance.XXXXXX)"
PKG="$WORK/pkg"
mkdir -p "$PKG/$FAKE_NEW" "$PKG/latest"
trap 'echo; echo "server stopped — workdir kept: $WORK"; kill $SERVER_PID 2>/dev/null || true' INT TERM

# 1. re-stamp: mount the real dmg read-only, copy the bundle, bump the version.
MOUNT="$(hdiutil attach -nobrowse -readonly "$DMG" | tail -n1 | awk -F'\t' '{print $NF}' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
[ -d "$MOUNT/AI Shell.app" ] || { echo "dmg has no AI Shell.app" >&2; exit 1; }
STAMP="$WORK/stamp"
ditto "$MOUNT/AI Shell.app" "$STAMP/AI Shell.app"
hdiutil detach "$MOUNT" >/dev/null 2>&1 || true
printf '%s\n' "$FAKE_NEW" > "$STAMP/AI Shell.app/Contents/Resources/aishell-version"
hdiutil create -quiet -srcfolder "$STAMP" -format UDZO "$PKG/$FAKE_NEW/ai-shell-mac-x64.dmg"
rm -rf "$STAMP"
SHASUM="$(shasum -a 256 "$PKG/$FAKE_NEW/ai-shell-mac-x64.dmg" | cut -d' ' -f1)"
printf '%s  ai-shell-mac-x64.dmg\n' "$SHASUM" > "$PKG/$FAKE_NEW/ai-shell-mac-x64.dmg.sha256"

# 2. feed: latest/ + the version dir (channel coherence, refresh-feeds law).
cat > "$PKG/$FAKE_NEW/update.json" <<EOF
{
  "format": 1,
  "channel": "$FAKE_NEW",
  "version": "$FAKE_NEW",
  "releasedAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "targets": {
    "mac-x64": {
      "url": "ai-shell-mac-x64.dmg",
      "sha256": "$SHASUM"
    }
  }
}
EOF
cp "$PKG/$FAKE_NEW/update.json" "$PKG/latest/update.json"
cp "$PKG/$FAKE_NEW/ai-shell-mac-x64.dmg" "$PKG/latest/"
cp "$PKG/$FAKE_NEW/ai-shell-mac-x64.dmg.sha256" "$PKG/latest/"

# 3. serve.
PORT=18766
python3 -m http.server --directory "$PKG" --bind 127.0.0.1 "$PORT" >/dev/null 2>&1 &
SERVER_PID=$!
sleep 1
kill -0 "$SERVER_PID" 2>/dev/null || { echo "server failed to start" >&2; exit 1; }

echo
echo "=================================================================="
echo " fake OBS is LIVE: http://127.0.0.1:$PORT  (workdir: $WORK — the server root IS pkg/, do NOT add /pkg to the base)"
echo "=================================================================="
echo
echo "Manual acceptance steps (real GUI, real chain):"
echo "  1. Install the REAL $V app first if not already (rm first: cp -R into an"
echo "     existing destination nests the bundle):"
echo "     hdiutil attach '$DMG' && rm -rf '/Applications/AI Shell.app' && ditto '<mounted>/AI Shell.app' '/Applications/AI Shell.app' && hdiutil detach '<mounted>'"
echo "  2. Launch it pointed at the fake bucket (direct exec — env inheritance"
echo "     is guaranteed; open -a may skip env on an already-running app):"
echo "     AISHELL_BUCKET_BASE=http://127.0.0.1:$PORT '/Applications/AI Shell.app/Contents/MacOS/AI Shell' &"
echo "  3. Menu: Application → Check for Updates…"
echo "     expect: 发现新版本 $FAKE_NEW dialog → click 下载更新"
echo "  4. Watch: notification (background download) → app stays usable →"
echo "     notification (install) → app quits → dmg mounts → app REOPENS"
echo "     as $FAKE_NEW."
echo "  5. Verify: Application → About AI Shell → 应用版本 $FAKE_NEW"
echo "     install log: ~/Library/Application\\ Support/AI\\ Shell/upgrade-*.log"
echo "     state dir must be OUTSIDE the bundle:"
echo "     ls '/Applications/AI Shell.app/Contents/.aishell-update' 2>&1  # must NOT exist"
echo
echo "Ctrl-C to stop the server (workdir kept for inspection)."
wait $SERVER_PID
