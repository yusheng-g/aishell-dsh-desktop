#!/usr/bin/env bash
# A1 verify suite — plan §4 checks as one reproducible script.
#
# Usage:
#   bash builder/verify/verify.sh <unpacked-app-dir> [--home <dir>] [--offline]
#                                  [--previous <old-unpacked>]
#
# <unpacked-app-dir>  the linux-unpacked directory from an extracted artifact.
# --home <dir>        fresh user HOME for the run (default: mktemp under /tmp).
# --offline           run the first launch inside a network namespace with
#                     loopback only (plan §4 check 2: offline preinstall).
# --previous <dir>    an older unpacked build: after the normal suite, launch
#                     it once against the SAME home and assert no retired-scope
#                     leftovers (upgrade path).
#
# Checks (each prints PASS/FAIL with evidence):
#   1 smoke       — app starts, Host becomes ready
#   2 preinstall  — seven packages in the profile (6 plugins + the MCP server),
#                   server entry present, stamp digest matches the
#                   shipped manifest, peer resolved to the official tree
#   2b internalize — aishell set hidden for real (set present in the Host list,
#                   scope filter shipped in the client bundle), writes refused
#   3 brand       — no official identity strings in the shell asar bundle
#   4 compliance  — profile patch layer carries the three telemetry disables
#   5 restore     — crash-recovery deselection auto-restored on relaunch
#   proxy-auth    — D13: --proxy-auth flag gates cookie-auth short-circuit + API
#                   fence skip; without the flag the auth path is identical to
#                   the official base (V-proxy-flag-absent, V-proxy-flag-present,
#                   V-proxy-api-cross-site, V-proxy-host-fence, V-proxy-settings,
#                   V-proxy-local-parity)
#   upgrade       — (--previous) profile seeded by the old build carries no
#                   retired-scope leftovers
#   dset-audit    — (builder-side, printed as a reminder, not run here)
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
PREV_APP="${PREV_APP:-}"
while [ $# -gt 0 ]; do
  case "$1" in
    --home) HOME_DIR="${2:?}"; shift 2 ;;
    --offline) OFFLINE=1; shift ;;
    --previous) PREV_APP="${2:?--previous needs a path}"; shift 2 ;;
    *) APP="${APP:-$1}"; shift ;;
  esac
done
[ -n "$APP" ] && [ -x "$APP/@deepseek-aidsh-desktop" ] \
  || { echo "usage: verify.sh <unpacked-app-dir> [--home <dir>] [--offline] [--previous <old-unpacked>]" >&2; exit 1; }
if [ -n "$PREV_APP" ] && [ ! -x "$PREV_APP/@deepseek-aidsh-desktop" ]; then
  echo "--previous must be an unpacked app dir" >&2; exit 1
fi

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

launch() { launch_app "$APP"; }
launch_app() {
  local app="$1"
  local netns=()
  if [ "$OFFLINE" = 1 ]; then
    netns=(unshare --net -- sh -c 'ip link set lo up 2>/dev/null || true; exec "$@"' --)
  fi
  "${netns[@]}" env -u ELECTRON_RUN_AS_NODE \
    HOME="$HOME_DIR" \
    LIBGL_ALWAYS_SOFTWARE=1 GALLIUM_DRIVER=llvmpipe \
    "$app/@deepseek-aidsh-desktop" --no-sandbox --disable-gpu --use-gl=swiftshader \
    >"$LOG" 2>&1 &
  VERIFY_APP_PID=$!
}
stop_app() { stop; }

stop() {
  [ -n "${VERIFY_APP_PID:-}" ] || return 0
  kill "$VERIFY_APP_PID" 2>/dev/null || true
  # Synchronous stop: wait for the exit before the caller relaunches. A bare
  # kill returns while the Electron process is still tearing down (SwiftShader
  # children die slowly), and D8's single-instance lock makes the NEXT launch
  # silently quit while the old one holds it — the offline restore section
  # failed exactly this way (app "exited before Host ready", 3 FAILs) while
  # the online run won the same race by timing luck.
  for _ in $(seq 1 50); do
    kill -0 "$VERIFY_APP_PID" 2>/dev/null || return 0
    sleep 0.2
  done
  kill -9 "$VERIFY_APP_PID" 2>/dev/null || true
}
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

