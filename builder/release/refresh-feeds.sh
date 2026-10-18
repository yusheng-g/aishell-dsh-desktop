#!/usr/bin/env bash
# Refresh EVERY historical version dir's feed to the current release (the
# publish discipline born from two field incidents, 2026-10-17):
#   1. a pinned user on the PREVIOUS current version (18) could not see 19 —
#      the 18-dir feed was never refreshed by the 19 release;
#   2. earlier, pinned 13-17 users were stranded the same way.
# The law: a release refreshes ALL version dirs indiscriminately — "old" and
# "just-retired-current" alike — plus latest; the feed is the switch that
# must flip LAST and uniformly.
#
# Usage: bash builder/release/refresh-feeds.sh <version>   (e.g. 0.0.1-alpha.19)
# Requires: hcloud obs configured (team bucket aicore).
set -euo pipefail

# Anchor at THIS script's location, never the caller's CWD: the feed input
# used to be the relative "builder/out/$V/update.json", so a run started
# from anywhere else died with a misleading "no feed — build first" AFTER
# the caller had already uploaded everything (live-proven 2026-10-18; the
# release.sh wrapper works around it with an explicit cd, but a manual
# run must be safe on its own too).
HERE="$(cd "$(dirname "$0")" && pwd)"
DIST_REPO="$(cd "$HERE/../.." && pwd)"

V="${1:?usage: refresh-feeds.sh <version>}"
FEED="$DIST_REPO/builder/out/$V/update.json"
[ -f "$FEED" ] || { echo "no feed at $FEED — build $V first" >&2; exit 1; }

# Historical-dir feeds rewrite the url to a ROOT-RELATIVE path pointing at the
# RELEASE's own dir (2026-10-17 review finding): the generated feed's url is
# self-relative ("ai-shell-linux-x64.tar.gz") — resolved against the FEED'S OWN
# directory. Copied as-is into an old dir, it advertises the NEW version's sha
# but resolves to the OLD dir's tarball — the old bytes fail the new checksum.
# The launcher path never trips this (it pins AISHELL_CHANNEL to the feed
# version and downloads from that dir), but the module's download subcommand
# and any feed-direct consumer would fail or be misled. Root-relative
# "/aishell/<V>/<file>" resolves correctly from every channel dir AND from
# the local verify stand-in (same root shape).
REWRITTEN=$(mktemp /tmp/aishell-feed-rewrite-XXXXXX.json)
python3 - "$FEED" "$REWRITTEN" "$V" <<'PYEOF'
import json, sys
src, dst, version = sys.argv[1], sys.argv[2], sys.argv[3]
feed = json.load(open(src))
for target in feed.get('targets', {}).values():
    if isinstance(target, dict) and isinstance(target.get('url'), str):
        name = target['url'].rsplit('/', 1)[-1]
        target['url'] = f"/aishell/{version}/{name}"
json.dump(feed, open(dst, 'w'), indent=2)
PYEOF
FEED="$REWRITTEN"
trap 'rm -f "$REWRITTEN"' EXIT

# Sweep every version dir currently on the bucket:
for d in $(hcloud obs ls obs://aicore/aishell/ 2>/dev/null | grep -oE 'aishell/[0-9][^/]+/' | sed 's|aishell/||;s|/||' | sort -u); do
  [ "$d" = "$V" ] && continue   # the release dir itself already carries the feed
  hcloud obs cp "$FEED" "obs://aicore/aishell/$d/update.json" -f -acl=public-read >/dev/null
  echo "refreshed $d"
done

# Self-check: every dir + latest must now advertise V (uniform switch):
BASE="https://aicore.obs.cn-north-4.myhuaweicloud.com/aishell"
FAIL=0
for d in $(hcloud obs ls obs://aicore/aishell/ 2>/dev/null | grep -oE 'aishell/[0-9][^/]+/' | sed 's|aishell/||;s|/||' | sort -u) latest; do
  GOT=$(curl -s "$BASE/$d/update.json" | python3 -c "import json,sys; f=json.load(sys.stdin); print(f['version'], f['targets']['linux-x64']['url'])" 2>/dev/null || echo MISSING)
  case "$d" in
    latest|"$V")
      # latest AND the release dir keep the SELF-relative url — their own dirs
      # carry the current tarball, so self-relative lands on the right bytes.
      case "$GOT" in
        "$V ai-shell-linux-x64.tar.gz") echo "  $d → $V (self-relative) ✓" ;;
        *) echo "  $d → $GOT ✗"; FAIL=1 ;;
      esac ;;
    *)
      case "$GOT" in
        "$V /aishell/$V/ai-shell-linux-x64.tar.gz") echo "  $d → $V (release-dir url) ✓" ;;
        *) echo "  $d → $GOT ✗"; FAIL=1 ;;
      esac ;;
  esac
done
[ "$FAIL" = 0 ] || { echo "FEED SWEEP INCOMPLETE" >&2; exit 1; }
echo "all feeds → $V"
