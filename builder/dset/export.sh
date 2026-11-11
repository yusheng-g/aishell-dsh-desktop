#!/usr/bin/env bash
# export.sh - worktree-to-patch sync (the 2026-11-11 lesson: a worktree edit
# that never re-cuts its patch is invisible to every fresh clone).
#
# Usage: export.sh <base-repo> <patch-name|--all> [--keep <worktree>]
#
# Method (chain-checkpoint generation): patch i's content is the diff from
# the checkpoint after patches 1..i-1 to the keep worktree, restricted to
# patch i's file set. The checkpoint is a throwaway worktree of the pinned
# tag with the prefix chain applied. After every export the full chain is
# replayed on a fresh throwaway and must be byte-identical to the keep
# worktree on every patch file - a mismatch aborts.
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
  grep '^+++ b/' "$HERE/$1.patch" | sed 's|^+++ b/||'
}

SCRATCH="$(mktemp -d /tmp/dset-export-XXXXXX)"
trap 'rm -rf "$SCRATCH"' EXIT

for PATCH in $TO_CUT; do
  # checkpoint: pinned tag + every chain patch BEFORE this one
  CP="$SCRATCH/cp"
  rm -rf "$CP"
  git -C "$BASE_REPO" worktree add --detach "$CP" "$TAG" >/dev/null
  for p in $CHAIN; do
    if [ "$p" = "$PATCH" ]; then break; fi
    git -C "$CP" apply "$HERE/$p.patch"
  done
  # generate: checkpoint -> keep worktree, this patch's files only
  OUT="$SCRATCH/out.patch"
  : > "$OUT"
  for f in $(files_of "$PATCH"); do
    if [ -f "$KEEP/$f" ] && ! cmp -s "$CP/$f" "$KEEP/$f"; then
      git -C "$CP" diff --no-index -- "$CP/$f" "$KEEP/$f" \
        | node "$HERE/export-rewrite-paths.mjs" "$f" >> "$OUT" || true
    fi
  done
  if [ -s "$OUT" ]; then
    cp "$OUT" "$HERE/$PATCH.patch"
    echo "re-cut $PATCH.patch"
  else
    echo "WARNING: $PATCH.patch came out EMPTY - worktree matches the checkpoint; not overwriting (retirement is a MANIFEST conversation, not a silent empty file)" >&2
  fi
done

# hard verify: fresh tag worktree, full chain, byte-compare every patch file
VF="$SCRATCH/verify"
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
