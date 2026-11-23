# Windows 版更新机制适配方案设计

> 2026-10-19 · 本文是 [AI-Shell-Plan.md](../AI-Shell-Plan.md) §6 路线 A3（自有更新器）的 Windows 落地设计，与 [windows-build-design.md](./windows-build-design.md)（构建侧）平行。设计基于对 Linux 更新链全部源文件的核验（builder/update/、builder/launcher/、builder/install/、builder/release/、builder/dset/D13-D17、builder/verify/verify.sh --update 场景），所有结论给出推导与代码依据。
>
> **2026-10-20 重审**（3c362f3..d415f49，9 提交）：更新机制核心面（builder/update/、builder/launcher/、builder/cli.mjs、MANIFEST.md、D14 patch）零触及——五个核心决策全部维持。四 处修订：§4.6 增补 preserved-profile 升级腿（`e043de9` 的 seed-first 重排 + base-upgrade-law §2）；§4.7 增补上传阈值与 spec-sync 门注记（`d415f49`/`b55d580`）；§3/§5 引用 fold-first law（`6582142`）；§6 电池腿口径对齐。实施期新增法文档须走 [AGENTS.md](../AGENTS.md) 的两副本同步法（docs/spec/ ↔ .trellis/spec/ 同提交 + spec-sync.sh 零失败）。
>
> **2026-10-20 三审**（dsh 原生更新机制深度调查后回头审视）：五个核心决策维持，但暴露三个前两轮没发现的盲区——① **任务保护缺失**（官方 beforeRestart 钩子做 inspect/lock/stop Host 优雅关停，原方案硬杀进程会丢用户工作）→ §4.1 九步链新增阶段 0、§4.3 D14 hunk 改为"任务保护前置 + spawn"；② **全量下载 vs 官方差分下载体验差距**未显式承认 → 决策二精确化表述 + 新增 W-U14 风险；③ 决策二"官方自更新同此"表述不准（官方走 quitAndInstall 内部链，非直接 /S）→ 已修正。新增 W-U14/W-U15 风险、U5 腿增任务保护断言。

---

## 0. 一句话总结

