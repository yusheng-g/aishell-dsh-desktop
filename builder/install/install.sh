#!/usr/bin/env bash
# AI Shell one-click installer.
#
# End users run:
#   curl -fsSL <bucket-url>/install.sh | bash
#
# Linux x64: downloads the AppImage artifact from the same bucket,
# verifies the sha256 sidecar, extracts it under ~/.aishell-app into the
# unpacked-tree layout, creates an `aishell` launcher on the PATH, and
# prints next steps. Linux arm64: same flow with a tar.gz artifact.
#
# macOS arm64 + x64 (dmg contract, docs/mac-build-guide.md §8): downloads
# ai-shell-mac-<arch>.dmg, verifies the sha256 sidecar, mounts it, copies
# AI Shell.app into /Applications (or ~/Applications when not writable),
# clears the download quarantine, and installs the `aishell` CLI command
# (D12 rev3: /usr/local/bin when the user can write it, else ~/.local/bin
# with an rc PATH line — the same command allocation Linux and Windows use).
#
# Artifact naming contract (builder/cli.mjs):
#   ai-shell-<target>.AppImage  (linux-x64, the official 0.3.0 AppImage lane)
#   ai-shell-<target>.tar.gz   (linux-arm64, tar directory form)
#   ai-shell-<target>.dmg       (mac-x64 / mac-arm64, disk image form)
#   (+ .sha256 sidecar for every artifact)
#
# Linux layout law: the install directory is the extracted tree
# ~/.aishell-app/linux-unpacked (binary beside resources/) — the same
# shape the tar lane shipped and every dist-owned walker (CLI launcher
# resolution, update-module installRoot(), desktop wrapper, uninstaller)
# anchors on. The AppImage is the TRANSPORT form; --appimage-extract is
# the unpack primitive (the static runtime's squashfs begins at the
# runtime's byte offset, so a plain unsquashfs cannot read it).
set -euo pipefail

BUCKET_BASE="${AISHELL_BUCKET_BASE:-https://aishell.obs.cn-north-4.myhuaweicloud.com/pkg}"
# Release directory: 'latest' (default) or a dist version directory such as
# '0.1.0-alpha.1' to pin a specific release. The directory identifies the
# version; the artifact filename is fixed per platform.
CHANNEL="${AISHELL_CHANNEL:-latest}"
# Target defaults to the host CPU the user is running (x86_64 → x64 build,
# aarch64 → arm64 build); AISHELL_TARGET overrides for pinning tests.
TARGET="${AISHELL_TARGET:-}"
# The linux-x64 artifact is the AppImage; arm64 keeps the tar.gz (the
# official base has no arm64 AppImage target — our custom lane). Resolved
# per-target below.
ARTIFACT=""
INSTALL_DIR="$HOME/.aishell-app"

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

# Make the 'aishell' command usable immediately and on future logins:
# add ~/.local/bin to PATH in the shell profile when it is missing. Idempotent
# (guarded by the marker comment) and only touches ~/.profile / ~/.bashrc,
# never system files. Defined before the platform branches — the macOS leg
# calls it too (the ~/.local/bin fallback of the D12 rev3 command install;
# macOS's default shell is zsh, so the zsh rc handling below is exactly the
# mac case).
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

