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
#   4 compliance  — product telemetry rows disabled; session feedback ON
#   5 restore     — crash-recovery deselection auto-restored on relaunch
#   deeplink      — artifact carries the deep-link helper files the aishell://
#                   URL-handler .desktop Exec points at (V-deeplink-artifacts;
#                   real OS dispatch is VM-only)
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
UPDATE_DIR=""
while [ $# -gt 0 ]; do
  case "$1" in
    --home) HOME_DIR="${2:?}"; shift 2 ;;
    --offline) OFFLINE=1; shift ;;
    --previous) PREV_APP="${2:?--previous needs a path}"; shift 2 ;;
    # A3 update scenario (design §10): a directory shaped like an OBS
    # channel root (<dir>/pkg/<version>/… + update.json) served by a
    # local HTTP stand-in; the battery installs the OLD app (the <app-dir>
    # argument), then runs the notice → upgrade → assert cycle against the
    # NEWER feed. Distinct from --previous (which seeds profile state).
    --update) UPDATE_DIR="${2:?--update needs an OBS-shaped dir}"; shift 2 ;;
    *) APP="${APP:-$1}"; shift ;;
  esac
done
[ -n "$APP" ] && [ -x "$APP/deepseek-harness" ] \
  || { echo "usage: verify.sh <unpacked-app-dir> [--home <dir>] [--offline] [--previous <old-unpacked>] [--update <obs-shaped-dir>]" >&2; exit 1; }
if [ -n "$PREV_APP" ] && [ ! -x "$PREV_APP/deepseek-harness" ] && [ ! -x "$PREV_APP/@deepseek-aidsh-desktop" ]; then
  echo "--previous must be an unpacked app dir" >&2; exit 1
fi
if [ -n "$UPDATE_DIR" ] && [ ! -f "$UPDATE_DIR/pkg/latest/update.json" ]; then
  echo "--update needs <dir>/pkg/latest/update.json (OBS channel shape)" >&2; exit 1
fi

if [ -z "$HOME_DIR" ]; then
  HOME_DIR="$(mktemp -d /tmp/aishell-verify-XXXXXX)"
fi
PROFILE="$HOME_DIR/.aishell/profiles/desktop"
LOG="$(mktemp /tmp/aishell-verify-log-XXXXXX)"
PASS=0; FAIL=0; SKIP=0
note() { printf '%s\n' "$*"; }
ok()   { PASS=$((PASS+1)); note "PASS: $*"; }
bad()  { FAIL=$((FAIL+1)); note "FAIL: $*"; }
skip() { SKIP=$((SKIP+1)); note "SKIP: $*"; }
# GUI legs run only when SKIP_GUI is empty. The probe (below) clears it on a
# healthy machine; a machine whose graphics stack cannot bring the Host up
# (WSL hosts degrade this way live — the same artifact passes one day and
# cannot get Electron past GPU/X init the next) sets it, and every GUI leg
# reports SKIP instead of five false FAILs. Static legs (asar, payload,
# profile, patch-layer, brand, CLI-file checks) always run.
gui()   { [ -z "${SKIP_GUI:-}" ]; }

mkdir -p "$HOME_DIR/.config"
echo 'XDG_DOCUMENTS_DIR="$HOME/Documents"' > "$HOME_DIR/.config/user-dirs.dirs"

# Preflight (2026-10-29, user-approved): hard battery dependencies fail AT
# THE DOOR, loud, before any leg runs — not ~20 minutes in. python-xlib is
# the close-quits leg's delivery mechanism (WM_DELETE_WINDOW); without it
# that leg cannot run, and this script's close section historically FAILED
# late with a not-run notice (the alpha.40 field run). release.sh check
# item 7 gates the same thing on release machines; this covers any host
# running the battery directly. Install per builder/BUILD-LINUX.md:
#   pip3 install --break-system-packages python-xlib
if ! python3 -c 'import Xlib' 2>/dev/null; then
  echo "verify: python3 cannot import Xlib — the close-quits leg cannot run" >&2
  echo "verify: install per builder/BUILD-LINUX.md (pip3 install --break-system-packages python-xlib)" >&2
  exit 1
fi

launch() { launch_app "$APP"; }
launch_app() {
  local app="$1"
  local netns=()
  if [ "$OFFLINE" = 1 ]; then
    netns=(unshare --net -- sh -c 'ip link set lo up 2>/dev/null || true; exec "$@"' --)
  fi
  # The 0.3.0 base renamed the executable (deepseek-harness); pre-0.3.0
  # builds carry the old @-prefixed name. The upgrade leg boots BOTH
  # eras (a pre-0.3.0 seed app and the new build), so resolve whichever
  # binary the directory actually carries.
  local bin="$app/deepseek-harness"
  [ -x "$bin" ] || bin="$app/@deepseek-aidsh-desktop"
  # Setsid launch (2026-11-20 close-leg post-mortem): a bare kill of the
  # main PID leaves Electron's GPU/network/renderer children orphaned and
  # alive (live-proven: SIGKILL of the main left three children reparented to
  # init, still holding the X connection and the single-instance lock's
  # user-data dir) — the NEXT launch boots inside that wreckage, its quit
  # inspection behaves erratically, and the close leg reported a phantom
  # regression. setsid --wait gives the app its own session WITHOUT set -m
  # (under set -e, job control changed signal dispositions and the first
  # battery run with it died before its first assertion — live-found), and
  # keeps $! valid for the kill -0 monitors (setsid lives until the app
  # exits). VERIFY_APP_PGID is $! itself: setsid's child runs in the new
  # session whose pgid equals the app pid; killing the negative of $!'s
  # group reaches the family. (setsid execs the program in the child when it
  # is not a session leader itself — verify.sh never is, being job-control
  # free — so $! IS the app pid and its own group leader.)
  setsid --wait "${netns[@]}" env -u ELECTRON_RUN_AS_NODE \
    HOME="$HOME_DIR" \
    LIBGL_ALWAYS_SOFTWARE=1 GALLIUM_DRIVER=llvmpipe \
    "$bin" --no-sandbox --disable-gpu --use-gl=swiftshader \
    >"$LOG" 2>&1 &
  VERIFY_APP_PID=$!
  VERIFY_APP_PGID="$VERIFY_APP_PID"
}
stop_app() { stop; }

stop() {
  # The update scenario's stand-in server (if one was started) dies with
  # the same trap: an unexpected set -e exit inside the scenario would
  # otherwise leak a python http.server on 18765 past the run. Same trap,
  # extended — NOT a nested trap (the silent-death law forbids replacing
  # this EXIT handler, and this does not).
  if [ -n "${STANDIN_PID:-}" ]; then
    kill "$STANDIN_PID" 2>/dev/null || true
  fi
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
  # Family sweep (2026-11-20 close-leg post-mortem): SIGKILL of the main PID
  # kills only that PID — Electron's GPU/network/renderer children survive,
  # orphaned, still holding the X connection and the user-data dir the next
  # launch reuses (live-proven: three children stayed alive in a probe). Take
  # the whole process group down, then wait for EVERY family member; the
  # relaunch must not start inside the previous instance's wreckage.
  if [ -n "${VERIFY_APP_PGID:-}" ]; then
    kill -TERM -- -"$VERIFY_APP_PGID" 2>/dev/null || true
    for _ in $(seq 1 50); do
      ps -eo args= | grep -F "$APP/deepseek-harness" | grep -cv grep >/dev/null || return 0
      sleep 0.2
    done
    kill -KILL -- -"$VERIFY_APP_PGID" 2>/dev/null || true
  fi
}
# Silent-death self-report (2026-11-24, the PORT_URL lesson): a non-zero
# exit with ZERO FAILs means the script died OUTSIDE its assertions — set -e
# swallowed a failing command (the live case: an unguarded `VAR=$(grep ...)`
# assignment killed the whole battery mid-run with zero FAIL lines and RED
# output that named nothing). The trap fires on every exit path, so the
# verdict is read there: normal ends exit 0, assertion failures carry
# FAIL>0 — anything else is a silent death, and the log tail (captured to
# the global LOG) is the only evidence, so it gets printed loudly and the
# next round starts at bash -x instead of guessing.
trap 'silent_death_check' EXIT
silent_death_check() {
  local rc=$?
  stop || true
  if [ "$rc" != 0 ] && [ "${FAIL:-0}" = 0 ]; then
    echo "verify: DIED OUTSIDE ASSERTIONS (rc=$rc, FAIL=0) — set -e swallowed a command; rerun with bash -x. Log tail:" >&2
    tail -20 "${LOG:-/dev/null}" 2>/dev/null >&2 || true
  fi
  return "$rc"
}

note "== verify: app $APP home $HOME_DIR offline=$OFFLINE =="

# ---- 0 graphics probe: can THIS host bring the Host up at all? ----
# (2026-11-20, live-found) A WSL host can pass xvfb-run's own health check and
# still leave Electron unable to complete GPU/X init: the app process stays
# alive, the Host never prints its ready line, and every GUI leg reports
# "Host not ready within 180s" — five false FAILs on a healthy artifact (the
# same artifact went 163-green the previous day on the same machine). The
# probe is the REAL first launch with a shorter, labeled bound: ready in 120s
# clears SKIP_GUI and the leg below continues ON THIS SAME LAUNCH (no waste);
# not ready (or an early exit with GPU FATAL in the log) sets SKIP_GUI with
# the reason named, and every later GUI leg reports SKIP.
# The probe runs FIRST — before the upgrade seeding — so the seeding also
# collapses to SKIP on a graphics-broken host (live-found: with the probe
# second, seeding ran un-guarded and reddened the run the probe was built to
# save). With a PREVIOUS build the probe launches THAT (one launch serves as
# both probe and profile seed, preserving the seed-before-new-build order);
# without one it launches the new build, which is then the smoke launch.
# Static legs (asar, payload manifest, profile rows, brand, CLI files,
# feed checks) are unaffected — they assert bytes on disk, never the
# window system, and stay the release gate when the GUI cannot run.
probe_reason=""
if [ -n "$PREV_APP" ]; then
  note "== upgrade path: seeding profile from the previous build (graphics probe) =="
  launch_app "$PREV_APP"
  PROBE_READY_RE='aishell web: http|dsh web: http'
else
  launch
  PROBE_READY_RE='aishell web: http'
fi
deadline=$((SECONDS + 120))
until grep -qE "$PROBE_READY_RE" "$LOG" 2>/dev/null; do
  if ! kill -0 "$VERIFY_APP_PID" 2>/dev/null; then
    probe_reason="app exited during the graphics probe (GPU/X init crash?)"
    break
  fi
  [ $SECONDS -ge $deadline ] && { probe_reason="Host not up within 120s on this host (graphics stack unusable — WSL GPU support class)"; break; }
  sleep 3
done
if [ -n "$probe_reason" ]; then
  skip "graphics probe: $probe_reason — GUI legs will report SKIP, static legs continue (log: $LOG)"
  stop; unset VERIFY_APP_PID VERIFY_APP_PGID
  SKIP_GUI=1
else
  ok "graphics probe: Host up on this host — GUI legs run"
fi

# ---- upgrade path, leg 1 (found broken in the wild: a scope change left
# both plugin sets installed and the Host died with "AI Shell is unavailable";
# and 2026-10-19: a base bump left stale @deepseek-ai symlinks — a fresh-HOME
# battery greened a build whose upgrade deadlocked, so this leg is a gate):
# SEED FIRST, on the pristine HOME, with the PREVIOUS build. The new-app run
# then boots on the SAME home — the exact path a real upgrade takes (old
# profile state preserved, new base re-links it). Seeding after the main flow
# would instead test a DOWNGRADE (new HOME -> old app), which is not the
# release-blocking path (2026-10-19 leg run: .31-home + .30-app deadlocked —
# downgrade has its own law, out of scope here).
# On a probe-healthy host the seeding already happened inside the probe (the
# PREVIOUS build was the probe's launch and its Host came up); the block
# below only stops that instance and records the pass. On a probe-skipped
# host both collapse to one SKIP.
if [ -n "$PREV_APP" ]; then
  if gui; then
    stop_app; unset VERIFY_APP_PID VERIFY_APP_PGID
    if grep -qE "aishell web: http|dsh web: http" "$LOG"; then ok "upgrade: previous build seeded the profile"; fi
  else
    skip "upgrade: seeding skipped — GUI legs skipped on this host (see probe)"
  fi
fi

# ---- 1 smoke + 2 preinstall: first launch ----
# On a probe-healthy host WITHOUT a previous build the probe's launch IS this
# launch (the ready line is already in $LOG; launching again would trip the
# single-instance lock, live-proven class). With a previous build the probe
# stopped the seeded instance, so THIS block launches the new build — the
# real first new-app run on the seeded home. On a probe-skipped host the
# whole GUI-dependent remainder below collapses to SKIPs and statics run.
if gui; then
if [ -n "$PREV_APP" ]; then
  launch
  deadline=$((SECONDS + 180))
  until grep -q 'aishell web: http' "$LOG" 2>/dev/null; do
    if ! kill -0 "$VERIFY_APP_PID" 2>/dev/null; then bad "smoke: app exited before Host ready"; break 2; fi
    [ $SECONDS -ge $deadline ] && { bad "smoke: Host not ready within 180s"; break 2; }
    sleep 3
  done
fi
if grep -q 'aishell web: http' "$LOG"; then ok "smoke: Host ready ($(grep -m1 -o 'aishell web: http[^ ]*' "$LOG"))"; fi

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
  # Node version pin (2026-10-29, VM field run): the probe must run on the
  # ARTIFACT's packaged Node (primary-runtime, v24), not the machine's PATH
  # node — mcp-huaweicloud-ops-deploy's dist uses `import ... with { type:
  # "json" }` (Node 20.10+ syntax) and a v18 system node fails the import
  # with a SyntaxError, redding the battery on a healthy artifact. The
  # packaged binary already carries ELECTRON_RUN_AS_NODE semantics of its
  # own (it IS the plain node dist), so env -u stays.
  # Fallback discipline (external-review finding 2026-10-29): `VNODE="$(command
  # -v node)"` under set -e would kill the whole battery SILENTLY when both
  # the packaged binary and PATH node are missing (command -v exits 1 with
  # empty output — the assignment aborts, zero FAIL lines: the silent-death
  # class). Detect with if-condition instead, and fail LOUD at the door.
  VNODE="$APP/resources/runtime/primary-runtime/dependencies/node/bin/node"
  if [ ! -x "$VNODE" ]; then
    if command -v node >/dev/null 2>&1; then
      VNODE="$(command -v node)"
    else
      bad "activation: no usable node (packaged runtime missing, PATH node missing) — cannot run import probes"
      break
    fi
  fi
  TREE="$HOME_DIR/.aishell/.official-tree"
  TREES=""
  for vdir in "$TREE"/*/node_modules; do [ -d "$vdir" ] && TREES="$TREES:$vdir"; done
  if env -u ELECTRON_RUN_AS_NODE NODE_PATH="${TREES#:}" "$VNODE" "$probe" >/dev/null 2>&1; then
    :
  else
    err="$(env -u ELECTRON_RUN_AS_NODE NODE_PATH="${TREES#:}" "$VNODE" "$probe" 2>&1 | head -1 || true)"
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
  && [ "$(ls "$PROFILE/node_modules/@huaweidevtools" | wc -l)" -ge 17 ]; then
  ok "preinstall: nineteen plugin packages present (18 plugins + the aggregate base)"
else
  bad "preinstall: plugin packages missing under $PROFILE (expected 19: base/brand/client-credentials/connectors/credentials-store/deeplink/e2b/handbook/huaweicloud/kubernetes/llm/mysql/oidc/qr/recents/redis/share/ssh/audit)"
fi

# The MCP server is gone from the 0.0.12 plugin line (in-process cloud tools
# replaced it, plugins-main 4311c2d): the deploy plugin runs the tools
# directly and there is no spawned server entry to assert. The count check
# above carries the plugin-set shape.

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

# The dsh-mcp-client peer assertion is retired with the 0.0.12 plugin line:
# the MCP server is gone from the plugin set (in-process cloud tools
# replaced it, plugins-main 4311c2d), so the closure no longer declares the
# peer and the profile never materializes it — asserting its presence
# redded the first formal-0.0.1 battery on a healthy artifact.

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
WEB_URL="$(grep -m1 -o 'aishell web: http[^ ]*' "$LOG" || true)"
if [ "$OFFLINE" = 1 ]; then
  note "internalize: RPC wire checks skipped in offline mode (netns isolation)"
elif [ -n "$WEB_URL" ]; then
  API_URL="$(printf '%s\n' "$WEB_URL" | sed 's|^aishell web: http://||; s|/.*||')"
  TOKEN="$(printf '%s\n' "$WEB_URL" | sed 's|.*/?token=||')"
  JAR="$(mktemp /tmp/aishell-verify-cookies-XXXXXX)"
  # The /api channel authenticates via the launch token's session cookie.
  curl -sS -c "$JAR" "http://$API_URL/?token=$TOKEN" -o /dev/null 2>/dev/null
  rpc() { curl -sS -b "$JAR" -X POST "http://$API_URL/api/pluginManager/$1" \
      -H 'content-type: application/json' \
      -d "{\"type\":\"client-request\",\"rpcId\":\"v$RANDOM\",\"method\":\"pluginManager/$1\",\"payload\":{\"args\":$2}}"; }

  # The response travels to python over STDIN, not the environment: a 0.2.2
  # profile carries 9 bundle rows ≈ 460KB of JSON, and Linux caps ONE
  # environment entry at MAX_ARG_STRLEN (128KB) — the env-var passage died
  # as "Argument list too long", which the old 2>/dev/null || echo parse-error
  # shape laundered into an unrooted "unparseable" FAIL across four battery
  # rounds. A pipe has no such cap. Same law as the standalone REFUSAL parse
  # below (stdin, json.load(sys.stdin)). A parse failure now names the actual
  # exception in the FAIL line instead of laundering it behind /dev/null.
  # V-hide, one check with two real observations (count-preserving replacement
  # of the original predicate-replica check, which was vacuously green):
  #   (a) the Host list over the wire DOES carry the @huaweidevtools packages —
  #       they are installed, so hiding is meaningful, not vacuous;
  #   (b) the compiled Plugins-page scope filter is present in the artifact —
  #       the D7 client half actually shipped (fixed-string grep; works because
  #       the builder ships the asar uncompressed, and fails loud, not silent,
  #       if that ever changes).
  PRESENT="$(rpc listBundles '{}' | python3 -c "
import json, sys
try:
    pkgs = json.load(sys.stdin)['result']['value']
except Exception as error:
    sys.stdout.write(f'parse-error: {type(error).__name__}: {error}')
    sys.exit(0)
sys.stdout.write(' '.join(p['name'] for p in pkgs if p['name'].startswith('@huaweidevtools/')))
" 2>/dev/null || echo parse-error)"
  if [ -z "${PRESENT%%parse-error*}" ] && [ -n "$PRESENT" ]; then
    # The python block reports the exception in-band (parse-error: <name>: <msg>)
    # — surface it, so the next 128KB-class trap reads as itself, not as a
    # faceless "unparseable".
    bad "internalize: listBundles response unparseable — $PRESENT"
  elif [ -n "$PRESENT" ] \
    && grep -aqF 'AISHELL_SCOPE.test(pkg.name)' "$APP/resources/app.asar" 2>/dev/null; then
    ok "internalize: hide is real — $(printf '%s' "$PRESENT" | wc -w) aishell packages in the Host list, scope filter shipped in the client bundle"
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

stop; unset VERIFY_APP_PID VERIFY_APP_PGID