> **发现层（feed + 更新器模块）Windows 已全量就绪、零改动复用；适配的主战场是执行层——用 Node 升级链（aishell-upgrade.mjs）替代 Linux 的 611 行 sh 链，安装替换从 "rm+tar 解包" 换成 "NSIS /S 原地重装"，进程管理从 pgrep/pkill 换成 tasklist+taskkill /T（必须排除自身 PID），状态文件（通道/缓存/拒绝记录）从安装目录外移到 `%USERPROFILE%\.aishell\update-state\`（NSIS 升级不触碰），D14 菜单的"下载更新"补一个 win32 spawn 分支；发布链把 gzip magic 检查换成 PE magic、win-x64 分支从 exit 1 占位变真实现；验证侧给 verify-win.ps1 加 -Update 场景（本地假 OBS）。**

---

## 1. Linux 更新机制解剖（五层模型）

适配前先把 Linux 链拆成五层，每层标 Windows 的复用度（§2 展开）。

### 1.1 发现层（feed + 版本权威）

| 组件 | 实现 | 文件 |
|---|---|---|
| feed | OBS `pkg/<V>/update.json` + `pkg/latest/update.json`，format 1，per-target `{url, sha256}`，相对 URL 按 feed 自身目录解析 | [builder/cli.mjs writeFeed](../builder/cli.mjs#L718)、[builder/release/refresh-feeds.sh](../builder/release/refresh-feeds.sh) |
| 版本权威 | `resources/aishell-version`（一行 dist 版本；asar manifest 保持底座版本——三重校验 law） | cli.mjs injectUpdateIdentity / injectUpdatePreChain |
| 解析/降级保护/缓存 | parseFeed / isUpdateNewer / compareSemver / isCacheFresh（1h no-update、12h update-available 双 TTL） | [builder/update/update-lib.mjs](../builder/update/update-lib.mjs) |
| 更新器模块 | check / download / status 三子命令，ELECTRON_RUN_AS_NODE 跑产物自带 Electron，零 registry 依赖（离线 law） | [builder/update/aishell-update.mjs](../builder/update/aishell-update.mjs) |

**Windows 现状**：全部已就绪。feed 生成已枚举 `win-x64 → ai-shell-win-x64-setup.exe`（cli.mjs:727）；更新器模块已随 NSIS **前置**封进 exe（D13 mandatory-policy-off.patch 的 extraResources 两条 + cli.mjs injectUpdatePreChain staging 到 `buildPaths.root/aishell-update-src/`）；`installRoot()` 已有 NSIS 布局分支（`basename(dir) === 'linux-unpacked' ? parent : dir`，aishell-update.mjs:51-59）；`localTarget()` 已产出 `win-x64`（:82-86）。builder/out/0.0.1-alpha.8/update.json 已带真实 win-x64 entry。

### 1.2 决策层（用户决定语义）

产品 law（2026-10-16 修订）：**更新器绝不替用户下载或换装**。三个触达面：

| 形态 | Linux 实现 | 用户拒绝后 |
|---|---|---|
| CLI 后台 notice | launcher `aishell` 每次调用（非 upgrade）后台跑 check（20s 等待上限、不 kill），打一行提示，任何失败=沉默（[launcher/aishell:100-117](../builder/launcher/aishell#L100)） | 每次调用都会再看到一行（不弹窗、不打扰） |
| 桌面启动询问 | `aishell-desktop` wrapper 启动时强制 check → zenity 问一次「现在升级/暂不升级」；暂不 → 写 declined.json，**该版本永不再问**（[launcher/aishell-desktop](../builder/launcher/aishell-desktop)） | declined.json（per-version） |
| 应用内菜单 | D14 patch：Check for Updates… → spawn 更新器模块 check；有新版弹「下载更新/稍后更新」；点下载 → detached spawn `aishell upgrade` + `AISHELL_UPGRADE_ACK=1`（点击即关闭授权）（first-party-update-menu.patch） | 用户主动检查，无 decline 记录 |

**Windows 现状**：D14 菜单 patch 是平台无关的 main.ts 改动——**check 部分直接可用**（spawn `process.execPath --expose-internals aishell-update.mjs check --json --force` 在 Windows 同样成立）；但**「下载更新」的执行 spawn 指向 `resources/aishell-launcher/aishell`**——这是 Linux 布局专属路径，Windows 产物里不存在（Windows CLI 在 `resources/runtime/cli/bin/aishell.cmd`）。**缺**：CLI 后台 notice、桌面启动询问、declined 语义。

### 1.3 执行层（upgrade 安装链）

Linux `aishell upgrade`（[launcher/aishell:153-577](../builder/launcher/aishell#L153)）九步：

```
1 check --json --force      → 新版本号；空响应/error = 检查失败 exit 1（不许伪装"已是最新"）
2 保存原通道                 → ORIG_CHANNEL（E1 law：latest 用户升级后仍跟踪 latest）
3 语言判定                   → 读 ~/.aishell/profiles/*/cordis.patch.yml 的 locale.preference，fallback LANG
4 先问后下载                 → pgrep 检测运行实例 → 终端 /dev/tty 或 zenity 询问；AISHELL_UPGRADE_ACK=1 跳过（授权路径）
5 下载+校验                 → curl -fL --retry 3 + .sha256 sidecar，sha256sum 比对；失败 exit 1
6 替换                      → rm -rf linux-unpacked → tar 解包 → chmod +x
7 命令/菜单刷新             → ln -sfn ~/.local/bin/aishell → .desktop 菜单（Exec 指向 wrapper）
8 通道恢复                   → 链刻意不写 .release-channel；belt-and-braces 恢复 ORIG_CHANNEL
9 relaunch                  → 3×4s 重试等单实例锁释放；AISHELL_FROM_WRAPPER=1 时不重启
```

外加 headless 镜像（无 tty + 有 GUI）：全链输出进日志 + fifo 喂 zenity --progress 实时百分比（curl 进度解析）——field 教训："沉默的 400MB 下载读作冻结"，进度可见性是硬需求。

**Windows 现状**：**完全缺失**。aishell.cmd（87 行）只做 preinstall guard + 官方 CLI 转发 + `web` 子命令 --port 0 注入，无 upgrade、无后台 check、无 --version 拦截（官方 CLI 会答底座版本 0.2.1-rc.2，而 Linux 答 dist 版本——PRD AC4 明确点名 --version，两端行为已经分叉）。

### 1.4 状态层

| 状态 | Linux 位置 | 写入者 |
|---|---|---|
| 本地版本 | `<installRoot>/linux-unpacked/resources/aishell-version` | 构建期（升级=随包换新）✓ 程序性状态随程序走 |
| 通道 | `<installRoot>/.release-channel` | install.sh 首装写、升级链 E1 保持 |
| 缓存/staging | `<installRoot>/.aishell-update/`（cache.json、download/、ready.json） | 更新器模块 |
| 拒绝记录 | `<installRoot>/.aishell-update/declined.json` | 桌面 wrapper |

**Windows 的真问题**：installRoot = `%LOCALAPPDATA%\Programs\AI Shell`，NSIS 升级 = 跑新 setup.exe → electron-builder NSIS 模板先静默调用旧 uninstaller 再装新。旧 uninstaller 删它记录的文件 + `RMDir $INSTDIR`（仅空目录才删）——`.release-channel` / `.aishell-update` 不在卸载清单里**通常**幸存，但这依赖"RMDir 只删空目录"的实现细节，且**换目录重装会整体丢弃**。Linux 链曾有同型事故（battery 实录：staging 放进被 wholesale-replace 的目录，暂存包被即将安装它的升级自己抹掉——aishell-update.mjs:37-50 的注释正是这次事故）。**结论：Windows 的用户性状态必须外移到升级永不触碰的目录。**

### 1.5 发布与验证层

- 发布：release.sh check/build/battery/publish/all；publish 含审批门（--yes 或逐字输版本号）、三方 sha 本地预检、逐 cp 独立 exit code、公网拉回核对（**gzip magic `1f8b`**）、refresh-feeds 全量扫（uniform-switch law：所有历史目录 feed 一律刷新 + 根相对 URL 重写）
- 双架构合并：latest/ 与版本目录 feed 是共享通道，后发架构吸收 OBS 已有 feed 的 targets（保先发 releasedAt），同 target 不同 bytes 拒绝
- 验证：verify.sh `--update <假OBS根>` 场景（825-1194 行）：本地 python http.server 假 OBS → 伪造更低版本目录 → 钉通道装旧版 → 断言 notice/模块检查/版本翻转/数据 canary 存活/通道保持/二次升级 no-op/declined 场景/netcut 场景

**Windows 现状**：release.sh 对 win-x64 的 battery 与 publish 均 `exit 1` 占位（M1.5 证据构建未完成）；publish_verify_dir 的 gzip magic 检查对 `.exe` 必然 FAIL（exe 是 PE 头 `MZ`）；verify-win.ps1 六组检查（smoke/preinstall/internalize/brand/compliance/restore/aishell 命令）**无 update 场景**。

---

## 2. 复用度矩阵（总览）

| 层 | 组件 | Windows 复用度 | 说明 |
|---|---|---|---|
| 发现 | feed 格式/生成/合并 | ✅ 零改动 | writeFeed 已枚举 win-x64；refresh-feeds 平台无关（发布机跑） |
| 发现 | update-lib.mjs | ✅ 零改动 | 纯逻辑，测试覆盖（update.test.mjs 已用 win-x64 entry 造例） |
| 发现 | aishell-update.mjs check/status | ✅ 零改动 | installRoot 已分支 NSIS 布局；localTarget 已出 win-x64 |
| 发现 | aishell-update.mjs download | ⚠️ 小改 | statfsSync 在 Windows 的可用性不确定——已有 try/catch 兜底（:213-222），保留即可；staging 路径需随状态外移（§4.4） |
| 决策 | D14 菜单 check | ✅ 零改动 | spawn Electron Node 模式平台无关 |
| 决策 | D14「下载更新」spawn | ❌ 需 patch hunk | 指向 Linux 专属 launcher 路径；且 Windows spawn .cmd 需 shell（§4.3） |
| 决策 | CLI 后台 notice | ❌ 需新增 | aishell.cmd 拦截 + start /b（§4.2） |
| 决策 | 桌面启动询问 + declined | ❌ 需新增（P1） | Windows 无 wrapper 层 → 应用内实现（§4.5） |
| 执行 | upgrade 安装链 | ❌ 全新 | aishell-upgrade.mjs（§4.1）——本文主体 |
| 状态 | 版本文件 | ✅ 零改动 | 随包走 |
| 状态 | 通道/缓存/staging/declined | ⚠️ 目录外移 | installRoot → `%USERPROFILE%\.aishell\update-state\`（§4.4） |
| 发布 | publish 流程 | ⚠️ 小改 | PE magic 分支；win-x64 占位变真实现（§4.7） |
| 验证 | update 场景 | ❌ 需新增 | verify-win.ps1 -Update（§4.6） |

---

## 3. 核心设计决策（五项，附推导）

### 3.1 决策一：升级执行链的宿主 = Node 模块，不是 batch 也不是 PowerShell

Linux 的执行链宿主是 sh（611 行）。Windows 候选：

| 候选 | 结论 | 理由 |
|---|---|---|
| batch（cmd.exe） | ❌ | 无 JSON 解析、无 HTTP、无进程原语、parse-time 变量展开陷阱（aishell.cmd 现有的 HAS_PORT workaround 就是这类坑的实录）；611 行 sh 的等价物在 batch 里不可维护 |
| PowerShell | ❌ 主链 | 执行策略门槛（-ExecutionPolicy Bypass 绕过但增加一层）；与"一个实现"哲学冲突——check/download 逻辑已在 Node 里，ps1 重写=第二实现 |
| **Node 模块（aishell-upgrade.mjs，ELECTRON_RUN_AS_NODE 跑产物自带 Electron）** | ✅ | **最大复用**：直接 import 同目录 update-lib.mjs（parseFeed/semver/降级保护）；fetch 是全局的；调用形态与 aishell-update.mjs、preinstaller 完全同构（aishell.cmd 已在用这个模式）；离线零依赖 law 天然满足；PowerShell 只做它擅长的——MessageBox 询问窗和进度窗（§3.5） |

**架构归属**：aishell-upgrade.mjs 放 `resources/aishell-update/`（与 aishell-update.mjs 同层），构建期由 cli.mjs `injectUpdatePreChain` 一起 staging → extraResources 封进 exe（D13 patch 现有注入点，零新 patch）。职责切分与 Linux 相同：aishell-update.mjs = 纯检查/下载/暂存（产物级）；aishell-upgrade.mjs = 安装语义（询问、杀进程、装、重启——发行层拥有）。

### 3.2 决策二：安装替换 = 校验过的 setup.exe 走 NSIS `/S` 原地重装

- Linux 是 `rm -rf linux-unpacked && tar -xzf`（目录替换，天然原子）；Windows 产物本身就是安装器——**升级 = 重跑 setup.exe**。这与官方 DSH 桌面版的升级**目标同构**（都是 NSIS 原地重装进同 `InstallLocation`），但**路径不同**：官方走 electron-updater 的 `quitAndInstall(true, true)`（内部触发差分包应用 + 签名 publisher 校验 + NSIS 调用），A3 走自有的 `/S` 直接调用（跳过 electron-updater，校验由 A3 的 sha256 前置完成）。两条路径都落在"NSIS 原地重装"这个最终机制上，但 A3 不复用 electron-updater 的中间层——这是"底座无关"决策的必然代价（见 W-U14 下载体验差距）
- `/S` 静默 + per-user 安装（`perMachine: false`）：无 UAC、无 UI，装到注册表 `InstallLocation` 记录的同目录——原地升级
- **"先问后下载"次序保留**（Linux 2026-10-17 修订的 field 教训）：同意关闭运行实例的授权先拿到，再进入分钟级下载
- **下载与安装分离**：先下载到 staging 并 sha256 校验（校验通过才落盘，不通过不落盘——与 aishell-update.mjs cmdDownload 同 law），**校验通过的 exe 才允许执行**。签名（W2）后此链天然获得 Authenticode 加成
- PATH 注册无需升级链操心：D12 的 NSIS `customInstall` 宏幂等（同目录重装 = 同 $INSTDIR → 跳过写入），`aishell.cmd` 由安装器重新落位
- 数据域 `%USERPROFILE%\.aishell` 不在安装目录，升级天然不动——与 Linux 相同的"数据与凭据不受升级影响"保证

### 3.3 决策三：状态外移——`%USERPROFILE%\.aishell\update-state\`

推导见 §1.4。设计：

```
%USERPROFILE%\.aishell\              ← 数据域（D2，升级永不触碰）
  update-state\                       ← 新增：Windows 更新状态域
    .release-channel                  ← 通道（首装无此文件 → 代码已兜底 'latest' ✓）
    cache.json                        ← check 缓存
    download\                         ← staging（setup.exe + ready.json）
    declined.json                     ← P1 桌面启动询问的拒绝记录
```

选 `%USERPROFILE%\.aishell\` 而非 `%APPDATA%\AI Shell\`：与数据域同根（"aishell 域承载状态，安装目录只承载程序"两端同语义）、与 D8 coexistence 身份一致、无 Roaming 漂移。`~/.aishell` 在 Windows 已是项目既定数据域（D2 + aishell.cmd 的 `DSH_HOME=%USERPROFILE%\.aishell`）。

### 3.4 决策四：进程检测/关闭 = tasklist 按 PID + taskkill /T，**必须排除自身**

这是 Windows 适配最隐蔽的陷阱：

- 升级链跑在 `ELECTRON_RUN_AS_NODE` 模式下，`process.execPath` **就是 `AI Shell.exe`**——按映像名 `taskkill /IM "AI Shell.exe" /T /F` 会**把自己也杀掉**，链在中途蒸发（Linux 无此问题：pkill -f 匹配安装目录二进制路径，sh 脚本自身不匹配）
- 正解：`tasklist /FI "IMAGENAME eq AI Shell.exe" /FO CSV /NH` 解析 PID 列表 → **排除 `process.pid`** → 逐个 `taskkill /PID <pid> /T /F`（/T 树杀，覆盖 Electron 主进程的 Host 子进程——对应 Linux 的 pgrep 安装目录二进制）
- `AI Shell.exe` 名不硬编码：`basename(process.execPath)` 自解析（比 Linux 硬编码 `@deepseek-aidsh-desktop` 更稳，productName 变更零牵连）
- detached 语义验证：D14 菜单路径 spawn 的 cmd → 升级链进程是 **detached 独立树根**，taskkill 杀 app 树时链自身不在树内 ✓；CLI 路径用户终端直跑，同样独立

### 3.5 决策五：询问/进度 UI = PowerShell（仅 UI，零业务逻辑）

| 场景 | Linux | Windows |
|---|---|---|
| 关闭询问（有终端） | `/dev/tty` read | console `SET /P` 等价物（Node readline） |
| 关闭询问（headless，app 内触发） | zenity --question | `powershell -NoProfile -Command Add-Type System.Windows.Forms; MessageBox::Show(...)`（返回值经 %ERRORLEVEL% 区分 Yes/No） |
| 下载进度（headless） | fifo 喂 zenity --progress 实时百分比 | PowerShell WinForms 进度窗；Windows 无 fifo，**Node 每秒写 `progress.txt`（单行百分比），ps1 轮询 tail 驱动进度条**——保住"真实的爬升 0→100"（field 教训：假进度读作冻结；无进度同样读作冻结，不可省） |
| 结果提示 | zenity --info / --error | PowerShell MessageBox |

- 语言判定：读 `%USERPROFILE%\.aishell\profiles\*\cordis.patch.yml` 的 `locale.preference`（把 Linux 的 awk 逻辑用 JS 重写，entry-aware 解析 `- id: locale` 下的 `preference:`），fallback `Intl.DateTimeFormat().resolvedOptions().locale`（zh-CN → zh）；文案表与 Linux 的 T_* 双语集对齐
- `AISHELL_UPGRADE_ACK=1` 授权语义原样保留（app 内"下载更新"点击 = 关闭授权，跳过询问直接杀）；`AISHELL_FROM_WRAPPER` 剥离逻辑随 D14 hunk 一并进 win32 分支

---

## 4. 详细设计

### 4.1 `builder/update/aishell-upgrade.mjs`——Windows 升级链（新增，约 300 行）

```
aishell upgrade（Windows 链，与 Linux 九步对齐 + ★任务保护前置）
────────────────────────────────────────────────
0  入口：aishell.cmd 拦截 "upgrade" → spawn <exe> --expose-internals aishell-upgrade.mjs upgrade
   （或 D14 菜单：cmd.exe /c aishell.cmd upgrade，detached，AISHELL_UPGRADE_ACK=1）

   ★ 任务保护（app 内、spawn 升级链之前——D14 hunk 职责，非本 .mjs）：
     D14 win32 分支在 spawn aishell.cmd upgrade 之前，必须先调 Host 的任务保护协议
     （镜像官方 beforeRestart 钩子 main.ts:591-638）：
       host.updateTasks('inspect') → 有活跃任务 → 弹「停止任务并升级/稍后」确认
       确认 → host.updateTasks('lock') → backend.stop() 优雅关停 → platformView.closeAndWait()
     只有 Host 已优雅关停（或无活跃任务）后才 spawn 升级链。
     ACK=1（菜单"下载更新"点击）= 用户已在前述确认里同意停止任务，升级链可直接进入进程检测。
     从 CLI（aishell upgrade）发起时，app 可能未在运行——无 Host 可保护，跳过此阶段。

1  check --json --force（复用 aishell-update.mjs 同款逻辑：import update-lib + 相同 fetch 契约）
   ├─ 空响应/error → 「检查更新失败」exit 1（不许伪装"已是最新"——Linux 同 law）
   └─ 无新版 → 「已是最新」exit 0

2  保存原通道：读 %USERPROFILE%\.aishell\update-state\.release-channel → ORIG_CHANNEL
   （不存在视为 latest；E1 law：升级后保持用户原选择）

3  语言判定：profile cordis.patch.yml preference → Intl locale fallback；生成 T_* 双语文案

4  钉版下载 URL：feedUrl = <bucket>/<NEW_VERSION>/update.json（钉到 feed 版本目录，
   绝不 latest——check 与安装 bytes 必须一致，防 latest 竞态；Linux 同 law）
   targetEntry.url 相对解析 → resolveTargetUrl（复用 update-lib）

5  进程检测/关闭（任务保护已在阶段 0 由 D14 hunk 完成 Host 优雅关停；此处只处理残留进程）：
   ├─ 检测运行实例：tasklist /FI "IMAGENAME eq <basename(execPath)>" /FO CSV /NH
   │   → PID 列表排除 process.pid（★ 决策四：IM 杀法会自杀）
   ├─ 有实例 且 无 AISHELL_UPGRADE_ACK → 询问（终端 readline / PowerShell MessageBox）
   │   拒绝 → 「已取消，当前版本保持不变」exit 0（用户选择，非失败——Linux rc 90 同语义）
   ├─ 有实例 且 ACK=1 → 直接 taskkill /PID <pid> /T /F（授权路径；Host 已优雅关停，此处只清残留 Electron 壳）
   └─ 无实例 → 跳过

6  下载 + 校验：
   ├─ 磁盘预检（~600MB）：statfsSync try/catch（Windows 不可用则放行，下载自会失败）
   ├─ fetch 流式读（content-length 累计）→ sha256 增量 hash → 进度输出
   │   ├─ 有终端：console \r 百分比（比 Linux 简单）
   │   └─ 无终端：每秒写 staging\progress.txt + PowerShell 进度窗轮询（决策五）
   ├─ 校验失败 → 不落盘（buffer 从未写盘，无半装）「校验失败，下载已丢弃」exit 1
   └─ 校验通过 → 落盘 staging\ai-shell-win-x64-setup.exe + ready.json（含 version/url/sha256）
   注：A3 全量下载（非官方 blockmap 差分）——见 W-U14 风险登记，这是底座无关决策的代价

7  安装：spawn staging 的 setup.exe，参数 /S
   ├─ 等待退出（exit 0 = 成功）
   ├─ NSIS 内部：静默调旧 uninstaller（只删其清单文件）→ 解压新文件 → D12 宏幂等刷 PATH
   └─ 非零退出 → 「升级失败，当前版本保持不变」+ 日志路径 exit 1
      （NSIS 失败模式 = 半装，弱于 Linux 的 rm+tar 原子性——风险登记 W-U1，缓解：重跑幂等）

8  验证 + 通道恢复：
   ├─ 重读 <installRoot>\resources\aishell-version == NEW_VERSION（装完自证，防 NSIS 静默失败假成功）
   └─ E1 belt-and-braces：ORIG_CHANNEL 与磁盘不一致则恢复（链自身不写 channel）

9  relaunch：detached spawn <installRoot>\AI Shell.exe
   ├─ 3×4s 重试等单实例锁释放（D8；Linux 同款锁竞态实测存在）
   └─ AISHELL_FROM_WRAPPER=1 时不重启（未来 wrapper 语义预留；Windows P1 应用内询问不产生此变量——
      此旗只来自"启动询问同意升级"路径，应用内实现时由 D14 hunk 维护）
```

**实现骨架**（关键函数签名）：

```js
#!/usr/bin/env node
// aishell-upgrade.mjs — Windows upgrade chain (A3 Windows leg).
// Runs in ELECTRON_RUN_AS_NODE mode against the packaged Electron binary,
// same invocation form as aishell-update.mjs / the preinstaller.
import { spawnSync, spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseFeed, isUpdateNewer, resolveTargetUrl, compareSemver } from './update-lib.mjs'

const resourcesDir = () => dirname(dirname(fileURLToPath(import.meta.url)))   // …\resources
const installRoot = () => { /* 同 aishell-update.mjs 的 NSIS 布局走法 */ }
const stateDir = () => join(process.env.USERPROFILE, '.aishell', 'update-state')  // ★ 决策三
const exeName = () => basename(process.execPath)                              // ★ 决策四：不自硬编码

