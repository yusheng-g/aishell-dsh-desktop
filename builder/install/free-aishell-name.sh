#!/usr/bin/env bash
# free-aishell-name.sh — 把环境预装的 Go 版 aishell 改名回 hash，释放 `aishell` 命令名给 AI Shell 产品
#
# 背景（openEuler/同类镜像环境实测，2026-10-14）：
#   环境在 /usr/local/bin/aishell 放了一个 Go 语言二进制（真名就是 hash：
#   --help 自报 "Usage: hash"，网页终端 URL 参数 shell=hash，pty-handler 设
#   HASH_SHELL/HASH_INTERACTIVE 环境变量）。它抢占 `aishell` 命令名，
#   压制 AI Shell 产品安装到 ~/.local/bin/aishell 的软链（PATH 顺序）。
#
# 本脚本做的事（全部幂等，重复执行安全）：
#   1. 四个环境脚本的路径引用 /usr/local/bin/aishell → /usr/local/bin/hash
#      （先改脚本后改名二进制：运行中的 skill-hub 内存里还是旧路径，
#        旧路径在改名前仍然有效，网页终端零中断窗口）
#      - html/scripts/pty-handler.mjs     网页终端孵化器（2 处）
#      - html/scripts/skill-hub.mjs       启动自检 chmod（1 处）
#      - codearts/scripts/pty-handler.mjs 另一套部署副本（2 处）
#      - codearts/scripts/skill-hub.mjs   同上（1 处）
#   2. /usr/local/bin/aishell（Go ELF）→ /usr/local/bin/hash
#   3. 重启 skill-hub 让新代码进内存（否则它内存里的旧路径已失效，
#      新开 hash 网页终端会 spawn 失败）：
#      - 有看门狗（/start_docker.sh 的 while-true 端口循环，5s 轮询 3001）：
#        kill 后等它自动拉起
#      - 无看门狗：按看门狗同款命令行手动拉起
#   4. 验证输出报告
#
# 用法：  bash free-aishell-name.sh
# 前置：  root（写 /usr/local/bin、/usr/share/nginx、kill 服务）
#
# ⚠️ 两个如实披露：
#   - 重启 skill-hub 会终止当时所有网页终端会话（PTY 主端关闭，会话进程收
#     SIGHUP 退出）。bash 终端不受影响。跑脚本前请确认没有舍不得的网页终端。
#   - bash 里敲 `hash` 命中的是 shell 内建（哈希表命令），不是这个 Go 工具；
#     要运行 Go 工具请用全路径 /usr/local/bin/hash。
set -euo pipefail

GO_BIN="/usr/local/bin/aishell"
NEW_BIN="/usr/local/bin/hash"
PORT="3001"
SCRIPTS=(
  "/usr/share/nginx/html/scripts/pty-handler.mjs"
  "/usr/share/nginx/html/scripts/skill-hub.mjs"
  "/usr/share/nginx/codearts/scripts/pty-handler.mjs"
  "/usr/share/nginx/codearts/scripts/skill-hub.mjs"
)

step() { printf '\n== %s\n' "$*"; }
info() { printf '   %s\n' "$*"; }
warn() { printf '   ⚠ %s\n' "$*"; }

# ---------- 前置检查 ----------
step "0/4 前置检查"
[ "$(id -u)" = 0 ] || { echo "需要 root（写 /usr/local/bin、/usr/share/nginx、kill 服务）" >&2; exit 1; }

is_elf() {  # 判断文件是否 ELF（避免把软链/脚本误当 Go 二进制改名）
  [ -f "$1" ] || return 1
  local magic
  magic=$(od -An -tx1 -N4 "$1" 2>/dev/null | tr -d ' \n')
  [ "$magic" = "7f454c46" ]
}

port_up() {
  if command -v ss >/dev/null 2>&1; then ss -ltn 2>/dev/null | grep -q ":${PORT} "
  else curl -s -m 2 "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; fi
}

if [ -e "$GO_BIN" ] || [ -L "$GO_BIN" ]; then
  if [ -L "$GO_BIN" ]; then
    warn "$GO_BIN 是软链（不是预期中的 Go 二进制）——跳过改名，请人工确认："
    warn "  readlink -f $GO_BIN"
    RENAME=0
  elif is_elf "$GO_BIN"; then
    info "发现 Go 二进制：$GO_BIN ($(du -h "$GO_BIN" | cut -f1) ELF)"
    RENAME=1
  else
    warn "$GO_BIN 存在但不是 ELF——跳过改名，请人工确认文件类型"
    RENAME=0
  fi
else
  info "$GO_BIN 不存在（从未预装或已改名）"
  RENAME=0
fi
[ -e "$NEW_BIN" ] && info "$NEW_BIN 已存在（此前已改名过）"

# ---------- 1/4 修脚本引用 ----------
step "1/4 修正环境脚本路径引用"
EDITED=0
RENAMED_NOW=0
for f in "${SCRIPTS[@]}"; do
  if [ ! -f "$f" ]; then info "跳过（不存在）：$f"; continue; fi
  n=$(grep -c "/usr/local/bin/aishell" "$f" || true)
  if [ "$n" = 0 ]; then info "无需修改：$f"; continue; fi
  sed -i 's|/usr/local/bin/aishell|/usr/local/bin/hash|g' "$f"
  m=$(grep -c "/usr/local/bin/aishell" "$f" || true)
  [ "$m" = 0 ] || { echo "   编辑后仍有残留引用（$f 剩 $m 处），中止" >&2; exit 1; }
  info "已改 $n 处：$f"
  EDITED=$((EDITED + 1))
