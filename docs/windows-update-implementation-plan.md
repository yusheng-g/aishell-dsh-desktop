# Windows 更新机制——最终开发方案

> 2026-10-20 · 本文是 [windows-update-design.md](./windows-update-design.md) 的施工落地版：把设计转成可执行的任务分解 + 验证方法。设计依据与决策推导见设计文档，本文不重复，只给"做什么、怎么做、怎么验证"。
>
> 前置：U0 阶段 = [windows-build-design.md](./windows-build-design.md) §11 W1（NSIS unsigned 产物真实可装可跑）证据构建绿。本方案在 U0 之上推进更新能力。

---

## 0. 施工总览

| 维度 | 内容 |
|---|---|
| 目标 | Windows 产物具备与 Linux 对等的更新能力：发现 → 用户决策 → 升级执行 → 验证 → 发布 |
| 范围 | P0（一个发布内聚完成）：升级链 + CLI/菜单接线 + 验证 update 场景 + 发布链 win-x64 真实现。P1（独立可延期）：应用内启动询问 + declined 语义 |
| 不做 | 复用 dsh 原生 electron-updater（四重绑定，已否决——见设计文档 §0）；blockmap 差分下载（底座无关代价，W-U14）；macOS 更新（独立平台线） |
| D-set 影响 | 计数不变（D=17）。全部走 D14 单 patch rev + 发行层文件（builder/update、builder/launcher 不进官方源审计） |
| 守法 | [dset-patch-law](./spec/dset-patch-law.md) fold-first law（D14 加 hunk 而非新 D）；[base-upgrade-law](./spec/base-upgrade-law.md) 升级面清单（update 链是面之一，但本次不动 base tag，不触发）；[AGENTS.md](../AGENTS.md) 两副本同步法（若立新法） |

---

## 1. 任务分解（P0 七任务，依赖序）

### 任务 T1：aishell-update.mjs 状态目录外移

**做什么**：把 Windows 的状态目录（通道/缓存/staging/declined）从安装目录外移到 `%USERPROFILE%\.aishell\update-state\`，Linux 路径不变。

**改哪个文件**：[builder/update/aishell-update.mjs](../builder/update/aishell-update.mjs)

**具体改动**：
```js
// 现状：cacheDir/stagingDir/channel 全锚 installRoot()（= Windows 的 %LOCALAPPDATA%\Programs\AI Shell）
// 改为：win32 走 stateDir()，linux 保持原样
function stateDir() {
  return process.platform === 'win32'
    ? join(process.env.USERPROFILE, '.aishell', 'update-state')
    : join(installRoot(), '.aishell-update')
}
function cacheDir() { return stateDir() }
function stagingDir() { return join(stateDir(), 'download') }
function channel() {
  const f = join(stateDir(), '.release-channel')
  return existsSync(f) ? readFileSync(f, 'utf8').trim() || 'latest' : 'latest'
}
```

**为什么**：NSIS 升级会触发旧 uninstaller 清理安装目录，状态放那里会被抹掉（Linux 同型事故实录，aishell-update.mjs:37-50 注释）。Windows 无存量用户（publish 未上线），一次定型无迁移负担。

**验证**：
- [ ] `node --test builder/update/update.test.mjs` 全绿（新增 stateDir 分支测试：channel 默认 latest、declined 读写、win32 路径正确）
- [ ] Linux 行为零变化（分支只在 win32 走新路径，linux 路径不变——grep 确认无回归）
- [ ] 手测：在 Windows 安装产物上跑 `aishell-update.mjs check`，确认 `cache.json` 落在 `%USERPROFILE%\.aishell\update-state\` 而非安装目录

**风险**：低。纯路径分支，Linux 不受影响。

---

### 任务 T2：aishell-upgrade.mjs Windows 升级链（核心，~300 行）

**做什么**：新建 Windows 升级执行链，九步（含阶段 0 任务保护由 D14 hunk 承担，本模块负责步骤 1-9）。

**新增文件**：`builder/update/aishell-upgrade.mjs`

**实现骨架**（关键函数签名，完整逻辑见设计文档 §4.1）：
```js
#!/usr/bin/env node
// aishell-upgrade.mjs — Windows upgrade chain (A3 Windows leg).
// Runs in ELECTRON_RUN_AS_NODE mode against the packaged Electron binary,
// same invocation form as aishell-update.mjs / the preinstaller.
import { spawnSync, spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, statfsSync } from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { parseFeed, isUpdateNewer, resolveTargetUrl } from './update-lib.mjs'

