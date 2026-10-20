#!/usr/bin/env bash
# AI Shell one-click installer.
#
# End users run:
#   curl -fsSL <bucket-url>/install.sh | bash
#
# Linux x64 + arm64: downloads the artifact tarball from the same bucket,
# unpacks it under ~/.aishell-app, creates an `aishell` launcher on the PATH,
# and prints next steps.
#
# macOS arm64 + x64 (dmg contract, docs/mac-build-guide.md §8): downloads
# ai-shell-mac-<arch>.dmg, verifies the sha256 sidecar, mounts it, copies
# AI Shell.app into /Applications (or ~/Applications when not writable), and
# clears the download quarantine. The first mac release ships no `aishell`
# CLI (the launcher is Linux-layout-bound) — the app is the only entry.
#
# Artifact naming contract (builder/cli.mjs):
#   ai-shell-<target>.tar.gz   (linux-x64 / linux-arm64, tar directory form)
#   ai-shell-<target>.dmg      (mac-x64 / mac-arm64, disk image form)
#   (+ .sha256 sidecar for every artifact)
set -euo pipefail

BUCKET_BASE="${AISHELL_BUCKET_BASE:-https://aishell.obs.cn-north-4.myhuaweicloud.com/pkg}"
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

# Download with resume-retry: mid-transfer resets are common on long-haul
# links (field-hit 2026-10-20: two consecutive OBS dmg downloads died at
# 38%/30% with `Connection reset by peer` — curl's plain --retry does not
# cover error 56, a mid-body reset is not in its transient list). Five
# attempts, each resuming from the partial file (-C -; OBS and standard
# HTTP servers support ranges). A fresh attempt with no partial file is a
# plain full download.
fetch() {
  local url="$1" out="$2" attempt
  for attempt in 1 2 3 4 5; do
    if curl -fL --retry 3 -C - -o "$out" "$url"; then return 0; fi
    if [ "$attempt" -eq 5 ]; then return 1; fi
    echo "download interrupted (attempt $attempt/5) — resuming…" >&2
    sleep 2
  done
}

