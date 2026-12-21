#!/usr/bin/env bash
# Prepare the aishell base worktree: pristine official tag + the twenty-four D-set patches.
#
# Usage:
#   bash builder/dset/apply.sh <base-repo> [--keep <worktree-path>]
#
# <base-repo>   a clone of deepseek-ai/deepseek-harness containing the pinned tag.
# --keep        where to leave the prepared worktree (default: /tmp/aishell-base-worktree).
#
# Idempotent: re-running on an existing worktree checks each patch individually
# (forward-check) and applies only what is missing — already-applied patches
# are skipped. On success the worktree stays in place and its path is printed;
# the builder CLI reuses it for packaging. The final diff --stat vs the tag is
# printed for the D-manifest audit (AC9): it must match builder/dset/MANIFEST.md
# exactly.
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
TAG="dsh-v0.3.0-rc.2"

[ -d "$BASE/.git" ] || { echo "not a git repository: $BASE" >&2; exit 1; }
git -C "$BASE" rev-parse -q --verify "${TAG}^{commit}" >/dev/null \
  || { echo "tag $TAG not found in $BASE — fetch upstream tags first" >&2; exit 1; }
TAG_SHA="$(git -C "$BASE" rev-parse "$TAG")"

WORKTREE="$KEEP"
FRESH=0
if [ -f "$WORKTREE/.git" ] || [ -d "$WORKTREE/.git" ]; then
  # Reuse only a worktree of this base at the pinned tag; anything else is a
  # user-owned directory we must not touch. A base-upgrade session
  # legitimately leaves the worktree at a rebase commit DESCENDED from the
  # tag (its working state); any descendant passes — forward-check below
  # decides per-patch what is real. An unrelated/older HEAD is refused.
  head_sha="$(git -C "$WORKTREE" rev-parse HEAD 2>/dev/null || true)"
  if [ "$head_sha" != "$TAG_SHA" ]; then
    if git -C "$BASE" merge-base --is-ancestor "$TAG_SHA" "$head_sha" 2>/dev/null; then
      echo "worktree at $WORKTREE is a descendant of $TAG (rebase-in-progress state) — proceeding"
    else
      echo "worktree at $WORKTREE is not at $TAG and not its descendant — remove it or pass --keep <path>" >&2
      exit 1
    fi
  fi
else
  git -C "$BASE" worktree add --detach "$WORKTREE" "$TAG" >/dev/null
  FRESH=1
fi

cd "$WORKTREE"

# Patch list (MANIFEST.md is the authority): one list, both platforms.
# The two-line per-platform conditional cost us D7 (internalize-plugins): the
# f7b86f4 merge-conflict resolution took the Windows branch from a pre-alpha.5
# state, dropping internalize-plugins from it — shipping a Windows build where
# the preinstalled set was switchable-off. D7 is platform-independent product
# logic (the Plugins-page scope filter and the Host write refusals are the same
# code everywhere); the packaging patches (linux-support, windows-brand) both
# apply on either chain's worktree, so a single list is correct and cannot drift.
AISHELL_PATCHES="linux-support home-dir welcome preinstall-entry windows-brand windows-pnpm-js-entry internalize-plugins identity-isolation linux-menu-i18n linux-chrome-theme windows-aishell-command workspace-proxy mandatory-policy-off first-party-update-menu dialog-lifecycle linux-close-quits mac-cross-build settings-update-button deeplink-host-delivery compaction-small-window-headroom brand-afterpack-swap quit-confirmation-owner-check triage-log-anchors atomic-write-lock-recovery"

# Idempotency: check each patch individually. A patch whose forward-check
# succeeds is NOT yet applied → apply it. A patch whose forward-check fails
# on an EXISTING worktree is already applied → skip it. But on a FRESH
# worktree (just created from the tag) nothing can be "already applied" — a
# forward-check failure there can only mean the patch does not apply (CRLF
# line endings, source drift), and must abort loud. The same silent-skip
# mechanism lost D5/D8 (a19df0e notes) and D6's locale hunk in alpha.2, each
# reading "does not apply" as "skip". .gitattributes pins *.patch and apply.sh
# to LF so CRLF can no longer cause a false failure; this guard catches the rest.
APPLIED=0
SKIPPED=0
for patch in $AISHELL_PATCHES; do
  if git apply --check "$HERE/$patch.patch" 2>/dev/null; then
    git apply "$HERE/$patch.patch" \
      || { echo "$patch.patch failed — rebase the patch onto the $TAG base (see builder/dset/MANIFEST.md)" >&2; exit 1; }
    echo "applied $patch.patch"
    APPLIED=$((APPLIED + 1))
  elif [ "$FRESH" = 1 ]; then
    echo "$patch.patch does not apply on a pristine $TAG worktree — this is a patch problem, not 'already applied'; fix the patch (check line endings / rebase onto the tag)" >&2
    exit 1
  else
    echo "skipped $patch.patch (already applied)"
    SKIPPED=$((SKIPPED + 1))
  fi
done
echo "D-set apply: $APPLIED applied, $SKIPPED skipped (already present)"

# Patch fingerprint stamp: records the exact patch set this worktree now
# carries. release-win.ps1 check item 13 compares it against the current
# builder/dset/*.patch contents — a mismatch means the patches changed
# after this apply and the worktree must be rebuilt before building.
{
  for patch in $AISHELL_PATCHES; do
    sum=$(sha256sum "$HERE/$patch.patch" | cut -d' ' -f1)
    echo "$patch $sum"
  done
} > "$WORKTREE/.aishell-patch-stamp"

echo
echo "Prepared base worktree: $WORKTREE"
echo "D-set audit (must equal builder/dset/MANIFEST.md):"
git diff --stat
