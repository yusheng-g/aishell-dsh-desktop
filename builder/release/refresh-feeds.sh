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
# Requires: hcloud obs configured (channel bucket aishell, pkg/ layout —
# moved off the old team bucket aicore 2026-10-19).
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
# "/pkg/<V>/<file>" resolves correctly from every channel dir AND from
# the local verify stand-in (same root shape).
REWRITTEN=$(mktemp /tmp/aishell-feed-rewrite-XXXXXX.json)
python3 - "$FEED" "$REWRITTEN" "$V" <<'PYEOF'
import json, sys
src, dst, version = sys.argv[1], sys.argv[2], sys.argv[3]
feed = json.load(open(src))
for target in feed.get('targets', {}).values():
    if isinstance(target, dict) and isinstance(target.get('url'), str):
        name = target['url'].rsplit('/', 1)[-1]
        target['url'] = f"/pkg/{version}/{name}"
json.dump(feed, open(dst, 'w'), indent=2)
PYEOF
FEED="$REWRITTEN"
trap 'rm -f "$REWRITTEN"' EXIT

BASE="https://aishell.obs.cn-north-4.myhuaweicloud.com/pkg"
# Sweep every version dir currently on the bucket:
#   - HISTORICAL dirs take the rewritten feed wholesale (they only point at
#     the release dir — one entry suffices, matching every other historical
#     dir).
#   - The RELEASE dir itself ($V) MERGES instead of being skipped. The old
#     skip assumed it "already carries the feed" — but the feed it carries
#     is whichever single-platform feed the FIRST machine to publish left
#     there (each machine's builder/out/$V/update.json holds only its own
#     target). Skipping meant the dir never gained the other platforms'
#     entries: 0.0.5 lost win-x64 for a day's manual-test window, 0.0.9
#     shipped with only the two Linux entries until a manual merge fixed
#     it. The merge keeps every existing entry byte-as-is and lets THIS
#     machine's rewritten entries win only for THIS machine's target(s) —
#     the same pull-merge-push law the latest/ feed obeys.
for d in $(hcloud obs ls obs://aishell/pkg/ 2>/dev/null | grep -oE 'pkg/[0-9][^/]+/' | sed 's|pkg/||;s|/||' | sort -u); do
  if [ "$d" = "$V" ]; then
    MERGED=$(mktemp /tmp/aishell-feed-merge-XXXXXX.json)
    curl -s --max-time 30 "$BASE/$d/update.json" -o "$MERGED" 2>/dev/null || echo '{}' > "$MERGED"
    REWRITTEN_COPY=$(mktemp /tmp/aishell-feed-myside-XXXXXX.json)
    cp "$FEED" "$REWRITTEN_COPY"
    python3 - "$MERGED" "$REWRITTEN_COPY" <<'PYMERGE'
import json, sys
remote_path, mine_path = sys.argv[1], sys.argv[2]
try:
    remote = json.load(open(remote_path))
except Exception:
    remote = {"format": 1, "channel": None, "version": None, "targets": {}}
mine = json.load(open(mine_path))
remote.setdefault('targets', {})
for name, target in mine.get('targets', {}).items():
    remote['targets'][name] = target
remote['format'] = mine.get('format', 1)
remote['version'] = mine.get('version')
remote['channel'] = mine.get('version')
remote['releasedAt'] = mine.get('releasedAt')
remote['changelog'] = mine.get('changelog')
json.dump(remote, open(remote_path, 'w'), indent=2, ensure_ascii=False)
PYMERGE
    hcloud obs cp "$MERGED" "obs://aishell/pkg/$d/update.json" -f -acl=public-read >/dev/null
    rm -f "$MERGED" "$REWRITTEN_COPY"
    echo "merged $d (kept existing entries, added this machine's)"
    continue
  fi
  hcloud obs cp "$FEED" "obs://aishell/pkg/$d/update.json" -f -acl=public-read >/dev/null
  echo "refreshed $d"
done

# Self-check: every dir + latest must now advertise V (uniform switch).
# Arch-agnostic (2026-10-19, arm64 field report): assert on EVERY target key
# the feed actually carries — hardcoding linux-x64 made a single-arch feed
# (arm64 published first, x64 not yet) KeyError into an all-✗ verdict and
# "FEED SWEEP INCOMPLETE" exit 1 while the sweep itself was correct. The
# sweep copies ONE feed to every dir, so all dirs show the same target set;
# assert that set version-by-version, self-relative for latest/$V and
# root-relative for historical dirs, per target.
FAIL=0
check_dir() {
  local d="$1" got targets t u shape
  got="$(curl -s --max-time 30 "$BASE/$d/update.json")" || got=""
  targets="$(printf '%s' "$got" | python3 -c '
import json, sys
try:
    f = json.load(sys.stdin)
    print(f["version"], " ".join(sorted(f.get("targets", {}))))
except Exception:
    print("MISSING")' 2>/dev/null || echo MISSING)"
  case "$targets" in
    MISSING) echo "  $d → MISSING ✗"; FAIL=1; return ;;
    "$V "*) ;;
    *) echo "  $d → $targets ✗"; FAIL=1; return ;;
  esac
  case "$d" in latest) shape=self-relative ;; "$V") shape=self-or-own-dir ;; *) shape=release-dir ;; esac
  for t in ${targets#"$V "}; do
    # url shape assert, arch-agnostic: latest = self-relative only (its own
    # bytes); the RELEASE dir = self-relative OR root-relative pointing at
    # ITSELF ("/pkg/<V>/..." — both resolve to this same dir, and the merge
    # branch rewrites this machine's entries in the root-relative shape, so
    # asserting self-relative-only fake-red the very entries the merge had
    # just written); historical dirs = root-relative to the release dir.
    u="$(printf '%s' "$got" | python3 -c "import json,sys; print(json.load(sys.stdin)['targets']['$t']['url'])" 2>/dev/null || echo BAD)"
    case "$u" in
      BAD|'') echo "  $d/$t url unreadable ✗"; FAIL=1 ;;
      /*) case "$shape" in
             self-relative) echo "  $d/$t url '$u' not self-relative ✗"; FAIL=1 ;;
             self-or-own-dir) case "$u" in "/pkg/$V/"*) ;; *) echo "  $d/$t url '$u' neither self-relative nor own-dir ✗"; FAIL=1 ;; esac ;;
             release-dir) case "$u" in "/pkg/$V/"*) ;; *) echo "  $d/$t url '$u' not release-dir ✗"; FAIL=1 ;; esac ;;
           esac ;;
      *) case "$shape" in
           release-dir) echo "  $d/$t url '$u' not release-dir (expected /pkg/$V/ prefix) ✗"; FAIL=1 ;;
           self-relative|self-or-own-dir) ;; # no leading slash — the self-relative shape
         esac ;;
    esac
  done
  echo "  $d → $V ($targets, urls $shape) ✓"
}
for d in $(hcloud obs ls obs://aishell/pkg/ 2>/dev/null | grep -oE 'pkg/[0-9][^/]+/' | sed 's|pkg/||;s|/||' | sort -u) latest; do
  check_dir "$d"
done
[ "$FAIL" = 0 ] || { echo "FEED SWEEP INCOMPLETE" >&2; exit 1; }
echo "all feeds → $V"
