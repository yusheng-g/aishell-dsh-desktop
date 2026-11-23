# AI Shell macOS 构建指南

> 读者:准备在 Mac 真机上搭建 AI Shell 构建环境、出 `mac-arm64` / `mac-x64`
> 包的同事。
> 状态:**首建已回填(2026-10-20)**——Intel Mac(mac-x64 线)真机当日完成
> 三次构建(0.0.0-test 首建 / 0.0.1-alpha.32 插件 0.0.5 线 / alpha.32
> D15-rev12 About 修复重切),全部"待实测"条目已按实测回填;arm64 线仍无
> 实机,其"待实测"标记保持。与
> [arm64-build-guide.md](arm64-build-guide.md)(三次实战的复盘)同标准。
> 姊妹文档:[builder/BUILD-LINUX.md](../builder/BUILD-LINUX.md)(镜像预取总论)、
> [docs/release-runbook.md](release-runbook.md)(发版入口)、
> [docs/windows-build-design.md](windows-build-design.md)(Windows 线)。
>
> 原则:同 x64/arm64——**驱动官方链,不改链**;所有官方源码偏差固化在
> D-set 补丁(`builder/dset/MANIFEST.md`),不在 worktree 里留裸改动。

## 0. 为什么必须 Mac 真机(不交叉、不虚拟)

三层证据(底座 rc.2):

1. **官方链硬守卫**:`apps/desktop/scripts/package-target.ts:197-204`——
   darwin 目标要求 `hostPlatform === 'darwin'`;`mac-arm64` 进一步要求
   Apple Silicon 宿主;`mac-x64` 要求 Intel Mac 或带 Rosetta 的 Apple
   Silicon。这不是网络或镜像问题,是直接 `throw`;
2. **官方链打包中途执行目标架构二进制**:
   `scripts/primary-runtime/prepare.ts:267-268` 下载完目标 Node 后直接
   运行取版本号、跑 `pnpm --version`——Linux 机器执行不了 darwin 二进制
   (与 arm64 指南 §0 同一条规律);
3. **官方自己的矩阵**:官方 CI 的 mac 打包工作流跑在
   `[self-hosted, macOS, ARM64]` 原生跑机上
   (`.github/workflows/macos-package.yml:54`)——"每个平台一台原生机"。

mac-x64 特例:官方允许 Apple Silicon + Rosetta 出 x64 包
(package-target.ts:203-204 原文),但优先找 Intel Mac——Rosetta 路径本仓
无实测,待首机验证。

虚拟机:官方守卫只查 `process.platform`,技术上 macOS 虚拟机可骗过守卫;
但 Electron/GPU、签名工具链(hdiutil、codesign)在虚拟机的行为不可靠,
且本仓验证纪律是原生 UI 行为以真机为准(见 memory
gui-diagnosis-needs-real-machine)。结论:用真机。

> **D18 更新(2026-10-20,同日晚)**:mac-arm64 线以 D-set 补丁
> `mac-cross-build.patch` 打开了 **Intel Mac → arm64 dmg 的交叉构建**
> (env 门 `AISHELL_CROSS_MAC_ARM64=1`,cli.mjs 对 darwin-x64 宿主的
> mac-arm64 目标自动设置;默认仍 fail-closed)。§0 的三条证据各有了
> 对症解法(§6.1 arm64 实录),但代价不变:**产物离机前零执行验证**,
> Apple Silicon 真机验收是每次交叉构建的发布前置条件(MANIFEST D18 行
> 为证)。mac-x64 与 arm64 之外的平台(Windows、Linux)守卫原样。

## 1. 与 arm64 开工条件的关键差别(必读)

arm64 开工时 D1 已把 linux-arm64 接进官方链,剩下的全是环境活。
**mac 正相反**:官方链原生支持 mac(当年 Linux 才是"新增支持"的那个),
但 dist 仓这侧是空白——开工前先有一段**构建器适配代码**要写,不是纯
环境搭建。这正是 Windows 线走过的形态(先设计文档、后适配,见
windows-build-design.md §0 的同款对比表)。

### 1.1 官方侧现成的(不用做)

| 项 | 证据 |
|---|---|
| mac 目标定义全套 | package-target.ts `TARGETS` 表:`mac-arm64` / `mac-x64`(builderPlatform `--mac`) |
| 官方脚本 | apps/desktop/package.json:`package:mac:arm64` / `:arm64:unsigned` / `:arm64:dir`(x64 同构) |
| dmg 配置 | scripts/electron-builder-config.mjs `mac:` 段:category、CFBundleLocalizations、entitlements;**unsigned 时 `identity: '-'`(ad-hoc 签名)+ `notarize: false` + target `['dmg']`** |
| 环境模板 | `.env.macos.example`(签名/公证全套配置面:CSC_LINK、APPLE_* 三选一策略) |
| lock 资产 | scripts/primary-runtime/lock.json `targets['mac-arm64']` / `['mac-x64']` 全套钉值(node/python/wheels) |
| 本地 unsigned 通道 | `localMacOSPackageEnvironment()`(scripts/desktop-package-environment.mjs:28)——官方给本地 mac 测试构建留的路 |

### 1.2 dist 仓空白的(适配清单;#1-#4 已完成 2026-10-20,#5/#6 独立任务)

