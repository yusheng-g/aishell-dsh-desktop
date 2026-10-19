# Windows 产物构建方案设计

> 2026-10-10 · 本文是 [AI-Shell-Plan.md](../AI-Shell-Plan.md) 架构轨的 Windows 构建落地设计，与 [A1 builder 设计](./a1-builder-design.md) 平行。设计基于对 `deepseek-harness` 上游源码与本项目 D-set patch 的重新核验（2026-10-10），所有结论给出推导与代码依据。

---

## 0. 核心洞察：Windows 是"原生支持"，不是"新增支持"

| 对比项 | Linux（A1 现状） | Windows（本方案） |
|--------|-----------------|------------------|
| 上游链路是否原生支持 | ❌ 否——D1 **新增**了 Linux | ✅ 是——NSIS 安装器 + 签名 + `.env.windows` 全套就绪 |
| 平台支持 patch 需求 | D1（21 文件，整链改动） | **零**——无需任何平台支持 patch |
| 终态产物 | `linux-unpacked/` → `.tar.gz`（自造目录包） | `.exe` NSIS 安装器（官方原生） |
| 品牌处理 | 后处理注入（asar 替换） | 源码 patch 全覆盖（D6），builder 无 asar 后处理（见 §6） |
| 构建机 | Linux | Windows（MSVC 编译 `window-frame.dll`） |

**第一性推导**：D1 patch 的本质是给"原本只支持 mac+win"的上游链路**新增** Linux。Windows 不需要平台支持 patch——上游 `electron-builder-config.mjs:231` 已配置 `win.target: ['nsis']`，`package-target.ts` 已定义 `win-x64` 目标，`.env.windows.example` 已就绪。**Windows 构建的工作量 = builder CLI 的 target 分支适配 + Windows 专属品牌 patch（D6）+ 后处理路径适配**，不碰 D-set 的平台支持面。

**结论：Windows 与 Linux 是两条完全不同的路线**，因为它们的产物形态本质不同——Linux 无官方安装器只能打目录包，Windows 有官方 NSIS 安装器走原生体验。

---

## 1. 终态产物：NSIS `.exe`

上游 dsh 官方桌面版的 Windows 终态产物就是 NSIS 安装器 `.exe`：

- [`electron-builder-config.mjs:231`](../deepseek-harness/apps/desktop/scripts/electron-builder-config.mjs) `win.target: ['nsis']`——只产出 NSIS
- [`electron-builder-config.mjs:111`](../deepseek-harness/apps/desktop/scripts/electron-builder-config.mjs) `artifactName: deepseek-harness-${version}-${os}-${arch}${unsigned ? '-unsigned' : ''}.${ext}` → 产物是 `deepseek-harness-<ver>-win-x64.exe`
- NSIS 配置（[`electron-builder-config.mjs:237-247`](../deepseek-harness/apps/desktop/scripts/electron-builder-config.mjs)）：`oneClick: false`（多步安装）、`perMachine: false`（per-user）、`installerLanguages: ['en_US', 'zh_CN']`（中英双语）、`differentialPackage: true`（增量更新）
- 安装器有完整原生 UI：自定义窗口（`window-frame.dll`）、亮/暗主题、原子目录交换、7-Zip 解压进度

**AI Shell 的 Windows 终态产物同样是 `.exe` 安装器**，不需要像 Linux 那样打 tar 包。这是与 dsh 官方桌面版一致的产物形态。

---

## 2. Windows 路线：patch 应用后走官方流程

### 2.1 总体流程

```
应用 D1-D5（已有 patch）+ D6（strings.nsh + locale.ts + welcome-brand.svg 品牌）
    ↓
写 .env.windows（同 Linux 写 .env.linux）
    ↓
pnpm run package:win:x64 -- --unsigned     ← 官方流程原样执行
    ↓
后处理：payload 注入（extraResources 层）+ 图标资源替换（无 asar 后处理）
    ↓
重命名产物：ai-shell-win-x64-setup.exe + .sha256
```

**核心判断的核验**：将 patch 应用到源码后，Windows 即可使用官方构建流程——但"应用 D1-D5"不够，还需要 D6 品牌 patch。原因有二：NSIS 安装器文案（`strings.nsh`）编译进 `.exe`，后处理无法触及；asar 内 locale 字符串（`locale.ts`）和欢迎页品牌（`welcome-brand.svg`）也编译进 `.exe`，后处理同样无法触及。Windows 品牌全部做进源码（D6），让官方链路产出的 `.exe` 天然就是 AI Shell 品牌。