function runningInstances() {
  // tasklist /FI "IMAGENAME eq AI Shell.exe" /FO CSV /NH → ["1234","5678"] 排除 process.pid
}
function askClose(t) { /* 有终端: readline；无终端: powershell MessageBox → 6=yes 7=no */ }
function killTree(pid) { /* taskkill /PID <pid> /T /F */ }
async function downloadWithProgress(url, sha256, progressSink) { /* 流式 fetch + hash */ }
function runInstaller(exePath) { /* spawnSync(exePath, ['/S']) + 退出码 */ }
function relaunch() { /* detached spawn + 3×4s 存活探测 */ }
```

### 4.2 `builder/launcher/aishell.cmd` 改造（现有 87 行 → 约 130 行）

三个拦截，全部对齐 Linux launcher 的既有行为：

```bat
rem === 1. --version 拦截（对齐 Linux：答 DIST 版本，官方 CLI 会答底座 0.2.1-rc.2）===
if /i "%~1"=="--version" if exist "%VERSION_FILE%" (
  type "%VERSION_FILE%"
  rem 版本号第一行，然后跑完 check（上限 20s，notice 落在数字之后——Linux 同款次序）
  "%EXE%" --expose-internals "%UPDATE%" check
  exit /b 0
)

rem === 2. 后台 notice（对齐 Linux launcher:100-117：非 upgrade 子命令时后台 check，===
rem ===    任何失败=沉默；start /b 不等待，输出仍进本控制台——abandoned-subshell 语义）===
if /i not "%~1"=="upgrade" (
  start "" /b "%EXE%" --expose-internals "%UPDATE%" check
)