# Loader entry activation: the Host prints "N entry did not activate" /
# "package: failed to import" to stderr at STARTUP (the crash-recovery dialog
# only surfaces it at exit, which a clean-launched verify never reaches — the
# dsh-client-connection hole shipped exactly because of that blind spot).
# The renderer's web boot ("N entry did not activate") only runs when a window
# loads the Host page — a headless launch never reaches it (the dsh-client-
# connection hole shipped because of exactly that gap). Drive the equivalent
# directly: import every installed plugin entry from the profile, the way the
# loader would.
ACT_FAIL=""
for entry in "$PROFILE/node_modules/@huaweidevtools"/*/package.json; do
  [ -f "$entry" ] || continue
  pkg_dir="$(dirname "$entry")"
  pkg_main="$(python3 -c "import json;print(json.load(open('$entry')).get('main') or '')" 2>/dev/null || true)"
  # A bundle carrier (aishell-dsh-base) has no code entry — nothing to import.
  [ -n "$pkg_main" ] || continue
  probe="$(mktemp /tmp/aishell-verify-import-XXXXXX.mjs)"
  printf 'try { await import("file://%s/%s"); } catch (e) { console.error(e.message.split("\\n")[0]); process.exit(1); }\n' "$pkg_dir" "$pkg_main" > "$probe"
  # Plain Node cannot resolve the materialized official-tree packages the way
  # the Host does; put the tree on NODE_PATH so peer/official-domain imports
  # resolve the same way the profile's hoisted layout serves them.
  TREE="$HOME_DIR/.aishell/.official-tree"
  TREES=""
  for vdir in "$TREE"/*/node_modules; do [ -d "$vdir" ] && TREES="$TREES:$vdir"; done
  if env -u ELECTRON_RUN_AS_NODE NODE_PATH="${TREES#:}" node "$probe" >/dev/null 2>&1; then
    :
  else
    err="$(env -u ELECTRON_RUN_AS_NODE NODE_PATH="${TREES#:}" node "$probe" 2>&1 | head -1 || true)"
    ACT_FAIL="$ACT_FAIL ${pkg_dir##*/} ($err)"
  fi
  rm -f "$probe"
done
if [ -n "$ACT_FAIL" ]; then
  bad "activation: import failures:$ACT_FAIL"
else
  ok "activation: all plugin entries import cleanly"
fi

if [ -d "$PROFILE/node_modules/@huaweidevtools" ] \
  && [ "$(ls "$PROFILE/node_modules/@huaweidevtools" | wc -l)" -ge 7 ]; then
  ok "preinstall: seven plugin packages present (6 plugins + the MCP server)"
else
  bad "preinstall: plugin packages missing under $PROFILE (expected 7: 6 plugins + mcp-huaweicloud-ops-deploy)"
fi

# The MCP server entry the ops-deploy plugin spawns directly (offline-launch
# fix): without it the permission switch greys out permanently.
if [ -f "$PROFILE/node_modules/@huaweidevtools/mcp-huaweicloud-ops-deploy/dist/index.js" ]; then
  ok "preinstall: MCP server entry present in the profile"
else
  bad "preinstall: MCP server entry (mcp-huaweicloud-ops-deploy/dist/index.js) missing from the profile"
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

# ---- 2b internalize (plan §2.2 rewritten rules, task internalize-aishell-plugins) ----
# The aishell set is the product, not an add-on: invisible on the Plugins page,
# its write paths refused by the Host, and crash-recovery deselection restored
# by the preinstaller on the next launch. Verified here at the observable seams.

# V-hide + V-lock: drive the same RPCs the Plugins page and the plugin_manager
# tool use, then attempt the writes over the wire and assert the
# management-required refusals. V-hide is real observations, not a predicate
# replica (replicating the page's filter and searching the filtered list for
# what the filter removed is a tautology that passes on any build — including
# one whose client half of D7 never shipped): the Host list must still carry
# the set (installed, so hiding is meaningful), and the compiled scope filter
# must be present in the artifact's client bundle (the D7 client half
# actually shipped). A live-DOM probe via the remote debugging port would
# observe the rendered page directly; this pair is the harness-sized honest
# version.
# Offline mode: the app runs inside its own network namespace, so the wire
# checks are unreachable by design — the refusals are Host-side code, already
# covered by the online run; skipping here is a mode limit, not a pass.
WEB_URL="$(grep -m1 -o 'dsh web: http[^ ]*' "$LOG")"
if [ "$OFFLINE" = 1 ]; then
  note "internalize: RPC wire checks skipped in offline mode (netns isolation)"
elif [ -n "$WEB_URL" ]; then
  API_URL="$(printf '%s\n' "$WEB_URL" | sed 's|^dsh web: http://||; s|/.*||')"
  TOKEN="$(printf '%s\n' "$WEB_URL" | sed 's|.*/?token=||')"
  JAR="$(mktemp /tmp/aishell-verify-cookies-XXXXXX)"
  # The /api channel authenticates via the launch token's session cookie.
  curl -sS -c "$JAR" "http://$API_URL/?token=$TOKEN" -o /dev/null 2>/dev/null
  rpc() { curl -sS -b "$JAR" -X POST "http://$API_URL/api/pluginManager/$1" \
      -H 'content-type: application/json' \
      -d "{\"type\":\"client-request\",\"rpcId\":\"v$RANDOM\",\"method\":\"pluginManager/$1\",\"payload\":{\"args\":$2}}"; }

  BUNDLES_JSON="$(rpc listBundles '{}')"
  # V-hide, one check with two real observations (count-preserving replacement
  # of the original predicate-replica check, which was vacuously green):
  #   (a) the Host list over the wire DOES carry the @huaweidevtools packages —
  #       they are installed, so hiding is meaningful, not vacuous;
  #   (b) the compiled Plugins-page scope filter is present in the artifact —
  #       the D7 client half actually shipped (fixed-string grep; works because
  #       the builder ships the asar uncompressed, and fails loud, not silent,
  #       if that ever changes).
  PRESENT="$(BUNDLES_JSON="$BUNDLES_JSON" python3 - <<'PYEOF' 2>/dev/null || echo parse-error
import json, os, sys
pkgs = json.loads(os.environ['BUNDLES_JSON'])['result']['value']
sys.stdout.write(' '.join(p['name'] for p in pkgs if p['name'].startswith('@huaweidevtools/')))
PYEOF
)"
  if [ "$PRESENT" != "parse-error" ] && [ -n "$PRESENT" ] \
    && grep -aqF 'AISHELL_SCOPE.test(pkg.name)' "$APP/resources/app.asar" 2>/dev/null; then
    ok "internalize: hide is real — $(printf '%s' "$PRESENT" | wc -w) aishell packages in the Host list, scope filter shipped in the client bundle"
  elif [ "$PRESENT" = "parse-error" ]; then
    bad "internalize: listBundles response unparseable — hide check not meaningful"
  elif [ -z "$PRESENT" ]; then
    bad "internalize: Host list carries no @huaweidevtools packages — hide check vacuous (set not installed?)"
  else
    bad "internalize: Plugins-page scope filter missing from the client bundle (D7 client half not shipped)"
  fi

  for attempt in "setBundleEnabled {\"name\":\"@huaweidevtools/aishell-dsh-base\",\"enabled\":false}" \
                  "removeBundle {\"name\":\"@huaweidevtools/aishell-dsh-base\"}"; do
    METHOD="${attempt%% *}"; ARGS="${attempt#* }"
    REFUSAL="$(rpc "$METHOD" "$ARGS" | python3 -c "import json,sys; r=json.load(sys.stdin)['result']; print(r.get('value',{}).get('error',{}).get('code','') or ('ok' if r.get('ok') else 'transport'))" 2>/dev/null)"
    if [ "$REFUSAL" = "management-required" ]; then
      ok "internalize: $METHOD on aishell base refused (management-required)"
    else
      bad "internalize: $METHOD refusal missing (got: $REFUSAL)"
    fi
  done
  rm -f "$JAR"
