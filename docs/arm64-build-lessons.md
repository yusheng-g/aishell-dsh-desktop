# AI Shell linux-arm64 构建经验教训

> 记录时间：2026-10-14 ｜ 环境：openEuler 22.03 LTS (aarch64) ｜ 产物：`0.0.1-alpha.7 / ai-shell-linux-arm64.tar.gz`（sha256 `8210d5a9…831bc`，370.8 MB）｜ 最终验证：在线 14/14 + CLI 电池 24/24，exit 0
>
> 配套文档：runbook `/root/workspace/arm64-build-runbook.md`（步骤 0–8）；D-set 补丁清单 `builder/dset/MANIFEST.md`；Windows 侧经验 `docs/windows-build-design.md`。
>
> 本文按"现象 → 根因 → 修复 → 教训"组织，共 6 大类 21 条。所有结论均在本机实际复现/验证过，无推测项。

---

## 一、环境准备的坑（runbook 步骤 0–4）

### 1.1 Node 版本：tar 包名字会说谎
- **现象**：`/tmp/node24.tar.gz` 解压出来是 v22，构建链直接不兼容。
- **修复**：从华为云镜像重下 v24.21.0，**解压后 `node --version` 确认**，sha256 与官方对表。
- **教训**：冷缓存预取的每个制品，解压后必须验证版本号，不能信文件名。

### 1.2 旧 Node 的遮蔽
- **现象**：PATH 里 `/usr/local/nodejs/bin/node` 指向旧版本，装了新 Node 也被遮蔽。
- **坑点**：它是一个**真文件而不是软链**——删软链的常规做法无效。
- **修复**：备份后替换为指向 `/opt/node24/bin/node` 的软链。
- **教训**：改 PATH 环境前先 `file`/`ls -la` 看清楚遮蔽物是文件还是链接。

### 1.3 Python wheels：变体和版本号要对死 lock.json
- **现象**：lxml 装上了但构建失败。
- **根因**（两个独立问题）：
  - 华为云镜像给的是 `manylinux_2_26_aarch64` 变体，lock.json 要的是 `manylinux2014_aarch64`——**文件名差一个字符就是不同的包**；
  - 系统 Python 是 3.11，预取成了 cp311 轮子，运行时是 3.12。
- **修复**：从 `files.pythonhosted.org` 按 lock.json 精确下载 + `pip download --python-version 3.12`。
- **教训**：aarch64 的 Python 生态没有"兼容变体"这回事，wheel 的 platform tag 和 cp 版本必须与 lock.json 逐字符一致。

### 1.4 GitHub 下载慢且会截断
- **现象**：~29MB 的 Python aarch64 standalone 下载 10 分钟且中途截断，sha256 对不上。
- **修复**：wget 后台重试到完成 + sha256 校验通过才继续。
- **教训**：大文件下载必须以校验和为完成标准，不以"命令退出"为标准。

### 1.5 musl 变体：pnpm 在 glibc 系统上不装它
- **现象**：构建报 `package not in store: @napi-rs/keyring-linux-arm64-musl`。
- **根因**：`builder/payload/closure.mjs` 对 `linux-arm64` 目标要求 gnu + musl 两个变体都在 store，但 pnpm 在 glibc 系统上只装 gnu 变体。
- **修复**：手动 `pnpm add` musl 变体；@2.0.0 旧版用 npm tarball 解压进 store。
- **教训**：跨架构构建的闭包校验比本机严格——"系统能跑"不等于"store 里齐"。

---

## 二、构建链的坑（5 个代码修复，全部已固化）

| # | 文件 | 症状 | 修复 |
|---|---|---|---|
| 1 | `package-target.ts` `runPnpm` | `SyntaxError: Invalid or unexpected token`——pnpm 的 **ELF 二进制**被 node 当 JS 加载 | ELF 入口替换为 `lib/node_modules/pnpm/bin/pnpm.mjs`（Windows .exe 已有同型修复，Linux 缺失）→ **D9 补丁扩展**（commit `5e1f3c8`） |
| 2 | `desktop-build-paths.mjs` | 冒烟测试 `assert.equal('arm64', 'x64')` 失败 | `desktopTargetPlatform` 的 arch 映射加上 `linux-arm64 → arm64`（原来只有 mac-arm64 有 arm64 分支）→ **当时只在 worktree 手修、未固化**（初版 patch 只改了 platform 没改 arch），0.0.1-alpha.8 重放补丁链时复发，后补进 linux-support 补丁 |
| 3 | `cli.mjs` `findUnpackedApp` | 找不到 unpacked 目录 | 前缀匹配加 `linux-arm64-unpacked` 变体 → commit `5e82dfd` |
| 4 | Electron 运行库 | `libnspr4.so not found` 等 | dnf 一次装齐 17 个库（gtk3/nss/mesa-libgbm/alsa-lib…）；**nspr 装完还要 `ldconfig`**——ldconfig 缓存不刷新等于没装 |
| 5 | 显示服务 | `Trace/breakpoint trap` | 无 X server，装 xvfb 用 `xvfb-run` 跑验证 |