rem === 3. upgrade 拦截 → 升级链（本文主体）===
if /i "%~1"=="upgrade" (
  "%EXE%" --expose-internals "%UPGRADE%" upgrade
  exit /b %errorlevel%
)
```

路径变量（沿用现有 %~dp0 相对走法）：

```bat
set "UPDATE=%~dp0..\..\..\aishell-update\aishell-update.mjs"
set "UPGRADE=%~dp0..\..\..\aishell-update\aishell-upgrade.mjs"
set "VERSION_FILE=%~dp0..\..\..\aishell-version"
```

**batch 陷阱防复发**（现有文件已踩过的类）：拦截判断保持在顶层独立 `if`（不用嵌套块——parse-time 展开会让块内 `set` 对同块 `if not defined` 不可见，HAS_PORT workaround 的教训）；`%~1` 比较用 `/i`。**业务逻辑零进 batch**——upgrade 只做一行转发，链本体全在 .mjs（决策一）。

后台 notice 的次序：放在 preinstall guard **之前**（对齐 Linux："notice 是慢首启的第一行"），guard 保持现状。

### 4.3 D14 patch 新增 win32 hunk——「下载更新」的执行 spawn（含任务保护前置）

现 hunk（first-party-update-menu.patch:132-148）spawn `join(process.resourcesPath, 'aishell-launcher', 'aishell')`——Linux 布局专属。追加平台分支，**且 Windows 分支在 spawn 前必须先做任务保护**（镜像官方 `beforeRestart` 钩子 main.ts:591-638——只有 app 活着时能跟 Host 说话，升级链在 app 外跑时已无 Host 可保护）：

```ts
if (choice.response === 0) {
  const { spawn } = await import('node:child_process')
  if (process.platform === 'win32') {
    // ★ 任务保护前置（镜像官方 beforeRestart：inspect → lock → stop Host → close platformView）。
    // ACK=1 语义因此从"点击=同意关闭"精确化为"点击=已在前置确认里同意停止活跃任务"。
    // backend.host 获取方式与官方 beforeRestart 同源（main.ts:595-596 的 host 引用）。
    const host = backend.host
    if (host !== undefined) {
      const active = await host.updateTasks('inspect')
      if (active) {
        // 有活跃任务：弹停止确认（官方 updateActiveTasks 文案 + stopTasks/later 按钮）
        const confirm = await ordinaryMessageBox({ type: 'warning', title: locale.messages.updateTitle,
          message: locale.messages.updateActiveTasks, detail: locale.messages.updateActiveTasksDetail,
          buttons: [locale.messages.updateStopTasks, locale.messages.updateLater], cancelId: 1 })
        if (confirm.response !== 0) return  // 用户选择稍后——不 spawn 升级链
      }
      await host.updateTasks('lock')
      try {
        await platformView.closeAndWait()
        await backend.stop()  // 优雅关停 Host（比 taskkill /T /F 多保留任务状态落盘机会）
      } catch (error) {
        await host.updateTasks('unlock').catch(() => undefined)
        throw error
      }
    }
    // Host 已优雅关停（或无 Host——CLI 发起路径）→ spawn 升级链处理残留 Electron 壳
    const cmd = join(process.resourcesPath, 'runtime', 'cli', 'bin', 'aishell.cmd')
    const child = spawn('cmd.exe', ['/d', '/s', '/c', `"${cmd}" upgrade`], {
      detached: true, stdio: ['ignore', 'ignore', 'ignore'],
      windowsVerbatimArguments: true,
      env: { ...process.env, AISHELL_UPGRADE_ACK: '1', AISHELL_FROM_WRAPPER: undefined } })
    child.unref()
  } else {
    const launcher = join(process.resourcesPath, 'aishell-launcher', 'aishell')  // 原路径不动
    const child = spawn(launcher, ['upgrade'], { detached: true, stdio: ['ignore', 'inherit', 'inherit'],
      env: { ...process.env, AISHELL_UPGRADE_ACK: '1', AISHELL_FROM_WRAPPER: undefined } })
    child.unref()
  }
}
```

要点：
- **任务保护是 Windows 分支的硬前置**：不保护就 spawn 升级链 = 硬杀 Host 丢用户工作。官方 beforeRestart 是 app 内做的（Host IPC 只有 app 活着时可达），所以这必须在 D14 hunk 里做、在 spawn 之前
- **ACK=1 语义精确化**：不再是模糊的"点击=同意关闭"，而是"已在前置任务确认里同意停止活跃任务"——升级链阶段 5 看到 ACK=1 就知道 Host 已被 app 优雅关停，只清残留 Electron 壳即可
- **Linux 分支不加任务保护**：Linux 的 `aishell upgrade` 链里 pgrep/pkill 也是硬杀，但 Linux 链已有 `/dev/tty` 询问作为粗粒度保护（用户在终端交互时能看见任务）；且 Linux 的 apply-on-quit 历史已验证可接受。Windows 从 app 内 detached 发起、无终端可见，任务保护更显必要。未来 Linux 也可对齐这个前置（独立 rev）
- **`spawn('.cmd')` 裸调用在 Node 20+ 直接 EINVAL**（CVE-2024-27980 后强制 shell）——必须经 `cmd.exe /c`，`windowsVerbatimArguments: true` 保引号
- stdio `ignore` 而非 Linux 的 `inherit`：Windows app 是 GUI 进程无控制台，inherit 无意义；链内自建进度窗（决策五）
- `AISHELL_FROM_WRAPPER` 剥离逻辑与 Linux 同款
- **D-set 计数不变**：这是 D14 的 rev 演进（同 patch 加 hunk），非新 D。MANIFEST.md D14 条目更新一句话 + 审计行核对

### 4.4 `builder/update/aishell-update.mjs` 状态目录改造（小改）

```js
// 现：cacheDir/stagingDir/channel 全锚 installRoot()（= Windows 的安装目录内）★ 必须外移
function stateDir() {
  // Linux: <installRoot>/.aishell-update（~/.aishell-app 下，目录替换不动它——已是安全位置）
  // Windows: %USERPROFILE%\.aishell\update-state（NSIS 升级/换目录重装都不触碰）
  return process.platform === 'win32'
    ? join(process.env.USERPROFILE, '.aishell', 'update-state')
    : join(installRoot(), '.aishell-update')
}
function cacheDir() { return stateDir() }
function stagingDir() { return join(stateDir(), 'download') }
function channel() { /* 读 stateDir()/.release-channel，其余逻辑不变 */ }
```

- Linux 行为**零变化**（分支只在 win32 走新路径）；`localVersion()` 不动（版本文件在 resources/，随程序走——正确归属）
- cmdDownload 的 statfsSync 保留 try/catch（Windows 上 statfs 不可用时放行，下载自会失败——现有兜底已覆盖）
- **upgrade 链与桌面询问（P1）读写同一 stateDir**——三个形态（CLI/菜单/启动询问）状态一致，declined.json 语义跨形态成立
- 同步更新 update.test.mjs：stateDir 分支的纯逻辑测试（channel 默认 latest、declined 读写）

**注意时序**：已发布的 Linux 版本不受影响（Linux 路径不变）；Windows alpha.8 及之前产物里封的 aishell-update.mjs 是旧路径——但 Windows 尚无发布通道（publish exit 1），无存量用户，**无迁移负担**（这是"Windows 适配在 M1.5 之后做"的红利：状态布局一次定型）。

### 4.5 P1（后续 rev）：桌面启动询问——应用内实现，Windows 不引入 wrapper 层

Linux 的启动询问由 XDG 菜单 Exec 指向 `aishell-desktop` wrapper 实现。Windows **不给快捷方式包 wrapper**（NSIS 建的快捷方式直指 `AI Shell.exe`；外挂 cmd wrapper 会引入启动延迟 + 控制台窗口闪烁，反体验）。对齐路径是**应用内**：

- D14 再一个 rev（rev11）：`app.whenReady()` 后、窗口创建前，静默跑 check（走 1h 缓存 TTL——aishell-update.mjs check 的非 force 路径天然带缓存快路径，冷启开销 = 一次本地读 + 可能一次 5s 超时上限的 fetch，不阻塞窗口创建，异步并行）
- 有新版且 `stateDir()/declined.json` 未记录该版本 → 原生 `ordinaryMessageBox` 问一次「现在升级/暂不升级」（D15/D16 加固过的对话框基建直接复用）
- 同意 → 与 §4.3 完全相同的 detached spawn 链（含 ACK）；暂不 → 写 declined.json（该版本永不再问，Check for Updates… 菜单随时可再查）
- **语义与 Linux wrapper 完全同构，实现面更优**（原生 UI、无闪烁）。可作为 Linux 端未来统一方向（wrapper 退役、两端都应用内），但本方案不动 Linux

此项**独立可延期**：P0 落地后 Windows 已具备"CLI notice + 菜单主动检查 + aishell upgrade"三个触达面，启动询问是体验补齐而非语义缺口（没有它也绝不违反"不替用户换装"law——只是发现新版要主动查）。

### 4.6 `builder/verify/verify-win.ps1 -Update`——update 验证场景（新增）

镜像 verify.sh `--update`（825-1194 行）的腿设计，参数与本地假 OBS：

```powershell
powershell -ExecutionPolicy Bypass -File builder/verify/verify-win.ps1 `
  -Installer <setup.exe> -Update <standin-root> [-Previous <old-setup.exe>]
```