else
  bad "internalize: no web URL in log — RPC checks not run"
fi

stop; unset VERIFY_APP_PID

# ---- 3 brand: shell asar carries no official identity ----
# Reuse the build worktree's @electron/asar (same binary cli.mjs uses for the
# swap). The builder's default keep path moved to the project sibling with the
# Windows line; fall back to the old /tmp location, and finally SKIP.
ASAR_GLOB='node_modules/.pnpm/@electron+asar@*/node_modules/@electron/asar/bin/asar.js'
ASAR_BIN=""
for WT in "$APP/../aishell-base-worktree" "$(dirname "$APP")/../aishell-base-worktree" /tmp/aishell-base-worktree /root/project/aishell-base-worktree; do
  if [ -e "$WT/apps/desktop" ]; then
    # Unquoted $ASAR_GLOB on purpose: the pnpm store path needs glob expansion.
    # A worktree that exists but has no node_modules (a stale checkout) must
    # fall through to the next candidate, not kill the battery: ls exits 2 on
    # an unexpanded glob and set -e + pipefail would abort the whole script
    # (found while running the A5 cli-form battery from /tmp).
    # shellcheck disable=SC2062
    ASAR_BIN="$(ls $WT/$ASAR_GLOB 2>/dev/null | head -1 || true)"
    [ -n "$ASAR_BIN" ] && break
  fi
done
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

# ---- proxy-auth (D13): --proxy-auth flag gates cookie-auth short-circuit ----
# The Workspace WAF strips Set-Cookie, breaking the token→Cookie exchange.
# D13 adds a conditional --proxy-auth flag: with it, authorizeIndex and
# isAuthenticated short-circuit (return true) and isTrustedApiRequest skips
# the Sec-Fetch-Site/Origin browser fence while keeping the Host/trustedHosts
# authority check. Without the flag, the auth path is identical to the base.
# These checks exercise the CLI web form (not the desktop app, whose
# dsh-app:// + ownsHost path never touches cookie auth).

