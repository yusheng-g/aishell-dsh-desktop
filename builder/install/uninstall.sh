#!/usr/bin/env bash
# AI Shell uninstaller — removes everything install.sh creates.
#
# Usage: bash uninstall.sh [--purge-data]
#
#   default:  removes the app (~/.aishell-app), the launcher, and the PATH
#             lines the installer added. User data (~/.aishell: credentials,
#             sessions, plugin profile) is KEPT — and when a terminal is
#             available, the user is ASKED whether to delete it too
#             (declining, or no answer, keeps it).
#   --purge-data: delete ~/.aishell without asking (scripted use).
set -euo pipefail

INSTALL_DIR="$HOME/.aishell-app"
LAUNCHER="$HOME/.local/bin/aishell"
DESKTOP_ENTRY="$HOME/.local/share/applications/com.huaweicloud.aishell.desktop"
PURGE_DATA=0
[ "${1:-}" = "--purge-data" ] && PURGE_DATA=1

# Symmetric with the installer's close-app question: deleting credentials
# and session history touches user assets, so the user decides — twice for
# the destructive side. The first question offers the choice; consent
# triggers a second confirmation that names what is lost and requires
# typing "yes" (a deliberate word, not a reflexive y). The flag stays for
# scripts; an unanswered or unreadable prompt keeps the data (a kept
# directory is recoverable, a deleted one is not).
DATA_DIR="$HOME/.aishell"
if [ "$PURGE_DATA" = 0 ] && [ -d "$DATA_DIR" ]; then
  answer=""
  if [ -r /dev/tty ]; then
    echo "User data found at ~/.aishell (credentials, session history, etc.)."
    printf 'Delete it as well? [y/N] '
    read -r answer < /dev/tty || answer=""
  fi
  case "$answer" in
    y|Y)
      confirm=""
      echo "This will permanently delete: Huawei Cloud credentials (AK/SK), all session records, and plugin configuration. This cannot be undone."
      printf 'Type yes to confirm deletion: '
      read -r confirm < /dev/tty || confirm=""
      if [ "$confirm" = "yes" ]; then
        PURGE_DATA=1
      else
        echo "Not confirmed — keeping ~/.aishell data."
      fi
      ;;
    *) : ;;
  esac
fi

# Running app must stop before its files can be removed.
pkill -f "$INSTALL_DIR/linux-unpacked/@deepseek-aidsh-desktop" 2>/dev/null || true
sleep 1

rm -rf "$INSTALL_DIR"
rm -f "$LAUNCHER"
rm -f "$DESKTOP_ENTRY"
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$HOME/.local/share/applications" 2>/dev/null || true

# Undo the installer's PATH lines (marked, idempotent in reverse).
for rc in "$HOME/.profile" "$HOME/.bashrc"; do
  [ -f "$rc" ] || continue
  sed -i '/# aishell-installer PATH/d; /export PATH="\$HOME\/.local\/bin:\$PATH"/d' "$rc"
done

if [ "$PURGE_DATA" = 1 ]; then
  rm -rf "$DATA_DIR"
  echo "Removed: $INSTALL_DIR, $LAUNCHER, menu entry, PATH lines, ~/.aishell (data purged)"
else
  echo "Removed: $INSTALL_DIR, $LAUNCHER, menu entry, PATH lines"
  [ -d "$DATA_DIR" ] && echo "Kept:    ~/.aishell (credentials and history; delete manually or re-run with --purge-data)"
fi
echo "Uninstalled. (This terminal keeps its old PATH; others pick the change up immediately.)"