**假 OBS 搭法**：standin 根下 `pkg/<V>/ + pkg/latest/`（exe + .sha256 + update.json，与 release.sh battery 的 /tmp 替身同构）；HTTP 服务用 `python -m http.server <port>`（验证机已要求 Node + Python 依赖同级）或 PowerShell `HttpListener` 作业；升级链侧 `AISHELL_BUCKET_BASE=http://127.0.0.1:<port>/pkg` 传入。

**腿清单**（对齐 Linux 场景逐条 + base-upgrade-law §2 的升级腿法）：

| # | 腿 | 断言 |
|---|---|---|
| U0 | **preserved-profile 升级腿**（`-Previous` 有时**必跑**，seed-first）：先用**旧版 setup.exe** 安装并首启播种 profile（Host-ready 锚点）→ 关闭 → 装新版（同 `%USERPROFILE%`）→ 首启 → Host ready 即绿 | 与 [verify.sh](../builder/verify/verify.sh) `e043de9` 重排后的顺序法完全同构：**seed 必须先于主流程**——主流程后 seed 测的是降级（`.31-home + .30-app` 的现场教训），非发布阻断路径。Windows 特有断言：升级后 `%USERPROFILE%\.aishell\update-state\` 状态完好（通道/缓存不被 NSIS 卸载清除——§3.3 布局的直接验证）；D12 PATH/ownership marker 幂等重装后完好 |
| U1 | 安装当前版 → `aishell upgrade`（指向假 OBS，feed=latest 同版） | 「已是最新」exit 0；staging 无残留 |
| U2 | 伪造更低版本 OLD_CHANNEL 目录（semver 递减，同 Linux 算法）→ 装旧版 → `aishell upgrade` | 版本翻转到新版；`aishell --version` == 新版；数据 canary（`%USERPROFILE%\.aishell` 内预置文件）存活；PATH/ownership marker 完好（D12 幂等重装）；**通道保持**（.release-channel 仍 latest） |
| U3 | 二次 upgrade（已最新） | no-op，无下载无安装 |
| U4 | 运行中实例 + 终端询问拒绝 | 「已取消」exit 0；旧版完好；app 未被杀 |
| U5 | 运行中实例 + ACK=1（模拟菜单授权）+ **活跃任务场景** | app 树（含 Host 子进程）被杀；升级完成；relaunch 存活（等锁重试生效）。**新增任务保护断言**：菜单授权路径先经 `host.updateTasks('inspect')` 发现有活跃任务 → 弹停止确认 → 用户同意 → `backend.stop()` 优雅关停（Host 任务状态落盘）→ 才 spawn 升级链；任务数据不丢 |
| U6 | **netcut**：杀 HTTP 服务 → upgrade | 干净失败 exit ≠ 0；旧版完好可启动；staging 清空；不落任何半装 |
| U7 | sha 篡改（feed 与 sidecar 不一致） | 校验失败，**exe 不落盘不执行**；旧版完好 |
| U8 | P1 落地后：declined 场景 | 启动询问不再现该版本；菜单 Check for Updates… 可再查 |

U0/U5/U6 是 Windows 特有风险的直接覆盖（状态外存布局、自杀式 taskkill 回归、半装防线）。

**battery 接线**（release.sh `cmd_battery` 的 win-x64 manual-mode 指引，对齐 arm64 模式）：`-Previous` 从 `builder/out/` 前一版本目录自动探测（无前版时明示警告——与 release.sh 既有口径一致，base-upgrade-law lane D 同裁量）。

### 4.7 发布链 win-x64 适配（release.sh）

三处改动：

**① publish_verify_dir 的 magic 检查按 target 分支**：

```bash
case "$tar_name" in
  *.tar.gz) magic_want="1f8b" ;;   # gzip
  *.exe)    magic_want="4d5a" ;;   # PE (MZ)
