#!/usr/bin/env bash
# AI Shell one-click installer.
#
# End users run:
#   curl -fsSL <bucket-url>/install.sh | bash
#
# Downloads the artifact tarball from the same bucket, unpacks it under
# ~/.aishell-app, creates an `aishell` launcher on the PATH, and starts the
# application. Linux x64 + arm64.
#
# Artifact naming contract (builder/cli.mjs):
#   ai-shell-<dist-version>+base<base-tag>-linux-{x64,arm64}.tar.gz (+ .sha256 sidecar)
set -euo pipefail

BUCKET_BASE="${AISHELL_BUCKET_BASE:-https://aicore.obs.cn-north-4.myhuaweicloud.com/aishell}"
# Release directory: 'latest' (default) or a dist version directory such as
# '0.1.0-alpha.1' to pin a specific release. The directory identifies the
# version; the tarball filename is fixed.
CHANNEL="${AISHELL_CHANNEL:-latest}"
# Target defaults to the host CPU the user is running (x86_64 → x64 build,
# aarch64 → arm64 build); AISHELL_TARGET overrides for pinning tests.
TARGET="${AISHELL_TARGET:-}"
TARBALL="ai-shell-${TARGET}.tar.gz"
INSTALL_DIR="$HOME/.aishell-app"
URL="${BUCKET_BASE%/}/${CHANNEL}/${TARBALL}"

command -v curl >/dev/null || { echo "curl is required" >&2; exit 1; }
if [ -z "$TARGET" ]; then
  case "$(uname -m)" in
    x86_64)  TARGET="linux-x64" ;;
    aarch64) TARGET="linux-arm64" ;;
    *)       echo "unsupported CPU architecture: $(uname -m) (supported: x86_64, aarch64)" >&2; exit 1 ;;
  esac
  TARBALL="ai-shell-${TARGET}.tar.gz"
  URL="${BUCKET_BASE%/}/${CHANNEL}/${TARBALL}"
fi

# A running instance must stop before its files can be replaced (the app
# holds a single-instance lock, and unpacking over a live binary is
# unreliable). Ask the user; a refused question aborts the install.
if pgrep -f "$INSTALL_DIR/linux-unpacked/@deepseek-aidsh-desktop" >/dev/null 2>&1; then
  echo "AI Shell is running. The install needs to close it first."
  # read from /dev/tty: under `curl | bash` stdin is the pipe, not the keyboard
  answer=""
  if [ -r /dev/tty ]; then
    printf 'Close it and continue? [y/N] '
    read -r answer < /dev/tty || answer=""
  fi
  case "$answer" in
    y|Y|yes|YES)
      pkill -f "$INSTALL_DIR/linux-unpacked/@deepseek-aidsh-desktop" 2>/dev/null || true
      sleep 1
      ;;
    *)
      echo "Install cancelled (nothing was changed)."
      exit 1
      ;;
  esac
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

# CLI launcher (plan §1.5 / route A5): the `aishell` command is the CLI
# entry — same allocation as the official model (PATH `dsh` IS the CLI on
# macOS; the desktop launches via icon). The launcher ships inside the
# artifact (resources/aishell-launcher/aishell) so the CLI form and the
# desktop form travel in one package; it pins DSH_HOME to ~/.aishell and
# runs the same preinstaller module the desktop's D5 seam imports.
# The desktop keeps its own GUI launch (icon / menu); an existing
# ~/.local/bin/aishell from an older install pointed at the desktop exec —
# this rebinds it to the CLI (documented in the README pair).
LAUNCHER_SRC="$INSTALL_DIR/linux-unpacked/resources/aishell-launcher/aishell"
[ -f "$LAUNCHER_SRC" ] || { echo "artifact is missing the CLI launcher ($LAUNCHER_SRC)" >&2; exit 1; }
mkdir -p "$HOME/.local/bin"
# Symlink, never copy: the launcher locates the artifact by resolving its own
# symlink chain back to the install location — the official command
# installation symlinks for exactly this reason (command-installation.ts). A
# copied file resolves relative to ~/.local/bin and finds no artifact (found
# in review: the copy deploy made every installed `aishell` invocation fail
# with "binary not found"). -sfn replaces either a regular file left by
# earlier alphas or a stale symlink in one step; the target path is stable
# across upgrades (fixed INSTALL_DIR layout, unpacked in place).
ln -sfn "$LAUNCHER_SRC" "$HOME/.local/bin/aishell"

# A3 desktop wrapper (design §5): the graphical entry carries apply-on-quit
# update semantics. Absent in pre-A3 artifacts — fall back to the raw binary
# so an old-artifact reinstall keeps working through this same install.sh.
WRAPPER_SRC="$INSTALL_DIR/linux-unpacked/resources/aishell-launcher/aishell-desktop"
if [ -f "$WRAPPER_SRC" ]; then
  DESKTOP_EXEC="$WRAPPER_SRC"
else
  DESKTOP_EXEC="$APP"
fi

# Coexistence note (plan §1.5): the official DSH CLI is a separate command
# (`dsh`) with its own data domain (~/.dsh). Both can live on one machine.
if command -v dsh >/dev/null 2>&1; then
  echo "note: detected the official 'dsh' command ($(command -v dsh)) — AI Shell ('aishell') and DSH ('dsh') coexist: separate commands, separate data (~/.aishell vs ~/.dsh)."
fi

# Remember which release this install came from (the tarball path on OBS).
printf '%s\n' "$CHANNEL" > "$INSTALL_DIR/.release-channel"

