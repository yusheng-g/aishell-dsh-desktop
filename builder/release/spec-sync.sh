#!/usr/bin/env bash
# spec-sync — the two-copy spec law's machine gate.
#
# The laws live twice on purpose: docs/spec/ is the git-tracked copy of
# record (survives a reinstalled machine — see docs/spec/index.md "Why
# this directory exists"); .trellis/spec/ is the Trellis working mirror
# (trellis-update-spec and the workflow hooks read it). The sync law says
# both change in the SAME commit. This script is how "should" becomes
# "must": byte-compare every law file that exists on both sides; any
# drift FAILs loud with the exact file and side.
#
# Wired into release.sh check (any FAIL stops the release line) and
# usable standalone: bash builder/release/spec-sync.sh
#
# Law set (the files that must stay in lockstep):
#   dset-patch-law.md, base-upgrade-law.md, release-pipeline.md
#   code-reuse-thinking-guide.md, cross-layer-thinking-guide.md
#
# Index files differ BY DESIGN (the .trellis index carries Trellis
# template rows; the docs/spec index is the curated copy) — they are
# link-checked only, not byte-compared.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
DIST_REPO="$(cd "$HERE/../.." && pwd)"
GIT_SPEC="$DIST_REPO/docs/spec"
TRELLIS_SPEC_BACKEND="$DIST_REPO/.trellis/spec/backend"
TRELLIS_SPEC_GUIDES="$DIST_REPO/.trellis/spec/guides"

LAWS_BACKEND=(dset-patch-law.md base-upgrade-law.md release-pipeline.md deeplink-delivery-law.md patch-layer-tamper-guard-law.md)
LAWS_GUIDES=(code-reuse-thinking-guide.md cross-layer-thinking-guide.md)

FAILS=0
ok()   { echo "PASS: $*"; }
bad()  { echo "FAIL: $*"; FAILS=$((FAILS + 1)); }

# Gate 1: every law exists in BOTH trees.
for f in "${LAWS_BACKEND[@]}"; do
  [ -f "$GIT_SPEC/$f" ]              || bad "$f missing in docs/spec/ (git copy of record)"
  [ -f "$TRELLIS_SPEC_BACKEND/$f" ]  || bad "$f missing in .trellis/spec/backend/ (working mirror)"
done
for f in "${LAWS_GUIDES[@]}"; do
  [ -f "$GIT_SPEC/$f" ]              || bad "$f missing in docs/spec/ (git copy of record)"
  [ -f "$TRELLIS_SPEC_GUIDES/$f" ]   || bad "$f missing in .trellis/spec/guides/ (working mirror)"
done

# Gate 2: byte-identical content on both sides.
for f in "${LAWS_BACKEND[@]}"; do
  if [ -f "$GIT_SPEC/$f" ] && [ -f "$TRELLIS_SPEC_BACKEND/$f" ]; then
    if cmp -s "$GIT_SPEC/$f" "$TRELLIS_SPEC_BACKEND/$f"; then
      ok "$f in sync (docs/spec == .trellis/spec)"
    else
      bad "$f DRIFTED between docs/spec/ and .trellis/spec/ — the sync law (AGENTS.md) requires both copies to change in the same commit; diff: diff -u $TRELLIS_SPEC_BACKEND/$f $GIT_SPEC/$f"
    fi
  fi
done
for f in "${LAWS_GUIDES[@]}"; do
  if [ -f "$GIT_SPEC/$f" ] && [ -f "$TRELLIS_SPEC_GUIDES/$f" ]; then
    if cmp -s "$GIT_SPEC/$f" "$TRELLIS_SPEC_GUIDES/$f"; then
      ok "$f in sync (docs/spec == .trellis/spec)"
    else
      bad "$f DRIFTED between docs/spec/ and .trellis/spec/guides/ — diff: diff -u $TRELLIS_SPEC_GUIDES/$f $GIT_SPEC/$f"
    fi
  fi
done

# Gate 3: the .trellis backend index still routes to the git copy of record
# (the trellis-update-spec skill edits .trellis side; if the index links rot,
# the next session loses the pointer to which copy is authoritative).
if [ -f "$TRELLIS_SPEC_BACKEND/index.md" ]; then
  if grep -q "docs/spec/dset-patch-law.md" "$TRELLIS_SPEC_BACKEND/index.md" \
    && grep -q "docs/spec/base-upgrade-law.md" "$TRELLIS_SPEC_BACKEND/index.md" \
    && grep -q "docs/spec/release-pipeline.md" "$TRELLIS_SPEC_BACKEND/index.md"; then
    ok ".trellis spec index routes to the docs/spec copies of record"
  else
    bad ".trellis/spec/backend/index.md no longer links the docs/spec copies — the routing line was edited away; restore the ../../../docs/spec/ links"
  fi
else
  bad ".trellis/spec/backend/index.md missing"
fi

# Gate 4: AGENTS.md carries the routing + sync law (the entry file every
# AI tool reads; a fresh clone without it is a fresh session without a map).
if [ -f "$DIST_REPO/AGENTS.md" ]; then
  if grep -q "docs/spec/" "$DIST_REPO/AGENTS.md" && grep -q "same commit" "$DIST_REPO/AGENTS.md"; then
    ok "AGENTS.md routes to docs/spec/ and states the sync law"
  else
    bad "AGENTS.md lost the docs/spec/ routing or the sync-law sentence — restore both"
  fi
else
  bad "AGENTS.md missing (it was un-excluded and committed precisely so a fresh clone carries the map)"
fi

echo "spec-sync: $((FAILS == 0 ? 4 : 0))-gate summary — $FAILS failure(s)"
[ "$FAILS" = 0 ] || exit 1