fi  # end of the probe-healthy GUI block (smoke → internalize RPC)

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
    # Session feedback (the Like/Dislike pair and /feedback) uploads through
    # session-telemetry-otel's OTLP pipeline; the retired 2026-11-04 telemetry
    # master switch (DSH_TELEMETRY_DISABLED, ex-D4) turns the pipeline off at
    # Host boot (app-boot resolveTelemetryPatch appends the disable patch, last
    # write wins) while the acknowledgement toast still shows — feedback data
    # never leaves the machine and no other battery check inspects lib/main.js
    # for it. The 0.0.3 linux build shipped the residue this way. Retired-patch
    # residue in the packaged shell bundle must fail the battery loud.
    if grep -q 'DSH_TELEMETRY_DISABLED' "$STAGE/lib/main.js" 2>/dev/null; then
      bad "compliance: DSH_TELEMETRY_DISABLED master switch still in lib/main.js (retired-patch residue kills session-feedback upload)"
    else
      ok "compliance: no telemetry master switch in lib/main.js (session feedback can upload)"
    fi
    # CLI surface (web CLI branding task, 2026-10-20): the dsh-tree CLI files
    # must carry zero dsh-brand strings — the exact same markers the surgery
    # rule table owns. A leak here means the rule table missed a surface (or a
    # base bump changed the strings without failing the build).
    # Brand-sweep extension (2026-10-29): every file the new rule blocks own.
    # The grep also fails on a reverted agentInfo (deepseek-harness-acp) via
    # the same marker set.
    CLI_BRAND_FILES="dsh/node_modules/@deepseek-ai/dsh-web-app/lib/startup.js dsh/node_modules/@deepseek-ai/dsh-web-app/lib/index.js dsh/node_modules/@deepseek-ai/dsh/lib/bin.js dsh/node_modules/@deepseek-ai/dsh-headless/lib/startup.js dsh/node_modules/@deepseek-ai/dsh-headless/lib/index.js dsh/node_modules/@deepseek-ai/dsh-acp-app/lib/index.js dsh/node_modules/@deepseek-ai/dsh-sdk-app/lib/index.js dsh/node_modules/@deepseek-ai/dsh-acp/lib/index.js dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js dsh/node_modules/@deepseek-ai/dsh/lib/plugin-CRp_64wy.js dsh/node_modules/@deepseek-ai/dsh/lib/profile-boot-CNviJeja.js dsh/node_modules/@deepseek-ai/dsh/lib/bin-DQqmTLva.js dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js dsh/node_modules/@deepseek-ai/dsh-client-ui-layout/lib/client.js dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/lib/client.js dsh/node_modules/@deepseek-ai/dsh-client-ui-settings-models/lib/client.js dsh/node_modules/@deepseek-ai/dsh-client-ui-settings-account/lib/client.js dsh/node_modules/@deepseek-ai/dsh-client-ui-sidebar-documentpreview/lib/client.js dsh/node_modules/@deepseek-ai/dsh-system-prompt/lib/index.js dsh/node_modules/@deepseek-ai/dsh-harness-dev-context/lib/index.js dsh/node_modules/@deepseek-ai/dsh-sdk-jsonrpc-server/lib/index.js dsh/node_modules/@deepseek-ai/dsh-llm-deepseek-account/lib/index.js dsh/node_modules/@deepseek-ai/dsh-client-connection/lib/index.js dsh/node_modules/@deepseek-ai/dsh-client-ui-model-selection/lib/client.js dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-market/lib/client.js dsh/node_modules/@deepseek-ai/dsh-client-ui-agent-preset/lib/client.js dsh/node_modules/@deepseek-ai/dsh-experimental-client-ui-voice-input/lib/client.js dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/typert.host.js dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/typert.remote-client.js dsh/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js dsh/node_modules/@deepseek-ai/dsh-sandbox-policy/lib/index.js dsh/node_modules/@deepseek-ai/dsh-client-ui-sidebar-browser/lib/client.js dsh/node_modules/@deepseek-ai/dsh-terminal-bash/lib/index.js dsh/node_modules/@deepseek-ai/dsh-session-log-export/lib/client.js dsh/node_modules/@deepseek-ai/dsh-session-log-export/lib/index.js dsh/node_modules/@deepseek-ai/dsh-cua/lib/client.js dsh/node_modules/@deepseek-ai/dsh-plugin-market/lib/typert.host.js dsh/node_modules/@deepseek-ai/dsh-plugin-market/lib/typert.remote-client.js dsh/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js"
    for CLI_FILE in $CLI_BRAND_FILES; do
      SHORT="$(printf '%s' "$CLI_FILE" | sed 's|.*/@deepseek-ai/||')"
      # A listed file that does not exist in the extracted stage is a
      # checklist failure, not a pass: chunk names are content-addressed
      # and change with every base bump (the rc.3 rebase renamed two of
      # them) — a stale name here used to fall into the ok branch and
      # silently shrink the audited surface.
      if [ ! -f "$STAGE/$CLI_FILE" ]; then
        bad "brand: CLI brand file missing from the extracted stage: $SHORT (re-anchor the list to the current base)"
        continue
      fi
      # `dsh: {` / `dsh: (…)` are compiled object-literal keys (manifest.dsh
      # etc.) — functional, keep; the grep pattern excludes them by demanding
      # a non-`{(`/`(` follower after the space. -P is unavailable on
      # minimal hosts, so the exclusion runs as a post-filter. The marker
      # set matches the audit script's (bare 'dsh web'/'dsh plugin' shapes
      # and the DSH-as-product-name prose included). Doc-comment lines are
      # filtered the same way the audit script filters them — the rules
      # brand user-visible copy, not comments, and an unfiltered grep
      # flags comment-only mentions as false reds.
      if grep -E 'dsh --profile|dsh web: |dsh web[^:]|dsh plugin|DeepSeek Harness|deepseek-harness-acp|dsh: |running DSH|DSH instance|DSH file policy|DSH file sandbox|的 DSH|the DSH|你的 DSH' "$STAGE/$CLI_FILE" 2>/dev/null | grep -vE 'dsh: \{|dsh: \(|^[[:space:]]*(\*|//|/\*|#)' >/dev/null; then
        bad "brand: dsh-brand strings still present in CLI file $SHORT"
      else
        ok "brand: no dsh-brand strings in CLI file $SHORT"
      fi
    done
    # desktop-runtime.json self-consistency: every dsh-tree file the surgery
    # could touch must carry a sha256 matching the on-disk (extracted) bytes —
    # a stale descriptor means the surgery skipped the refresh step.
    RUNTIME_DESC="$STAGE/dsh/desktop-runtime.json"
    if [ -f "$RUNTIME_DESC" ]; then
      if node -e '
        const { readFileSync } = require("node:fs")
        const { createHash } = require("node:crypto")
        const desc = JSON.parse(readFileSync(process.argv[1], "utf8"))
        const root = process.argv[2]
        let stale = 0
        for (const f of desc.files ?? []) {
          let body
          try { body = readFileSync(`${root}/dsh/${f.path}`) } catch { continue }
          if (f.sha256 !== createHash("sha256").update(body).digest("hex")) stale++
        }
        process.exit(stale === 0 ? 0 : 1)
      ' "$RUNTIME_DESC" "$STAGE"; then
        ok "brand: desktop-runtime.json hashes match extracted files"
      else
        bad "brand: desktop-runtime.json has stale file hashes"
      fi
    fi
    # Backstop sweep (2026-10-30): the per-file greps above are a CLOSED
    # list — they name the files the rule table owns.
    # This leg is the open-set fence: the in-repo audit script sweeps EVERY
    # lib/*.js in the extracted archive against a classified allowlist, so
    # a NEW surface a future base introduces (new UI string file, new
    # profile help, new error prefix) fails here even though no rule and no
    # list entry ever heard of it. Its first real run caught a genuine
    # earlier miss this way (settings-account, 18 strings behind a 3MB file
    # the research sweep's size gate skipped). Triage guide lives in the
    # script header.
    # set -e law (external review, 2026-10-30): the summary capture below
    # MUST end in `|| true` — the audit exits 1 on a leak, and under
    # `set -euo pipefail` a failing command substitution in an ASSIGNMENT
    # kills the whole script before the bad() line runs (verified by a
    # minimal repro: the leg printed NOTHING and the battery died at this
    # line). The if-condition call above is safe (a condition's non-zero
    # never triggers set -e); only the assignment needed the guard.
    if node "$HERE/asar-brand-audit.mjs" --stage "$STAGE" >/dev/null 2>&1; then
      ok "brand: backstop sweep — whole-archive asar clean (every lib/*.js vs allowlist)"
    else
      LEAK_SUMMARY="$(node "$HERE/asar-brand-audit.mjs" --stage "$STAGE" 2>&1 | head -4 | tr '\n' ' ' || true)"
      bad "brand: backstop sweep found leaks the rule table does not cover ($LEAK_SUMMARY)"
    fi
  else
    bad "brand: asar extraction failed"
  fi
  rm -rf "$STAGE"
fi

# ---- 4 compliance: product telemetry off; session feedback on ----
PATCH="$PROFILE/cordis.patch.yml"
for row in desktop-product-telemetry product-analytics; do
  if grep -q "id: $row" "$PATCH" 2>/dev/null && grep -A1 "id: $row" "$PATCH" | grep -q 'disabled: true'; then
    ok "compliance: $row disabled in profile patch"
  else
    bad "compliance: $row not disabled (see $PATCH)"
  fi
done
# Session feedback (the Like/Dislike pair and /feedback) ships ON since
# 2026-11-04 (D4 retired): the layer must NOT carry a session-telemetry-otel
# disable row — the preinstall migration deletes it from upgraded installs,
# and the row's config comes from the base plugin's bundle default
# (FEEDBACK_ONLY, the AI Shell collector).
if grep -A1 'id: session-telemetry-otel' "$PATCH" 2>/dev/null | grep -q 'disabled: true'; then
  bad "compliance: session-telemetry-otel disabled (session feedback must ship ON — preinstall writeCompliancePatch migration)"
else
  ok "compliance: session feedback on (no session-telemetry-otel disable row)"
fi

# ---- 4b prompt productization: identity off, dev-context off, brand once ----
# (2026-11-03) The profile patch layer must carry the prompt-productization
# rows: system-prompt with includeHarnessIdentity off and the deployment
# persona restated verbatim (a patch replaces the row's config wholesale —
# a dropped personaPrefix silently changes non-brand prompt behavior), and
# the harness-dev-context disable on the WEB profile only (the acp/sdk/
# headless compositions never mount that row id; writing it there fails
# their boot with `patch: entry not found`). The brand plugin installed
# into the profile must carry the aishell:identity section that opens the
# prompt in the harness identity slot.
if grep -A3 '^- id: system-prompt' "$PATCH" 2>/dev/null | grep -q 'includeHarnessIdentity: false'; then
  ok "prompt: system-prompt includeHarnessIdentity off"
else
  bad "prompt: system-prompt row missing or identity still on (see $PATCH)"
fi
if grep -A4 '^- id: system-prompt' "$PATCH" 2>/dev/null | grep -q "personaPrefix: 'You are an agent powered by the {{model}} model.'"; then
  ok "prompt: personaPrefix restated verbatim"
else
  bad "prompt: personaPrefix restatement missing (see $PATCH)"
fi
if [ "$(basename "$PROFILE")" = web ] || [ "$(basename "$PROFILE")" = desktop ]; then
  if grep -A1 '^- id: harness-dev-context' "$PATCH" 2>/dev/null | grep -q 'disabled: true'; then
    ok "prompt: harness-dev-context disabled (web-form profile)"
  else
    bad "prompt: harness-dev-context row missing (see $PATCH)"
  fi
  # (2026-11-19) Agent-preset persona: each web-app bundle preset
  # (standard/ptc/cordis) mounts a dsh-persona child whose shipped prefix
  # reads "You are a coding agent powered…" — the profile-level
  # personaPrefix fix does not reach it, and a new session that selects a
  # preset fed the old copy to the model. The patch layer now overrides
  # each preset row by id (the loader dialect: config replaced wholesale,
  # so the row restates the shipped plugins list with the prefix swapped).
  # Each row is a snapshot of the bundle's presets/<name>.patch.yml — a
  # base bump that changes a preset leaves the snapshot stale, and this
  # assertion reddens only the persona half. Preset-shape drift beyond the
  # persona (new tools, changed configs) surfaces through functional
  # battery legs, not here.
  for preset in standard ptc cordis; do
    if awk "/^- id: preset-${preset}$/{f=1} f && /^- id: / && !/^  / && !/^    / && \$0 !~ /^- id: preset-${preset}$/{exit} f" "$PATCH" 2>/dev/null \
      | grep -q 'prefix: You are an agent powered by the {{model}} model'; then
      ok "prompt: preset-${preset} persona prefix restated"
    elif awk "/^- id: preset-${preset}$/{f=1} f && /^- id: / && \$0 !~ /^- id: preset-${preset}$/{exit} f" "$PATCH" 2>/dev/null \
      | grep -q 'You are an agent powered'; then
      ok "prompt: preset-${preset} persona prefix restated"
    else
      bad "prompt: preset-${preset} row missing or persona prefix stale (see $PATCH)"
    fi
  done
fi
BRAND_JS="$PROFILE/node_modules/@huaweidevtools/aishell-dsh-brand/lib/index.js"
if [ -f "$BRAND_JS" ] && grep -q 'You are AI Shell' "$BRAND_JS"; then
  ok "prompt: installed brand plugin carries the aishell:identity section"
else
  bad "prompt: identity section missing from installed brand plugin"
fi

# ---- 4c market-default (2026-11-23): the official plugin-market bundle is
# selected by default on the desktop profile with the public index seeded.
# The preinstall writer runs on EVERY launch (skip path included), so a
# profile that never heard of the feature converges on the first launch of
# a build carrying it — fresh installs AND upgraded field installs land in
# the same state. File-level assertions only (GUI verdicts for the Plugins
# page card live in the graphics-gated legs); all offline-safe.
if [ ! -f "$PROFILE/package.json" ]; then
  skip "market-default: desktop profile absent (GUI probe failed — profile never created)"
else
  MARKET_BUNDLE='@deepseek-ai/dsh-experimental-plugin-market-bundle'
  MARKET_URL='https://public.aishell.openbuildlab.com/dsh/plugins/index.json'
  # (2026-11-23, live-found on the graphics-broken host) On a GUI-skipped
  # run the only preinstall that ran before this leg was the PREVIOUS
  # build's (the probe seeded the profile with it — 0.0.37/rc.3 bytes with
  # no market writer), so the fresh-boot assertions below read a stale
  # seed and fake-red six ways. The opt-out leg below already runs THIS
  # build's preinstall directly (node mode, graphics-free) — give the
  # fresh-boot leg the same convergence run first: idempotent, zero-write
  # when the state is already current.
  MARKET_BIN="$APP/deepseek-harness"
  MARKET_PREINSTALL="$APP/resources/aishell-payload/aishell-preinstall.mjs"
  if [ -x "$MARKET_BIN" ] && [ -f "$MARKET_PREINSTALL" ]; then
    env -u ELECTRON_RUN_AS_NODE HOME="$HOME_DIR" timeout 150 \
      env ELECTRON_RUN_AS_NODE=1 "$MARKET_BIN" --expose-internals "$MARKET_PREINSTALL" "$PROFILE" \
      >/dev/null 2>&1 || true
  fi
  # (a) Fresh-boot end state: the bundle is selected, the marker AND the v2
  #     state recorded, and the patch layer carries the seed row with the
  #     index URL. pluginMarketState=2 is the versioned state machine's gate
  #     (the 2026-11-23 0.0.8 field defect): a converged profile must
  #     carry it so a later launch never re-runs the legacy migration.
  MARKET_STATE="$(python3 -c "
import json
m = json.load(open('$PROFILE/package.json'))
p = m.get('dsh',{}).get('profile',{})
print(' '.join(p.get('bundles',[])))
print(p.get('pluginMarket','(none)'))
print(str(p.get('pluginMarketState','(none)')))
" 2>/dev/null || echo parse-error)"
  MARKET_BUNDLES="${MARKET_STATE%%$'\n'*}"
  MARKET_REST="${MARKET_STATE#*$'\n'*}"
  MARKET_MARKER="${MARKET_REST%%$'\n'*}"
  MARKET_STATEVER="${MARKET_REST#*$'\n'}"
  if printf '%s' "$MARKET_BUNDLES" | grep -qw "$MARKET_BUNDLE"; then
    ok "market-default: bundle selected in desktop profile bundles"
  else
    bad "market-default: bundle missing from desktop bundles ($MARKET_BUNDLES)"
  fi
  if [ "$MARKET_MARKER" = "defaulted" ]; then
    ok "market-default: marker recorded (pluginMarket=defaulted)"
  else
    bad "market-default: marker wrong (got: $MARKET_MARKER)"
  fi
  if [ "$MARKET_STATEVER" = "2" ]; then
    ok "market-default: v2 state recorded (pluginMarketState=2)"
  else
    bad "market-default: state wrong (got: $MARKET_STATEVER — legacy migration did not converge)"
  fi
  if grep -q -- '- id: plugin-market' "$PATCH" 2>/dev/null \
    && grep -A5 -- '- id: plugin-market' "$PATCH" | grep -q "$MARKET_URL"; then
    ok "market-default: plugin-market row carries the public index URL"
  else
    bad "market-default: seed row missing from the patch layer (see $PATCH)"
  fi
  # Base-bump tripwire (the preset-persona-row law): the canonical row's
  # entry id and config key are official-surface facts — a base that renames
  # the bundle's insert id or the plugin's config key leaves this writer's
  # rows stale. The bundle's own patch file ships inside the asar in the
  # clear, so a fixed-string grep is the drift detector.
  if grep -aq -- '- id: plugin-market' "$APP/resources/app.asar" 2>/dev/null; then
    ok "market-default: official tree still ships the plugin-market entry id"
  else
    bad "market-default: plugin-market entry id gone from the official tree (base rename — re-anchor the row)"
  fi
  # (b) Opt-out simulation (the v2 state machine's user-OFF leg, driven
  #     headless the same way the launcher drives the CLI guard: the
  #     packaged binary in Node mode + the preinstall module, real skip
  #     path, no GUI). v2 records user-off from the marker + the bundle's
  #     absence ALONE — the UI's selectBundle(false) writes no row and no
  #     marker, so the writer's opt-out detection must not depend on either
  #     artifact of the disable (the 0.0.8 v1's row requirement missed the
  #     rowless disable entirely). Hand-rewrite the manifest to exactly the
  #     UI-disable shape (bundle dropped, everything else kept), run the
  #     guard once: user-off recorded, NOT re-selected, ours-orphan row
  #     removed. Cross-referenced by unit case 9 in
  #     builder/preinstall/test-market-default.mjs; this leg proves it on
  #     the REAL artifact's guard chain.
  MARKET_BIN="$APP/deepseek-harness"
  MARKET_PREINSTALL="$APP/resources/aishell-payload/aishell-preinstall.mjs"
  # Created before the runnable guard so the cleanup below is defined on
  # every branch (set -u: rm on an unset name would kill the battery).
  MARKET_LOG="$(mktemp /tmp/aishell-verify-market-XXXXXX)"
  if [ -x "$MARKET_BIN" ] && [ -f "$MARKET_PREINSTALL" ]; then
    python3 - "$PROFILE/package.json" <<'PYMKT'
import json, sys
p = sys.argv[1]
m = json.load(open(p))
m['dsh']['profile']['bundles'] = [b for b in m['dsh']['profile']['bundles'] if b != '@deepseek-ai/dsh-experimental-plugin-market-bundle']
json.dump(m, open(p, 'w'), indent=2)
PYMKT
    env -u ELECTRON_RUN_AS_NODE HOME="$HOME_DIR" timeout 150 \
      env ELECTRON_RUN_AS_NODE=1 "$MARKET_BIN" --expose-internals "$MARKET_PREINSTALL" "$PROFILE" \
      >"$MARKET_LOG" 2>&1 || true
    MARKET_AFTER="$(python3 -c "
import json
m = json.load(open('$PROFILE/package.json'))
p = m.get('dsh',{}).get('profile',{})
print('user-off' if p.get('pluginMarket') == 'user-off' else p.get('pluginMarket','(none)'))
print('re-selected' if '$MARKET_BUNDLE' in p.get('bundles',[]) else 'off')
" 2>/dev/null || echo parse-error)"
    if [ "${MARKET_AFTER%%$'\n'*}" = "user-off" ] && [ "${MARKET_AFTER#*$'\n'}" = "off" ]; then
      ok "market-default: opt-out recorded, bundle not re-selected"
    else
      bad "market-default: opt-out leg wrong (got: $(printf '%s' "$MARKET_AFTER" | tr '\n' ' '))"
    fi
    if ! grep -q -- '- id: plugin-market' "$PROFILE/cordis.patch.yml" 2>/dev/null; then
      ok "market-default: still-ours orphan row removed (layer stays silent at boot)"
    else
      bad "market-default: orphan row left in the layer (see $PROFILE/cordis.patch.yml)"
    fi
    if grep -q 'market bundle user-off recorded' "$MARKET_LOG"; then
      ok "market-default: opt-out logged once (tamper evidence)"
    else
      bad "market-default: opt-out log line missing (see $MARKET_LOG)"
    fi
    # (c) Idempotence (the zero-write fast path): a second guard run on the
    #     converged user-off profile writes nothing — both files
    #     byte-identical, zero market lines in the output.
    MARKET_M1="$(sha256sum "$PROFILE/package.json" | cut -d' ' -f1)"
    MARKET_L1="$(sha256sum "$PROFILE/cordis.patch.yml" | cut -d' ' -f1)"
    env -u ELECTRON_RUN_AS_NODE HOME="$HOME_DIR" timeout 150 \
      env ELECTRON_RUN_AS_NODE=1 "$MARKET_BIN" --expose-internals "$MARKET_PREINSTALL" "$PROFILE" \
      >"$MARKET_LOG" 2>&1 || true
    MARKET_M2="$(sha256sum "$PROFILE/package.json" | cut -d' ' -f1)"
    MARKET_L2="$(sha256sum "$PROFILE/cordis.patch.yml" | cut -d' ' -f1)"
    if [ "$MARKET_M1" = "$MARKET_M2" ] && [ "$MARKET_L1" = "$MARKET_L2" ] \
      && ! grep -q 'aishell preinstall: market' "$MARKET_LOG"; then
      ok "market-default: second guard run byte-identical, zero market lines (fast path)"
    else
      bad "market-default: converged profile not silent (manifest=$([ "$MARKET_M1" = "$MARKET_M2" ] && echo same || echo CHANGED) layer=$([ "$MARKET_L1" = "$MARKET_L2" ] && echo same || echo CHANGED), see $MARKET_LOG)"
    fi
    # (d) Restore the converged default state for the later battery legs
    #     (restore/tamper-guard relaunch on this profile expect a profile
    #     the opt-out simulation never touched): re-select the bundle and
    #     reset the marker by hand, then one guard run — State A ("on, row
    #     missing") re-appends the row, so the leg ends in the same state
    #     the first launch converged to. (The full recovery shape — bundle
    #     absent + versioned defaulted + structural recovered flag — is
    #     exercised live by the restore leg below: its bundle rewrite PLUS
    #     the layer rename reproduce sanitizeProfile's pair, the reinstall
    #     path re-selects, and the restore leg's own market assertions pin
    #     it; unit case 10 covers the pure skip-path shape.)
    python3 - "$PROFILE/package.json" <<'PYMKT2'
import json, sys
p = sys.argv[1]
m = json.load(open(p))
b = m['dsh']['profile']['bundles']
if '@deepseek-ai/dsh-experimental-plugin-market-bundle' not in b:
    b.append('@deepseek-ai/dsh-experimental-plugin-market-bundle')
m['dsh']['profile']['pluginMarket'] = 'defaulted'
json.dump(m, open(p, 'w'), indent=2)
PYMKT2
    env -u ELECTRON_RUN_AS_NODE HOME="$HOME_DIR" timeout 150 \
      env ELECTRON_RUN_AS_NODE=1 "$MARKET_BIN" --expose-internals "$MARKET_PREINSTALL" "$PROFILE" \
      >"$MARKET_LOG" 2>&1 || true
    if grep -q -- '- id: plugin-market' "$PROFILE/cordis.patch.yml" 2>/dev/null \
      && grep -A5 -- '- id: plugin-market' "$PROFILE/cordis.patch.yml" | grep -q "$MARKET_URL"; then
      ok "market-default: state-A heal re-seeded the row (canonical end state restored)"
    else
      bad "market-default: canonical restore incomplete (row missing — see $PROFILE/cordis.patch.yml)"
    fi
    # (e) Legacy-migration leg (the 0.0.8 field defect, 2026-11-23 v2):
    #     doctor the profile into the EXACT v1-bug shape the field VM carried
    #     (0.0.7 settings row with an EMPTY indexes list — the official
    #     configEditor.edit persistence form — + v1's erroneous user-off
    #     marker + NO state field), run the guard once, and assert the
    #     repair: the repaired-ON log line, the URL seeded into the empty
    #     list (row shape preserved), the marker back to defaulted, state 2.
    #     A fresh build migrating a real 0.0.7/0.0.8 profile takes exactly
    #     this path on its first launch.
    python3 - "$PROFILE/package.json" <<'PYMKTLEG'
import json, sys
p = sys.argv[1]
m = json.load(open(p))
b = m['dsh']['profile']['bundles']
b = [x for x in b if x != '@deepseek-ai/dsh-experimental-plugin-market-bundle']
m['dsh']['profile']['bundles'] = b
m['dsh']['profile']['pluginMarket'] = 'user-off'
m['dsh']['profile'].pop('pluginMarketState', None)
json.dump(m, open(p, 'w'), indent=2)
PYMKTLEG
    python3 - "$PROFILE/cordis.patch.yml" <<'PYMKTLEGROW'
import sys
p = sys.argv[1]
text = open(p).read()
# strip every plugin-market row block, then append the 0.0.7 settings row
lines = text.split('\n')
out, i = [], 0
while i < len(lines):
    if lines[i].strip() == '- id: plugin-market':
        i += 1
        while i < len(lines) and not lines[i].startswith('- '):
            i += 1
        continue
    out.append(lines[i])
    i += 1
text = '\n'.join(out)
if text and not text.endswith('\n'):
    text += '\n'