done
# pty-handler 的识别逻辑自检：改名后靠 endsWith('hash') 分支识别 Go 工具。
# 本环境两个版本都带该分支；若别的镜像没有，工具仍能跑但少了专用终端环境
# （PS1 清理/HASH_SHELL），只提示不阻断。
for f in "${SCRIPTS[@]}"; do
  case "$f" in
    *pty-handler.mjs)
      grep -q "endsWith('hash')" "$f" 2>/dev/null \
        || warn "$f 缺少 endsWith('hash') 识别分支，hash 终端环境变量可能不生效（功能性提示）"
      ;;
  esac
done

# ---------- 2/4 改名二进制 ----------
step "2/4 改名 Go 二进制"
if [ "$RENAME" = 1 ]; then
  if [ -e "$NEW_BIN" ]; then
    warn "$NEW_BIN 已存在且 $GO_BIN 也在——异常状态，请人工处理，跳过改名"
  else
    mv "$GO_BIN" "$NEW_BIN"
    info "已改名：$GO_BIN → $NEW_BIN"
    RENAMED_NOW=1
  fi
else
  info "无需改名（不存在/已改/类型不符）"
fi

# ---------- 3/4 重启 skill-hub ----------
step "3/4 重启 skill-hub（让新路径进内存）"
HUB_PIDS=$(pgrep -f "skill-hub\.mjs" || true)
CHANGED=$((EDITED + RENAMED_NOW))
if [ "$CHANGED" = 0 ]; then
  info "本轮无任何改动——跳过重启（幂等 no-op，不惊动在跑的会话）"
elif [ -z "$HUB_PIDS" ]; then
  info "skill-hub 未在运行——无需重启"
else
  # 统计将被终止的网页终端会话（诚实披露影响面）
  SESS=$(pgrep -f "^(/usr/local/bin/aishell|/usr/local/bin/hash)" || true)
  [ -n "$SESS" ] && warn "重启将终止以下网页终端会话：$(echo "$SESS" | tr '\n' ' ')"
  WATCHDOG=$(pgrep -f "/bin/bash /start_docker.sh" || true)
  kill $HUB_PIDS 2>/dev/null || true
  if [ -n "$WATCHDOG" ]; then
    info "已 kill skill-hub（$HUB_PIDS），等待看门狗自动拉起（5s 轮询 $PORT）"
    OK=0
    for _ in $(seq 1 30); do port_up && { OK=1; break; }; sleep 1; done
    [ "$OK" = 1 ] && info "看门狗已拉起，端口 $PORT 就绪" \
                    || { echo "   30s 后 $PORT 仍未就绪，请人工检查 /var/log/skill-hub.log" >&2; exit 1; }
  else
    warn "看门狗未运行——按同款命令行手动拉起"
    nohup /usr/local/nodejs/bin/node /usr/share/nginx/html/scripts/skill-hub.mjs serve >> /var/log/skill-hub.log 2>&1 &
    OK=0
    for _ in $(seq 1 30); do port_up && { OK=1; break; }; sleep 1; done
    [ "$OK" = 1 ] && info "手动拉起成功，端口 $PORT 就绪" \
                    || { echo "   手动拉起失败，请检查 /var/log/skill-hub.log" >&2; exit 1; }
  fi
fi

# ---------- 4/4 验证报告 ----------
step "4/4 验证"
FAIL=0
# a) 老路径引用清零（全 nginx 目录扫描）
LEFT=$(grep -rl "/usr/local/bin/aishell" /usr/share/nginx 2>/dev/null || true)
if [ -z "$LEFT" ]; then info "PASS: 环境脚本无 /usr/local/bin/aishell 残留引用"
else echo "   FAIL: 残留引用：$LEFT" >&2; FAIL=1; fi
# b) Go 工具在新路径可用
if [ -e "$NEW_BIN" ]; then
  V=$(timeout 5 "$NEW_BIN" --version 2>/dev/null | head -1 || true)
  if [ -n "$V" ]; then info "PASS: Go 工具可用（全路径）：$V"
  else echo "   FAIL: $NEW_BIN --version 无输出" >&2; FAIL=1; fi
else info "SKIP: $NEW_BIN 不存在（本机无 Go 工具，属正常）"; fi
# c) skill-hub 存活
if port_up; then info "PASS: skill-hub 监听 $PORT"
else echo "   FAIL: $PORT 未监听" >&2; FAIL=1; fi
# d) 命令名归属（login shell 语义）
AIS=$(bash -lc 'command -v aishell' 2>/dev/null || true)
if [ -n "$AIS" ]; then
  info "PASS: aishell → $AIS"
  V2=$(bash -lc 'aishell --version 2>/dev/null | tail -1' || true)
  [ -n "$V2" ] && info "      版本：$V2（AI Shell 产品应为 0.2.x-alpha）"
else
  info "OK: aishell 命令名已释放（当前无指向；安装 AI Shell 后由 ~/.local/bin/aishell 接管）"
fi

printf '\n'
if [ "$FAIL" = 0 ]; then
  echo '✅ 完成。提示：bash 里敲 hash 命中的是 shell 内建（哈希表命令）；运行 Go 工具用全路径 /usr/local/bin/hash。'
else
  echo "❌ 有 $FAIL 项失败，见上。" >&2
  exit 1
fi
