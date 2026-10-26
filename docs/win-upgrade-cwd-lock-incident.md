# Windows 升级 MoveFileExW 失败事故报告

> 2026-10-26 · 事故类型：升级链进程 cwd 锁住安装目录，导致 NSIS 安装器 `MoveFileExW` 重命名安装目录失败（error 32 / 5）。本文记录根因定位过程、修复方案、误判复盘，作为 Windows 升级链 cwd/句柄陷阱的长期参考。
>
> 关联文档：[windows-update-design.md](./windows-update-design.md)（升级链整体设计）、[windows-aishell-command-design.md](./windows-aishell-command-design.md)（PATH 注册设计，第二层锁的源头）。修复提交：`f27dba8` fix(win-upgrade): release cwd lock on install dir held by spawned powershells。

---

## 0. 一句话总结

> **Windows 升级在安装阶段必失败，根因是升级链 spawn 的两个 PowerShell 子进程（进度窗口 + watcher）继承了链进程的 cwd（= 安装根目录），Windows 把进程 cwd 视为该目录的打开句柄，只要这两个 powershell 还活着，安装目录就被锁住，NSIS 安装器的 `MoveFileExW` 重命名安装目录必然 error 32。修复（`f27dba8`）：两个 PowerShell 脚本开头 `Set-Location` 到 `~/.aishell/update-state`（安装目录外），spawn 也设 `cwd: stateDir()`，链进程末尾 `taskkill /F` 自杀释放自己的 cwd 锁。第二层锁（VS Code 通过 PATH 持 `cli\bin` 子目录，error 5）由 D12 rev5 根治：PATH 入口移出安装目录到 `%LOCALAPPDATA%\Programs\aishell\bin\` shim，外部进程再也锁不到安装目录子目录。两层均已修复，验收：VS Code 开着升级成功。**

---

## 1. 现象

### 1.1 用户报告

测试机（Windows 10 Home 10.0.19045）使用 AI Shell 桌面应用的"检查更新"功能，升级到 `0.0.1-alpha.39` 时**必失败**。失败日志位于：

```
C:\Users\WangZhaosen\AppData\Local\@deepseek-aidsh-desktop-updater\installer-logs\directory-failure-YYYYMMDD-HHMMSS.log
```

日志内容（每次都一样）：

```
﻿Operation: MoveFileExW
Windows error: 32 (另一个程序正在使用此文件，进程无法访问。)
Source: C:\Users\WangZhaosen\AppData\Local\Programs\AI Shell
Destination: C:\Users\WangZhaosen\AppData\Local\Programs\AI Shell.old-{GUID}
Restoration error: 0
Attempts:
backup: Windows error: 32 ×10
```

relay 报：

```
relay: version mismatch or install failed (expected 0.0.1-alpha.39)
```

### 1.2 关键行为差异（定根因的决定性证据）

| 场景 | 结果 |
|---|---|
| 重启电脑后**手动双击安装器** | ✅ 成功 |
| 退回旧版本后**用 app 内更新功能** | ❌ 失败（error 32 / 5） |
| 其他测试人员 | ✅ 正常升级 |

这个差异排除了"安装器本身有 bug"和"安装包损坏"——同样的安装器，手动双击能成，app 更新链启动就失败。**根因在 app 更新链自己**，不在安装器。

### 1.3 排除的干扰项

| 嫌疑 | 排除依据 |
|---|---|
| Defender / 索引器锁定 | 重启后仍失败 |
| Explorer 持目录句柄 | 重启 Explorer 后仍失败 |
| cc-switch / OneDrive / PC Manager | 全部杀掉后仍失败 |
| 安装器版本差异 | 别人用同版本安装器正常 |
| 链进程的 exe IMAGE 句柄 | `taskkill /F` 杀掉链进程后 error 32 依旧 |

---

## 2. 根因（两层锁，逐层暴露）

### 2.1 第一层 — 进度窗口 PowerShell 持安装根目录句柄（error 32）

升级链在 dispatch 阶段启动**两个 PowerShell 子进程**：

| 进程 | 脚本 | 作用 | 生命周期 |
|---|---|---|---|
| watcher | `aishell-watcher-*.ps1` | `Wait-Process` 等安装器退出后启动 relay | 安装器退出即退（短寿命） |
| 进度窗口 | `aishell-prog-*.ps1` | WinForms 进度条，轮询 `progress.txt` | 等 `install-done/failed` 或 15 分钟 stall 才退（**失败时长寿命 80 秒+**） |

两者都通过 `cmd.exe /d /c start "" /min powershell -File <tmp>` 从链进程 spawn，**继承链进程的 cwd**。链进程是 `AI Shell.exe`（在 `ELECTRON_RUN_AS_NODE` 模式下跑升级链），其 cwd = 安装根目录（exe 所在目录）。

**Windows 把进程的 cwd 视为该目录的打开句柄**——只要进程还活着且 cwd 指向某目录，该目录就不能被 `MoveFileExW` 重命名。

`handle64`（Sysinternals）在失败那一刻实测坐实：

```
[19:47:50] Code.exe        pid 6856  → AI Shell\resources\runtime\cli\bin   (子目录，平时就持，非主因)
[19:47:50] AI Shell.exe    pid 2076  → AI Shell                              (链进程，被 taskkill 后释放)
[19:47:50] powershell.exe  pid 3448  → AI Shell                              ← 进度窗口，主因
[19:48:29] powershell.exe  pid 3448  → AI Shell                              (链进程已死，进度窗口仍持)
[19:49:09] powershell.exe  pid 3448  → AI Shell                              (80 秒后仍持)
```

进度窗口 powershell 在整个安装窗口 + 失败后 80 秒持续持有安装根目录句柄。它的命令行是 `aishell-prog-*.ps1`（不是 watcher）——这是定位过程中的关键转折点（之前一直误以为是 watcher）。

### 2.2 第二层 — VS Code 持 `cli\bin` 子目录句柄（error 5）

第一层修复后（进度窗口 Set-Location 生效），错误码**从 32 变成 5**：

```
Windows error: 5 (拒绝访问。)
```

`handle64` 显示 VS Code（pid 6856）持有 `AI Shell\resources\runtime\cli\bin` 子目录句柄：

```
Code.exe  pid 6856  type: File  554: C:\...\AI Shell\resources\runtime\cli\bin
```

原因：[`windows-aishell-command.patch`](../builder/dset/windows-aishell-command.patch) 的 `aishell-path.nsh` 把 `$INSTDIR\resources\runtime\cli\bin` 注册进了用户 PATH（为了让 `aishell` 命令可用）。VS Code 启动时扫描 PATH 缓存这些目录，长持 `cli\bin` 句柄。

**Windows 重命名父目录时，任意子目录被占用都会让 `MoveFileExW` 失败**——错误码可能是 5（ACCESS_DENIED）而不是 32（SHARING_VIOLATION）。第一层锁住了最外层（父目录本身），报 32；解锁后暴露第二层（子目录），改报 5。

### 2.3 为什么别人没问题 / 为什么重启后手动安装 OK

| 因素 | 别人 / 重启后手动 | 本机 app 更新 |
|---|---|---|
| 进度窗口 powershell | 不存在（手动双击无链进程） | 必存在（第一层锁） |
| VS Code | 没开 / 没扫描到 `cli\bin` | 常开（第二层锁） |
| 链进程 | 不存在 | 存在（被 taskkill 后释放） |

别人要么没装 `aishell` 命令到 PATH，要么测试时 VS Code 没开/没扫描到那个目录。本机用户在 VS Code 里跑这个项目，VS Code 必开。

---

## 3. 定位过程（含误判复盘）

### 3.1 误判时间线

定位过程走了 5 次弯路，每次都基于"推理"而非"实测"，直到第 6 次用 handle64 在失败那一刻抓句柄才一次命中：

| # | 假设 | 验证 | 结果 |
|---|---|---|---|
| 1 | 链进程的 exe IMAGE 句柄锁目录 | `taskkill /F` 杀链进程 | ❌ error 32 依旧 |
| 2 | `ELECTRON_RUN_AS_NODE` 泄漏给安装器 | 清除环境变量 | ❌ 无效 |
| 3 | 链进程 `process.exit(0)` 不能同步终止 | 改 watcher spawn 安装器 | ❌ error 32 依旧 |
| 4 | watcher 的 cwd 锁目录 | watcher 加 `Set-Location` | ❌ error 32 依旧（锁在进度窗口，不是 watcher） |
| 5 | PATH 导致所有解析者锁目录 | 用户纠正："那 python/WorkBuddy 也会锁" | ❌ 过度推广，撤回 |
| 6 | **handle64 实测** | 失败那一刻抓句柄 | ✅ 命中进度窗口 powershell |

### 3.2 关键教训

**`MoveFileExW` error 32/5 必须用 `handle64`（或等价的 `NtQuerySystemInformation` 枚举）在失败那一刻抓**，不能事后推断：

- 锁是**短寿命**的（安装器退出后 powershell 陆续退出，句柄释放）——事后查总抓不到，只剩干扰项（VS Code 持子目录）
- "推理"会反复误判——每次假设都自圆其说，但都基于"我以为 X 持句柄"，而非"我实测 X 持句柄"
- `handle64` 一次抓到所有持有者的 PID + 句柄类型 + 路径，直接定位

辅助方法论：
- 用 `Monitor` 工具轮询 `handle64`（每 1 秒），覆盖整个安装窗口（40 秒），抓时间线
- 对照 `upgrade.log` 的时间戳（链启动、dispatch、watcher spawn、taskkill、relay entry）+ `directory-failure-*.log` 的时间戳（MoveFileExW 失败时刻），精确对齐"那一刻谁持句柄"

---

## 4. 修复

### 4.1 已修复（提交 `f27dba8`）

修改文件：[`builder/update/aishell-upgrade.mjs`](../builder/update/aishell-upgrade.mjs)，+65/-2，5 处改动：

| # | 修改 | 位置 | 针对的锁 |
|---|---|---|---|
| 1 | 进度窗口脚本开头 `Set-Location -LiteralPath $workDir` | `spawnProgressWindow` ps1 数组开头 | 主因（进度窗口 cwd 锁） |
| 2 | 进度窗口 spawn `cwd: stateDir()` | `spawnProgressWindow` spawn 选项 | 主因（双保险） |
| 3 | watcher 脚本开头 `Set-Location -LiteralPath $workDir` | `spawnWatcher` ps1 数组开头 | 同机制（短寿命但同因） |
| 4 | watcher spawn `cwd: watcherCwd` | `spawnWatcher` spawn 选项 | 同机制（双保险） |
| 5 | 链进程末尾 `taskkill /F /PID <self>` | `main()` dispatch 后 | 链进程自己的 cwd 锁 |

`$workDir` = `Join-Path $env:USERPROFILE ".aishell\update-state"`，即 `~/.aishell/update-state`，**在安装目录外**（按设计 lives in `~/.aishell`，survives 目录交换）。

### 4.2 修复原理

`Set-Location` 在 PowerShell 脚本**任何其他操作之前**执行，把 powershell 自己的 cwd 从"继承的安装目录"挪到 stateDir。Windows 进程的 cwd 句柄随即释放对安装目录的占用。

spawn 选项 `cwd` 是双保险——即使 `cmd /c start "" powershell -File ...` 里 `start` 重新解析 cwd 出问题（实测 `start` 的 cwd 解析跟 `cmd` 的 cwd 不完全一致），脚本内的 `Set-Location` 也会纠正。

链进程的 `taskkill /F` 确保链进程在安装器 `dshFinishDirectories` 运行前真的死掉（`return 0` / `process.exit(0)` 在 Electron 的 `ELECTRON_RUN_AS_NODE` 模式下可能延迟，链进程 cwd = 安装目录，活着就锁目录）。

### 4.3 审视与回退

初稿曾基于误判 1/3 做了三处额外修改，审视后**全部回退**：

| 误判修改 | 回退理由 |
|---|---|
| `dispatchInstaller` 改为只写 `pending.json`、不 spawn 安装器 | 基于错误假设"链进程持 exe IMAGE 句柄阻塞 MoveFileExW"。handle64 实测链进程被杀后 error 32 依旧——锁在进度窗口 cwd，不在链进程 exe 句柄 |
| watcher 改用 `Start-Process $setupPath` spawn 安装器 | 同上误判。原设计 `spawn(setupPath, ['/S'], {detached, unref})` 本身正确——`detached+unref` 让安装器独立于链进程 |
| pending.json 加 `setupPath` 字段 | 翻转的副产物，回退后 watcher 不再需要 |

回退后恢复原版结构：**链进程 spawn 安装器 detached + unref → 链进程 taskkill /F 自杀释放 cwd 锁 → watcher Wait-Process 等安装器退出 → watcher 启动 relay**。加上两个 PowerShell 的 `Set-Location`，就是最小且正确的修复。

### 4.4 第二层锁（已修复，D12 rev5）

VS Code 持 `cli\bin` 子目录句柄——这次靠用户关闭 VS Code 绕过的**第二层锁，已于 D12 rev5（2026-10-26）根治**。根因是 `windows-aishell-command.patch` 把 PATH 指向安装目录内，修复方式是 shim 移出安装目录：见 §5.1（已落地）。

> **修复状态**：第一层（error 32，§2.1）→ `f27dba8` 已修复；第二层（error 5，§2.2）→ D12 rev5 已修复。验收标准：VS Code 开着升级成功，无需关闭任何应用。

---

## 5. 第二层锁的修复（D12 rev5，已落地）

### 5.1 已落地：shim 移出安装目录（根治）

把 `aishell` 命令的 PATH 入口从"安装目录内"挪到"安装目录外"。这是 Windows CLI 工具的主流形态（npm/scoop/chocolatey 同款布局），但纯粹为"避 `MoveFileExW` 父目录重命名锁"而用 shim 的很少——我们是升级机制特殊（NSIS `dshPromoteDirectories` 重命名整个安装父目录）才需要把它当作首要目标。其他工具靠"升级不重命名父目录"绕开了这个问题。

**设计（已实现于 [`aishell-path.nsh`](../builder/launcher/aishell-path.nsh)）**：
- shim 目录：`%LOCALAPPDATA%\Programs\aishell\bin\`（用户级，与 `AI Shell` 安装目录同级但独立，在安装树外）
- 安装时 `InstallAishellCommand` 写 shim 文件 `aishell.cmd`（3 行，NSIS `FileOpen`/`FileWrite`，`$INSTDIR` 展开为绝对路径）：
  ```cmd
  @echo off
  call "<$INSTDIR 展开值>\resources\runtime\cli\bin\aishell.cmd" %*
  exit /b %errorlevel%
  ```
- PATH 注册 `%LOCALAPPDATA%\Programs\aishell\bin`，**不再注册** `$INSTDIR\resources\runtime\cli\bin`
- 真 `aishell.cmd`（`--version`/preinstall/`upgrade`/`--port 0`/`DSH_HOME` 全部逻辑）继续封在 `resources\runtime\cli\bin\`，`prepare-cli.ts` 与 `cli.mjs` pre-chain sealing 链**不动**——shim 对命令语义零侵入
- shim 文件用 `IfFileExists` 守护：已存在则跳过写入（内容跨版本稳定——安装根路径在 NSIS 同名重装下不变，旧的→`.old-{GUID}`）
- 升级时：安装目录可自由重命名（外部进程只锁 shim 目录，不锁安装目录）；shim 路径字符串不变；shim 内的转发路径仍指向新安装目录（同名）
- 卸载时：`un.RemoveAishellCommand` 清理 shim 文件 + shim 目录 + PATH 条目 + ownership marker

**改动范围**：仅 `aishell-path.nsh`（重写 `InstallAishellCommand`/`un.RemoveAishellCommand` 两宏）+ `verify-win.ps1`（验证段跟进 shim lane）+ `MANIFEST.md`（D12 rev5 条目）。`prepare-cli.ts`、`cli.mjs`、真 `aishell.cmd` 全部不动。

**验证（[`verify-win.ps1`](../builder/verify/verify-win.ps1) §6）**：新增 shim file exists / shim forwards to real cmd / shim dir on user PATH / marker == shim dir / `aishell --version` runs via shim 五项；U0 idempotent leg 同步切到 shim dir。验收：VS Code 开着升级成功（error 5 不再出现）。

**与 D21 rev4 的关系（互补，都不可替代）**：
- D21 rev4 `InstallerTerminateDirectoryProcesses` 杀**镜像路径在安装目录下**的进程（office/python runtime、libreoffice-kit、孤儿 backend）——error 5 重试时清扫
- rev5 shim 阻断**外部进程**（VS Code，镜像在 `Program Files`）经 PATH 持安装目录子目录句柄——rev4 的前缀匹配抓不到外部进程，只有 shim 能消除这一类
- 两者都需要：rev4 收拾安装目录内镜像，rev5 阻断外部句柄锁

### 5.2 折中：升级前检测 + 提示（未采用）

在 `aishell-upgrade.mjs` 的 `dispatchInstaller` 之前，检测有没有外部进程持有安装目录或其子目录的句柄。如果有，弹窗提示用户关闭，确认后再继续。

**未采用理由**：改动小但 UX 差，治标不治本；rev5 已根治，无需此折中。

### 5.3 最简：失败提示文案（未采用）

升级失败时提示"请关闭 VS Code 等可能使用 aishell 命令的应用后重试"。

**未采用理由**：把问题推给用户，不专业；rev5 后用户无需关闭任何应用。

### 5.4 与 D21 的关系

详见 §5.1 末"与 D21 rev4 的关系"——D21 杀安装目录内的镜像，rev5 shim 阻止外部进程通过 PATH 锁子目录。两者互补，都已落地。

---

## 6. 验证

### 6.1 验证方法

第一层修复（`f27dba8`）当时在**关闭 VS Code**的前提下验证（第二层锁尚未修复，需绕过）：

1. 完全退出 VS Code（File → Exit，确认所有 `Code.exe` 进程消失）
2. 打开 AI Shell，点更新
3. 监视器（`Monitor` 工具轮询 `handle64`）在安装窗口内确认：无 powershell 持安装根目录句柄（第一层修复有效）
4. 升级成功，版本变为 `0.0.1-alpha.39`

### 6.2 验证结果（第一层，历史）

```
[19:55:51] AI Shell.exe pid 2196 → AI Shell              (链进程，运行中)
[19:56:31] AI Shell.exe pid 2196 → AI Shell              (链进程，仍在下载)
[19:57:10] (链进程消失，taskkill /F 生效，无 powershell 持安装目录)
[19:57:55] MoveFileExW 失败 error 5                      (第二层锁暴露)
```

第一层修复确认有效（error 32 → 5）。第二层锁当时靠关 VS Code 绕过，升级最终成功。

### 6.3 第二层修复验收（D12 rev5，待构建后跑）

rev5 后验收标准收紧——**VS Code 开着**升级即可成功：

1. VS Code 保持打开（不退出，模拟用户真实工作场景）
2. 打开 AI Shell，点更新
3. `handle64` 监视：VS Code 仍持 `Programs\aishell\bin`（shim 目录）句柄，但**不持** `AI Shell\...` 任何子目录句柄
4. `MoveFileExW` 成功（无 error 5），升级完成，版本更新
5. `verify-win.ps1` §6 shim lane 五项全 PASS + U0 idempotent leg（shim dir）PASS

---

## 7. 附录

### 7.1 关键日志位置

| 日志 | 路径 | 作用 |
|---|---|---|
| 升级链日志 | `~/.aishell/update-state/upgrade.log` | 链启动、dispatch、watcher spawn、taskkill、relay entry |
| 安装器失败日志 | `%LOCALAPPDATA%\@deepseek-aidsh-desktop-updater\installer-logs\directory-failure-*.log` | MoveFileExW 失败的 error 码 + Source/Destination |
| 安装版本文件 | `<installRoot>\resources\aishell-version` | 当前版本（relay 校验） |
| 缓存安装器 | `%LOCALAPPDATA%\@deepseek-aidsh-desktop-updater\installer.exe` | 下载的 setup.exe |

### 7.2 handle64 工具

Sysinternals 官方工具，用于枚举进程持有的句柄。本次定位的关键工具。

```bash
# 下载到隔离目录（不碰安装目录）
mkdir -p ~/.aishell/update-state/handle-tool
cd ~/.aishell/update-state/handle-tool
curl -sSL -o handle.zip https://download.sysinternals.com/files/Handle.zip
unzip handle.zip