### 2.2 "DeepSeek Harness" 字符串在源码的分布

重新核验 dsh 源码（2026-10-10），"DeepSeek Harness" 字符串分布在两类文件：

**A 类：功能/类型文件（D1-D5 已覆盖或 D6 源码 patch 覆盖）**

| 文件 | 行 | 内容 | 处理方式 |
|------|----|------|---------|
| `electron-builder-config.mjs:109` | `productName: 'DeepSeek Harness'` | D1 已改成 `'AI Shell'` ✅ |
| `electron-builder-config.mjs:102` | `protocols: [{ name: 'DeepSeek Harness' }]` | D1 已改成 `'AI Shell'` ✅ |
| `src/locale.ts`（22 处） | 菜单/欢迎/更新文案（en + zh） | D6 ② 源码级替换（编译前改，消除后处理依赖）✅ |
| `src/main.ts:928` | `applicationName: 'DeepSeek Harness'` | D1 已改成 `'AI Shell'` ✅ |

**B 类：Windows 安装器专用文件（D1-D5 未覆盖，必须新增 D6）**

| 文件 | 行 | "DeepSeek Harness" 出现 | 为什么必须源码改 |
|------|----|------------------------|-----------------|
| `installer/strings.nsh` | 22, 23, 30, 31, 34, 35 | 安装器报错/运行提示/路径提示文案 | **编译进 .exe**（NSIS LangString），后处理无法触及 |
| `installer/extract-report.h` | 117 | "DeepSeek Harness installer: extraction failed"（安装失败错误报告标题） | **编译进 `window-frame.dll`**（`#include` 自 `window-frame.cpp`），后处理无法触及 |

**核验关键事实**：`installer.nsh`（主 NSIS 脚本）本身**不含** "DeepSeek Harness" 字符串（grep 为空）——它引用的是 `productName` 变量（D1 已改）。但 `extract-report.h` 是安装失败时弹出的错误报告标题（用户可见），经 `window-frame.cpp:15` `#include` 编译进 `window-frame.dll`（NSIS 安装器 UI 组件，`beforeBuild` MSVC 编译）。D6 需改 `strings.nsh`（6 处）+ `extract-report.h`（1 处）两个安装器文件。

### 2.3 为什么 Linux 不需要品牌 patch

Linux 终态产物是 `linux-unpacked/` 目录打包成 `.tar.gz`——没有安装器，所有品牌文案都在 asar 内（`lib/main.js` 的 locale 字符串、`renderer/assets/welcome-brand.svg`），这些是壳层文件，后处理替换即可（A1 已验证）。

Windows 的 NSIS 安装器文案在编译期固化进 `.exe`（`strings.nsh` → NSIS 编译 → 二进制），无法后处理。这就是 Windows 需要 D6 品牌 patch 而 Linux 不需要的根本原因。

---

## 3. D6：Windows 专属品牌 patch

### 3.1 范围

| 维度 | 内容 |
|------|------|
| 落点 | `installer/strings.nsh` + `installer/extract-report.h` + `src/locale.ts` + `renderer/assets/welcome-brand.svg` + `scripts/electron-builder-config.mjs`（extraResources payload 注入点）+ `scripts/smoke-packaged-runtime.ts`（exe 名） |
| 改动 | `strings.nsh` 6 处 + `extract-report.h` 1 处 + `locale.ts` 22 处（en 11 + zh 11）+ `welcome-brand.svg` 整文件替换 + `electron-builder-config.mjs` extraResources 追加 + `smoke-packaged-runtime.ts` exe 名 `'DeepSeek Harness.exe'` → `'AI Shell.exe'` |
| 性质 | **永久定制**（非"上游吸收后可删"），与 D1-D5 的"单点可删"不同 |
| D 计数影响 | D=5 → D=6 |
| 可 rebase | 是——字符串替换 + extraResources 追加，上下文稳定 |
| smoke 修正 | 并入 D6：exe 名引用修正（见 §3.3） |

### 3.2 改动清单（源码级解决全部品牌，消除后处理依赖）

D6 一次性处理 Windows NSIS 编译后无法后处理的所有品牌面——`strings.nsh`（安装器文案）+ `locale.ts`（asar 内 locale 字符串）+ `welcome-brand.svg`（asar 内欢迎页品牌）：

**① `installer/strings.nsh`——安装器 UI 文案（编译进 .exe，后处理不可触及）**

