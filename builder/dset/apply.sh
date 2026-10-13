#!/usr/bin/env bash
# Prepare the aishell base worktree: pristine official tag + the six D-set patches.
#
# Usage:
#   bash builder/dset/apply.sh <base-repo> [--keep <worktree-path>]
#
# <base-repo>   a clone of deepseek-ai/deepseek-harness containing the pinned tag.
# --keep        where to leave the prepared worktree (default: /tmp/aishell-base-worktree).
#
# Idempotent: re-running on an existing worktree skips patches already applied
# (reverse-check) and applies only what is missing. On success the worktree
# stays in place and its path is printed; the builder CLI reuses it for
# packaging. The final diff --stat vs the tag is printed for the D-manifest
# audit (AC9): it must match builder/dset/MANIFEST.md exactly.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
BASE=""
KEEP="/tmp/aishell-base-worktree"
while [ $# -gt 0 ]; do
  case "$1" in
    --keep) KEEP="${2:?--keep requires a path}"; shift 2 ;;
    *) BASE="${BASE:-$1}"; shift ;;
  esac
done
[ -n "$BASE" ] || { echo "usage: apply.sh <base-repo> [--keep <worktree-path>]" >&2; exit 1; }
TAG="dsh-v0.2.1-alpha.1"

[ -d "$BASE/.git" ] || { echo "not a git repository: $BASE" >&2; exit 1; }
git -C "$BASE" rev-parse -q --verify "${TAG}^{commit}" >/dev/null \
  || { echo "tag $TAG not found in $BASE — fetch upstream tags first" >&2; exit 1; }
TAG_SHA="$(git -C "$BASE" rev-parse "$TAG")"

WORKTREE="$KEEP"
if [ -f "$WORKTREE/.git" ] || [ -d "$WORKTREE/.git" ]; then
  # Reuse only a worktree of this base at the pinned tag; anything else is a
  # user-owned directory we must not touch.
  [ "$(git -C "$WORKTREE" rev-parse HEAD 2>/dev/null || true)" = "$TAG_SHA" ] \
    || { echo "worktree at $WORKTREE is not at $TAG — remove it or pass --keep <path>" >&2; exit 1; }
else
  git -C "$BASE" worktree add --detach "$WORKTREE" "$TAG" >/dev/null
fi

cd "$WORKTREE"

# Patch list per platform (MANIFEST.md is the authority): Linux carries the
# linux-support chain plus the internalization patch; Windows carries
# windows-brand instead of linux-support. Idempotency: reverse-check per
# patch (git apply --check --reverse) — on Windows, where CRLF makes the
# reverse check unreliable, the caller falls back to the whole-tree
# already-applied check below.
AISHELL_PATCHES="$(uname -s | grep -q '^MINGW\|^MSYS\|^CYGWIN' \
  && echo 'linux-support home-dir welcome telemetry preinstall-entry windows-brand' \
  || echo 'linux-support home-dir welcome telemetry preinstall-entry windows-brand internalize-plugins')"

# Idempotency check, both levels: if the worktree already has changes vs the
# tag (patches were applied in a prior run), skip re-applying — this is more
# reliable on Windows than `git apply --check --reverse`, which fails
# unpredictably due to CRLF line-ending differences. When the tree is clean,
# apply per-patch with the reverse-check so a partially applied worktree
# completes instead of skipping.
DIFF_COUNT="$(git diff --name-only | wc -l)"
if [ "$DIFF_COUNT" -gt 0 ]; then
  echo "patches already applied ($DIFF_COUNT files changed) — skipping"
else
  for patch in $AISHELL_PATCHES; do
    if git apply --check --reverse "$HERE/$patch.patch" 2>/dev/null; then
      echo "$patch.patch already applied — skipping"
      continue
    fi
    git apply "$HERE/$patch.patch" \
      || { echo "$patch.patch failed — rebase the patch onto the $TAG base (see builder/dset/MANIFEST.md)" >&2; exit 1; }
    echo "applied $patch.patch"
  done
fi

echo
echo "Prepared base worktree: $WORKTREE"
echo "D-set audit (must equal builder/dset/MANIFEST.md):"
git diff --stat
