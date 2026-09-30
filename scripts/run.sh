#!/usr/bin/env bash
# Launch the built AI Shell artifact for a quick verification run.
#
# Usage: bash scripts/run.sh [target]    (target defaults to linux-x64)
#
# Finds the unpacked artifact built by build.sh and starts it. On a root
# account the Electron sandbox is disabled automatically.
set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"
TARGET="${1:-linux-x64}"
BASE="${AISHELL_BASE:-$(dirname "$HERE")/deepseek-harness}"
ART="$BASE/apps/desktop/.desktop-build/targets/$TARGET/unsigned-artifacts/linux-unpacked"

[ -d "$ART" ] || { echo "no artifact for $TARGET — run scripts/build.sh first" >&2; exit 1; }
[ -f "$ART/@deepseek-aidsh-desktop" ] || { echo "unexpected artifact layout: $ART" >&2; exit 1; }

cd "$ART"
if [ "$(id -u)" = "0" ]; then
  export ELECTRON_DISABLE_SANDBOX=1
  echo "(running as root: sandbox disabled)"
fi
exec ./@deepseek-aidsh-desktop