| # | 缺口 | 位置 | 状态 |
|---|---|---|---|
| 1 | **D1 自己竖的 unsigned-mac 禁令(三道)** | linux-support.patch(electron-builder-config 守卫 / package-target `--unsigned` 白名单 / smoke 守卫) | **已完成**——三道守卫全部放宽放行 darwin unsigned;同补丁顺带修了 smoke mac 路径的 `'DeepSeek Harness.app'` → `'AI Shell.app'`(W3 一带,smoke 18-23 行) |
| 2 | **unsigned mac 的 appId 是官方 ID** | desktop-package-environment.mjs `localMacOSPackageEnvironment` 硬编码 `com.deepseek.harness` | **已完成**——常量改 `com.huaweicloud.aishell`(折在 D1 同文件 hunk);.env.macos 仍由 cli.mjs 写入(签名线将来消费) |
| 3 | cli.mjs 不认 mac 目标 | cli.mjs SUPPORTED / CHAIN_FOR_TARGET / findUnpackedApp / renameArtifact / writeFeed | **已完成**——SUPPORTED 加 mac 两值;CHAIN 走 `package:mac:<arch> -- --unsigned`(dmg);`findMacArtifacts`(目录发现式,不拼版本号)定位 unsigned-artifacts 下 dmg + `AI Shell.app`;renameArtifact 落位 `ai-shell-mac-<arch>.dmg` + sidecar;writeFeed 加两行;预链注入门放宽为 `isSealedTarget`(win + mac);injectBrandAssets 对 mac 加 icon-macos.png 源级替换;swapIcons/swapAsarBrand 对 mac 排除(签名墙) |
| 4 | release.sh target 校验 | release.sh usage / target 校验 / artifact_name | **已完成**——三处加 mac;`print_mac_manual`(对标 arm64 提示块);battery 对 mac exit 1(无 mac 电池);check 第 7 项 mac WARN;publish 走现有 OBS 三件套流程 |
| 5 | verify.sh 是 Linux 专属 | verify.sh 头部契约即 linux-unpacked 目录;xvfb、pgrep、Linux 二进制路径假设遍布 | **独立任务**(§7),不在本指南内设计 |
| 6 | install.sh 是 Linux 专属 | install.sh:29-32 `uname -m` → linux-x64/arm64 | **darwin 分支已加(2026-10-20)**——同脚本内 darwin 早退分支:dmg 下载(fetch 断点续传)+ `shasum -a 256` 校验 + hdiutil 挂载(输出解析取挂载点,卷名带空格/版本号)+ 拷入 /Applications(不可写则 ~/Applications)+ xattr 清 quarantine;端到端实测通过(本地假桶 + OBS sha 对表)。不写 bundle 内任何文件(A3 的 channel() 缺省退 latest)、无 XDG 菜单;~~不注入 launcher(首发 mac 无 CLI)~~ **CLI 命令已加(2026-10-22,D12 rev3)**——命令符号链装在 bundle 外(`/usr/local/bin` 可写直装,否则 `~/.local/bin` + rc PATH 行),并按 receipt 归属退役旧 alpha 菜单装的遗留 `dsh`。**剩余**:~~A3 自更新在 mac 的落地(§8/§9)仍是独立设计题;首发版菜单"下载更新"降级为手动下载提示(D15 的 existsSync 守卫 + locale 文案)~~ **已落地(2026-10-21,D15 rev13 + builder/update 模块)**——mac 升级链:菜单「下载更新」在应用内钉版复查 + 断点续传下载 + 流式 sha256 校验(osascript 通知),随后 detached 拉起模块新 `darwin-install` 子命令,app 经 shellInstallerOwnsQuit 干净自退,模块完成等退出/hdiutil 挂载/替换 /Applications/清 quarantine/open 重启(锁重试),日志与失败对话框归模块(状态目录 `~/Library/Application Support/AI Shell`,顺带修掉缓存写进 bundle 污染 ad-hoc 签名的实证 bug);spec 4 新测试全绿、基线 10 整、tsc 双绿、模块级 hdiutil 实测(test-darwin-install.sh)PASS。**随下一版发布才生效**——老版本(alpha≤32)的首次升级仍需手动换包一次 |

Linux 侧验证记录(2026-10-20,x64 宿主):17 补丁链 fresh 重放全绿
(48 files / 787+ / 175-,MANIFEST 已同步);`node builder/cli.mjs
--dist 0.0.0-test --target mac-x64` 在 Linux 宿主死于官方链宿主守卫
(`desktop package: mac-x64 requires a macOS build host`)——即 AC4 的
预期证据,dist 侧逻辑(dotenv/pre-chain inject/brand/icon)全部先跑通;
main-startup.spec A/B(改前/改后链)同为 10 failed / 121 passed,
失败集合逐项一致(§dset-patch-law §4 的既知集合,零新失败);tsc host
双侧 0 错、client 双侧同 2 行既有官方错误(productAnalytics,非本任务面)。

**Mac 真机首建记录(AC5,2026-10-20,Intel Mac / macOS 15.1.1 /
Xcode 完整版)**:三次构建全过,产物路径、`.app` 命名、appId、
`npm_execpath` 解析全部按 §6.2 预期落地;当日追加 D15 rev12(mac
About 版本显示修复,见 §6.3),链审计更新为 48 files / 801+ / 179-。
构建耗时:worktree 依赖首装 9m20s(pnpm 11.28.5);首建(冷缓存 +
一次 DMG 阶段网络失败重试)约 30 分钟;缓存全命中后单次构建约
12 分钟。

### 1.3 底层已就绪的(好消息,2026-10-20 当轮核实)

- `builder/payload/closure.mjs:72-78` 的 `PLATFORM_FOR_TARGET` 已内置
  `mac-arm64 → ['darwin-arm64']`、`mac-x64 → ['darwin-x64']`——payload
  闭包零改动(且 mac 无 arm64 那个 musl 双变体坑,每个架构只留一个);
- A3 更新器 `localTarget()` 已含 darwin 分支
  (builder/update/aishell-update.mjs:83:`process.platform === 'darwin' ? 'mac'`);
- 品牌身份(`productName: 'AI Shell'`、protocols、NSMicrophoneUsageDescription)
  已在 D-set 里改掉,electron-builder-config.mjs 的这些 diff 是平台无关的,
  mac 产物自动生效;
- 国内镜像 mac 资产可达性**全部当轮实测**(§5)。

## 2. 机器体检

