# BUILD-WIN.md — Windows (win-x64) 构建唯一入口

> 2026-10-22 合并而成：本文吸收了 `builder/BUILD-ENV.md`（现名 `builder/BUILD-LINUX.md`）的 Windows 段与
> `docs/windows-build-troubleshooting.md` 全文（两份原文件已删除，git 历史可查），
> 并新增"改动→构建路径"章节与 2026-10-22 首次发版（0.0.1-alpha.38）的实战教训。
> 查表型文档：按需跳转，不必通读。
>
> 90% 的场景只需要一条命令（§1）。

## 0. 改码前后（每个会话的第一分钟）

- **改码前**：读 `docs/spec/` 下相关规范（`dset-patch-law`、`base-upgrade-law`、
  `release-pipeline`——AGENTS.md 索引的 git 跟踪正本）。改码的游戏规则在那里；
  本文只管构建与发版。
- **改完**：类型检查 + 相关测试（vitest，分钟级）过了才算交付。验证分两层——
  改**产品代码**跑单测/类型检查；改**构建体系**才跑全链（release-win.ps1，
  ~21 分钟）。别用错层：单测红的改动构建也会绿（构建只验证打包，不验证逻辑）。
- **发版开放给任何会话**：谁修谁发，`/release` 一条命令走到底。安全闸是
  流程门——check 11 项、publish 三方 sha、latest 必须手测后由你亲口说
  "传latest"。半成品上不了公网靠这些，不靠角色隔离。

---

## 1. 一行命令（大多数场景）

```powershell
powershell -ExecutionPolicy Bypass -File builder\release\release-win.ps1 all <VERSION> -Tag -Yes
```

= check（11 项预检）→ build → battery → publish 串联，红一步停全链。
check 内置本机所有已知坑的拦截（msys tar、pnpm.exe、xlsx CDN、VS 工具链、
团队线同步、tag 存在性）。**check 红了先修 check，别急着 build。**

单独跑某段：`check` / `build` / `battery` / `publish`，同脚本同参数形态。

---

## 2. 四仓地图（谁在哪、改谁）

| 仓库 | 路径（本机布局） | 角色 | 你会改它吗 |
|---|---|---|---|
| dist repo | `<root>\aishell-dsh-desktop`（分支 twb） | 发版法典、D-set patch、builder 脚本、产物输出 | 常改：patch、builder/、法典 |
| base repo | `<root>\deepseek-harness` | 官方上游 clone，钉 `dsh-v0.2.1-rc.2` tag | 不改，只 fetch |
| **base worktree** | `<root>\aishell-base-worktree` | base repo 的 worktree + D-set 补丁 = 构建的源 | 试探性修在这里（见 §3 警告） |
| plugins repo | `<root>\aishell-dsh-plugins` | 团队插件包（合并权威 team/main） | 版本线动了才动（重钉） |

**worktree 是易失的**：`apply.sh` 重建会抹掉里面的一切手工改动。任何要
持久的修改必须进 `builder/dset/*.patch`（在 dist repo），否则下次重建即丢
（2026-10-22 的 5 处 worktree 修复就处于这个未持久状态，见 §8）。

---

## 3. 改动 → 构建路径

| 你改了什么 | 构建命令 | 说明 |
|---|---|---|
| 版本号而已（其他没动） | `node builder/cli.mjs --dist <V> --target win-x64 --resume-post` | ~3 分钟快道，跳官方链只重注入层。**operator 断言 asar 内容没变** |
| `builder/*.mjs`（cli/closure 等） | 直接重跑 `release-win.ps1 build`（或 cli.mjs） | builder 脚本即读即用 |
| worktree 源码（试探修） | 同上重跑 build | 全缓存命中 ~15-20 分钟。**改动在 worktree，不持久** |
| `builder/dset/*.patch` | 先重建 worktree（见下）再 build | apply.sh 幂等，但见 §7 D14 陷阱 |
| payload pins（`builder/payload/in/`） | 重跑 build（closure 自动检测 pin 漂移重生成） | 按 PAYLOAD-IN.md 重钉后走这里 |

**重建 worktree**（patch 改动后）：