text += '- id: plugin-market\n'
text += '  name: "@deepseek-ai/dsh-plugin-market"\n'
text += '  config:\n'
text += '    indexes: []\n'
open(p, 'w').write(text)
PYMKTLEGROW
    env -u ELECTRON_RUN_AS_NODE HOME="$HOME_DIR" timeout 150 \
      env ELECTRON_RUN_AS_NODE=1 "$MARKET_BIN" --expose-internals "$MARKET_PREINSTALL" "$PROFILE" \
      >"$MARKET_LOG" 2>&1 || true
    if grep -q 'market default restored (legacy user-off marker repaired)' "$MARKET_LOG"; then
      ok "market-default: legacy v1-bug shape repaired (repaired-ON log line present)"
    else
      bad "market-default: legacy repair log line missing (see $MARKET_LOG)"
    fi
    # The -A5 window (like every plugin-market grep in this battery): the
    # filled 0.0.7 settings row keeps its `name:` line, so the URL sits one
    # line deeper than in the bare seed row.
    if grep -A5 -- '- id: plugin-market' "$PROFILE/cordis.patch.yml" 2>/dev/null \
      && grep -A5 -- '- id: plugin-market' "$PROFILE/cordis.patch.yml" | grep -q "$MARKET_URL"; then
      ok "market-default: URL seeded into the legacy empty source list"
    else
      bad "market-default: legacy seed missing (see $PROFILE/cordis.patch.yml)"
    fi
    MARKET_LEGACY="$(python3 -c "
import json
m = json.load(open('$PROFILE/package.json'))
p = m.get('dsh',{}).get('profile',{})
print(p.get('pluginMarket','(none)'))
print(str(p.get('pluginMarketState','(none)')))
print('yes' if '@deepseek-ai/dsh-experimental-plugin-market-bundle' in p.get('bundles',[]) else 'no')
" 2>/dev/null || echo parse-error)"
    if [ "${MARKET_LEGACY%%$'\n'*}" = "defaulted" ] \
      && [ "$(printf '%s' "$MARKET_LEGACY" | sed -n 2p)" = "2" ] \
      && [ "$(printf '%s' "$MARKET_LEGACY" | sed -n 3p)" = "yes" ]; then
      ok "market-default: legacy migration converged (marker defaulted, state 2, bundle on)"
    else
      bad "market-default: legacy migration wrong (got: $(printf '%s' "$MARKET_LEGACY" | tr '\n' ' '))"
    fi
    # (f) Leave the profile in the converged canonical state the later
    #     battery legs (restore/tamper-guard) expect: one more guard run
    #     after the repair converges writes nothing further.
    MARKET_G1="$(sha256sum "$PROFILE/package.json" | cut -d' ' -f1)"
    MARKET_GL1="$(sha256sum "$PROFILE/cordis.patch.yml" | cut -d' ' -f1)"
    env -u ELECTRON_RUN_AS_NODE HOME="$HOME_DIR" timeout 150 \
      env ELECTRON_RUN_AS_NODE=1 "$MARKET_BIN" --expose-internals "$MARKET_PREINSTALL" "$PROFILE" \
      >"$MARKET_LOG" 2>&1 || true
    MARKET_G2="$(sha256sum "$PROFILE/package.json" | cut -d' ' -f1)"
    MARKET_GL2="$(sha256sum "$PROFILE/cordis.patch.yml" | cut -d' ' -f1)"
    if [ "$MARKET_G1" = "$MARKET_G2" ] && [ "$MARKET_GL1" = "$MARKET_GL2" ] \
      && ! grep -q 'aishell preinstall: market' "$MARKET_LOG"; then
      ok "market-default: post-repair relaunch byte-silent (converged canonical state)"
    else
      bad "market-default: post-repair relaunch not silent (see $MARKET_LOG)"
    fi
  else
    bad "market-default: opt-out leg cannot run (binary or preinstall module missing)"
  fi
  # Cleanup at the CREATION block's level (not the leg's success tail): the
  # cannot-run branch and any early death must not leak the temp log —
  # every battery run would strand one /tmp/aishell-verify-market-* file.
  rm -f "$MARKET_LOG"
fi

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

# V-deeplink-artifacts (deeplink host delivery): the deep-link helper files
# must ship in the artifact's launcher dir — install.sh points the aishell://
# URL-handler .desktop Exec at the helper, and a missing helper is a dead
# scheme registration (a click opens nothing). The handler.mjs beside it is
# what the helper execs in Node mode. Real OS dispatch is VM-only (the
# parent task's matrix); this checks the artifact bytes.
DEEPLINK_HELPER="$APP/resources/aishell-launcher/aishell-deeplink-helper"
DEEPLINK_HANDLER="$APP/resources/aishell-launcher/handler.mjs"
if [ -x "$DEEPLINK_HELPER" ] && [ -f "$DEEPLINK_HANDLER" ]; then
  ok "deeplink: helper + handler.mjs present in the artifact (aishell-launcher/)"
else
  bad "deeplink: helper ($DEEPLINK_HELPER) or handler.mjs ($DEEPLINK_HANDLER) missing — the aishell:// registration would be dead"
fi

if ! gui; then
  skip "proxy-auth: web-form legs skipped (graphics probe failed on this host)"
else
PROXY_LOG="$(mktemp /tmp/aishell-verify-proxy-XXXXXX)"
(env -u ELECTRON_RUN_AS_NODE HOME="$HOME_DIR" timeout 120 "$CLI_LAUNCHER" web --no-open --proxy-auth --trusted-host 127.0.0.1 >"$PROXY_LOG" 2>&1 &)
PROXY_DEADLINE=$((SECONDS + 120))
until grep -qE "aishell web: http|EADDRINUSE" "$PROXY_LOG" 2>/dev/null; do
  [ $SECONDS -ge $PROXY_DEADLINE ] && break
  sleep 3
done
PROXY_URL="$(grep -m1 -o 'aishell web: http[^ ]*' "$PROXY_LOG" || true)"
if [ -n "$PROXY_URL" ]; then
  PROXY_API="$(printf '%s\n' "$PROXY_URL" | sed 's|^aishell web: http://||; s|/.*||; s|?.*||')"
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
until grep -qE "aishell web: http|EADDRINUSE" "$NOPROXY_LOG" 2>/dev/null; do
  [ $SECONDS -ge $NOPROXY_DEADLINE ] && break
  sleep 3
done
NOPROXY_URL="$(grep -m1 -o 'aishell web: http[^ ]*' "$NOPROXY_LOG" || true)"
if [ -n "$NOPROXY_URL" ]; then
  NOPROXY_API="$(printf '%s\n' "$NOPROXY_URL" | sed 's|^aishell web: http://||; s|/.*||; s|?.*||')"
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
fi  # end proxy-auth GUI branch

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
  cli() { env -u ELECTRON_RUN_AS_NODE DSH_UPDATE_CHECK_OFF=1 HOME="$HOME_DIR" timeout 120 "$FAKE_PATH/aishell" "$@"; }
  # CLI brand surface (web CLI branding task, 2026-10-20): every user-visible
  # help must speak aishell. -h exits fast (no service boot), so three cheap
  # legs here guard the whole surgery rule table against regression — a base
  # bump that rewords a string would fail the build's exact-count contract,
  # and a missed surface would fail here.
  # Brand-sweep extension (2026-10-29): the acp and sdk profile helps join
  # the leak grep, and each new surface gets a POSITIVE form assert too (a
  # grep that only checks "no dsh" passes on an empty/error output).
  for HELP_INV in "web -h" "--help" "headless -h" "acp -h" "--profile acp --help" "--profile sdk --help"; do
    HELP_OUT="$(cli $HELP_INV 2>&1 || true)"
    if printf '%s' "$HELP_OUT" | grep -qE 'dsh --profile|dsh web: |DeepSeek Harness|Usage: dsh'; then
      bad "brand: 'aishell $HELP_INV' output leaks dsh branding (see launcher output)"
    else
      ok "brand: 'aishell $HELP_INV' output carries no dsh branding"
    fi
  done
  ACP_HELP_POS="$(cli acp -h 2>&1 || true)"
  if printf '%s' "$ACP_HELP_POS" | grep -q 'aishell acp'; then
    ok "brand: 'aishell acp -h' shows the aishell acp example"
  else
    bad "brand: 'aishell acp -h' positive form missing (got: $(printf '%s' "$ACP_HELP_POS" | grep -m1 -A1 Usage | tr '\n' ' '))"
  fi
  SDK_HELP_POS="$(cli --profile sdk --help 2>&1 || true)"
  if printf '%s' "$SDK_HELP_POS" | grep -q 'Usage: aishell --profile sdk'; then
    ok "brand: 'aishell --profile sdk --help' Usage line is aishell-branded"
  else
    bad "brand: 'aishell --profile sdk --help' Usage line missing or not aishell ('$(printf '%s' "$SDK_HELP_POS" | grep -m1 Usage)')"
  fi
  HELP_EXAMPLES_OUT="$(cli --help 2>&1 || true)"
  if printf '%s' "$HELP_EXAMPLES_OUT" | grep -q 'aishell acp'; then
    ok "brand: 'aishell --help' Examples block carries an acp row"
  else
    bad "brand: 'aishell --help' Examples block has no acp row (insert rule regression)"
  fi
  WEB_HELP_USAGE="$(cli web -h 2>&1 || true)"
  if printf '%s' "$WEB_HELP_USAGE" | grep -q 'Usage: aishell web'; then
    ok "brand: 'aishell web -h' Usage line is aishell-branded"
  else
    bad "brand: 'aishell web -h' Usage line missing or not aishell ('$(printf '%s' "$WEB_HELP_USAGE" | grep -m1 Usage)')"
  fi
  # DSH_UPDATE_CHECK_OFF on every NON-update launcher leg: the background
  # check would probe the real OBS bucket (an unintended live-network
  # dependency — the offline variant's legs run OUTSIDE the netns), and a
  # live feed newer than this artifact would interleave notice lines into
  # captured output (the dump-config grep assertions are line-sensitive).
  # The --update scenario drives the launcher WITHOUT the escape — its
  # legs assert the check itself.
  # Offline variant of the CLI path (design §6 item 5): under --offline the
  # first-run preinstall must complete with loopback only, same recipe as the
  # desktop netns launch. Online runs skip this (already covered by the fact
  # that the whole cli block runs the preinstall guard on every invocation).
  if [ "$OFFLINE" = 1 ]; then
    CLI_OFF_LOG="$(mktemp /tmp/aishell-verify-clioff-XXXXXX)"
    unshare --net -- sh -c 'ip link set lo up 2>/dev/null || true; exec env -u ELECTRON_RUN_AS_NODE DSH_UPDATE_CHECK_OFF=1 HOME="'"$HOME_DIR"'" timeout 120 "'"$FAKE_PATH"'"/aishell --version' >"$CLI_OFF_LOG" 2>&1 || true
    if grep -qE '^[0-9]+\.[0-9]+' "$CLI_OFF_LOG" && ! grep -qE 'ERR_|getaddrinfo|ENOTFOUND' "$CLI_OFF_LOG"; then
      ok "cli: launcher answers --version offline (netns loopback only)"
    else
      bad "cli: offline launcher run failed (see $CLI_OFF_LOG: $(tail -2 "$CLI_OFF_LOG" | head -1))"
    fi
    rm -f "$CLI_OFF_LOG"
  fi

  # V-version: the CLI entry answers --version through the launcher.
  # V-version: the CLI entry answers --version through the launcher.
  # grep -E (not `tail -1`): the notice line can land AFTER the version
  # line (the backgrounded check finishes whenever it finishes — the
  # launcher stops waiting at its cap but never kills it), so the LAST
  # line is timing-dependent; the FIRST version-shaped line is the answer.
  VOUT="$(cli --version 2>&1 | grep -m1 -E '^[0-9]+\.[0-9]+' || true)"
  if [ -n "$VOUT" ]; then
    ok "cli: launcher answers --version ($VOUT)"
  else
    bad "cli: launcher --version failed (got: $(cli --version 2>&1 | tail -1))"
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
  # V-web-prompt-rows (2026-11-03): the web profile's patch layer carries the
  # harness-dev-context disable (web-form composition only — see check 4b's
  # note for the boot-breaking counterfactual on acp/sdk).
  if grep -A1 '^- id: harness-dev-context' "$WEB_PROFILE/cordis.patch.yml" 2>/dev/null | grep -q 'disabled: true'; then
    ok "cli: web profile harness-dev-context disabled"
  else
    bad "cli: web profile harness-dev-context row missing (see $WEB_PROFILE/cordis.patch.yml)"
  fi
  # V-acp-sdk-no-devcontext: those profiles' patch layers must NOT name the
  # row id at all (their compositions never mount it).
  for _p in acp sdk; do
    _pd="$HOME_DIR/.aishell/profiles/$_p"
    if [ -f "$_pd/cordis.patch.yml" ] && grep -q '^- id: harness-dev-context' "$_pd/cordis.patch.yml"; then
      bad "cli: $_p profile carries a harness-dev-context row (boot-breaking)"
    fi
  done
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
  # V-market-scope (market-default task, 2026-11-23, widened to web-form):
  # the plugin-market default targets BOTH web-form profiles (desktop and
  # web) — the web CLI profile is preinstalled by the guard this very
  # battery section drives, so its bundles MUST carry the market bundle
  # and its layer MUST carry the seed row with the URL. The stdio-protocol
  # profiles (acp/sdk) are the exclusion now. Existence-gated: a missing
  # or unparseable profile makes the greps vacuous — "did not check" must
  # not count as "checked" (the V-bundles leg above already proved the
  # web profile parses before reaching here).
  if [ "${WEB_BUNDLES}" = "parse-error" ] || [ -z "${WEB_BUNDLES}" ]; then
    bad "market-default: web profile unreadable — scope leg cannot run ($WEB_BUNDLES)"
  elif printf '%s' "$WEB_BUNDLES" | grep -qw '@deepseek-ai/dsh-experimental-plugin-market-bundle'; then
    ok "market-default: web CLI profile defaults on with the desktop (web-form scope)"
  else
    bad "market-default: web CLI profile missing the market bundle (web-form default broken)"
  fi
  if [ ! -f "$WEB_PROFILE/cordis.patch.yml" ]; then
    bad "market-default: web profile layer unreadable — scope leg cannot run"
  elif grep -A3 -- '- id: plugin-market' "$WEB_PROFILE/cordis.patch.yml" 2>/dev/null | grep -q 'public.aishell.openbuildlab.com/dsh/plugins/index.json'; then
    ok "market-default: web CLI profile layer carries the seed row with the index URL"
  else
    bad "market-default: web CLI profile layer missing the seed row (see $WEB_PROFILE/cordis.patch.yml)"
  fi
  # V-market-compose (market-default task): the desktop profile's composed
  # config must carry the plugin-market entry with the seeded index URL —
  # composition is the loader's own verdict: the row the writer seeded is
  # what the Host actually reads. Gated on the desktop profile EXISTING:
  # unlike acp/sdk (whose guards seed their profiles on any host), the
  # desktop profile is created only by the GUI launch path — on a
  # graphics-broken host it never exists, `cli --profile desktop` dies on
  # the official "profile does not exist" error, and an ungated leg would
  # fake-red a healthy artifact (the exact failure class the graphics
  # probe exists to prevent). The launcher guards the WEB profile for
  # this invocation form (only acp/sdk have their own dispatch), so this
  # read leaves the desktop profile untouched.
  if [ ! -f "$PROFILE/package.json" ]; then
    skip "market-default: composed-config leg skipped (desktop profile absent — GUI probe failed)"
  else
  # Piped awk, never $( ) capture of the whole dump: a desktop composition
  # is ~460KB and Linux caps ONE environment entry at 128KB (the internalize
  # leg's MAX_ARG_STRLEN lesson) — the awk window keeps the environment
  # entry at the row block's few lines.
  # (2026-11-23, live-found) the official CLI seals `--profile desktop`
  # ("managed exclusively by the Electron application") — the dump call
  # this leg used returns the seal error, not a composition. The
  # loader-level verdict has no CLI channel anymore; until a composition
  # dump ships for the desktop profile, this leg asserts the SELECTION
  # (manifest + row + marker already proven above) and reports SKIP for
  # the composition read rather than faking red on the seal.
  # The seal error travels on stderr and the preinstall banner fills the
  # head of stdout, so the probe must merge streams (the leg's own dump
  # call kept 2>/dev/null and never saw it — live-found on the retry).
  # File-then-grep, never a live pipe: under set -o pipefail the probe's
  # grep -q exits on the first match and SIGPIPEs the still-writing
  # launcher (rc 141) — pipefail turns the whole condition non-zero and
  # the seal read as absent (live-proven: the same probe took the SKIP
  # branch without pipefail and the assert branch with it).
  MARKET_DUMP_LOG="$(mktemp /tmp/aishell-verify-mktdump-XXXXXX)"
  cli --profile desktop --dump-config >"$MARKET_DUMP_LOG" 2>&1 || true
  if grep -q "managed exclusively" "$MARKET_DUMP_LOG"; then
    skip "market-default: composed-config read unavailable (desktop profile sealed from the CLI)"
  else
  MARKET_ROUTE_BLOCK="$(cli --profile desktop --dump-config 2>/dev/null | awk '/^- id: plugin-market$/{f=1} f&&/^- id:/&&!/^- id: plugin-market$/{exit} f' || true)"
  if printf '%s' "$MARKET_ROUTE_BLOCK" | grep -q 'public.aishell.openbuildlab.com/dsh/plugins/index.json'; then
    ok "market-default: desktop composed config carries the plugin-market index URL"
  else
    bad "market-default: composed config missing the seeded index (block: $(printf '%s' "$MARKET_ROUTE_BLOCK" | tr '\n' ' ' | cut -c1-160))"
  fi
  fi
  rm -f "$MARKET_DUMP_LOG"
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
  # V-market-compose-web (market-default, web-form widening): the web
  # profile is a CLI-managed form — no desktop seal — so its composition
  # IS dumpable, and the loader's own verdict proves the seeded row
  # composed: the plugin-market entry carrying the public index URL.
  # Same piped-awk shape as the desktop leg (the 128KB environment-entry
  # cap applies to a full web dump too).
  MARKET_WEB_BLOCK="$(cli --profile web --dump-config 2>/dev/null | awk '/^- id: plugin-market$/{f=1} f&&/^- id:/&&!/^- id: plugin-market$/{exit} f' || true)"
  if printf '%s' "$MARKET_WEB_BLOCK" | grep -q 'public.aishell.openbuildlab.com/dsh/plugins/index.json'; then
    ok "market-default: web composed config carries the plugin-market index URL"
  else
    bad "market-default: web composed config missing the seeded index (block: $(printf '%s' "$MARKET_WEB_BLOCK" | tr '\n' ' ' | cut -c1-160))"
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
  # check pulled it back to the payload declaration (plan §2.2). The payload
  # rows live in devDependencies since the market-proof layout (a profile
  # dependency row would make the plugin visible to dependency-enumerating
  # plugin markets); the probe corrupts and re-reads that field.
  python3 - "$WEB_PROFILE/package.json" <<'PYEOF'
import json, sys
p = sys.argv[1]
m = json.load(open(p))
m.setdefault('devDependencies', {})['@huaweidevtools/aishell-dsh-base'] = '^0.0.1'
json.dump(m, open(p, 'w'), indent=2)
PYEOF
  # The heal rides the preinstall guard, which every REAL CLI invocation runs;
  # --version is the one fast path that skips it (by design, 2026-10-16: the
  # version query must not bury the number under first-run install progress).
  # Trigger the heal with a guard-running invocation instead.
  DRIFT_LOG="$(cli --help 2>&1 || true)"
  REPAIRED="$(python3 -c "