esac
[ "$magic" = "$magic_want" ] || { echo "FAIL: pull-back $d/$tar_name magic $magic, expected $magic_want" …; }
```

（exe 场景的 `size_download`/三方 sha 核对逻辑不变，全部复用。）

**② battery 的 win-x64 分支**：镜像 arm64 manual mode——battery 必须在 Windows 机跑（verify-win.ps1 安装并执行产物 exe，无交叉执行），从 Linux 机打印指引：

```
battery: win-x64 MANUAL MODE — on the Windows machine:
  powershell -ExecutionPolicy Bypass -File builder/verify/verify-win.ps1 -Installer <exe> -Update <standin> [-Previous <旧版 exe>]
（产物 + 假 OBS 材料从 builder/out/<V>/ 拷到 Windows 机；-Previous 从 builder/out/ 前版目录自动探测）
```

**③ publish 的 win-x64 分支**：占位改真实现。publish 本身平台无关（hcloud obs cp + curl 拉回 + python3 json——Linux 发布机全有）；**从 Linux 机发布 Windows 产物**（arm64 的既有模式：Windows 机 build + battery，`builder/out/<V>/` 拷回，Linux 机 publish）。双架构合并 law 已天然覆盖 win-x64 target（merge-with-disk + OBS 吸收），refresh-feeds 的根相对 URL 重写对 exe 同样成立。

**2026-10-20 重审增补**：
- 上传行已带 `-threshold=419430400`（`d415f49`：hcloud 多段通道不携带 acl 头、桶策略拒绝 >50MB 上传——400MB 阈值覆盖本线全部产物）。实测 Windows setup.exe 283-286MB < 400MB，余量约 114MB；**若 Windows 产物未来逼近 400MB（如 W2 签名增长、payload 扩容），须同步抬阈值**——win-x64 的 publish 分支直接复用现有行即可，无需另改，但把尺寸水位线记入风险登记（W-U13）。
- `release.sh check` 第 9 项 spec-sync 门（`b55d580`）与发布平台无关，win-x64 路径不豁免；本方案实施期的任何新法文档（如 verify-win update 腿口径）若入 docs/spec/，须按 [AGENTS.md](../AGENTS.md) 两副本同步法同提交更新 `.trellis/spec/` 并过 `spec-sync.sh`。

**M1.5 证据构建的衔接**：本方案的 U0 前置 = windows-build-design.md §11 的 W1（NSIS unsigned）产物真实可装可跑。发布侧改动与 M1.5 并行无依赖，但 publish 的首次 win-x64 运行必须等 battery 绿。

---

## 5. 文件清单

| # | 文件 | 操作 | 改动量 | 性质 |
|---|---|---|---|---|
| 1 | `builder/update/aishell-upgrade.mjs` | **新增** | ~300 行 | Windows 升级链（§4.1） |
| 2 | `builder/launcher/aishell.cmd` | 修改 | +~45 行 | --version/后台 notice/upgrade 三拦截（§4.2） |
| 3 | `builder/update/aishell-update.mjs` | 修改 | ~15 行 | stateDir() win32 分支（§4.4） |
| 4 | `builder/dset/first-party-update-menu.patch` | 修改 | +1 hunk | D14 rev：下载更新 win32 spawn 分支（§4.3） |
| 5 | `builder/cli.mjs` | 修改 | +2 行 | injectUpdatePreChain 追加 cp aishell-upgrade.mjs |
| 6 | `builder/dset/MANIFEST.md` | 修改 | 1 条目 | D14 描述 + 审计行 |
| 7 | `builder/verify/verify-win.ps1` | 修改 | +~230 行 | -Update 场景九腿（§4.6，含 U0 preserved-profile 升级腿） |
| 8 | `builder/release/release.sh` | 修改 | ~40 行 | PE magic 分支 + battery/publish win-x64 真实现（§4.7） |
| 9 | `builder/update/update.test.mjs` | 修改 | +~30 行 | stateDir/declined 纯逻辑测试 |
| 10 | `README.md` / `README.zh.md` | 修改 | 各 ~10 行 | Windows 更新使用说明（aishell upgrade / 菜单） |
| 11 | （P1）`first-party-update-menu.patch` | 修改 | +1 hunk | rev11：应用内启动询问 + declined（§4.5，独立可延期） |

**D-set 计数不变（D=17）**：全部 Windows 更新适配走 D14 单 patch 演进 + 发行层文件（launcher/update 目录本就不进 D-set 审计）。**这正是 [dset-patch-law](../docs/spec/dset-patch-law.md) §2 fold-first law 的直接应用**（`6582142` 成文）：D14 的 win32 spawn 分支是既有 subject（first-party update menu）的 rev，检查表第 1 条"属于既有 patch 的 subject？→ fold"即命中；第 2 条"发行仓层外代码？→ 非 D-patch"覆盖 aishell-upgrade.mjs/aishell.cmd 改造（builder/update、builder/launcher 不进官方源）。aishell-upgrade.mjs 随 extraResources 封包，复用 D13 patch 现有注入点（`buildPaths.root/aishell-update-src → aishell-update` 目录级复制，新文件自动带上）。

---

## 6. 实施阶段

```
U0（前置，= M1.5/W1）：NSIS unsigned 产物证据构建绿（installable + 首启预装 + aishell 命令）
     ↓