```bash
# 保缓存重建（重要——缓存丢了要重新 prefetch）
WT=<root>/aishell-base-worktree
mv $WT/apps/desktop/.desktop-build/downloads /tmp/win-downloads-cache
rm -rf $WT
bash builder/dset/apply.sh <root>/deepseek-harness --keep $WT
mkdir -p $WT/apps/desktop/.desktop-build
mv /tmp/win-downloads-cache $WT/apps/desktop/.desktop-build/downloads
# 验证 D14 win32 hunk（期望 >= 8）
grep -c "updateTasks('inspect')\|updateTasks('lock')\|backend.stop\|aishell.cmd" $WT/apps/desktop/src/main.ts
```

---

## 4. 环境准备（新机器一次性）

**工具**：Git for Windows（含 bash）、Node 24、pnpm、KooCLI（hcloud，凭据
`hcloud obs ls obs://aishell/pkg/` 必须能列）、VS Build Tools 2022（**勾
"使用 C++ 的桌面开发"** workload——编译 NSIS 的 window-frame.dll 需要；
装 D 盘可以，vswhere 会找到）。git 全局：`core.autocrlf false`、
`core.longpaths true`。

**pnpm 镜像**：`pnpm config set registry https://registry.npmmirror.com`
（cli.mjs 也内置了 npm registry 变量，这个是给交互式 pnpm 用的）。

**runtime 资产 prefetch**（6 件，内容寻址缓存，跨版本复用）：
`release-win.ps1 check` 第 4 项会报缺哪些。手动做法——从 lock.json 取 sha
（**永远现取，不硬抄**）：

```bash
node -e 'const fs=require("fs"); const l=JSON.parse(fs.readFileSync("<root>/aishell-base-worktree/scripts/primary-runtime/lock.json","utf8")); const t=l.targets["win-x64"]; console.log("node:",t.nodeSha256,"\npython:",t.pythonSha256); t.wheels.forEach(w=>console.log("wheel:",w.sha256,w.url))'
```

下载到 `<root>/aishell-base-worktree/apps/desktop/.desktop-build/downloads/<sha256>`
（文件名就是 sha）：

| 资产 | 镜像（验证可用） | 陷阱 |
|---|---|---|
| Node 24.21.0 | `https://mirrors.huaweicloud.com/nodejs/v24.21.0/node-v24.21.0-win-x64.zip` | 文件名是**完整名**，不是 lock 里的短名 `win-x64.zip` |
| Python 3.12.14 | `https://registry.npmmirror.com/-/binary/python-build-standalone/20260901/cpython-3.12.14%2B20260901-x86_64-pc-windows-msvc-install_only_stripped.tar.gz` | **不要直连 github**（超时截断，sha 不匹配）；URL 的 `+` 编码 `%2B` |
| 4 wheels | `https://repo.huaweicloud.com/repository/pypi/simple/<pkg>/` 探测真实路径 | 路径是 `/packages/<hash-prefix>/<file>`，**不能猜**，从 simple index 探测；pillow 小写包名 |

**Electron zip**：cli.mjs 内置 `ELECTRON_MIRROR=npmmirror`，通常自动。可
预热：用 `@electron/get` 的 `downloadArtifact` 指定 cacheRoot，或让首次
构建自己拉。