```bash
uname -m          # arm64(Apple Silicon)→ mac-arm64 线;x86_64(Intel)→ mac-x64 线
sw_vers           # arm64 线:≥ 11.0(lock 的 wheel tag 是 macosx_11_0_arm64);
                  # x64 线:≥ 10.13(macosx_10_13_x86_64);
                  # x64 实机工作点:macOS 15.1.1 构建+运行全过(2026-10-20);
                  # Electron 44 官方 macOS 下限仍未逐级探测,以 15.1.1 为已验证点
df -h ~           # ≥ 30G(三仓 + 产物 + pnpm store;实机 79G 够用)
xcode-select -p   # Xcode Command Line Tools(git、clang;hdiutil/codesign 系统自带)
```

## 3. 基础工具

```bash
xcode-select --install          # 没装的话(git 也由它提供)

# Node 24(华为云镜像,macOS 没有 openEuler 的"源里没有"问题,但同走镜像更稳):
curl -fL -o /tmp/node24.tar.gz \
  https://mirrors.huaweicloud.com/nodejs/v24.21.0/node-v24.21.0-darwin-arm64.tar.gz
# mac-x64 机换 node-v24.21.0-darwin-x64.tar.gz
# ⚠️ sha256 对表 + 解压后 --version 双确认(arm64 线的"包名说谎"教训同律):
#   arm64 包 sha256 = bed7eea5325e1108f32ce5228ddd6a5f0f08a499ee42aa7442aea583702f6057
#   x64 包   sha256 = 1462cb3b3046b815cf8ea436d3da450ec1a9f11dac7e5a46b0ada5305d7e8097
#   (以 scripts/primary-runtime/lock.json targets['mac-*'].nodeSha256 为准,永远别手抄)
mkdir -p ~/tools/node24 && tar xzf /tmp/node24.tar.gz -C ~/tools/node24 --strip-components=1
# PATH 写进 ~/.zprofile(macOS 默认 shell 是 zsh,不是 bash——arm64 指南的
# bash rc 文件套路在这里不对口):
#   export PATH="$HOME/tools/node24/bin:$PATH"

npm config set registry https://registry.npmmirror.com
npm i -g pnpm@11.28.5
node -v && pnpm -v    # v24.21.0 / 11.28.5
# ⚠️ 不要装 pnpm@12(首装实测 2026-10-20):pnpm 12 的自管版本切换走
#   @pnpm/exe standalone 二进制,而 @pnpm/exe 11.7.0 / 11.28.5 都不发布
#   macos-x64 变体(@pnpm/macos-x64 止步 11.0.4)——plugins 仓(钉
#   11.7.0)一 install 就死于 ERR_PNPM_PNPM_ENGINE_NO_NATIVE_BINARY。
#   全局装 JS 版 pnpm 11.28.5(= base 仓 packageManager 钉值,worktree
#   内零切换);pnpm 11 的自管切换走 JS 路径,plugins 仓 11.7.0 正常切。
```

macOS 特有的工具面差异(2026-10-20 核实):

- **bash 3.2**(系统自带 `/bin/bash`):`builder/dset/apply.sh` 已全文扫描,
  无 `[[`、无关联数组等 bash-4 语法,`bash apply.sh` 可直接跑;若首跑出
  意外,`brew install bash` 换新 bash 再试;
- **没有 `sha256sum`**:macOS 用 `shasum -a 256`。cli.mjs 自身的 sha256
  全走 Node crypto(外部命令只有 bash/node/mv/tar,已核),不受影响;
  手工对表命令注意写法;
- `tar` 是 bsdtar:`tar -czf` 兼容,行为一致。

## 4. 三仓并排 clone + plugins 重装

```bash
mkdir -p ~/project && cd ~/project
git clone git@github.com:Web-Ton/aishell-dsh-desktop.git     # dist 仓,检出 twb
git clone git@github.com:deepseek-ai/deepseek-harness.git     # base 仓
git -C deepseek-harness fetch origin 'refs/tags/dsh-*:refs/tags/dsh-*'
git -C deepseek-harness tag -l 'dsh-v0.2.2-rc.1'              # 必须有输出(底座 tag 由 MANIFEST 钉)
git clone git@github.com:Web-Ton/aishell-dsh-plugins.git      # plugins 仓

cd aishell-dsh-plugins && pnpm install
ls node_modules/.pnpm | grep keyring
# 应见 @napi-rs+keyring-darwin-arm64@2.1.1(mac-x64 机对应 -darwin-x64;
# 两个变体 npmmirror 都在,2026-10-20 核实)
```

arm64 指南 §4 的两类闭包坑(musl 双变体、插件 pin 升版后的传递依赖缺)
在 mac 的对应形态:前者不存在(mac 目标只裁剪保留一个 darwin 变体);
后者**同律适用**——vendored tgz 升版后插件仓不引用的传递依赖要靠 store
直查(`ls node_modules/.pnpm/`),缺了按 arm64 指南 §4 的五步流程补。

## 5. 冷缓存预取(首次必做;以后构建走缓存)

**不要拷 Linux 机的 `downloads/` 缓存**——sha256 寻址,Linux 二进制对
mac 文件名永远对不上,拷了白拷(同 arm64 律)。先建 worktree,再往里放:

```bash
cd ~/project/aishell-dsh-desktop
bash builder/dset/apply.sh ../deepseek-harness --keep ../aishell-base-worktree
# 末尾 D-set audit 必须与 builder/dset/MANIFEST.md 一致

W=../aishell-base-worktree/apps/desktop/.desktop-build/downloads
mkdir -p "$W"
```

锁值用脚本从 lock.json 提取(**永远别手抄**;与 arm64 指南 §5 同脚本,
只换 target):