# V-proxy-flag-absent: without --proxy-auth, the standard token→Cookie flow is
# intact — an unauthenticated /api request is rejected with 401 (cookie required).
# V-proxy-flag-present: with --proxy-auth, the same unauthenticated /api request
# is accepted (200/2xx) — cookie auth short-circuited.
# V-proxy-api-cross-site: with --proxy-auth, a cross-authority API request (fake
# Sec-Fetch-Site: cross-site) is accepted — the browser fence is skipped.
# V-proxy-host-fence: with --proxy-auth, a request whose Host header is not in
# trustedHosts is still rejected (403) — the Host authority fence stays on.
# V-proxy-settings: with --proxy-auth, the page injects __DSH_PROXY_AUTH__ so
# client-side isLoopback returns true (settings persist without a real loopback).
# V-proxy-local-parity: without --proxy-auth on a loopback bind, isLoopback is
# already true (the flag changes nothing locally).

# CLI_LAUNCHER must exist before the proxy sections use it (D13 added those
# sections ABOVE the cli-form section where it was originally defined — with
# set -u the use-before-define aborted the whole battery at line 336).
CLI_LAUNCHER="$APP/resources/aishell-launcher/aishell"

PROXY_LOG="$(mktemp /tmp/aishell-verify-proxy-XXXXXX)"
(env -u ELECTRON_RUN_AS_NODE HOME="$HOME_DIR" timeout 120 "$CLI_LAUNCHER" web --no-open --proxy-auth --trusted-host 127.0.0.1 >"$PROXY_LOG" 2>&1 &)
PROXY_DEADLINE=$((SECONDS + 120))
until grep -qE "dsh web: http|EADDRINUSE" "$PROXY_LOG" 2>/dev/null; do
  [ $SECONDS -ge $PROXY_DEADLINE ] && break
  sleep 3
done
PROXY_URL="$(grep -m1 -o 'dsh web: http[^ ]*' "$PROXY_LOG")"
if [ -n "$PROXY_URL" ]; then
  PROXY_API="$(printf '%s\n' "$PROXY_URL" | sed 's|^dsh web: http://||; s|/.*||; s|?.*||')"
  PROXY_PORT="$(printf '%s\n' "$PROXY_API" | sed 's|.*:||')"

  # V-proxy-flag-present: unauthenticated /api request accepted (no cookie, no token).
  PROXY_STATUS="$(curl -sS -o /dev/null -w '%{http_code}' -X POST "http://$PROXY_API/api/pluginManager/listBundles" \
    -H 'content-type: application/json' \
    -d '{"type":"client-request","rpcId":"vp1","method":"pluginManager/listBundles","payload":{"args":{}}}' 2>/dev/null || echo 000)"
  if [ "$PROXY_STATUS" = "200" ]; then
    ok "proxy-auth: unauthenticated /api accepted with --proxy-auth ($PROXY_STATUS)"
  else
    bad "proxy-auth: unauthenticated /api rejected with --proxy-auth ($PROXY_STATUS, expected 200)"
  fi

  # V-proxy-api-cross-site: cross-site Sec-Fetch-Site still accepted (fence skipped).
  CROSS_STATUS="$(curl -sS -o /dev/null -w '%{http_code}' -X POST "http://$PROXY_API/api/pluginManager/listBundles" \
    -H 'content-type: application/json' \
    -H 'Sec-Fetch-Site: cross-site' \
    -H "Origin: http://evil.example" \
    -d '{"type":"client-request","rpcId":"vp2","method":"pluginManager/listBundles","payload":{"args":{}}}' 2>/dev/null || echo 000)"
  if [ "$CROSS_STATUS" = "200" ]; then
    ok "proxy-auth: cross-site API accepted with --proxy-auth (browser fence skipped)"
  else
    bad "proxy-auth: cross-site API rejected with --proxy-auth ($CROSS_STATUS, expected 200)"
  fi

  # V-proxy-host-fence: a request with an untrusted Host is still rejected (403).
  # The Host/trustedHosts authority check stays on even under --proxy-auth.
  HOST_STATUS="$(curl -sS -o /dev/null -w '%{http_code}' -X POST "http://$PROXY_API/api/pluginManager/listBundles" \
    -H 'content-type: application/json' \
    -H "Host: evil.example:9999" \
    -d '{"type":"client-request","rpcId":"vp3","method":"pluginManager/listBundles","payload":{"args":{}}}' 2>/dev/null || echo 000)"
  if [ "$HOST_STATUS" = "403" ] || [ "$HOST_STATUS" = "404" ]; then
    ok "proxy-auth: untrusted Host rejected under --proxy-auth ($HOST_STATUS, Host fence stays on)"
  else
    bad "proxy-auth: untrusted Host accepted under --proxy-auth ($HOST_STATUS, expected 403/404)"
  fi

  # V-proxy-settings: __DSH_PROXY_AUTH__ injected into the served page.
  PAGE_HTML="$(curl -sS "http://$PROXY_API/" 2>/dev/null || true)"
  if printf '%s' "$PAGE_HTML" | grep -q '__DSH_PROXY_AUTH__'; then
    ok "proxy-auth: __DSH_PROXY_AUTH__ page global injected"
  else
    bad "proxy-auth: __DSH_PROXY_AUTH__ not found in served page"
  fi