# ─── macOS branch (dmg install contract, mac-build-guide §8) ──────────────
# Everything below `exit 0` in this branch is macOS-only; the Linux flow
# follows unchanged. No ~/.aishell-app layout and no installer state inside
# the bundle (the A3 updater's installRoot() walk ends at the bundle's
# Resources/, so .release-channel would be signature-hostile AND wiped by
# every app update — its channel() already falls back to 'latest' when
# absent). The CLI command is a PATH symlink OUTSIDE the bundle (D12 rev3):
# nothing dist-owned lives inside the .app except what the packager sealed.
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

  # D12 rev3 (mac aishell command): retire a legacy `dsh` command the
  # pre-alpha.33 menu could install. Ownership is decided by the receipt the
  # upstream command-manager wrote next to the link: its "launcher" records
  # the target, and a target inside THIS bundle (or a predecessor at the
  # same path) means OUR install owned it — remove link + receipt together.
  # An official DSH desktop's dsh points elsewhere and stays untouched
  # (coexistence, plan §1.5); a foreign file with no receipt also stays.
  LEGACY_DSH="/usr/local/bin/dsh"
  LEGACY_RECEIPT="/usr/local/bin/.dsh-desktop-command.json"
  if [ -L "$LEGACY_DSH" ] && [ -f "$LEGACY_RECEIPT" ]; then
    if grep -q 'AI Shell.app' "$LEGACY_RECEIPT" 2>/dev/null; then
      rm -f "$LEGACY_DSH" "$LEGACY_RECEIPT"
      echo "note: removed the legacy 'dsh' command installed by an earlier AI Shell alpha (replaced by 'aishell')."
    fi
  fi

  # The CLI command (D12 rev3): symlink the dist launcher out of the bundle
  # onto the PATH. /usr/local/bin first — on the default PATH, admin-group
  # writable (the standard per-user lane on macOS), zero rc edits. When the
  # user cannot write it (non-admin), fall back to ~/.local/bin + ensure_path
  # — the same Linux allocation. Symlink, never copy: the launcher resolves
  # its own symlink chain back to the bundle (the official command
  # installation symlinks for exactly this reason); a copied file would find
  # no artifact. The target path is stable across menu-driven upgrades (the
  # A3 darwin-install chain replaces /Applications/AI Shell.app in place).
  CLI_SRC="$DEST_DIR/AI Shell.app/Contents/Resources/aishell-launcher/aishell"
  if [ ! -f "$CLI_SRC" ]; then
    echo "note: this build ships no CLI launcher — skipping the 'aishell' command (app-only install)." >&2
  else
    BIN_DIR="/usr/local/bin"
    if [ -w "$BIN_DIR" ]; then
      ln -sfn "$CLI_SRC" "$BIN_DIR/aishell"
      echo "note: 'aishell' command installed at $BIN_DIR/aishell"
    else
      mkdir -p "$HOME/.local/bin"
      ln -sfn "$CLI_SRC" "$HOME/.local/bin/aishell"
      ensure_path
      echo "note: /usr/local/bin is not writable — 'aishell' installed at ~/.local/bin/aishell"
    fi
    # Coexistence note (plan §1.5), same as the Linux leg.
    if command -v dsh >/dev/null 2>&1; then
      echo "note: detected the official 'dsh' command ($(command -v dsh)) — AI Shell ('aishell') and DSH ('dsh') coexist: separate commands, separate data (~/.aishell vs ~/.dsh)."
    fi
  fi

  echo "Installed."
  echo "Open AI Shell from Launchpad or $DEST_DIR — the first launch may take a moment (plugin preinstall)."
  echo "Command line: aishell web (start the web form) · aishell --version · upgrades: AI Shell menu → Check for Updates…"
  exit 0
fi

# ─── Linux flow ────────────────────────────────────────────────────────────
if [ -z "$TARGET" ]; then
  case "$(uname -m)" in
    x86_64)  TARGET="linux-x64" ;;
    aarch64) TARGET="linux-arm64" ;;
    *)       echo "unsupported CPU architecture: $(uname -m) (supported: x86_64, aarch64)" >&2; exit 1 ;;
  esac
fi
# The artifact form per target: x64 ships the AppImage (the official 0.3.0
# lane), arm64 the tar.gz (our custom lane, S7's future AppImage extension
# aside).
case "$TARGET" in
  linux-x64)    ARTIFACT="ai-shell-linux-x64.AppImage" ;;
  linux-arm64)  ARTIFACT="ai-shell-linux-arm64.tar.gz" ;;
  *)            echo "AISHELL_TARGET=$TARGET is not a linux target" >&2; exit 1 ;;
esac
URL="${BUCKET_BASE%/}/${CHANNEL}/${ARTIFACT}"