```bash
python3 - <<'EOF'
import json
lock = json.load(open('../aishell-base-worktree/scripts/primary-runtime/lock.json'))
t = lock['targets']['mac-arm64']          # mac-x64 机换 'mac-x64'
wheels = t['wheels'] + lock['wheels']
print('NODE_SHA ', t['nodeSha256'])
print('PY_SHA   ', t['pythonSha256'])
print('PY_URL   ', 'https://github.com/astral-sh/python-build-standalone/releases/download/%s/cpython-%s+%s-%s-install_only_stripped.tar.gz'
      % (lock['pythonRelease'], lock['pythonVersion'], lock['pythonRelease'], t['pythonTarget']))
print('WHEELS:')
for w in wheels:
    print(' ', w['sha256'], w['url'].rsplit('/', 1)[-1])
EOF
```

**(a) Node**:华为云镜像(§3 的 URL),sha256 对表后以 sha256 为文件名
放进 `$W`。两个 darwin 包镜像均可达(2026-10-20 实测 HTTP 200)。

**(b) Python darwin**:GitHub-only,无国内镜像(python-build-standalone)。
下载以 **sha256 校验通过**为完成标准(arm64 的"截断退码 0"教训同律)。
lock 钉值:pythonVersion 3.12.14 / release 20260901;arm64 target
`aarch64-apple-darwin`、x64 target `x86_64-apple-darwin`。

**(c) wheels**——**华为云 pypi 镜像携带 macosx wheel,已实测**(2026-10-20:
numpy-2.3.5-cp312-cp312-macosx_11_0_arm64.whl 从
`repo.huaweicloud.com/repository/pypi/simple/` 下载,sha256 与 lock 逐字节
一致)。mac 目标共 4 个平台 wheel + 9 个共享纯 Python wheel。arm64 指南
§5 的两个 lxml 坑在 mac 的对应形态:

- **platform tag 逐字符对死 lock**:arm64 是 `macosx_11_0_arm64`、x64 是
  `macosx_10_13_x86_64`——差一个字符就是不同的包;
- **cp 版本对死 3.12**:显式传参,别信宿主 Python 版本。

```bash
pip3 download --no-deps --index-url https://repo.huaweicloud.com/repository/pypi/simple/ \
  --python-version 3.12 --only-binary=:all: --implementation cp --abi cp312 \
  --platform macosx_11_0_arm64 \
  -d /tmp/wheels <按 lock 的包名==版本>
# mac-x64 机换 --platform macosx_10_13_x86_64
# 逐个 shasum -a 256 对表后按 sha256 命名放进 $W
```

**Electron** 不用手动预取:cli.mjs 默认注入
`ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`(cli.mjs:311),
darwin zip 实测可下(electron-v44.7.0-darwin-arm64.zip,206)。
⚠️ 版本以 pnpm-lock 为准:**44.7.0**——BUILD-LINUX.md 里"44.0.0 可下"是
老记录,rc.2 时代已漂移(journal 2026-10-19 教训)。

**electron-builder 自身的 binaries(DMG 工具链)不走 ELECTRON_MIRROR**
(首建实测 2026-10-20):官方链 DMG 阶段要从 GitHub 下载
`dmgbuild-bundle-x86_64-75c8a6c.tar.gz`(electron-builder-binaries),
VPN 关闭时显示 100% 后连接被服务器掐断(`The server aborted pending
request`),整链回滚。解法:导出
`ELECTRON_BUILDER_BINARIES_MIRROR=https://registry.npmmirror.com/-/binary/electron-builder-binaries/`
(npmmirror 已镜像 `dmg-builder@1.2.5` 全套,含两个架构的 dmgbuild
bundle;该变量经 cli.mjs 的 env 透传直达 electron-builder)。同次构建
的 `icons-bundle.tar.gz` 走 GitHub 成功落了缓存,但别赌网络——两个
bundle 都建议带镜像跑首建,成功后进 `~/Library/Caches/electron-builder/`
缓存,后续构建零网络。该注入待折进 cli.mjs 的 env 块(与
ELECTRON_MIRROR 并列),折进前每次构建手动 export。

## 6. 构建

### 6.1 首建实录(AC5 已完成,2026-10-20)

```bash
node builder/cli.mjs --dist <版本> --target mac-x64
# Linux 宿主上跑:dist 侧步骤全过,死于官方链宿主守卫
#       "desktop package: mac-x64 requires a macOS build host"(AC4 证据,
#       2026-10-20 实测)——这是预期行为,mac 构建必须在 Mac 真机跑。
```

§1.2 清单 #1-#4 的适配全部真机验证通过。当日三次构建:

| 构建 | 版本戳 | 结果 | 备注 |
|---|---|---|---|
| 首建 | 0.0.0-test | ✅ | 第一次死于 DMG 阶段 GitHub 下载(§5 的 binaries 镜像坑),带 `ELECTRON_BUILDER_BINARIES_MIRROR` 重试即过;runtime 15 项缓存 + 官方链自检全绿 |
| 插件 0.0.5 线 | 0.0.1-alpha.32 | ✅ | plugins main @ 2705018 重打包,与 vendored 钉拷贝 8/8 内容等价(见下);payload drift gate 自动重生成闭包 |
| About 修复 | 0.0.1-alpha.32(覆盖) | ✅ | D15 rev12(§6.3),链审计 48 files / 801+ / 179- |

产物形态实测:`.desktop-build/targets/mac-x64/unsigned-artifacts/` 下
`mac/AI Shell.app` 目录 + `deepseek-harness-<base>-mac-x64-unsigned.dmg`,
renameArtifact 落位 `builder/out/<版本>/ai-shell-mac-x64.dmg` +
`.sha256` sidecar + `update.json`(相对 url `ai-shell-mac-x64.dmg`)。