const resourcesDir = () => dirname(dirname(fileURLToPath(import.meta.url)))
const installRoot = () => { /* 同 aishell-update.mjs 的 NSIS 布局走法 */ }
const stateDir = () => join(process.env.USERPROFILE, '.aishell', 'update-state')
const exeName = () => basename(process.execPath)  // ★ 不硬编码 "AI Shell.exe"

// 步骤 1：check --json --force（复用 update-lib + 同款 fetch 契约）
async function checkForUpdate() { /* 返回 {version, url, sha256} 或 null 或 throw */ }

// 步骤 2：保存原通道
function readOrigChannel() { /* 读 stateDir/.release-channel，不存在=latest */ }

// 步骤 3：语言判定
function resolveLocale() { /* 读 profile cordis.patch.yml preference → Intl fallback */ }
function buildMessages(locale) { /* T_* 双语文案表，对齐 Linux launcher */ }

// 步骤 5：进程检测/关闭（任务保护已在 D14 hunk 完成 Host 优雅关停）
function runningInstances() {
  // tasklist /FI "IMAGENAME eq <exeName()>" /FO CSV /NH → PID 列表
  // ★ 排除 process.pid（IM 杀法会自杀——决策四）
}
function askClose(messages) { /* 有终端: readline；无终端: powershell MessageBox → 6=yes 7=no */ }
function killTree(pid) { /* taskkill /PID <pid> /T /F */ }

// 步骤 6：下载 + sha256 校验
async function downloadWithProgress(url, expectedSha256, messages) {
  /* 流式 fetch + 增量 hash + 进度输出（有终端 console /r；无终端 progress.txt + ps1 进度窗）
     校验通过才落盘 + ready.json；失败不落盘 */
}

// 步骤 7：NSIS /S 原地重装
function runInstaller(exePath) { /* spawnSync(exePath, ['/S']) + 退出码 */ }

// 步骤 8：验证 + 通道恢复
function verifyInstalled(newVersion) { /* 重读 installRoot/resources/aishell-version == newVersion */ }
function restoreChannel(origChannel) { /* E1 belt-and-braces */ }

// 步骤 9：relaunch
function relaunch() { /* detached spawn + 3×4s 存活探测 */ }