# ─── macOS branch (dmg install contract, mac-build-guide §8) ──────────────
# Everything below `exit 0` in this branch is macOS-only; the Linux flow
# follows unchanged. No ~/.aishell-app layout, no launcher, no PATH write:
# the first mac release has no `aishell` CLI (the packaged launcher resolves
# the Linux unpacked layout), and the app bundle must not carry installer
# state (the A3 updater's installRoot() walk ends at the bundle's Resources/,
# so .release-channel would be signature-hostile AND wiped by every app
# update — its channel() already falls back to 'latest' when absent).
if [ "$(uname -s)" = "Darwin" ]; then
  case "${AISHELL_TARGET:-}" in
    mac-x64|mac-arm64) TARGET="$AISHELL_TARGET" ;;
    "")
      case "$(uname -m)" in
        arm64)   TARGET="mac-arm64" ;;
        x86_64)  TARGET="mac-x64" ;;
        *)       echo "unsupported CPU architecture: $(uname -m) (supported: arm64, x86_64)" >&2; exit 1 ;;
      esac
      ;;
    *)
      echo "AISHELL_TARGET=$AISHELL_TARGET is not a mac target (this host is macOS: use mac-x64 or mac-arm64)" >&2
      exit 1
      ;;
  esac
  DMG="ai-shell-${TARGET}.dmg"
  URL="${BUCKET_BASE%/}/${CHANNEL}/${DMG}"

  # A running instance holds the single-instance lock and its bundle is about
  # to be replaced. Ask the user; a refused question aborts the install
  # (same UX as the Linux branch).
  if pgrep -f "AI Shell.app/Contents/MacOS" >/dev/null 2>&1; then
    echo "AI Shell is running. The install needs to close it first."
    answer=""
    if [ -r /dev/tty ]; then
      printf 'Close it and continue? [y/N] '
      read -r answer < /dev/tty 2>/dev/null || answer=""
    fi
    case "$answer" in
      y|Y|yes|YES)
        pkill -f "AI Shell.app/Contents/MacOS" 2>/dev/null || true
        sleep 1
        ;;
      *)
        echo "Install cancelled (nothing was changed)."
        exit 1
        ;;
    esac
  fi

  echo "Downloading AI Shell ($URL)…"
  fetch "$URL" "/tmp/${DMG}" || { echo "download failed: $URL" >&2; rm -f "/tmp/${DMG}"; exit 1; }

  # Verify the download against the published checksum before mounting.
  # macOS ships `shasum`, not `sha256sum` (mac-build-guide §3).
  SUM_URL="${URL}.sha256"
  fetch "$SUM_URL" "/tmp/${DMG}.sha256" || { echo "download failed: $SUM_URL" >&2; rm -f "/tmp/${DMG}"; exit 1; }
  EXPECTED="$(cut -d' ' -f1 "/tmp/${DMG}.sha256")"
  rm -f "/tmp/${DMG}.sha256"
  ACTUAL="$(shasum -a 256 "/tmp/${DMG}" | cut -d' ' -f1)"
  if [ "$ACTUAL" != "$EXPECTED" ]; then
    rm -f "/tmp/${DMG}"
    echo "checksum mismatch: download is corrupted" >&2
    echo "  expected $EXPECTED" >&2
    echo "  actual   $ACTUAL" >&2
    exit 1
  fi
  echo "Checksum OK ($EXPECTED)"

  # Mount read-only and locate the bundle by parsing the mount point (the
  # volume name may carry spaces; hdiutil output is tab-separated).
  MOUNT="$(hdiutil attach -nobrowse -readonly "/tmp/${DMG}" | tail -n1 | awk -F'\t' '{print $NF}' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
  cleanup_mount() { hdiutil detach "$MOUNT" >/dev/null 2>&1 || true; }
  if [ -z "$MOUNT" ] || [ ! -d "$MOUNT" ]; then
    echo "failed to mount the downloaded dmg" >&2; rm -f "/tmp/${DMG}"; exit 1
  fi
  if [ ! -d "$MOUNT/AI Shell.app" ]; then
    echo "dmg does not contain AI Shell.app" >&2; cleanup_mount; rm -f "/tmp/${DMG}"; exit 1
  fi

  # Destination: /Applications when the user can write it (admin group),
  # otherwise ~/Applications. A stale bundle is replaced in place — set -e
  # turns a failed rm/cp into a hard stop instead of a nested copy.
  DEST_DIR="/Applications"
  if [ ! -w "$DEST_DIR" ]; then
    DEST_DIR="$HOME/Applications"
    mkdir -p "$DEST_DIR"
  fi
  rm -rf "$DEST_DIR/AI Shell.app"
  if ! cp -R "$MOUNT/AI Shell.app" "$DEST_DIR/"; then
    echo "failed to copy AI Shell.app to $DEST_DIR" >&2; cleanup_mount; exit 1
  fi
  cleanup_mount
  rm -f "/tmp/${DMG}"

  # Ad-hoc signed, not notarized (unsigned first release): clear the download
  # quarantine so the first launch does not hit the Gatekeeper block. curl
  # itself sets no quarantine, but a dmg saved through a browser then
  # re-installed here would carry it; harmless when absent.
  xattr -dr com.apple.quarantine "$DEST_DIR/AI Shell.app" 2>/dev/null || true

  echo "Installed."
  echo "Open AI Shell from Launchpad or $DEST_DIR — the first launch may take a moment (plugin preinstall)."
  exit 0
fi

# ─── Linux flow (unchanged) ────────────────────────────────────────────────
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
    read -r answer < /dev/tty 2>/dev/null || answer=""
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
fetch "$URL" "/tmp/${TARBALL}" || { echo "download failed: $URL" >&2; rm -f "/tmp/${TARBALL}"; exit 1; }

# Verify the download against the published checksum before unpacking.
SUM_URL="${URL}.sha256"
fetch "$SUM_URL" "/tmp/${TARBALL}.sha256" || { echo "download failed: $SUM_URL" >&2; rm -f "/tmp/${TARBALL}"; exit 1; }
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
StartupWMClass=deepseek-ai-dsh-desktop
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