# Make the 'aishell' command usable immediately and on future logins:
# add ~/.local/bin to PATH in the shell profile when it is missing. Idempotent
# (guarded by the marker comment) and only touches ~/.profile / ~/.bashrc,
# never system files.
ensure_path() {
  # Already in PATH (e.g. Debian/Ubuntu skel .profile adds ~/.local/bin
  # automatically — that's why some machines "just work"): nothing to do.
  case ":$PATH:" in
    *":$HOME/.local/bin:"*) PATH_INHERITED=1; return 0 ;;
  esac
  local marker='# aishell-installer PATH'
  local line='export PATH="$HOME/.local/bin:$PATH"'
  # Which rc files to write depends on the user's login shell: zsh never
  # reads .profile/.bashrc, so a bash-only write leaves zsh users with no
  # PATH even in NEW terminals (found on an openEuler arm64 box where the
  # user's shell was zsh — install looked fine, `aishell: command not found`
  # in every terminal). $SHELL survives the curl|bash pipe and reports the
  # invoking user's login shell.
  local login_shell="${SHELL:-/bin/sh}"
  local rcs=()
  case "$login_shell" in
    */zsh)
      rcs=("$HOME/.zshrc" "$HOME/.profile")
      ;;
    */fish)
      rcs=()
      ;;
    *)
      # bash / sh / dash / anything POSIX: .profile (login) + .bashrc (interactive)
      rcs=("$HOME/.profile" "$HOME/.bashrc")
      ;;
  esac
  for rc in "${rcs[@]}"; do
    [ -f "$rc" ] || touch "$rc"
    grep -qF "$marker" "$rc" || printf '\n%s\n%s\n' "$marker" "$line" >> "$rc"
  done
  if [[ "$login_shell" == */fish ]]; then
    # fish is not POSIX-sh; write its native form instead.
    local fish_rc="$HOME/.config/fish/aishell-path.fish"
    mkdir -p "$(dirname "$fish_rc")"
    printf '# aishell-installer PATH\nfish_add_path "$HOME/.local/bin"\n' > "$fish_rc"
    echo "note: fish shell detected — wrote $fish_rc"
  fi
  # Current session: export so the running shell's children see it too.
  # (This cannot reach the PARENT shell — a child process can never modify
  # its parent's environment. That's why the usage note below says "new
  # terminals"; for the CURRENT one the user exports by hand or rehashes.)
  export PATH="$HOME/.local/bin:$PATH"
  echo "note: 'aishell' command ready in new terminals (rc written for $(basename "$login_shell"))"
}

# The three entries of the dual-form product (plan §1.5): menu icon for the
# desktop, `aishell` for the CLI. Terminal-to-GUI is `aishell web` (the web
# form IS that path — no separate desktop command, user decision 2026-10-13).
# English-only, and --proxy-auth stays out of this output (user decision
# 2026-10-17): the flag serves one specific Workspace reverse-proxy
# deployment, not the install audience — the README pair documents it.
# 2026-10-17, second round: the menu entry leads in plain language first,
# the command list follows (menu as the primary entry, CLI as the other).
print_usage() {
  cat <<'USAGE'
You'll find AI Shell in your applications menu — you can also use it from the command line:

Usage:
  aishell web           start the web form (full UI opens in the browser)
  aishell upgrade       check version and upgrade
  aishell --version     print the version
USAGE
}
ensure_path

# XDG menu entry (plan §1.5, graphical form's launcher): the official base
# never built a Linux command/menu installation (EUNSUPPORTED), and the
# desktop form had no entry point beyond the installer's own auto-start.
# Applications-menu entry per the freedesktop spec; ~/, never system dirs.
# Idempotent overwrite. Reuses the appId already wired through dotenv (D6).
DESKTOP_DIR="$HOME/.local/share/applications"
mkdir -p "$DESKTOP_DIR"
cat > "$DESKTOP_DIR/com.huaweicloud.aishell.desktop" <<DESKTOP_ENTRY
[Desktop Entry]
Type=Application
Name=AI Shell
Comment=Huawei Cloud AI Shell
Exec=$DESKTOP_EXEC --no-sandbox
Icon=$INSTALL_DIR/linux-unpacked/resources/icon.png
Terminal=false
Categories=Development;
StartupWMClass=@deepseek-aidsh-desktop
DESKTOP_ENTRY
# Refresh the menu cache where the tool exists (absent on minimal WSL).
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$DESKTOP_DIR" 2>/dev/null || true

# No launch, ever (user decision 2026-10-13, second round — the first fix
# still asked-and-launched, which imported GUI-installer etiquette into a
# terminal context; terminal installers across the Linux ecosystem print
# next steps and stop: apt, rustup, homebrew, VS Code's .deb all behave
# this way, and none of them start anything). A fresh first launch also
# runs the offline preinstall — the user launching it deliberately beats
# an installer-fired one they didn't ask for and may misread as breakage.
# The prompt returns immediately; the usage block names every entry.
echo "Installed."
# Why the current terminal still needs a hand: this script ran as a child of
# the user's shell (curl | bash), and a child process cannot modify its
# parent's environment — the PATH write above only reaches NEW terminals.
# Say so plainly instead of implying "ready everywhere".
if [ -z "${PATH_INHERITED:-}" ]; then
  echo 'note: to use it in the current terminal right away: export PATH="$HOME/.local/bin:$PATH" (new terminals need nothing)'
fi
print_usage
