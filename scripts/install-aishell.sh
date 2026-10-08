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
# Release channel: 'latest' (default) or a version directory name such as
# '0.2.1-alpha.1' to pin a specific release.
CHANNEL="${AISHELL_CHANNEL:-latest}"
TARGET="${AISHELL_TARGET:-linux-x64}"
TARBALL="ai-shell-${TARGET}.tar.gz"
INSTALL_DIR="$HOME/.aishell-app"
URL="${BUCKET_BASE%/}/${CHANNEL}/${TARBALL}"

command -v curl >/dev/null || { echo "curl is required" >&2; exit 1; }
[ "$(uname -m)" = "x86_64" ] || { echo "this build is x64 only (found $(uname -m))" >&2; exit 1; }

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

# Launcher with root-sandbox handling baked in.
mkdir -p "$HOME/.local/bin"
cat > "$HOME/.local/bin/aishell" <<LAUNCHER
#!/usr/bin/env bash
export ELECTRON_DISABLE_SANDBOX=1
exec "$APP" "\$@"
LAUNCHER
chmod +x "$HOME/.local/bin/aishell"

# Remember which release this install came from (the tarball path on OBS).
printf '%s\n' "$CHANNEL" > "$INSTALL_DIR/.release-channel"

case ":$PATH:" in
  *":$HOME/.local/bin:"*) ;;
  *) echo "note: add ~/.local/bin to your PATH to use the 'aishell' command" ;;
esac

echo "Installed. Starting AI Shell…"
exec "$HOME/.local/bin/aishell"