# A running instance must stop before its files can be replaced (the app
# holds a single-instance lock, and replacing a live binary tree is
# unreliable). The anchor enumerates both era binary names under the
# install layout (deepseek-harness and the pre-0.3.0 @-prefixed
# name) — an alternation, not a character class: deepseek-harness
# shares no substring with the old name that a class could catch, so an upgrading user on the old build is asked to
# close too. Scoped to the layout so unrelated processes never match.
# Ask the user; a refused question aborts the install.
if pgrep -f "$INSTALL_DIR/[@]deepseek-aidsh-desktop|$INSTALL_DIR.*[d]eepseek-harness" -a 2>/dev/null | grep -v -- "--expose-internals" | grep -q .; then
  echo "AI Shell is running. The install needs to close it first."
  # read from /dev/tty: under `curl | bash` stdin is the pipe, not the keyboard
  answer=""
  if [ -r /dev/tty ]; then
    printf 'Close it and continue? [y/N] '
    read -r answer < /dev/tty 2>/dev/null || answer=""
  fi
  case "$answer" in
    y|Y|yes|YES)
      pkill -f "$INSTALL_DIR/[@]deepseek-aidsh-desktop|$INSTALL_DIR.*[d]eepseek-harness" 2>/dev/null || true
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
# Pinned historical channels (AISHELL_CHANNEL=<old version>) predate the
# AppImage lane: their dirs carry only the tar.gz, and a hardcoded AppImage
# name 403s there (found live: channel 0.0.9 install). Probe the artifact
# once with a HEAD request; a missing AppImage falls back to the tar.gz
# form that channel actually ships. The checksum sidecar follows the same
# fallback (both files live beside each other).
if [ "$ARTIFACT" = "ai-shell-linux-x64.AppImage" ] \
  && ! curl -fsSI --max-time 20 "$URL" >/dev/null 2>&1; then
  ARTIFACT="ai-shell-linux-x64.tar.gz"
  URL="${BUCKET_BASE%/}/${CHANNEL}/${ARTIFACT}"
  echo "No AppImage on this channel — using the tar.gz form ($URL)…" >&2
fi
fetch "$URL" "/tmp/${ARTIFACT}" || { echo "download failed: $URL" >&2; rm -f "/tmp/${ARTIFACT}"; exit 1; }

# Verify the download against the published checksum before unpacking.
SUM_URL="${URL}.sha256"
fetch "$SUM_URL" "/tmp/${ARTIFACT}.sha256" || { echo "download failed: $SUM_URL" >&2; rm -f "/tmp/${ARTIFACT}"; exit 1; }
EXPECTED="$(cut -d' ' -f1 "/tmp/${ARTIFACT}.sha256")"
rm -f "/tmp/${ARTIFACT}.sha256"
command -v sha256sum >/dev/null || { echo "sha256sum is required to verify the download" >&2; exit 1; }
ACTUAL="$(sha256sum "/tmp/${ARTIFACT}" | cut -d' ' -f1)"
if [ "$ACTUAL" != "$EXPECTED" ]; then
  rm -f "/tmp/${ARTIFACT}"
  echo "checksum mismatch: download is corrupted" >&2
  echo "  expected $EXPECTED" >&2
  echo "  actual   $ACTUAL" >&2
  exit 1
fi
echo "Checksum OK ($EXPECTED)"