```
行22: INSTALLER_LAUNCH_FAILED (en) "DeepSeek Harness could not be launched..." → "AI Shell could not be launched..."
行23: INSTALLER_LAUNCH_FAILED (zh) "无法启动 DeepSeek Harness..." → "无法启动 AI Shell..."
行30: INSTALLER_RUNNING (en) "DeepSeek Harness is running..." → "AI Shell is running..."
行31: INSTALLER_RUNNING (zh) "DeepSeek Harness 正在运行..." → "AI Shell 正在运行..."
行34: INSTALLER_PATH_OWNERSHIP (en) "...registered DeepSeek Harness installation folder." → "...registered AI Shell installation folder."
行35: INSTALLER_PATH_OWNERSHIP (zh) "...DeepSeek Harness 原来的安装目录。" → "...AI Shell 原来的安装目录。"
```

**② `src/locale.ts`——asar 内 locale 字符串（22 处，en + zh）**

源码级替换后，官方链路编译出的 `lib/main.js`（asar 内）天然就是 AI Shell 品牌。这消除了 Windows NSIS 模式下"asar 后处理替换"的必要——编译后 asar 改不了，所以编译前改。核验：`locale.ts` 是壳层源码，编译进 `lib/main.js`，不在 dsh 树 digest 保护范围，可安全替换。

**③ `renderer/assets/welcome-brand.svg`——欢迎页品牌**

源码级替换为 AI Shell wordmark，与 `locale.ts` 同理——asar 内壳层资产，编译前替换即可，编译后无需后处理。

**为什么 D6 要覆盖 `locale.ts` + `welcome-brand.svg`**：Linux 用后处理在 asar 内替换这两类（A1 已验证），因为 Linux 打的是目录包、asar 可直接改。Windows 走 NSIS，`.exe` 编译后 asar 不可改——所以 Windows 必须把品牌做进源码，让官方链路完整跑通后 asar 天然就是 AI Shell。这是 Windows 方案与 Linux 方案的根本分野：**Linux 后处理改 asar，Windows 源码 patch 改 asar 内容的源**。

### 3.3 smoke exe 名引用修正（并入 D6）

**核验发现的问题**：D1 将 `productName` 改为 `'AI Shell'`（影响全平台），electron-builder 用 `productName` 派生 exe 名 → 实际产物是 `AI Shell.exe`。但 `smoke-packaged-runtime.ts:19` 的 Windows 路径仍为 `'DeepSeek Harness.exe'`：

```typescript
// D1 patch 后的 smoke-packaged-runtime.ts（Windows 分支未改）：
const executable = windows ? join(application, 'DeepSeek Harness.exe')  // ← 实际产物是 AI Shell.exe
  : linux ? join(artifacts, 'linux-unpacked', '@deepseek-aidsh-desktop')
    : join(application, 'MacOS', 'DeepSeek Harness')
```

D1 patch 的 smoke hunk 只改了 Linux 路径的 exe 名（`@deepseek-aidsh-desktop`），Windows 路径的 `DeepSeek Harness.exe` 保持不变（[linux-support.patch:373](../aishell-dsh-desktop/builder/dset/linux-support.patch)）。

**影响**：这个 smoke 只在 signed 非 dir 构建触发（`package-target.ts:492` 的 `else` 分支）。unsigned dir 构建（W1 用的）走跳过逻辑。但 NSIS 终态（W2）会触发 smoke → 找不到文件 → Windows 构建挂。

**修复方案**：将 D1 已有的 Linux unsigned dir smoke 跳过逻辑，扩展为所有 unsigned dir 构建跳过（aishell builder 有自己的 verify 体系，官方 smoke 对 unsigned dir 构建是冗余的）：

```diff
- if (!(target.platform === 'linux' && invocation.unsigned && invocation.directory)) {
+ if (!(invocation.unsigned && invocation.directory)) {
    await execute(['exec', 'tsx', 'scripts/smoke-packaged-runtime.ts', ...], targetEnv)
  }
```

此修改是 D1 的自然延伸，不新增独立 patch 文件，合并进 D6 或扩展 D1（视 rebase 偏好）。

---

## 3A. D7：运行时身份隔离（与官方 DSH 桌面版共存）

### 3A.1 问题

在同一台 Windows 上同时安装 dsh 官方桌面版与 AI Shell 定制版，两个应用无法同时打开——先开的能启动，后开的静默退出（窗口一闪而过）。

### 3A.2 根因

两个应用共享同一组 Electron 运行时身份标识：

