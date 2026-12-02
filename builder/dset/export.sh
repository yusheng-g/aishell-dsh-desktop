#!/usr/bin/env bash
# export.sh - worktree-to-patch sync (the 2026-11-11 lesson: a worktree edit
# that never re-cuts its patch is invisible to every fresh clone).
#
# Usage: export.sh <base-repo> <patch-name|--all> [--keep <worktree>]
#
# Method (per-patch snapshots): patch i's content is the diff between two
# consecutive chain states, both built inside ONE throwaway worktree:
#   treeA = patch 1..i-1 applied, treeB = patch 1..i applied.
# The diff is restricted to patch i's file set, so a later patch touching the
# same file can never leak into an earlier patch (the 2026-12-02 regression:
# linux-support and brand share package.json, and the old checkpoint->keep
# diff absorbed the brand edit into linux-support, breaking welcome replay).
# After every export the full chain is replayed on a fresh throwaway and must
# be byte-identical to the keep worktree on every patch file - a mismatch aborts.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
DIST_REPO="$(cd "$HERE/../.." && pwd)"
BASE_REPO="${1:?arg1 = base repo}"
KEEP="${DIST_REPO}/../aishell-base-worktree"
TARGET_PATCH="${2:?arg2 = patch name or --all}"
shift 2
while [ $# -gt 0 ]; do
  case "$1" in
    --keep) KEEP="${2:?--keep needs a path}"; shift 2 ;;
    *) echo "unknown arg: $1" >&2; exit 1 ;;
  esac
done

TAG="$(grep -m1 '^TAG=' "$HERE/apply.sh" | cut -d'"' -f2)"
CHAIN="$(grep -m1 '^AISHELL_PATCHES=' "$HERE/apply.sh" | sed 's/^AISHELL_PATCHES="//; s/"$//')"

if [ "$TARGET_PATCH" = "--all" ]; then
  TO_CUT="$CHAIN"
else
  ON_CHAIN=0
  for p in $CHAIN; do
    if [ "$p" = "$TARGET_PATCH" ]; then ON_CHAIN=1; fi
  done
  if [ "$ON_CHAIN" != 1 ]; then
    echo "unknown patch '$TARGET_PATCH' - not on the apply.sh chain" >&2
    exit 1
  fi
  TO_CUT="$TARGET_PATCH"
fi

files_of() {
  grep '^+++ b/' "$HERE/$1.patch" | sed 's|^+++ b/||' | awk '!seen[$0]++'
}

want() {
  for p in $TO_CUT; do [ "$p" = "$1" ] && return 0; done
  return 1
}

SCRATCH="$(mktemp -d /tmp/dset-export-XXXXXX)"
CH="$SCRATCH/chain"
VF="$SCRATCH/verify"
cleanup() {
  git -C "$BASE_REPO" worktree remove --force "$CH" >/dev/null 2>&1 || true
  git -C "$BASE_REPO" worktree remove --force "$VF" >/dev/null 2>&1 || true
  rm -rf "$SCRATCH"
}
trap cleanup EXIT

# One chain worktree. For each patch, rebuild the prefix from the already
# re-cut patches (1..i-1), snapshot treeA, apply the outgoing patch i, snapshot
# treeB. Rebuilding the prefix keeps every re-cut patch consistent with the
# patches before it; the old single-pass loop kept applying outgoing patches
# onto a tree built from pre-fix versions.
git -C "$BASE_REPO" worktree add --detach "$CH" "$TAG" >/dev/null

for PATCH in $CHAIN; do
  git -C "$CH" checkout -f -q "$TAG"
  git -C "$CH" clean -fdq
  for q in $CHAIN; do
    [ "$q" = "$PATCH" ] && break
    git -C "$CH" apply "$HERE/$q.patch"
  done
  git -C "$CH" add -A
  BEFORE="$(git -C "$CH" write-tree)"
  if ! git -C "$CH" apply "$HERE/$PATCH.patch"; then
    echo "apply failed on the chain: $PATCH" >&2
    exit 1
  fi
  git -C "$CH" add -A
  AFTER="$(git -C "$CH" write-tree)"
  if want "$PATCH"; then
    OUT="$SCRATCH/out.patch"
    : > "$OUT"
    for f in $(files_of "$PATCH"); do
      git -C "$CH" diff --no-ext-diff "$BEFORE" "$AFTER" -- "$f" >> "$OUT"
    done
    if [ -s "$OUT" ]; then
      cp "$OUT" "$HERE/$PATCH.patch"
      echo "re-cut $PATCH.patch"
    else
      echo "WARNING: $PATCH.patch came out EMPTY - worktree matches the checkpoint; not overwriting (retirement is a MANIFEST conversation, not a silent empty file)" >&2
    fi
  fi
done

# hard verify: fresh tag worktree, full chain, byte-compare every patch file
git -C "$BASE_REPO" worktree add --detach "$VF" "$TAG" >/dev/null
for p in $CHAIN; do
  git -C "$VF" apply "$HERE/$p.patch" || { echo "VERIFY FAILED at $p" >&2; exit 1; }
done
BAD=0
for p in $CHAIN; do
  for f in $(files_of "$p"); do
    if ! cmp -s "$VF/$f" "$KEEP/$f" 2>/dev/null; then
      echo "VERIFY DIFFERS: $p :: $f" >&2
      BAD=$((BAD+1))
    fi
  done
done
if [ "$BAD" != 0 ]; then
  echo "verify: $BAD file(s) differ after full replay - inconsistent export, fix before committing" >&2
  exit 1
fi
echo "verify: full chain replays identical to the keep worktree"