**教训**：跨架构移植的失败点集中在"平台假设"上——arch 映射、可执行格式（ELF vs exe）、目录命名（`linux-arm64-unpacked`）。x64 上跑通的东西，arm64 上每一处 `x64` 字面量都要过一遍。

---

## 三、品牌替换的坑（本次最深，三层套娃）

背景：产品要把 shell 层 asar 里的 "DeepSeek Harness" → "AI Shell"（locale 字符串 + 注释 + welcome SVG），原实现是 extract → 替换 → repack。

### 3.1 第一层：repack 静默失败，产物从未被改写
- **现象**：构建日志打 `brand: asar swapped (135.3 → 135.3 MB, 31 AI Shell strings)`，看着成功；verify 却检出 5 处 "DeepSeek Harness" 残留。
- **根因**：`execSync` 带 `shell: true`，bash 把 `**/*.{node,dylib,dll,so,exe}` **花括号展开成 5 个词**；asar CLI 的 commander 5.1.0 只保留**最后一个** `--unpack`，剩余模式词变成**位置参数**——`**/*.dylib` 被当源目录、`**/*.dll` 被当输出文件。repack 的真实产物写进了 dist 仓根目录的垃圾文件 `**/*.dll`（8KB），**真正的 app.asar 一个字节都没动**。
- **铁证**：dist 仓根出现了一个名字就叫 `**` 的目录，时间戳与构建时刻一致。
- **教训**：`shell: true` + 含 glob/花括号的参数 = 参数注入。要么不用 shell，要么引号转义。**日志行数的是内存变量，不是落盘证据**。

### 3.2 第二层：就算参数没被 shell 吃掉，repack 也无法复现官方 unpack split
- **验证**：手动跑正确转义的 repack，asar 从 135MB 膨胀到 378MB。
- **根因**：electron-builder 的 `beforePack` 钩子动态展开 office 依赖树做 unpack（@swc/helpers、koffi 等 12520 个文件），**没有任何静态 glob 能复现这个 split**；glob 写宽了（`**/dsh/**`）则 asar 缩到 9.4MB、desktop-runtime digest 布局漂移。
- **教训**：别人的构建器在钩子里干的动态事，你的后处理工具不可能用静态配置追平。**别 repack，做原地补丁**。

### 3.3 第三层：原地补丁自己的 8 字节偏移 bug
- **现象**：第一版原地补丁后，`lib/main.js` 内容正确，但 `package.json` 读出来混着前一个文件的尾巴；**12107/12115 个文件 integrity 哈希全挂**；Electron 启动直接打 usage 退出（认为没有有效 app）。
- **定位方法**：不猜。构造 3 文件的最小 asar（package.json + main.js + svg）复现 → dump 字节布局 → 读 `@electron/asar` 的 `disk.js` 源码，找到官方读取公式。
- **根因**：`filesystem.headerSize` 只是 headerPickle 的长度，**不含文件头 8 字节的 sizePickle 前缀**。官方读取公式是 `8 + headerSize + offset`，我的补丁用了 `headerSize + offset`，所有读写统一左移 8 字节。main.js "看似正确" 是因为补丁的写和读犯了同一个错，自洽地错。
- **修复**：统一 `const base = 8 + headerSize`。
- **教训**：改二进制格式前，先读官方实现的读写代码，把**字节布局公式**抄下来。读写对称的错误会自洽地掩盖自己——内容校验必须用**独立的读取方**（这里是 Electron 原生 asar 读取）。

### 3.4 修复后的最终方案（`swapAsarBrand`，commit `6c504e4`）
1. 读 asar header（`@electron/asar` 内部 API：`readFilesystemSync` + `Pickle`）；
2. 在原 offset 处拼接新内容（main.js 替换字符串、svg 换文件），**不做 extract/repack**；
3. header 重写：补丁文件的 size、后续文件 offset 平移、**integrity SHA256 哈希同步刷新**（整文件 + 每 4MiB 块）；
4. Pickle 格式重序列化 header。
- unpack split **字节级保留**（12520 个 unpacked 文件原样在 `app.asar.unpacked/`）。
- 验证：12115/12115 integrity 自洽；Electron 原生读取 package.json/main.js/svg 全对；DSH=0 / AIS=31。

---

## 四、安装链路的坑

### 4.1 tar 顶层目录名违反安装合同 ⭐最直接的教训
- **现象**：真机安装报 `artifact is missing the CLI launcher (/root/.aishell-app/linux-unpacked/resources/aishell-launcher/aishell)`。
- **根因**：install.sh 的合同是固定的 `linux-unpacked/` 目录名（解压、launcher 查找、图标路径、pgrep 模式全部硬编码）。x64 的 electron-builder `--dir` 输出恰好叫 `linux-unpacked`，**arm64 的输出叫 `linux-arm64-unpacked`**——tar 原样打包，install.sh 按旧名字找，直接退出。
- **修复**：`renameArtifact` 打 tar 前把顶层目录 mv 成 `linux-unpacked`，打完恢复原名（不影响 worktree）。
- **教训**：**产物形态的合同（目录名、文件名、路径）是构建器和安装器之间的接口，跨架构新增 target 时必须核对这份合同**，不能假设 electron-builder 的输出目录名跨 arch 一致。