U1（P0，一个发布内聚完成）：
   a. aishell-update.mjs 状态外移 + 单测          （§4.4，~0.5 天）
   b. aishell-upgrade.mjs 升级链 + aishell.cmd    （§4.1/4.2，~2 天）
   c. D14 win32 hunk + cli.mjs 封包               （§4.3，~0.5 天）
   d. verify-win.ps1 -Update 场景                 （§4.6，~1.5 天，含 U5/U6 实录调优）
   e. release.sh PE magic + win-x64 分支          （§4.7，~0.5 天）
   f. Windows 机全链 battery 绿 → 首个带更新能力的 win-x64 alpha 发布
     ↓
U2（P1，独立 rev）：
   g. 应用内启动询问 + declined.json（D14 rev11）（§4.5，~1 天 + 验证腿 U8）
   h. W2 签名链接入（SafeNet eToken，windows-build-design §11 W2）→ 升级链零改动
      （签名 exe 经同一下载+校验+安装路径，Authenticode 自动生效）
```

---

## 7. 风险登记

| # | 风险 | 等级 | 缓解/状态 |
|---|---|---|---|
| W-U1 | NSIS `/S` 原地升级原子性弱于 Linux rm+tar（逐文件解压，中途失败=半装） | 中 | 接受——electron-builder 官方升级路径同此；缓解：下载已 sha256 预校验、安装后重读 aishell-version 自证（§4.1 步骤 8）、重跑 setup.exe 幂等自愈；verify U6 覆盖失败路径 |
| W-U2 | 状态文件（通道/缓存/declined）被 NSIS 升级或换目录重装清除 | 已消 | 状态外移 `%USERPROFILE%\.aishell\update-state\`（§3.3/4.4）；Windows 无存量用户，一次定型 |
| W-U3 | taskkill /IM 自杀（升级链自身就是 AI Shell.exe） | 高→已设计 | 按 PID 排除 `process.pid` + `/T` 树杀（§3.4）；verify U5 专腿覆盖回归 |
| W-U4 | spawn 裸 .cmd EINVAL（Node ≥20 强制 shell） | 已设计 | cmd.exe /c + windowsVerbatimArguments（§4.3）；aishell.cmd 内部 spawn exe 无此问题 |
| W-U5 | Electron 单实例锁释放窗口 → relaunch 静默退出 | 中 | 3×4s 存活探测重试（Linux 同款实测问题同款解法）；verify U5 断言 |
| W-U6 | Host 子进程残留持 profile 锁 | 中 | taskkill /T 树杀覆盖；verify-win.ps1 已有 Stop-AppTree 经验（taskkill /T /F） |
| W-U7 | statfsSync Windows 不可用 → 磁盘预检失效 | 低 | try/catch 兜底已有；下载失败自然暴露；可选 WMI 增强（非必须） |
| W-U8 | batch parse-time 展开陷阱复发 | 低 | 业务逻辑零进 batch（只转发）；拦截判断顶层独立 if；HAS_PORT workaround 模式沿用 |
| W-U9 | PowerShell ExecutionPolicy 拦询问/进度窗 | 低 | -NoProfile -Command 逐次传参（不落盘 ps1，不碰策略）；仅 UI 无业务逻辑 |
| W-U10 | hcloud CLI 无 Windows 版 → publish 卡 | 已消 | publish 从 Linux 机跑（arm64 既有 manual-mode 模式，产物拷回；§4.7③） |
| W-U11 | 双写 feed 竞态（win 后发覆盖 linux targets） | 已消 | 双架构合并 law 现成（吸收 targets + 同 target 异 bytes 拒绝），refresh-feeds 根相对 URL 对 exe 同样成立 |
| W-U12 | 进度窗轮询文件方案抖动（对比 Linux fifo） | 低 | 接受 1s 粒度；有终端时直接 console 进度（更优）；headless 无进度只是体验退化非功能缺失 |
| W-U13 | Windows setup.exe 尺寸逼近 400MB 上传阈值（`-threshold=419430400`，2026-10-20 增补） | 低 | 现水位 286MB、余量 ~114MB；逼近时抬阈值（一处常量）；W2 签名 + payload 扩容是两个增长源，发布前 spot check 产物尺寸 |
| W-U14 | **全量下载 286MB vs 官方 blockmap 差分下载（~几十 MB）——慢链体验差距**（2026-10-20 三审发现） | 中 | 底座无关决策的代价：blockmap 需 electron-updater + SHA-512 YAML feed + 签名 publisher 校验，走它 = 放弃 A3 feed 体系。缓解：A3 进度窗可见（决策五）让用户感知进度而非冻结；内网镜像预取（npmmirror 已是 ELECTRON_MIRROR）；W2 签名后若下载体积成投诉热点，可评估"双 feed"（A3 JSON + electron-updater YAML 并存，签名版用差分、unsigned 用全量）作为独立优化项——非 P0，不阻塞首版 |
| W-U15 | **任务保护缺失导致硬杀 Host 丢用户工作**（2026-10-20 三审发现，已设计修复） | 高→已设计 | D14 win32 hunk 在 spawn 升级链前调 `host.updateTasks('inspect'/'lock')` + `backend.stop()` 优雅关停（镜像官方 beforeRestart main.ts:591-638）；CLI 发起路径无 Host 可保护，跳过；verify U5 腿覆盖活跃任务场景；**2026-11-23 rev17 修正**：现场实测把根因从 inspect 改判到 lock——Host 的准入 drain 等待全部 `connection/request`（含 deeplink 插件常开的 GET SSE `/api/aishell/deep-link`），lock 因此耗时 90–157 s、越过 Electron 壳的 10 s 控制截止，两侧还共用同一句超时文案；修复为 drain 只收写请求（GET/HEAD/OPTIONS 直通，锁定期间 503 闸门不变）并加 5 s 上限 `DESKTOP_UPDATE_DRAIN_DEADLINE_MS`（低于壳截止）；win32 菜单路径把 `updateTasks('lock')` 移入 unlock-on-failure 的 try，交接失败走标准警告弹窗可见；`host-process.ts` 为 lock 单独命名 'admission lock timed out'。验证：rc.5 全新 replay 21/21 应用 0 跳过、main-startup 186 绿 / 8 todo、desktop-host 新 spec 6/6。 |

---

## 8. Linux ↔ Windows 对照总表

| 维度 | Linux | Windows（本方案） |
|---|---|---|
| feed / 版本权威 / 降级保护 / 缓存 TTL | update.json(format 1) + aishell-version + update-lib | **同款零改动** |
| 更新器模块（check/download/status） | aishell-update.mjs（ELECTRON_RUN_AS_NODE） | 同款 + stateDir win32 分支（~15 行） |
| CLI 升级链宿主 | sh（611 行，launcher 内嵌） | **Node aishell-upgrade.mjs（~300 行）**，aishell.cmd 只转发 |
| 安装替换 | rm -rf linux-unpacked + tar 解包（原子） | **setup.exe /S NSIS 原地重装**（重跑幂等） |
| 校验 | feed sha + sidecar 三方 | 同款（校验通过才落盘才执行） |
| 运行实例检测/关闭 | pgrep/pkill 安装目录二进制 | tasklist CSV 解析 + **排除自身 PID** + taskkill /PID /T |
| **任务保护（Host 优雅关停）** | Linux 链 pgrep 粗粒度 + /dev/tty 询问（无 inspect/lock 协议） | **D14 hunk 前置：host.updateTasks('inspect'/'lock') + backend.stop()**（镜像官方 beforeRestart，2026-10-20 三审新增） |
| 询问 UI | /dev/tty / zenity | readline / PowerShell MessageBox（ACK 语义同款） |
| 下载进度 | fifo 喂 zenity 实时百分比 | console \r（有终端）/ progress.txt 轮询 + WinForms 进度窗（headless） |
| 通道保持（E1） | ORIG_CHANNEL 保存/恢复，钉 NEW_VERSION 下载 | 同款 |
| relaunch | nohup + 3×4s 锁重试 | detached spawn + 3×4s 存活探测 |
| 拒绝记录 | declined.json（wrapper 写） | 同文件新位置；**P1 应用内询问**写入（无 wrapper 层） |
| 桌面启动询问 | aishell-desktop wrapper（XDG Exec） | P1：应用内 whenReady check + 原生 MessageBox（D14 rev11） |
| 应用内菜单检查/下载 | D14（spawn launcher） | D14 + win32 spawn 分支（cmd.exe /c aishell.cmd upgrade） |
| 状态目录 | ~/.aishell-app/.aishell-update/ | **%USERPROFILE%\.aishell\update-state\**（NSIS 升级不触碰） |
| 命令 PATH | ~/.local/bin 符号链接 + rc 文件 | NSIS HKCU\Environment\Path 幂等宏（D12 已成） |
| 验证 | verify.sh --update（假 OBS 八场景）+ preserved-HOME 升级腿（seed-first，e043de9） | verify-win.ps1 -Update（U0-U8 九腿，U0 镜像 seed-first 升级腿） |
| 发布 | release.sh（gzip magic 拉回核对） | + PE magic 分支；publish 从 Linux 机（arm64 模式镜像） |
| 回滚 | 降级一律拒绝；AISHELL_CHANNEL 钉版重装 | 同款（手动下旧版 setup.exe 重装） |
| 签名 | C2 后置 | W2 后置（升级链零改动，Authenticode 自动生效） |