# Atomic unpack (settings-update-button task, 2026-10-21 — same-class fix as
# the launcher's embedded chains): unpack into .new/, then swap in one mv.
# install.sh is a FRESH install with no old tree to protect, but a
# half-unpacked install dir is still a corpse (a re-run would rm it, yet a
# user who inspects first sees a broken tree); the atomic form leaves either
# nothing or a complete install. Kept in step with the launcher chains by
# hand — the verify battery is the drift detector. Per-target unpack
# primitive: the AppImage extracts via its own runtime into
# squashfs-root/ (the static runtime's squashfs sits behind its byte
# offset, so a plain unsquashfs cannot read it; the extracted root IS the
# old linux-unpacked content plus AppRun/.DirIcon/usr scaffolding — the
# battery's own normalization moves it up one level); the tar's root is
# linux-unpacked/ directly.
echo "Unpacking to $INSTALL_DIR…"
rm -rf "$INSTALL_DIR/linux-unpacked.new"
mkdir -p "$INSTALL_DIR/linux-unpacked.new"
case "$ARTIFACT" in
  *.AppImage)
    if ! (cd "$INSTALL_DIR/linux-unpacked.new" && chmod +x "/tmp/${ARTIFACT}" && "/tmp/${ARTIFACT}" --appimage-extract >/dev/null 2>&1) \
       || ! mv "$INSTALL_DIR/linux-unpacked.new/squashfs-root/"* "$INSTALL_DIR/linux-unpacked.new/" 2>/dev/null; then
      rm -rf "$INSTALL_DIR/linux-unpacked.new" "/tmp/${ARTIFACT}"
      echo "AppImage extraction failed (is the download complete?)" >&2
      exit 1
    fi
    rmdir "$INSTALL_DIR/linux-unpacked.new/squashfs-root" 2>/dev/null || true
    ;;
  *)
    tar -xzf "/tmp/${ARTIFACT}" -C "$INSTALL_DIR/linux-unpacked.new" || { rm -rf "$INSTALL_DIR/linux-unpacked.new" "/tmp/${ARTIFACT}"; exit 1; }
    ;;
esac
rm -rf "$INSTALL_DIR/linux-unpacked"
if [ -d "$INSTALL_DIR/linux-unpacked.new/linux-unpacked" ]; then
  mv "$INSTALL_DIR/linux-unpacked.new/linux-unpacked" "$INSTALL_DIR/linux-unpacked"
else
  mv "$INSTALL_DIR/linux-unpacked.new" "$INSTALL_DIR/linux-unpacked"
fi
rm -rf "$INSTALL_DIR/linux-unpacked.new"
rm -f "/tmp/${ARTIFACT}"

# Dual-era binary resolution: 0.3.0 renamed the executable to
# deepseek-harness; pre-0.3.0 installs carry the @-prefixed name. The
# install dir's binary is whichever the artifact ships — probe both so a
# re-install over an older era keeps working through this same script.
APP="$INSTALL_DIR/linux-unpacked/deepseek-harness"
if [ ! -x "$APP" ] && [ -x "$INSTALL_DIR/linux-unpacked/@deepseek-aidsh-desktop" ]; then
  APP="$INSTALL_DIR/linux-unpacked/@deepseek-aidsh-desktop"
fi
chmod +x "$APP" 2>/dev/null || true

