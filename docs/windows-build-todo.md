# Windows 构建待修改项

> 2026-10-12 · 本文记录 Windows 构建落地过程中发现的所有待修改项，分为"已完成但需正式化"和"待实现"两类。每项给出报错场景、根因分析、当前临时修复、正式修复思路。

---

## 一、已完成但需正式化的修改

以下修改已在源码中生效并通过构建验证，但部分需要补齐配套文件（补丁清单、MANIFEST 更新等）才能在新 worktree 中自动应用。

### 1. cli.mjs — 路径函数 Windows 兼容

**场景**：`node builder/cli.mjs --dist 0.0.1-alpha.1 --target win-x64` 在 Windows PowerShell 中执行，第一步即报 `spawnSync bash ENOENT`，且 `HERE` 变量解析为当前目录而非 `builder/`。

**根因**：原代码自定义了 `dirname` 函数：
```js
function dirname(p) { const i = p.lastIndexOf('/'); return i === -1 ? '.' : p.slice(0, i) }
```
Windows 路径使用 `\` 分隔符，`lastIndexOf('/')` 找不到 `\`，返回 `.`，导致 `HERE` 解析为 `process.cwd()` 而非 `builder/` 目录。所有后续路径拼接（补丁路径、payload 路径、资产路径）全部错误。

**当前修复**：
- `cli.mjs`：删除自定义 `dirname`/`basename`，改为从 `node:path` 导入标准函数
- `closure.mjs`：同上
- 默认 worktree 路径从 `tmpdir()`（返回 `C:\Users\WANGZH~1\AppData\Local\Temp`，含 8.3 短名）改为 `join(DIST_REPO, '..', 'aishell-base-worktree')`（`C:\Users\WangZhaosen\project\test\aishell-base-worktree`，无短名问题）

**正式化状态**：✅ 已在源码中生效，无需额外操作。

**关联的短路径问题**：8.3 短名导致 TypeScript 项目引用把 `C:\Users\WangZhaosen\...` 和 `C:\Users\WANGZH~1\...` 当成两个路径，同一文件的类型声明冲突（TS2345/TS6307）。改默认 worktree 路径后解决。

---

### 2. cli.mjs + closure.mjs — execFileSync 不解析 .cmd 扩展名

**场景**：构建进入 step 2（payload 闭包生成），`execFileSync('npm', ['pack', ...])` 报 `spawnSync npm ENOENT`。npm.cmd 明明在 PATH 里。

**根因**：Node.js 的 `execFileSync`/`spawnSync` 在 Windows 上底层调用 `CreateProcess`，它**不会自动解析 `.cmd`/`.bat` 扩展名**。Windows 上 npm 的实际可执行文件是 `npm.cmd`（批处理脚本），`CreateProcess` 找不到名为 `npm` 的 `.exe` → ENOENT。pnpm 同理（`pnpm.cmd`）。

**当前修复**：在 `cli.mjs` 和 `closure.mjs` 中各新增 `execSync` 包装函数：
```js
function execSync(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { ...opts, shell: true, encoding: opts.encoding ?? 'utf8' })
  // ...
}
```
`shell: true` 让 spawn 走 `cmd.exe`（Windows）/ `/bin/sh`（Linux），正确解析 `.cmd` 扩展名和 PATH。所有 `execFileSync` 调用替换为 `execSync`。

**正式化状态**：✅ 已在源码中生效。

---

### 3. closure.mjs — npm pack 调用方式 + prepack 脚本

**场景**：`npm pack --ignore-scripts` 在 Windows 上失败，错误信息被 `stdio: ['ignore', 'ignore', 'ignore']` 吞掉。修复 stdio 后看到真正错误：`eventsource` 包的 `prepack` 脚本执行 `npm run build`，构建机没有它的工具链。

**根因（双重）**：
1. `shell: true` + `stdio: ignore` 组合在 Windows 上对含空格路径有引号问题
2. npm 的 `--ignore-scripts` 只忽略安装脚本（postinstall 等），**不忽略 pack 生命周期脚本**（prepack/postpack）。`eventsource` 的 `prepack` 调 `npm run build` 失败。

**当前修复**：
1. `npm pack` 改用 `spawnSync(process.execPath, [NPM_CLI_JS, 'pack', ...])` 直接调用 `npm-cli.js`，绕过 `cmd.exe` 和 `npm.cmd`
2. `packTgz` 函数在 staging 拷贝的 `package.json` 中删除 `prepack`/`postpack`/`prepare`/`prepublish`/`postpublish`/`prepublishOnly` 脚本
3. stderr 改为 `pipe`，错误信息在异常中输出

**正式化状态**：✅ 已在源码中生效。

---

### 4. apply.sh — 幂等检测在 Windows CRLF 下不稳定

**场景**：第二次运行构建（复用已有 worktree）时，`git apply --check --reverse` 对部分补丁检测失败，以为补丁没贴过，重新 `git apply` 导致 "patch does not apply" 冲突。

**根因**：Windows 上 git 的 `core.autocrlf` 导致行尾差异，`git apply --check --reverse` 对 CRLF 转换后的 patch 做反向检测时结果不稳定。

**当前修复**：改为检查 `git diff --name-only` 的文件数——如果有改动说明补丁已贴，跳过整个补丁阶段：
```bash
DIFF_COUNT="$(git diff --name-only | wc -l)"
if [ "$DIFF_COUNT" -gt 0 ]; then
  echo "patches already applied ($DIFF_COUNT files changed) — skipping"