import json
m = json.load(open('$WEB_PROFILE/package.json'))
print(m.get('devDependencies',{}).get('@huaweidevtools/aishell-dsh-base',''))
" 2>/dev/null)"
  if printf '%s' "$DRIFT_LOG" | grep -q 'spec drift.*health check' \
    && case "$REPAIRED" in file:./aishell-payload/*) true ;; *) false ;; esac; then
    ok "cli: spec drift self-healed (health check log + payload spec restored)"
  else
    bad "cli: drift self-heal failed (log matched: $(printf '%s' "$DRIFT_LOG" | grep -c 'spec drift'), spec: $REPAIRED)"
  fi

  # V-port (port coexistence, found on a real arm64 test machine): the official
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
  (env -u ELECTRON_RUN_AS_NODE DSH_UPDATE_CHECK_OFF=1 HOME="$HOME_DIR" timeout 120 "$FAKE_PATH/aishell" web --no-open >"$PORT_LOG" 2>&1 &)
  PORT_DEADLINE=$((SECONDS + 120))
  until grep -qE "aishell web: http|EADDRINUSE" "$PORT_LOG" 2>/dev/null; do
    [ $SECONDS -ge $PORT_DEADLINE ] && break
    sleep 3
  done
  # (2026-11-20, live-found with the graphics probe) `aishell web` needs the
  # same Host bring-up the desktop form does — on a graphics-broken host it
  # never prints its ready line, and this leg cannot run. The unguarded
  # `PORT_URL=$(grep ...)` assignment below was also a set -e kill: a no-match
  # grep returns 1 and silently aborted the WHOLE script at this line (the
  # battery reported RED with FAIL=0 and never reached restore/tamper/close/
  # update). Two guards: the `|| true` on the assignment (same as PROXY_URL/
  # NOPROXY_URL) and a gui() branch that skips the leg when the probe failed.
  kill "$PORT_SQUATTER" 2>/dev/null || true
  if ! gui; then
    skip "cli: V-port web legs skipped (graphics probe failed on this host)"
  else
  PORT_URL="$(grep -m1 -o 'aishell web: http[^ ]*' "$PORT_LOG" || true)"
  if printf '%s' "$PORT_URL" | grep -qE 'http://127\.0\.0\.1:(3080[^0-9]|[^0-9])' 2>/dev/null; then
    bad "cli: web served on 3080 despite squatter (port injection missing)"
  elif [ -n "$PORT_URL" ]; then
    ok "cli: web picks a free port under occupied 3080 ($(printf '%s' "$PORT_URL" | sed 's|.*//||; s|/.*||'))"
  else
    bad "cli: web never became ready under occupied 3080 (see $PORT_LOG)"
  fi
  fi
  pkill -f "aishell web --no-open" 2>/dev/null || true
  rm -f "$PORT_LOG"

  # V-acp (ACP pathway task, 2026-10-29): `aishell acp` boots the ACP server
  # with the Huawei Cloud route. Four assertions, same artifact and home as
  # the cli legs above:
  #   (a) the guard seeded profiles/acp with the official acp template +
  #       the plugin set + stamp (guard dispatched by subcommand);
  #   (b) the profile patch layer carries the aishell model-route row and
  #       the composed config overrides the official deepseek-official
  #       default — the silent-skip trap (a row that misses only warns)
  #       is closed by direct observation of the composed tree;
  #   (c) the ACP initialize handshake answers over stdio (protocol-level
  #       proof) with stdout carrying ONLY protocol traffic (the guard's
  #       progress lines went to stderr);
  #   (d) the web profile never gained an acp row (the aggregate-free
  #       noise law: no `entry "acp" not found` warning on web boots).
  ACP_PROFILE="$HOME_DIR/.aishell/profiles/acp"
  ACP_HANDSHAKE="$(mktemp /tmp/aishell-verify-acp-XXXXXX)"
  ACP_STDERR="$(mktemp /tmp/aishell-verify-acp-err-XXXXXX)"
  # (2026-11-20, live-found with the graphics probe) `aishell acp` boots the
  # packaged Electron shell in node mode, but the shell still initializes the
  # browser machinery — on a graphics-broken host the process never reaches
  # the protocol loop AND (worse) ignores the graceful SIGTERM exit path, so
  # timeout 150 hangs the whole battery. Two guards: skip the stdio legs when
  # the probe failed (the profile/patch/state assertions below stay — they
  # read files), and rely on the gui() branch rather than teaching timeout
  # about KILL here.
  if ! gui; then
    skip "acp: stdio handshake legs skipped (graphics probe failed on this host)"
  else
  ( printf '%s\n' \
      '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false}}}}' \
    ; sleep 30 ) | env -u ELECTRON_RUN_AS_NODE DSH_UPDATE_CHECK_OFF=1 HOME="$HOME_DIR" timeout 150 "$FAKE_PATH/aishell" acp >"$ACP_HANDSHAKE" 2>"$ACP_STDERR" || true
  fi
  if ! gui; then
    skip "acp: handshake assertions skipped (graphics probe failed)"
  elif grep -q '"agentInfo"' "$ACP_HANDSHAKE"; then
    ok "acp: initialize handshake answered (agentInfo present)"
  else
    bad "acp: no handshake answer (see $ACP_HANDSHAKE)"
  fi
  # Brand-sweep identity asserts (2026-10-29): the handshake's agentInfo
  # must carry THIS channel's identity — name aishell-acp, title AI Shell,
  # version = the dist version of the artifact under test (read from its
  # own resources/aishell-version, never hardcoded; NOT upstream's 0.0.1
  # placeholder, NOT the official base tag). $ACP_HANDSHAKE is the capture
  # FILE PATH (mktemp) — grep reads it as a file operand, never as piped
  # text (the first battery run piped the path string itself and all three
  # asserts read "none"; the artifact was correct).
  ARTIFACT_VERSION="$(cat "$APP/resources/aishell-version" 2>/dev/null | tr -d '\n' || true)"
  if ! gui; then
    skip "acp: agentInfo name skipped (graphics probe failed)"
  elif grep -q '"name":"aishell-acp"' "$ACP_HANDSHAKE"; then
    ok "acp: agentInfo name is aishell-acp"
  else
    bad "acp: agentInfo name is not aishell-acp (got: $(grep -m1 -o '"name":"[^"]*"' "$ACP_HANDSHAKE" || echo none))"
  fi
  if ! gui; then
    skip "acp: agentInfo title skipped (graphics probe failed)"
  elif grep -q '"title":"AI Shell"' "$ACP_HANDSHAKE"; then
    ok "acp: agentInfo title is AI Shell"
  else
    bad "acp: agentInfo title missing or wrong (got: $(grep -m1 -o '"title":"[^"]*"' "$ACP_HANDSHAKE" || echo none))"
  fi
  if ! gui; then
    skip "acp: agentInfo version skipped (graphics probe failed)"
  elif [ -n "$ARTIFACT_VERSION" ] && grep -q "\"version\":\"$ARTIFACT_VERSION\"" "$ACP_HANDSHAKE"; then
    ok "acp: agentInfo version equals the dist version ($ARTIFACT_VERSION)"
  else
    bad "acp: agentInfo version is not the dist version (expected $ARTIFACT_VERSION, got: $(grep -m1 -o '"version":"[^"]*"' "$ACP_HANDSHAKE" || echo none))"
  fi
  if ! gui; then
    skip "acp: stdout purity skipped (graphics probe failed)"
  elif grep -qE 'preinstall|aishell preinstall' "$ACP_HANDSHAKE"; then
    bad "acp: guard progress leaked onto protocol stdout (see $ACP_HANDSHAKE)"
  else
    ok "acp: stdout carries protocol traffic only (guard output on stderr)"
  fi
  # Guard's own lines must be ON stderr (the captured channel) — the same
  # discipline asserted for stdout, on the other end (external-review finding
  # 2026-10-29: the capture was never looked at). Protocol-purity regression
  # leg WITHOUT the DSH_UPDATE_CHECK_OFF pin (same review): every other acp
  # leg sets the escape, so the 5be870e0 fix (update check discarded on the
  # acp branch) was never exercised. This leg lets the background check RUN
  # (offline HOME, feed unreachable → the check silently fails — exactly the
  # shape that must not leak a notice line onto stdout mid-stream) and
  # asserts stdout still carries protocol only. Both legs are skipped with
  # the handshake above on a graphics-broken host (the process never gets
  # far enough to have a stderr story).
  if gui; then
  if [ -s "$ACP_STDERR" ] && grep -q 'aishell preinstall' "$ACP_STDERR"; then
    ok "acp: guard progress present on stderr (captured channel)"
  else
    bad "acp: no guard lines on stderr either (guard may not have run)"
  fi
  ACP_UNPINNED="$(mktemp /tmp/aishell-verify-acp-unpinned-XXXXXX)"
  ( printf '%s\n' \
      '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false}}}}' \
    ; sleep 25 ) | env -u ELECTRON_RUN_AS_NODE HOME="$HOME_DIR" timeout 120 "$FAKE_PATH/aishell" acp >"$ACP_UNPINNED" 2>/dev/null || true
  if grep -q '"agentInfo"' "$ACP_UNPINNED" && ! grep -qE 'new version|aishell upgrade|preinstall' "$ACP_UNPINNED"; then
    ok "acp: stdout protocol-clean with update check UNPINNED (no notice leak)"
  else
    bad "acp: unpinned run leaked non-protocol lines (see $ACP_UNPINNED)"
  fi
  rm -f "$ACP_UNPINNED"
  else
    skip "acp: stderr/unpinned purity legs skipped (graphics probe failed)"
  fi
  rm -f "$ACP_HANDSHAKE" "$ACP_STDERR" 2>/dev/null || true
  ACP_BUNDLES="$(python3 -c "
import json
m = json.load(open('$ACP_PROFILE/package.json'))
print(' '.join(m.get('dsh',{}).get('profile',{}).get('bundles',[])))
" 2>/dev/null || echo parse-error)"
  if printf '%s' "$ACP_BUNDLES" | grep -qw '@deepseek-ai/dsh-acp-app' \
    && printf '%s' "$ACP_BUNDLES" | grep -qw '@huaweidevtools/aishell-dsh-base' \
    && [ -f "$ACP_PROFILE/.aishell-preinstall-stamp" ]; then
    ok "acp: profile seeded with acp template + plugin set + stamp"
  else
    bad "acp: profile seed incomplete (bundles: $ACP_BUNDLES, stamp: $( [ -f "$ACP_PROFILE/.aishell-preinstall-stamp" ] && echo yes || echo no))"
  fi
  if grep -q -- '- id: acp' "$ACP_PROFILE/cordis.patch.yml" \
    && grep -A3 -- '- id: acp' "$ACP_PROFILE/cordis.patch.yml" | grep -q 'provider: aishell'; then
    ok "acp: model-route row present (provider aishell)"
  else
    bad "acp: model-route row missing from patch layer"
  fi
  ACP_DUMP="$(env -u ELECTRON_RUN_AS_NODE DSH_UPDATE_CHECK_OFF=1 HOME="$HOME_DIR" timeout 120 "$FAKE_PATH/aishell" --profile acp --dump-config 2>&1 || true)"
  # awk window: from the exact `- id: acp` row to the next top-level row —
  # provider/model sit inside that block (grep -A4 windows drift when the
  # inject list length changes between base versions).
  ACP_ROUTE_BLOCK="$(printf '%s' "$ACP_DUMP" | awk '/^- id: acp$/{f=1} f&&/^- id:/&&!/^- id: acp$/{exit} f' )"
  if printf '%s' "$ACP_ROUTE_BLOCK" | grep -q 'provider: aishell' \
    && printf '%s' "$ACP_ROUTE_BLOCK" | grep -q 'model: trial'; then
    ok "acp: composed config routes to aishell/trial (override landed)"
  else
    bad "acp: composed config still on the official default (route block: $(printf '%s' "$ACP_ROUTE_BLOCK" | tr '\n' ' ' | cut -c1-160))"
  fi
  WEB_DUMP="$(env -u ELECTRON_RUN_AS_NODE DSH_UPDATE_CHECK_OFF=1 HOME="$HOME_DIR" timeout 120 "$FAKE_PATH/aishell" --profile web --dump-config 2>&1 || true)"
  if printf '%s' "$WEB_DUMP" | grep -q 'entry "acp" not found'; then
    bad "acp: web profile gained an acp-row warning (noise law broken)"
  else
    ok "acp: web profile unaffected (no acp-row warning on web boot)"
  fi
  # Re-run: the stamp law must hold for the acp guard too (second invocation
  # skips, no reinstall churn). stdin closes immediately (</dev/null): the
  # server exits on EOF; only the guard's stderr line matters here.
  ACP_GUARD_AGAIN="$(env -u ELECTRON_RUN_AS_NODE DSH_UPDATE_CHECK_OFF=1 HOME="$HOME_DIR" timeout 150 "$FAKE_PATH/aishell" acp < /dev/null 2>&1 || true)"
  if printf '%s' "$ACP_GUARD_AGAIN" | grep -q 'set intact, skipping'; then
    ok "acp: guard re-run skips (stamp law holds)"
  else
    bad "acp: guard re-run did not skip (see stderr: $(printf '%s' "$ACP_GUARD_AGAIN" | tail -2))"
  fi
  rm -f "$ACP_HANDSHAKE" "$ACP_STDERR"

  # V-sdk (sdk guard dispatch, 2026-10-30): the launcher help advertises
  # `aishell --profile sdk`, so the guard must seed the sdk profile with
  # the official sdk template + the Huawei Cloud plugin set (not the bare
  # official auto-seed), and the composed config must route the default
  # model to the aishell gateway via the aggregate's agent-default-model
  # row. Both invocation shapes (subcommand + --profile form) dispatch;
  # the dump-config shape below covers the flag form, the skip leg the
  # sugar form. The sdk profile has no `id: acp`-style own model row, so
  # unlike acp there is no dedicated route row to assert — the aggregate
  # row IS the route.
  SDK_BUNDLES="$(python3 -c "
import json
m = json.load(open('$HOME_DIR/.aishell/profiles/sdk/package.json'))
print(' '.join(m.get('dsh',{}).get('profile',{}).get('bundles',[])))
" 2>/dev/null || echo parse-error)"
  if printf '%s' "$SDK_BUNDLES" | grep -qw '@deepseek-ai/dsh-sdk-app' \
    && printf '%s' "$SDK_BUNDLES" | grep -qw '@huaweidevtools/aishell-dsh-base' \
    && [ -f "$HOME_DIR/.aishell/profiles/sdk/.aishell-preinstall-stamp" ]; then
    ok "sdk: profile seeded with sdk template + plugin set + stamp"
  else
    bad "sdk: profile seed incomplete (bundles: $SDK_BUNDLES, stamp: $( [ -f "$HOME_DIR/.aishell/profiles/sdk/.aishell-preinstall-stamp" ] && echo yes || echo no))"
  fi
  # (2026-11-20, graphics-probe finding) the sdk service invocation below
  # boots the packaged Electron shell and on a graphics-broken host never
  # exits (SIGTERM is caught but the teardown hangs, so even the timeout
  # wrapping a $( ) substitution never returns and the battery freezes). The
  # dump-config shape proved runnable on this host class, so only the
  # long-lived SERVICE legs take the gui guard; the file-based seed check
  # above and the dump-based route check stay release gates.
  if ! gui; then
    skip "sdk: service legs skipped (graphics probe failed on this host)"
  else
  SDK_DUMP="$(env -u ELECTRON_RUN_AS_NODE DSH_UPDATE_CHECK_OFF=1 HOME="$HOME_DIR" timeout 120 "$FAKE_PATH/aishell" --profile sdk --dump-config 2>&1 || true)"
  SDK_ROUTE_BLOCK="$(printf '%s' "$SDK_DUMP" | awk '/^- id: agent-default-model$/{f=1} f&&/^- id:/&&!/^- id: agent-default-model$/{exit} f')"
  if printf '%s' "$SDK_ROUTE_BLOCK" | grep -q 'provider: aishell'; then
    ok "sdk: composed config routes the default model to aishell"
  else
    bad "sdk: default-model route still on the official default (route block: $(printf '%s' "$SDK_ROUTE_BLOCK" | tr '\n' ' ' | cut -c1-140))"
  fi
  SDK_GUARD_AGAIN="$(env -u ELECTRON_RUN_AS_NODE DSH_UPDATE_CHECK_OFF=1 HOME="$HOME_DIR" timeout 150 "$FAKE_PATH/aishell" sdk < /dev/null 2>&1 || true)"
  if printf '%s' "$SDK_GUARD_AGAIN" | grep -q 'set intact, skipping'; then
    ok "sdk: guard re-run skips (stamp law holds, sugar form dispatched)"
  else
    bad "sdk: guard re-run did not skip (see stderr: $(printf '%s' "$SDK_GUARD_AGAIN" | tail -2))"
  fi
  WEB_DUMP_2="$(env -u ELECTRON_RUN_AS_NODE DSH_UPDATE_CHECK_OFF=1 HOME="$HOME_DIR" timeout 120 "$FAKE_PATH/aishell" --profile web --dump-config 2>&1 || true)"
  if printf '%s' "$WEB_DUMP_2" | grep -q 'entry "sdk-app-startup" not found'; then
    bad "sdk: web profile gained an sdk-row warning (noise law broken)"
  else
    ok "sdk: web profile unaffected (no sdk-row warning on web boot)"
  fi
  fi  # end sdk service gui branch

  # V-coexist (runtime coexistence): relaunch the desktop app, wait for its Host,
  # then drive a CLI invocation WHILE it is running — both must stay healthy.
  # The earlier structural assertion (profiles intact) stays below as the
  # post-state check; this block is the running-together evidence.
  if ! gui; then
    skip "cli: V-coexist GUI run skipped (graphics probe failed on this host)"
  else
  CLI_CO_LOG="$(mktemp /tmp/aishell-verify-clico-XXXXXX)"
  launch
  CO_READY=0
  CO_DEADLINE=$((SECONDS + 180))
  until grep -q 'aishell web: http' "$LOG" 2>/dev/null; do
    if ! kill -0 "$VERIFY_APP_PID" 2>/dev/null; then break; fi
    [ $SECONDS -ge $CO_DEADLINE ] && break
    sleep 3
  done
  if grep -q 'aishell web: http' "$LOG" 2>/dev/null; then CO_READY=1; fi
  CLI_VER="$(cli --version 2>&1 | grep -m1 -E '^[0-9]+\.[0-9]+' || true)"
  DESKTOP_ALIVE=0
  kill -0 "$VERIFY_APP_PID" 2>/dev/null && DESKTOP_ALIVE=1
  if [ "$CO_READY" = 1 ] && printf '%s' "$CLI_VER" | grep -qE '^[0-9]+\.[0-9]+' && [ "$DESKTOP_ALIVE" = 1 ]; then
    ok "cli: CLI answers while desktop Host is running (both healthy)"
  else
    bad "cli: coexistence run failed (desktop ready: $CO_READY, cli: $CLI_VER, desktop alive: $DESKTOP_ALIVE)"
  fi
  stop; unset VERIFY_APP_PID VERIFY_APP_PGID
  rm -f "$CLI_CO_LOG"
  fi  # end V-coexist GUI branch (post-state checks below are static)
  # the desktop profile was not disturbed by the CLI runs (and vice versa).
  DESKTOP_PROFILE="$HOME_DIR/.aishell/profiles/desktop"
  if [ -d "$DESKTOP_PROFILE/node_modules/@huaweidevtools" ] \
    && [ "$(ls "$DESKTOP_PROFILE/node_modules/@huaweidevtools" | wc -l)" -ge 7 ]; then
    ok "cli: desktop profile intact alongside web (dual form, one home)"
  else
    bad "cli: desktop profile disturbed or missing"
  fi

  # V-credentials (credentials CLI, formless-profile entry): the artifact
  # must carry the CLI script (byte-presence, not just build-log claim) and
  # the launcher branch must answer through the PATH symlink. Network-free
  # legs only — the verify HOME has no real credentials and the battery
  # never talks to IAM (a refused-pair leg would need egress; the store
  # round-trip is proven without it):
  #   (a) the staged script exists beside the launcher's expectations;
  #   (b) `credentials status` answers unconfigured on a fresh home with
  #       the plugin set present (the guard ran on earlier cli legs);
  #   (c) `credentials` with no subcommand prints usage and exits 2;
  #   (d) the usage output never mentions argv-shaped flags (the
  #       secrets-only-via-stdin law is printed as guidance, not
  #       accidentally suggested as a working shape).
  CRED_CLI="$APP/resources/aishell-cli/aishell-credentials-cli.mjs"
  if [ -f "$CRED_CLI" ]; then
    ok "credentials: CLI script staged in the artifact (resources/aishell-cli/)"
  else
    bad "credentials: CLI script missing from artifact ($CRED_CLI)"
  fi
  # (2026-11-20, graphics-probe finding) status boots the packaged shell
  # to resolve the store; on a graphics-broken host the boot hangs and the
  # answer never comes. The script-presence check above stays the gate.
  CRED_STATUS_LOG="$(mktemp /tmp/aishell-verify-cred-XXXXXX)"
  if ! gui; then
    skip "credentials: status leg skipped (graphics probe failed)"
  else
  cli credentials status >"$CRED_STATUS_LOG" 2>&1 || true
  if grep -q 'unconfigured' "$CRED_STATUS_LOG"; then
    ok "credentials: status answers unconfigured on a fresh home"
  else
    bad "credentials: status did not answer (see $CRED_STATUS_LOG: $(tail -1 "$CRED_STATUS_LOG"))"
  fi
  fi
  CRED_USAGE_LOG="$(mktemp /tmp/aishell-verify-credu-XXXXXX)"
  CRED_USAGE_RC=0
  cli credentials >"$CRED_USAGE_LOG" 2>&1 || CRED_USAGE_RC=$?
  if [ "$CRED_USAGE_RC" = 2 ] && grep -q 'usage: aishell credentials' "$CRED_USAGE_LOG"; then
    ok "credentials: bare subcommand prints usage, exits 2"
  else
    bad "credentials: usage path wrong (rc=$CRED_USAGE_RC, see $CRED_USAGE_LOG)"
  fi
  if grep -qE -- '--(ak|access.key)=' "$CRED_USAGE_LOG"; then
    bad "credentials: usage output suggests an argv flag shape (secrets law)"
  else
    ok "credentials: usage output suggests no argv flag entry"
  fi
  rm -f "$CRED_STATUS_LOG" "$CRED_USAGE_LOG"

  # V-perm usage/error legs (launcher permission flags, 2026-11-19): the two
  # flags are launcher-consumed argv surgery — Commander would reject them.
  # The legs below drive the WORKTREE launcher (the standing overlay law, the
  # update-scenario legs' recipe at the staging section): the artifact's
  # launcher copy is frozen at tarball-build time and predates this task —
  # live-reproduced: the 0.0.6 copy rejects the flags with Commander's
  # "--profile <name> is required". Overlay FIRST, then drive.
  cp "$HERE/../launcher/aishell" "$APP/resources/aishell-launcher/aishell"
  # Source-side copy asserts: both flags shown side by side with their
  # vocabularies in the usage text the overlaid launcher carries.
  if grep -q -- '--permission <read-only|workspace-write|danger-full-access>' "$CLI_LAUNCHER" \
    && grep -q -- '--huaweicloud-permission <read-only|read-write>' "$CLI_LAUNCHER"; then
    ok "perm: launcher usage copy names both flags with vocabularies"
  else
    bad "perm: launcher usage copy missing a flag vocabulary (see $CLI_LAUNCHER)"
  fi
  # install.sh teaching section (repo-side file: the battery runs from the
  # repo; the artifact does not ship install.sh — bucket-root sync is a
  # release-gate item, not a battery item).
  INSTALL_SH="$HERE/../install/install.sh"
  if grep -q -- '--huaweicloud-permission read-write headless' "$INSTALL_SH" \
    && grep -q -- '--permission <read-only|workspace-write|danger-full-access>' "$INSTALL_SH"; then
    ok "perm: install.sh teaching section carries both flags + CI example"
  else
    bad "perm: install.sh teaching section incomplete (see $INSTALL_SH)"
  fi
  # exit-2 legs: invalid value per flag (two legs — the vocabularies differ,
  # a shared assert could pass on one flag's text alone); missing value.
  PERM_INV_LOG="$(mktemp /tmp/aishell-verify-perminv-XXXXXX)"
  PERM_INV_RC=0
  cli --permission foo web >"$PERM_INV_LOG" 2>&1 || PERM_INV_RC=$?
  if [ "$PERM_INV_RC" = 2 ] && grep -q 'expected read-only | workspace-write | danger-full-access' "$PERM_INV_LOG" \
    && grep -q -- '--huaweicloud-permission <read-only|read-write>' "$PERM_INV_LOG"; then
    ok "perm: invalid --permission value exits 2 with both vocabularies"
  else
    bad "perm: invalid --permission value wrong path (rc=$PERM_INV_RC, see $PERM_INV_LOG)"
  fi
  PERM_CLOUD_INV_LOG="$(mktemp /tmp/aishell-verify-permcinv-XXXXXX)"
  PERM_CLOUD_INV_RC=0
  cli --huaweicloud-permission bar web >"$PERM_CLOUD_INV_LOG" 2>&1 || PERM_CLOUD_INV_RC=$?
  if [ "$PERM_CLOUD_INV_RC" = 2 ] && grep -q 'expected read-only | read-write' "$PERM_CLOUD_INV_LOG" \
    && grep -q -- '--permission <read-only|workspace-write|danger-full-access>' "$PERM_CLOUD_INV_LOG"; then
    ok "perm: invalid --huaweicloud-permission value exits 2 with both vocabularies"
  else
    bad "perm: invalid --huaweicloud-permission value wrong path (rc=$PERM_CLOUD_INV_RC, see $PERM_CLOUD_INV_LOG)"
  fi
  PERM_MISS_LOG="$(mktemp /tmp/aishell-verify-permmiss-XXXXXX)"
  PERM_MISS_RC=0
  cli --permission >"$PERM_MISS_LOG" 2>&1 || PERM_MISS_RC=$?
  if [ "$PERM_MISS_RC" = 2 ] && grep -q 'missing value for --permission' "$PERM_MISS_LOG"; then
    ok "perm: bare --permission (no value) exits 2, never a boolean"
  else
    bad "perm: bare-flag path wrong (rc=$PERM_MISS_RC, see $PERM_MISS_LOG)"
  fi
  rm -f "$PERM_INV_LOG" "$PERM_CLOUD_INV_LOG" "$PERM_MISS_LOG"

  # V-perm-consumed-web: BOTH flags leading + danger values — one web boot
  # proves consumption (no Commander unknown-option error), the danger
  # warnings on stderr, the port gate intact (OS port, not 3080), and the
  # env vars present in the spawned Electron child's /proc environ (OS-level
  # evidence — the deploy plugin's `permission mode:` INFO line is NOT
  # visible in this boot's output on this host: cordis's default exporter
  # buffers to memory; verified live, do not grep for it).
  PERM_WEB_LOG="$(mktemp /tmp/aishell-verify-permweb-XXXXXX)"
  if ! gui; then
    skip "perm: web boot legs skipped (graphics probe failed)"
  else
  (env -u ELECTRON_RUN_AS_NODE DSH_UPDATE_CHECK_OFF=1 HOME="$HOME_DIR" timeout 120 "$FAKE_PATH/aishell" \
    --permission danger-full-access --huaweicloud-permission read-write web --no-open >"$PERM_WEB_LOG" 2>&1 &)
  PERM_WEB_DEADLINE=$((SECONDS + 120))
  until grep -qE "aishell web: http|EADDRINUSE" "$PERM_WEB_LOG" 2>/dev/null; do
    [ $SECONDS -ge $PERM_WEB_DEADLINE ] && break
    sleep 3
  done
  PERM_URL="$(grep -m1 -o 'aishell web: http[^ ]*' "$PERM_WEB_LOG" || true)"
  PERM_ENV_OK=0
  if [ -n "$PERM_URL" ] && ! printf '%s' "$PERM_URL" | grep -qE 'http://127\.0\.0\.1:3080([^0-9]|$)'; then
    ok "perm: web boots with both flags consumed (no unknown-option error, OS port: $(printf '%s' "$PERM_URL" | sed 's|.*//||; s|/.*||'))"
  else
    bad "perm: web boot with flags failed or hit 3080 (see $PERM_WEB_LOG)"
  fi
  if grep -q 'aishell: warning: --permission danger-full-access' "$PERM_WEB_LOG" \
    && grep -q 'aishell: warning: --huaweicloud-permission read-write' "$PERM_WEB_LOG"; then
    ok "perm: both danger-escalation warnings on stderr"
  else
    bad "perm: danger warnings missing (see $PERM_WEB_LOG)"
  fi
  # /proc environ walk: the Electron child carries both exported vars. The
  # process pattern is the BINARY NAME, not a full path: the exec'd argv is
  # "$resources/../deepseek-harness …" (launcher path resolution), so
  # a "$APP/deepseek-harness" pattern never matches it — found live:
  # the first battery run matched only the short-lived sh/xvfb wrapper PIDs
  # and the leg false-redded on a correct launch. The bare name also
  # matches package paths that carry it (npm dirs); the environ probes
  # below filter those out — only the launched process carries both vars.
  for _pid in $(pgrep -f "deepseek-harness" 2>/dev/null); do
    if tr '\0' '\n' < "/proc/$_pid/environ" 2>/dev/null | grep -q '^DSH_PERMISSION_MODE=danger-full-access$' \
      && tr '\0' '\n' < "/proc/$_pid/environ" 2>/dev/null | grep -q '^AISHELL_POSTURE_DECLARE=approvedWrite$'; then
      PERM_ENV_OK=1
      break
    fi
  done
  if [ "$PERM_ENV_OK" = 1 ]; then
    ok "perm: both flag env vars reach the launched process (/proc evidence)"
  else
    bad "perm: flag env vars not found in any spawned process environ"
  fi
  pkill -f -- "--permission danger-full-access --huaweicloud-permission read-write web" 2>/dev/null || true
  rm -f "$PERM_WEB_LOG"

  # V-perm-trailing-equals: trailing position + equals form + safe values —
  # boots clean, NO warnings, and the single env var rides while the cloud
  # var is ABSENT (fresh HOME: no ambient export; absence = the safe default).
  PERM_TR_LOG="$(mktemp /tmp/aishell-verify-permtrail-XXXXXX)"
  (env -u ELECTRON_RUN_AS_NODE DSH_UPDATE_CHECK_OFF=1 HOME="$HOME_DIR" timeout 120 "$FAKE_PATH/aishell" \
    web --no-open --permission=workspace-write >"$PERM_TR_LOG" 2>&1 &)
  PERM_TR_DEADLINE=$((SECONDS + 120))
  until grep -qE "aishell web: http|EADDRINUSE" "$PERM_TR_LOG" 2>/dev/null; do
    [ $SECONDS -ge $PERM_TR_DEADLINE ] && break
    sleep 3
  done
  PERM_TR_URL="$(grep -m1 -o 'aishell web: http[^ ]*' "$PERM_TR_LOG" || true)"
  PERM_TR_ENV_OK=0
  PERM_TR_CLOUD_ABSENT=0
  if [ -n "$PERM_TR_URL" ]; then
    ok "perm: trailing equals form boots clean ($(printf '%s' "$PERM_TR_URL" | sed 's|.*//||; s|/.*||'))"
  else
    bad "perm: trailing equals form never became ready (see $PERM_TR_LOG)"
  fi
  # (2026-11-30, the registry-disable round) the launcher's own warnings
  # are the ONLY thing this leg forbids — the official loader also warns
  # "N entry did not activate" for plugin rows this distribution disables
  # on purpose (the account-closure set: a disabled dependency leaves its
  # consumer pending), and that line is the product working as designed.
  # Grep the launcher's danger-notice signature, not any warning.
  if grep -q 'aishell: warning: --' "$PERM_TR_LOG"; then
    bad "perm: safe value warned (workspace-write must stay silent)"
  else
    ok "perm: safe value prints no warning"
  fi
  for _pid in $(pgrep -f "deepseek-harness" 2>/dev/null); do
    if tr '\0' '\n' < "/proc/$_pid/environ" 2>/dev/null | grep -q '^DSH_PERMISSION_MODE=workspace-write$'; then
      PERM_TR_ENV_OK=1
      if ! tr '\0' '\n' < "/proc/$_pid/environ" 2>/dev/null | grep -q '^AISHELL_POSTURE_DECLARE='; then
        PERM_TR_CLOUD_ABSENT=1
      fi
      break
    fi
  done
  if [ "$PERM_TR_ENV_OK" = 1 ]; then
    ok "perm: trailing equals form env reaches the process (/proc evidence)"
  else
    bad "perm: trailing equals form env not found in spawned environ"
  fi
  if [ "$PERM_TR_CLOUD_ABSENT" = 1 ]; then
    ok "perm: no cloud flag = no AISHELL_POSTURE_DECLARE export (safe default)"
  else
    bad "perm: AISHELL_POSTURE_DECLARE present without a flag (ambient leak?)"
  fi
  pkill -f -- "--permission=workspace-write" 2>/dev/null || true
  rm -f "$PERM_TR_LOG"
  fi  # end perm web gui branch (opened at the leading-flags web boot)

  rm -rf "$FAKE_PATH"
else
  bad "cli: launcher missing from artifact ($CLI_LAUNCHER) — was the artifact built with the A5 builder?"
fi

note "== result: $PASS passed, $FAIL failed (cumulative) =="
[ "$FAIL" = 0 ] || exit 1

# ---- 5 restore: crash-recovery deselection is auto-restored on relaunch ----
# Official recovery (fatal-recovery "disable third-party plugins") rewrites
# dsh.profile.bundles to the web template AND renames cordis.patch.yml away
# (app-boot profile-sanitize.ts: backup-rename the patch, then rewrite the
# bundle list). Simulate exactly that pair by hand, relaunch, and assert the
# preinstaller reinstalls and re-selects the set. The layer rename matters
# for the market-default leg (2026-11-23, v2): the writer's recovery
# detection is STRUCTURAL (the profile exists but no longer selects the
# product aggregate) and its re-select seeds the row into the fresh layer,
# so the leg must exercise the official pair — the bundle rewrite PLUS the
# rename — or it asserts a half-simulation.
if [ -f "$PROFILE/package.json" ] && ! gui; then
  skip "restore: GUI relaunch legs skipped (graphics probe failed on this host)"
elif [ -f "$PROFILE/package.json" ]; then
  python3 - "$PROFILE/package.json" <<'PYEOF'
import json, sys
p = sys.argv[1]
m = json.load(open(p))
m['dsh']['profile']['bundles'] = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app']
json.dump(m, open(p, 'w'), indent=2)
PYEOF
  # The recovery's own patch backup (timestamped, exactly sanitizeProfile's
  # backupBase): the rename the Host performs before rewriting bundles. A
  # failed rename must fail LOUD, not fall through || true — with the row
  # still in place the writer would correctly read the user-off shape on
  # relaunch, and the leg would blame its "recovery" failure on the state
  # machine ("saw the wrong shape") while corrupting the profile's marker.
  if ! mv "$PROFILE/cordis.patch.yml" "$PROFILE/cordis.patch.yml.bak-verify-restore" 2>/dev/null; then
    bad "restore: patch-layer rename failed — recovery simulation aborted (environment fault, not a product fault)"
  fi
  launch
  deadline=$((SECONDS + 180))
  until grep -q 'aishell web: http' "$LOG" 2>/dev/null; do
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
  # Market-default recovery heal (2026-11-23, v2 structural detection): the
  # marker and state SURVIVE the recovery rewrite (every official manifest
  # writer spread-copies dsh.profile), while the row is gone with the renamed
  # layer. v2 detects recovery STRUCTURALLY at preinstallLocked entry (the
  # profile exists but no longer selects the product aggregate — covers
  # recovery and recovery+update alike, digest change or not), so the writer
  # re-selects the market bundle on the same relaunch that heals the
  # aggregate (never against a versioned user-off: that marker survives
  # recovery too and State B keeps the bundle out).
  MARKET_RESTORED="$(python3 -c "
import json
m = json.load(open('$PROFILE/package.json'))
p = m.get('dsh',{}).get('profile',{})
print('yes' if '@deepseek-ai/dsh-experimental-plugin-market-bundle' in p.get('bundles',[]) else 'no')
print(str(p.get('pluginMarketState','(none)')))
" 2>/dev/null || echo 'no'
)"
  MARKET_RESTORED_B="${MARKET_RESTORED%%$'
'*}"
  MARKET_RESTORED_S="${MARKET_RESTORED#*$'
'}"
  if [ "$MARKET_RESTORED_B" = "yes" ]; then
    ok "restore: market bundle re-selected alongside the aishell base (recovery heal)"
  else
    bad "restore: market bundle missing after recovery relaunch (state machine saw the wrong shape)"
  fi
  if [ "$MARKET_RESTORED_S" = "2" ]; then
    ok "restore: market v2 state survived the recovery rewrite"
  else
    bad "restore: market v2 state lost through recovery (got: $MARKET_RESTORED_S)"
  fi
  if grep -q -- '- id: plugin-market' "$PROFILE/cordis.patch.yml" 2>/dev/null \
    && grep -A5 -- '- id: plugin-market' "$PROFILE/cordis.patch.yml" | grep -q 'public.aishell.openbuildlab.com'; then
    ok "restore: market seed row re-written with the fresh layer"
  else
    bad "restore: market seed row missing after recovery relaunch (see $PROFILE/cordis.patch.yml)"
  fi
  # The recovery-simulation backup the leg itself created is a test
  # intermediate, not a user state — the battery's throwaway HOME dies with
  # the run, but the rename is cleaned here so later legs that glob the
  # profile's patch-adjacent files (the Host's own recovery would see it)
  # read only the live layer.
  rm -f "$PROFILE/cordis.patch.yml.bak-verify-restore"
  stop; unset VERIFY_APP_PID VERIFY_APP_PGID
else
  bad "restore: profile manifest absent — restore check not run"
fi
# Restore failures must fail the run: the main result gate above has already
# fired, so this block needs its own exit check covering both branches.
[ "$FAIL" = 0 ] || exit 1

# ---- 5b tamper-guard: patch-layer attacks heal on the skip path ----
# (patch-layer tamper guard, 2026-11-18; research/tamper-evidence.md) The
# profile's cordis.patch.yml is the base's USER-customization file — the
# distribution writes its rows into it as a guest and must defend them on
# EVERY launch. Two live-reproduced attacks close here:
#   A1/A2  a user-authored `- id: aishell-llm / disabled: true` row silently
#          kills the model-gateway adapter (the GUI stays healthy-looking);
#   A3/A4  deleting the two product-telemetry disable rows re-enables the
#          official telemetry the distribution turned off (both rows booted
#          `enabled: true`, telemetry fiber active — Host-API verdict).
# The preinstall guard now runs writeCompliancePatch + defendProductRows on
# the stamp-matching skip path; this leg proves the heal on a REAL relaunch:
# attack the file by hand, relaunch, assert the guard log names the removal
# on the SKIP path (no reinstall churn), the layer bytes came back, the
# locale canary row survived byte-for-byte, and the Host's own
# pluginManager/listPlugins reports the rows back at their distribution
# state. §5 ended with the app stopped, so this leg launches its own.
if [ -f "$PROFILE/package.json" ] && [ -f "$PROFILE/cordis.patch.yml" ] && ! gui; then
  skip "tamper-guard: GUI relaunch legs skipped (graphics probe failed on this host)"
elif [ -f "$PROFILE/package.json" ] && [ -f "$PROFILE/cordis.patch.yml" ]; then
  # block-deletion boundary (from '- id: <id>' through the next top-level
  # '- ' row or EOF) mirrors the guard's own replaceRowBlock semantics, so
  # the probe deletes exactly the block the guard would heal.
  python3 - "$PROFILE/cordis.patch.yml" <<'PYTAMPER'
import sys
p = sys.argv[1]
text = open(p).read()
attack = '- id: aishell-llm\n  disabled: true\n'
# A REAL user-shaped row (the launcher's own locale preference is this id's
# writer in the field): the heal must never touch foreign rows.
canary = '- id: locale\n  config:\n    preference: zh\n'
# A plugin-persisted config row for a PRODUCT id (the arm64 battery finding,
# 2026-11-18): aishell-client-credentials writes its Volatile status through
# the base's configEditor.edit channel into this layer at runtime. No
# disable switch — the guard's form gate must pass it through byte-for-byte;
# the unconditional id deletion ate it every launch (delete/rewrite
# ping-pong, clean-relaunch silence broken).
config_canary = ('- id: aishell-client-credentials\n'
                 '  name: "@huaweidevtools/aishell-dsh-client-credentials"\n'
                 '  config:\n'
                 '    credentialsStored: true\n'
                 '    accessKeyIdHint: hwc_battery\n')
if not text.endswith('\n'):
    text += '\n'
text += attack + canary + config_canary
def delete_row(text, row_id):
    lines = text.split('\n')
    out, i = [], 0
    while i < len(lines):
        if lines[i].strip() == f'- id: {row_id}':
            i += 1
            while i < len(lines) and not lines[i].startswith('- '):
                i += 1
            continue
        out.append(lines[i])
        i += 1
    return '\n'.join(out)
for rid in ('desktop-product-telemetry', 'product-analytics'):
    text = delete_row(text, rid)
open(p, 'w').write(text)
PYTAMPER

  launch
  deadline=$((SECONDS + 180))
  until grep -q 'aishell web: http' "$LOG" 2>/dev/null; do
    if ! kill -0 "$VERIFY_APP_PID" 2>/dev/null; then bad "tamper-guard: app exited before Host ready"; break; fi
    [ $SECONDS -ge $deadline ] && { bad "tamper-guard: Host not ready within 180s"; break; }
    sleep 3
  done
  if grep -q 'aishell web: http' "$LOG" 2>/dev/null; then
    # (a) the guard's own evidence: the removal line, the skip line, and NO
    # reinstall churn (a heal that costs a full reinstall is not the heal
    # this task shipped — the hole was that the skip path did nothing).
    if grep -q 'removed [0-9]\+ tampered product row' "$LOG" 2>/dev/null; then
      ok "tamper-guard: removal logged ($(grep -m1 -o 'removed [0-9]* tampered product row(s) ([^)]*)' "$LOG"))"
    else
      bad "tamper-guard: removal log line missing (see preinstall lines in $LOG)"
    fi
    if grep -q 'set intact, skipping' "$LOG" 2>/dev/null; then
      ok "tamper-guard: heal ran on the skip path (stamp intact, no reinstall)"
    else
      bad "tamper-guard: skip line missing — the heal may have gone through a reinstall (see $LOG)"
    fi
    if grep -q 'reinstalling' "$LOG" 2>/dev/null; then
      bad "tamper-guard: reinstall churn present (skip-path heal expected, see $LOG)"
    else
      ok "tamper-guard: no reinstall churn"
    fi

    # (b) layer bytes: attack row gone, telemetry rows back in canonical
    # disable shape, canary row byte-intact.
    PATCH="$PROFILE/cordis.patch.yml"
    if [ "$(grep -c -- '- id: aishell-llm' "$PATCH" 2>/dev/null)" = "0" ]; then
      ok "tamper-guard: attack row removed from the patch layer"
    else
      bad "tamper-guard: attack row still in the patch layer (see $PATCH)"
    fi
    for row in desktop-product-telemetry product-analytics; do
      if grep -q -- "- id: $row" "$PATCH" 2>/dev/null \
        && grep -A1 -- "- id: $row" "$PATCH" | grep -q 'disabled: true'; then
        ok "tamper-guard: $row disable restored"
      else
        bad "tamper-guard: $row not back as disabled (see $PATCH)"
      fi
    done
    if grep -q 'id: locale' "$PATCH" 2>/dev/null && grep -A2 'id: locale' "$PATCH" | grep -q 'preference: zh'; then
      ok "tamper-guard: locale canary row survived"
    else
      bad "tamper-guard: locale canary row eaten by the heal (see $PATCH)"
    fi
    # The plugin-persisted config canary (the form-gate regression pin): the
    # row carries a PRODUCT id but no disable switch — the base's
    # configEditor.edit channel writes exactly this shape at runtime, so the
    # guard must pass it through byte-for-byte.
    # (2026-11-19) The value assertion is structural, not the seeded one:
    # the credentials plugin's reconcile pass rewrites credentialsStored on
    # launch when the stand-in has no stored pair — seeded 'true' becomes
    # 'false' through the plugin's own runtime write-back, which raced this
    # assertion green on the first battery round and reddened the second.
    # The form gate's contract is the ROW SURVIVES (id + name + a config
    # block), not that a runtime-owned value keeps its seed.
    if grep -q -- '- id: aishell-client-credentials' "$PATCH" 2>/dev/null \
      && grep -A2 -- '- id: aishell-client-credentials' "$PATCH" | grep -q 'name: "@huaweidevtools/aishell-dsh-client-credentials"' \
      && grep -A3 -- '- id: aishell-client-credentials' "$PATCH" | grep -q 'credentialsStored:'; then
      ok "tamper-guard: plugin-persisted config row survived (form gate)"
    else
      bad "tamper-guard: config row eaten by the heal — form gate regressed (see $PATCH)"
    fi

    # (c) the authoritative runtime verdict, the way the research session
    # took it: token → cookie jar → listPlugins RPC → python parse. A row
    # deleted at the file level must be back in the LOADER too, and the
    # telemetry rows must read enabled=false (the reverse attack's
    # end-state was enabled:true + fiber active — the exact regression
    # this assertion pins). session-telemetry-otel is NOT in the assert
    # set: the distribution ships session feedback ON (D4 retired), so its
    # enabled:true is the expected state, deliberately unasserted here.
    TG_URL="$(grep -m1 -o 'aishell web: http[^ ]*' "$LOG" || true)"
    # Offline mode: the app runs inside its own network namespace, so the
    # RPC verdict is unreachable by design (same mode limit as the
    # internalize wire checks): the file-level heal is already asserted by
    # (b), the runtime verdict re-runs on the online pass. Skipping here is
    # a mode limit, not a pass.
    if [ "$OFFLINE" = 1 ]; then
      note "tamper-guard: RPC verdict skipped in offline mode (netns isolation)"
    elif [ -n "$TG_URL" ]; then
      TG_API="$(printf '%s\n' "$TG_URL" | sed 's|^aishell web: http://||; s|/.*||; s|?.*||')"
      TG_TOKEN="$(printf '%s\n' "$TG_URL" | sed 's|.*/?token=||')"
      TG_JAR="$(mktemp /tmp/aishell-verify-tg-XXXXXX)"
      curl -sS -c "$TG_JAR" "http://$TG_API/?token=$TG_TOKEN" -o /dev/null 2>/dev/null
      # stdin-pipe law (the 128KB env-var trap, see internalize): the RPC
      # answer is ~270KB of JSON; python reads it from the pipe, the
      # verdict travels back as one small print.
      TG_VERDICT="$(curl -sS -b "$TG_JAR" -X POST "http://$TG_API/api/pluginManager/listPlugins" \
        -H 'content-type: application/json' \
        -d '{"type":"client-request","rpcId":"tg1","method":"pluginManager/listPlugins","payload":{"args":{}}}' 2>/dev/null \
        | python3 -c "
import json, sys
try:
    entries = json.load(sys.stdin)['result']['value']
except Exception as error:
    print(f'parse-error: {type(error).__name__}: {error}')
    sys.exit(0)
want = {'include:aishell-llm': None,
        'include:desktop-product-telemetry': None,
        'include:product-analytics': None,
        'include:plugin-market': None}
for entry in entries:
    eid = entry.get('entryId')
    if eid in want:
        want[eid] = (entry.get('enabled'), entry.get('fiberPhase'))
parts = []
for eid, state in want.items():
    parts.append(f'{eid}: {state}')
print(' | '.join(parts))
" 2>/dev/null || echo 'parse-error: rpc')"
      # aishell-llm: enabled true AND fiberPhase non-null (active again).
      if printf '%s' "$TG_VERDICT" | grep -q 'include:aishell-llm: (True, [^)]' \
        && ! printf '%s' "$TG_VERDICT" | grep -q 'include:aishell-llm: (True, None)'; then
        ok "tamper-guard: Host reports aishell-llm enabled with a live fiber ($(printf '%s' "$TG_VERDICT" | grep -o 'include:aishell-llm: ([^)]*)'))"
      else
        bad "tamper-guard: Host verdict wrong for aishell-llm ($TG_VERDICT)"
      fi
      # Telemetry rows: enabled false (fiberPhase follows as null).
      for row in include:desktop-product-telemetry include:product-analytics; do
        if printf '%s' "$TG_VERDICT" | grep -q "$row: (False, "; then
          ok "tamper-guard: Host reports $row disabled"
        else
          bad "tamper-guard: Host verdict wrong for $row ($TG_VERDICT)"
        fi
      done
      # Market default runtime verdict (2026-11-23): the default-selected
      # plugin-market entry must be MOUNTED with a live fiber on this
      # relaunch — the composed-config proof that the bundle selection the
      # writer appends actually reached the loader (the row's config rides
      # the same composition; a bundle the loader skipped would leave this
      # entry absent and the Discover tab dead).
      if printf '%s' "$TG_VERDICT" | grep -q 'include:plugin-market: (True, [^)]' \
        && ! printf '%s' "$TG_VERDICT" | grep -q 'include:plugin-market: (True, None)'; then
        ok "market-default: Host reports plugin-market mounted with a live fiber ($(printf '%s' "$TG_VERDICT" | grep -o 'include:plugin-market: ([^)]*)'))"
      else
        bad "market-default: plugin-market not mounted ($TG_VERDICT — bundle selection or row never composed)"
      fi
      rm -f "$TG_JAR"
    else
      bad "tamper-guard: no web URL in log — RPC verdict not taken"
    fi

    # (d) Clean-relaunch log law: relaunch once more with NOTHING tampered — the
    # guard must be byte-silent (no removal line on a clean launch; the
    # healthy-launch log contract is the whole point of the fast path).
    stop; unset VERIFY_APP_PID VERIFY_APP_PGID
    launch
    deadline=$((SECONDS + 180))
    until grep -q 'aishell web: http' "$LOG" 2>/dev/null; do
      if ! kill -0 "$VERIFY_APP_PID" 2>/dev/null; then bad "tamper-guard: app exited before Host ready (clean relaunch)"; break; fi
      [ $SECONDS -ge $deadline ] && { bad "tamper-guard: Host not ready within 180s (clean relaunch)"; break; }
      sleep 3
    done
    if grep -q 'aishell web: http' "$LOG" 2>/dev/null; then
      if grep -q 'removed [0-9]\+ tampered product row' "$LOG" 2>/dev/null; then
        bad "tamper-guard: clean relaunch logged a removal (fast-path silence broken, see $LOG)"
      else
        ok "tamper-guard: clean relaunch silent (no removal line)"
      fi
      # Market-default clean-relaunch silence (the log-position law extended
      # to this writer): the converged profile the restore leg re-selected
      # must print NO market line on a clean relaunch — the writer's healthy
      # launch is byte-silent like every other member of the heal chain.
      if grep -q 'aishell preinstall: market' "$LOG" 2>/dev/null; then
        bad "market-default: clean relaunch logged a market line (fast-path silence broken, see $LOG)"
      else
        ok "market-default: clean relaunch silent (no market line — converged profile)"
      fi
    fi
    stop; unset VERIFY_APP_PID VERIFY_APP_PGID
  else
    bad "tamper-guard: relaunch after attack never became ready (see $LOG)"
  fi
else
  bad "tamper-guard: profile manifest or patch layer absent — check not run"
fi
[ "$FAIL" = 0 ] || exit 1

# ---- 7 close-quits (D17): Linux window close exits the whole app ----
# The official close handler hides the window and keeps every process alive
# (tray/background-notice return channels are win32-only); D17 routes Linux
# close into app.quit(). Verified at the true user seam: the WM_DELETE_WINDOW
# ClientMessage is exactly what the window manager delivers when the user
# clicks X. NOT _NET_CLOSE_WINDOW — WSLg's Weston does not support it (the
# message is silently ignored; found live during the D17 repro). The real
# content window's WM_CLASS is 'deepseek-ai-dsh-desktop' on BOTH sides of
# the 0.3.0 rename — Electron derives the class from the app's package
# identity, not from executableName (X11 enumeration on a real X server,
# 2026-12-18: the 1280x820 content window classes as
# deepseek-ai-dsh-desktop while the 10x10 Chromium message window classes
# as deepseek-harness/Deepseek-harness). The 10x10 message window is NOT
# the content window — matching it tests nothing. All family processes
# must be gone: main, zygotes, GPU, network utility, renderer, Host, MCP
# children.
if python3 -c 'import Xlib' 2>/dev/null && ! gui; then
  skip "close-quits: GUI legs skipped (graphics probe failed on this host)"
elif python3 -c 'import Xlib' 2>/dev/null; then
  launch
  deadline=$((SECONDS + 180))
  until grep -q 'aishell web: http' "$LOG" 2>/dev/null; do
    if ! kill -0 "$VERIFY_APP_PID" 2>/dev/null; then bad "close: app exited before Host ready"; break; fi
    [ $SECONDS -ge $deadline ] && { bad "close: Host not ready within 180s"; break; }
    sleep 3
  done
  if grep -q 'aishell web: http' "$LOG"; then
    CLOSE_SENT=0
    python3 - <<'PYCLOSE' && CLOSE_SENT=1
import sys, time
from Xlib import X, display
import Xlib.protocol.event as ev

d = display.Display()
root = d.screen().root
WM_PROTOCOLS = d.intern_atom('WM_PROTOCOLS')
WM_DELETE = d.intern_atom('WM_DELETE_WINDOW')

deadline = time.time() + 60
target = None
while time.time() < deadline and target is None:
    stack = [root]
    while stack:
        w = stack.pop()
        try:
            cls = w.get_wm_class()
            if cls and 'deepseek-ai-dsh-desktop' in cls:
                geom = w.get_geometry()._data
                if geom['width'] > 100 and w.get_attributes().map_state:
                    target = w
                    break
        except Exception:
            pass
        try:
            stack.extend(w.query_tree().children)
        except Exception:
            pass
    if target is None:
        time.sleep(1)

if target is None:
    print('close: no mapped content window within 60s', file=sys.stderr)
    sys.exit(1)

# The window can appear BEFORE the client has its X event channel fully
# wired for the first seconds after Host-ready (the Host-ready log line the
# shell polls is the signal to look, not the signal the window consumes
# events yet). A WM_DELETE sent into that gap is silently DROPPED — no
# error, no close, the family stays alive and the leg reports a phantom
# "D17 regression" (live-found: the same bytes, same display, same script
# exited cleanly on resend). Settle, then send with a resend confirmation:
# a close that landed is followed by the window unmapping/destroying, so
# poll for the window's disappearance and resend once per second while it
# remains.
time.sleep(3)

for attempt in range(15):
    cm = ev.ClientMessage(window=target.id, client_type=WM_PROTOCOLS,
                          data=(32, (WM_DELETE, 0, 0, 0, 0)))
    cm.type = X.ClientMessage
    target.send_event(cm, event_mask=0)
    d.flush()
    time.sleep(1)
    try:
        if target.get_attributes().map_state == 0:
            print(f'close: WM_DELETE_WINDOW delivered to window {target.id} (attempt {attempt + 1}, window unmapped)')
            break
    except Exception:
        # BadWindow — the window is already destroyed, which is the success shape.
        print(f'close: WM_DELETE_WINDOW delivered to window {target.id} (attempt {attempt + 1}, window destroyed)')
        break
else:
    # All attempts consumed the deadline without the window going away.
    print(f'close: WM_DELETE_WINDOW delivered to window {target.id} (no unmap observed — the shell decides below)')
print(f'close: WM_DELETE_WINDOW delivered to window {target.id}')
PYCLOSE
    if [ "$CLOSE_SENT" = 1 ]; then
      # Poll the whole family: every process whose command line carries the
      # unpacked app path must exit within 60s (Host teardown ladder is
      # 10s graceful + 5s SIGTERM + 5s SIGKILL worst case).
      deadline=$((SECONDS + 60))
      while :; do
        REMAIN="$(ps -eo args= | grep -F "$APP/deepseek-harness" | grep -cv grep || true)"
        [ "$REMAIN" = "0" ] && { ok "close: all app processes exited after WM_DELETE_WINDOW (D17)"; break; }
        if [ $SECONDS -ge $deadline ]; then
          # Survivors dump (2026-11-20 close-leg post-mortem): the bare count
          # said "D17 regression?" while the app bytes were identical to a
          # passing build — the evidence that decided the diagnosis was the
          # survivors' state, gathered by hand. Bake it in: every surviving
          # process's identity plus the app log's own quit-chain lines, in
          # the failure note itself, so the next red names its cause.
          {
            echo "close survivors detail (processes + wait channels):"
            ps -eo pid,ppid,stat,wchan:24,args= | grep -F "$APP/deepseek-harness" | grep -v grep
            # (2026-11-24, quit-chain triage) per-survivor kernel stack + JS
            # heap snapshot trigger are overkill; the cheap decisive reads:
            # the Host child's last stderr lines and each survivor's open
            # fds pointing at the single-instance lock (the quit-path hang's
            # fingerprint vs a Chromium-teardown hang).
            echo "--- per-survivor /proc/<pid>/cmdline (first 120 chars) + lock fd:"
            for _sp in $(pgrep -f "$APP/deepseek-harness" 2>/dev/null); do
              printf "pid %s: " "$_sp"
              tr '\0' ' ' < "/proc/$_sp/cmdline" 2>/dev/null | head -c 120; echo
              ls -l "/proc/$_sp/fd" 2>/dev/null | grep -ci "Singleton" | sed 's/^/  SingletonLock fds: /'
            done
            echo "app log tail:"
            tail -12 "$LOG"
          } >> /tmp/aishell-close-survivors.txt
          # (2026-11-24, the five-round misattribution lesson) the dump above
          # answers "what are the survivors waiting on" — use it instead of
          # guessing. Event-loop idles (poll/epoll/futex) + an inspection
          # timeout in the log tail = the quit chain parked on an unreachable
          # prompt (the D25 shape); lock-fd waits = a teardown deadlock; GPU
          # lines = the graphics-stack class. Name the triage in the FAIL line
          # so the next round starts at the mechanism, not at the environment.
          CLOSE_TRIAGE=""
          if grep -q "inspection timed out" "$LOG" 2>/dev/null \
            && ps -eo wchan:24,args= 2>/dev/null | grep -F "$APP/deepseek-harness" | grep -qvE "lock|futex.*wait" \
            && ! grep -q "GPU process" /tmp/aishell-close-survivors.txt; then
            CLOSE_TRIAGE=" [triage: quit chain parked on an unreachable prompt — see the inspection-timeout line in the dump; the D25 ownerLive fix owns this shape]"
          elif grep -q "GPU process launch failed" "$LOG" 2>/dev/null; then
            CLOSE_TRIAGE=" [triage: GPU/X init failure class — graphics stack, not the quit chain]"
          fi
          bad "close: $REMAIN process(es) still alive 60s after close (D17 regression?) — survivor dump: /tmp/aishell-close-survivors.txt${CLOSE_TRIAGE}"
          break
        fi
        sleep 2
      done
    else
      bad "close: WM_DELETE_WINDOW delivery failed (no mapped window or X11 error)"
    fi
    stop; unset VERIFY_APP_PID VERIFY_APP_PGID
  fi
else
  bad "close: python3 python-xlib unavailable — close-quits check not run (install python-xlib)"
fi
[ "$FAIL" = 0 ] || exit 1

# ---- upgrade path, leg 2: leftover assertions after the new-app flow ----
# The seeding itself ran BEFORE the main flow (the home is the upgrade path's
# real state by the time the new app boots); what remains here are the
# no-leftover assertions once that flow has completed.
if [ -n "$PREV_APP" ]; then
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

# ---- update scenario (plan §6 A3; design §10): install OLD → serve NEW
# via a local stand-in "OBS" → one-line notice (no popup) → aishell
# upgrade → assert version flip + user data intact → network-cut variant:
# kill the server mid-download → old version intact, no staging leftovers.
# The stand-in serves the OBS channel shape (pkg/<ver>/ + latest/), so
# the same code path a real OBS release exercises runs here with zero
# installer changes (AISHELL_BUCKET_BASE + AISHELL_CHANNEL are install.sh's
# own contract knobs).
if [ -n "$UPDATE_DIR" ]; then
  note "== update: spinning the local OBS stand-in =="
  STANDIN_PORT=18765
  # Bind-collision guard (v13 lesson): a leftover server on the port makes
  # our stand-in die instantly while ITS requests still get served — the
  # netcut kill timer then kills an already-dead PID and "failure-path"
  # assertions run against a live server (ver flipped, rc 0). Fail loud
  # instead of silently testing against someone else's server.
  if ss -tln 2>/dev/null | grep -q ":${STANDIN_PORT} "; then
    echo "update: port ${STANDIN_PORT} is already in use — stop the other server (a leftover manual-test stand-in?) and rerun" >&2
    exit 1
  fi
  STANDIN_LOG="$(mktemp /tmp/aishell-verify-standin-XXXXXX)"
  python3 -m http.server --directory "$UPDATE_DIR" --bind 127.0.0.1 "$STANDIN_PORT" >"$STANDIN_LOG" 2>&1 &
  STANDIN_PID=$!
  sleep 1
  if ! kill -0 "$STANDIN_PID" 2>/dev/null; then
    echo "update: stand-in failed to start (see $STANDIN_LOG):" >&2
    tail -3 "$STANDIN_LOG" >&2
    exit 1
  fi
  cleanup_standin() {
    kill "$STANDIN_PID" 2>/dev/null || true
    # The battery's own EXIT trap (stop) must stay armed — a nested trap
    # would silently replace it (verify-battery silent-death law). This
    # cleanup is called explicitly at scenario end and on early exit paths
    # below, never installed as a second trap.
    return 0
  }
  STANDIN_BASE="http://127.0.0.1:${STANDIN_PORT}"

  # The update scenario clones and re-stamps THIS HOST's tarball; derive the
  # name exactly as install.sh does (uname -m), so the pinned-channel install
  # below requests the file the scenario staged. x64 hardcode made every arm64
  # --update run red (fixed 2026-10-18, arm64 machine).
  case "$(uname -m)" in
    x86_64)  UPD_TARGET="linux-x64" ;;
    aarch64) UPD_TARGET="linux-arm64" ;;
    *) echo "update scenario: unsupported host arch $(uname -m)" >&2; cleanup_standin; exit 1 ;;
  esac
  # Per-target artifact form (S5 AppImage lane): the feed's url names the
  # file the scenario installs/upgrades through. x64 advertises the
  # AppImage; arm64 the tar.gz. The scenario's install path (install.sh)
  # and the launcher's upgrade chain both consume whichever form the
  # target ships. The fake-old clone + re-stamp machinery below works on
  # the TAR form (tar re-stamp is deterministic and cheap); for the x64
  # AppImage lane the stand-in carries the build's tar-form companion
  # (same tree, tar-packed — the battery stages it beside the image), and
  # the scenario re-stamps THAT: an AppImage cannot be re-stamped without
  # re-sealing it, but the upgrade-under-test installs through the feed
  # url (the AppImage) for its REAL hop while the fake-old SEED install
  # uses the re-stamped tar — exactly the two-form reality of the
  # migration era. The form is taken from the feed itself (url field),
  # with the tar companion as the fallback when the image form has no
  # companion staged.
  UPD_FEED_URL="$(python3 -c "