1. **单例锁键相同**。`main.ts` 顶层调用 `claimDesktopSingleInstance(app, …)`，内部 `requestSingleInstanceLock()` 在 Windows 上以 `app.name` 为命名互斥体键。`app.name` 默认读 `package.json` 的 `name` 字段，而两个构建的 `name` 都是 `"@deepseek-ai/dsh-desktop"`（D-set 只改了 `productName`→`'AI Shell'`，未改 `name`）。打包后的 `lib/main.js` 中无任何 `app.setName()`/`setAppUserModelId()` 调用（grep 0 命中），所以运行时 `app.name` 不变 → 两应用拿同一把锁 → 后启动者被判为"第二实例" → `app.quit()` 静默退出。

2. **对外 URL 协议相同**。`main.ts:1240` `app.setAsDefaultProtocolClient('dsh')`，两应用都注册 `dsh://` 到 `HKEY_CLASSES_ROOT\dsh`，后装覆盖先装；`open-url` handler 都响应 `dsh://open`，互相抢夺。

**上游旁证**：`development-app.ts:39` 给每个 dev bundle 唯一 `CFBundleIdentifier`，正是为让 dev 实例锁键独立、能并存——生产 Windows 构建缺这层。

### 3A.3 已排除的非冲突维度

| 维度 | AI Shell | 官方 dsh | 冲突 |
|------|----------|----------|------|
| 用户数据目录 | `~/.aishell`（D2） | `~/.dsh` | 否 |
| profile / Host 端口 | 随机 `--port 0` | 随机 `--port 0` | 否 |
| 构建期 appId | `com.huaweicloud.aishell` | `com.deepseek.harness` | 否 |
| 可执行文件名 | `AI Shell.exe` | `DeepSeek Harness.exe` | 否 |

进程内文档 scheme `SCHEME = 'dsh-app'`（`ipc.ts:90`，用于 `dsh-app://app/`）不进 Windows 注册表、不跨进程共享，**不需改**。

### 3A.4 修复：D7 `identity-isolation.patch`

改 `apps/desktop/src/main.ts` 两处：

**① 模块顶层加 `app.setName('AI Shell')`（隔离单例锁键）**——在 `claimDesktopSingleInstance(app, …)` 之前（`main.ts:1348`）。必须放模块顶层而非 `main()` 内：`claimDesktopSingleInstance` 是模块加载时同步执行的，而 `main()` 跑在 `app.whenReady().then(main)` 之后，等它执行时锁已请求完。用 `app.setName` 而不改 `package.json` 的 `name`：`name` 是 monorepo 内部依赖路径的一部分，改它牵连构建链路；`app.setName` 运行时覆盖 `app.name`，最小且安全——与上游 dev 构建用独立 `CFBundleIdentifier` 而非改 `name` 的取向一致。

**② 对外协议 `'dsh'` → `'aishell'`（隔离 URL handler）**——`main.ts:1240-1244` 的 `setAsDefaultProtocolClient('dsh')` 改 `'aishell'`，`open-url` handler 里 `dsh://open` 改 `aishell://open`。Windows 注册表 last-writer-wins 无让步机制，且 `dsh://` 语义是"打开 DSH"，AI Shell 作为独立产品应有自己的对外协议。

### 3A.5 性质

**永久 patch**（与 D6 同类）：单例锁键与 URL-handler scheme 是分发身份的一部分，上游无理由吸收一个 AI-Shell 专属身份。D 计数：D=6 → D=7。

---

## 4. builder CLI 改造（`builder/cli.mjs`）

现有 5 步管线结构不变，按 target 分支适配路径与命令。

### 4.1 target 校验（cli.mjs:46）

```diff
- if (out.target !== 'linux-x64') throw new Error('A1 supports linux-x64 only')
+ const SUPPORTED = new Set(['linux-x64', 'win-x64'])
+ if (!SUPPORTED.has(out.target)) throw new Error(`unsupported target ${out.target}`)
```

### 4.2 dotenv 注入（cli.mjs:76-96，writeDotenv）

Windows 写 `.env.windows`（上游 `loadDesktopPackageEnvironment('win32')` 只认此文件名）：

