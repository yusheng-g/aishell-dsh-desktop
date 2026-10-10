#!/usr/bin/env bash
# AI Shell uninstaller — removes everything install.sh creates.
#
# Usage: bash uninstall.sh [--purge-data]
#
#   default:  removes the app (~/.aishell-app), the launcher, and the PATH
#             lines the installer added. User data (~/.aishell: credentials,
#             sessions, plugin profile) is KEPT.
#   --purge-data: also deletes ~/.aishell (credentials and history are user
#             assets — deleting them is your call, the tool never does it
#             silently, per the design's uninstall rule).
set -euo pipefail

INSTALL_DIR="$HOME/.aishell-app"
LAUNCHER="$HOME/.local/bin/aishell"
PURGE_DATA=0
[ "${1:-}" = "--purge-data" ] && PURGE_DATA=1

# Running app must stop before its files can be removed.
pkill -f "$INSTALL_DIR/linux-unpacked/@deepseek-aidsh-desktop" 2>/dev/null || true
sleep 1

rm -rf "$INSTALL_DIR"
rm -f "$LAUNCHER"

# Undo the installer's PATH lines (marked, idempotent in reverse).
for rc in "$HOME/.profile" "$HOME/.bashrc"; do
  [ -f "$rc" ] || continue
  sed -i '/# aishell-installer PATH/d; /export PATH="\$HOME\/.local\/bin:\$PATH"/d' "$rc"
done

if [ "$PURGE_DATA" = 1 ]; then
  rm -rf "$HOME/.aishell"
  echo "Removed: $INSTALL_DIR, $LAUNCHER, PATH lines, ~/.aishell (data purged)"
else
  echo "Removed: $INSTALL_DIR, $LAUNCHER, PATH lines"
  [ -d "$HOME/.aishell" ] && echo "Kept:    ~/.aishell (credentials and history; re-run with --purge-data to delete)"
fi
echo "Uninstalled. (This terminal keeps its old PATH; others pick the change up immediately.)"