// 主流程：checkForUpdate → readOrigChannel → resolveLocale → 钉版URL → 进程检测/询问 → 下载校验 → 安装 → 验证 → relaunch
```

**关键实现点**（每条都对应一个 field 教训或三审发现）：
- `exeName()` 用 `basename(process.execPath)` 自解析，不硬编码——防 productName 变更牵连
- `runningInstances()` 必须排除 `process.pid`——升级链自身就是 AI Shell.exe，taskkill /IM 会自杀
- `askClose()` 有终端用 readline、无终端用 PowerShell MessageBox（`%ERRORLEVEL%` 区分 6=yes/7=no）
- `AISHELL_UPGRADE_ACK=1` 时跳过询问直接杀（菜单"下载更新"点击=已在前置确认同意停止任务）
- `downloadWithProgress` 校验失败 buffer 从不写盘（无半装）
- `runInstaller` 等待退出码，非零=失败
- `verifyInstalled` 装完重读 aishell-version 自证（防 NSIS 静默失败假成功）
- `relaunch` 3×4s 重试等单实例锁释放（D8，Linux 同款锁竞态实测存在）

**验证**：
- [ ] `node --check builder/update/aishell-upgrade.mjs` 语法通过
- [ ] 单元测试（新增 `builder/update/aishell-upgrade.test.mjs`）：
  - [ ] `runningInstances()` 解析 tasklist CSV 正确、排除自身 PID
  - [ ] `downloadWithProgress()` sha256 校验失败时不落盘
  - [ ] `resolveLocale()` 读 cordis.patch.yml preference 正确（entry-aware）
  - [ ] `compareSemver` 降级保护（复用 update-lib，已有测试）
- [ ] 集成验证（T7 的 verify-win.ps1 -Update 场景覆盖端到端）

**风险**：中。核心新代码，但逻辑与 Linux 链同构（九步对齐），可对照实现。

---

### 任务 T3：aishell.cmd 改造（三个拦截）

**做什么**：给现有 aishell.cmd 加 --version 拦截、后台 notice、upgrade 转发三个拦截，对齐 Linux launcher 行为。

**改哪个文件**：[builder/launcher/aishell.cmd](../builder/launcher/aishell.cmd)（87 行 → 约 130 行）

**具体改动**（见设计文档 §4.2 完整代码）：
- 新增路径变量 `UPDATE`/`UPGRADE`/`VERSION_FILE`（沿用 %~dp0 相对走法，三个 `..` 到 resources/）
- `--version` 拦截：type 版本文件 + 跑完 check（上限 20s）+ exit 0
- 非 upgrade 子命令：`start "" /b` 后台跑 check（不等待，abandoned-subshell 语义）
- upgrade 子命令：转发到 `%UPGRADE%` upgrade

**为什么**：
- --version：官方 CLI 答底座版本 0.2.1-rc.2，用户需要的是 dist 版本（PRD AC4 明确点名 --version）
- 后台 notice：让 CLI 用户看到新版提示（Linux 同款，沉默=不打扰）
- upgrade：入口转发，业务逻辑零进 batch（决策一）

**验证**：
- [ ] batch 语法正确（`cmd /c aishell.cmd` 不报错）
- [ ] `aishell --version` 输出 dist 版本（非底座版本）+ 后台 check 不阻塞
- [ ] `aishell upgrade` 转发到 aishell-upgrade.mjs（exit code 传递正确）
- [ ] `aishell web` 仍正常（现有 --port 0 注入逻辑不受影响）
- [ ] batch 陷阱防复发：拦截判断顶层独立 if（不用嵌套块，parse-time 展开会让块内 set 对同块 if not defined 不可见——HAS_PORT workaround 教训）

**风险**：低。纯转发，业务逻辑在 .mjs。

---

### 任务 T4：D14 patch 新增 win32 hunk（含任务保护前置）

**做什么**：给 first-party-update-menu.patch 的「下载更新」spawn 加 win32 分支，**且分支在 spawn 前必须先做任务保护**（三审发现的核心修复）。

**改哪个文件**：[builder/dset/first-party-update-menu.patch](../builder/dset/first-party-update-menu.patch)（加一个 hunk）+ [builder/dset/MANIFEST.md](../builder/dset/MANIFEST.md)（D14 条目更新一句话）

**具体改动**（见设计文档 §4.3 完整代码）：
```ts
if (choice.response === 0) {
  const { spawn } = await import('node:child_process')
  if (process.platform === 'win32') {
    // ★ 任务保护前置（镜像官方 beforeRestart main.ts:591-638）
    const host = backend.host
    if (host !== undefined) {
      const active = await host.updateTasks('inspect')
      if (active) {
        // 弹停止确认（updateActiveTasks 文案 + stopTasks/later 按钮）
        const confirm = await ordinaryMessageBox({...})
        if (confirm.response !== 0) return  // 用户选择稍后
      }
      await host.updateTasks('lock')
      try {
        await platformView.closeAndWait()
        await backend.stop()  // 优雅关停 Host
      } catch (error) {
        await host.updateTasks('unlock').catch(() => undefined)
        throw error
      }
    }
    // Host 已关停 → spawn 升级链处理残留 Electron 壳
    const cmd = join(process.resourcesPath, 'runtime', 'cli', 'bin', 'aishell.cmd')
    const child = spawn('cmd.exe', ['/d', '/s', '/c', `"${cmd}" upgrade`], {
      detached: true, stdio: ['ignore', 'ignore', 'ignore'],
      windowsVerbatimArguments: true,
      env: { ...process.env, AISHELL_UPGRADE_ACK: '1', AISHELL_FROM_WRAPPER: undefined } })
    child.unref()
  } else {
    // Linux 原路径不动
    const launcher = join(process.resourcesPath, 'aishell-launcher', 'aishell')
    const child = spawn(launcher, ['upgrade'], { detached: true, stdio: ['ignore', 'inherit', 'inherit'],
      env: { ...process.env, AISHELL_UPGRADE_ACK: '1', AISHELL_FROM_WRAPPER: undefined } })
    child.unref()
  }
}
```

**为什么**：
- **任务保护是硬前置**（三审 W-U15）：不保护就 spawn 升级链 = 硬杀 Host 丢用户工作。Host IPC 只有 app 活着时可达，所以必须在 D14 hunk 里做、spawn 之前
- `spawn('.cmd')` 裸调用 Node 20+ EINVAL（CVE-2024-27980 后强制 shell）→ 必须经 cmd.exe /c
- ACK=1 语义精确化：已在前置确认同意停止活跃任务
- **D-set 计数不变**：D14 的 rev 演进（fold-first law 直接应用），非新 D

**验证**：
- [ ] patch 在干净 rc.2 worktree 上 `git apply --check` 通过（无冲突）
- [ ] apply 后 `git diff --stat` 文件数与 MANIFEST 审计行一致（AC9）
- [ ] 打包后 asar 内 lib/main.js 含 win32 分支（grep 验证）
- [ ] Linux 行为零变化（else 分支原路径不动）
- [ ] **任务保护断言**（T7 的 verify U5 腿覆盖）：菜单授权路径先经 host.updateTasks inspect → 有任务弹停止确认 → 同意 → backend.stop 优雅关停 → 才 spawn 升级链

**风险**：中。patch rebase 是 D-set 维护点，但 fold 进 D14（非新 patch）按 fold-first law 是正确归属。

---

### 任务 T5：cli.mjs injectUpdatePreChain 追加 aishell-upgrade.mjs

**做什么**：构建期把 aishell-upgrade.mjs 一起 staging 到 extraResources 注入点，随 aishell-update.mjs 封进 exe。

**改哪个文件**：[builder/cli.mjs](../builder/cli.mjs)（injectUpdatePreChain 函数加 2 行）

**具体改动**：
```js
function injectUpdatePreChain(args) {
  if (args.target !== 'win-x64') return
  const targetRoot = join(args.keep, 'apps/desktop', '.desktop-build', 'targets', 'win-x64')
  if (!existsSync(join(targetRoot, 'aishell-payload'))) throw new Error('pre-chain payload missing')
  writeFileSync(join(targetRoot, 'aishell-version'), `${args.dist}\n`)
  const updateDir = join(targetRoot, 'aishell-update-src')
  rmSync(updateDir, { recursive: true, force: true })
  mkdirSync(updateDir, { recursive: true })
  cpSync(join(HERE, 'update', 'aishell-update.mjs'), join(updateDir, 'aishell-update.mjs'))
  cpSync(join(HERE, 'update', 'update-lib.mjs'), join(updateDir, 'update-lib.mjs'))
  cpSync(join(HERE, 'update', 'aishell-upgrade.mjs'), join(updateDir, 'aishell-upgrade.mjs'))  // ★ 新增
  record(`  update (pre-chain): aishell-version + aishell-update-src staged for NSIS seal`)
}
```

**为什么**：aishell-upgrade.mjs 与 aishell-update.mjs 同目录（resources/aishell-update/），复用 D13 patch 现有 extraResources 注入点（`to: 'aishell-update', filter: ['**/*']` 目录级复制，新文件自动带上），零新 patch。

**验证**：
- [ ] 构建 win-x64 产物后，`resources/aishell-update/` 含三个文件：aishell-update.mjs、update-lib.mjs、aishell-upgrade.mjs
- [ ] build-log.txt 含 `update (pre-chain): aishell-version + aishell-update-src staged`
- [ ] 产物尺寸无异常增长（aishell-upgrade.mjs ~10KB，可忽略）

**风险**：低。2 行 cpSync，复用现有注入点。

---

### 任务 T6：发布链 win-x64 适配（release.sh）

**做什么**：把 release.sh 对 win-x64 的 battery/publish 占位（exit 1）改真实现，PE magic 检查分支。

**改哪个文件**：[builder/release/release.sh](../builder/release/release.sh)

**具体改动**（三处，见设计文档 §4.7）：

**① publish_verify_dir 的 magic 检查按 target 分支**：
```bash
case "$tar_name" in
  *.tar.gz) magic_want="1f8b" ;;   # gzip
  *.exe)    magic_want="4d5a" ;;   # PE (MZ)