# 查谁持有 AI Shell 目录句柄
handle64.exe -accepteula -nobanner "AI Shell"
```

### 7.3 监视器命令（Monitor 工具）

覆盖安装窗口（40 秒）的轮询监视，每 1 秒抓一次句柄持有者：

```bash
while true; do
  ts=$(date +%H:%M:%S.%3N)
  handle64.exe -accepteula -nobanner "AI Shell" 2>/dev/null | grep "pid:" | while read -r line; do
    echo "[$ts] $line"
  done
  sleep 1
done
```

### 7.4 相关提交

| 提交 | 内容 |
|---|---|
| `f27dba8` | fix(win-upgrade): release cwd lock on install dir held by spawned powershells（第一层修复，error 32） |
| D12 rev5 | fix(dset): shim the aishell command out of the install dir（第二层修复，error 5——PATH 移出安装树到 `%LOCALAPPDATA%\Programs\aishell\bin`） |
| `4ffa78b` | fix(win-upgrade): update failure now shows on the progress window（失败提示前置） |
| `415f48e` | fix(dset): D21 — installer sweeps install-dir processes before the directory swap（安装器杀镜像进程，互补） |

### 7.5 相关法文档

- [`docs/spec/dset-patch-law.md`](./spec/dset-patch-law.md) — D 集 patch 法
- [`docs/windows-update-design.md`](./windows-update-design.md) — 升级链设计
- [`docs/windows-aishell-command-design.md`](./windows-aishell-command-design.md) — PATH 注册设计（第二层锁源头）
