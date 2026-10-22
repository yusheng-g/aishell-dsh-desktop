#!/bin/sh
# Launcher layout-resolution test (aishell command, D12 rev3 mac leg) —
# fake bundles, real launcher. Runs on ANY POSIX host: the Electron binary
# is stubbed with a script that prints its argv, ELECTRON_RUN_AS_NODE and
# cwd, then exits 23 (the exit code the official cli-launcher.spec pins).
#
#   sh builder/launcher/test-layout.sh
#
# Covers: macOS .app layout (MacOS/AI Shell), Linux unpacked layout
# (@deepseek-aidsh-desktop), the PATH-symlink deployment form install.sh
# creates, argument/env/cwd/exit propagation, the --version fast path
# against a fake aishell-version file, the macOS upgrade guard, and the
# loud failure when no binary fits the layout.
set -eu
HERE="$(cd "$(dirname "$0")" && pwd)"
WORK="$(mktemp -d /tmp/aishell-layout-test.XXXXXX)"
trap 'rm -rf "$WORK"' EXIT

fail() { echo "FAIL: $1" >&2; exit 1; }

# Stub "Electron": invoked as <binary> --expose-internals <entry> <args…>.
# Machine-readable line, exit 23.
make_stub_binary() { # $1 = binary path
  mkdir -p "$(dirname "$1")"
  cat > "$1" <<'STUB'
#!/bin/sh
printf 'STUB args=%s node=%s cwd=%s\n' "$*" "${ELECTRON_RUN_AS_NODE:-unset}" "$(pwd)"
exit 23
STUB
  chmod +x "$1"
}

# Stub asar CLI entry: exists so the launcher's exec target path resolves.
make_cli_entry() { # $1 = resources dir
  mkdir -p "$1/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib"
  : > "$1/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js"
}

LAUNCHER="$HERE/aishell"
CLI_REL='app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'

# ── macOS .app layout ─────────────────────────────────────────────────────
MAC_APP="$WORK/Applications/AI Shell.app"
mkdir -p "$MAC_APP/Contents/Resources/aishell-launcher"
cp "$LAUNCHER" "$MAC_APP/Contents/Resources/aishell-launcher/aishell"
chmod +x "$MAC_APP/Contents/Resources/aishell-launcher/aishell"
make_stub_binary "$MAC_APP/Contents/MacOS/AI Shell"
make_cli_entry "$MAC_APP/Contents/Resources"
printf '0.0.1-test\n' > "$MAC_APP/Contents/Resources/aishell-version"

# Deployment form: the PATH symlink install.sh creates (mac and Linux legs
# both), resolving back into the bundle through the launcher's own loop.
mkdir -p "$WORK/mac-bin"
ln -s "$MAC_APP/Contents/Resources/aishell-launcher/aishell" "$WORK/mac-bin/aishell"

out="$(cd "$WORK" && DSH_UPDATE_CHECK_OFF=1 "$WORK/mac-bin/aishell" plugin --profile web 'hello world' 2>&1)" && rc=0 || rc=$?
[ "$rc" = 23 ] || fail "mac layout: expected exit 23, got $rc"
case "$out" in
  *'args=--expose-internals '*"$CLI_REL"' plugin --profile web hello world'*) : ;;
  *) fail "mac layout: unexpected stub output: $out" ;;
esac
case "$out" in *'node=1'*) : ;; *) fail "mac layout: ELECTRON_RUN_AS_NODE not set" ;; esac
case "$out" in *"cwd=$WORK"*) : ;; *) fail "mac layout: cwd not preserved" ;; esac

# --version fast path: answers from the aishell-version file (dist version)
# without spawning the asar CLI (the stub would print its line).
vout="$(cd "$WORK" && DSH_UPDATE_CHECK_OFF=1 "$WORK/mac-bin/aishell" --version 2>&1)" || fail "mac --version exited non-zero"
[ "$vout" = "0.0.1-test" ] || fail "mac --version: expected 0.0.1-test, got: $vout"

# --version WITHOUT the check escape: exercises the capped update-check wait
# on both host shapes — GNU timeout on Linux, the poll-cap fallback on macOS
# (D12 rev3). The stub exits at once so the cap never bites; the version line
# must still lead the output (the check's line may follow).
vout2="$(cd "$WORK" && "$WORK/mac-bin/aishell" --version 2>&1)" || fail "mac --version (check path) exited non-zero"
case "$vout2" in
  '0.0.1-test'*) : ;;
  *) fail "mac --version (check path): version line not first: $vout2" ;;
esac

# Upgrade guard: mac declines with the menu pointer, exit 0, no CLI spawn.
uout="$(cd "$WORK" && DSH_UPDATE_CHECK_OFF=1 "$WORK/mac-bin/aishell" upgrade 2>&1)" || fail "mac upgrade guard exited non-zero"
case "$uout" in *macOS*) : ;; *) fail "mac upgrade guard: no macOS mention: $uout" ;; esac
case "$uout" in *STUB*) fail "mac upgrade guard: spawned the CLI anyway: $uout" ;; esac

# ── Linux unpacked layout (regression leg) ─────────────────────────────────
LIN="$WORK/linux-unpacked"
mkdir -p "$LIN/resources/aishell-launcher"
cp "$LAUNCHER" "$LIN/resources/aishell-launcher/aishell"
chmod +x "$LIN/resources/aishell-launcher/aishell"
make_stub_binary "$LIN/@deepseek-aidsh-desktop"
make_cli_entry "$LIN/resources"

lout="$(cd "$WORK" && DSH_UPDATE_CHECK_OFF=1 "$LIN/resources/aishell-launcher/aishell" web --port 0 2>&1)" && rc=0 || rc=$?
[ "$rc" = 23 ] || fail "linux layout: expected exit 23, got $rc"
case "$lout" in
  *'args=--expose-internals '*"$CLI_REL"' web --port 0'*) : ;;
  *) fail "linux layout: unexpected stub output: $lout" ;;
esac
case "$lout" in *'node=1'*) : ;; *) fail "linux layout: ELECTRON_RUN_AS_NODE not set" ;; esac

# ── broken layout: loud failure, never a limp ──────────────────────────────
BROKEN="$WORK/broken/AI Shell.app"
mkdir -p "$BROKEN/Contents/Resources/aishell-launcher"
cp "$LAUNCHER" "$BROKEN/Contents/Resources/aishell-launcher/aishell"
chmod +x "$BROKEN/Contents/Resources/aishell-launcher/aishell"
make_cli_entry "$BROKEN/Contents/Resources"

if bout="$(cd "$WORK" && DSH_UPDATE_CHECK_OFF=1 "$BROKEN/Contents/Resources/aishell-launcher/aishell" web 2>&1)"; then
  fail "broken layout: expected loud failure, exited 0"
fi
case "$bout" in *'no Electron binary'*) : ;; *) fail "broken layout: wrong error: $bout" ;; esac

echo "PASS: launcher layout resolution (mac .app, linux unpacked, symlink chain, --version, mac upgrade guard, broken-loud)"
