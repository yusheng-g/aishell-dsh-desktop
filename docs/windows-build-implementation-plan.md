# Windows 构建开发实施方案

> 2026-10-10 · 本文件是 [windows-build-design.md](./windows-build-design.md) 的工程落地方案，给出每一步的具体改动与代码依据。**先于此方案确认，再写代码。**

---

## 0. 关键技术修正：NSIS 模式 payload 注入时序

**设计方案 §9 原结论**（有误）：「payload 注入是 extraResources 层操作，编译前后都可注入——所以 Windows NSIS 模式下 payload 注入与 Linux 完全一致，无时序约束。」

**实际核验结论**（修正）：NSIS 模式下 payload **不能在 electron-builder 完成后注入**，必须在打包前注入。

**核验依据**（[`package-target.ts:496-497`](../../reference_project/deepseek-harness/apps/desktop/scripts/package-target.ts)）：

```typescript
// Windows 分支（else，即非 darwin）：
await signedStage('artifacts', () => execute(desktopElectronBuilderArguments(target, invocation.directory), electronBuilderEnv))
await execute(['exec', 'tsx', 'scripts/smoke-packaged-runtime.ts', ...(invocation.unsigned ? ['--unsigned'] : [])], targetEnv)
```

[`package:win:x64`](../../reference_project/deepseek-harness/apps/desktop/package.json) = `tsx scripts/package-target.ts win-x64`（无 `--dir`）→ [`desktopElectronBuilderArguments:275`](../../reference_project/deepseek-harness/apps/desktop/scripts/package-target.ts) 不加 `--dir` → electron-builder **单次调用**同时产出 `win-unpacked/` **并**从中编译 NSIS `.exe`。

- electron-builder 先构建 `win-unpacked/`（含 asar + extraResources + `resources/`），再在该单次调用内用 NSIS 将 `win-unpacked/` 整体压缩进 `.exe`（7-Zip payload + NSIS 脚本）。
- `.exe` 产出后，`win-unpacked/` 虽仍留在磁盘（smoke 读取它），但它是 `.exe` 的**源快照**——后注入 `win-unpacked/resources/aishell-payload/` 不会进入已封装的 `.exe`。