else
  bad "proxy-auth: web never became ready with --proxy-auth (see $PROXY_LOG)"
fi
pkill -f "aishell web --no-open --proxy-auth" 2>/dev/null || true
rm -f "$PROXY_LOG"

# V-proxy-flag-absent: without --proxy-auth, unauthenticated /api is rejected (401).
# Reuse the standard web form (no --proxy-auth). The cli-form block above may
# have already launched a web instance; use a fresh port to avoid conflicts.
NOPROXY_LOG="$(mktemp /tmp/aishell-verify-noproxy-XXXXXX)"
(env -u ELECTRON_RUN_AS_NODE HOME="$HOME_DIR" timeout 120 "$CLI_LAUNCHER" web --no-open --port 0 >"$NOPROXY_LOG" 2>&1 &)
NOPROXY_DEADLINE=$((SECONDS + 120))
until grep -qE "dsh web: http|EADDRINUSE" "$NOPROXY_LOG" 2>/dev/null; do
  [ $SECONDS -ge $NOPROXY_DEADLINE ] && break
  sleep 3
done
NOPROXY_URL="$(grep -m1 -o 'dsh web: http[^ ]*' "$NOPROXY_LOG")"
if [ -n "$NOPROXY_URL" ]; then
  NOPROXY_API="$(printf '%s\n' "$NOPROXY_URL" | sed 's|^dsh web: http://||; s|/.*||; s|?.*||')"
  # Unauthenticated /api request (no cookie, no token) must be rejected.
  NOPROXY_STATUS="$(curl -sS -o /dev/null -w '%{http_code}' -X POST "http://$NOPROXY_API/api/pluginManager/listBundles" \
    -H 'content-type: application/json' \
    -d '{"type":"client-request","rpcId":"vp4","method":"pluginManager/listBundles","payload":{"args":{}}}' 2>/dev/null || echo 000)"
  if [ "$NOPROXY_STATUS" = "401" ] || [ "$NOPROXY_STATUS" = "403" ]; then
    ok "proxy-auth: unauthenticated /api rejected without --proxy-auth ($NOPROXY_STATUS, cookie auth intact)"
  else
    bad "proxy-auth: unauthenticated /api accepted without --proxy-auth ($NOPROXY_STATUS, expected 401/403)"
  fi
  # V-proxy-local-parity: __DSH_PROXY_AUTH__ NOT injected without the flag.
  NOPROXY_HTML="$(curl -sS "http://$NOPROXY_API/" 2>/dev/null || true)"
  if printf '%s' "$NOPROXY_HTML" | grep -q '__DSH_PROXY_AUTH__'; then
    bad "proxy-auth: __DSH_PROXY_AUTH__ leaked without --proxy-auth"
  else
    ok "proxy-auth: __DSH_PROXY_AUTH__ absent without --proxy-auth (local parity)"
  fi
else
  bad "proxy-auth: web never became ready without --proxy-auth (see $NOPROXY_LOG)"
fi
pkill -f "aishell web --no-open --port 0" 2>/dev/null || true
rm -f "$NOPROXY_LOG"

note "== result: $PASS passed, $FAIL failed (proxy-auth) =="
[ "$FAIL" = 0 ] || exit 1

