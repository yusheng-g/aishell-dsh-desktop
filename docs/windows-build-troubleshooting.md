# Windows 构建排障与加速指南

> 2026-10-20 · 本文记录 win-x64 构建在 China 网络上遇到的实际问题、解法、以及加速手段。
> 适用于 `node builder/cli.mjs --dist <V> --target win-x64` 全链构建。

---

## 0. 快速排障速查

| 症状 | 根因 | 解法 |
|---|---|---|
| `TypeError: fetch failed` at `downloadPrimaryRuntimeAsset` | `prepare:runtime` 下载 Node/Python/wheels 超时 | [§1 prefetch 6 个资产到缓存](#1-prepareruntime-下载失败prefetch-方案) |
| `curl: (22) 404` on `mirrors.huaweicloud.com/nodejs/v24.21.0/win-x64.zip` | Node 镜像文件名是完整名 `node-v24.21.0-win-x64.zip`，不是短名 `win-x64.zip` | 用 [§1.1 的正确 URL](#11-node-运行时) |
| Python sha 不匹配（got `5734b2b9...` expected `7c45c962...`） | github 直连下载不完整（超时截断） | 用 [§1.2 的阿里镜像](#12-python-运行时)，不要直连 github |
| 华为云 PyPI wheels 404 | URL 路径结构不是 `/packages/<name>/<ver>/` | 用 [§1.3 的 simple index 探测法](#13-四个-wheels) |
| `'aishell-base-worktree' is a missing but already registered worktree` | git worktree 注册残留（目录删了但注册还在） | `git worktree prune` 后重建 |
| D14 win32 hunk 没进 worktree（grep 只有 1-3 个 match） | apply.sh 的 forward-check 把改后的 D14 误判为"已应用"跳过 | [§2 重建 worktree](#2-worktree-更新d14-改动后必须重建) |

---

## 1. `prepare:runtime` 下载失败：prefetch 方案

### 根因

官方链的 `prepare:runtime` 步骤（`apps/desktop/scripts/prepare-runtime.ts`）下载三类资产，**不认 Electron/pnpm 镜像变量**，直接从国际源拉取：

| 资产 | 官方源 | China 网络表现 |
|---|---|---|
| Node 运行时 | `nodejs.org/dist/v24.21.0/node-v24.21.0-win-x64.zip` | 直连慢/超时 |
| Python 运行时 | `github.com/astral-sh/python-build-standalone/releases/...` | 直连超时/截断 |
| Python wheels (4个) | `files.pythonhosted.org/packages/...` | 直连慢 |

链用 sha256 内容寻址校验——文件名就是 sha256，放在 `apps/desktop/.desktop-build/downloads/<sha256>`。所以可以从镜像下载字节相同的副本，链会跳过网络。

### 前置：从 lock.json 取 sha

```bash
node -e 'const fs=require("fs"); const l=JSON.parse(fs.readFileSync("C:/Users/WangZhaosen/project/test/aishell-base-worktree/scripts/primary-runtime/lock.json","utf8")); const t=l.targets["win-x64"]; console.log("node:",t.nodeSha256); console.log("python:",t.pythonSha256); t.wheels.forEach(w=>console.log("wheel:",w.sha256.slice(0,12),w.url))'
```

### 1.1 Node 运行时

**华为云镜像**（验证可用，sha 匹配）：

```bash
DOWNLOADS=/c/Users/WangZhaosen/project/test/aishell-base-worktree/apps/desktop/.desktop-build/downloads
mkdir -p "$DOWNLOADS"
curl -fL --retry 3 -o "$DOWNLOADS/158f7685b44de51f6c0df1d153526cbcd3e1bc739a8dfc607721cef75de9e541" \
  "https://mirrors.huaweicloud.com/nodejs/v24.21.0/node-v24.21.0-win-x64.zip"
```

**陷阱**：华为云镜像的文件名是完整名 `node-v24.21.0-win-x64.zip`（带 `node-v` 前缀 + 版本号），不是 lock.json 里的 `nodeArchive` 短名 `win-x64.zip`。官方链构造 URL 时拼成完整名（prepare.ts:92），所以镜像也要用完整名。

### 1.2 Python 运行时

**阿里镜像 npmmirror.com**（验证可用，sha 匹配）：

```bash
curl -fL --retry 3 --max-time 300 -o "$DOWNLOADS/7c45c9622400d578709a9b2cddbe8124cc21d382409d9f13406d706d28e31b14" \
  "https://registry.npmmirror.com/-/binary/python-build-standalone/20260901/cpython-3.12.14+20260901-x86_64-pc-windows-msvc-install_only_stripped.tar.gz"
```

**陷阱**：
- 文件名带 `+20260901` 版本戳：`cpython-3.12.14+20260901-x86_64-pc-windows-msvc-install_only_stripped.tar.gz`（prepare.ts:110 构造）
- URL 里的 `+` 要 URL-encode 成 `%2B`（curl 会自动处理，但手写时注意）
- **不要直连 github**——China 网络上会超时截断，文件不完整 sha 不匹配
- BUILD-ENV.md 说"Python 无 CN 镜像"已过时——npmmirror 现在有同步

**备选源**（都验证可用，200）：
- `https://gh-proxy.com/https://github.com/astral-sh/python-build-standalone/releases/download/20260901/cpython-3.12.14+20260901-x86_64-pc-windows-msvc-install_only_stripped.tar.gz`
- `https://ghproxy.net/https://github.com/...`（同上格式）

### 1.3 四个 wheels

**华为云 PyPI 镜像**（验证可用，sha 与 lock.json 完全一致——华为云是 pythonhosted 的同步副本）：

```bash
# numpy 2.3.5
curl -fL --retry 3 -o "$DOWNLOADS/86945f2ee6d10cdfd67bcb4069c1662dd711f7e2a4343db5cecec06b87cf31aa" \
  "https://repo.huaweicloud.com/repository/pypi/packages/2d/57/8aeaf160312f7f489dea47ab61e430b5cb051f59a98ae68b7133ce8fa06a/numpy-2.3.5-cp312-cp312-win_amd64.whl"

# pandas 3.0.1
curl -fL --retry 3 -o "$DOWNLOADS/536232a5fe26dd989bd633e7a0c450705fdc86a207fec7254a55e9a22950fe43" \
  "https://repo.huaweicloud.com/repository/pypi/packages/75/08/67cc404b3a966b6df27b38370ddd96b3b023030b572283d035181854aac5/pandas-3.0.1-cp312-cp312-win_amd64.whl"

# pillow 12.3.0（文件名小写 pillow，包名 PyPI index 是 Pillow）
curl -fL --retry 3 -o "$DOWNLOADS/a2b55dd6b2a4c4b7d87ffa56bdb33fdc5fdb9a462173861a7bc097f17d91cb09" \
  "https://repo.huaweicloud.com/repository/pypi/packages/45/89/da2f7971a317f83d807fdd4065c0af40208e59e692cc43d315a71a0e96d1/pillow-12.3.0-cp312-cp312-win_amd64.whl"

# lxml 6.1.3
curl -fL --retry 3 -o "$DOWNLOADS/3e9a00d1c2c30936f7add097c41afc5da6556c580909104aafd382cac92a855c" \
  "https://repo.huaweicloud.com/repository/pypi/packages/3a/5b/6ed903e4e6278a020c8a6f0dbbe78030d041840a6b4a64ea441a1e414077/lxml-6.1.3-cp312-cp312-win_amd64.whl"
```

**陷阱**：
- 华为云 PyPI 的 URL 路径不是 `/packages/<name>/<ver>/<file>`，而是 `/packages/<hash-prefix>/<file>`（与 pythonhosted.org 同构）。不能猜路径，要从 simple index 探测：
  ```bash
  curl -sS "https://repo.huaweicloud.com/repository/pypi/simple/numpy/" | grep -oiE 'href="[^"]*2.3.5-cp312[^"]*win_amd64[^"]*"'
  ```
- pillow 文件名是小写 `pillow-12.3.0-...`，但 PyPI 包名是 `Pillow`（大写 P），simple index 路径用小写 `pillow`
- 华为云镜像可能滞后（较新版本未同步）。2.3.5/3.0.1/12.3.0/6.1.3 这组已验证可用

### 1.4 一键 prefetch 脚本（复制即用）

```bash
#!/bin/bash
# win-x64 runtime prefetch — 把 6 个资产下到 prepare:runtime 的内容寻址缓存
# 用法：bash prefetch-win-runtime.sh
DOWNLOADS=/c/Users/WangZhaosen/project/test/aishell-base-worktree/apps/desktop/.desktop-build/downloads
mkdir -p "$DOWNLOADS"

# Node（华为云）
curl -fL --retry 3 -o "$DOWNLOADS/158f7685b44de51f6c0df1d153526cbcd3e1bc739a8dfc607721cef75de9e541" \
  "https://mirrors.huaweicloud.com/nodejs/v24.21.0/node-v24.21.0-win-x64.zip"

# Python（阿里镜像）
curl -fL --retry 3 --max-time 300 -o "$DOWNLOADS/7c45c9622400d578709a9b2cddbe8124cc21d382409d9f13406d706d28e31b14" \
  "https://registry.npmmirror.com/-/binary/python-build-standalone/20260901/cpython-3.12.14+20260901-x86_64-pc-windows-msvc-install_only_stripped.tar.gz"

# 4 wheels（华为云 PyPI）
curl -fL --retry 3 -o "$DOWNLOADS/86945f2ee6d10cdfd67bcb4069c1662dd711f7e2a4343db5cecec06b87cf31aa" \
  "https://repo.huaweicloud.com/repository/pypi/packages/2d/57/8aeaf160312f7f489dea47ab61e430b5cb051f59a98ae68b7133ce8fa06a/numpy-2.3.5-cp312-cp312-win_amd64.whl"
curl -fL --retry 3 -o "$DOWNLOADS/536232a5fe26dd989bd633e7a0c450705fdc86a207fec7254a55e9a22950fe43" \
  "https://repo.huaweicloud.com/repository/pypi/packages/75/08/67cc404b3a966b6df27b38370ddd96b3b023030b572283d035181854aac5/pandas-3.0.1-cp312-cp312-win_amd64.whl"
curl -fL --retry 3 -o "$DOWNLOADS/a2b55dd6b2a4c4b7d87ffa56bdb33fdc5fdb9a462173861a7bc097f17d91cb09" \
  "https://repo.huaweicloud.com/repository/pypi/packages/45/89/da2f7971a317f83d807fdd4065c0af40208e59e692cc43d315a71a0e96d1/pillow-12.3.0-cp312-cp312-win_amd64.whl"
curl -fL --retry 3 -o "$DOWNLOADS/3e9a00d1c2c30936f7add097c41afc5da6556c580909104aafd382cac92a855c" \
  "https://repo.huaweicloud.com/repository/pypi/packages/3a/5b/6ed903e4e6278a020c8a6f0dbbe78030d041840a6b4a64ea441a1e414077/lxml-6.1.3-cp312-cp312-win_amd64.whl"

# 验证全部 6 个 sha
echo "=== 验证 ==="
OK=0; FAIL=0
for sha in 158f7685b44de51f6c0df1d153526cbcd3e1bc739a8dfc607721cef75de9e541 \
           7c45c9622400d578709a9b2cddbe8124cc21d382409d9f13406d706d28e31b14 \
           86945f2ee6d10cdfd67bcb4069c1662dd711f7e2a4343db5cecec06b87cf31aa \
           536232a5fe26dd989bd633e7a0c450705fdc86a207fec7254a55e9a22950fe43 \
           a2b55dd6b2a4c4b7d87ffa56bdb33fdc5fdb9a462173861a7bc097f17d91cb09 \
           3e9a00d1c2c30936f7add097c41afc5da6556c580909104aafd382cac92a855c; do
  actual=$(sha256sum "$DOWNLOADS/$sha" 2>/dev/null | cut -d' ' -f1)
  if [ "$actual" = "$sha" ]; then echo "OK   ${sha:0:12}..."; OK=$((OK+1))
  else echo "FAIL ${sha:0:12}... (got ${actual:-missing})"; FAIL=$((FAIL+1)); fi
done
echo "结果: $OK OK, $FAIL FAIL"
[ "$FAIL" = 0 ] && echo "✅ 缓存就绪，可以构建" || echo "❌ 有失败项，见上文"
```

**注意**：上面的 sha256 值是 lock.json `win-x64` target 在 `nodeVersion 24.21.0 / pythonVersion 3.12.14 / pythonRelease 20260901` 时的值。如果 lock.json 升级了版本，要重新从 lock.json 取新 sha——不要硬抄这里的值。验证方法：
```bash
node -e 'const fs=require("fs"); const l=JSON.parse(fs.readFileSync("C:/Users/WangZhaosen/project/test/aishell-base-worktree/scripts/primary-runtime/lock.json","utf8")); const t=l.targets["win-x64"]; console.log("node:",t.nodeSha256,"\npython:",t.pythonSha256); t.wheels.forEach(w=>console.log("wheel:",w.sha256))'
```

---

## 2. worktree 更新（D14 改动后必须重建）

### 问题

改了 `builder/dset/first-party-update-menu.patch` 后，`apply.sh` 的 forward-check 可能把改后的 D14 误判为"已应用"跳过——因为新 D14 的前几个 hunk（locale、About box）和旧 D14 重叠，forward-check 成功被当成"未应用"应该重新应用，但实际跳过了。

**症状**：apply 后 `grep -c "updateTasks('inspect')\|aishell.cmd" main.ts` 只有 1-3 个 match（期望 8）。

### 解法：重建 worktree

```bash
cd /c/Users/WangZhaosen/project/test/aishell-dsh-desktop
git -C /c/Users/WangZhaosen/project/test/deepseek-harness worktree prune
rm -rf /c/Users/WangZhaosen/project/test/aishell-base-worktree
bash builder/dset/apply.sh /c/Users/WangZhaosen/project/test/deepseek-harness --keep /c/Users/WangZhaosen/project/test/aishell-base-worktree

# 验证 D14 win32 hunk 进去了（期望 8）
grep -c "updateTasks('inspect')\|updateTasks('lock')\|backend.stop\|aishell.cmd" /c/Users/WangZhaosen/project/test/aishell-base-worktree/apps/desktop/src/main.ts
```

**陷阱**：重建 worktree 会删除 `.desktop-build/downloads/` 缓存。重建后要重新 prefetch（§1）。如果只想更新 D14 不丢缓存，可以先移出缓存目录：
```bash
mv /c/Users/WangZhaosen/project/test/aishell-base-worktree/apps/desktop/.desktop-build/downloads /tmp/win-downloads-cache
rm -rf /c/Users/WangZhaosen/project/test/aishell-base-worktree
bash builder/dset/apply.sh ...  # 重建
mkdir -p /c/Users/WangZhaosen/project/test/aishell-base-worktree/apps/desktop/.desktop-build
mv /tmp/win-downloads-cache /c/Users/WangZhaosen/project/test/aishell-base-worktree/apps/desktop/.desktop-build/downloads
```

---

## 3. 构建加速手段

### 3.1 缓存复用（最重要）

`.desktop-build/downloads/` 的内容寻址缓存跨版本复用——只要 lock.json 的 sha 不变，不同 `--dist` 版本构建共享同一份缓存。**首次 prefetch 后，后续构建零网络下载**（prepare:runtime 步骤）。

**操作**：不要随便删 worktree。如果必须重建，先移出 `downloads/` 缓存（§2）。

### 3.2 `--resume-post` 快道（~3 分钟，仅版本号变更）

当**只改了版本号**（asar 编译内容未变）时，用 `--resume-post` 跳过官方链，只重跑注入层：

```bash
node builder/cli.mjs --dist 0.0.1-alpha.33 --target win-x64 --resume-post
```

**前提**：worktree 的官方链产物（`win-unpacked/` + `.exe`）还在，且 asar 编译内容自上次 full build 以来未变。改了 D-set patch、改了 builder/ 代码、改了 payload → **不能用** --resume-post，必须 full chain。

### 3.3 Electron 镜像（已内置）

cli.mjs 已内置 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`，Electron zip 下载不走国际源。如果 Electron 下载仍失败，检查 `ELECTRON_MIRROR` 环境变量是否被覆盖。

### 3.4 pnpm 镜像（已内置）

cli.mjs 已内置 `DSH_DESKTOP_NPM_REGISTRY=https://registry.npmmirror.com` 和 `COREPACK_NPM_REGISTRY`。pnpm install 走国内镜像。

### 3.5 并行 prefetch

6 个资产可以并行下载（`&` 后台 + `wait`）：

```bash
curl ... &  curl ... &  curl ... &  curl ... &  curl ... &  curl ... &
wait
```

串行下载 ~2 分钟，并行 ~30 秒。

---

## 4. 构建后验证

```bash
# 1. 产物存在 + sha sidecar
ls -la builder/out/<V>/
# 期望: ai-shell-win-x64-setup.exe (~280MB) + .sha256 + update.json

# 2. T5 封包验证（三个更新文件封进 exe）
"C:/Program Files/7-Zip/7z.exe" l builder/out/<V>/ai-shell-win-x64-setup.exe | grep aishell-update
# 期望: aishell-update.mjs、update-lib.mjs、aishell-upgrade.mjs

# 3. aishell-version 印了 dist 版本（需安装后检查 resources/aishell-version）
```

---

## 5. 已知耗时分解（full chain）

| 步骤 | 耗时 | 可加速 |
|---|---|---|
| dset apply | ~1 分钟 | 否（本地操作） |
| payload | ~30 秒（reuse）/ ~5 分钟（regenerate） | 缓存 reuse |
| dotenv + pre-chain inject | ~5 秒 | 否 |
| **official chain（pnpm install + package:win:x64）** | **~40 分钟** | pnpm 镜像（已内置） |
| └ prepare:runtime | ~5 秒（缓存命中）/ 超时失败（缓存缺失） | **§1 prefetch** |
| └ pnpm install | ~5 分钟 | pnpm 镜像（已内置） |
| └ electron-builder package | ~30 分钟（NSIS 编译 + 签名 + 打包） | 否 |
| post-build inject | ~10 秒（sealed target 跳过） | 否 |
| rename + feed | ~5 秒 | 否 |

**首次构建**（含 prefetch）：~50 分钟
**后续构建**（缓存命中）：~45 分钟
**--resume-post**（仅版本号）：~3 分钟

---

## 6. 版本号约定

`--dist` 版本号不影响功能，只决定产物目录名 + feed 的 version 字段。建议：
- 用与 OBS 上已有版本递增的 semver（如 OBS 上是 alpha.11，下一个用 alpha.12）
- 升级验证需要前版产物（U0 腿），所以 `--dist` 版本要比 `builder/out/` 里的前版高