```dotenv
# aishell-builder generated (unsigned internal build).
DSH_DESKTOP_APP_ID=com.huaweicloud.aishell
DSH_DESKTOP_NPM_REGISTRY=https://registry.npmmirror.com
DSH_DESKTOP_AUTO_UPDATE_ENV=production
DSH_DESKTOP_MANDATORY_UPDATE_DISABLED=1
# （同步实现现实，2026-10-19：cli.mjs 的 writeDotenv 自 D13/D14 起写 DISABLED=1
#   且不写任何 origin——旧样例里的 t-web 死桶地址是 D13 之前的快照，照抄会把
#   已注销、可被抢注的桶地址烙回每个 Windows manifest，正是 D13 要杀的事故类。）
# W3 签名阶段追加（W1/W2 留空）：
# DSH_DESKTOP_WINDOWS_CER_FILE=
# DSH_DESKTOP_WINDOWS_SIGNTOOL=
# DSH_DESKTOP_WINDOWS_KEY_CONTAINER=
# DSH_DESKTOP_WINDOWS_TOKEN_PIN=
```

### 4.3 官方链路命令（cli.mjs:99-111，runOfficialChain）

| target | pnpm 命令 |
|--------|----------|
| linux-x64 | `pnpm run package:linux:x64:dir -- --unsigned` |
| win-x64 | `pnpm run package:win:x64 -- --unsigned`（W1，NSIS `.exe` 产物） |

> W1 即产出 NSIS `.exe`（unsigned）。W2 仅在 W1 基础上去掉 `--unsigned` 并填入签名配置（`.env.windows` 加证书路径），链路命令不变。

### 4.4 产物定位（cli.mjs:114-125，findUnpackedApp）

| target | 目录 | 可执行文件 |
|--------|------|-----------|
| linux-x64 | `.desktop-build/targets/linux-x64/unsigned-artifacts/linux-unpacked/` | `@deepseek-aidsh-desktop` |
| win-x64 | `.desktop-build/targets/win-x64/unsigned-artifacts/win-unpacked/` | `AI Shell.exe` |

exe 名来自 D1 已改的 `productName: 'AI Shell'`——**无需额外处理**。

### 4.5 图标交换（cli.mjs:138-147，swapIcons）

Linux 只换 `icon.png`。Windows 额外换托盘图标：

```
['icon.png',         join(appDir, 'resources', 'icon.png')],
['tray-windows.ico', join(appDir, 'resources', 'tray.ico')],   // Windows only
```

### 4.6 asar 品牌替换——Windows 无此步骤

Windows 品牌走源码 patch（D6 ②③ 改 `locale.ts` + `welcome-brand.svg`），官方链路打包出的 asar 天然就是 AI Shell 品牌。**builder 无 asar 后处理替换步骤**——这是 Windows 与 Linux 的核心分野（Linux 后处理改 asar，Windows 源码 patch 改 asar 内容的源）。

builder 的 post-build 仅保留两步（§4.5 图标 + payload 注入），不再有 `swapAsarBrand`。

### 4.7 产物打包（cli.mjs:204-228，renameArtifact）

| target | 产物 |
|--------|------|
| linux-x64 | `tar -czf ai-shell-linux-x64.tar.gz linux-unpacked` → `.tar.gz` + `.sha256` |
| win-x64 | NSIS `.exe`（官方链路产出） → 重命名为 `ai-shell-win-x64-setup.exe` + `.sha256` |

sha256 侧车格式不变。**Windows 终态产物就是 `.exe`，不需要 `.zip` 目录包**——NSIS 安装器本身既是产物也是安装机制，没有 Linux 那种"目录包 + 安装脚本"的中间形态。

---

## 5. 插件加载：平台无关

### 5.1 加载阶段

aishell 插件在**首启运行期**加载，不是构建期打包进包。具体位置是官方 profile 初始化锁内、Host 启动前（D5 patch，[preinstall-entry.patch](../aishell-dsh-desktop/builder/dset/preinstall-entry.patch)）：

```
applyRelease() withLock:
  1. readDesktopRuntime()           ← 校验 dsh 树
  2. migrateProfileSettings()       ← 迁移 profile 设置
  3. createPluginProfile()          ← 官方创建 profile（会先建 package.json）
  4. preinstallAishellPayload()      ← ★ aishell 插件预装在这里
  5. removeLinkProjections()        ← 清理链接投影
```

### 5.2 平台无关性核验

预装器（[aishell-preinstall.mjs](../aishell-dsh-desktop/builder/preinstall/aishell-preinstall.mjs)）的每个环节都不依赖构建平台：

