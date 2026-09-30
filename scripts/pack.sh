#!/usr/bin/env bash
# Pack the built AI Shell artifact into a shareable tarball.
#
# Usage: bash scripts/pack.sh [target]    (target defaults to linux-x64)
#
# Wraps the unpacked artifact from build.sh into
# ai-shell-<target>.tar.gz next to the artifact and prints the path.
set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"
TARGET="${1:-linux-x64}"
BASE="${AISHELL_BASE:-$(dirname "$HERE")/deepseek-harness}"
OUT="$BASE/apps/desktop/.desktop-build/targets/$TARGET/unsigned-artifacts"

[ -d "$OUT/linux-unpacked" ] || { echo "no artifact for $TARGET — run scripts/build.sh first" >&2; exit 1; }

TARBALL="$OUT/ai-shell-$TARGET.tar.gz"
tar -czf "$TARBALL" -C "$OUT" linux-unpacked
echo "packed: $TARBALL ($(du -h "$TARBALL" | cut -f1))"
echo "recipients extract and run: ELECTRON_DISABLE_SANDBOX=1 ./linux-unpacked/@deepseek-aidsh-desktop (root only needs the env)"
