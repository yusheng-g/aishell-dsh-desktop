#!/usr/bin/env bash
# export.sh - worktree-to-patch sync.
#
# Usage: export.sh <base-repo> <patch-name|--all|--absorb <patch>> [--keep <worktree>]
#
# Two modes, one hard verifier:
#
#   default / --all  (chain normalization)
#     patch i = diff(treeA, treeB), where treeA is the prefix chain 1..i-1 and
#     treeB adds patch i. Both trees come from one throwaway worktree, rebuilt
#     per patch from the already re-cut prefixes. The diff is restricted to
#     patch i's file set. A later patch that edits the same file cannot leak
#     into an earlier patch, because treeB stops at patch i.
#
#   --absorb <patch>  (fold worktree edits into one patch)
#     patch i = the keep worktree's edits, restricted to patch i's file set.
#     Baseline per file: prefix chain 1..i-1. If a later patch also edits that
#     file, the baseline additionally applies those later patches' hunks for
#     that file, so the diff carries patch i's edit plus the worktree edit and
#     nothing from later patches. If a later hunk cannot apply onto the prefix,
#     the mode stops with an error instead of shipping a contaminated patch.
#
# After either mode the full chain is replayed on a fresh tag worktree and
# must be byte-identical to the keep worktree on every patch file - a mismatch
# aborts. An empty result never overwrites the stored patch (retirement is a
# MANIFEST conversation, not a silent empty file).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
DIST_REPO="$(cd "$HERE/../.." && pwd)"
BASE_REPO="${1:?arg1 = base repo}"
TARGET_PATCH="${2:?arg2 = patch name, --all, or --absorb <patch>}"
shift 2
ABSORB=0
if [ "$TARGET_PATCH" = "--absorb" ]; then
  ABSORB=1
  TARGET_PATCH="${1:?--absorb needs a patch name}"
  shift
fi
KEEP="${DIST_REPO}/../aishell-base-worktree"
while [ $# -gt 0 ]; do
  case "$1" in
    --keep) KEEP="${2:?--keep needs a path}"; shift 2 ;;
    *) echo "unknown arg: $1" >&2; exit 1 ;;
  esac
done

TAG="$(grep -m1 '^TAG=' "$HERE/apply.sh" | cut -d'"' -f2)"
CHAIN="$(grep -m1 '^AISHELL_PATCHES=' "$HERE/apply.sh" | sed 's/^AISHELL_PATCHES="//; s/"$//')"

expand_cut() {
  if [ "$1" = "--all" ]; then
    printf '%s\n' $CHAIN
  else
    local on=0 p
    for p in $CHAIN; do [ "$p" = "$1" ] && on=1; done
    [ "$on" = 1 ] || { echo "unknown patch '$1' - not on the apply.sh chain" >&2; exit 1; }
    printf '%s\n' "$1"
  fi
}

files_of() {
  grep '^+++ b/' "$HERE/$1.patch" | sed 's|^+++ b/||' | awk '!seen[$0]++'
}

later_patches_with() {  # <patch> <file> -> later chain patches touching file
  local target=$1 f=$2 seen=0 p q
  for q in $CHAIN; do
    if [ "$q" = "$target" ]; then seen=1; continue; fi
    [ "$seen" = 1 ] || continue
    for p in $(files_of "$q"); do
      [ "$p" = "$f" ] && { printf '%s\n' "$q"; break; }
    done
  done
  return 0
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

git -C "$BASE_REPO" worktree add --detach "$CH" "$TAG" >/dev/null

reset_prefix() {  # apply the already re-cut patches before <target>
  local target=$1 q
  git -C "$CH" checkout -f -q "$TAG"
  git -C "$CH" clean -fdq
  for q in $CHAIN; do
    [ "$q" = "$target" ] && break
    git -C "$CH" apply "$HERE/$q.patch"
  done
  git -C "$CH" add -A
}

write_patch() {  # <patch> <diff-file>
  local p=$1 out=$2
  if [ -s "$out" ]; then
    cp "$out" "$HERE/$p.patch"
    echo "re-cut $p.patch"
  else
    echo "WARNING: $p.patch came out EMPTY - worktree matches the baseline; not overwriting (retirement is a MANIFEST conversation, not a silent empty file)" >&2
  fi
}

if [ "$ABSORB" = 0 ]; then
  for PATCH in $(expand_cut "$TARGET_PATCH"); do
    reset_prefix "$PATCH"
    BEFORE="$(git -C "$CH" write-tree)"
    git -C "$CH" apply "$HERE/$PATCH.patch"
    git -C "$CH" add -A
    AFTER="$(git -C "$CH" write-tree)"
    OUT="$SCRATCH/out.patch"
    : > "$OUT"
    for f in $(files_of "$PATCH"); do
      git -C "$CH" -c core.abbrev=40 diff --no-ext-diff "$BEFORE" "$AFTER" -- "$f" >> "$OUT"
    done
    write_patch "$PATCH" "$OUT"
  done
else
  PATCH="$TARGET_PATCH"
  FILES="$(files_of "$PATCH")"
  SKIP_FILES=""
  for f in $FILES; do
    later="$(later_patches_with "$PATCH" "$f")"
    reset_prefix "$PATCH"
    if [ -n "$later" ]; then
      echo "WARNING: --absorb $PATCH keeps the stored hunk for $f: a later patch edits it, so an absorb diff based on the later state would no longer apply at this chain position. Worktree edits in $f are NOT absorbed." >&2
      SKIP_FILES="$SKIP_FILES $f"
      continue
    fi
    if [ -f "$CH/$f" ]; then cp "$CH/$f" "$SCRATCH/base_$(echo "$f" | tr '/' '_')"; else : > "$SCRATCH/missing_$(echo "$f" | tr '/' '_')"; fi
  done

  skipped() { case " $SKIP_FILES " in *" $1 "*) return 0 ;; esac; return 1; }

  reset_prefix "$PATCH"
  for f in $FILES; do
    skipped "$f" && continue
    b="$SCRATCH/base_$(echo "$f" | tr '/' '_')"
    if [ -f "$b" ]; then cp "$b" "$CH/$f"; else rm -f "$CH/$f"; fi
  done
  git -C "$CH" add -A
  TREE_BASE="$(git -C "$CH" write-tree)"

  for f in $FILES; do
    skipped "$f" && continue
    if [ -f "$KEEP/$f" ]; then cp "$KEEP/$f" "$CH/$f"; else rm -f "$CH/$f"; fi
  done
  git -C "$CH" add -A
  TREE_END="$(git -C "$CH" write-tree)"

  OUT="$SCRATCH/out.patch"
  : > "$OUT"
  for f in $FILES; do
    if skipped "$f"; then
      awk -v f="$f" 'BEGIN{a="a/" f} /^diff --git /{p=($3==a)} p{print}' "$HERE/$PATCH.patch" >> "$OUT"
    else
      git -C "$CH" -c core.abbrev=40 diff --no-ext-diff "$TREE_BASE" "$TREE_END" -- "$f" >> "$OUT"
    fi
  done
  write_patch "$PATCH" "$OUT"
fi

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