### 4.2 命令名冲突：环境里有个假的 `aishell`
- **现象**：安装失败后用户敲 `aishell --version` 得到 `v0.0.0-20260807...`（Go 伪版本格式），`aishell web` 无反应。
- **根因**：`/usr/local/bin/aishell` 是个 17MB 的 **Go ELF 二进制**（真身是 `hash` 工具，环境预装，比构建还早），抢占了命令名；我们的 `~/.local/bin/aishell` 因安装失败从未建立。
- **教训**：排查"命令没反应"第一步永远是 `readlink -f $(which <cmd>)` + `file` 看真身。版本号格式（Go 伪版本 vs 语义版本）就是指纹。

### 4.3 端口占用
- **现象**：`aishell web` 报 `EADDRINUSE 127.0.0.1:3080`。
- **根因**：构建机自身跑着 `dsh web --port 3080`（沙箱运行时），默认端口撞车。
- **后续**：远端已跟进修复（commit `6b51410`，launcher 默认 `--port 0` 让 OS 分配）。
- **教训**：CLI 工具的默认端口要假设"这台机器上还有别的长期服务"。**另外：在这台 arm64 机器上验证产物，是发现 4.1/4.2/4.3 的唯一途径**——verify.sh 全绿 ≠ 装得上、用得了。

---

## 五、验证的坑

| 项 | 处置 |
|---|---|
| 无显示服务器 | `xvfb-run -a`；注意 xvfb-run 与 `unshare --net` 冲突（X socket 在 netns 里不可达） |
| 离线验证跑不了 | 沙箱禁止 `unshare --net`（需 CAP_SYS_ADMIN），属**环境限制非构建缺陷**，已在结果里如实标注 |
| asar 内容校验 | 不能只信 asar CLI 的 extract（补丁的读写对称错误会自洽）——**用 Electron 原生读取（`ELECTRON_RUN_AS_NODE=1`）+ header integrity SHA256 全量审计** 双保险 |
| 终极验证 | 在同架构真机上：模拟 OBS 分发（file:// 当桶）→ install.sh 全流程 → `--version` → `web --port` + curl 验证 HTTP 303/401 鉴权流 |

---

## 六、流程教训（最值钱的部分）

1. **手动改 worktree 的修复，必须当场固化进 D-set 补丁。** 本次 `runPnpm` 的 Linux ELF 修复在 worktree 里裸奔了一整天，若没有清点（git status + 补丁对照），下次 dset apply 重建 worktree 它就无声消失，构建再次挂掉，且没人知道为什么"上次明明能过"。**每改一处 worktree 代码，同步问一句：这个改动活在哪个补丁里？**
2. **日志成功 ≠ 产物正确。** "31 AI Shell strings" 数的是内存变量，repack 输出落在垃圾文件里。验收要验**落盘的产物**，用**独立于生产方的工具**（Electron 原生读取 / sha256 审计）。
3. **二进制格式 bug 用最小复现定位。** 12115 个文件全错位的 asar 问题，3 文件的 mini asar 十分钟就暴露了字节偏移规律。大系统里找不到的 bug，缩小系统再找。
4. **rebase 前先提交本地工作。** 本次 rebase 两次（D10、launcher 端口修复）都因为本地已提交而零风险；工作区裸改动 rebase 是自找冲突。
5. **多 flag 传给 CLI 前查清楚它怎么解析。** commander 5.1.0 的"同名 flag 只留最后一个"是本次三层坑的地基。用 `program.parse` 起个 3 行脚本测一下，比读源码更快。
6. **别人的构建器在钩子里干的动态事，你的后处理追不平。** 与其复现 electron-builder 的 unpack split，不如绕开（原地补丁保留原布局）。
7. **构建合同要显式核对。** 跨 arch/平台新增 target 时，列出安装器期望的全部路径/目录名/文件名，逐一对照产物。

---

## 附：改动落点速查

| 位置 | 内容 | 状态 |
|---|---|---|
| dist 仓 `builder/cli.mjs` | swapAsarBrand 原地补丁 + 8 字节基准 + integrity 刷新 + renameArtifact 目录规范化 + `--resume-post` | commit `6c504e4`，已推送 |
| dist 仓 `builder/dset/windows-pnpm-js-entry.patch` | D9 扩展 Linux ELF 分支 | commit `5e1f3c8`，已推送 |
| dist 仓 `builder/dset/MANIFEST.md` | D9 描述更新（Windows → Windows + Linux） | 同上 |
| dist 仓 `builder/install/install.sh` | aarch64 探测（早前提交 `5e82dfd`） | 已推送 |
| base worktree | 其余构建期修复均为 D-set 补丁应用结果，无裸改动残留 | 可安全重建 |
| 系统 | Node v24.21.0、17 个 Electron 运行库、xvfb、pnpm store musl 变体 | 环境层，见 `builder/BUILD-ENV.md` |