**electron-builder 工具链**（NSIS 编译器等，首次打包时下载）：预热到
`%LOCALAPPDATA%\electron-builder\Cache\`：
- `nsis-3.0.4.1/nsis-3.0.4.1.7z`（npmmirror 有同步）
- `winCodeSign-2.6.0/winCodeSign-2.6.0.7z`
- `7zip@1.0.0/7zip-win-x64.tar.gz`（注意目录名是 `7zip@1.0.0`）

**xlsx 本地钉**（2026-10-22 新坑，见 §7）：冷机器的 pnpm install 会死在
`cdn.sheetjs.com`。worktree 的
`packages/client/ui-sidebar-documentpreview/package.json` 的 devDependencies.xlsx
改成 `file:<本地路径>` 并 `pnpm install --lockfile-only` 重钉 lockfile。
check 第 5 项会提示。

---

## 5. 故障速查表

| 症状 | 根因 | 解法 |
|---|---|---|
| `TypeError: fetch failed` at `downloadPrimaryRuntimeAsset` | prepare:runtime 国际源超时 | §4 prefetch 6 资产 |
| `curl: (22) 404` on 华为云 nodejs 镜像 | 文件名要完整名 `node-v24.21.0-win-x64.zip` | §4 表里的正确 URL |
| Python sha 不匹配 | github 直连截断 | 用 npmmirror 镜像，别直连 |
| 华为云 wheels 404 | URL 路径带 hash 前缀 | simple index 探测（§4） |
| `tar: Cannot connect to E: resolve failed` | **msys GNU tar 把 `E:\...` 当远程主机语法**（PATH 里 Git tar 优先） | 代码层已修（closure.mjs/prepare-package-set.ts 强制 System32 bsdtar）；新代码调用 tar 时要么 cd 到旁边用相对名，要么用 System32 全路径 + 正斜杠 |
| `ERR_UNKNOWN_FILE_EXTENSION .exe pnpm.exe` | `npm_execpath` 指向 @pnpm/exe 的原生 exe，node 拿它当 ESM 加载 | 代码层已修（cli.mjs resolvePnpmMjs / worktree package-target.ts 找 `dist/pnpm.mjs`） |
| pnpm install 卡死在 `cdn.sheetjs.com` 超时 | SheetJS 0.20.3 只发自建 CDN，npmmirror 没有 | §4 xlsx 本地钉；或让用户代理下载后给路径 |
| verify-win.ps1 中文乱码 + ParserError | 无 BOM UTF-8 在 GBK 系统 PowerShell 按 ANSI 读 | 文件已加 BOM；新 ps1 一律带 BOM 写 |
| `vswhere ENOENT` / "build host cannot run this packaging sequence" | 没装 VS C++ Build Tools | 装 Build Tools 2022 + C++ workload（§4） |
| `'aishell-base-worktree' is a missing but already registered worktree` | git worktree 注册残留 | `git worktree prune` 后重建 |
| D14 win32 hunk 没进 worktree（grep < 8） | apply.sh forward-check 误判"已应用" | §3 重建 worktree |
| bash 里 `/S` 静默安装弹向导窗口 | **MSYS 路径转换把 `/S` 变 `S:/`**（NSIS 收不到静默开关） | `MSYS2_ARG_CONV_EXCL='*' setup.exe /S`，或写 `//S`；从 PowerShell/cmd 调用无此问题 |

---

## 6. 构建后验证

```bash
# 产物三件套
ls -la builder/out/<V>/    # exe (~281MB) + .sha256 + update.json

# T5 封包验证（更新模块封进 exe）
# 用任意 7za（NSIS 工具链里有）：
<7za> l builder/out/<V>/ai-shell-win-x64-setup.exe | grep aishell-update
# 期望: aishell-update.mjs、update-lib.mjs、aishell-upgrade.mjs、aishell-version

# aishell-version 内容 = <V>（安装后 resources/aishell-version）
```

电池（release-win.ps1 battery）覆盖安装/启动/preinstall/brand/D12 等；
更新场景九腿（U0-U8）当前受 §8 的 /S 问题阻塞，手测为验收。

---

## 7. 2026-10-22 实战教训（首次 win-x64 发版，0.0.1-alpha.38）

当天 5 次红灯全部是"新 Windows 机器首跑"类问题，全部已进 check 预检：

1. **payload store 缺失**：plugins repo 没跑过 `pnpm install` → closure
   找不到 store。新机器先装。
2. **msys tar `E:` 陷阱**（两处）：Git for Windows 的 tar 在 PATH 前面。
3. **pnpm.exe 当 ESM**：这台机器 pnpm 装在 package-manager-store。
4. **xlsx CDN 卡死**：磨了 ~10 分钟才上报用户（教训：网络问题最多试
   1-2 个镜像，立刻上报，用户有代理秒下）。
5. **VS Build Tools 缺失**：装 C++ workload 后通过。

**耗时实测**（全缓存命中）：check ~30 秒 + build **21 分钟**（对照旧文档
的 ~45 分钟——那是冷虚机；缓存热才是常态）。
`--resume-post` 快道 ~3 分钟（仅版本号变更）。

**tag 诚实法（多平台）**：版本若 Linux 侧先发过，tag 已在——
`git ls-remote origin refs/tags/v<V>` 先查，checkout tag 构建，
**不重推**。build 结束脚本自动切回原分支。

---

## 8. 已知问题与结案记录

