#!/usr/bin/env bash
# AI Shell one-click installer.
#
# End users run:
#   curl -fsSL <bucket-url>/install.sh | bash
#
# Downloads the artifact tarball from the same bucket, unpacks it under
# ~/.aishell-app, creates an `aishell` launcher on the PATH, and starts the
# application. Linux x64 only.
#
# Artifact naming contract (builder/cli.mjs):
#   ai-shell-<dist-version>+base<base-tag>-linux-x64.tar.gz (+ .sha256 sidecar)
set -euo pipefail

BUCKET_BASE="${AISHELL_BUCKET_BASE:-https://aicore.obs.cn-north-4.myhuaweicloud.com/aishell}"
# Release directory: 'latest' (default) or a dist version directory such as
# '0.1.0-alpha.1' to pin a specific release. The directory identifies the
# version; the tarball filename is fixed.
CHANNEL="${AISHELL_CHANNEL:-latest}"
TARGET="${AISHELL_TARGET:-linux-x64}"
TARBALL="ai-shell-${TARGET}.tar.gz"
INSTALL_DIR="$HOME/.aishell-app"
URL="${BUCKET_BASE%/}/${CHANNEL}/${TARBALL}"

command -v curl >/dev/null || { echo "curl is required" >&2; exit 1; }
[ "$(uname -m)" = "x86_64" ] || { echo "this build is x64 only (found $(uname -m))" >&2; exit 1; }

# A running instance must stop before its files can be replaced (the app
# holds a single-instance lock, and unpacking over a live binary is
# unreliable). The design's "never interrupt a running task" rule is for
# background updates; this script runs on an explicit user action, so the
# user decides: a 20-second warning with a Ctrl+C escape, honoring both.
if pgrep -f "$INSTALL_DIR/linux-unpacked/@deepseek-aidsh-desktop" >/dev/null 2>&1; then
  echo "NOTE: AI Shell is currently running."
  echo "  Installation must stop it to replace the app files."
  if [ -t 0 ]; then
    echo "  Press Ctrl+C to abort (e.g. a task is running), or wait 20s to continue…"
    for _ in $(seq 20 -1 1); do printf '\r  continuing in %2ss…' "$_"; sleep 1; done
    printf '\n'
  else
    echo "  Continuing in 5 seconds (no terminal to prompt)…"
    sleep 5
  fi
  pkill -f "$INSTALL_DIR/linux-unpacked/@deepseek-aidsh-desktop" 2>/dev/null || true
  sleep 1
fi

echo "Downloading AI Shell ($URL)…"
mkdir -p "$INSTALL_DIR"
curl -fL --retry 3 -o "/tmp/${TARBALL}" "$URL"

# Verify the download against the published checksum before unpacking.
SUM_URL="${URL}.sha256"
curl -fL --retry 3 -o "/tmp/${TARBALL}.sha256" "$SUM_URL"
EXPECTED="$(cut -d' ' -f1 "/tmp/${TARBALL}.sha256")"
rm -f "/tmp/${TARBALL}.sha256"
command -v sha256sum >/dev/null || { echo "sha256sum is required to verify the download" >&2; exit 1; }
ACTUAL="$(sha256sum "/tmp/${TARBALL}" | cut -d' ' -f1)"
if [ "$ACTUAL" != "$EXPECTED" ]; then
  rm -f "/tmp/${TARBALL}"
  echo "checksum mismatch: download is corrupted" >&2
  echo "  expected $EXPECTED" >&2
  echo "  actual   $ACTUAL" >&2
  exit 1
fi
echo "Checksum OK ($EXPECTED)"

echo "Unpacking to $INSTALL_DIR…"
rm -rf "$INSTALL_DIR/linux-unpacked"
tar -xzf "/tmp/${TARBALL}" -C "$INSTALL_DIR"
rm -f "/tmp/${TARBALL}"

APP="$INSTALL_DIR/linux-unpacked/@deepseek-aidsh-desktop"
chmod +x "$APP" 2>/dev/null || true

# Launcher: the --no-sandbox flag is required on root accounts and is more
# reliable than the ELECTRON_DISABLE_SANDBOX variable (recorded in
# builder/BUILD-ENV.md).
mkdir -p "$HOME/.local/bin"
cat > "$HOME/.local/bin/aishell" <<LAUNCHER
#!/usr/bin/env bash
exec "$APP" --no-sandbox "\$@"
LAUNCHER
chmod +x "$HOME/.local/bin/aishell"

# Remember which release this install came from (the tarball path on OBS).
printf '%s\n' "$CHANNEL" > "$INSTALL_DIR/.release-channel"

# Make the 'aishell' command usable immediately and on future logins:
# add ~/.local/bin to PATH in the shell profile when it is missing. Idempotent
# (guarded by the marker comment) and only touches ~/.profile / ~/.bashrc,
# never system files.
ensure_path() {
  local line='export PATH="$HOME/.local/bin:$PATH"'
  local marker='# aishell-installer PATH'
  case ":$PATH:" in
    *":$HOME/.local/bin:"*) return 0 ;;
  esac
  for rc in "$HOME/.profile" "$HOME/.bashrc"; do
    [ -f "$rc" ] || touch "$rc"
    grep -qF "$marker" "$rc" || printf '\n%s\n%s\n' "$marker" "$line" >> "$rc"
  done
  # Current session: export so the running shell's children see it too.
  export PATH="$HOME/.local/bin:$PATH"
  echo "note: 'aishell' command added to PATH (restart your terminal, or run: source ~/.profile)"
}
ensure_path

echo "Installed. Starting AI Shell…"
exec "$HOME/.local/bin/aishell"
