# Windows aishell 命令自动安装方案设计

> 2026-10-14 · 本文是 [AI-Shell-Plan.md](../AI-Shell-Plan.md) §1.5（双形态产品：桌面 + CLI）的 Windows CLI 命令落地设计。Linux 已通过 `install.sh` 自动安装 `aishell` 命令到 `~/.local/bin/`；Windows 的 `aishell` 命令此前缺失，且上游残留的"管理 dsh 命令…"菜单项在 AI Shell 产物里是坏的（指向不存在的 `DeepSeek Harness.exe`）。本文设计移除该菜单、安装时自动注册 `aishell` 命令到用户 PATH 的方案。所有结论给出推导与代码依据。

---

## 0. 问题陈述

### 0.1 现状

| 平台 | CLI 命令 | 安装方式 | 应用内"管理"菜单 |
|------|---------|---------|-----------------|
| Linux | `aishell` | `install.sh` 符号链接到 `~/.local/bin/aishell`（[install.sh:109](../builder/install/install.sh#L109)） | 无（上游门控排除 Linux） |
| Windows | 无 | 无 | 有"管理 dsh 命令…"，但**坏的**（见 §0.2） |
| macOS | `dsh`（上游原生） | command-manager 菜单手动安装 | 有（上游原生支持） |

### 0.2 Windows 的"管理 dsh 命令…"为什么是坏的

上游的 `dsh.cmd` 模板（`apps/desktop/cli/dsh.cmd`）内容：

```bat
@echo off
setlocal DisableDelayedExpansion
set "ELECTRON_RUN_AS_NODE=1"
"%~dp0..\..\..\..\DeepSeek Harness.exe" --expose-internals "%~dp0..\..\..\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js" %*
exit /b %errorlevel%
```

D6 品牌 patch 把 `productName` 从 `DeepSeek Harness` 改成了 `AI Shell`（[windows-brand.patch:223](../builder/dset/windows-brand.patch#L223)），electron-builder 据此把产物 exe 命名为 `AI Shell.exe`。但 D6 **没有改 `dsh.cmd` 模板**——它仍指向 `DeepSeek Harness.exe`。验证确认：打包后的 `resources/runtime/cli/bin/dsh.cmd` 里 exe 名仍是 `DeepSeek Harness.exe`，而实际产物是 `AI Shell.exe`。

即使菜单项能工作（用户点"管理 dsh 命令…"→ command-manager 写 PATH → `dsh` 命令可用），`dsh.cmd` 执行时也会报 `'DeepSeek Harness.exe' 不是内部或外部命令`。而且命令名是 `dsh` 而非 `aishell`——与 AI Shell 的身份隔离（D8）和 Linux 的 `aishell` 命令不一致。

### 0.3 需求

1. **移除** Windows 的"管理 dsh 命令…"菜单项
2. **自动安装** `aishell` 命令到用户 PATH——安装时完成，用户无需手动管理
3. 与 Linux 的"installer 自动安装"模式对齐

---

## 1. 上游 command-manager 机制深度分析

设计自动安装方案前，必须完全理解上游的命令管理机制——它有三层，自动安装方案选择**绕开**后两层（与 Linux install.sh 一致）。

### 1.1 第一层：菜单门控

`apps/desktop/src/main.ts` 的 `applicationItems()`（打包后 `lib/main.js`，[extracted-main.js:12543](../builder/out/extracted-main.js#L12543)）：

```javascript
const applicationItems = () => [
  // …关于、检查更新…
  ...process.platform === "darwin" || process.platform === "win32" ? [{
    label: currentDesktopLocale().messages.cliCommandMenu,   // "管理 dsh 命令…"
    click: () => { commandManager.show(); }
  }] : [],   // ← Linux 落进空数组
  // …退出…
]
```

`darwin || win32` 门控——Linux 被排除，这就是 Linux 没有这个菜单项的原因。

### 1.2 第二层：DesktopCommandManager（主进程）

`DesktopCommandManager` 类（[extracted-main.js:7884](../builder/out/extracted-main.js#L7884)）管理命令的探测/安装/移除/修复：

- **入口**：`show()` → `run()` → 先检查 `isPackaged` + `isInstalledLocation` + `isInstalling`
- **探测**：`inspect()` → 调 worker 子进程，返回 `fingerprint`/`managed`/`available`/`destination`/`activeCommand`
- **操作**：install/repair/remove → 调 worker 执行 → 二次 inspect 验证结果
- **安全**：指纹防篡改（ESTALE）、所有权保护（EOWNERSHIP）、备份保留、macOS osascript 提权

Windows 上的 `isInstalledLocation()` 是 `() => process.platform !== "darwin" || app.isInApplicationsFolder()`（[extracted-main.js:11915](../builder/out/extracted-main.js#L11915)）——非 darwin 直接返回 true，所以 Windows 上前置检查通过。

### 1.3 第三层：command-manager worker（子进程）

worker 入口 `apps/desktop/src/command-manager-entry.ts`（[worktree 源码](../deepseek-harness/apps/desktop/src/command-manager-entry.ts)）：

```typescript
if (process.platform === 'darwin') {
  // macOS: 调 command-installation.ts 的 installFileCommand/removeFileCommand
  // 目标: /usr/local/bin/dsh，源: resources/runtime/cli/bin/dsh，linkHelper: link-entry
} else if (process.platform === 'win32') {
  // Windows: 委托 PowerShell 脚本
  const child = spawn(join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
     '-File', join(resources, 'runtime', 'cli', 'command-path.ps1')],
    { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
  child.stdin.end(JSON.stringify({ operation, expected, directory: join(resources, 'runtime', 'cli', 'bin') }))
} else {
  throw new CommandInstallationError('EUNSUPPORTED', 'Command installation is supported on macOS and Windows.')
}
```

Windows 分支把操作委托给 `resources/runtime/cli/command-path.ps1`。

### 1.4 command-path.ps1（Windows PATH 注册表操作）

`apps/desktop/scripts/command-path.ps1` 是 Windows 命令管理的核心：

**PATH 写入**：写 `HKCU\Environment\Path`（per-user，无需管理员），把 `directory`（`resources\runtime\cli\bin`）prepend 到用户 PATH。

**所有权注册**：写 `HKCU\Software\DeepSeekHarness\Command` 注册表键，记录：
- `Directory`：管理的命令目录
- `PathWasAbsent`：安装前 PATH 是否为空（卸载时据此决定删除还是清空）
- `RetainedEntries`：保留的同目录条目数

**命令探测**：遍历 PATH + PATHEXT，找 `dsh.cmd`/`dsh.exe` 等，确定 `activeCommand`。

**变更广播**：`SendMessageTimeout(0xffff, 0x1a, ...)` 广播 `WM_SETTINGCHANGE`（HWND_BROADCAST），通知其他进程 PATH 已变。

**命令名硬编码**：`Join-Path $directory 'dsh.cmd'`（多处）、`'dsh' + $extension`（探测 activeCommand）——全部写死 `dsh`。

### 1.5 关键结论

上游的 command-manager 是一套**完整的、带安全机制的、用户手动触发的**命令管理器。AI Shell 的需求是**自动安装、无需用户管理**——与上游的设计目标不同。Linux 已经选择了绕开它（install.sh 做 symlink，不调 command-manager），Windows 也应同样绕开。

---

## 2. 方案设计

### 2.1 总体架构

```
D12 patch (source-level, 经 apply.sh 应用)
  ├─ main.ts: 移除 Windows 菜单项（门控 win32 → 仅 darwin）
  ├─ prepare-cli.ts: Windows 复制 aishell.cmd（而非 dsh.cmd）
  ├─ installer.nsh: 接入 aishell-path.nsh（install + uninstall 宏）
  └─ aishell-path.nsh: 新文件，PATH 注册/清理逻辑

builder/launcher/aishell.cmd: Windows aishell 命令模板

builder/cli.mjs: pre-chain 注入 aishell.cmd 到 worktree
```

**设计原则**：
- **绕开 command-manager**：不调 worker、不调 ps1、不碰 `command-manager-entry.ts` / `command-path.ps1` / `command-installation.ts`。自动安装直接在 NSIS installer 层完成，与 Linux install.sh 同层。
- **复用上游打包路径**：`aishell.cmd` 放在 `resources/runtime/cli/bin/`（上游 `prepare-cli.ts` 的目标目录），不新建目录结构。
- **per-user PATH**：写 `HKCU\Environment\Path`，与上游 ps1 同一注册表位置，但用 NSIS 原生 `WriteRegStr`（不依赖 PowerShell）。

### 2.2 改动一：D12 patch — 移除 Windows 菜单项

#### 2.2.1 main.ts 门控收窄

```diff
--- a/apps/desktop/src/main.ts
+++ b/apps/desktop/src/main.ts
@@ applicationItems() @@
-    ...process.platform === "darwin" || process.platform === "win32" ? [{
+    ...process.platform === "darwin" ? [{
       label: currentDesktopLocale().messages.cliCommandMenu,
       click: () => {
         commandManager.show();
       }
     }] : [],
```

**为什么只改这一行**：
- macOS 保留（上游原生支持，AI Shell 暂无 macOS 构建目标，不影响）
- Windows 移除（改为自动安装，菜单无意义）
- Linux 本来就没有（门控已排除）
- command-manager 全部代码保留不动——macOS 仍可用，Windows 代码路径不再被菜单触达

#### 2.2.2 prepare-cli.ts 改名

D1 patch 已把 `prepare-cli.ts` 改为支持 Linux。D12 在此基础上追加：Windows 复制 `aishell.cmd` 而非 `dsh.cmd`。

```diff
--- a/apps/desktop/scripts/prepare-cli.ts
+++ b/apps/desktop/scripts/prepare-cli.ts
@@ prepareDesktopCli() @@
-  const name = platform === 'win32' ? 'dsh.cmd' : 'dsh'
+  const name = platform === 'win32' ? 'aishell.cmd' : 'dsh'
```

**注意**：D11 的 hunk 基于 D1 应用后的状态（D1 已把 platform 类型改为 `'darwin' | 'win32' | 'linux'`）。apply.sh 顺序应用（D1 先于 D11），`git apply` forward-check 匹配 D1 之后的文件内容，不冲突。D11 排在 D10（linux-menu-i18n）之后，但两者无冲突：D10 改的是 `platformMenus()`/editMenu/quit/context-menu 区域，D11 改的是 `applicationItems()` 的 `cliCommandMenu` 行——互不重叠（已 grep 全部 10 个 patch 确认：0 处引用 cliCommandMenu）。

macOS 分支不变（仍复制 `dsh`，但 macOS 无构建目标）。Linux 分支不变（复制 `dsh`，但 Linux 用自己的 `aishell` launcher，不用 prepare-cli 的产物）。

### 2.3 改动二：aishell.cmd 命令模板

#### 2.3.1 新增 `builder/launcher/aishell.cmd`

```bat
@echo off
setlocal DisableDelayedExpansion
set "ELECTRON_RUN_AS_NODE=1"
set "DSH_HOME=%USERPROFILE%\.aishell"
"%~dp0..\..\..\..\AI Shell.exe" --expose-internals "%~dp0..\..\..\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js" %*
exit /b %errorlevel%
```

**与上游 `dsh.cmd` 的三处差异**（全部 deliberate）：

| # | 上游 dsh.cmd | AI Shell aishell.cmd | 原因 |
|---|---|---|---|
| 1 | `DeepSeek Harness.exe` | `AI Shell.exe` | 产物实际 exe 名（D6 productName 派生） |
| 2 | （无 DSH_HOME） | `DSH_HOME=%USERPROFILE%\.aishell` | AI Shell 数据域隔离（D2 的 Windows 等价物；Linux launcher 同样 pin `DSH_HOME="$HOME/.aishell"`） |
| 3 | `dsh.cmd` | `aishell.cmd` | 命令名是 `aishell`，与 D8 身份隔离 + Linux 命令名一致 |

**路径关系**（与上游 dsh.cmd 完全一致，因为放在同一位置 `resources/runtime/cli/bin/`）：

```
%~dp0 = ...\resources\runtime\cli\bin\
%~dp0..\..\..\..\ = 安装根（bin→cli→runtime→resources→root）→ AI Shell.exe
%~dp0..\..\..\ = resources\ → app.asar
```

验证确认的目录层级（`win-unpacked/` 实测）：
```
win-unpacked/
├── AI Shell.exe              ← 安装根
├── resources/
│   ├── app.asar              ← dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js 在内
│   └── runtime/cli/bin/      ← aishell.cmd 放这里
```

#### 2.3.2 为什么不放在 `resources/aishell-launcher/`（Linux launcher 的位置）

Linux 的 `aishell` launcher 放在 `resources/aishell-launcher/aishell`，因为它有 preinstall guard 逻辑（调 `aishell-preinstall.mjs`）。Windows 的 `aishell.cmd` 不需要 preinstall guard——Windows 桌面版经 D5 seam 在 `applyRelease()` 里完成 preinstall，CLI 命令调用时桌面 profile 已就绪（Windows 是桌面优先形态，CLI 是辅助入口，不像 Linux CLI 可能是首次运行）。

放在上游已有的 `resources/runtime/cli/bin/` 目录，复用 `prepare-cli.ts` 的打包路径（改一行 name 即可），不需要额外的 extraResources 配置或 builder 注入逻辑。

### 2.4 改动三：NSIS installer PATH 注册

#### 2.4.1 新增 `apps/desktop/installer/aishell-path.nsh`

通过 D12 patch 创建（`diff --git a/... b/...` new file mode）。

**install 宏**（`InstallAishellCommand`）：

```nsis
!macro InstallAishellCommand
  Push $0   ; command directory
  Push $1   ; current user PATH (raw)
  Push $2   ; ownership marker
  Push $3   ; loop index / temp
  Push $4   ; path part

  ; Command directory (where aishell.cmd lives after extraction).
  StrCpy $0 "$INSTDIR\resources\runtime\cli\bin"

  ; Idempotency: check our ownership marker first.
  ReadRegStr $2 HKCU "Software\HuaweiCloudAIShell\Command" "Directory"
  ${If} $2 != ""
    ; Prior install exists. If the directory changed (user reinstalled to a
    ; different location), remove the old entry from PATH before adding new.
    ${If} $2 != $0
      ReadRegStr $1 HKCU "Environment" "Path"
      ; Remove $2 from $1 (semicolon-aware, case-insensitive).
      ; ... (NSIS string manipulation loop) ...
      WriteRegStr HKCU "Environment" "Path" "$cleaned"
    ${Else}
      ; Same directory already registered — nothing to do.
      Goto aishell_done
    ${EndIf}
  ${EndIf}

  ; Read current user PATH and check if our directory is already on it
  ; (covers manual PATH edits by the user).
  ReadRegStr $1 HKCU "Environment" "Path"
  ; Check if $0 is in $1 (case-insensitive, semicolon-delimited).
  ; If present, skip adding.
  ; ... (presence check loop) ...
  ${If} not present
    ; Prepend our directory (highest precedence, like Linux ~/.local/bin).
    ${If} $1 == ""
      WriteRegStr HKCU "Environment" "Path" "$0"
      WriteRegDword HKCU "Software\HuaweiCloudAIShell\Command" "PathWasAbsent" 1
    ${Else}
      WriteRegStr HKCU "Environment" "Path" "$0;$1"
      WriteRegDword HKCU "Software\HuaweiCloudAIShell\Command" "PathWasAbsent" 0
    ${EndIf}
  ${EndIf}

  ; Record ownership for clean uninstall.
  WriteRegStr HKCU "Software\HuaweiCloudAIShell\Command" "Directory" "$0"

  ; Broadcast WM_SETTINGCHANGE so other processes pick up the new PATH.
  ; HWND_BROADCAST=0xFFFF, WM_SETTINGCHANGE=0x1A.
  SendMessage 0xFFFF 0x1A 0 "STR:Environment"

  aishell_done:
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend
```

**uninstall 宏**（`un.RemoveAishellCommand`）：

```nsis
!macro un.RemoveAishellCommand
  Push $0   ; our directory (from ownership marker)
  Push $1   ; current user PATH
  Push $2   ; cleaned PATH

  ; Read our ownership marker.
  ReadRegStr $0 HKCU "Software\HuaweiCloudAIShell\Command" "Directory"
  ${If} $0 == ""
    Goto un_aishell_done    ; We never installed a command.
  ${EndIf}

  ; Read current user PATH and remove our directory.
  ReadRegStr $1 HKCU "Environment" "Path"
  ; Remove $0 from $1 (semicolon-aware, case-insensitive).
  ; ... (NSIS string manipulation) ...
  ; If result is empty and PathWasAbsent was 1, delete the Path value entirely.
  ; Otherwise write the cleaned PATH.
  ${If} $cleaned == ""
    ReadRegDword $2 HKCU "Software\HuaweiCloudAIShell\Command" "PathWasAbsent"
    ${If} $2 == 1
      DeleteRegValue HKCU "Environment" "Path"
    ${Else}
      WriteRegStr HKCU "Environment" "Path" ""
    ${EndIf}
  ${Else}
    WriteRegStr HKCU "Environment" "Path" "$cleaned"
  ${EndIf}

  ; Clean up ownership marker.
  DeleteRegKey HKCU "Software\HuaweiCloudAIShell\Command"

  ; Broadcast change.
  SendMessage 0xFFFF 0x1A 0 "STR:Environment"

  un_aishell_done:
  Pop $2
  Pop $1
  Pop $0
!macroend
```

**设计要点**：
- **注册表位置**：`HKCU\Environment\Path`（与上游 `command-path.ps1` 同一位置），per-user 无需管理员权限
- **所有权标记**：`HKCU\Software\HuaweiCloudAIShell\Command`（用 AI Shell 自己的注册表键，与上游 `Software\DeepSeekHarness\Command` 区分——coexistence）
- **PATH 长度**：`WriteRegStr` 直接写注册表值，不受 NSIS `NSIS_MAX_STRLEN`（1024）限制——注册表值无长度限制
- **幂等性**：先查 ownership marker，同目录已注册则跳过；目录变了（重装到不同位置）则先清理旧条目
- **变更广播**：`SendMessage 0xFFFF 0x1A 0 "STR:Environment"`（NSIS 内置 `SendMessage` 语法；HWND_BROADCAST=0xFFFF、WM_SETTINGCHANGE=0x1A，与上游 ps1 的 `SendMessageTimeout(0xffff, 0x1a, ...)` 等价）

#### 2.4.2 installer.nsh 接入

D12 patch 追加两个 hunk 到 `apps/desktop/scripts/installer.nsh`：

**hunk 1 — include**（在 `customHeader` 宏内，`!include lifecycle.nsh` 之后）：

```nsis
!ifndef BUILD_UNINSTALLER
  !include "${INSTALLER_SOURCE_DIR}\aishell-path.nsh"
!endif
```

**hunk 2 — customInstall**（在 `WriteRegStr ... InstallLocation` 之后）：

```nsis
!macro customInstall
  ...
  WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" InstallLocation "$INSTDIR"
+ !insertmacro InstallAishellCommand
  ...
!macroend
```

**hunk 3 — customUnInstall**（在 `Call un.CleanData` 之前或之后）：

```nsis
!macro customUnInstall
+ !insertmacro un.RemoveAishellCommand
  Call un.CleanData
!macroend
```

### 2.5 改动四：builder/cli.mjs — pre-chain 注入 aishell.cmd

`injectPayloadPreChain()`（[cli.mjs:157](../builder/cli.mjs#L157)）当前只复制 payload 到 worktree。追加 aishell.cmd 复制：

```javascript
function injectPayloadPreChain(args) {
  if (args.target !== 'win-x64') return
  const payloadSrc = join(HERE, 'payload', 'out')
  // ... (existing payload copy) ...

  // AI Shell: aishell.cmd command template — copied to the worktree's cli
  // source directory so prepare-cli.ts picks it up during the official chain
  // (same mechanism as dsh.cmd, which prepareDesktopCli copies to runtime/cli/bin/).
  const launcherSrc = join(HERE, 'launcher', 'aishell.cmd')
  const launcherDst = join(args.keep, 'apps/desktop', 'cli', 'aishell.cmd')
  cpSync(launcherSrc, launcherDst)
  record('  launcher (pre-chain): aishell.cmd -> apps/desktop/cli/ (sealed in-chain)')
}
```

**为什么是 pre-chain**：Windows 的 NSIS 在官方链一次调用中封 exe（`package:win:x64` 无 `--dir`），post-inject 无法触及已封的 .exe。aishell.cmd 必须在官方链开始前就放到 worktree 的 `apps/desktop/cli/` 目录，让 `prepareDesktopCli()` 在打包时复制它到 `resources/runtime/cli/bin/`，最终被 NSIS 封进 .exe。

### 2.6 改动五：verify-win.ps1 — 新增验证

在 [verify-win.ps1](../builder/verify/verify-win.ps1) 的 smoke 检查之后新增 aishell 命令验证：

```powershell
# --- aishell command verification ---
$cmdDir = Join-Path $resources 'runtime\cli\bin'
$aishellCmd = Join-Path $cmdDir 'aishell.cmd'

# 1. aishell.cmd exists in the install
Write-Check 'aishell: command file' (Test-Path $aishellCmd) "aishell.cmd at $aishellCmd"

# 2. aishell.cmd points to AI Shell.exe (not DeepSeek Harness.exe)
$cmdContent = Get-Content $aishellCmd -Raw
$exeOk = $cmdContent -match 'AI Shell\.exe'
Write-Check 'aishell: exe name' $exeOk 'points to AI Shell.exe'

# 3. DSH_HOME is set
$homeOk = $cmdContent -match 'DSH_HOME=%USERPROFILE%\\\.aishell'
Write-Check 'aishell: DSH_HOME' $homeOk 'data domain pinned'

# 4. PATH registered (HKCU\Environment\Path contains the cmd dir)
$userPath = (Get-ItemProperty HKCU:\Environment -Name Path -ErrorAction SilentlyContinue).Path
$pathOk = $userPath -and ($userPath -split ';' -contains $cmdDir)
Write-Check 'aishell: PATH registered' $pathOk "cmd dir on user PATH"

# 5. Ownership marker present
$ownerDir = (Get-ItemProperty 'HKCU:\Software\HuaweiCloudAIShell\Command' -ErrorAction SilentlyContinue).Directory
Write-Check 'aishell: ownership' ($ownerDir -eq $cmdDir) "ownership marker: $ownerDir"

# 6. Menu item removed (asar lib/main.js applicationItems win32 gate gone)
$mainJs = [Text.Encoding]::UTF8.GetString((Read-AsarFile $asar 'lib/main.js'))
$menuRemoved = -not ($mainJs -match '"win32".*cliCommandMenu|cliCommandMenu.*"win32"')
Write-Check 'aishell: menu removed' $menuRemoved 'cliCommandMenu no longer gated on win32'
```

---

## 3. D-set 体系影响

### 3.1 MANIFEST.md 更新

D 值从 9 → 10，新增条目：

| # | Patch | Files touched | Change |
|---|---|---|---|
| D12 | `windows-aishell-command.patch` | 4 files（`src/main.ts`、`scripts/prepare-cli.ts`、`scripts/installer.nsh`、`installer/aishell-path.nsh` new file） | Windows `aishell` 命令自动安装：移除"管理 dsh 命令"菜单（门控 win32 → 仅 darwin）、`dsh.cmd` → `aishell.cmd`（exe 名 + DSH_HOME + 命令名三处替换）、NSIS 安装时自动注册用户 PATH + 卸载时清理；**permanent**（AI Shell 的命令名是 `aishell` 而非上游的 `dsh`，且自动安装是发行版的产品决策，不是上游会吸收的功能） |

### 3.2 apply.sh patch 列表

第 57 行末尾追加 `aishell-command`：

```
AISHELL_PATCHES="linux-support home-dir welcome telemetry preinstall-entry windows-brand windows-pnpm-js-entry internalize-plugins identity-isolation aishell-command"
```

D11 排在最后——它改的 `prepare-cli.ts` 已被 D1 改过，顺序应用保证 `git apply` forward-check 匹配 D1 之后的文件内容。D11 也排在 D10（linux-menu-i18n）之后，但两者改 `main.ts` 的不同区域，无冲突。

### 3.3 审计（AC9）

apply.sh 末尾的 `git diff --stat` 必须等于 MANIFEST.md 的文件集。D12 新增 4 个文件改动：
- `apps/desktop/src/main.ts`（D4 telemetry 已改 + D8 identity-isolation 已改 + D10 linux-menu-i18n 已改 + D11 追加 1 hunk）
- `apps/desktop/scripts/prepare-cli.ts`（D1 已改 + D12 追加 1 hunk）
- `apps/desktop/scripts/installer.nsh`（D12 新增 3 hunks）
- `apps/desktop/installer/aishell-path.nsh`（D12 new file）

---

## 4. 文件清单

| 文件 | 操作 | 改动 |
|------|------|------|
| `builder/dset/windows-aishell-command.patch` | 新增 | D12 patch：4 个 hunks（main.ts 门控 + prepare-cli.ts 改名 + installer.nsh 接入 + aishell-path.nsh 新文件） |
| `builder/launcher/aishell.cmd` | 新增 | Windows aishell 命令模板（6 行，仿 dsh.cmd） |
| `builder/dset/apply.sh` | 修改 | patch 列表追加 `aishell-command`（1 行） |
| `builder/dset/MANIFEST.md` | 修改 | 新增 D12 条目 + D 值 11→12 + 审计文件集更新 |
| `builder/cli.mjs` | 修改 | `injectPayloadPreChain()` 追加 aishell.cmd 复制（4 行） |
| `builder/verify/verify-win.ps1` | 修改 | 新增 aishell 命令验证段（~30 行） |

---

## 5. 验证计划

### 5.1 构建验证

```bash
# 应用 D-set（含新 D12）
bash builder/dset/apply.sh <base-repo> --keep <worktree>

# 确认 D12 应用
git -C <worktree> diff --stat | grep aishell-path.nsh  # 新文件
git -C <worktree> diff --stat | grep main.ts           # main.ts 改动
git -C <worktree> diff --stat | grep prepare-cli.ts    # prepare-cli.ts 改动
git -C <worktree> diff --stat | grep installer.nsh     # installer.nsh 改动

# 重建 Windows 产物
node builder/cli.mjs --dist <version> --target win-x64

# 确认 build-log.txt
grep "launcher (pre-chain): aishell.cmd" builder/out/build-log.txt
```

### 5.2 产物验证

```bash
# 解压 win-unpacked（或用 --unsigned --dir 产物）
# 确认 aishell.cmd 在产物里
ls <win-unpacked>/resources/runtime/cli/bin/
# 期望: aishell.cmd（不是 dsh.cmd）

# 确认内容
cat <win-unpacked>/resources/runtime/cli/bin/aishell.cmd
# 期望: 含 "AI Shell.exe" 和 "DSH_HOME=%USERPROFILE%\.aishell"
```

### 5.3 安装验证（verify-win.ps1）

```powershell
powershell -ExecutionPolicy Bypass -File builder/verify/verify-win.ps1 -Installer <setup.exe>
```

期望新增检查全部 PASS：
- `aishell: command file` — aishell.cmd 存在
- `aishell: exe name` — 指向 AI Shell.exe
- `aishell: DSH_HOME` — 数据域已 pin
- `aishell: PATH registered` — 用户 PATH 含命令目录
- `aishell: ownership` — 注册表 ownership marker 存在
- `aishell: menu removed` — 菜单项已移除

### 5.4 功能验证

安装后**新开** PowerShell 窗口（继承新 PATH）：

```powershell
aishell --version       # 期望: 输出版本号
aishell web             # 期望: 启动 web form
```

### 5.5 卸载验证

```powershell
# 卸载
& "$env:LOCALAPPDATA\Programs\AI Shell\Uninstall AI Shell.exe" /S

# 确认 PATH 已清理
(Get-ItemProperty HKCU:\Environment -Name Path).Path
# 期望: 不含 AI Shell 的 resources\runtime\cli\bin

# 确认 ownership marker 已删
Get-ItemProperty 'HKCU:\Software\HuaweiCloudAIShell\Command' -ErrorAction SilentlyContinue
# 期望: $null
```

---

## 6. 风险与边界

### 6.1 PATH 长度

NSIS `NSIS_MAX_STRLEN` 默认 1024，但 `WriteRegStr` / `ReadRegStr` 直接走 Win32 注册表 API，不受此限制。用户 PATH 可能很长（>1024），注册表读写不截断。上游 `command-path.ps1` 也是直接操作注册表，已验证此路径可行。

### 6.2 幂等性（重装/升级）

- **同目录重装**：ownership marker 的 `Directory` == 当前 `$INSTDIR\resources\runtime\cli\bin` → 跳过 PATH 写入
- **换目录重装**：ownership marker 的 `Directory` != 当前 → 先从 PATH 移除旧目录，再添加新目录
- **用户手动改了 PATH**：install 宏先检查目录是否已在 PATH（不依赖 ownership marker），已在则跳过

### 6.3 与上游 command-manager 的共存

D11 移除了 Windows 菜单项，但 `commandManager` 实例、worker、ps1 全部保留在代码里。如果未来上游 base bump 引入新代码调 `commandManager.show()`，它仍能运行（只是没有菜单入口）。这是**有意的保守策略**——不删代码，只藏入口，降低 base bump 时的 patch 维护成本。

上游 command-manager 的 ownership 注册表键是 `HKCU\Software\DeepSeekHarness\Command`，AI Shell 用 `HKCU\Software\HuaweiCloudAIShell\Command`——两个键互不干扰，即使官方 DSH 桌面版和 AI Shell 共存于一台机器（D8 身份隔离的注册表层延伸）。

### 6.4 DSH_HOME 的一致性

`aishell.cmd` 设 `DSH_HOME=%USERPROFILE%\.aishell`。桌面版 `resolveDshHome` 用 `os.homedir()`（= `%USERPROFILE%`），D2 patch 把目录名改为 `.aishell`。所以 `%USERPROFILE%\.aishell` 与桌面版的实际 userData 路径一致。Linux launcher 同样 pin `DSH_HOME="$HOME/.aishell"`（[launcher/aishell:59](../builder/launcher/aishell#L59)）——两端对齐。

### 6.5 macOS 不受影响

D11 只收窄 `win32` 门控为 `darwin`。macOS 的菜单项、command-manager、`prepare-cli.ts` 的 macOS 分支（复制 `dsh`）全部不变。AI Shell 暂无 macOS 构建目标，这些代码路径不会被触达。

### 6.6 preinstall guard

Windows 的 `aishell.cmd` 不含 preinstall guard（不像 Linux launcher 调 `aishell-preinstall.mjs`）。原因：Windows 是桌面优先形态，桌面版经 D5 seam 在 `applyRelease()` 里完成 preinstall；CLI 命令调用时桌面 profile 已就绪。如果用户从未启动桌面版就直接用 CLI——理论上 desktop profile 不存在，但 `aishell.cmd` 调的 `cli.js` 入口会创建 web profile（与 Linux launcher 的 web profile 路径一致），preinstall guard 在 Linux launcher 里是为了 web profile 的首次初始化，Windows 的 web profile 初始化同理。

**如果后续发现 Windows CLI 首次运行需要 preinstall guard**：在 `aishell.cmd` 里加一行调 `aishell-preinstall.mjs`（仿 Linux launcher），但这需要额外设计——超出本方案范围，留作后续迭代。

---

## 7. 与 Linux 方案的对比

| 维度 | Linux | Windows（本方案） |
|------|-------|-----------------|
| 命令名 | `aishell` | `aishell` |
| 命令文件 | shell 脚本（`resources/aishell-launcher/aishell`） | batch 文件（`resources/runtime/cli/bin/aishell.cmd`） |
| 安装方式 | `install.sh` 符号链接到 `~/.local/bin/aishell` | NSIS installer 写 `aishell.cmd` 到安装目录 + 注册 PATH |
| PATH 机制 | `~/.profile` / `~/.bashrc` 加 `export PATH="$HOME/.local/bin:$PATH"` | `HKCU\Environment\Path` prepend 安装目录 |
| 数据域 | `DSH_HOME="$HOME/.aishell"`（launcher 内 export） | `DSH_HOME=%USERPROFILE%\.aishell`（cmd 内 set） |
| preinstall guard | 有（launcher 调 `aishell-preinstall.mjs`） | 无（桌面优先，profile 已就绪） |
| 卸载 | 无（install.sh 不记卸载） | NSIS uninstall 清理 PATH + ownership marker |
| 应用内菜单 | 无 | 无（D11 移除） |

两端的设计模式一致：**installer 层自动安装，绕开 command-manager，命令名 `aishell`，数据域 `~/.aishell`**。差异只在平台机制（符号链接 vs PATH 注册表、shell 脚本 vs batch 文件）。
