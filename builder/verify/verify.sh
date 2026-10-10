#!/usr/bin/env bash
# A1 verify suite — plan §4 checks as one reproducible script.
#
# Usage:
#   bash builder/verify/verify.sh <unpacked-app-dir> [--home <dir>] [--offline]
#
# <unpacked-app-dir>  the linux-unpacked directory from an extracted artifact.
# --home <dir>        fresh user HOME for the run (default: mktemp under /tmp).
# --offline           run the first launch inside a network namespace with
#                     loopback only (plan §4 check 2: offline preinstall).
#
# Checks (each prints PASS/FAIL with evidence):
#   1 smoke      — app starts, Host becomes ready
#   2 preinstall — six plugins in the profile, stamp digest matches the
#                  shipped manifest, peer resolved to the official tree
#   3 brand      — no official identity strings in the shell asar bundle
#   4 compliance — profile patch layer carries the three telemetry disables
#   5 dset-audit — (builder-side, printed as a reminder, not run here)
#
# Environment hazards encoded here (recorded in builder/dset/NOTES.md):
# - ELECTRON_RUN_AS_NODE must be unset (agent shells pollute it);
# - root requires the --no-sandbox flag (the env var is unreliable);
# - WSLg GPU instability: software rendering stack for deterministic output;
# - offline needs `unshare -n` plus loopback for the local Host port.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
APP=""
HOME_DIR=""
OFFLINE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --home) HOME_DIR="${2:?}"; shift 2 ;;
    --offline) OFFLINE=1; shift ;;
    *) APP="${APP:-$1}"; shift ;;
  esac
done
[ -n "$APP" ] && [ -x "$APP/@deepseek-aidsh-desktop" ] \
  || { echo "usage: verify.sh <unpacked-app-dir> [--home <dir>] [--offline]" >&2; exit 1; }

if [ -z "$HOME_DIR" ]; then
  HOME_DIR="$(mktemp -d /tmp/aishell-verify-XXXXXX)"
fi
PROFILE="$HOME_DIR/.aishell/profiles/desktop"
LOG="$(mktemp /tmp/aishell-verify-log-XXXXXX)"
PASS=0; FAIL=0
note() { printf '%s\n' "$*"; }
ok()   { PASS=$((PASS+1)); note "PASS: $*"; }
bad()  { FAIL=$((FAIL+1)); note "FAIL: $*"; }

mkdir -p "$HOME_DIR/.config"
echo 'XDG_DOCUMENTS_DIR="$HOME/Documents"' > "$HOME_DIR/.config/user-dirs.dirs"

launch() {
  local netns=()
  if [ "$OFFLINE" = 1 ]; then
    netns=(unshare --net -- sh -c 'ip link set lo up 2>/dev/null || true; exec "$@"' --)
  fi
  "${netns[@]}" env -u ELECTRON_RUN_AS_NODE \
    HOME="$HOME_DIR" \
    LIBGL_ALWAYS_SOFTWARE=1 GALLIUM_DRIVER=llvmpipe \
    "$APP/@deepseek-aidsh-desktop" --no-sandbox --disable-gpu --use-gl=swiftshader \
    >"$LOG" 2>&1 &
  VERIFY_APP_PID=$!
}

stop() { [ -n "${VERIFY_APP_PID:-}" ] && kill "$VERIFY_APP_PID" 2>/dev/null || true; }
trap stop EXIT

note "== verify: app $APP home $HOME_DIR offline=$OFFLINE =="

# ---- 1 smoke + 2 preinstall: first launch ----
launch
deadline=$((SECONDS + 180))
until grep -q 'dsh web: http' "$LOG" 2>/dev/null; do
  if ! kill -0 "$VERIFY_APP_PID" 2>/dev/null; then bad "smoke: app exited before Host ready"; break 2; fi
  [ $SECONDS -ge $deadline ] && { bad "smoke: Host not ready within 180s"; break 2; }
  sleep 3
done
if grep -q 'dsh web: http' "$LOG"; then ok "smoke: Host ready ($(grep -m1 -o 'dsh web: http[^ ]*' "$LOG"))"; fi

sleep 10
if grep -q 'Web request failed' "$LOG"; then bad "welcome: Web request failed present"; else ok "welcome: no Web request failed"; fi

if [ -d "$PROFILE/node_modules/@huaweidevtools" ] \
  && [ "$(ls "$PROFILE/node_modules/@huaweidevtools" | wc -l)" -ge 6 ]; then
  ok "preinstall: six plugin packages present"
else
  bad "preinstall: plugin packages missing under $PROFILE"
fi

STAMP="$PROFILE/.aishell-preinstall-stamp"
PAYLOAD_MANIFEST="$APP/resources/aishell-payload/aishell-payload-manifest.json"
if [ -f "$STAMP" ] && [ -f "$PAYLOAD_MANIFEST" ]; then
  want="$(python3 -c "import json;print(json.load(open('$PAYLOAD_MANIFEST'))['digest'])")"
  got="$(python3 -c "import json;print(json.load(open('$STAMP'))['digest'])" 2>/dev/null || echo missing)"
  [ "$want" = "$got" ] && ok "preinstall: stamp digest matches payload ($got…)" \
    || bad "preinstall: stamp digest $got != payload $want"
else
  bad "preinstall: stamp or payload manifest missing"
fi

PEER_LINK="$PROFILE/node_modules/@deepseek-ai/dsh-mcp-client"
if [ -e "$PEER_LINK/package.json" ]; then
  v="$(python3 -c "import json;print(json.load(open('$PEER_LINK/package.json'))['version'])")"
  ok "peer: dsh-mcp-client resolves to official tree $v"
else
  bad "peer: dsh-mcp-client not resolvable in profile"
fi
stop; unset VERIFY_APP_PID

# ---- 3 brand: shell asar carries no official identity ----
# Reuse the worktree's @electron/asar (same binary cli.mjs uses for the swap).
ASAR_BIN="$(ls /tmp/aishell-base-worktree/node_modules/.pnpm/@electron+asar@*/node_modules/@electron/asar/bin/asar.js 2>/dev/null | head -1)"
if [ -z "$ASAR_BIN" ]; then
  note "brand: SKIP (no @electron/asar available; rebuild the base worktree or install the package)"
else
  STAGE="$(mktemp -d)"
  if node "$ASAR_BIN" extract "$APP/resources/app.asar" "$STAGE" >/dev/null 2>&1; then
    if grep -q 'DeepSeek Harness' "$STAGE/lib/main.js" 2>/dev/null; then
      bad "brand: 'DeepSeek Harness' still present in shell bundle"
    else
      ok "brand: no 'DeepSeek Harness' in shell bundle"
    fi
  else
    bad "brand: asar extraction failed"
  fi
  rm -rf "$STAGE"
fi

# ---- 4 compliance: profile patch layer disables telemetry ----
PATCH="$PROFILE/cordis.patch.yml"
for row in session-telemetry-otel desktop-product-telemetry product-analytics; do
  if grep -q "id: $row" "$PATCH" 2>/dev/null && grep -A1 "id: $row" "$PATCH" | grep -q 'disabled: true'; then
    ok "compliance: $row disabled in profile patch"
  else
    bad "compliance: $row not disabled (see $PATCH)"
  fi
done

note "== result: $PASS passed, $FAIL failed =="
[ "$FAIL" = 0 ] || exit 1