esac
[ "$magic" = "$magic_want" ] || { echo "FAIL: pull-back $d/$tar_name magic $magic, expected $magic_want" ...; }
```

**② battery 的 win-x64 分支**（镜像 arm64 manual mode）：
```bash
print_win_manual() {
  cat <<EOF
battery: win-x64 MANUAL MODE — on the Windows machine:
  powershell -ExecutionPolicy Bypass -File builder/verify/verify-win.ps1 -Installer <exe> -Update <standin> [-Previous <旧版 exe>]
（产物 + 假 OBS 材料从 builder/out/<V>/ 拷到 Windows 机；-Previous 从 builder/out/ 前版目录自动探测）
EOF
}
```

**③ publish 的 win-x64 分支**：占位改真实现。publish 本身平台无关（hcloud obs cp + curl 拉回 + python3 json），从 Linux 机发布（arm64 既有模式）。上传行已带 `-threshold=419430400`（d415f49），win-x64 复用。

**为什么**：
- gzip magic `1f8b` 对 exe 必 FAIL（exe 是 PE 头 `MZ`=`4d5a`）——现有 publish_verify_dir 直接用会误判
- battery 必须在 Windows 机跑（verify-win.ps1 安装并执行产物 exe，无交叉执行）
- publish 从 Linux 机跑（hcloud CLI 无 Windows 版，arm64 既有 manual-mode 模式）

**验证**：
- [ ] `release.sh check --target win-x64` 不再因 win-x64 占位失败（check 项 7 的 warn 保留——证据构建未完成前仍提示风险）
- [ ] `release.sh battery <V> --target win-x64` 打印 manual mode 指引（不从 Linux 机跑 verify）
- [ ] `release.sh publish <V> --target win-x64 --yes`（在产物就绪前提下）完成 OBS 上传 + 公网拉回三方核对 + refresh-feeds
- [ ] PE magic 检查：下载 exe 后 `od -An -tx1 -N2` 前两字节 = `4d 5a`
- [ ] 双架构合并 law 生效：win-x64 后发吸收 OBS 已有 feed 的 linux targets（保先发 releasedAt）

**风险**：中。首次真实 OBS 发布 win-x64，必须等 T7 battery 绿。

---

### 任务 T7：verify-win.ps1 -Update 场景（九腿）

**做什么**：给 verify-win.ps1 加 -Update 参数和九个验证腿，镜像 verify.sh --update 的设计。

**改哪个文件**：[builder/verify/verify-win.ps1](../builder/verify/verify-win.ps1)（+~230 行）

**腿清单**（见设计文档 §4.6 完整表）：

| # | 腿 | 断言 | 覆盖风险 |
|---|---|---|---|
| U0 | preserved-profile 升级腿（-Previous 有时必跑，seed-first） | 旧版 setup.exe 先装先播种 profile → 同 %USERPROFILE% 装新版 → Host ready 判绿；update-state 状态跨 NSIS 升级存活；D12 PATH/ownership marker 幂等重装完好 | base-upgrade-law §2 |
| U1 | 安装当前版 → aishell upgrade（feed=latest 同版） | 「已是最新」exit 0；staging 无残留 | 降级保护 |
| U2 | 伪造更低版本目录 → 装旧版 → aishell upgrade | 版本翻转；aishell --version==新版；数据 canary 存活；PATH/marker 完好；通道保持 | 升级主路径 |
| U3 | 二次 upgrade（已最新） | no-op，无下载无安装 | 幂等 |
| U4 | 运行中实例 + 终端询问拒绝 | 「已取消」exit 0；旧版完好；app 未被杀 | 用户决策 |
| U5 | 运行中实例 + ACK=1 + **活跃任务** | app 树被杀；升级完成；relaunch 存活；**任务保护断言**：先经 host.updateTasks inspect → 停止确认 → backend.stop 优雅关停 → 任务数据不丢 | W-U15 任务保护 |
| U6 | netcut：杀 HTTP 服务 → upgrade | 干净失败 exit≠0；旧版完好可启动；staging 清空；不落半装 | W-U1 半装防线 |
| U7 | sha 篡改（feed 与 sidecar 不一致） | 校验失败，exe 不落盘不执行；旧版完好 | 校验防线 |
| U8 | P1 落地后：declined 场景 | 启动询问不再现该版本；菜单可再查 | P1 declined |

**假 OBS 搭法**：standin 根下 `pkg/<V>/ + pkg/latest/`（exe + .sha256 + update.json，与 release.sh battery 的 /tmp 替身同构）；HTTP 服务用 `python -m http.server <port>` 或 PowerShell `HttpListener`；升级链侧 `AISHELL_BUCKET_BASE=http://127.0.0.1:<port>/pkg` 传入。