**与 Linux 的根本差异**：Linux 用 `package:linux:x64:dir`（`--dir`，[设计已确认 D1 新增](./windows-build-design.md#section-0)）只产出 `linux-unpacked/` 目录、不封装——builder 在目录上后注入 payload 后再打 tar 包，payload 进 tar。Windows NSIS 一步封装，后注入无效。

**修正后的 payload 注入方式**：Windows payload 必须通过 electron-builder 的 `extraResources` 配置在打包**前**注入，与上游 `runtime`、`icon.png`、`tray.ico` 同层（[`electron-builder-config.mjs:144-149`](../../reference_project/deepseek-harness/apps/desktop/scripts/electron-builder-config.mjs)）。注入点有二选一：

| 方案 | 做法 | 改动面 | 风险 |
|------|------|--------|------|
| **方案 A（推荐）**：D6 patch 改 `electron-builder-config.mjs`，在 `extraResources` 数组追加 aishell payload 条目 | `{ from: '<aishell-payload-out>', to: 'aishell-payload' }` | D6 增 1 文件改动；builder `cli.mjs` 在 `runOfficialChain` **前**把 payload 复制到 worktree 内固定路径 | from 路径需稳定可寻址 |
| 方案 B：builder 用 `--dir` 先出 `win-unpacked/`，注入 payload 后再手动调 NSIS 封装 | 复刻 electron-builder 的 NSIS 封装逻辑 | 大——复刻 `nsis` 配置、`beforeBuild`（MSVC dll）、`afterPack`（asar unpack 校验） | 偏离官方链路 |

**选方案 A**：payload 通过 D6 patch 加入 `extraResources`，builder 在官方链路启动前把 `builder/payload/out/` 复制到 worktree 内 `<root>/apps/desktop/.desktop-build/aishell-payload/`，`from` 指向该路径。这样官方链路单次调用产出的 `.exe` 天然含 payload，无需后注入。

> **此项修正影响设计方案 §9（后处理表）与 §4.6（builder 无 asar 后处理——此结论仍成立，但 payload 注入时序结论需改）。实施方案以本文件为准。**

---

## 1. 改动总览（6 个文件）

| # | 文件 | 改动类型 | 内容 |
|---|------|---------|------|
| 1 | `builder/dset/windows-brand.patch` | **新增** | D6：strings.nsh + extract-report.h + locale.ts + welcome-brand.svg + electron-builder-config.mjs（extraResources）+ smoke-packaged-runtime.ts（exe 名） |
| 2 | `builder/dset/apply.sh` | 编辑 | patch 循环追加 `windows-brand` |
| 3 | `builder/dset/MANIFEST.md` | 编辑 | D=5 → D=6，新增 D6 行 |
| 4 | `builder/cli.mjs` | 编辑 | target 分支：win-x64 支持（校验/dotenv/链路命令/产物定位/图标/重命名，删 asar 后处理，payload 前置注入） |
| 5 | `builder/verify/verify-win.ps1` | **新增** | Windows NSIS 产物验证脚本 |
| 6 | `docs/windows-build-design.md` | 编辑 | §9/§4.6 时序修正，§12 决策标记已决 |

---

## 2. D6 patch 生成（`builder/dset/windows-brand.patch`）

D6 覆盖 Windows NSIS 编译后无法后处理的**全部品牌面 + payload 注入点 + smoke 修正**。一次性源码级解决。

### 2.1 strings.nsh（6 处，安装器 UI 文案）

文件：`apps/desktop/installer/strings.nsh`，行 22/23/30/31/34/35：

```
行22: "DeepSeek Harness could not be launched..." → "AI Shell could not be launched..."
行23: "无法启动 DeepSeek Harness..." → "无法启动 AI Shell..."
行30: "DeepSeek Harness is running..." → "AI Shell is running..."
行31: "DeepSeek Harness 正在运行..." → "AI Shell 正在运行..."
行34: "...registered DeepSeek Harness installation folder." → "...registered AI Shell installation folder."
行35: "...DeepSeek Harness 原来的安装目录。" → "...AI Shell 原来的安装目录。"
```

> installer.nsh（主脚本）grep "DeepSeek Harness" = 0，引用 productName 变量（D1 已改），无需改。

### 2.2 locale.ts（22 处，asar 内 locale 字符串）

文件：`apps/desktop/src/locale.ts`，全量替换 "DeepSeek Harness" → "AI Shell"（en 11 处 + zh 11 处 = 22 处，`grep -o` 核实）。覆盖菜单/欢迎/更新/启动失败文案。编译进 `lib/main.js`（asar 内）。

> **计数修正**：原方案写"28 处（en 14 + zh 14）"有误——`grep -o "DeepSeek Harness" locale.ts | wc -l` 实际为 22（en 11 + zh 11）。`sed` 全量替换覆盖全部 22 处。

### 2.3 extract-report.h（1 处，安装失败错误报告标题）★ 实施时新发现

文件：`apps/desktop/installer/extract-report.h:117`：

```diff
-    std::wstring report = L"DeepSeek Harness installer: extraction failed\r\n";
+    std::wstring report = L"AI Shell installer: extraction failed\r\n";
```

**实施时新发现**（设计方案未列入）：`extract-report.h` 经 `window-frame.cpp:15` `#include` 编译进 `window-frame.dll`（NSIS 安装器 UI 组件，`beforeBuild` MSVC 编译）。该字符串是安装失败时错误报告的标题行（用户可见），编译后无法后处理。必须并入 D6 源码替换。

### 2.4 welcome-brand.svg（整文件替换）

文件：`apps/desktop/renderer/assets/welcome-brand.svg` → 替换为 `assets/welcome-brand.svg`（分发仓已有，7197 B vs 上游 15929 B）。asar 内欢迎页品牌。

### 2.5 electron-builder-config.mjs（payload extraResources 注入点）★ 关键

文件：`apps/desktop/scripts/electron-builder-config.mjs:144-149`，`extraResources` 数组追加（`packagesWindows` 守卫，仅 Windows 生效）：

```diff
     extraResources: [
       { from: buildPaths.runtime, to: 'runtime' },
       { from: fileURLToPath(new URL('../resources/icon-windows.png', import.meta.url)), to: 'icon.png' },
       ...(packagesWindows ? [{ from: fileURLToPath(new URL('../resources/tray-windows.ico', import.meta.url)), to: 'tray.ico' }] : []),
+      // AI Shell: payload injected pre-pack so NSIS seals it into the .exe (post-inject cannot reach a sealed .exe).
+      ...(packagesWindows ? [{ from: join(buildPaths.root, 'aishell-payload'), to: 'aishell-payload', filter: ['**/*'] }] : []),
     ],
```

`buildPaths.root` = `.desktop-build/targets/win-x64/`（[`desktop-build-paths.mjs:45`](../../reference_project/deepseek-harness/apps/desktop/scripts/desktop-build-paths.mjs)）。builder 在官方链路启动前把 `builder/payload/out/` 复制到 `apps/desktop/.desktop-build/targets/win-x64/aishell-payload/`。

> **`packagesWindows` 守卫是必须的**：不加守卫时 Linux 构建会因 `from` 目录不存在（Linux 路径不前置复制）而报错。Linux 仍走后注入（`injectPayload` 在 `--dir` 产物上复制），不引入此 extraResources 条目。

### 2.6 smoke-packaged-runtime.ts（exe 名引用）★ W1 必修

文件：`apps/desktop/scripts/smoke-packaged-runtime.ts`（D1 应用后行号为 21，原始为 19）：

```diff
-const executable = windows ? join(application, 'DeepSeek Harness.exe')
+const executable = windows ? join(application, 'AI Shell.exe')
```

D1 改 productName → 'AI Shell' → electron-builder 派生 exe 名 `AI Shell.exe`，但 smoke 仍找 `DeepSeek Harness.exe`。NSIS unsigned 构建（`--unsigned` 无 `--dir`）**会跑 smoke**（`package-target.ts:513` 的 skip 仅对 `--dir` 生效），找不到 exe → 构建挂。**W1 必修**。

> **未并入 D6 的改动**：原方案 §2.5 提出扩展 `package-target.ts:513` 的 smoke skip（`target.platform === 'linux'` → 通用）。核验发现该 skip 对 NSIS unsigned 构建（无 `--dir`）无影响——NSIS unsigned 仍会跑 smoke，真正要修的是 exe 名（本节）。故 `package-target.ts` 不纳入 D6，减少 patch 噪声。

> macOS 路径的 `DeepSeek Harness` 是 `.app` bundle 名，D1 未改 macOS productName（macOS 不在本方案范围），保持不变。

```diff
-const executable = windows ? join(application, 'DeepSeek Harness.exe') : join(application, 'MacOS', 'DeepSeek Harness')
+const executable = windows ? join(application, 'AI Shell.exe') : join(application, 'MacOS', 'DeepSeek Harness')
```

D1 改 productName → 'AI Shell' → electron-builder 派生 exe 名 `AI Shell.exe`，但 smoke 仍找 `DeepSeek Harness.exe`。W1（unsigned NSIS）会跑 smoke → 找不到 exe → 构建挂。**W1 必修**。

> macOS 路径的 `DeepSeek Harness` 是 `.app` bundle 名，D1 未改 macOS productName（macOS 不在本方案范围），保持不变。

### 2.7 patch 生成方式（已执行）

在 prepared worktree（apply.sh 已应用 D1-D5，commit 为 checkpoint）手动改 6 个文件，`git diff`（相对 D1-D5 checkpoint）生成 patch——这样 patch 只含 D6 变更，不含 D1-D5 噪声：

```bash
cd <worktree>  # D1-D5 applied + committed as checkpoint
# 2.1 strings.nsh: sed 6 处替换
# 2.2 locale.ts: sed 全量替换 (22 处)
# 2.3 extract-report.h: sed 1 处替换
# 2.4 welcome-brand.svg: cp 分发仓 assets/welcome-brand.svg
# 2.5 electron-builder-config.mjs: 追加 extraResources 条目 (packagesWindows 守卫)
# 2.6 smoke-packaged-runtime.ts: exe 名 'DeepSeek Harness.exe' → 'AI Shell.exe'
git diff > builder/dset/windows-brand.patch
```

**已验证**：`git apply --check` 在 fresh D1-D5 worktree 上通过；`apply.sh` 全 6 patch 成功，`diff --stat` = 28 文件（24 D1-D5 + 6 D6 - 2 重叠）。

---

## 3. apply.sh 更新

[`builder/dset/apply.sh:45`](../builder/dset/apply.sh)：

```diff
-for patch in linux-support home-dir welcome telemetry preinstall-entry; do
+for patch in linux-support home-dir welcome telemetry preinstall-entry windows-brand; do
```

D6 排在最后（依赖 D1 已改 productName，smoke hunk 上下文稳定）。

---

## 4. MANIFEST.md 更新

[`builder/dset/MANIFEST.md`](../builder/dset/MANIFEST.md)：

- `**D = 5**` → `**D = 6**`
- 表格追加 D6 行：

| D6 | `windows-brand.patch` | 6 files (strings.nsh, locale.ts, welcome-brand.svg, electron-builder-config.mjs, package-target.ts, smoke-packaged-runtime.ts) | Windows 品牌 + payload 注入点 + smoke exe 名修正；永久定制（非"上游吸收后可删"） |

- 更新 "Deletion path" 段：D6 性质不同——品牌定制永驻，payload 注入点待官方提供 preinstall hook 机制后可随 D5 一起退场。

---

## 5. builder/cli.mjs 改造（target 分支）

5 步管线结构不变，按 target 分支。逐函数改动：

### 5.1 parseArgs（cli.mjs:33, 46）

```diff
- const out = { base: 'dsh-v0.2.1-alpha.1', dist: undefined, target: 'linux-x64', ... }
+ const out = { base: 'dsh-v0.2.1-alpha.1', dist: undefined, target: 'linux-x64', winPayloadReady: false, ... }
```

```diff
- if (out.target !== 'linux-x64') throw new Error('A1 supports linux-x64 only')
+ const SUPPORTED = new Set(['linux-x64', 'win-x64'])
+ if (!SUPPORTED.has(out.target)) throw new Error(`unsupported target ${out.target}`)
```

### 5.2 writeDotenv（cli.mjs:76-96）

```diff
- const envPath = join(args.keep, 'apps/desktop', '.env.linux')
+ const platform = args.target === 'win-x64' ? 'win32' : 'linux'
+ const envName = args.target === 'win-x64' ? '.env.windows' : '.env.linux'
+ const envPath = join(args.keep, 'apps/desktop', envName)
```

Windows dotenv 内容同设计 §4.2（appId + npmmirror + production policy + 签名项 W1 留空）。

### 5.3 injectPayloadPreChain（★ 新增函数，NSIS 时序修正）

```javascript
/** Windows NSIS seals the .exe in one electron-builder call, so payload must
 *  land in extraResources BEFORE the chain runs. Linux uses --dir (no seal),
 *  so it keeps the existing post-inject path. */
function injectPayloadPreChain(args) {
  if (args.target !== 'win-x64') return  // Linux: post-inject, 见 §5.6
  const payloadSrc = join(HERE, 'payload', 'out')
  const dst = join(args.keep, 'apps/desktop', '.desktop-build', 'targets', 'win-x64', 'aishell-payload')
  rmSync(dst, { recursive: true, force: true })
  cpSync(payloadSrc, dst, { recursive: true })
  record(`  payload (pre-chain): ${readdirSync(dst).length} files -> win-x64/aishell-payload/ (NSIS seals in-chain)`)
}
```

在 `runOfficialChain` **前**调用（main 流程，见 §5.7）。

### 5.4 runOfficialChain（cli.mjs:99-111）

```diff
 function runOfficialChain(args) {
-  record('[4/5] official chain: pnpm run package:linux:x64:dir -- --unsigned')
+  const cmd = args.target === 'win-x64'
+    ? ['run', 'package:win:x64', '--', '--unsigned']
+    : ['run', 'package:linux:x64:dir', '--', '--unsigned']
+  record(`[4/5] official chain: pnpm ${cmd.join(' ')}`)
   ...
-  const result = spawnSync('pnpm', ['run', 'package:linux:x64:dir', '--', '--unsigned'], { cwd: desktop, env, stdio: 'inherit' })
+  const result = spawnSync('pnpm', cmd, { cwd: desktop, env, stdio: 'inherit' })
 }
```

> Windows 用 `package:win:x64`（无 `:dir`）——NSIS 单步封装。`-- --unsigned` 透传给 package-target.ts。

### 5.5 findUnpackedApp（cli.mjs:114-125）

```diff
 function findUnpackedApp(args) {
-  const targets = join(args.keep, 'apps/desktop', '.desktop-build', 'targets', 'linux-x64')
-  const unsigned = join(targets, 'unsigned-artifacts')
-  for (const root of [unsigned, join(targets, 'artifacts')]) {
-    const candidates = existsSync(root) ? readdirSync(root).filter(f => f.startsWith('linux-unpacked')) : []
+  const isWin = args.target === 'win-x64'
+  const targets = join(args.keep, 'apps/desktop', '.desktop-build', 'targets', args.target)
+  const prefix = isWin ? 'win-unpacked' : 'linux-unpacked'
+  const exeName = isWin ? 'AI Shell.exe' : '@deepseek-aidsh-desktop'
+  for (const root of [join(targets, 'unsigned-artifacts'), join(targets, 'artifacts')]) {
+    const candidates = existsSync(root) ? readdirSync(root).filter(f => f.startsWith(prefix)) : []
     for (const c of candidates) {
       const dir = join(root, c)
       if (statSync(dir).isDirectory() && existsSync(join(dir, 'resources'))) return dir
     }
   }
   throw new Error(`no unpacked app under ${targets}`)
 }
```

> NSIS 模式下 `win-unpacked/` 仍存在（electron-builder 保留），smoke 也读它。builder 不再注入（已前置），但需定位它以做图标替换。

### 5.6 post-build：injectPayload + swapIcons + 删 swapAsarBrand

**injectPayload**（cli.mjs:128-135）：仅 Linux。Windows payload 已前置注入（§5.3），此处跳过：

```diff
 function injectPayload(args, appDir) {
+  if (args.target === 'win-x64') return  // NSIS: payload sealed pre-chain
   ...
 }
```

**swapIcons**（cli.mjs:138-147）：Windows 加 tray.ico：

```diff
 function swapIcons(args, appDir) {
   for (const [src, dst] of [
     ['icon.png', join(appDir, 'resources', 'icon.png')],
+    ...(args.target === 'win-x64' ? [['tray-windows.ico', join(appDir, 'resources', 'tray.ico')]] : []),
   ]) {
```

> Windows 的 `icon.png` 已由 electron-builder extraResources 从 `icon-windows.png` 复制（[`config:146`](../../reference_project/deepseek-harness/apps/desktop/scripts/electron-builder-config.mjs)），builder 再覆盖一次确保品牌资产。`tray.ico` 同理。

**swapAsarBrand**（cli.mjs:163-198）：**Windows 不调用**——D6 已在源码级替换 locale.ts + welcome-brand.svg，asar 天然品牌化。

### 5.7 renameArtifact（cli.mjs:204-228）

```diff
 function renameArtifact(args, appDir) {
   ...
-  const name = `ai-shell-${args.target}`
-  const tarPath = join(versionDir, `${name}.tar.gz`)
-  rmSync(tarPath, { force: true })
-  const parent = dirname(appDir)
-  const appDirName = appDir.slice(appDir.lastIndexOf('/') + 1)
-  execFileSync('tar', ['-czf', tarPath, appDirName], { cwd: parent })
-  const sha = createHash('sha256').update(readFileSync(tarPath)).digest('hex')
-  writeFileSync(`${tarPath}.sha256`, `${sha}  ${name}.tar.gz\n`)
+  if (args.target === 'win-x64') {
+    // NSIS .exe is the terminal product; locate it in unsigned-artifacts, rename.
+    const exeName = 'AI Shell.exe'  // productName-derived
+    const unsignedDir = join(appDir, '..')  // win-unpacked's parent = unsigned-artifacts
+    const srcExe = findNsisExe(args, unsignedDir)
+    const name = 'ai-shell-win-x64-setup'
+    const exePath = join(versionDir, `${name}.exe`)
+    rmSync(exePath, { force: true })
+    cpSync(srcExe, exePath)
+    const sha = createHash('sha256').update(readFileSync(exePath)).digest('hex')
+    writeFileSync(`${exePath}.sha256`, `${sha}  ${name}.exe\n`)
+    record(`  artifact: ${exePath} (${(statSync(exePath).size/1048576).toFixed(1)} MB)`)
+    return exePath
+  }
+  // Linux: tar package (unchanged)
+  const name = `ai-shell-${args.target}`
+  ...
 }
```

`findNsisExe`：在 `unsigned-artifacts/` 找 `deepseek-harness-<ver>-win-x64-unsigned.exe`（[`artifactName:111`](../../reference_project/deepseek-harness/apps/desktop/scripts/electron-builder-config.mjs)），重命名为 `ai-shell-win-x64-setup.exe`。

> **核验**：unsigned NSIS 产物名含 `-unsigned` 后缀（`artifactName` 模板 `${unsigned ? '-unsigned' : ''}`）。W1 产物是 `deepseek-harness-<ver>-win-x64-unsigned.exe`，重命名为 `ai-shell-win-x64-setup.exe`。W2 去掉 `--unsigned` 后产物名无后缀。

### 5.8 main 流程调整

```diff
 prepareBase(args)
 ensurePayload(args)
 writeDotenv(args)
+injectPayloadPreChain(args)  // Windows NSIS: payload before chain (seals into .exe)
 runOfficialChain(args)
 const appDir = findUnpackedApp(args)
 const baselineSize = totalSize(appDir)
 injectPayload(args, appDir)        // Linux only (no-op for win-x64)
 swapIcons(args, appDir)
-swapAsarBrand(args, appDir)        // Linux only
+if (args.target === 'linux-x64') swapAsarBrand(args, appDir)
 const finalSize = totalSize(appDir)
 ...
 const artifact = renameArtifact(args, appDir)
```

---

## 6. verify-win.ps1（新增）

`builder/verify/verify-win.ps1`，针对 NSIS `.exe` 产物（非目录包），检查项对齐设计 §10：

```powershell
param([Parameter(Mandatory)][string]$Installer)
$ErrorActionPreference = 'Stop'
# 1. 静默安装
Start-Process -FilePath $Installer -ArgumentList '/S' -Wait
# 2. 定位安装目录 + 启动 exe，等 Host-ready 日志
$appDir = Join-Path $env:LOCALAPPDATA 'AI Shell'
$exe = Join-Path $appDir 'AI Shell.exe'
# 3. 全新用户首启 → 预装 6 插件 + stamp
# 4. asar 内无 "DeepSeek Harness"（品牌核验）
$asar = Join-Path $appDir 'resources\app.asar'
# 用 @electron/asar extract 后 grep
# 5. 安装器文案（strings.nsh 编译态）无官方字样——安装时肉眼/截图像核验
# 6. 合规：profile patch 层三行遥测 disable
```

> 详细实现随 W1 落地补全；本方案先立检查项。

---

## 7. 实施顺序（W1）

| 步 | 改动 | 依赖 |
|----|------|------|
| 1 | 生成 D6 patch（§2）| prepared worktree（D1-D5 已应用）|
| 2 | 更新 apply.sh（§3）+ MANIFEST.md（§4）| D6 patch 就位 |
| 3 | 改 builder/cli.mjs target 分支（§5）| D6 patch（extraResources 注入点）|
| 4 | 本地 Linux 机核验 patch 生成正确（apply.sh 全 6 patch 成功，diff --stat 匹配 MANIFEST）| 步 1-2 |
| 5 | Windows 构建机跑 `node builder/cli.mjs --dist 0.1.0 --target win-x64` | 步 1-3 + Windows 机器 |
| 6 | verify-win.ps1 核验产物 | 步 5 产出 |

W2（签名）在 W1 验证通过后，仅 `.env.windows` 填签名配置 + 去 `--unsigned`，链路命令不变。

---

## 8. 风险与待验证项

| # | 项 | 状态 | 应对 |
|---|----|------|------|
| 1 | NSIS payload 时序（§0 修正）| **已核验** | 方案 A：extraResources 前置注入 |
| 2 | smoke exe 名（§2.6）| W1 必修 | D6 改 smoke-packaged-runtime.ts |
| 3 | `win-unpacked/` 在 NSIS 模式是否保留（图标替换需要）| 待 Windows 机核验 | electron-builder 默认保留；若被清，改用 afterPack 钩子或 `--dir` 两步 |
| 4 | `buildPaths.root` 路径在 builder 前置复制时是否已存在 | 待核验 | `desktopTargetBuildPaths` 在 config 加载时即解析，builder 需确保目录存在 |
| 5 | D6 extraResources 条目对 Linux `--dir` 的影响 | 低 | Linux 无前置复制 → `from` 目录不存在 → electron-builder 报错。需 D6 条目加 `packagesWindows` 守卫，或 builder Linux 路径也前置复制（但后注入会双份）|

**风险 5 的处理**（关键）：D6 的 extraResources 条目必须只在 Windows 生效。patch 写法：

```diff
     extraResources: [
       { from: buildPaths.runtime, to: 'runtime' },
       { from: fileURLToPath(new URL('../resources/icon-windows.png', import.meta.url)), to: 'icon.png' },
       ...(packagesWindows ? [{ from: fileURLToPath(new URL('../resources/tray-windows.ico', import.meta.url)), to: 'tray.ico' }] : []),
+      ...(packagesWindows ? [{ from: join(buildPaths.root, 'aishell-payload'), to: 'aishell-payload', filter: ['**/*'] }] : []),
     ],
```

`packagesWindows = resolvedPlatform === 'win32'`（[`config:64`](../../reference_project/deepseek-harness/apps/desktop/scripts/electron-builder-config.mjs)）。Linux 构建时此条目不存在，不影响现有 Linux 流程。

> Linux 仍走后注入（`injectPayload` 在 `--dir` 产物上复制），与现状一致，不引入 D6 extraResources。

---

## 9. 与设计文档的差异（需同步回 design doc）

| 设计文档章节 | 原结论 | 修正后 |
|-------------|--------|--------|
| §9 后处理表 | 「payload 注入…Windows 同…零改动」 | Windows payload **前置注入**（extraResources，pre-chain），非后处理 |
| §4.6 | 「builder 无 asar 后处理」 | ✅ 仍成立 |
| §4.7 | 「NSIS .exe → 重命名」 | ✅ 成立，但需定位 `unsigned-artifacts/` 下的原始 exe |
| §12 决策 | 4 项待确认 | 全部已决（设计阶段已定），标记「已决」 |

---

## 10. 一句话总结

> **D6 一次性源码级解决 Windows 品牌（strings.nsh + locale.ts + welcome-brand.svg）+ payload 注入点（extraResources 前置）+ smoke 修正；apply.sh/MANIFEST 加 D6；builder/cli.mjs 按 win-x64 分支（前置 payload + NSIS 链路 + 无 asar 后处理 + .exe 重命名）。核心修正：NSIS 单步封装，payload 不能后注入，必须通过 extraResources 在打包前注入。**
