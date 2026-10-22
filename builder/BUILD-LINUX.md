# Build environment: mirror prefetch (China network)

## 0. 改码前后（每个会话的第一分钟）

- **改码前**：读 `docs/spec/` 下相关规范（`dset-patch-law`、`base-upgrade-law`、
  `release-pipeline`——AGENTS.md 索引的 git 跟踪正本）。改码的游戏规则在那里；
  本文只管构建与发版。
- **改完**：类型检查 + 相关测试（vitest，分钟级）过了才算交付。验证分两层——
  改**产品代码**跑单测/类型检查；改**构建体系**才跑全链（release.sh，
  ~45 分钟）。别用错层：单测红的改动构建也会绿（构建只验证打包，不验证逻辑）。
- **发版开放给任何会话**：谁修谁发，`/release` 一条命令走到底。安全闸是
  流程门——check 11 项、publish 三方 sha、latest 必须手测后由你亲口说
  "传latest"。半成品上不了公网靠这些，不靠角色隔离。

---

The official packaging chain downloads three asset classes that do NOT honor
the Electron/pnpm mirror variables. On a China-network build machine each one
is a flaky direct international connection; every failure costs a full chain
restart. Prefetch into the official content-addressed caches instead —
checksums are verified by the chain itself, so a byte-identical mirror copy is
indistinguishable from the original.

| Asset | Source | Mirror | Cache location |
|---|---|---|---|
| Electron zip | github releases | `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` (supported natively) | `.desktop-build/downloads/<sha256>` |
| Node runtime | nodejs.org/dist | `https://mirrors.huaweicloud.com/nodejs/…` | `.desktop-build/downloads/<nodeSha256>` |
| Python runtime | github (python-build-standalone) | (no CN mirror; local proxy or retry) | `.desktop-build/downloads/<pythonSha256>` |
| Python wheels | files.pythonhosted.org | `pip download --index-url https://repo.huaweicloud.com/repository/pypi/simple/` (exact pins from `scripts/primary-runtime/lock.json`), verify sha256, place at `downloads/<wheelSha256>` | `.desktop-build/downloads/<wheelSha256>` |

Verified 2026-10-10: node 24.21.0 and all 13 wheels landed byte-identical
from Huawei Cloud mirrors; the chain's own sha256 checks passed on every hit.

## arm64 build machine (openEuler 22.03, added 2026-10-13)

Same recipe, arm64 values — full walkthrough and first-build field lessons
in [docs/arm64-build-guide.md](../docs/arm64-build-guide.md). Extract the
exact lock values from `scripts/primary-runtime/lock.json`
`targets["linux-arm64"]` (never hand-copy them):

| Asset | arm64 source | Notes |
|---|---|---|
| Electron zip | npmmirror (auto via `ELECTRON_MIRROR`) | `electron-v44.0.0-linux-arm64.zip` verified downloadable |
| Node 24.21.0 | `mirrors.huaweicloud.com/nodejs/v24.21.0/node-v24.21.0-linux-arm64.tar.gz` | sha256 `724282c3…` verified byte-identical to the lock |
| Python 3.12.14 aarch64 | github python-build-standalone only — **no CN mirror** | proxy or download-on-x64 + scp, then rename to `<sha256>` |
| aarch64 wheels | `pip download --index-url https://repo.huaweicloud.com/repository/pypi/simple/` (exact pins from the lock) | verify sha256 before renaming into place |

Two arm64-specific traps on top of the x64 ones:

- **Never copy the x64 machine's `downloads/` cache** — it holds x64
  binaries, and the cache is sha256-addressed, so arm64 files never hit
  those names anyway; copying wastes disk and proves nothing.
- **openEuler has no Node 24 in its repos** — install Node via the
  huaweicloud binary tarball (dnf/yum system, not apt; see the runbook).

The plugins repo must be `pnpm install`-ed once on the arm64 host so the
closure's native subpackages (keyring et al.) materialize as arm64
variants — the x64 store cannot be reused for them.

Proxy traps on this machine (recorded for CI runners):

- `ALL_PROXY`/`all_proxy` (lowercase) survives `env -u https_proxy -u http_proxy`
  and silently redirects everything to a dead local proxy — always clear all
  six forms when bypassing.
- `ELECTRON_RUN_AS_NODE=1` in an agent shell turns the packaged Electron into
  a plain Node and makes app flags "bad option" — unset it in every launch
  wrapper. The practical fix when your shell carries it (VS Code integrated
  terminals inherit it): wrap the one command, not the session —
  `env -u ELECTRON_RUN_AS_NODE bash builder/release/release.sh <subcommand>`;
  `release.sh check` item 2 names it and FAILs until you do.