| 环节 | 依赖 | Windows 一致性 |
|------|------|---------------|
| `process.resourcesPath` | Electron 主进程，全平台都有 | ✅ 一致 |
| payload 目录 | `resources/aishell-payload/`，extraResources 层 | ✅ 一致 |
| bundled pnpm/node | `resources/runtime/pnpm` + `resources/runtime/bin/node` | ✅ 一致 |
| 离线安装 | `pnpm install --offline`，纯 Node 逻辑 | ✅ 一致 |
| peer 物化 | 读 `app.asar/dsh/node_modules`，Electron fs 支持 | ✅ 一致 |
| 合规 patch | 写 `cordis.patch.yml`，三行遥测 disable | ✅ 一致 |

**结论**：Windows 构建需要处理的是**打包链（NSIS）+ 品牌文案（strings.nsh）**，不是插件加载——插件在首启时自己装，与构建平台无关。payload、预装器、stamp 逻辑、合规 patch 全部是平台无关的 Node 代码，跑在 Electron 主进程里。

---

## 6. 品牌处理：源码 patch 全覆盖（消除后处理依赖）

Windows 终态产物只有 NSIS `.exe`。`locale.ts`（22 处 locale 字符串）和 `welcome-brand.svg`（欢迎页品牌）编译进 asar，`strings.nsh`（6 处安装器文案）编译进 .exe——编译后都无法后处理。所以 Windows 品牌全部做进源码（D6），让官方链路打包出的 `.exe` 天然就是 AI Shell 品牌，**builder 无需任何 asar 后处理替换**。

| 品牌 | 处理方式 | patch |
|------|---------|-------|
| asar 内 locale 文案（22 处） | 源码级替换 `locale.ts` | D6 ② |
| asar 内欢迎页品牌 | 源码级替换 `welcome-brand.svg` | D6 ③ |
| 安装器 UI 文案（6 处） | 源码级替换 `strings.nsh` | D6 ① |
| exe 名 | D1 productName 已改 → `AI Shell.exe` | D1 |
| 图标 | electron-builder 配置已指向品牌 PNG（`icon-windows.png` → `icon.png`，`tray-windows.ico` → `tray.ico`），需替换资源目录下的品牌 PNG | 资源替换 |
| 安装器侧边栏 BMP | 由品牌 PNG 自动栅格化（`prepare-windows-installer.ps1`） | 资源替换 |

**与 Linux 的根本分野**：Linux 后处理改 asar（打目录包，asar 可直接改）；Windows 源码 patch 改 asar 内容的源（编译后 asar 不可改，所以编译前改）。**Windows builder 无 asar 后处理步骤**——builder 只做 payload 注入（extraResources 层，编译前后都可注入）+ 图标资源替换。

---

## 7. 构建机要求

上游 Windows 链路的 `beforeBuild` 钩子会执行 `prepare-windows-installer.ps1`，用 MSVC 编译 `window-frame.dll`（NSIS 安装器 UI 组件）。这个钩子对所有 Windows 构建都触发（包括 `--dir`），所以：

| 依赖 | 用途 | 必需性 |
|------|------|--------|
| Windows 10/11 x64 | 原生构建环境 | ✅ 必需 |
| Node 24 + pnpm 11.7 | 官方链路工具链 | ✅ 必需 |
| VS Build Tools (MSVC) | 编译 `window-frame.dll` | ✅ 必需（所有 Windows 构建） |
| SafeNet eToken | 代码签名 | ⚠️ W3 阶段（先 unsigned） |

**不可交叉构建**：上游用 Wine 仅做 CI 门禁（`wine-windows-gates.sh`），产物打包用真实 Windows runner。本方案同样要求 Windows 构建机。

---

## 8. 产物命名与分发

### 8.1 OBS 布局

```
aishell/
  <version>/ai-shell-linux-x64.tar.gz    (+.sha256)
  <version>/ai-shell-win-x64-setup.exe   (+.sha256)
  latest/ai-shell-linux-x64.tar.gz        (+.sha256)
  latest/ai-shell-win-x64-setup.exe       (+.sha256)
```

目录即版本，文件名固定——与 A2 定案的 OBS 布局完全一致，新增 Windows `.exe` 文件名平铺。**Windows 没有 `.zip` 目录包**——NSIS `.exe` 本身既是产物也是安装机制；Linux 才需要 `.tar.gz` + `install.sh`，因为 Linux 没有官方安装器（D1 才新增的 Linux 支持）。

### 8.2 安装方式：双击即可，无需安装脚本

