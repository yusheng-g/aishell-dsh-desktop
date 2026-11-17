#!/usr/bin/env bash
# web-page ui-gate driver (a-1 closure): boot `aishell web` from the unpacked
# artifact (plain HTTP Host — no Electron window), point a CDP-enabled Chrome
# at the printed page, and run the SAME ui-gate.mjs asserts used for the
# desktop flow (A credential chip / B form opens / C aishell model prefix).
#
# Usage: APP=<unpacked linux-unpacked dir> bash builder/verify/run-ui-gate-web.sh
# Tunables: GATE_HOME (temp HOME), CDP_PORT (Chrome), XVFB_DISP, WEB_PORT.
#
# Why Xvfb: this box's Chrome is headful-only for CDP page typing fidelity; the
# virtual display keeps it off the host GPU (the WSL black-screen law). The
# Host itself is a plain HTTP server — no Electron desktop process is spawned.
set -uo pipefail

APP=${APP:?set APP=<unpacked linux-unpacked dir>}
GATE_HOME=${GATE_HOME:-/tmp/credcli-gate-home}
CDP_PORT=${CDP_PORT:-19241}
XVFB_DISP=${XVFB_DISP:-:97}
WEB_PORT=${WEB_PORT:-18099}

mkdir -p "$GATE_HOME/project" "$GATE_HOME/.config"
rm -rf "$GATE_HOME/.aishell"

LAUNCHER="$APP/resources/aishell-launcher/aishell"
[ -x "$LAUNCHER" ] || { echo "no launcher at $LAUNCHER"; exit 1; }

# Boot the web Host from the artifact (guard runs, serves the page, prints URL).
env -u ELECTRON_RUN_AS_NODE DSH_UPDATE_CHECK_OFF=1 HOME="$GATE_HOME" \
  "$LAUNCHER" web --no-open --port "$WEB_PORT" >/tmp/credcli-webgate-host.log 2>&1 &
HOST_PID=$!
trap 'kill $HOST_PID $CHROME_PID $XVFB_PID 2>/dev/null' EXIT

HOST_URL=""
for _ in $(seq 1 100); do
  HOST_URL=$(grep -m1 -o 'aishell web: http[^ ]*' /tmp/credcli-webgate-host.log || true)
  [ -n "$HOST_URL" ] && break
  kill -0 "$HOST_PID" 2>/dev/null || { echo "web Host exited early"; tail -5 /tmp/credcli-webgate-host.log; exit 1; }
  sleep 3
done
[ -n "$HOST_URL" ] || { echo "Host never became ready"; tail -5 /tmp/credcli-webgate-host.log; exit 1; }
PAGE_URL="$(printf '%s' "$HOST_URL" | sed 's|^aishell web: ||')"
echo "Host up: $PAGE_URL"

# Chrome in its own virtual display with CDP open.
Xvfb "$XVFB_DISP" -screen 0 1280x800x24 >/tmp/credcli-webgate-xvfb.log 2>&1 &
XVFB_PID=$!
sleep 1
DISPLAY="$XVFB_DISP" google-chrome --user-data-dir="$GATE_HOME/chrome-profile" --no-first-run \
  --no-default-browser-check --no-sandbox --disable-gpu --remote-debugging-port="$CDP_PORT" \
  --window-size=1280,800 "$PAGE_URL" >/tmp/credcli-webgate-chrome.log 2>&1 &
CHROME_PID=$!

WS=""
for _ in $(seq 1 30); do
  WS=$(curl -s "http://127.0.0.1:$CDP_PORT/json" | python3 -c "
import json,sys
pages=[p for p in json.load(sys.stdin) if p['type']=='page' and 'aishell' not in p['url'].split('/')[2]]
print(pages[0]['webSocketDebuggerUrl'] if pages else '')" 2>/dev/null || true)
  [ -n "$WS" ] && break
  sleep 2
done
[ -n "$WS" ] || { echo "no CDP page from Chrome"; exit 1; }

echo "=== ui-gate against the web Host page (A/B/C) ==="
node "$(dirname "$0")/ui-gate.mjs" "$WS" "$GATE_HOME/project"
RC=$?
exit $RC