**插件同版本重切的 cmp 验证法(alpha.32 实例)**:本地 `pnpm install &&
pnpm run build && pnpm pack` 后与 `builder/payload/in/` 的 vendored 集
逐个内容对比(不能只比 sha——tar 的 mtime/路径天然不同)。实测差异
归因:brand 包的 `dsh-css:` 区块嵌打包机绝对路径并派生 CSS module
哈希类名(`TOotYW_` vs `QpXFOW_`,CSS 内容逐字符相同)、base 包依赖键
排序(deps 集合相等)、server tgz 与 registry 逐字节一致——内容全部
等价,vendored 即 pack-of-record,按仓法"dist 钉拷贝、从不重生成"沿用
vendored,不引入无意义的 sha 漂移。

### 6.1b mac-arm64 交叉构建实录(D18,2026-10-20 晚,六轮收敛)

```
node builder/cli.mjs --dist 0.0.1-alpha.32 --target mac-arm64
# Intel Mac 上跑:cli.mjs 自动设 AISHELL_CROSS_MAC_ARM64=1(D18 门)
# 建议随行:DSH_RESOURCE_DOWNLOAD_TIMEOUT_MS=1200000(arm64 首轮冷缓存)
```

失败阶梯(每轮死点向链尾推进,全部沉淀为 D18 rev1→rev4 + 环境项):

| 轮 | 死点 | 处置 |
|---|---|---|
| 1 | 官方链宿主守卫 `mac-arm64 requires an Apple Silicon build host` | D18 门(env 选择性放行,loud warn,默认仍拒) |
| 2 | `prepareElectron` 执行 arm64 Electron 取 Node 版本 → **EBADARCH**(-86) | rev2:同版本宿主架构副本探针(Node 版本是发行版属性,跨架构一致) |
| 3 | primary-runtime arm64 冷缓存下载超时(python/node/wheels 全新拉) | 开 VPN + `DSH_RESOURCE_DOWNLOAD_TIMEOUT_MS=1200000`(上游自带旋钮) |
| 4 | `lockfile patch hash mismatch: @earendil-works/pi-ai@1.1.0`——rev2 的 `supportedArchitectures` 裸模板**覆写**了 prepareRuntimePatches 刚注入 patchedDependencies 的 yaml | rev3:改**追加**,且挪到 lockfile 双校验之后、frozen install 之前 |
| 5 | 安装期脚本(node-pty prebuild / koffi cnoke)经 runtime/bin shim exec target Electron → **Bad CPU type** | rev4:`DSH_DESKTOP_NODE_EXECUTABLE` 交叉时指宿主 node(脚本产物不进产物,装载路径是变体包本体) |
| 6 | ✅ 全链通过 | dmg 落位 + feed 合并 + 本节核验 |

**前置(一次性)**:①插件仓 `pnpm-workspace.yaml` 加
`supportedArchitectures`(os darwin / cpu x64+arm64)——store 需要
darwin-arm64 keyring 变体供闭包打包(pnpm 11 只认 workspace yaml,
**`.npmrc` 写法无效**,实测;lockfile 零漂移);②dist 侧
`node builder/payload/closure.mjs --target mac-arm64` 再生成闭包
(`e78e837` 的 target 门保证不串架构复用)。

**产物核验(0.0.1-alpha.32,2026-10-20)**:
`ai-shell-mac-arm64.dmg` 275.2 MB,sha256
`fbb54205fc9de8b8b0e6ce14d872855a107ad82a0d05723b76283c5d8aa73b07`。
挂载逐项:Electron 主二进制 arm64 ✓;link-entry(clang `-arch arm64`
交叉编译,官方本就支持)✓;sharp/koffi/sherpa-onnx/node-addon-system/
node-addon-require-builtin/node-pty 的 **darwin-arm64 变体全部在场** ✓;
payload 闭包 `target: mac-arm64`、keyring-darwin-arm64@2.1.1 在、
darwin-x64 在 trimmed 列表 ✓;asar 含 rev12 About 代码 ✓。
feed `update.json` 合并为 mac-x64 + mac-arm64 + linux-x64(linux-arm64
sidecar 不在本地,发布时按 runbook 与 OBS latest 合并成四 target)。

**已知属性(无害,可选优化)**:arm64 包内 darwin-x64 变体共存
(sharp/koffi/node-addon-system/node-addon-require-builtin)——文件策略
裁**跨平台**不裁同 OS 异架构,x64 原生构建从未链第二架构所以看不到;
交叉构建 `supportedArchitectures` 链了双架构就都物化进包。~15MB 死重,
M 系列装载 arm64 变体不受影响。将来可试 cpu 只留目标架构(安装脚本已
走宿主 node,不依赖宿主变体链接)。

**链审计**:D18 rev4 = 48 files / 891+ / 186-(对 rev12 的 +90/+7,
四个文件);全新重放 18/18、活树稳态、typecheck 5/5(MANIFEST 有逐
rev 记录)。

### 6.2 适配完成后的流程(与 arm64 同构)

**2026-10-26 起一行命令发版(mac 腿原生并入 release.sh,v38/v39/v40 实机先例)**:

```bash
cd ~/project/aishell-dsh-desktop
bash builder/release/release.sh build <版本> --target mac-x64 --tag
```

一条命令跑完:check 门(build scope:发布侧项 4/11 降 WARN,本机 root-700
hcloud 不拦构建)→ tag 门 → cli.mjs 全链 → dmg spot checks(含 alpha.40
教训的密封 payload tgz sha256 比对 builder/payload/in/,坏产物直接红灯)。
check 的 items 12/13(dist-repo 新鲜度、patch-stamp 新鲜度)同时防护
v39 类"补丁改了、暖 worktree 还是旧"的静默跳过事故。

**构建前必做:x64 侧同步检查(双架构一致性,arm64 指南 §6 铁律同律)**
——release.sh 的 check items 10/12 已把两仓新鲜度做成门,但版本对齐仍需
人工对照:

