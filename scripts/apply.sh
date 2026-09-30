#!/usr/bin/env bash
# Apply the AI Shell brand distribution layer onto a deepseek-harness checkout.
#
# Usage:
#   bash apply.sh <deepseek-harness-checkout> [aishell-dsh-plugins-checkout]
#
# - <deepseek-harness-checkout>  checkout of the base repository (your fork,
#   e.g. Web-Ton/deepseek-harness), on the branch you want to customize.
# - [aishell-dsh-plugins-checkout] optional sibling checkout of the plugin
#   repository. The dev project preloader links the five plugin packages from
#   it when present; without it the stock upstream behavior is unchanged.
set -euo pipefail

BASE="${1:?usage: apply.sh <deepseek-harness-checkout> [aishell-dsh-plugins-checkout]}"
PLUGINS="${2:-}"
HERE="$(cd "$(dirname "$0")/.." && pwd)"

[ -d "$BASE/apps/desktop" ] || { echo "not a deepseek-harness checkout: $BASE" >&2; exit 1; }

# 0) Idempotence: a base that already carries the layer (marker: the plugin
#    preload constant in project-manager.ts) must not be patched again —
#    double application fails midway and leaves a half-patched tree.
if grep -q "AISHELL_BUNDLE" "$BASE/apps/desktop/src/project-manager.ts" 2>/dev/null; then
  echo "AI Shell layer already applied to $BASE — nothing to do."
  echo "(To rebuild from scratch: git -C $BASE reset --hard upstream/master and re-run.)"
  exit 0
fi

# 1) Text customizations (source-level patches).
for patch in text-customization linux-support; do
  git -C "$BASE" apply --3way "$HERE/patches/$patch.patch" \
    || { echo "$patch.patch failed — rebase the patch onto the current base" >&2; exit 1; }
done

# 2) Brand assets (binary files cannot travel in a patch).
for f in icon.png icon-windows.png icon-macos.png icon-windows.svg icon-macos.svg icon.svg tray-windows.ico; do
  cp "$HERE/assets/$f" "$BASE/apps/desktop/resources/$f"
done
cp "$HERE/assets/welcome-brand.svg" "$BASE/apps/desktop/renderer/assets/welcome-brand.svg"
cp "$HERE/assets/welcome-brand.svg" "$BASE/apps/desktop/lib/welcome/welcome-brand.svg" 2>/dev/null || true

# 3) Plugin link root. project-manager.ts resolves the sibling checkout at
#    <projectDir>/../../../../../../aishell-dsh-plugins — that is the parent
#    directory of the base checkout. When the plugin repo lives elsewhere,
#    symlink it into place.
if [ -n "$PLUGINS" ] && [ ! -e "$(dirname "$BASE")/aishell-dsh-plugins" ]; then
  ln -s "$(cd "$PLUGINS" && pwd)" "$(dirname "$BASE")/aishell-dsh-plugins"
fi

echo "AI Shell brand layer applied to $BASE"
echo "Build and run: pnpm run dev:desktop (see README.md)"
