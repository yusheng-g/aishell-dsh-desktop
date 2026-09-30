#!/usr/bin/env bash
# Build a shareable AI Shell artifact from this repository (the brand layer).
#
# Usage:
#   bash scripts/build.sh [target] [--apply]
#   target: linux-x64 (default) | linux-arm64 | mac-x64 | mac-arm64 | win-x64
#   --apply: apply this layer onto the base first (when the base is pristine)
#
# The layer is patches over a deepseek-harness checkout; the real build runs
# inside that checkout's apps/desktop. This script finds the base, guarantees
# the layer is applied, and forwards the packaging command — so nobody has to
# remember where the build actually lives.
#
# China-network mirror environment is set automatically.
set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"
TARGET="${1:-linux-x64}"
DO_APPLY="${2:-}"

# 1) Locate the base checkout: sibling directory by convention.
BASE="${AISHELL_BASE:-$(dirname "$HERE")/deepseek-harness}"
[ -d "$BASE/apps/desktop" ] || {
  echo "base checkout not found: $BASE" >&2
  echo "clone Web-Ton/deepseek-harness as a sibling of this repo (see README), or set AISHELL_BASE" >&2
  exit 1
}

# 2) Ensure the layer is applied (marker check is the same one apply.sh uses).
if ! grep -q "AISHELL_BUNDLE" "$BASE/apps/desktop/src/project-manager.ts" 2>/dev/null; then
  if [ "$DO_APPLY" = "--apply" ]; then
    bash "$HERE/scripts/apply.sh" "$BASE"
  else
    echo "layer not applied to $BASE — run with --apply, or scripts/apply.sh first" >&2
    exit 1
  fi
fi

# 3) Package the artifact inside the base, with mirror environment.
cd "$BASE/apps/desktop"
export ELECTRON_MIRROR="${ELECTRON_MIRROR:-https://npmmirror.com/mirrors/electron/}"
export COREPACK_NPM_REGISTRY="${COREPACK_NPM_REGISTRY:-https://registry.npmmirror.com}"
export DSH_DESKTOP_NPM_REGISTRY="${DSH_DESKTOP_NPM_REGISTRY:-https://registry.npmmirror.com}"

case "$TARGET" in
  linux-x64|linux-arm64)
    pnpm run "package:linux:${TARGET#linux-}:dir" -- --unsigned
    OUT="$BASE/apps/desktop/.desktop-build/targets/${TARGET}/unsigned-artifacts"
    ;;
  mac-x64|mac-arm64|win-x64)
    pnpm run "package:${TARGET%%-*}:${TARGET#*-}:dir"
    OUT="$BASE/apps/desktop/.desktop-build/targets/${TARGET}/artifacts"
    ;;
  *)
    echo "unknown target: $TARGET (expected linux-x64, linux-arm64, mac-x64, mac-arm64, or win-x64)" >&2
    exit 1
    ;;
esac

echo
echo "AI Shell build finished for $TARGET"
echo "artifact directory: $OUT"
echo "share with: (cd $OUT && tar czf ai-shell-\$(basename \$PWD).tar.gz *-unpacked)"
