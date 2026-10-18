#!/usr/bin/env bash
# ui-gate 本机驱动器：Xvfb 显示 + 藏 zenity 的 PATH（仅本进程）→ browse 选择器全程
# 页面内可被 CDP 驱动。PATH 是进程随身环境，退出即还原，系统零改动。
#
# 用法: APP=<解压的 linux-unpacked 目录> bash builder/verify/run-ui-gate.sh
# 可调: GATE_HOME(测试 HOME) CDP_PORT XVFB_DISP。无 Xvfb 时先装: apt-get install -y xvfb。
set -uo pipefail

APP=${APP:?set APP=<unpacked linux-unpacked dir>}
GATE_HOME=${GATE_HOME:-/tmp/a26-gate-home}
CDP_PORT=${CDP_PORT:-19240}
XVFB_DISP=${XVFB_DISP:-:96}

mkdir -p "$GATE_HOME/project" "$GATE_HOME/.config"
rm -rf "$GATE_HOME/.aishell"

# 临时 Xvfb（脚本退出时停掉）
Xvfb "$XVFB_DISP" -screen 0 1280x800x24 >/tmp/xvfb-gate.log 2>&1 &
XVFB_PID=$!
trap 'kill $XVFB_PID 2>/dev/null' EXIT
sleep 1

# 藏 zenity：PATH 只保留 App 启动链路需要的目录（node/pnpm 在 /opt/node24/bin，
# 系统工具走 /usr/sbin、/sbin 的极少子集；zenity 在 /usr/bin，被排除）。
# App 自身预装已完成过的 HOME 不需要 pnpm；首次预装走 App 内置 pnpm，路径见
# worktree 安装布局（resources/runtime 内自带），不依赖系统 PATH 的 zenity。
HIDDEN_PATH=/opt/node24/bin:/usr/sbin:/sbin

env -u ELECTRON_RUN_AS_NODE HOME="$GATE_HOME" DISPLAY="$XVFB_DISP" \
  PATH="$HIDDEN_PATH" \
  LIBGL_ALWAYS_SOFTWARE=1 GALLIUM_DRIVER=llvmpipe \
  "$APP/@deepseek-aidsh-desktop" \
  --no-sandbox --disable-gpu --use-gl=swiftshader --remote-debugging-port="$CDP_PORT" \
  > /tmp/a26-uigate.log 2>&1 &
APP_PID=$!

for _ in $(seq 1 60); do grep -q 'dsh web: http' /tmp/a26-uigate.log && break
  kill -0 "$APP_PID" 2>/dev/null || { echo "app exited early"; tail -5 /tmp/a26-uigate.log; exit 1; }
  sleep 3
done
grep -m1 -o 'dsh web: http[^ ]*' /tmp/a26-uigate.log || { echo "Host not ready"; exit 1; }

WS=$(curl -s "http://127.0.0.1:$CDP_PORT/json" | python3 -c "import json,sys; pages=[p for p in json.load(sys.stdin) if p['type']=='page']; print(pages[0]['webSocketDebuggerUrl'] if pages else '')")
[ -n "$WS" ] || { echo "no CDP page"; exit 1; }

echo "=== ui-gate against alpha.26 (aria anchors + browse picker) ==="
node "$(dirname "$0")/ui-gate.mjs" "$WS" "$GATE_HOME/project"
RC=$?

kill "$APP_PID" 2>/dev/null
for _ in $(seq 1 30); do kill -0 "$APP_PID" 2>/dev/null || break; sleep 0.3; done
kill -9 "$APP_PID" 2>/dev/null
exit $RC