# ---- 6 cli-form (plan §1.5 / route A5): launcher, web-profile preinstall,
# drift self-heal, coexistence. Same artifact, same home (the desktop checks
# above already ran; the home now carries BOTH profiles — that is the
# dual-form state worth asserting). The launcher is driven through a PATH
# symlink exactly like install.sh sets up, so the symlink resolution the
# real command goes through is exercised, not the direct file path.
# (CLI_LAUNCHER is defined above the proxy sections; it does not change here.)
if [ -x "$CLI_LAUNCHER" ]; then
  FAKE_PATH="$(mktemp -d /tmp/aishell-verify-path-XXXXXX)"
  ln -s "$CLI_LAUNCHER" "$FAKE_PATH/aishell"
  cli() { env -u ELECTRON_RUN_AS_NODE HOME="$HOME_DIR" timeout 120 "$FAKE_PATH/aishell" "$@"; }
  # Offline variant of the CLI path (design §6 item 5): under --offline the
  # first-run preinstall must complete with loopback only, same recipe as the
  # desktop netns launch. Online runs skip this (already covered by the fact
  # that the whole cli block runs the preinstall guard on every invocation).
  if [ "$OFFLINE" = 1 ]; then
    CLI_OFF_LOG="$(mktemp /tmp/aishell-verify-clioff-XXXXXX)"
    unshare --net -- sh -c 'ip link set lo up 2>/dev/null || true; exec env -u ELECTRON_RUN_AS_NODE HOME="'"$HOME_DIR"'" timeout 120 "'"$FAKE_PATH"'"/aishell --version' >"$CLI_OFF_LOG" 2>&1 || true
    if grep -qE '^[0-9]+\.[0-9]+' "$CLI_OFF_LOG" && ! grep -qE 'ERR_|getaddrinfo|ENOTFOUND' "$CLI_OFF_LOG"; then
      ok "cli: launcher answers --version offline (netns loopback only)"
    else
      bad "cli: offline launcher run failed (see $CLI_OFF_LOG: $(tail -2 "$CLI_OFF_LOG" | head -1))"
    fi
    rm -f "$CLI_OFF_LOG"
  fi

  # V-version: the CLI entry answers --version through the launcher.
  VOUT="$(cli --version 2>&1 | tail -1)"
  if printf '%s' "$VOUT" | grep -qE '^[0-9]+\.[0-9]+'; then
    ok "cli: launcher answers --version ($VOUT)"
  else
    bad "cli: launcher --version failed (got: $VOUT)"
  fi

  # V-web-preinstall: the web profile exists (preinstalled by the launcher's
  # guard on the first cli() call above) with the full plugin set + stamp.
  WEB_PROFILE="$HOME_DIR/.aishell/profiles/web"
  if [ -d "$WEB_PROFILE/node_modules/@huaweidevtools" ] \
    && [ "$(ls "$WEB_PROFILE/node_modules/@huaweidevtools" | wc -l)" -ge 7 ]; then
    ok "cli: web profile preinstalled ($(ls "$WEB_PROFILE/node_modules/@huaweidevtools" | wc -l) aishell packages)"
  else
    bad "cli: web profile plugin set missing under $WEB_PROFILE"
  fi
  if [ -f "$WEB_PROFILE/.aishell-preinstall-stamp" ]; then
    ok "cli: web profile stamp present"
  else
    bad "cli: web profile stamp missing"
  fi
  # V-bundles: the seeded official web template survived the overlay —
  # without it the web app never boots (found during A5 development).
  WEB_BUNDLES="$(python3 -c "
import json
m = json.load(open('$WEB_PROFILE/package.json'))
print(' '.join(m.get('dsh',{}).get('profile',{}).get('bundles',[])))
" 2>/dev/null || echo parse-error)"
  # Both template bundles must be selected alongside the aishell aggregate.
  # Two word-boundary greps: a single case glob like *" A "*" B "* cannot
  # match adjacent tokens (both patterns would need to consume the one
  # space between them), which made this check fail on the correct state.
  if printf '%s' "$WEB_BUNDLES" | grep -qw '@deepseek-ai/dsh-base'     && printf '%s' "$WEB_BUNDLES" | grep -qw '@deepseek-ai/dsh-web-app'; then
    ok "cli: official web template bundles present"
  else
    bad "cli: web template bundles incomplete ($WEB_BUNDLES)"
  fi

  # V-welcome: the official preview-notice dialog ("预览版说明", DeepSeek's
  # community message) is suppressed by a pre-seeded acknowledgement in the
  # profile patch layer (same mechanism the official "continue" button uses:
  # the notice stays hidden while ui-settings-general's welcomeNoticeVersion
  # equals the bundle's expected literal — see aishell-preinstall.mjs
  # writeWelcomeSuppression). Row present in the patch layer + value live in
  # the composed config = the dialog's own skip condition holds.
  if grep -q '^- id: ui-settings-general' "$WEB_PROFILE/cordis.patch.yml" 2>/dev/null \
    && grep -A2 '^- id: ui-settings-general' "$WEB_PROFILE/cordis.patch.yml" | grep -q 'welcomeNoticeVersion:'; then
    ok "cli: preview-notice suppression row in web profile patch"
  else
    bad "cli: preview-notice suppression row missing (dialog will show on first run)"
  fi
  DUMP_VAL="$(cli --profile web --dump-config 2>/dev/null | grep -A3 '^- id: ui-settings-general' | grep -c 'welcomeNoticeVersion')"
  if [ "$DUMP_VAL" -ge 1 ]; then
    ok "cli: welcome acknowledgement live in composed config"
  else
    bad "cli: welcome acknowledgement not composed (dump-config shows no value)"
  fi

  # V-domain: the official ~/.dsh was never touched (canary absent).
  if [ ! -e "$HOME_DIR/.dsh" ]; then
    ok "cli: ~/.dsh canary untouched (data domain isolated)"
  else
    bad "cli: ~/.dsh exists — data domain leak"
  fi

  # V-drift: corrupt one spec to a registry range, rerun, assert the health
  # check pulled it back to the payload declaration (plan §2.2).
  python3 - "$WEB_PROFILE/package.json" <<'PYEOF'
