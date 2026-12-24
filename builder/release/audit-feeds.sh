#!/usr/bin/env bash
# Domain feed audit: verify EVERY channel dir's feed against the
# authoritative sidecar of the dir each entry resolves to.
#
# Born from two live incidents (2026-11-30, the 0.0.9 release):
#   1. the feed sweep had dropped the release dir's mac/win entries —
#      the dir carried the artifacts but the feed named only the Linux
#      targets, so a platform-pinned user reading that dir saw "no new
#      version";
#   2. win/mac artifacts were never rebuilt for the release and silently
#      carried the previous version's bytes — every feed entry matched
#      its sidecar (self-consistent), and only a domain-wide view asking
#      "does this sha equal the previous release's sha?" surfaces it.
#
# Two run points, two powers (run BOTH across a release):
#   PRE-SWEEP (before refresh-feeds flips the historical dirs): every dir
#     still advertises its own version, so each OTHER version dir's feed
#     is a real previous-release archive — a sha that equals a previous
#     release's sha means that platform's artifact was never rebuilt.
#     Run: bash builder/release/audit-feeds.sh <version> --pre-sweep
#   POST-SWEEP (after the sweep): the domain-wide BAD check — every
#     entry's sha equals the sidecar of the dir it resolves to. The
#     stale check is structurally blind here (the sweep overwrote the
#     old feeds' shas), which is why the pre-sweep run exists.
# The audit never modifies anything: it names the bad dirs and exits 1.
#
# Usage: bash builder/release/audit-feeds.sh <version> [--pre-sweep]
set -euo pipefail

V="${1:?usage: audit-feeds.sh <version> [--pre-sweep]}"
PRESWEEP=0
[ "${2:-}" = "--pre-sweep" ] && PRESWEEP=1
BASE="https://aishell.obs.cn-north-4.myhuaweicloud.com/pkg"

FILES="linux-x64:ai-shell-linux-x64.AppImage linux-arm64:ai-shell-linux-arm64.tar.gz mac-x64:ai-shell-mac-x64.dmg mac-arm64:ai-shell-mac-arm64.dmg win-x64:ai-shell-win-x64-setup.exe"

FAIL=0
for d in latest $(hcloud obs ls obs://aishell/pkg/ 2>/dev/null | grep -oE 'pkg/[0-9][^/]+/' | sed 's|pkg/||;s|/||' | sort -u); do
  # Two resolution roots per entry: the dir the feed LIVES in
  # (self-relative entries) and the dir the feed POINTS at
  # (root-relative entries resolve to the version dir).
  # A third anchor: the PREVIOUS release's shas, when they are known
  # locally (builder/out/<other>/update.json), are reported as
  # STALE — same bytes as an older release means this platform's
  # artifact was never rebuilt; the feed is internally consistent
  # and only the cross-version view exposes it.
  curl -fsSL --max-time 20 "$BASE/$d/update.json" -o /tmp/audit-feed-$$.json 2>/dev/null || { echo "  $d → FEED UNREADABLE ✗"; FAIL=1; continue; }
  python3 - "$d" /tmp/audit-feed-$$.json "$PRESWEEP" <<'PYEOF'
import json, sys, os, glob, urllib.request

d, feed_path, presweep = sys.argv[1], sys.argv[2], (sys.argv[3] == "1")
base = "https://aishell.obs.cn-north-4.myhuaweicloud.com/pkg"
feed = json.load(open(feed_path))
ver = feed.get("version", "?")
dirurl = f"{base}/{d}"
refdir = f"{base}/{ver}"
files = {
    "linux-x64": "ai-shell-linux-x64.AppImage",
    "linux-arm64": "ai-shell-linux-arm64.tar.gz",
    "mac-x64": "ai-shell-mac-x64.dmg",
    "mac-arm64": "ai-shell-mac-arm64.dmg",
    "win-x64": "ai-shell-win-x64-setup.exe",
}

# Previous-release sha map, for stale-artifact detection: every OTHER
# version dir's feed on the channel (the full-platform archive lives on
# OBS, not in any single machine's builder/out — a local-only map went
# blind on exactly the platforms that machine never built, which is the
# whole point of this check).
import subprocess
prev = {}
listing = subprocess.run(["hcloud", "obs", "ls", "obs://aishell/pkg/"],
                         capture_output=True, text=True, timeout=120).stdout
import re as _re
for other_v in _re.findall(r"pkg/([0-9][^/\s]+)/", listing):
    if other_v == ver:
        continue
    try:
        other = json.load(urllib.request.urlopen(f"{base}/{other_v}/update.json", timeout=15))
    except Exception:
        continue
    if not presweep and other.get("version") == ver:
        # Post-sweep, historical dirs advertise the CURRENT version —
        # their entries are this release's shas, not a previous
        # release's; pre-sweep (or a dir another machine has not yet
        # swept) is the only source of real previous-release shas.
        continue
    for k, t in other.get("targets", {}).items():
        prev.setdefault(t.get("sha256"), f"{k}@{other_v}")

bad, stale = [], []
for k, t in feed.get("targets", {}).items():
    if k not in files:
        bad.append(f"{k}(unknown-target)")
        continue
    # The feed's own url is the filename authority — the linux-x64 product
    # moved from tar.gz to AppImage, and each era's feed names the file it
    # actually serves (the map above stays the TARGET whitelist).
    fname = (t.get("url") or files[k]).rsplit("/", 1)[-1]
    ok = False
    for root in (dirurl, refdir):
        try:
            side = urllib.request.urlopen(f"{root}/{fname}.sha256", timeout=15).read().decode().split()[0]
            ok = ok or side == t.get("sha256")
        except Exception:
            pass
    if not ok:
        bad.append(k)
    elif t.get("sha256") in prev:
        stale.append(f"{k}={prev[t['sha256']]}")

verdict = "OK" if not bad and not stale else "✗"
if bad:
    verdict += " BAD:" + ",".join(bad)
if stale:
    verdict += " STALE:" + ",".join(stale)
print(f"  {d} -> {ver} | {len(feed.get('targets', {}))} targets | {verdict}")
# BAD always fails; STALE fails only in the pre-sweep run, where the
# previous-release archive is actually visible.
sys.exit(1 if bad or (stale and presweep) else 0)
PYEOF
  [ $? = 0 ] || FAIL=1
  rm -f /tmp/audit-feed-$$.json
done

[ "$FAIL" = 0 ] || { echo "FEED AUDIT FAILED" >&2; exit 1; }
echo "all feeds verified against sidecars ($V)"
