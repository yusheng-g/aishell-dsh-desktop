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

V="${1:?usage: refresh-feeds.sh <version>}"
FEED="builder/out/$V/update.json"
[ -f "$FEED" ] || { echo "no feed at $FEED — build $V first" >&2; exit 1; }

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
  GOT=$(curl -s "$BASE/$d/update.json" | python3 -c "import json,sys; print(json.load(sys.stdin)['version'])" 2>/dev/null || echo MISSING)
  [ "$GOT" = "$V" ] && echo "  $d → $V ✓" || { echo "  $d → $GOT ✗"; FAIL=1; }
done
[ "$FAIL" = 0 ] || { echo "FEED SWEEP INCOMPLETE" >&2; exit 1; }
echo "all feeds → $V"