import json, sys
p = sys.argv[1]
m = json.load(open(p))
m['dependencies']['@huaweidevtools/aishell-dsh-base'] = '^0.0.1'
json.dump(m, open(p, 'w'), indent=2)
PYEOF
  DRIFT_LOG="$(cli --version 2>&1)"
  REPAIRED="$(python3 -c "
import json
m = json.load(open('$WEB_PROFILE/package.json'))
print(m['dependencies'].get('@huaweidevtools/aishell-dsh-base',''))
" 2>/dev/null)"
  if printf '%s' "$DRIFT_LOG" | grep -q 'spec drift.*health check' \
    && case "$REPAIRED" in file:./aishell-payload/*) true ;; *) false ;; esac; then
    ok "cli: spec drift self-healed (health check log + payload spec restored)"
  else
    bad "cli: drift self-heal failed (log matched: $(printf '%s' "$DRIFT_LOG" | grep -c 'spec drift'), spec: $REPAIRED)"
  fi

  # V-port (coexistence AC5, found on a real arm64 test machine): the official
  # web template pins 3080 when --port is absent, and a native dsh sandbox (or
  # anything else) may already hold it. The launcher injects --port 0 (OS
  # picks a free one — the desktop form's own mechanism) unless the user named
  # a port. Occupy 3080 with a dummy listener, boot `aishell web`, assert it
  # serves on a DIFFERENT port with the token mechanism intact (page + API
  # answer over the random port).
  PORT_LOG="$(mktemp /tmp/aishell-verify-port-XXXXXX)"
  python3 -c "
import socket, time
s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(('127.0.0.1', 3080)); s.listen(1); time.sleep(300)
" & disown
  PORT_SQUATTER=$!
  sleep 1
  (env -u ELECTRON_RUN_AS_NODE HOME="$HOME_DIR" timeout 120 "$FAKE_PATH/aishell" web --no-open >"$PORT_LOG" 2>&1 &)
  PORT_DEADLINE=$((SECONDS + 120))
  until grep -qE "dsh web: http|EADDRINUSE" "$PORT_LOG" 2>/dev/null; do
    [ $SECONDS -ge $PORT_DEADLINE ] && break
    sleep 3
  done
  PORT_URL="$(grep -m1 -o 'dsh web: http[^ ]*' "$PORT_LOG")"
  if printf '%s' "$PORT_URL" | grep -qE 'http://127\.0\.0\.1:(3080[^0-9]|[^0-9])' 2>/dev/null; then
    bad "cli: web served on 3080 despite squatter (port injection missing)"
  elif [ -n "$PORT_URL" ]; then
    ok "cli: web picks a free port under occupied 3080 ($(printf '%s' "$PORT_URL" | sed 's|.*//||; s|/.*||'))"
  else
    bad "cli: web never became ready under occupied 3080 (see $PORT_LOG)"
  fi
  kill "$PORT_SQUATTER" 2>/dev/null || true
  pkill -f "aishell web --no-open" 2>/dev/null || true
  rm -f "$PORT_LOG"

  # V-coexist (runtime, AC5): relaunch the desktop app, wait for its Host,
  # then drive a CLI invocation WHILE it is running — both must stay healthy.
  # The earlier structural assertion (profiles intact) stays below as the
  # post-state check; this block is the running-together evidence.
  CLI_CO_LOG="$(mktemp /tmp/aishell-verify-clico-XXXXXX)"
  launch
  CO_READY=0
  CO_DEADLINE=$((SECONDS + 180))
  until grep -q 'dsh web: http' "$LOG" 2>/dev/null; do
    if ! kill -0 "$VERIFY_APP_PID" 2>/dev/null; then break; fi
    [ $SECONDS -ge $CO_DEADLINE ] && break
    sleep 3
  done
  if grep -q 'dsh web: http' "$LOG" 2>/dev/null; then CO_READY=1; fi
  CLI_VER="$(cli --version 2>&1 | tail -1)"
  DESKTOP_ALIVE=0
  kill -0 "$VERIFY_APP_PID" 2>/dev/null && DESKTOP_ALIVE=1
  if [ "$CO_READY" = 1 ] && printf '%s' "$CLI_VER" | grep -qE '^[0-9]+\.[0-9]+' && [ "$DESKTOP_ALIVE" = 1 ]; then
    ok "cli: CLI answers while desktop Host is running (both healthy)"
  else
    bad "cli: coexistence run failed (desktop ready: $CO_READY, cli: $CLI_VER, desktop alive: $DESKTOP_ALIVE)"
  fi
  stop; unset VERIFY_APP_PID
  rm -f "$CLI_CO_LOG"

  # V-coexist (post-state): both profiles hold independent plugin sets and
  # the desktop profile was not disturbed by the CLI runs (and vice versa).
  DESKTOP_PROFILE="$HOME_DIR/.aishell/profiles/desktop"
  if [ -d "$DESKTOP_PROFILE/node_modules/@huaweidevtools" ] \
    && [ "$(ls "$DESKTOP_PROFILE/node_modules/@huaweidevtools" | wc -l)" -ge 7 ]; then
    ok "cli: desktop profile intact alongside web (dual form, one home)"
  else
    bad "cli: desktop profile disturbed or missing"
  fi

  rm -rf "$FAKE_PATH"