- ~~**`/S` 静默安装弹窗**~~ **已结案（2026-10-22 晚，插桩定位）**：
  exe 的静默安装**从来就是好的**——三轮守卫全都写对了但从未被触发。
  真凶是调用侧：**Git Bash 的 MSYS 路径转换把 `/S` 变成 `S:/`**（以 `/`
  开头的参数被盘符化），NSIS 收不到静默开关，照常走交互向导。
  - bash 里跑安装器必须 `MSYS2_ARG_CONV_EXCL='*' setup.exe /S`（或写 `//S`）
  - 升级链（node `spawnSync(['/S'])`）与电池（PowerShell `ArgumentList '/S'`）
    不经 bash，**从来不受影响**
  - 验证：插桩 exe 的 probe log（`params=/S` → `init-COMPLETE` → 装好零弹窗）；
    电池 smoke 两连 PASS（install + first launch）
  - 方法教训：**别猜，插桩**——三小时红灯全花在修一个不存在的问题上
- ~~**worktree 5 处修复未持久化**~~ **已解决（同日）**：两处真修复
  （package-target 的 pnpm mjs 候选、prepare-package-set 的 tar cd）已写回
  **D9 rev2**（含 MANIFEST 更新）；lifecycle.nsh 的三处 silent 守卫**未
  持久化**（诊断证明它们防御的场景并不存在，写入 patch 只会固化噪音）；
  xlsx 本地钉保持环境准备项（§4，机器相关路径不进 patch）。

---

## 附录 A. 国内网络 prefetch 脚本（复制即用）

> 背景：官方链的 `prepare:runtime`（`apps/desktop/scripts/prepare-runtime.ts`）
> 下载 Node / Python / wheels 三类资产时**不认 `ELECTRON_MIRROR` / `DSH_DESKTOP_NPM_REGISTRY`
> 镜像变量**，直连 `nodejs.org` / `github.com` / `files.pythonhosted.org`。
> 国内构建机上这几步几乎必超时或截断（Python 截断后 sha 不匹配，报得很
> 隐蔽）。内容寻址缓存绕过它：链按 sha256 校验，文件名就是 sha，放在
> `apps/desktop/.desktop-build/downloads/<sha256>`——从国内镜像下字节相同
> 的副本放进去，链会跳过网络。首次 prefetch 后，后续构建该步骤零网络。

**所有 sha 现取，不硬抄**（版本升级即失效）：lock.json 的 `win-x64` target
在 `nodeVersion 24.21.0 / pythonVersion 3.12.14 / pythonRelease 20260901`
时取出的值见下；lock.json 动了就重跑 §4 开头那段 `node -e` 重新取。