# Electron runtime libraries (2026-10-20, born on a headless ECS: the CLI
# form runs the Electron binary in Node mode, but its ELF dynamic
# dependencies are the same GUI chain — libgtk/libnss/libatk/… — whether a
# desktop exists or not. A minimal server image lacks them; the install
# itself succeeds and the failure surfaces only on the user's first
# `aishell` command, the most misleading place possible. This block detects
# the gap against the binary itself (never guesses from the distro: the
# only reliable fact is what ldd cannot resolve) and installs what the
# host's package manager calls it.
#
# RULING — the embedded upgrade chain in builder/launcher/aishell does NOT
# get this block, deliberately: an upgrade never uninstalls system
# libraries, so anything that can run the upgrade already had its first
# install resolve them; and the embedded copy is kept in step with this
# file BY HAND (the battery's upgrade legs are the drift detector), so
# smaller means less drift surface. Do not "helpfully" sync this in.
#
# Failure paths: no known package manager, no root/sudo, or a .so outside
# the mapping table below — none of these abort the install. The artifact
# is already on disk and intact; the missing piece is a system concern the
# user may have opinions about (a corporate image, a read-only rootfs).
# Each path prints the exact manual command instead and exits success.
ensure_runtime_libs() {
  # Detect against the real binary. `ldd` itself can be absent on truly
  # minimal images: that is the guidance path, not a crash (set -e safe).
  MISSING_SO="$(ldd "$APP" 2>/dev/null | awk '/not found/{print $1}' | sort -u || true)"
  if [ -z "$MISSING_SO" ] && command -v ldd >/dev/null 2>&1; then
    return 0 # everything resolves — zero output, zero disturbance (AC1)
  fi
  if ! command -v ldd >/dev/null 2>&1; then
    echo "note: cannot check runtime libraries (ldd not found). If 'aishell' later reports missing libraries, install the GTK/NSS/ALSA stack for your distribution." >&2
    return 0
  fi
  echo "Missing runtime libraries detected (no-desktop systems need these for the aishell command):"
  printf '  %s\n' $MISSING_SO

  # Library -> package name, per package manager. Names differ across
  # families (RHEL spells the X11 ones with capitals: libXcomposite vs
  # libxcomposite). Anything unmapped goes to the manual-guidance list —
  # we never guess-install a package for a .so we cannot name.
  local -A apt_map dnf_map
  apt_map[libgtk-3]=libgtk-3-0        dnf_map[libgtk-3]=gtk3
  apt_map[libnss3]=libnss3            dnf_map[libnss3]=nss
  apt_map[libatk-1.0]=libatk1.0-0     dnf_map[libatk-1.0]=atk
  apt_map[libatk-bridge-2.0]=libatk-bridge2.0-0 dnf_map[libatk-bridge-2.0]=at-spi2-atk
  apt_map[libcups]=libcups2           dnf_map[libcups]=cups-libs
  apt_map[libdrm]=libdrm2             dnf_map[libdrm]=libdrm
  apt_map[libgbm]=libgbm1             dnf_map[libgbm]=mesa-libgbm
  apt_map[libasound]=libasound2       dnf_map[libasound]=alsa-lib
  apt_map[libxss]=libxss1             dnf_map[libxss]=libXScrnSaver
  apt_map[libXcomposite]=libxcomposite1 dnf_map[libXcomposite]=libXcomposite
  apt_map[libXdamage]=libxdamage1     dnf_map[libXdamage]=libXdamage
  apt_map[libXfixes]=libxfixes3       dnf_map[libXfixes]=libXfixes
  apt_map[libXrandr]=libxrandr2       dnf_map[libXrandr]=libXrandr
  apt_map[libpango-1.0]=libpango-1.0-0 dnf_map[libpango-1.0]=pango
  apt_map[libcairo]=libcairo2         dnf_map[libcairo]=cairo
  apt_map[libxkbcommon]=libxkbcommon0 dnf_map[libxkbcommon]=libxkbcommon
  # Match a .so base name against the table keys. Two .so naming shapes
  # exist and they pull OPPOSITE directions (found live on the ECS, twice):
  #   libatk-bridge-2.0.so.0 -> table key libatk-bridge  (the -<ver> tail
  #   is NOT part of the key and must be stripped), while libatk-1.0.so.0
  #   -> table key libatk-1.0 (the -<ver> tail IS part of the key and must
  #   stay). A single regex cannot tell them apart — look the raw name up
  #   FIRST, fall back to the stripped form only when the raw miss.
  so_key() { printf '%s' "$1" | sed 's/\.so\..*$//; s/\.so$//'; }
  so_key_stripped() { so_key "$1" | sed 's/-[0-9][0-9.]*$//'; }
  # (libgtk-3 also carries a key-internal number: the raw lookup catches it
  # because the table key is spelled libgtk-3, not libgtk.)

  local PM=""
  if command -v apt-get >/dev/null 2>&1; then PM=apt
  elif command -v dnf >/dev/null 2>&1; then PM=dnf
  elif command -v yum >/dev/null 2>&1; then PM=yum
  fi
  # zypper/pacman: framework present, mapping intentionally unlisted (PRD
  # non-goal) — the guidance path below prints the raw .so list for them.

  local guidance=() pkgs=() so
  for so in $MISSING_SO; do
    local key raw; key="$(so_key "$so")"; raw="$key"
    local pkg=""
    case "$PM" in
      apt)
        pkg="${apt_map[$key]:-}"
        [ -z "$pkg" ] && { key="$(so_key_stripped "$so")"; pkg="${apt_map[$key]:-}"; }
        ;;
      dnf|yum)
        pkg="${dnf_map[$key]:-}"
        [ -z "$pkg" ] && { key="$(so_key_stripped "$so")"; pkg="${dnf_map[$key]:-}"; }
        ;;
    esac
    [ -n "$pkg" ] && pkgs+=("$pkg") || guidance+=("$so")
  done

  # Privilege tier: root installs directly; sudo present asks nothing
  # (installing system packages IS the visible privileged action this
  # script was piped into); neither present -> guidance only (AC3).
  local CAN_INSTALL=0
  if [ "$(id -u)" = 0 ]; then CAN_INSTALL=1
  elif command -v sudo >/dev/null 2>&1; then CAN_INSTALL=1
  fi

  if [ "$CAN_INSTALL" = 1 ] && [ ${#pkgs[@]} -gt 0 ]; then
    echo "Installing ${#pkgs[@]} package(s) for the missing libraries…"
    # Sudo password noise control (found on the ECS degradation run): a
    # passwordless-failing sudo prints one full error PER PACKAGE (eleven
    # identical blocks). Probe ONCE with sudo -n true; a failing probe
    # means no usable sudo HERE (no tty, no NOPASSWD) — drop to the
    # guidance path immediately instead of retrying per package.
    if [ "$(id -u)" != 0 ] && ! sudo -n true 2>/dev/null; then
      echo "note: sudo is unavailable in this session (no terminal for a password) — leaving library installation to the guidance below." >&2
      CAN_INSTALL=0
    else
      case "$PM" in
        apt)
          # noninteractive: stdin is the curl|bash pipe, not a keyboard;
          # -qq keeps apt's progress noise out of the installer's output.
          if [ "$(id -u)" = 0 ]; then
            DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "${pkgs[@]}" || CAN_INSTALL=0
          else
            DEBIAN_FRONTEND=noninteractive sudo apt-get install -y -qq "${pkgs[@]}" || CAN_INSTALL=0
          fi
          ;;
        dnf)
          if [ "$(id -u)" = 0 ]; then dnf install -y -q "${pkgs[@]}" || CAN_INSTALL=0
          else sudo dnf install -y -q "${pkgs[@]}" || CAN_INSTALL=0; fi
          ;;
        yum)
          if [ "$(id -u)" = 0 ]; then yum install -y -q "${pkgs[@]}" || CAN_INSTALL=0
          else sudo yum install -y -q "${pkgs[@]}" || CAN_INSTALL=0; fi
          ;;
      esac
    fi
  fi

  # Re-check: installing may resolve all but a straggler (versioned .so,
  # partial mirror). Never exit-1 here — the artifact is installed and the
  # user can finish the system side by hand; say it loudly instead.
  local STILL_MISSING
  STILL_MISSING="$(ldd "$APP" 2>/dev/null | awk '/not found/{print $1}' | sort -u || true)"
  if [ -n "$STILL_MISSING" ]; then
    echo "WARNING: some libraries are still missing after the attempt:" >&2
    printf '  %s\n' $STILL_MISSING >&2
    CAN_INSTALL=0
  fi
  if [ "$CAN_INSTALL" != 1 ] || [ ${#guidance[@]} -gt 0 ]; then
    echo "AI Shell is installed, but the system needs these libraries before the 'aishell' command will run:" >&2
    { [ ${#guidance[@]} -gt 0 ] && printf '  (unmapped) %s\n' "${guidance[@]}"; } >&2
    echo "  Ask an administrator (or run with sudo) to install the GTK/NSS/ALSA stack, e.g.:" >&2
    case "$PM" in
      apt) echo "    sudo apt-get install libgtk-3-0 libnss3 libasound2 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libgbm1 libxss1 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libpango-1.0-0 libcairo2" >&2 ;;
      dnf|yum) echo "    $PM install gtk3 nss alsa-lib atk at-spi2-atk cups-libs libdrm mesa-libgbm libXScrnSaver libxkbcommon libXcomposite libXdamage libXfixes libXrandr pango cairo" >&2 ;;
      *) echo "    (no apt/dnf/yum detected — use your distribution's packages for the libraries listed above)" >&2 ;;
    esac
  else
    echo "Runtime libraries installed — 'aishell' is ready to run."
  fi
}
ensure_runtime_libs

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
  aishell acp           serve the ACP stdio API (for editor/IDE agent integrations; Linux)
  aishell upgrade       check version and upgrade
  aishell --version     print the version

Declare the permission posture of one launch (two independent systems):
  aishell --permission <read-only|workspace-write|danger-full-access> <command>
                                local files and shell on this machine:
                                what the AI may read, write, and run here
  aishell --huaweicloud-permission <read-only|read-write> <command>
                                Huawei Cloud resources in the account:
                                whether the AI may create, modify, or delete them
  Applies to THIS launch only — back to the built-in defaults when the
  command exits; no flag = the safe defaults. The flags are consumed by
  the launcher, so they work the same for every subcommand. For scripts/CI:
    aishell --huaweicloud-permission read-write headless "plan the rollout"
  (see the README's permission section for the three scopes: launch flag,
  in-session picker, machine-wide shell export)

On a headless server (no desktop), serve the web UI for your browser:
  hostname -I                                   find this machine's LAN address (e.g. 192.168.0.151)
  aishell web --no-open --host <LAN-IP> --port 8080 --public-url http://<public-IP>:8080/ --trusted-host <public-IP>
                                                then open the printed http://<public-IP>:8080/?token=… URL
For LAN-only access the command is shorter (see the README's headless section for SSH-tunnel and TLS variants).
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

# Deep-link URL-handler entry (deeplink host delivery, design §10.1):
# registers the aishell:// scheme. NoDisplay=true keeps it out of the
# application menu — it exists only for the scheme-handler lookup.
# Exec points at the SOCKET HELPER (not the wrapper, not the bare binary):
# the wrapper's startup update check and pgrep early-exit both eat warm
# URLs before the app sees them; the bare binary is the slow
# spawn-a-second-Electron path for every warm click. The helper routes:
# socket hit = warm delivery to the running app; socket miss = spawn the
# app with the URL on its argv (the cold start).
DEEPLINK_HELPER="$INSTALL_DIR/linux-unpacked/resources/aishell-launcher/aishell-deeplink-helper"
if [ -f "$DEEPLINK_HELPER" ]; then
  cat > "$DESKTOP_DIR/aishell-url-handler.desktop" <<DEEPLINK_ENTRY
[Desktop Entry]
Type=Application
Name=AI Shell - URL Handler
Exec=$DEEPLINK_HELPER -- %U
Terminal=false
NoDisplay=true
MimeType=x-scheme-handler/aishell;
DEEPLINK_ENTRY
  # Pin the scheme default where xdg-mime exists (absent on minimal WSL —
  # the MimeType line alone still registers the association).
  command -v xdg-mime >/dev/null 2>&1 && xdg-mime default aishell-url-handler.desktop x-scheme-handler/aishell 2>/dev/null || true
else
  echo "note: this build ships no deep-link helper ($DEEPLINK_HELPER) — the aishell:// URL handler entry is skipped." >&2
fi
# Refresh the menu cache where the tool exists (absent on minimal WSL).
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$DESKTOP_DIR" 2>/dev/null || true

# ─── Install complete: notices, usage, and the start offer ─────────────────
echo "Installed."
# Why the current terminal still needs a hand: this script ran as a child of
# the user's shell (curl | bash), and a child process cannot modify its
# parent's environment — the PATH write above only reaches NEW terminals.
# Say so plainly instead of implying "ready everywhere".
if [ -z "${PATH_INHERITED:-}" ]; then
  # One blank line of separation, then a boxed notice: the export line is
  # the ONE thing a first-time user must copy, and a plain `note:` line
  # after a wall of installer output does not survive a first read-through
  # (user feedback: some machines' users never found it).
  echo
  cat <<'PATH_NOTICE'
+==================================================+
|                      NOTICE                      |
+==================================================+
To use it right now:
  export PATH="$HOME/.local/bin:$PATH"
Or start a new terminal
PATH_NOTICE
fi
print_usage

# ─── Post-install start ─────────────────────────────────────────────────────
# Owner decision 2026-11-18 — REVERSES the 2026-10-13 "no launch, ever" law
# (that reasoning — terminal installers print next steps and stop, apt /
# rustup / homebrew style — is preserved here as history: it held until the
# owner's own field use reported an installed-but-dark desktop reading as
# "did it work?"). New law: offer to start, default YES, asked AFTER the
# usage block so the guidance is on screen first and the answer's result
# line is the last thing the terminal shows.
#   GUI + interactive terminal → ask [Y/n] (Enter = start);
#   GUI + pipe (curl | bash)    → start directly (default-yes: under the
#                                 pipe there is no way to ask);
#   headless (no display)       → never spawn the GUI (on a headless box
#                                 it dies silently — the failure class
#                                 documented on the upgrade relaunch
#                                 path); the usage block above already
#                                 names the web form for that case.
# The launch goes through the SAME wrapper the menu entry uses
# ($DESKTOP_EXEC — wrapper when the artifact ships it, raw binary as the
# pre-A3 fallback), so the startup update-check semantics and the menu
# form stay identical to a menu launch. The wrapper keeps the single-
# instance guard, so an accidental double-answer cannot stack instances.
# Output lands in first-launch.log, never /dev/null: a first-launch death
# must leave evidence for diagnosis.
# AISHELL_NO_START=1 is the automation escape hatch (the verify battery and
# CI drive this script with redirected stdio under a live DISPLAY — the
# pipe branch would otherwise launch a real GUI process on the test
# machine on every run).
start_now=""
if [ "${AISHELL_NO_START:-}" = 1 ]; then
  echo "AISHELL_NO_START=1 — skipping the post-install start."
elif [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
  if [ -t 0 ]; then
    printf 'Start AI Shell now? [Y/n] '
    # `|| true`, NOT `|| answer=""`: on EOF bash's read FAILS but has
    # already written any partial input into the variable — a user who
    # typed "n" then pressed Ctrl-D (no Enter) would have the refusal
    # wiped by the reset and fall into the default-start branch. With
    # `|| true` the partial "n" survives and the skip branch wins;
    # a bare EOF (no input) leaves the pre-set "" → default start.
    answer=""
    read -r answer || true
    case "$answer" in
      n|N|no|NO) start_now="" ;;
      *) start_now=1 ;;
    esac
  else
    start_now=1
  fi
fi
if [ -n "$start_now" ]; then
  echo "Starting AI Shell — the window opens in a moment (first launch runs the plugin preinstall)…"
  # env -u: the spawned app must match a MENU launch, not inherit this
  # script's one-shot variables — AISHELL_CHANNEL/AISHELL_BUCKET_BASE are
  # install-time pins (a pinned-channel install would otherwise hijack the
  # app's own update checks to that channel forever).
  nohup env -u AISHELL_CHANNEL -u AISHELL_BUCKET_BASE -u AISHELL_NO_START \
    "$DESKTOP_EXEC" --no-sandbox </dev/null >>"$INSTALL_DIR/first-launch.log" 2>&1 &
elif [ -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
  echo "No graphical session detected — not starting the desktop app (run 'aishell web' to serve the UI instead)."
else
  echo "OK — you'll find AI Shell in your applications menu."
fi