```

**正式化状态**：✅ 已在源码中生效。

**已知局限**：如果用户在 worktree 中手动改了文件（如下面的 D7 手动修复），diff 非空会导致补丁跳过——新 worktree 不会贴补丁。这是 D7 需要做成正式补丁的直接原因。

---

### 5. preinstall-entry.patch (D5) — Windows ESM import 路径

**场景**：应用安装后首启，预装器报 `ERR_UNSUPPORTED_ESM_URL_SCHEME`，`import(join(payloadDir, 'aishell-preinstall.mjs'))` 传入 `C:\Users\...\aishell-preinstall.mjs`，Node.js 把 `C:` 当作 URL scheme。

**根因**：Node.js ESM loader 要求文件路径是 `file://` URL 格式，裸 Windows 路径 `C:\...` 被解释为 scheme `C:` → 拒绝。

**当前修复**：在 `preinstall-entry.patch` 中用 `pathToFileURL()` 转换路径：
```ts
import { pathToFileURL } from 'node:url'
// ...
const preinstall = (await import(pathToFileURL(preinstallModulePath).href)) as ...
```

**正式化状态**：✅ 已在 patch 文件中生效，新 worktree 会自动应用。

---

### 6. aishell-preinstall.mjs — 预装器三个 Windows 兼容问题

**场景**：应用安装后首启，预装器连续报三个错误：
1. `EPERM: operation not permitted, symlink` — `symlinkSync` 失败
2. `spawn node ENOENT` — `runtime/bin/node` 不存在
3. `spawn node.exe ENOENT` — `runtime/bin/node.exe` 也不存在

**根因**：

| 问题 | 根因 |
|------|------|
| symlinkSync EPERM | Windows 普通用户进程没有 `SeCreateSymbolicLinkPrivilege` 权限（需开发者模式或管理员） |
| node ENOENT | 预装器原代码用 `join(resourcesPath, 'runtime', 'bin', 'node')`，Linux 上有效，Windows 上该路径不存在 |
| node.exe ENOENT | 第一次修复时加了 `'node.exe'`，但 `runtime/bin/` 下实际只有 `node.cmd`（包装脚本）和 `node`（sh 脚本），没有 `node.exe` |