```bash
#!/bin/bash
# win-x64 runtime prefetch — 把 6 个资产下到 prepare:runtime 的内容寻址缓存
# 用法： bash prefetch-win-runtime.sh
DOWNLOADS=/c/Users/WangZhaosen/project/test/aishell-base-worktree/apps/desktop/.desktop-build/downloads
mkdir -p "$DOWNLOADS"

# Node（华为云镜像——文件名用完整名，不是 lock 里的短名 win-x64.zip）
curl -fL --retry 3 -o "$DOWNLOADS/158f7685b44de51f6c0df1d153526cbcd3e1bc739a8dfc607721cef75de9e541" \
  "https://mirrors.huaweicloud.com/nodejs/v24.21.0/node-v24.21.0-win-x64.zip"

# Python（npmmirror 镜像——别直连 github，会截断导致 sha 不匹配；URL 的 + 编码 %2B）
curl -fL --retry 3 --max-time 300 -o "$DOWNLOADS/7c45c9622400d578709a9b2cddbe8124cc21d382409d9f13406d706d28e31b14" \
  "https://registry.npmmirror.com/-/binary/python-build-standalone/20260901/cpython-3.12.14%2B20260901-x86_64-pc-windows-msvc-install_only_stripped.tar.gz"

# 4 wheels（华为云 PyPI——路径 /packages/<hash-prefix>/<file>，不能猜，下表是探测过的）
curl -fL --retry 3 -o "$DOWNLOADS/86945f2ee6d10cdfd67bcb4069c1662dd711f7e2a4343db5cecec06b87cf31aa" \
  "https://repo.huaweicloud.com/repository/pypi/packages/2d/57/8aeaf160312f7f489dea47ab61e430b5cb051f59a98ae68b7133ce8fa06a/numpy-2.3.5-cp312-cp312-win_amd64.whl"
curl -fL --retry 3 -o "$DOWNLOADS/536232a5fe26dd989bd633e7a0c450705fdc86a207fec7254a55e9a22950fe43" \
  "https://repo.huaweicloud.com/repository/pypi/packages/75/08/67cc404b3a966b6df27b38370ddd96b3b023030b572283d035181854aac5/pandas-3.0.1-cp312-cp312-win_amd64.whl"
curl -fL --retry 3 -o "$DOWNLOADS/a2b55dd6b2a4c4b7d87ffa56bdb33fdc5fdb9a462173861a7bc097f17d91cb09" \
  "https://repo.huaweicloud.com/repository/pypi/packages/45/89/da2f7971a317f83d807fdd4065c0af40208e59e692cc43d315a71a0e96d1/pillow-12.3.0-cp312-cp312-win_amd64.whl"
curl -fL --retry 3 -o "$DOWNLOADS/3e9a00d1c2c30936f7add097c41afc5da6556c580909104aafd382cac92a855c" \
  "https://repo.huaweicloud.com/repository/pypi/packages/3a/5b/6ed903e4e6278a020c8a6f0dbbe78030d041840a6b4a64ea441a1e414077/lxml-6.1.3-cp312-cp312-win_amd64.whl"

# 验证全部 6 个 sha（任一不匹配说明下载截断或版本对不上）
echo "=== sha 验证 ==="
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

**加速**：6 个资产串行 ~2 分钟；改并行（每个 curl 后台 `&` + 末尾 `wait`）
可压到 ~30 秒。

**Python 兜底源**（npmmirror 不可用时，均验证过 200）：
- `https://gh-proxy.com/https://github.com/astral-sh/python-build-standalone/releases/download/20260901/cpython-3.12.14+20260901-x86_64-pc-windows-msvc-install_only_stripped.tar.gz`
- `https://ghproxy.net/https://github.com/...`（同上格式）

**wheels 路径探测法**（lock.json 升级后用此重找路径，pillow 包名小写）：
```bash
curl -sS "https://repo.huaweicloud.com/repository/pypi/simple/numpy/" | grep -oiE 'href="[^"]*2.3.5-cp312[^"]*win_amd64[^"]*"'
```

---

## 附录 B. 常见下载地址速查（国内镜像）

| 资产 | 官方源（国内慢/超时） | 国内镜像（验证可用） | 备注 |
|---|---|---|---|
| Node 运行时 | `nodejs.org/dist/v24.21.0/node-v24.21.0-win-x64.zip` | `mirrors.huaweicloud.com/nodejs/v24.21.0/node-v24.21.0-win-x64.zip` | 文件名是完整名，非短名 `win-x64.zip` |
| Python 运行时 | `github.com/astral-sh/python-build-standalone/releases/...` | `registry.npmmirror.com/-/binary/python-build-standalone/20260901/...` | 别直连 github（截断→sha 不匹配）；`+` 编码 `%2B` |
| Python wheels | `files.pythonhosted.org/packages/...` | `repo.huaweicloud.com/repository/pypi/packages/<hash-prefix>/<file>` | 路径带 hash 前缀，simple index 探测；pillow 小写 |
| Electron zip | `github.com/electron/electron/releases/...` | cli.mjs 已内置 `ELECTRON_MIRROR=npmmirror`，自动 | 可用 `@electron/get` 的 `downloadArtifact` 预热 |
| electron-builder 工具链 | github releases（NSIS/winCodeSign/7zip） | npmmirror 有同步 | 预热到 `%LOCALAPPDATA%\electron-builder\Cache\`（§4） |
| npm 依赖 | `registry.npmjs.org` | `registry.npmmirror.com` | cli.mjs 已内置 `DSH_DESKTOP_NPM_REGISTRY`；交互 pnpm 见 §4 |
| SheetJS xlsx | `cdn.sheetjs.com`（npmmirror **无**同步） | 无——改 `file:` 本地钉（§4） | 网络问题最多试 1-2 镜像即上报，用户有代理秒下 |

> 一句话：Node/Python/wheels 走附录 A 脚本预热进内容寻址缓存；Electron/pnpm
> 走已内置镜像变量；xlsx 是唯一无国内镜像的，走本地钉。三类全就绪后构建零
> 国际网络依赖。