Windows 用户从 OBS 下载 `ai-shell-win-x64-setup.exe` 后**直接双击安装**——NSIS 安装器负责全部 UI、解压、注册表、卸载项、快捷方式。**不需要 `install.ps1`**（Linux 的 `install.sh` 是 tar 包能"一键安装"的唯一办法，因为 Linux 没有安装器；Windows 的 NSIS 就是安装器）。

企业静默部署用 NSIS 自带的 `/S` 标志：`ai-shell-win-x64-setup.exe /S`，同样不需要外层脚本。

sha256 校验由下载渠道保证（OBS HTTPS + `.sha256` 侧车供核对），安装器内部不做二次校验——NSIS 自身的解压完整性由 electron-builder 的 differentialPackage 保证。

---

## 9. 后处理注入：payload 注入时序——Windows 前置，Linux 后置

| 步骤 | Linux | Windows | 改动 |
|------|-------|---------|------|
| payload 注入 | `resources/aishell-payload/`（extraResources 层，后注入） | `resources/aishell-payload/`（extraResources 层，**前置注入**） | Windows 改为 pre-chain |
| asar 品牌替换 | 后处理 `replaceAll` + repack | **不适用**——Windows 走 D6 源码 patch，官方链路产出已品牌化 asar | 删除此步 |
| 图标交换 | icon.png | icon.png + tray.ico | 加 .ico |
| payload 闭包生成 | closure.mjs | 同（target 参数已传入） | **零改动** |

**关键时序修正**（核验 [`package-target.ts:496-497`](../deepseek-harness/apps/desktop/scripts/package-target.ts)）：
`package:win:x64 -- --unsigned` 是 electron-builder **单次调用**——它先构建 `win-unpacked/`（含 asar + extraResources + `resources/`），再在该单次调用内用 NSIS 将 `win-unpacked/` 整体压缩进 `.exe`（7-Zip payload + NSIS 脚本）。`.exe` 产出后 `win-unpacked/` 虽留在磁盘，但它是 `.exe` 的源快照——后注入 `win-unpacked/resources/aishell-payload/` **不会进入已封装的 `.exe`**。

**与 Linux 的根本差异**：Linux 用 `package:linux:x64:dir`（`--dir`，D1 新增）只产出 `linux-unpacked/` 目录、不封装——builder 在目录上后注入 payload 后再打 tar 包，payload 进 tar。Windows NSIS 一步封装，后注入无效。

**修正后的 payload 注入方式**：Windows payload 必须通过 electron-builder 的 `extraResources` 配置在打包**前**注入。D6 patch 在 `electron-builder-config.mjs` 的 `extraResources` 数组追加 aishell payload 条目（`packagesWindows` 守卫，仅 Windows 生效），builder 在官方链路启动前把 `builder/payload/out/` 复制到 worktree 内 `apps/desktop/.desktop-build/targets/win-x64/aishell-payload/`。这样官方链路单次调用产出的 `.exe` 天然含 payload，无需后注入。asar 品牌替换是 Linux 专属（目录包可直接改 asar），Windows 用源码 patch 替代。

> 此修正取代原 §9「payload 注入…Windows 同…零改动…无时序约束」的结论。以 [windows-build-implementation-plan.md §0](./windows-build-implementation-plan.md) 的核验依据为准。

---

## 10. 验证体系（`builder/verify/verify-win.ps1`）

verify.sh 是 Linux 专属（`unshare -n` 断网、`@deepseek-aidsh-desktop` exe、swiftshader）。Windows 需独立验证脚本（针对 NSIS `.exe` 产物，不是目录包），检查项与方案 §4 对齐：

| 检查 | 方法 |
|------|------|
| 1 冒烟 | 安装 `.exe`（或 `/S` 静默安装），启动 `AI Shell.exe`，等 Host-ready 日志行 |
| 2 预装 | 全新用户目录首启 → profile 含 6 插件 + stamp；断网重跑（用 Windows 防火墙规则隔离） |
| 3 品牌 | asar 内无 "DeepSeek Harness"；安装器 UI（strings.nsh 编译态）无官方字样 |
| 4 合规 | profile patch 层三行遥测 disable |

---

## 11. 实施阶段（两阶段递进）

```
W1（NSIS unsigned）→ W2（NSIS 签名，生产就绪）
```

> **没有"目录态先行"阶段**。Linux 的 W1 目录态先行是因为 Linux 没有官方安装器、只能打 tar 包；Windows 有 NSIS 原生安装器，终态就是 `.exe`，没有"先出目录包再出安装器"的中间形态。两阶段区分仅在于签名。

