#!/usr/bin/env bash
# AI Shell one-click installer.
#
# End users run:
#   curl -fsSL <bucket-url>/install-aishell.sh | bash
#
# Downloads the artifact tarball from the same bucket, unpacks it under
# ~/.aishell-app, creates an `aishell` launcher on the PATH, and starts the
# application. Linux x64 only.
set -euo pipefail

BUCKET_BASE="${AISHELL_BUCKET_BASE:-https://t-web.obs.cn-north-4.myhuaweicloud.com/aishell}"
VERSION="${AISHELL_VERSION:-linux-x64}"
TARBALL="ai-shell-${VERSION}.tar.gz"
INSTALL_DIR="$HOME/.aishell-app"
URL="${BUCKET_BASE%/}/${TARBALL}"

command -v curl >/dev/null || { echo "curl is required" >&2; exit 1; }
[ "$(uname -m)" = "x86_64" ] || { echo "this build is x64 only (found $(uname -m))" >&2; exit 1; }

echo "Downloading AI Shell ($URL)…"
mkdir -p "$INSTALL_DIR"
curl -fL --retry 3 -o "/tmp/${TARBALL}" "$URL"

echo "Unpacking to $INSTALL_DIR…"
rm -rf "$INSTALL_DIR/linux-unpacked"
tar -xzf "/tmp/${TARBALL}" -C "$INSTALL_DIR"
rm -f "/tmp/${TARBALL}"

APP="$INSTALL_DIR/linux-unpacked/@deepseek-aidsh-desktop"
chmod +x "$APP" 2>/dev/null || true

# Launcher with root-sandbox handling baked in.
mkdir -p "$HOME/.local/bin"
cat > "$HOME/.local/bin/aishell" <<LAUNCHER
#!/usr/bin/env bash
export ELECTRON_DISABLE_SANDBOX=1
exec "$APP" "\$@"
LAUNCHER
chmod +x "$HOME/.local/bin/aishell"

case ":$PATH:" in
  *":$HOME/.local/bin:"*) ;;
  *) echo "note: add ~/.local/bin to your PATH to use the 'aishell' command" ;;
esac

echo "Installed. Starting AI Shell…"
exec "$HOME/.local/bin/aishell"