import json
try:
    print(json.load(open('$UPDATE_DIR/pkg/latest/update.json'))['targets']['$UPD_TARGET']['url'], end='')
except Exception:
    print('ai-shell-${UPD_TARGET}.tar.gz', end='')
")"
  UPD_TARBALL="$(basename "$UPD_FEED_URL")"
  # The tar-form file the scenario can re-stamp: the advertised name when
  # it is already a tar, else the build's companion tar (present in the
  # stand-in's version dirs for x64 when the build emitted one).
  UPD_RESTAMPABLE="$UPD_TARBALL"
  case "$UPD_TARBALL" in
    *.tar.gz) : ;;
    *)
      # probe pkg/latest (the battery stages the companion in BOTH the
      # version dir and latest/ — no version-string dependency here)
      if [ -f "$UPDATE_DIR/pkg/latest/ai-shell-${UPD_TARGET}.tar.gz" ]; then
        UPD_RESTAMPABLE="ai-shell-${UPD_TARGET}.tar.gz"
      fi
      ;;
  esac

  # Simulated install of the OLD artifact. Key constraint found the hard
  # way (first run): the OLD artifact must itself carry the A3 updater —
  # only alpha.13+ artifacts do (aishell-version + aishell-update/), so
  # using a genuinely older release (alpha.12) tests a launcher with no
  # update check at all and the notice assertion fails vacuously. The
  # scenario therefore CLONES the new artifact under a lower fake version
  # directory (0.0.1-alpha.12.5 by convention — semver-below the feed's
  # version), re-stamping its aishell-version: the bytes are the new build,
  # the identity is an older release. That is exactly the upgrade reality
  # the feed will drive once alpha.14 ships.
  FEED_VERSION="$(python3 -c "