```bash
cd ~/project/aishell-dsh-desktop
git fetch origin && git status -sb        # twb 落后 origin/twb 则 git merge --ff-only
git log -1 --oneline                      # 记下本次构建 commit
grep -A2 'mcp-huaweicloud-ops-deploy' builder/payload/in/PAYLOAD-IN.md | head -3
# 对照 x64 侧发布说明钉的版本;不一致 = 还没同步
```

手工路径(备用,与 release.sh 内部等价):

```bash
cd ~/project/aishell-dsh-desktop
# 官方链脚本选择(产物形态已定 dmg,§8):CHAIN_FOR_TARGET 已配
#   ['run','package:mac:x64','--','--unsigned'](dmg;官方 :dir 变体
#   只用于调试观察,不是产物路线)
node builder/cli.mjs --dist <版本> --target mac-x64
```

worktree 依赖安装(x64 机的现行做法,mac 首装同命令):

```bash
cd ~/project/aishell-base-worktree
pnpm install --prefer-offline --frozen-lockfile
# (x64 机 rc.2 增量 1m36s 的同款命令;mac 首装实测 9m20s,pnpm 11.28.5)
```

首跑观察点(已实测回填,2026-10-20):

- **`npm_execpath` 在 mac 的解析:直接可跑,零 workaround**——官方
  runPnpm 正常解析全局 JS 版 pnpm 的入口,构建日志里 pnpm 自报
  `11.28.5`(win32/linux 的替代分支 mac 都不需要);
- **`--dir` 输出目录名与 `.app` 命名:与预期一致**——x64 目录
  `unsigned-artifacts/mac/`、`.app` 名 `AI Shell.app`,cli.mjs 的
  `findMacArtifacts` 目录发现式定位真机验证通过(arm64 的
  `mac-arm64/` 仍待实机);
- **unsigned mac 的 `localMacOSPackageEnvironment` 路径:生效**——产物
  Info.plist 实读 `CFBundleIdentifier = com.huaweicloud.aishell`、
  `CFBundleName = AI Shell`;ad-hoc 签名(`identityName=-`)+
  notarization 显式跳过,与 §8 的 unsigned 合同逐项吻合。

### 6.3 首建后的第一个 bug:About 显示 base 版本(D15 rev12)

**现象**(人工验收发现):菜单栏"关于 AI Shell"显示 `0.2.1-rc.2`
(base 版本),而非"程序版本 0.0.1-alpha.32 / 插件版本 0.0.5"。

**根因**:D15 rev10 的两行 About 框只在 self-drawn chrome
(`SELF_DRAWN_CHROME = win32 || linux`,linux-chrome-theme.patch)上接线;
mac 走原生 chrome,菜单项落回 `role: 'about'` → **macOS 系统 About
面板**,其 `applicationVersion` 是官方 base 代码的 `app.getVersion()`
(asar 的 base 版本)。产物里 `aishell-version` 文件、payload manifest
都在(extraResources 正常),纯粹是接线盲区。

**修复**(dist 仓 commit `f25a404`,D15 补丁 rev12,7→9 hunk):

1. About 菜单项全平台接 `showAbout()` 两行框(去掉 SELF_DRAWN_CHROME
   三元);
2. `setAboutPanelOptions.applicationVersion` 改读 A3 `aishell-version`
   文件(dev 退化 `app.getVersion()`),防其他触发路径
   (`app.showAboutPanel()`)说谎;
3. darwin spec 断言同步(`en.aboutMenu` + click,非 role)。

**验证流程**(重切补丁的标准作业):

- worktree 落改动暂存验证(tsc host 0 错)→ recut worktree(post-14
  基线 + 旧 D15 + rev12 编辑)生成新补丁,git 算 hunk 头零手改;
- fresh-tag 17 补丁全链重放零失败,主 worktree 三文件与重放**字节
  一致**(依赖/缓存全保留,无需重装);
- main-startup spec A/B(mac 宿主):改前基线 15 failed / 116 passed
  (Linux 侧是 10 failed——**mac 宿主的失败集合与 Linux 不同**,多为
 平台 mock 环境差);改后失败集合逐项归因:`adds the product File
  menu` 为有意变更(spec 已随补丁更新)、`keeps recovery visible` 为
  既有测试污染缺陷(spec 2469 行未 await 的 rejects 断言,单跑两态
  皆过)、其余皆两态共有的既有失败——零未解释回归;
- MANIFEST 审计更新 48 files / 801+ / 179-(+14/+4 = rev12 增量),
  apply.sh 对既有 worktree 17 全 skip(51 files 的 +3 是历次构建换过的
  icon PNG,行数与重放逐字一致);
- 重建同版本号 dmg,asar 内 grep 确认 `aboutPanelVersion` 已进包。

构建失败先看 `builder/out/build-log.txt` 的步骤行(同 arm64 律)。
arm64 指南 §6 的三条实测教训(payload 同版本重切先 cmp、补丁链更新后
重置 worktree、手改 .patch 的 hunk 头)**全部同律适用**,不在此复述。

## 7. 验证(不过不发)

**现状:verify.sh 是 Linux 专属**(linux-unpacked 契约、xvfb、Linux 二进
制路径),mac 电池是适配清单 #5 的独立工作量,不在本文预设。首机构建的
最小人工验收(代替电池的过渡清单,全绿才算数):

> 首验记录(2026-10-20,0.0.1-alpha.32 rev12 包):验收进行中——第 1 项
> 启动/窗口走查时发现 About 显示 base 版本的 bug(根因、修复与验证全
> 记录在 §6.3,D15 rev12 已进正式链);mac 是原生 chrome,第 1 项的
> "自绘 chrome"措辞只对 win/linux 有意义,mac 看原生标题栏与主题即可。
> 其余各项随发版验收逐条回填。

1. 解包/挂载产物,启动 `.app`,窗口正常出现、自绘 chrome 与主题正常;
2. 首启预装走完(`~/.aishell/profiles/web` 出现插件集,与 Linux 同一
   数据域 D2/D5 是平台无关的 Node 代码);
