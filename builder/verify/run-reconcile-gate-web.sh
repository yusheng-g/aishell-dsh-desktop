#!/usr/bin/env bash
# Reconcile gate: prove a running web UI sees CLI credential writes.
# Seed via `aishell credentials set` (stdin), observe the chip aria flip to
# the account name, then `aishell credentials clear`, and wait for the chip
# to flip back to the unconfigured dictionary value (the 30s reconcile timer
# plus the status-GET re-read are the only mechanisms — no new wiring).
# Usage: APP=<unpacked dir> CREDS=<stdin-redirect-source-file> bash run-reconcile-gate-web.sh
set -uo pipefail
APP=${APP:?set APP=<unpacked dir>}
CREDS=${CREDS:?set CREDS=<credential file consumed via stdin redirect>}
GATE_HOME=${GATE_HOME:-/tmp/credcli-rec-home}
CDP_PORT=${CDP_PORT:-19242}
XVFB_DISP=${XVFB_DISP:-:98}
WEB_PORT=${WEB_PORT:-18100}

mkdir -p "$GATE_HOME/project" "$GATE_HOME/.config"
rm -rf "$GATE_HOME/.aishell"
LAUNCHER="$APP/resources/aishell-launcher/aishell"

clicmd() { env -u ELECTRON_RUN_AS_NODE DSH_UPDATE_CHECK_OFF=1 HOME="$GATE_HOME" timeout 300 "$LAUNCHER" "$@"; }

# 1. Boot Host, open page in CDP Chrome.
env -u ELECTRON_RUN_AS_NODE DSH_UPDATE_CHECK_OFF=1 HOME="$GATE_HOME" \
  "$LAUNCHER" web --no-open --port "$WEB_PORT" >/tmp/credcli-rec-host.log 2>&1 &
HOST_PID=$!
trap 'kill $HOST_PID $CHROME_PID $XVFB_PID 2>/dev/null' EXIT
HOST_URL=""
for _ in $(seq 1 100); do
  HOST_URL=$(grep -m1 -o 'aishell web: http[^ ]*' /tmp/credcli-rec-host.log || true)
  [ -n "$HOST_URL" ] && break
  kill -0 "$HOST_PID" 2>/dev/null || { echo "Host exited early"; exit 1; }
  sleep 3
done
[ -n "$HOST_URL" ] || { echo "Host not ready"; exit 1; }
PAGE_URL="$(printf '%s' "$HOST_URL" | sed 's|^aishell web: ||')"
echo "Host up: $PAGE_URL"

Xvfb "$XVFB_DISP" -screen 0 1280x800x24 >/tmp/credcli-rec-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 1
DISPLAY="$XVFB_DISP" google-chrome --user-data-dir="$GATE_HOME/chrome-profile" --no-first-run \
  --no-default-browser-check --no-sandbox --disable-gpu --remote-debugging-port="$CDP_PORT" \
  --window-size=1280,800 "$PAGE_URL" >/tmp/credcli-rec-chrome.log 2>&1 &
CHROME_PID=$!
WS=""
for _ in $(seq 1 30); do
  WS=$(curl -s "http://127.0.0.1:$CDP_PORT/json" | python3 -c "
import json,sys
pages=[p for p in json.load(sys.stdin) if p['type']=='page']
print(pages[0]['webSocketDebuggerUrl'] if pages else '')" 2>/dev/null || true)
  [ -n "$WS" ] && break
  sleep 2
done
[ -n "$WS" ] || { echo "no CDP page"; exit 1; }

chip_aria() {
  node - "$WS" <<'NODEOF'
const WS = process.argv[2]
const ws = new WebSocket(WS)
const id = Math.floor(Math.random() * 1e6)
ws.onopen = () => ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: {
  expression: `(() => { const aria=['未配置凭据','No credentials']; const c=[...document.querySelectorAll('button')].find(x=>(aria.includes(x.getAttribute('aria-label')||'')||/account|凭据|credential/i.test(x.getAttribute('aria-label')||''))&&x.offsetParent!==null); return c?c.getAttribute('aria-label'):'ABSENT' })()`,
  returnByValue: true } }))
ws.onmessage = (m) => { const r = JSON.parse(m.data); if (r.id === id) { console.log(r.result?.result?.value ?? 'ABSENT'); process.exit(0) } }
setTimeout(() => { console.log('TIMEOUT'); process.exit(0) }, 20000)
NODEOF
}

# Wait for page boot first.
for _ in $(seq 1 30); do
  A=$(chip_aria); [ "$A" != "ABSENT" ] && [ "$A" != "TIMEOUT" ] && break; sleep 2
done
echo "chip before set: $A"
[ "$A" != "ABSENT" ] || { echo "FAIL: no chip on page"; exit 1; }

# 2. Seed via CLI (stdin redirect only — the credential discipline).
SEED_OUT=$(clicmd credentials set < "$CREDS" 2>/dev/null | tail -1)
echo "cli set: $SEED_OUT"

# 3. Wait for the chip to show the account name (reconcile timer <=35s).
SEEDED=""
for _ in $(seq 1 18); do
  A=$(chip_aria)
  case "$A" in
    未配置凭据|No*credentials*|"") sleep 2 ;;
    *) SEEDED="$A"; break ;;
  esac
done
echo "chip after set: ${SEEDED:-never-flipped}"
[ -n "$SEEDED" ] || { echo "FAIL: chip never flipped to configured"; exit 1; }

# 4. Clear via CLI, wait for flip back (<=35s).
CLEAR_OUT=$(clicmd credentials clear 2>/dev/null | tail -1)
echo "cli clear: $CLEAR_OUT"
BACK=""
for _ in $(seq 1 18); do
  A=$(chip_aria)
  case "$A" in
    未配置凭据|No*credentials*) BACK="$A"; break ;;
  esac
  sleep 2
done
echo "chip after clear: ${BACK:-never-flipped-back}"
[ -n "$BACK" ] || { echo "FAIL: chip never flipped back to unconfigured"; exit 1; }
echo "== reconcile gate: PASS (CLI writes visible to a running UI) =="
exit 0