- **Worktree relocation (2026-10-13, Windows line)**: moved to
  [BUILD-WIN.md](BUILD-WIN.md) §7 — the Windows build entry absorbed the
  Windows-side knowledge (worktree keep path, cache-copy-on-relocation).
- The keep path default is the project sibling
  `<dist-repo>/../aishell-base-worktree` (8.3 short-name avoidance); the
  content-addressed cache lives INSIDE the worktree
  (`apps/desktop/.desktop-build/downloads/`), so a path change means a cold
  cache — copy the old `downloads/` over first (`cp -n`, filenames are
  sha256, idempotent).

## Verify-battery close leg (added 2026-10-17, D17)

- `python-xlib` is a battery dependency for the V-close leg (the X11
  `WM_DELETE_WINDOW` delivery simulates the user clicking X). Missing → the
  leg fails LOUD, never silently skips. Install:
  `pip3 install --break-system-packages -i https://pypi.tuna.tsinghua.edu.cn/simple python-xlib`
- WSLg specifics the leg encodes: Weston ignores `_NET_CLOSE_WINDOW`
  (unsupported) — always deliver `WM_DELETE_WINDOW` to the content window;
  the real window's WM_CLASS is `deepseek-ai-dsh-desktop` (no `@` prefix; the
  `@deepseek-aidsh-desktop` 10x10 window is a Chromium message window).
- Desktop-entry law (alpha.32): the `StartupWMClass=` stamped by install.sh
  and the launcher's two upgrade-chain heredocs must be this same
  `deepseek-ai-dsh-desktop` — the window class, NOT the `@`-prefixed binary
  filename. The taskbar associates a running window with its .desktop entry
  by that class; a mismatched value leaves the window unclaimed and GNOME
  shows the generic gear icon instead of the brand logo (found on a real VM
  install, 2026-10-20 — the knowledge above existed but never reached the
  desktop-entry writers).

## Battery virtual display (2026-10-18, 4th WSL black-screen incident)

- `xvfb-run` (package `xvfb` / `xorg-x11-server-Xvfb`) is a battery
  dependency for BOTH linux targets — `release.sh battery` wraps verify.sh
  in `xvfb-run -a` so the app launches draw on an in-memory virtual display
  and never reach the host GPU (WSLg GPU-paravirtualization black-screen
  class; twice in one day on a WSL host, including a foregrounded run with
  the host idle). `release.sh check` item 7 FAILs when it is missing.
- `python-xlib` is gated by the SAME check item (python3 must import
  Xlib) — without the gate a missing install surfaces only ~20 min into a
  battery run: verify.sh fails the V-close leg and exits before the
  update scenario ever runs. Install:
  `pip3 install --break-system-packages -i https://pypi.tuna.tsinghua.edu.cn/simple python-xlib`
- The V-close leg works under xvfb (WM_DELETE_WINDOW via python-xlib goes
  straight to the content window — no window manager involved).
- xvfb does NOT compose with verify.sh's `--offline` (netns): the X socket
  is unreachable inside the namespace. The battery never runs `--offline`;
  a manual offline verify stays BARE (no xvfb wrapper).
- **The Wayland channel must be closed alongside xvfb, and unsetting
  `WAYLAND_DISPLAY` is NOT enough (2026-10-18)**: `xvfb-run` swaps only
  `DISPLAY` — WSLg's `WAYLAND_DISPLAY` survives it, GTK tools (zenity)
  try Wayland before X11, and the launcher upgrade chain's dialog escaped
  to the REAL host screen that way during a battery run (every Electron
  window stayed virtual — Electron rides X11). The first cure, `env -u
  WAYLAND_DISPLAY`, proved insufficient by the SAME law: libwayland falls
  back to the DEFAULT socket name `wayland-0` under `XDG_RUNTIME_DIR`
  when the variable is unset, and WSLg always provides it — a scrubbed
  test still flashed a dialog on the host screen. The complete fence is
  `env -u WAYLAND_DISPLAY GDK_BACKEND=x11 xvfb-run -a …` (GDK_BACKEND=x11
  skips the GTK Wayland backend entirely; the unset covers non-GTK
  libwayland consumers). `release.sh` applies both; a manual verify on a
  WSLg host needs the same pair when a leg spawns GTK. And an X11
  window-tree snapshot CANNOT see Wayland windows — "no new X window" is
  not "no new window"; the human at the screen is the ground truth.