### W1：NSIS 安装器（unsigned，内测）

| 维度 | 方案 |
|------|------|
| 官方链路命令 | `pnpm run package:win:x64 -- --unsigned` |
| 产物 | NSIS `.exe`（unsigned）→ 重命名为 `ai-shell-win-x64-setup.exe` |
| 品牌 | D6 源码 patch 全覆盖（`strings.nsh` + `locale.ts` + `welcome-brand.svg`），官方链路打包出的 `.exe` 天然就是 AI Shell 品牌，**builder 无 asar 后处理** |
| 签名 | 无（unsigned） |
| smoke | 需修正 `smoke-packaged-runtime.ts` 的 exe 名引用（见 §3.3），或跳过 unsigned 构建 |

**asar 品牌处理已简化**：Windows 走源码 patch 全覆盖（D6 ②③ 改 `locale.ts` + `welcome-brand.svg`），官方链路完整跑通后 asar 天然就是 AI Shell 品牌。builder 不做 asar 后处理替换——没有 Linux 那种"两路径决策"（`--dir` 中间态 vs afterPack 钩子）。builder 只做 payload 注入（extraResources 层）+ 图标资源替换。

### W2：签名 NSIS（生产就绪）

接入上游完整签名链：SafeNet 硬件 token → `signtool.exe` → SHA-256 → DigiCert 时间戳 → 签名缓存。`.env.windows` 填入证书路径/token PIN。与方案 §8 R7 对齐：证书申请并行启动，不阻塞主线。

---

## 12. 设计决策（已确认）

1. **D6 品牌 patch 范围**：✅ 已决——一起改。D6 涵盖 `strings.nsh`（6 处）+ `extract-report.h`（1 处）+ `locale.ts`（22 处）+ `welcome-brand.svg`（整文件）+ `electron-builder-config.mjs`（extraResources payload 注入点）+ `smoke-packaged-runtime.ts`（exe 名）。
2. **品牌文案中英文**：✅ 已决——替换为 "AI Shell"（无中文专属名）。
3. **构建环境**：✅ 已决——Wine 不足，需要真实 Windows + MSVC 构建机（`window-frame.dll` 必须 MSVC 编译，不可交叉构建）。
4. **W1 还是直接 W2**：✅ 已决——从 W1（unsigned NSIS）开始。Windows 有 NSIS 原生安装器，终态就是 `.exe`，没有"目录态先行"阶段。

---

## 13. 风险登记

| # | 风险 | 等级 | 状态 |
|---|------|------|------|
| W-R1 | D6 品牌 patch 是永久定制（非"上游吸收后可删"） | 低 | 明示接受——字符串替换 + extraResources 追加，rebase 成本极低 |
| W-R2 | `smoke-packaged-runtime.ts` exe 名引用未随 D1 更新 | 已消 | D6 已修（`'DeepSeek Harness.exe'` → `'AI Shell.exe'`） |
| W-R3 | Windows 构建机依赖 MSVC（编译 `window-frame.dll`） | 中 | 所有 Windows 构建必需，不可交叉构建 |
| W-R4 | NSIS 安装器文案 + `extract-report.h` 编译进 `.exe`/`window-frame.dll` | 已消 | D6 源码 patch 解决（strings.nsh 6 处 + extract-report.h 1 处） |
| W-R5 | NSIS 模式 payload 注入时序 | 已消 | Windows payload **前置注入**（extraResources，pre-chain，D6 注入点 + builder `injectPayloadPreChain`），见 §9 修正 |
| W-R6 | 签名证书周期（SafeNet eToken） | 高（外部依赖） | 与方案 R7 对齐，先 unsigned 内测（W1） |
| W-R7 | 与 DSH 官方 App 同机共存（协议/PATH/单实例锁） | 中 | 独立安装目录 + 独立协议名 + 独立快捷方式名 |

---

## 14. 一句话总结

> **Windows 走 NSIS `.exe` 原生产物路线，与 Linux 目录包路线完全不同；品牌全部做进源码（D6：strings.nsh + extract-report.h + locale.ts + welcome-brand.svg + smoke exe 名 + extraResources payload 注入点），官方链路产出已品牌化 `.exe`，builder 无 asar 后处理；payload 前置注入（NSIS 单步封装，后注入无效）；应用 D1-D5 + D6 后走官方流程，插件预装平台无关；终态就是 `.exe`，用户双击安装，无 `.zip` 中间产物、无安装脚本；W1 unsigned 内测，W2 签名生产就绪。**