**为什么**：U0/U5/U6 是 Windows 特有风险的直接覆盖——状态外存布局（U0）、自杀式 taskkill 回归（U5）、半装防线（U6）。U0 的 seed-first 顺序法对齐 verify.sh `e043de9` 重排（主流程后 seed 测的是降级，非发布阻断路径）。

**验证**（meta——验证方法本身的有效性）：
- [ ] 九腿全部可执行（不因环境缺失跳过）
- [ ] U5 的任务保护断言可观测（Host 日志或 IPC 痕迹证明 inspect/lock/stop 序列执行）
- [ ] U6 的 netcut 干净（杀 HTTP 服务后 upgrade 不挂起、不半装）
- [ ] -Previous 自动探测从 builder/out/ 前版目录正确取旧版 exe
- [ ] battery 接线：release.sh cmd_battery 的 win-x64 分支调用本脚本 + -Update + -Previous

**风险**：中。PowerShell + Electron + NSIS 三方交互，U5/U6 实测调优可能耗时。

---

## 2. 依赖序与里程碑

```
T1（状态外移，独立）────────────────┐
T2（升级链，依赖 T1 的 stateDir）──┤
T3（aishell.cmd，依赖 T2 的模块）──┤
T4（D14 hunk，依赖 T2/T3 的路径）──┼──→ T7（verify -Update，端到端）──→ T6（发布链）──→ 首个带更新能力的 win-x64 alpha 发布
T5（cli.mjs 封包，依赖 T2）────────┘
```