else
  bad "cli: launcher missing from artifact ($CLI_LAUNCHER) — was the artifact built with the A5 builder?"
fi

note "== result: $PASS passed, $FAIL failed (cumulative) =="
[ "$FAIL" = 0 ] || exit 1

# ---- 5 restore: crash-recovery deselection is auto-restored on relaunch ----
# Official recovery (fatal-recovery "disable third-party plugins") rewrites
# dsh.profile.bundles to the web template, deselecting the aishell base while
# the stamp keeps its digest. Simulate exactly that rewrite by hand, relaunch,
# and assert the preinstaller reinstalls and re-selects the set.
if [ -f "$PROFILE/package.json" ]; then
  cp "$PROFILE/cordis.patch.yml" "$PROFILE/cordis.patch.yml.bak-$(date +%s)" 2>/dev/null || true
  python3 - "$PROFILE/package.json" <<'PYEOF'
import json, sys
p = sys.argv[1]
m = json.load(open(p))
m['dsh']['profile']['bundles'] = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']
json.dump(m, open(p, 'w'), indent=2)
PYEOF
  launch
  deadline=$((SECONDS + 180))
  until grep -q 'dsh web: http' "$LOG" 2>/dev/null; do
    if ! kill -0 "$VERIFY_APP_PID" 2>/dev/null; then bad "restore: app exited before Host ready"; break; fi
    [ $SECONDS -ge $deadline ] && { bad "restore: Host not ready within 180s"; break; }
    sleep 3
  done
  if grep -q 'bundle deselected (recovery path?) — reinstalling' "$LOG"; then
    ok "restore: preinstaller detected recovery deselection and reinstalled"
  else
    bad "restore: recovery-detection log line missing (see preinstall lines in $LOG)"
  fi
  RESTORED="$(python3 -c "
import json
m = json.load(open('$PROFILE/package.json'))
print('yes' if '@huaweidevtools/aishell-dsh-base' in m.get('dsh',{}).get('profile',{}).get('bundles',[]) else 'no')
" 2>/dev/null || echo no)"
  if [ "$RESTORED" = "yes" ]; then
    ok "restore: aishell base re-selected in profile bundles"
  else
    bad "restore: aishell base missing from profile bundles after relaunch"
  fi
  stop; unset VERIFY_APP_PID
else
  bad "restore: profile manifest absent — restore check not run"
fi
# Restore failures must fail the run: the main result gate above has already
# fired, so this block needs its own exit check covering both branches.
[ "$FAIL" = 0 ] || exit 1

# ---- upgrade / downgrade path (found broken in the wild: a scope change left
# both plugin sets installed and the Host died with "AI Shell is unavailable").
# Runs when --previous <unpacked-old-app-dir> is given, after the normal suite:
# launch the OLD app once against the SAME home (its preinstaller takes the
# profile over — the manifest-replacement law is what the original breakage
# exercised), and assert the profile carries no retired-scope leftovers.
if [ -n "$PREV_APP" ]; then
  note "== upgrade path: seeding profile from the previous build =="
  launch_app "$PREV_APP"
  deadline=$((SECONDS + 180))
  until grep -q 'dsh web: http' "$LOG" 2>/dev/null; do
    if ! kill -0 "$VERIFY_APP_PID" 2>/dev/null; then bad "upgrade: OLD app exited before Host ready"; break; fi
    [ $SECONDS -ge $deadline ] && { bad "upgrade: OLD app Host not ready"; break; }
    sleep 3
  done
  stop_app; unset VERIFY_APP_PID
  if grep -q 'dsh web: http' "$LOG"; then ok "upgrade: previous build seeded the profile"; fi
  # The new-app run + assertions are the normal flow above; what the upgrade
  # path adds is the no-leftovers assertion once that flow has completed.
  for scope in '@huaweicloud' ; do
    if [ -d "$PROFILE/node_modules/$scope" ]; then
      bad "upgrade: retired scope $scope still present in profile"
    else
      ok "upgrade: no retired scope $scope in profile"
    fi
  done
  if grep -q "$scope" "$PROFILE/package.json" 2>/dev/null; then
    bad "upgrade: retired scope still referenced in profile manifest"
  else
    ok "upgrade: profile manifest carries only the current scope"
  fi
  note "== upgrade-path result: $PASS passed, $FAIL failed (cumulative) =="
  [ "$FAIL" = 0 ] || exit 1
fi