**实际 runtime 结构**（Windows 安装后）：
```
resources/runtime/bin/
  node          ← #!/bin/sh 包装脚本（设 ELECTRON_RUN_AS_NODE=1 + exec $DSH_DESKTOP_NODE_EXECUTABLE）
  node.cmd      ← @echo off 包装脚本（同上，Windows 版）
  (没有 node.exe)
```
真正的 `node.exe` 在 `resources/runtime/primary-runtime/dependencies/node/bin/node.exe`——但那是给 Host 用的，不是预装器该调的。

**当前修复**：
1. `symlinkSync` → Windows 上用 `copyFileSync`（tgz 文件不大，复制成本可接受）
2. node 二进制 → 改用 `process.execPath`（Electron 二进制），`run()` 函数已设 `ELECTRON_RUN_AS_NODE=1`，Electron 会以纯 Node 模式运行（不启动窗口、不启动第二个实例）
3. `dirnameOf` 函数兼容 `\` 路径分隔符

**正式化状态**：✅ 源文件 `builder/preinstall/aishell-preinstall.mjs` 已修复。`closure.mjs` 重新生成 payload 时会自动复制最新版本。

**注意事项**：如果跳过 step 2（payload 重新生成），`payload/out/aishell-preinstall.mjs` 是旧版本。需确保构建流程总是从源文件复制，或用户手动删除 `payload/out` 强制重新生成。

---

## 二、待实现的修改

### 7. D7 补丁：package-target.ts 的 pnpm.exe → pnpm.mjs 修复

**场景**：构建进入 step 4（官方打包链），`package-target.ts` 的 `runPnpm` 函数报 `ERR_UNKNOWN_FILE_EXTENSION: Unknown file extension ".exe" for ...pnpm.exe`。

**根因**：`runPnpm` 函数通过 `process.env.npm_execpath` 获取 pnpm 入口路径，然后 `spawn(process.execPath, [pnpmEntry, ...args])` 调用它。Windows 上 `pnpm.cmd` 把 `npm_execpath` 设为 `@pnpm/exe/pnpm.exe`（原生二进制），Node.js 试图把 `.exe` 当 ESM 模块加载 → 失败。

**报错路径**：
```
C:\Users\WangZhaosen\AppData\Local\pnpm\package-manager-store\v11\links\@pnpm\exe\11.7.0\...\node_modules\@pnpm\exe\pnpm.exe
```

**当前临时修复**：每次创建新 worktree 后手动修改 `package-target.ts`：
```ts
let pnpmEntry = process.env.npm_execpath
// Windows: pnpm.exe → pnpm.mjs
if (process.platform === 'win32' && pnpmEntry.endsWith('.exe')) {
  const nodeDir = dirname(process.execPath)
  const mjsEntry = join(nodeDir, 'node_modules', 'pnpm', 'bin', 'pnpm.mjs')
  if (existsSync(mjsEntry)) pnpmEntry = mjsEntry
}
```

**正式修复思路**：
1. 创建 `builder/dset/windows-pnpm-js-entry.patch`，内容为上述改动的标准 diff
2. 在 `apply.sh` 的补丁列表中加入 `windows-pnpm-js-entry`
3. 更新 `MANIFEST.md`：D 计数从 6 改为 7，新增 D7 条目
4. D7 性质：**永久定制**（与 D6 同类）——上游不太可能修复这个 Windows 兼容问题（他们的 CI 用 Wine，`npm_execpath` 在 Wine 下可能行为不同）
5. D7 与 D1 的冲突处理：D1 也改 `package-target.ts`（加 linux 类型定义），D7 改同一文件的不同函数。确保两个 patch 的 hunk 不重叠，各自独立 rebase

**关联问题**：手动改 `package-target.ts` 时如果不小心覆盖了 D1 的 linux 类型定义（`DesktopPackageTargetName` 缺少 `'linux-x64' | 'linux-arm64'`），会导致 TS 编译报 `TS2353`。D7 补丁只改 `runPnpm` 函数，不碰类型定义，避免冲突。

---

### 8. MANIFEST.md 更新

**当前状态**：D=6（D1-D6），不包含 D7。

**需要做**：
- D 计数更新为 7
- 新增 D7 条目：`windows-pnpm-js-entry.patch`，落点 `apps/desktop/scripts/package-target.ts`，内容 "Windows: npm_execpath 指向 pnpm.exe 时替换为 pnpm.mjs JS 入口"
- D7 性质标注：永久定制（与 D6 同类，上游不太可能修复 Windows 的 pnpm.exe 加载问题）

---

### 9. payload/out 与源文件的同步保障

**场景**：源文件 `builder/preinstall/aishell-preinstall.mjs` 已修复 Windows 兼容问题，但 `payload/out/aishell-preinstall.mjs` 是 `closure.mjs` 上次运行时复制的旧版本。如果构建时 step 2 跳过（payload manifest 已存在），用的是旧版本预装器。

**根因**：`cli.mjs` 的 `ensurePayload` 函数检查 `payload/out/aishell-payload-manifest.json` 是否存在——存在就跳过 `closure.mjs`，不会重新从源文件复制预装器。

**修复思路**：两个选择：
- **方案 A**（推荐）：在 `ensurePayload` 中增加预装器源文件的修改时间检查，如果源文件比 `payload/out` 中的新，强制重新复制
- **方案 B**：在 `closure.mjs` 中总是复制预装器（即使 manifest 已存在），因为预装器是独立文件不依赖闭包解析结果

---

### 10. Windows 验证脚本完善

**当前状态**：`builder/verify/verify-win.ps1` 已存在但未实测。

**需要做**：
- 实测验证脚本是否能正确安装 NSIS `.exe` 并检测预装结果
- 确认 `-Offline` 模式的 Windows 防火墙规则是否正常工作
- 验证 `AI Shell.exe` 进程名和安装路径（`$env:LOCALAPPDATA\AI Shell`）是否与 NSIS `productName` 一致

---

## 三、修改文件清单汇总

| # | 文件 | 修改类型 | 状态 |
|---|------|---------|------|
| 1 | `builder/cli.mjs` | 路径函数 + execSync + 默认 worktree 路径 + npm_execpath | ✅ 已完成 |
| 2 | `builder/payload/closure.mjs` | 路径函数 + execSync + npm-cli.js + prepack 删除 | ✅ 已完成 |
| 3 | `builder/dset/apply.sh` | 幂等检测改用 git diff --name-only | ✅ 已完成 |
| 4 | `builder/dset/preinstall-entry.patch` | pathToFileURL 转换 | ✅ 已完成 |
| 5 | `builder/preinstall/aishell-preinstall.mjs` | symlink→copy + process.execPath + dirnameOf | ✅ 已完成 |
| 6 | `builder/dset/windows-pnpm-js-entry.patch` | 新建 D7 补丁 | ⬜ 待实现 |
| 7 | `builder/dset/MANIFEST.md` | D 计数 6→7，新增 D7 条目 | ⬜ 待实现 |
| 8 | `builder/dset/apply.sh` | 补丁列表加入 windows-pnpm-js-entry | ⬜ 待实现（依赖 #6） |
| 9 | `builder/cli.mjs` 或 `closure.mjs` | payload/out 预装器同步保障 | ⬜ 待实现 |
| 10 | `builder/verify/verify-win.ps1` | 实测验证脚本 | ⬜ 待实现 |
| 11 | 系统环境 | 用户 PATH 添加 Git bash 目录 | ✅ 已完成 |
| 12 | 下载缓存 | Node/Python/wheels 预取到 .desktop-build/downloads/ | ✅ 已完成（每次新 worktree 需重新预取或复制） |

---

## 四、优先级建议

1. **P0 — D7 补丁**（#6, #7, #8）：不做的话每次新 worktree 都要手动改 `package-target.ts`，严重影响可重复性
2. **P1 — payload/out 同步保障**（#9）：不做的话修改预装器后可能用了旧版本，调试困难
3. **P2 — 验证脚本实测**（#10）：构建已能成功，验证脚本用于质量保障，可延后