- T1/T2/T3/T4/T5 可并行启动（T1 最先，T2 依赖 T1 的 stateDir 函数签名，其余依赖 T2 的模块存在）
- T7 是端到端验证，必须在 T1-T5 全部落地后跑
- T6 发布链必须等 T7 battery 绿（base-upgrade-law §2：升级腿绿了才允许 publish latest）

**里程碑**：
- **M1**（T1-T5 完成）：本机构建带更新能力的 win-x64 产物，aishell --version/upgrade 可跑
- **M2**（T7 绿）：verify-win.ps1 -Update 九腿全绿（含 U0 升级腿 + U5 任务保护 + U6 netcut）
- **M3**（T6 + 首发布）：首个带更新能力的 win-x64 alpha 发布到 OBS pkg/<V>/ + latest/

---

## 3. 验证方法总览

### 3.1 单元测试（每个任务自验）

| 任务 | 测试文件 | 覆盖 |
|---|---|---|
| T1 | builder/update/update.test.mjs（扩展） | stateDir 分支、channel 默认、declined 读写 |
| T2 | builder/update/aishell-upgrade.test.mjs（新增） | runningInstances CSV 解析+排除 PID、downloadWithProgress 校验失败不落盘、resolveLocale cordis.patch.yml 解析 |
| T3 | 手测（batch 无单测框架） | --version/upgrade/web 三个拦截 |
| T4 | git apply --check + AC9 审计 | patch 应用、diff --stat 文件数 |
| T5 | 构建后产物检查 | resources/aishell-update/ 三文件齐全 |
| T6 | release.sh dry-run | check/battery/publish 分支不卡 |
| T7 | 九腿执行 | 见 §1 T7 腿清单 |