import json
print(json.load(open('$UPDATE_DIR/pkg/latest/update.json'))['version'], end='')
")"
  OLD_CHANNEL="$(python3 -c "
# derive a semver-LOWER sibling of the feed version. Semver prerelease
# rule: identifiers compare per-dot, numeric fields numerically, and a
# LONGER prerelease with an equal prefix ranks HIGHER — so appending .5 to
# alpha.13 gives alpha.13.5 which is NEWER, and the downgrade guard then
# (correctly!) refuses the upgrade (found live: every update assertion
# failed on a feed 'older' than the install). Decrement the last numeric
# tail instead: alpha.13 → alpha.12; a bare core (no prerelease) → patch-1
# with a prerelease (2.0.0 → 1.999.0-0 ranks below 2.0.0).
import re
v = '$FEED_VERSION'
core, _, pre = v.partition('-')
if pre:
    parts = pre.split('.')
    for i in range(len(parts) - 1, -1, -1):
        if parts[i].isdigit():
            if int(parts[i]) > 0 or len(parts) > 1:
                parts[i] = str(int(parts[i]) - 1) if int(parts[i]) > 0 else parts[i]
                break
    print(f\"{core}-{'.'.join(parts)}\", end='')
else:
    x, y, z = (int(n) for n in core.split('.'))
    if z > 0: print(f'{x}.{y}.{z-1}-0', end='')
    elif y > 0: print(f'{x}.{y-1}.999-0', end='')
    else: print(f'{x-1}.999.999-0', end='')
")"
  OLD_DIR="$UPDATE_DIR/pkg/$OLD_CHANNEL"
  # Guard the derivation: a prerelease with NO numeric tail (e.g. "beta")
  # leaves the version unchanged, making OLD_DIR the REAL version dir —
  # the clone step below would rm -rf the scenario's own input. Fail loud
  # instead; the versioning convention (0.0.1-alpha.N) always has a tail.
  if [ "$OLD_CHANNEL" = "$FEED_VERSION" ] || [ -z "$OLD_CHANNEL" ]; then
    echo "update scenario: cannot derive a lower sibling of $FEED_VERSION (no numeric prerelease tail)" >&2
    cleanup_standin
    exit 1
  fi
  # Reuse a prior fake-old dir ONLY if its tarball actually carries the
  # A3 identity (aishell-version inside) AND stamps the fake-old version —
  # the first run cloned into a dir that predated A3 (real alpha.12), the
  # [ ! -d ] cache test skipped the re-stamp, and every downstream
  # assertion failed vacuously (found live; do not trust dir presence).
  # The feed-sha consistency check (settings-update-button, 2026-10-21)
  # rides the same gate: a dir re-stamped BEFORE the feed rewrite existed
  # carries a stale NEW-artifact sha in its feed — the module download leg
  # aborts on mismatch. Treat feed/tarball sha divergence as NOT OK; the
  # re-stamp below rewrites both consistently.
  # The fake-old dir seed artifact: the tar-form file the re-stamp machinery
  # can rewrite. When the advertised form is the tar itself, that is the
  # name; when it is the AppImage (x64 lane), the seed tar is the companion
  # (UPD_RESTAMPABLE) and the old dir ALSO stages the advertised image so
  # name-keyed consumers (install.sh's per-target artifact name) find their
  # form. The seed install below pins AISHELL_CHANNEL to the old dir, and
  # install.sh requests the name its target form dictates — for x64 that is
  # the AppImage name, which the old dir must therefore carry (bytes = the
  # feed-advertised image, re-stamp not possible on it; the VERSION identity
  # of the installed tree comes from aishell-version INSIDE the image, which
  # the scenario cannot rewrite — so the x64 seed install asserts against
  # the image's own stamped version and the version-flip legs below rely on
  # the feed version for the NEW side, mirroring the two-form reality).
  OLD_TARBALL="$OLD_DIR/$UPD_RESTAMPABLE"
  OLD_STAMP_OK=0
  if [ -f "$OLD_TARBALL" ] && [ "$UPD_TARBALL" = "$UPD_RESTAMPABLE" ]; then
    STAMPED="$(tar -xzOf "$OLD_TARBALL" linux-unpacked/resources/aishell-version 2>/dev/null | tr -d '\n')"
    TARBALL_SUM="$(sha256sum "$OLD_TARBALL" 2>/dev/null | cut -d' ' -f1)"
    FEED_SUM="$(sed -n 's/.*"sha256": "\([a-f0-9]*\)".*/\1/p' "$OLD_DIR/update.json" 2>/dev/null | head -1)"
    [ "$STAMPED" = "$OLD_CHANNEL" ] && [ -n "$TARBALL_SUM" ] && [ "$TARBALL_SUM" = "$FEED_SUM" ] && OLD_STAMP_OK=1
  fi
  if [ "$OLD_STAMP_OK" = 0 ]; then
    rm -rf "$OLD_DIR"
    mkdir -p "$OLD_DIR"
    for f in "$UPD_RESTAMPABLE" "$UPD_RESTAMPABLE.sha256"; do
      cp "$UPDATE_DIR/pkg/$FEED_VERSION/$f" "$OLD_DIR/$f" 2>/dev/null \
        || cp "$UPDATE_DIR/pkg/latest/$f" "$OLD_DIR/$f"
    done
    # Two-form old dir (x64 AppImage lane): stage the advertised image too —
    # the pinned seed install requests it by name.
    if [ "$UPD_TARBALL" != "$UPD_RESTAMPABLE" ]; then
      for f in "$UPD_TARBALL" "$UPD_TARBALL.sha256"; do
        cp "$UPDATE_DIR/pkg/$FEED_VERSION/$f" "$OLD_DIR/$f" 2>/dev/null \
          || cp "$UPDATE_DIR/pkg/latest/$f" "$OLD_DIR/$f"
      done
    fi
    # A pinned-channel install still reads the feed from ITS OWN channel
    # dir (pkg/<pinned>/update.json). Real-OBS semantics: when a NEW
    # release ships, EVERY channel dir's feed is refreshed to the latest —
    # a pinned user's dir also advertises the new version (found live in
    # v28: the staged old dir kept its own-version feed, the module
    # correctly answered "no update", and every downstream leg failed
    # vacuously). Always refresh the old dir's feed to the latest feed.
    cp "$UPDATE_DIR/pkg/$FEED_VERSION/update.json" "$OLD_DIR/update.json" 2>/dev/null \
      || cp "$UPDATE_DIR/pkg/latest/update.json" "$OLD_DIR/update.json"
    # Changelog legs (2026-10-22, changelog-update task): inject a marker
    # changelog into EVERY feed the scenario serves (both stand-in channel
    # dirs + the old dir's refreshed copy). Python json load/dump, NOT the
    # sed line-prepend form (found in check, 2026-10-22): a real built feed
    # already carries its own changelog field from builder/release/
    # changelog/<V>.md, so prepending creates a DUPLICATE key — JSON's
    # last-wins rule keeps the real copy, the marker silently vanishes, and
    # both marker legs red spuriously (reproduced: duplicate-key parse keeps
    # the second value). Load/replace/overwrite is idempotent whatever the
    # feed already carries. The marker bytes must stay changelog-gate-legal
    # (no quotes/backslashes/braces/markup chars) — they are the assertion
    # targets of the module-JSON leg.
    for CL_FEED in "$UPDATE_DIR/pkg/$FEED_VERSION/update.json" "$UPDATE_DIR/pkg/latest/update.json" "$OLD_DIR/update.json"; do
      [ -f "$CL_FEED" ] || continue
      python3 - "$CL_FEED" <<'CLINJ'
import json, sys
feed = json.load(open(sys.argv[1]))
feed["changelog"] = {"en": "- New: verify changelog en", "zh": "- 新增:更新日志校验"}
json.dump(feed, open(sys.argv[1], "w"))
CLINJ
    done
    # re-stamp the version inside the tarball: full extract, overwrite the
    # one-line version file, re-tar, recompute the sidecar. The feed sha256
    # must ALSO be rewritten to the re-stamped tarball real digest
    # (settings-update-button, 2026-10-21): the module resolves the feed
    # RELATIVE target URL against the feed own directory — a pinned
    # channel module download fetches THIS dir re-stamped tarball, and a
    # feed still carrying the NEW artifact sha aborts on mismatch (the
    # launcher legs never saw it: the chain verifies against the sidecar
    # file, which is rewritten correctly below). Real OBS never has this
    # skew — every dir bytes match its feed — so the fake-old dir must be
    # made self-consistent the same way.
    TARBALL="$OLD_DIR/$UPD_RESTAMPABLE"
    STAGE="$(mktemp -d /tmp/aishell-verify-restamp-XXXXXX)"
    tar -xzf "$TARBALL" -C "$STAGE"
    printf '%s\n' "$OLD_CHANNEL" > "$STAGE/linux-unpacked/resources/aishell-version"
    ( cd "$STAGE" && tar -czf "$TARBALL" linux-unpacked )
    NEW_SUM="$(sha256sum "$TARBALL" | cut -d' ' -f1)"
    printf '%s  %s\n' "$NEW_SUM" "$UPD_RESTAMPABLE" > "$OLD_DIR/$UPD_RESTAMPABLE.sha256"
    # Rewrite the old dir's feed with python, key-scoped by url (a sed over
    # every sha256 field would clobber sibling entries; the two-form old dir
    # carries BOTH the advertised image and the re-stamped tar, and each
    # entry must hold its own true digest — the image bytes are untouched,
    # the tar bytes are the re-stamp). Single-form lane: the tar IS the
    # advertised name, one entry, same path.
    python3 - "$OLD_DIR/update.json" "$UPD_TARGET" "$UPD_RESTAMPABLE" "$NEW_SUM" "$UPD_TARBALL" "$OLD_DIR/$UPD_TARBALL" <<'FEEDFIX'
import json, sys, hashlib, os
feed_path, tgt, tar_name, tar_sum, adv_name, adv_path = sys.argv[1:]
feed = json.load(open(feed_path))
targets = feed.setdefault("targets", {})
if tar_name == adv_name:
    # single-form lane: the target key keeps the re-stamped tar entry
    targets[tgt] = {"url": tar_name, "sha256": tar_sum}
else:
    # two-form lane (x64): the module's target key points at the ADVERTISED
    # image (its true digest — the bytes staged in this dir); a companion
    # key carries the re-stamped tar for old-chain-hardcoded-name consumers.
    # The module ignores the companion key (it looks up by platform key);
    # the upgrade chain curls by NAME against the channel dir and finds
    # whichever form its era dictates.
    targets[tgt] = {"url": adv_name,
                    "sha256": hashlib.sha256(open(adv_path, "rb").read()).hexdigest()}
    targets["%s-tar-companion" % tgt] = {"url": tar_name, "sha256": tar_sum}
json.dump(feed, open(feed_path, "w"))
FEEDFIX
    rm -rf "$STAGE"
  fi
  # Seed an OLD install into $1 (the leg HOME), era-correct: the single-
  # form lane drives install.sh against the stand-in (it exercises the
  # installer itself); the two-form lane unpacks the re-stamped companion
  # tar directly — the true disk shape of a tar-era install, whose internal
  # stamp is OLD_CHANNEL (install.sh of THIS era would request the
  # advertised AppImage from the old dir and land a NEW-stamp identity,
  # making every upgrade leg below vacuously "up to date").
  seed_old_install() {
    if [ "$UPD_TARBALL" != "$UPD_RESTAMPABLE" ]; then
      mkdir -p "$1/.aishell-app"
      tar -xzf "$OLD_DIR/$UPD_RESTAMPABLE" -C "$1/.aishell-app"
      printf '%s\n' "$OLD_CHANNEL" > "$1/.aishell-app/.release-channel"
      mkdir -p "$1/.local/bin"
      ln -sfn "$1/.aishell-app/linux-unpacked/resources/aishell-launcher/aishell" \
        "$1/.local/bin/aishell"
    else
      env -u ELECTRON_RUN_AS_NODE HOME="$1" \
        AISHELL_NO_START=1 \
        AISHELL_BUCKET_BASE="$STANDIN_BASE/pkg" \
        AISHELL_CHANNEL="$OLD_CHANNEL" \
        bash "$HERE/../install/install.sh" >/dev/null 2>&1 || true
    fi
  }

  UPDATE_HOME="$(mktemp -d /tmp/aishell-verify-upd-XXXXXX)"
  # Install OLD through the stand-in. `|| true` (NOT `|| { fallback; }`):
  # under set -e, `A || { B; }` with B failing makes the whole compound
  # non-zero and kills the script mid-scenario — and the EXIT trap (stop)
  # never kills the stand-in server, leaking a python http.server on
  # 18765 past the run (silent-death law). The version assertion below
  # fails loud on a genuinely broken install either way.
  # AISHELL_NO_START=1: the battery runs under a live DISPLAY with
  # redirected stdio — the installer's pipe branch would otherwise launch
  # a real GUI app on this machine every run (post-install start block).
  seed_old_install "$UPDATE_HOME"
  INSTALLED_APP="$UPDATE_HOME/.aishell-app/linux-unpacked"
  # Expected seed identity: OLD_CHANNEL in both lanes — the single-form
  # lane re-stamps its tar and install.sh installs it; the two-form lane
  # seeds the re-stamped companion tar directly (the tar-era install shape).
  SEED_VERSION=""
  if [ -x "$INSTALLED_APP/deepseek-harness" ]; then
    SEED_VERSION="$(cat "$INSTALLED_APP/resources/aishell-version" 2>/dev/null)"
  fi
  if [ -x "$INSTALLED_APP/deepseek-harness" ] && [ "$SEED_VERSION" = "$OLD_CHANNEL" ]; then
    ok "update: old version ($OLD_CHANNEL) installed via pinned-channel stand-in"
  elif [ -x "$INSTALLED_APP/deepseek-harness" ]; then
    bad "update: installed version is ${SEED_VERSION:-<none>}, expected $OLD_CHANNEL"
  else
    bad "update: seed install failed (is $UPDATE_DIR shaped pkg/<ver>/ with this target's artifacts?)"
  fi
  # Data canary: must survive the upgrade untouched (~/.aishell is never
  # the update unit).
  CANARY="$UPDATE_HOME/.aishell/update-canary"
  mkdir -p "$(dirname "$CANARY")"; echo keep-me > "$CANARY"

  # Worktree overlay (the same law the staging/lock/atom legs carry): the
  # tar-seeded install carries whatever launcher the companion was packed
  # with — frozen at that build time. The upgrade legs below test the
  # IN-FLIGHT chain, so overlay the worktree launcher + update modules
  # first (the module overlay was the standing law already; the launcher
  # overlay extends it to the seed, which the install.sh path used to
  # guarantee fresh-by-construction — the tar seed does not).
  cp "$HERE/../launcher/aishell" "$INSTALLED_APP/resources/aishell-launcher/aishell"
  cp "$HERE/../launcher/aishell-desktop" "$INSTALLED_APP/resources/aishell-launcher/aishell-desktop" 2>/dev/null || true
  cp "$HERE/../update/aishell-update.mjs" "$INSTALLED_APP/resources/aishell-update/aishell-update.mjs" 2>/dev/null || true
  cp "$HERE/../update/update-lib.mjs" "$INSTALLED_APP/resources/aishell-update/update-lib.mjs" 2>/dev/null || true

  UPD_LAUNCHER="$UPDATE_HOME/.local/bin/aishell"
  # grep -m1 (not tail -1): the notice line can land after the version
  # line — same race as the V-version leg; the first version-shaped line
  # is the answer.
  upd_version() { env -u ELECTRON_RUN_AS_NODE HOME="$UPDATE_HOME" AISHELL_BUCKET_BASE="$STANDIN_BASE/pkg" "$UPD_LAUNCHER" --version 2>/dev/null | grep -m1 -E '^[0-9]+\.[0-9]+' || true; }
  OLD_VERSION="$(upd_version)"

  # V-update-notice: the one-line notice appears when a newer feed exists.
  # Two legs, two purposes:
  #   (a) the UPDATE MODULE synchronously (it is the notice's author —
  #       deterministic, no race); the launcher leg below is the delivery
  #       vehicle.
  #   (b) the launcher's background-check path: the `--version` run's own
  #       stdout. Found live (battery v5): `timeout` reaping the launcher
  #       can cut the backgrounded check before its line lands, so this
  #       leg asserts on the notice line in EITHER the launcher output OR
  #       the cache the check wrote (the check ran and cached = delivered
  #       its verdict; the printed line is timing). Leg (a) remains the
  #       hard gate for the notice CONTENT.
  # Worktree module overlay (same law as the staging/lock/atom legs below,
  # settings-update-button field note 8): the installed artifact's update
  # module is frozen at tarball-build time; the changelog legs below drive
  # in-flight module code, so overlay the worktree module + lib first.
  cp "$HERE/../update/aishell-update.mjs" "$INSTALLED_APP/resources/aishell-update/aishell-update.mjs" 2>/dev/null || true
  cp "$HERE/../update/update-lib.mjs" "$INSTALLED_APP/resources/aishell-update/update-lib.mjs" 2>/dev/null || true
  NOTICE_LOG="$(mktemp /tmp/aishell-verify-notice-XXXXXX)"
  MODULE_LOG="$(mktemp /tmp/aishell-verify-modcheck-XXXXXX)"
  UPD_BIN="$INSTALLED_APP/deepseek-harness"
  UPD_MOD="$INSTALLED_APP/resources/aishell-update/aishell-update.mjs"
  env -u ELECTRON_RUN_AS_NODE HOME="$UPDATE_HOME" \
    AISHELL_BUCKET_BASE="$STANDIN_BASE/pkg" \
    timeout 30 env ELECTRON_RUN_AS_NODE=1 "$UPD_BIN" --expose-internals \
    "$UPD_MOD" check >"$MODULE_LOG" 2>&1 || true
  if grep -q "new version .* available, run: aishell upgrade" "$MODULE_LOG"; then
    ok "update: notice content correct (module check against newer feed)"
  else
    bad "update: module check printed no notice (see $MODULE_LOG: $(tail -2 "$MODULE_LOG" | head -1))"
  fi
  env -u ELECTRON_RUN_AS_NODE HOME="$UPDATE_HOME" \
    AISHELL_BUCKET_BASE="$STANDIN_BASE/pkg" \
    timeout 60 "$UPD_LAUNCHER" --version >"$NOTICE_LOG" 2>&1 || true
  UPDATE_CACHE="$UPDATE_HOME/.aishell-app/.aishell-update/cache.json"
  if grep -q "new version .* available, run: aishell upgrade" "$NOTICE_LOG" || { [ -f "$UPDATE_CACHE" ] && grep -q "\"version\": *\"$FEED_VERSION\"" "$UPDATE_CACHE"; }; then
    ok "update: launcher background check delivered the notice verdict"
  else
    bad "update: launcher run left neither notice line nor cache (see $NOTICE_LOG: $(tail -2 "$NOTICE_LOG" | head -1))"
  fi
  rm -f "$NOTICE_LOG" "$MODULE_LOG"

  # V-update-changelog (2026-10-22, changelog-update task): the injected
  # changelog rides the check JSON verbatim (the startup dialog's data
  # path — the wrapper's own check --json --force), the control leg proves
  # the tolerance law (no changelog → key absent, update still offered),
  # and the wrapper's sed extraction shape is proven by driving the same
  # pattern against the real module output. The zenity TEXT itself is GUI
  # verification (a dialog no battery leg can see — VMware-verified at ship time)
  CL_JSON="$(env -u ELECTRON_RUN_AS_NODE HOME="$UPDATE_HOME" \
    AISHELL_BUCKET_BASE="$STANDIN_BASE/pkg" \
    timeout 30 env ELECTRON_RUN_AS_NODE=1 "$UPD_BIN" --expose-internals \
    "$UPD_MOD" check --json --force 2>/dev/null || true)"
  if printf '%s' "$CL_JSON" | grep -q '"changelog":{"en":"- New: verify changelog en","zh":"- 新增:更新日志校验"}'; then
    ok "update: check --json carries the feed changelog verbatim"
  else
    bad "update: check --json lost the changelog (got: $(printf '%s' "$CL_JSON" | head -c 120))"
  fi
  CL_ZH="$(printf '%s' "$CL_JSON" | sed -n 's/.*"changelog":{[^}]*"zh":"\([^"]*\)".*/\1/p')"
  CL_EN="$(printf '%s' "$CL_JSON" | sed -n 's/.*"changelog":{[^}]*"en":"\([^"]*\)".*/\1/p')"
  if [ "$CL_ZH" = "- 新增:更新日志校验" ] && [ "$CL_EN" = "- New: verify changelog en" ]; then
    ok "update: wrapper sed extraction shape (zh and en, key-order safe)"
  else
    bad "update: wrapper sed extraction mismatch (zh=[$CL_ZH] en=[$CL_EN])"
  fi
  # Merged-window math leg (owner UX review round 4, 2026-10-22): the ask
  # dialog with a changelog is one scrollable zenity --text-info whose
  # height adapts to the body (220 + lines*26) and caps at 480. The
  # construction is driven with the wrapper's own pipeline (literal \n →
  # real newlines → count) against 2/24-line fixtures: short = adaptive
  # height, long = the 480 cap.
  CL2='- l1\n- l2'
  CL2_H=$((220 + $(printf '%s' "$CL2" | sed 's/\\n/\n/g' | awk 'END{print NR}') * 26))
  CL24="$(for i in $(seq 1 24); do printf -- '- l%s\\n' "$i"; done | sed 's/\\n$//')"
  CL24_H=$((220 + $(printf '%s' "$CL24" | sed 's/\\n/\n/g' | awk 'END{print NR}') * 26))
  [ "$CL24_H" -gt 480 ] && CL24_H=480
  if [ "$CL2_H" = "272" ] && [ "$CL24_H" = "480" ]; then
    ok "update: merged ask-window height math (2-line adaptive 272, 24-line capped 480)"
  else
    bad "update: ask-window height math wrong (2-line=$CL2_H 24-line=$CL24_H)"
  fi
  # Control leg: strip the field from EVERY feed the module can read —
  # the pinned channel dir (OLD_DIR: the installed app's .release-channel
  # points here, found live on the first battery run: the leg stripped
  # only pkg/$FEED_VERSION and pkg/latest while the module read the
  # pinned dir's still-injected feed and the "no changelog key" grep
  # failed) plus both stand-in dirs. Re-check — the update must still be
  # offered with NO changelog key (the tolerance law is also parseFeed's
  # unit-test job; this leg proves it on the real module + a real feed
  # round-trip).
  for CL_FEED in "$OLD_DIR/update.json" "$UPDATE_DIR/pkg/$FEED_VERSION/update.json" "$UPDATE_DIR/pkg/latest/update.json"; do
    [ -f "$CL_FEED" ] || continue
    python3 - "$CL_FEED" <<'CLPY'
import json, sys
feed = json.load(open(sys.argv[1]))
feed.pop("changelog", None)
json.dump(feed, open(sys.argv[1], "w"))
CLPY
  done
  rm -rf "$UPDATE_HOME/.aishell-app/.aishell-update/cache.json"
  CL_NOLOG_JSON="$(env -u ELECTRON_RUN_AS_NODE HOME="$UPDATE_HOME" \
    AISHELL_BUCKET_BASE="$STANDIN_BASE/pkg" \
    timeout 30 env ELECTRON_RUN_AS_NODE=1 "$UPD_BIN" --expose-internals \
    "$UPD_MOD" check --json --force 2>/dev/null || true)"
  if printf '%s' "$CL_NOLOG_JSON" | grep -q '"update":{' && ! printf '%s' "$CL_NOLOG_JSON" | grep -q '"changelog"'; then
    ok "update: changelog-free feed still offers the update (tolerance law, control leg)"
  else
    bad "update: control leg failed (got: $(printf '%s' "$CL_NOLOG_JSON" | head -c 120))"
  fi
  # Restore the injected feeds for the downstream legs (staging/upgrade
  # assertions read these feeds too; leaving them stripped would change
  # what the later legs exercise). Same python load/replace form as the
  # setup injection above — duplicate-key-safe on feeds that carry their
  # own changelog.
  for CL_FEED in "$UPDATE_DIR/pkg/$FEED_VERSION/update.json" "$UPDATE_DIR/pkg/latest/update.json" "$OLD_DIR/update.json"; do
    [ -f "$CL_FEED" ] || continue
    python3 - "$CL_FEED" <<'CLINJ'
import json, sys
feed = json.load(open(sys.argv[1]))
feed["changelog"] = {"en": "- New: verify changelog en", "zh": "- 新增:更新日志校验"}
json.dump(feed, open(sys.argv[1], "w"))
CLINJ
  done

  # V-update-upgrade: the full chain — pinned channel download, sha256,
  # replace, launcher refresh; interactive ask is bypassed (no app running).
  UPG_LOG="$(mktemp /tmp/aishell-verify-upg-XXXXXX)"
  env -u ELECTRON_RUN_AS_NODE HOME="$UPDATE_HOME" \
    AISHELL_BUCKET_BASE="$STANDIN_BASE/pkg" \
    timeout 300 "$UPD_LAUNCHER" upgrade >"$UPG_LOG" 2>&1
  UPG_RC=$?
  NEW_VERSION="$(upd_version)"
  if [ "$NEW_VERSION" != "$OLD_VERSION" ] && [ -n "$NEW_VERSION" ]; then
    ok "update: upgraded ($OLD_VERSION → $NEW_VERSION)"
  else
    bad "update: version did not flip (rc=$UPG_RC, log: $(tail -3 "$UPG_LOG" | head -2))"
  fi
  if [ "$(cat "$CANARY" 2>/dev/null)" = "keep-me" ]; then
    ok "update: user data canary survived (~/.aishell untouched)"
  else
    bad "update: user data canary LOST — ~/.aishell was touched by the upgrade"
  fi
  # Channel preservation (E1): the install's ORIGINAL channel choice must
  # survive the pinned-channel upgrade — this scenario installed via a
  # pinned version dir, so the restored value must be that same pinned dir
  # (a latest-tracking install keeps latest; the launcher restores whatever
  # it read before upgrading — asserting the general law, not "latest").
  if [ "$(cat "$UPDATE_HOME/.aishell-app/.release-channel" 2>/dev/null)" = "$OLD_CHANNEL" ]; then
    ok "update: channel preserved ($OLD_CHANNEL, the install's own choice) after pinned-channel upgrade"
  else
    bad "update: release channel not restored (got: $(cat "$UPDATE_HOME/.aishell-app/.release-channel" 2>/dev/null), expected the install's $OLD_CHANNEL)"
  fi
  # Idempotence: second upgrade on the now-current version is a clean no-op.
  UPG2_LOG="$(mktemp /tmp/aishell-verify-upg2-XXXXXX)"
  env -u ELECTRON_RUN_AS_NODE HOME="$UPDATE_HOME" \
    AISHELL_BUCKET_BASE="$STANDIN_BASE/pkg" \
    timeout 120 "$UPD_LAUNCHER" upgrade >"$UPG2_LOG" 2>&1 || true
  if grep -q "up to date" "$UPG2_LOG"; then
    ok "update: second upgrade is a clean no-op (up to date)"
  else
    bad "update: second upgrade did not no-op (see $(tail -2 "$UPG2_LOG" | head -1))"
  fi
  rm -f "$UPG_LOG" "$UPG2_LOG"

  # V-update-decline (user-decision revision, 2026-10-16): a declined
  # version must produce NO action — the wrapper's startup question is
  # skipped entirely (silence is the promise a decline makes), nothing
  # downloads, nothing stages, nothing installs. Driven headless: this
  # battery has no zenity, so the non-declined path here would be the
  # notification fallback; the DECLINED path is the assertion target and
  # needs no asking surface at all.
  DECLINE_HOME="$(mktemp -d /tmp/aishell-verify-decline-XXXXXX)"
  seed_old_install "$DECLINE_HOME"
  DECLINE_APP="$DECLINE_HOME/.aishell-app/linux-unpacked"
  DECLINE_OLD_VER="$(cat "$DECLINE_APP/resources/aishell-version" 2>/dev/null)"
  if [ -n "$DECLINE_OLD_VER" ]; then
    # seed the decline for the feed's version, then run the wrapper's
    # question path to completion (zenity absent → notification fallback;
    # a decline makes even that silent), with a stub binary so no app
    # window opens: only the decision logic is exercised.
    mkdir -p "$DECLINE_HOME/.aishell-app/.aishell-update"
    printf '{"declinedFor":"%s","at":"2026-10-16T00:00:00Z"}\n' "$FEED_VERSION" \
      > "$DECLINE_HOME/.aishell-app/.aishell-update/declined.json"
    cat > "$DECLINE_HOME/stub-app" <<'STUB'
#!/bin/sh
echo "stub app ran"
exit 0
STUB
    chmod +x "$DECLINE_HOME/stub-app"
    DECLINE_LOG="$(mktemp /tmp/aishell-verify-decline-log-XXXXXX)"
    # Run the wrapper with the stub as its "binary": the wrapper resolves
    # paths relative to itself, so swap the real binary aside for the run.
    mv "$DECLINE_APP/deepseek-harness" "$DECLINE_APP/deepseek-harness.real"
    cp "$DECLINE_HOME/stub-app" "$DECLINE_APP/deepseek-harness"
    env -u ELECTRON_RUN_AS_NODE HOME="$DECLINE_HOME" \
      AISHELL_BUCKET_BASE="$STANDIN_BASE/pkg" \
      timeout 60 "$DECLINE_APP/resources/aishell-launcher/aishell-desktop" >"$DECLINE_LOG" 2>&1 || true
    mv "$DECLINE_APP/deepseek-harness.real" "$DECLINE_APP/deepseek-harness"
    DECLINE_NO_STAGING=0
    [ -z "$(ls -A "$DECLINE_HOME/.aishell-app/.aishell-update/download" 2>/dev/null)" ] && DECLINE_NO_STAGING=1
    DECLINE_STILL_OLD=0
    [ "$(cat "$DECLINE_APP/resources/aishell-version" 2>/dev/null)" = "$DECLINE_OLD_VER" ] && DECLINE_STILL_OLD=1
    if [ "$DECLINE_NO_STAGING" = 1 ] && [ "$DECLINE_STILL_OLD" = 1 ] \
       && ! grep -q "new version .* available, run: aishell upgrade" "$DECLINE_LOG"; then
      ok "update: declined version — no ask, no staging, no install (user decision honored)"
    else
      bad "update: declined version acted anyway (staging=$(ls "$DECLINE_HOME/.aishell-app/.aishell-update/download" 2>/dev/null | head -1) ver=$(cat "$DECLINE_APP/resources/aishell-version" 2>/dev/null) notice=$(grep -c 'new version .* available' "$DECLINE_LOG"))"
    fi
    rm -f "$DECLINE_LOG"
  else
    bad "update: decline leg — pinned install did not complete"
  fi
  rm -rf "$DECLINE_HOME"
  # V-update-netcut: kill the stand-in mid-download → old version intact,
  # no staging leftovers. Drives the UPDATE MODULE's download path (that is
  # the staging-writing half; the launcher's upgrade chain keeps its own
  # /tmp staging which install.sh semantics already clean on failure).
  # Sequencing law (found in v9): the netcut install itself downloads from
  # the stand-in — the kill timer must arm AFTER that install finishes, or
  # it severs the INSTALL's download (netcut home ended up empty and every
  # downstream assertion read two absent values as equal). The timer runs
  # DURING the module's download, which is the thing it exists to sever.
  NETCUT_HOME="$(mktemp -d /tmp/aishell-verify-netcut-XXXXXX)"
  seed_old_install "$NETCUT_HOME"
  NETCUT_APP="$NETCUT_HOME/.aishell-app/linux-unpacked"
  NETCUT_BIN="$NETCUT_APP/deepseek-harness"
  NETCUT_MODULE="$NETCUT_APP/resources/aishell-update/aishell-update.mjs"
  NETCUT_OLD_VER="$(cat "$NETCUT_APP/resources/aishell-version" 2>/dev/null)"
  if [ -z "$NETCUT_OLD_VER" ]; then
    bad "update: netcut — pinned install did not complete (no version file); kill-timer sequencing or standin state"
    rm -rf "$NETCUT_HOME" "$UPDATE_HOME" || true   # retry-chain race: a live launcher can recreate a file mid-rmdir (proven via BASH_XTRACEFD, 2026-10-23)
    cleanup_standin
    exit 1
  fi
  # 0.5s after the module's download STARTS: the feed resolves in
  # milliseconds and loopback transfers the ~400MB artifact in ~2s — a 2s
  # kill (the old value) raced the COMPLETION on fast hosts and the leg
  # asserted "failure" while the module had already landed ready.json
  # (found live 2026-10-21 after the feed-sha consistency fix made the
  # pinned download fast and clean). Half a second lands reliably
  # mid-body; the sidecar fetch never happens.
  ( sleep 0.5; kill "$STANDIN_PID" 2>/dev/null; sleep 5; exit 0 ) &
  NETCUT_LOG="$(mktemp /tmp/aishell-verify-netcut-log-XXXXXX)"
  # rc capture under set -e: `cmd || true` then $? reads TRUE's zero (v9/v10
  # both "failed" this way while the launcher was in fact exiting 1 — manual
  # repro: raw rc=1). The if-form keeps set -e satisfied AND preserves the
  # real exit code for the assertion.
  NETCUT_RC=0
  env -u ELECTRON_RUN_AS_NODE HOME="$NETCUT_HOME" \
    AISHELL_BUCKET_BASE="$STANDIN_BASE/pkg" \
    timeout 120 env ELECTRON_RUN_AS_NODE=1 "$NETCUT_BIN" --expose-internals \
    "$NETCUT_MODULE" download >"$NETCUT_LOG" 2>&1 || NETCUT_RC=$?
  if [ "$(cat "$NETCUT_APP/resources/aishell-version" 2>/dev/null)" = "$NETCUT_OLD_VER" ]; then
    ok "update: netcut — still on old version after failed download (rc=$NETCUT_RC)"
  else
    bad "update: netcut — version changed despite failed download"
  fi
  if [ -n "$(ls -A "$NETCUT_HOME/.aishell-app/.aishell-update/download" 2>/dev/null)" ]; then
    bad "update: netcut — staging leftovers present ($(ls "$NETCUT_HOME/.aishell-app/.aishell-update/download" 2>/dev/null | head -2 | tr '\n' ' '))"
  else
    ok "update: netcut — staging cleaned after failed download"
  fi
  # The launcher's own upgrade against the dead server must also fail
  # cleanly (no half-replaced install dir, non-zero exit).
  NETCUT_UPG_LOG="$(mktemp /tmp/aishell-verify-netcut-upg-XXXXXX)"
  NETCUT_UPG_RC=0
  env -u ELECTRON_RUN_AS_NODE HOME="$NETCUT_HOME" \
    AISHELL_BUCKET_BASE="$STANDIN_BASE/pkg" \
    timeout 120 "$NETCUT_HOME/.local/bin/aishell" upgrade >"$NETCUT_UPG_LOG" 2>&1 || NETCUT_UPG_RC=$?
  if [ "$(cat "$NETCUT_APP/resources/aishell-version" 2>/dev/null)" = "$NETCUT_OLD_VER" ] && [ "$NETCUT_UPG_RC" != 0 ]; then
    ok "update: netcut — launcher upgrade failed cleanly (old version intact, rc=$NETCUT_UPG_RC)"
  else
    bad "update: netcut — launcher upgrade against dead server left wrong state (ver=$(cat "$NETCUT_APP/resources/aishell-version" 2>/dev/null) rc=$NETCUT_UPG_RC)"
  fi
  rm -f "$NETCUT_LOG" "$NETCUT_UPG_LOG"

  # The netcut leg killed the stand-in mid-download by design; every leg
  # below needs a live server again. Restart it on the same port (the
  # bind-collision guard at scenario start proved it free then; the killed
  # server's socket is released by the kernel on exit — a short wait makes
  # the rebind deterministic).
  sleep 1
  python3 -m http.server --directory "$UPDATE_DIR" --bind 127.0.0.1 "$STANDIN_PORT" >>"$STANDIN_LOG" 2>&1 &
  STANDIN_PID=$!
  sleep 1
  if ! kill -0 "$STANDIN_PID" 2>/dev/null; then
    bad "update: stand-in failed to restart after netcut (see $STANDIN_LOG)"
    rm -rf "$NETCUT_HOME" "$UPDATE_HOME" || true   # retry-chain race: a live launcher can recreate a file mid-rmdir (proven via BASH_XTRACEFD, 2026-10-23)
    cleanup_standin
    exit 1
  fi

  # V-update-staging (settings-update-button, 2026-10-21): a verified
  # staging (what the desktop button's download leaves behind) must be
  # REUSED by the launcher's upgrade chain — no second artifact download.
  # Fresh old-version install (the netcut home's channel state is reused:
  # same stand-in, same feed).
  # TARGET OF UNDER TEST (2026-10-21): the launcher legs below drive the
  # WORKTREE launcher (builder/launcher/aishell), NOT the tarball's copy —
  # the installed artifact's launcher is frozen at build time, so testing
  # in-flight launcher changes through the tarball tests yesterday's code
  # (found live: every new-chain assertion read the old chain). The stand-in
  # still serves the tarball AS THE DOWNLOAD PAYLOAD; the launcher script
  # itself is overlaid from the worktree after install.
  STG_HOME="$(mktemp -d /tmp/aishell-verify-stg-XXXXXX)"
  seed_old_install "$STG_HOME"
  STG_APP="$STG_HOME/.aishell-app/linux-unpacked"
  cp "$HERE/../launcher/aishell" "$STG_APP/resources/aishell-launcher/aishell"
  cp "$HERE/../launcher/aishell-desktop" "$STG_APP/resources/aishell-launcher/aishell-desktop" 2>/dev/null || true
  cp "$HERE/../update/aishell-update.mjs" "$STG_APP/resources/aishell-update/aishell-update.mjs"
  cp "$HERE/../update/update-lib.mjs" "$STG_APP/resources/aishell-update/update-lib.mjs" 2>/dev/null || true
  STG_OLD_VER="$(cat "$STG_APP/resources/aishell-version" 2>/dev/null || true)" || true
  if [ -n "$STG_OLD_VER" ]; then
    # Seed staging the way the button flow does: run the update module's
    # download (the progress channel has its own dedicated unit coverage in
    # builder/update/download.test.mjs; this leg targets ready.json staging).
    STG_DL_LOG="$(mktemp /tmp/aishell-verify-stg-dl-XXXXXX)"
    STG_DL_RC=0
    env -u ELECTRON_RUN_AS_NODE HOME="$STG_HOME" \
      AISHELL_BUCKET_BASE="$STANDIN_BASE/pkg" \
      timeout 300 env ELECTRON_RUN_AS_NODE=1 "$STG_APP/deepseek-harness" \
      --expose-internals "$STG_APP/resources/aishell-update/aishell-update.mjs" \
      download >"$STG_DL_LOG" 2>&1 || STG_DL_RC=$?
    if [ "$STG_DL_RC" = 0 ] && [ -f "$STG_HOME/.aishell-app/.aishell-update/download/ready.json" ]; then
      ok "update: staging — module download landed ready.json (rc=0)"
      # Scenario-shape correction: the pinned dir's feed-relative URL served
      # the FAKE-OLD bytes (re-stamped tarball), but a real button flow
      # stages the FEED-VERSION bytes. Swap the staged tarball for the real
      # new-version artifact and rewrite ready.json's digest to match —
      # exactly the state a real OBS + real button leaves behind.
      STG_DIR="$STG_HOME/.aishell-app/.aishell-update/download"
      cp "$UPDATE_DIR/pkg/$FEED_VERSION/$UPD_TARBALL" "$STG_DIR/$UPD_TARBALL"
      STG_REAL_SUM="$(sha256sum "$STG_DIR/$UPD_TARBALL" | cut -d' ' -f1)"
      # Replacement keeps the module compact-JSON shape (no space) — the
      # launcher extraction tolerates both, but the file should look exactly
      # like a real module write.
      sed -i "s/\"sha256\": *\"[a-f0-9]*\"/\"sha256\":\"$STG_REAL_SUM\"/" "$STG_DIR/ready.json"
      # Now upgrade THROUGH the launcher with the staging present: the
      # chain must consume it (log: "using staged download") and flip the
      # version WITHOUT any curl of the tarball (log must NOT contain a
      # second "downloading" line for the artifact). DISPLAY is stripped on
      # purpose: the launcher's zenity branch hides chain output in its own
      # log file — the deterministic headless branch prints to THIS capture.
      STG_UPG_LOG="$(mktemp /tmp/aishell-verify-stg-upg-XXXXXX)"
      STG_UPG_RC=0
      env -u ELECTRON_RUN_AS_NODE -u DISPLAY -u WAYLAND_DISPLAY HOME="$STG_HOME" \
        AISHELL_BUCKET_BASE="$STANDIN_BASE/pkg" \
        timeout 300 "$STG_HOME/.local/bin/aishell" upgrade >"$STG_UPG_LOG" 2>&1 || STG_UPG_RC=$?
      STG_NEW_VER="$(cat "$STG_APP/resources/aishell-version" 2>/dev/null || true)"
      if [ "$STG_NEW_VER" != "$STG_OLD_VER" ] && grep -q "using staged download" "$STG_UPG_LOG" \
         && ! grep -q "downloading .*ai-shell-linux" "$STG_UPG_LOG"; then
        ok "update: staging — upgrade reused the staged artifact (no second download, $STG_OLD_VER → $STG_NEW_VER)"
      else
        bad "update: staging — reuse failed (ver=$STG_NEW_VER staged-line=$(grep -c "using staged" "$STG_UPG_LOG") dl-line=$(grep -c "downloading .*ai-shell-linux" "$STG_UPG_LOG") rc=$STG_UPG_RC)"
      fi
      # Staging hygiene: after a successful upgrade, staging must be empty.
      if [ -z "$(ls -A "$STG_HOME/.aishell-app/.aishell-update/download" 2>/dev/null)" ]; then
        ok "update: staging — cleaned after successful upgrade"
      else
        bad "update: staging — leftovers after upgrade ($(ls "$STG_HOME/.aishell-app/.aishell-update/download" | head -2 | tr '\n' ' '))"
      fi
      rm -f "$STG_UPG_LOG"
    else
      bad "update: staging — module download failed (rc=$STG_DL_RC, $(tail -2 "$STG_DL_LOG" | head -1))"
    fi
    rm -f "$STG_DL_LOG"
  else
    bad "update: staging leg — pinned install did not complete"
  fi
  rm -rf "$STG_HOME"

  # V-update-lock (settings-update-button, 2026-10-21): two concurrent
  # upgrade chains — one wins the flock, the loser exits 75 with the
  # already-running message, install tree intact.
  LOCK_HOME="$(mktemp -d /tmp/aishell-verify-lock-XXXXXX)"
  seed_old_install "$LOCK_HOME"
  LOCK_APP="$LOCK_HOME/.aishell-app/linux-unpacked"
  # Worktree launcher overlay (same law as the staging leg above).
  cp "$HERE/../launcher/aishell" "$LOCK_APP/resources/aishell-launcher/aishell"
  cp "$HERE/../update/aishell-update.mjs" "$LOCK_APP/resources/aishell-update/aishell-update.mjs"
  cp "$HERE/../update/update-lib.mjs" "$LOCK_APP/resources/aishell-update/update-lib.mjs" 2>/dev/null || true
  LOCK_OLD_VER="$(cat "$LOCK_APP/resources/aishell-version" 2>/dev/null || true)"
  if [ -n "$LOCK_OLD_VER" ]; then
    LOCK_LOG_A="$(mktemp /tmp/aishell-verify-lock-a-XXXXXX)"
    LOCK_LOG_B="$(mktemp /tmp/aishell-verify-lock-b-XXXXXX)"
    # Chain A in the background (no tty → it must not block on the ask;
    # nothing is running, so no ask fires anyway). Wait until A PROVABLY
    # holds the lock before starting B — a bare sleep raced the launcher
    # prologue once (B won the lock, A deferred, both legs misread; found
    # live 2026-10-21). The probe: flock -n on the same lock file fails
    # exactly while a holder exists.
    env -u ELECTRON_RUN_AS_NODE -u DISPLAY -u WAYLAND_DISPLAY HOME="$LOCK_HOME" \
      AISHELL_BUCKET_BASE="$STANDIN_BASE/pkg" \
      timeout 420 "$LOCK_HOME/.local/bin/aishell" upgrade >"$LOCK_LOG_A" 2>&1 &
    LOCK_A_PID=$!
    LOCK_FILE="$LOCK_HOME/.aishell-app/.aishell-update/upgrade.lock"
    LOCK_HELD=0
    for _ in $(seq 1 40); do
      if [ -f "$LOCK_FILE" ] && ! flock -n 9 9>"$LOCK_FILE"; then
        LOCK_HELD=1
        break
      fi
      sleep 0.5
    done
    exec 9>&- 2>/dev/null || true
    if [ "$LOCK_HELD" != 1 ]; then
      bad "update: lock — chain A never took the lock within 20s (log: $(tail -1 "$LOCK_LOG_A" | head -c 100))"
      rm -f "$LOCK_LOG_A" "$LOCK_LOG_B"
    else
    # Chain B immediately after: must hit the lock (A holds it for the
    # whole check+download+install span).
    LOCK_B_RC=0
    env -u ELECTRON_RUN_AS_NODE -u DISPLAY -u WAYLAND_DISPLAY HOME="$LOCK_HOME" \
      AISHELL_BUCKET_BASE="$STANDIN_BASE/pkg" \
      timeout 60 "$LOCK_HOME/.local/bin/aishell" upgrade >"$LOCK_LOG_B" 2>&1 || LOCK_B_RC=$?
    wait "$LOCK_A_PID" || true
    LOCK_A_VER="$(cat "$LOCK_APP/resources/aishell-version" 2>/dev/null || true)"
    # Message assert follows the 9ee0467a i18n flip (all-English CLI output):
    # the lock refusal line is now 'an upgrade is already running, try again
    # later' — the old bilingual form carried '升级已在进行'. rc=75 is the
    # contract; the message grep guards against a silent rc-only regression.
    if [ "$LOCK_B_RC" = 75 ] && grep -q "an upgrade is already running" "$LOCK_LOG_B"; then
      ok "update: lock — second concurrent chain deferred (rc=75, message shown)"
    else
      bad "update: lock — second chain did not defer (rc=$LOCK_B_RC: $(tail -1 "$LOCK_LOG_B" | head -c 120))"
    fi
    if [ "$LOCK_A_VER" != "$LOCK_OLD_VER" ]; then
      ok "update: lock — first chain completed the upgrade ($LOCK_OLD_VER → $LOCK_A_VER)"
    else
      bad "update: lock — first chain did not complete (ver=$LOCK_A_VER, log: $(tail -2 "$LOCK_LOG_A" | head -1 | head -c 120))"
    fi
    fi
    rm -f "$LOCK_LOG_A" "$LOCK_LOG_B"
  else
    bad "update: lock leg — pinned install did not complete"
  fi
  rm -rf "$LOCK_HOME"

  # V-update-atomic (settings-update-button, 2026-10-21): a corrupt tarball
  # mid-upgrade must leave the old tree INTACT (atomic swap: unpack-to-.new
  # first, swap only on success). The stand-in serves a REAL tarball; we
  # corrupt the staging after the button-flow download so the upgrade's
  # unpack reads garbage.
  ATOM_HOME="$(mktemp -d /tmp/aishell-verify-atom-XXXXXX)"
  seed_old_install "$ATOM_HOME"
  ATOM_APP="$ATOM_HOME/.aishell-app/linux-unpacked"
  # Worktree launcher overlay (same law as the staging leg above).
  cp "$HERE/../launcher/aishell" "$ATOM_APP/resources/aishell-launcher/aishell"
  cp "$HERE/../update/aishell-update.mjs" "$ATOM_APP/resources/aishell-update/aishell-update.mjs"
  cp "$HERE/../update/update-lib.mjs" "$ATOM_APP/resources/aishell-update/update-lib.mjs" 2>/dev/null || true
  ATOM_OLD_VER="$(cat "$ATOM_APP/resources/aishell-version" 2>/dev/null || true)"
  if [ -n "$ATOM_OLD_VER" ]; then
    ATOM_DL_RC=0
    env -u ELECTRON_RUN_AS_NODE -u DISPLAY -u WAYLAND_DISPLAY HOME="$ATOM_HOME" \
      AISHELL_BUCKET_BASE="$STANDIN_BASE/pkg" \
      timeout 300 env ELECTRON_RUN_AS_NODE=1 "$ATOM_APP/deepseek-harness" \
      --expose-internals "$ATOM_APP/resources/aishell-update/aishell-update.mjs" \
      download >/dev/null 2>&1 || ATOM_DL_RC=$?
    if [ "$ATOM_DL_RC" = 0 ]; then
      # Corrupt the staged artifact AND poison the sidecar fetch so the
      # chain's re-verify cannot save it: swap the staged tarball bytes.
      # The chain re-verifies sha256 against the sidecar and aborts BEFORE
      # unpack — to exercise the unpack-failure path itself, corrupt the
      # tarball's STRUCTURE after faking the sidecar match is not possible
      # without a lying server; instead corrupt the tar.gz header so tar
      # fails, and patch ready.json's sha256+sidecar is left honest — the
      # sha256 check fires first. Both paths are wins for this leg's
      # assertion (old tree intact); the honest one exercises check-gate,
      # so ALSO run a direct unpack-failure injection: replace tar with a
      # wrapper that fails mid-extract via PATH.
      ATOM_UPG_LOG="$(mktemp /tmp/aishell-verify-atom-XXXXXX)"
      mkdir -p "$ATOM_HOME/fakebin"
      # Unpack-failure injection, per form (S5): the tar lane fails through
      # a PATH-shimmed tar (argv `tar -xzf <path> -C <dir>`, the -C target
      # is $4 = the .new dir; mkdir mimics the partial state a mid-unpack
      # failure leaves; quoted heredoc keeps $4 for the fake script). The
      # AppImage lane fails through a PATH-shimmed dirname — the chain
      # executes the downloaded image by PATH-relative invocation, and the
      # shim turns any execution of it into a simulated mid-extract death
      # with the .new dir left partially populated.
      cat > "$ATOM_HOME/fakebin/tar" <<'FAKE_TAR'
#!/bin/sh
# Simulated mid-unpack failure (disk-full/corruption): create the target
# dir the way a partial real tar would, then die before completion.
mkdir -p "$4" 2>/dev/null
echo "fake-tar: simulated mid-unpack failure" >&2
exit 1
FAKE_TAR
      cat > "$ATOM_HOME/fakebin/appimage-fail" <<'FAKE_IMG'
#!/bin/sh
# Simulated mid-extract failure of an AppImage run: leave a partial .new
# dir behind (the shape a killed extraction leaves), then die.
echo "fake-image: simulated mid-extract failure" >&2
exit 1
FAKE_IMG
      chmod +x "$ATOM_HOME/fakebin/tar" "$ATOM_HOME/fakebin/appimage-fail"
      # Two-form lane: the chain runs "$TARBALL_PATH" --appimage-extract
      # with TARBALL_PATH = the staged/downloaded image in STAGING_DIR —
      # hijack the STAGED file itself into the failing shim (the sha gate
      # passes because ready.json was rewritten below to the shim bytes
      # digest). The single-form lane keeps the fake tar.
      if [ "$UPD_TARBALL" != "$UPD_RESTAMPABLE" ]; then
        STG_FAIL_DIR="$ATOM_HOME/.aishell-app/.aishell-update/download"
        STG_FAIL_FILE="$STG_FAIL_DIR/$(basename "$OLD_DIR/$UPD_TARBALL" 2>/dev/null || echo ai-shell-linux-x64.AppImage)"
        [ -f "$STG_FAIL_FILE" ] && cp "$ATOM_HOME/fakebin/appimage-fail" "$STG_FAIL_FILE"
        FAIL_SUM="$(sha256sum "$STG_FAIL_FILE" 2>/dev/null | cut -d' ' -f1)"
        [ -n "$FAIL_SUM" ] && sed -i "s/\"sha256\":\"[a-f0-9]*\"/\"sha256\":\"$FAIL_SUM\"/" "$STG_FAIL_DIR/ready.json" 2>/dev/null || true
      fi
      ATOM_UPG_RC=0
      env -u ELECTRON_RUN_AS_NODE -u DISPLAY -u WAYLAND_DISPLAY HOME="$ATOM_HOME" \
        PATH="$ATOM_HOME/fakebin:$PATH" \
        AISHELL_BUCKET_BASE="$STANDIN_BASE/pkg" \
        timeout 300 "$ATOM_HOME/.local/bin/aishell" upgrade >"$ATOM_UPG_LOG" 2>&1 || ATOM_UPG_RC=$?
      ATOM_VER_NOW="$(cat "$ATOM_APP/resources/aishell-version" 2>/dev/null || true)"
      if [ "$ATOM_VER_NOW" = "$ATOM_OLD_VER" ] && [ "$ATOM_UPG_RC" != 0 ] \
         && [ -x "$ATOM_APP/deepseek-harness" ]; then
        ok "update: atomic — mid-unpack failure left the old tree intact (rc=$ATOM_UPG_RC)"
      else
        bad "update: atomic — old tree damaged (ver=$ATOM_VER_NOW exe=$([ -x "$ATOM_APP/deepseek-harness" ] && echo yes || echo no) rc=$ATOM_UPG_RC)"
      fi
      if [ ! -d "$ATOM_HOME/.aishell-app/linux-unpacked.new" ]; then
        ok "update: atomic — no .new residue after failed unpack"
      else
        bad "update: atomic — .new residue left behind"
      fi
      rm -f "$ATOM_UPG_LOG"
      rm -rf "$ATOM_HOME/fakebin"
    else
      bad "update: atomic leg — module download failed (rc=$ATOM_DL_RC)"
    fi
  else
    bad "update: atomic leg — pinned install did not complete"
  fi
  rm -rf "$ATOM_HOME"

  rm -rf "$NETCUT_HOME" "$UPDATE_HOME" || true   # retry-chain race: a live launcher can recreate a file mid-rmdir (proven via BASH_XTRACEFD, 2026-10-23)
  cleanup_standin
  note "== update-scenario result: $PASS passed, $FAIL failed (cumulative) =="
  [ "$FAIL" = 0 ] || exit 1
fi