3. `aishell` 命令:**已随 D12 rev3 落地(2026-10-22)**——与 Linux/Windows 同一分配
   (PATH 命令 = CLI 入口)。dist 启动器随 dmg 走 pre-chain extraResources 封装
   (`resources/aishell-launcher/aishell`,D14 rev2 的 mac 专属条目),启动器按布局
   探测解析二进制(`MacOS/AI Shell` vs Linux 的 `@deepseek-aidsh-desktop`),
   原 §7 旧文"启动器 exec 路径 Linux 写死、mac 跑不起来"的定界已由布局分支消
   除;install.sh 的 darwin 分支装命令符号链(`/usr/local/bin` 可写直装,否则
   `~/.local/bin` + rc PATH 行),并按 receipt 归属退役旧 alpha 菜单装的遗留
   `dsh`。**mac 的 CLI `upgrade` 暂不支持**(启动器明确提示走应用内菜单升级
   ——D15 的 darwin-install 链已覆盖 mac 桌面升级);上游"管理 dsh 命令"菜单
   项已全平台移除(D12 rev3)。
4. 更新检查不炸:检查走 A3 的 darwin 分支(§1.3);菜单"下载更新"
   2026-10-21 起为完整应用内升级链(D15 rev13,§6 表格 #6 的落地记录)
   ——下载/校验在 app 内,挂载/替换/重启由模块 darwin-install 在干净
   退出后完成;"请手动下载"对话框仅在剥离产物(无更新模块)时降级出现。
5. 品牌门(2026-11-23 起自动化,不再靠手工清单兜底):cli.mjs 的 post-build
   阶段对每个目标跑 `asar-brand-audit.mjs` 全量归档审计 + `{{dist}}` 戳校验
   (mac/win 没有 verify.sh 电池,这道门就是它们的电池;0.0.7/0.0.8-test1
   曾因此整包泄漏官方 `dsh` 品牌串——189 行/56 文件,`aishell --help` 打印
   的还是 `Usage: dsh [--profile]`)。修复机制:base 补丁 brand-afterpack-swap
   在 electron-builder 的 afterPack(打包后、签名前)执行 dist 仓的规则表
   (builder/brand/asar-brand-swap.mjs),mac/arm64 交叉、win、linux 全平台
   同一张表。手工复验(可选,双保险):挂载 dmg 后
   `node builder/verify/asar-brand-audit.mjs <挂载点>/AI\ Shell.app/Contents/Resources/app.asar \
     --asar-lib <worktree>/node_modules/.pnpm/@electron+asar@*/node_modules/@electron/asar`,
   要求 0 泄漏;红 = 禁发。--fast(resume-post)跑 mac 时门必红(钩子不重
   触发、`{{dist}}` 戳停在旧 FULL 跑)——按门信息回 FULL 链,勿绕。

真机纪律:原生 UI 行为禁合成事件下结论(memory
gui-diagnosis-needs-real-machine)——mac 上没有 WSLg 黑屏那类宿主风险,
但"人盯屏"仍是地面真相。

## 8. 安装合同:产物形态已定 dmg(2026-10-20 用户拍板)

Linux 无官方安装器才自造 tar 目录包;**mac 官方终态产物是 dmg**,本仓
对齐官方形态(用户 2026-10-20 拍板:dmg)。unsigned 时 ad-hoc 签名 +
不公证,electron-builder `target: ['dmg']`、产物名走
`ai-shell-mac-arm64.dmg` / `ai-shell-mac-x64.dmg`(renameArtifact 的 mac
分支负责落位 + sha256 sidecar)。适配时的对应面:feed 的 url 契约
(update-lib.mjs 相对路径解析)、A3 自更新在 mac 的落地(installRoot 的
mac 布局、Applications 目录、dmg 挂载安装)——与 install.sh 的 mac 化
(#6)一起在适配任务的 PRD 里细化。tar 路线不再考虑;若未来有消费方
需要 tar 形态,再立项评估。

**Gatekeeper(未公证分发的现实约束)**:ad-hoc 签名的 dmg 下载到别人机器
上会被拦("无法验证开发者");内测期用户右键→打开,或
`xattr -dr com.apple.quarantine <app>`。正式分发需 Developer ID 签名 +
公证(AI-Shell-Plan §10 既定路线:"接入签名后升级:Windows 签名链 +
macOS 公证 + 更新通道签名")——官方链全套支持,配置面就是
`.env.macos.example` 的 CSC_LINK / APPLE_* 三选一策略,届时走签名构建
路线(不走 unsigned,墙一墙二自然不相关)。

## 9. 发布(等明确指令)

验证全绿即停。**打包和上传必须等用户明确指令**——这条不因本文档存在
而豁免(同 arm64 指南 §9 律)。

- 上传同样 `hcloud obs`(禁 obsutil/SDK)、`-acl=public-read`(桶上挂着
  Deny 策略的服务端硬闸,2026-10-19 起)、版本目录同步 `latest/`;
- **建议 publish 从 x64 Linux 机跑**(产物拷回,同 arm64 流程):x64 机
  已有 hcloud 凭据与 publish 护栏,mac 不必装 hcloud;
- feed 是多架构共享物:writeFeed 适配后同样有"单架构 feed 覆盖先发架构"
  的护栏问题——runbook publish 节的 dual-arch note 与 arm64 指南 §9 的
  feed 合并配方**同律适用**;发布终检把所有已发架构的 latest sha、feed
  targets 都对一遍;
- macOS 独有:feed 里 mac target 的 url 契约(dmg 文件名)要和
  update-lib.mjs 的相对路径解析(:63 起)对齐——适配任务的验收项。

## 10. 坑速查表(预判 + 当轮核实)

| 坑 | 来源 | 一句话处置 |
|---|---|---|
| ~~D1 禁令未放宽,官方链 throw~~ | ~~linux-support.patch:208/:286~~ | **已放宽(2026-10-20)**——三道守卫都放行 darwin unsigned;真机上仍别在 worktree 里裸改(裸改动会无声消失) |
| ~~unsigned mac appId 是官方 ID~~ | ~~desktop-package-environment.mjs:31~~ | **已改(2026-10-20)**——常量 com.huaweicloud.aishell,折在 D1;真机 Info.plist 已核对生效 |
| ~~cli.mjs 不认 mac 目标~~ | ~~cli.mjs:78~~ | **已适配(2026-10-20)**——SUPPORTED/CHAIN/findMacArtifacts/renameArtifact/writeFeed 全套(§1.2 #3),真机验证通过 |
| **pnpm@12 的 @pnpm/exe 无 macos-x64** | 首装实测 2026-10-20 | 全局装 **JS 版 pnpm 11.28.5**(= base 仓钉值);pnpm 11 自管切换走 JS 路径,plugins 仓(钉 11.7.0)也能切(§3 已改正) |
| **electron-builder binaries 不走 ELECTRON_MIRROR** | 首建实测 2026-10-20 | DMG 阶段 dmgbuild-bundle 走 GitHub,VPN-off 被掐;export `ELECTRON_BUILDER_BINARIES_MIRROR=npmmirror 的 electron-builder-binaries`(§5);待折进 cli.mjs env 块 |
| **github.com 443 偶发超时/中断** | 首建实测(VPN 关闭) | Python tarball、dmgbuild-bundle 两次都撞;重试即过,构建期保持网络稳或全走镜像;以 sha256 校验为完成标准 |
| **xlsxwriter wheel 文件名 tag 与 lock 不同** | 首建实测 | 华为云 pypi 按 `py3-none-any` 下发(lock 钉 `py2.py3-none-any`),内容 sha 逐字节一致;sha 寻址不受影响,**以 sha256 校验为准,别信文件名** |
| **mac 宿主 spec 失败集合 ≠ Linux** | A/B 实测 2026-10-20 | main-startup 基线 15 failed(Linux 10),多为平台 mock 环境差;归因纪律照旧:单跑复现 + 逐项归因(§6.3 有既有污染缺陷的实例) |
| macOS 无 sha256sum | 系统差异(已验证) | `shasum -a 256` 全程可用;cli.mjs 自身走 Node crypto 不受影响 |
| bash 3.2 兼容性 | 系统差异(已验证) | apply.sh 直接跑通,零异常 |
| wheel platform tag 错 | arm64 教训同律 | `--platform macosx_11_0_arm64` / `macosx_10_13_x86_64` 逐字符对死 lock |
| wheel cp 版本错 | arm64 教训同律 | `--python-version 3.12 --only-binary=:all:` 显式传 |
| Python darwin 下载截断 | GitHub-only 无镜像 | 以 sha256 校验通过为完成标准(首建撞过一次,重试即过) |
| Electron 版本漂移(44.0→44.7) | journal 2026-10-19 | 以 pnpm-lock 的 44.7.0 为准(真机构建自证) |
| 拷 Linux 机 downloads/ 缓存 | sha256 寻址 | 全新预取,拷了白拷 |
| Gatekeeper 拦未公证 dmg | macOS 分发现实 | 内测右键打开 / xattr;正式走签名+公证 |
| Rosetta 出 mac-x64 | 官方允许、本仓未实测 | 首建用的是真 Intel Mac;Rosetta 路径仍未实测,保持标记 |
| **arm64 交叉:执行目标二进制的四个点** | D18 六轮实测 | 探针(EBADARCH)/runPnpm(Bad CPU type)/安装脚本(shim exec)/双 smoke——前三个换宿主 node 或宿主副本,smoke 按 arch 失配跳过(结构校验保留);见 §6.1b 阶梯表 |
| **pnpm 11 无视 `.npmrc` 的 supportedArchitectures** | plugins 仓 + runtime 工程双实测 | 必须写 `pnpm-workspace.yaml`;lockfile 默认全架构完整,加设置零漂移 |
| **runtime 工程 yaml 是 prepareRuntimePatches 的舞台** | D18 rev3 实测 | 任何对 `BUILD_ROOT/pnpm-workspace.yaml` 的写都必须**追加**——覆写会抹掉补丁声明,lockfile 出来无补丁,哈希校验炸 |
| **arm64 冷缓存下载 5 分钟默认超时** | 第三轮实测(VPN 关) | `DSH_RESOURCE_DOWNLOAD_TIMEOUT_MS=1200000` 随行;缓存一次填热后秒过 |
| **交叉产物 darwin 双架构变体共存** | §6.1b 定性 | 文件策略裁跨平台不裁同 OS 异架构;~15MB 死重零功能影响,可选优化 |

## 11. 铁律(继承 + mac 特有)

arm64 指南 §11 的八条**全部同律继承**(构建前同步检查 / worktree 修复
当场固化进 D-set / 日志成功≠产物正确 / 二进制 bug 最小复现 / rebase 前
先提交 / 重复 flag 先查解析 / pnpm install 1s≠补齐 / 发布校验整个频道),
mac 特有补充:

9. **首机构建即回填本文档**——所有"待实测"标记逐条换成实测记录,与
   arm64 指南同标准;回填不了的(没走到的路径)保持标记,别删;
10. **mac 适配动的是 D-set 与 dist 构建器,不是 worktree**——放宽 D1
    禁令、改 appId 常量都走补丁重切 + MANIFEST 审计同步(D-set patch
    law),worktree 裸改会在下次 apply 重建时无声消失(arm64 铁律 2 的
    mac 版);
11. **产物形态已定 dmg(2026-10-20)**——renameArtifact 的 mac 分支按
    `ai-shell-mac-<arch>.dmg` 落位;feed url 契约、install/自更新两条线
    在适配任务 PRD 里对齐这个形态,不再回头评估 tar。