**运行方式**：`node --test builder/update/`（node:test 内置，无依赖）

### 3.2 集成验证（T7 verify-win.ps1 -Update 端到端）

```powershell
# 在 Windows 验证机上（产物 + 假 OBS 材料已就位）
powershell -ExecutionPolicy Bypass -File builder\verify\verify-win.ps1 `
  -Installer <setup.exe> `
  -Update <standin-root> `
  [-Previous <旧版 setup.exe>]
```

standin 搭法（Linux 机准备，拷到 Windows 机）：
```bash
# Linux 机上搭假 OBS 材料包
STANDIN=/tmp/aishell-win-standin
mkdir -p $STANDIN/pkg/0.0.1-alpha.9/pkg/latest
cp builder/out/0.0.1-alpha.9/{ai-shell-win-x64-setup.exe,*.sha256,update.json} $STANDIN/pkg/0.0.1-alpha.9/
cp builder/out/0.0.1-alpha.9/{ai-shell-win-x64-setup.exe,*.sha256,update.json} $STANDIN/pkg/latest/
# 伪造更低版本目录（U2 腿用，semver 递减）
mkdir -p $STANDIN/pkg/0.0.1-alpha.0
cp <旧版或改名> $STANDIN/pkg/0.0.1-alpha.0/
# 拷到 Windows 机，跑 verify-win.ps1
```

Windows 机上起 HTTP 服务：
```powershell
cd $STANDIN; python -m http.server 8080  # 或 PowerShell HttpListener
# 升级链侧 AISHELL_BUCKET_BASE=http://127.0.0.1:8080/pkg 传入
```

### 3.3 发布验证（T6 publish 后）

**本地三方预检**（upload 前）：
- local sidecar sha == feed sha == recomputed artifact bytes

**公网拉回核对**（upload 后，publish_verify_dir）：
- HTTP 200 + 下载 size == local size
- PE magic `4d5a`（exe）或 `1f8b`（tar.gz，按 target 分支）
- 三方 sha MATCH（local/feed/remote）

**feed sweep**（refresh-feeds.sh）：
- 所有历史版本目录 + latest 的 update.json 都广告新版本
- self-relative（latest/$V）vs root-relative（历史目录 `/pkg/<V>/`）URL 形状正确

### 3.4 守法验证（合规门）

- [ ] `bash builder/release/spec-sync.sh` 零失败（check 项 9，spec 两副本同步）
- [ ] `git diff --stat` vs MANIFEST.md 审计行一致（AC9，D14 hunk 后文件数核对）
- [ ] patch grep `claude|anthropic|/tmp|/root/` 零匹配（dset-patch-law §3）
- [ ] AGENTS.md 两副本同步法：若实施期立新法（如 verify-win update 腿口径），docs/spec/ ↔ .trellis/spec/ 同提交

---

## 4. 风险与回滚

| 风险 | 等级 | 缓解 | 回滚 |
|---|---|---|---|
| W-U1 NSIS /S 半装原子性弱 | 中 | 下载预校验 + 装完自证（步骤 8）+ 重跑幂等 | 重跑 setup.exe 自愈 |
| W-U14 全量下载 286MB 体验差距 | 中 | 进度窗可见 + 内网镜像；W2 后可选双 feed 优化 | 接受（底座无关代价） |
| W-U15 任务保护缺失（已设计修复） | 高→已设计 | D14 hunk 前置 host.updateTasks + backend.stop | T4 不落地则不做首发 |
| W-U13 产物尺寸逼近 400MB 阈值 | 低 | 发布前 spot check；逼近抬阈值 | 一处常量 |
| patch rebase 冲突（D14 hunk） | 中 | fold-first law 归属正确；rc.2 上 forward-check | 人工 rebase |
| 首发未跑升级腿就 publish | 高 | base-upgrade-law §2：T7 U0 绿才允许 publish | 撤下版本目录 |

**回滚策略**：降级一律拒绝（feed ≤ 本地 = no-update，硬规则）。用户要回旧版只能手动下旧版 setup.exe 重装（OBS 保留每个版本目录，旧版可随时回下）。预装器 lastGoodDigest/--rollback 仍是 A1 stub（C3 发布治理任务，非本方案范围）。

---

## 5. P1 延期项（独立可延期，不阻塞首版）

### P1-T8：应用内启动询问 + declined 语义

**做什么**：D14 再一个 rev（rev11），`app.whenReady()` 后异步跑 check（走缓存快路径），有新版且 declined.json 未记录 → 原生 MessageBox 问一次。同意 → 与 T4 完全相同的 detached spawn 链；暂不 → 写 declined.json（该版本永不再问）。

**为什么可延期**：P0 落地后 Windows 已具备"CLI notice + 菜单主动检查 + aishell upgrade"三个触达面，启动询问是体验补齐而非语义缺口（没有它也绝不违反"不替用户换装"law——只是发现新版要主动查）。

**验证**：T7 U8 腿（启动询问不再现该版本；菜单 Check for Updates… 可再查）。

**实现优势**（设计文档 §4.5）：Windows 不引入 wrapper 层（NSIS 快捷方式直指 AI Shell.exe，外挂 cmd wrapper 会引入启动延迟 + 控制台闪烁），应用内实现用原生 UI、无闪烁。可作为 Linux 端未来统一方向。

---

## 6. 文件清单（施工交付物）

| # | 文件 | 操作 | 任务 | 行数 |
|---|---|---|---|---|
| 1 | `builder/update/aishell-upgrade.mjs` | 新增 | T2 | ~300 |
| 2 | `builder/update/aishell-upgrade.test.mjs` | 新增 | T2 | ~80 |
| 3 | `builder/update/aishell-update.mjs` | 修改 | T1 | ~15 |
| 4 | `builder/update/update.test.mjs` | 修改 | T1 | ~30 |
| 5 | `builder/launcher/aishell.cmd` | 修改 | T3 | +~45 |
| 6 | `builder/dset/first-party-update-menu.patch` | 修改 | T4 | +1 hunk |
| 7 | `builder/dset/MANIFEST.md` | 修改 | T4 | 1 条目 |
| 8 | `builder/cli.mjs` | 修改 | T5 | +2 行 |
| 9 | `builder/verify/verify-win.ps1` | 修改 | T7 | +~230 |
| 10 | `builder/release/release.sh` | 修改 | T6 | ~40 |
| 11 | `README.md` / `README.zh.md` | 修改 | 文档 | 各 ~10 |
| 12 | （P1）`first-party-update-menu.patch` | 修改 | T8 | +1 hunk |

**D-set 计数不变（D=17）**。全部 Windows 更新适配走 D14 单 patch rev + 发行层文件。

---

## 7. 一句话施工合同

> **T1 状态外移 → T2 升级链（~300 行 Node）→ T3 aishell.cmd 三拦截 → T4 D14 win32 hunk（含任务保护前置）→ T5 cli.mjs 封包 → T7 verify-win -Update 九腿（含 U0 升级腿 + U5 任务保护 + U6 netcut）全绿 → T6 发布链 win-x64 真实现 → 首个带更新能力的 win-x64 alpha 发布到 OBS pkg/<V>/ + latest/。P1 应用内启动询问独立可延期。**
