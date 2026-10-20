# AI Shell macOS 构建指南

> 读者:准备在 Mac 真机上搭建 AI Shell 构建环境、出 `mac-arm64` / `mac-x64`
> 包的同事。
> 状态:**文档先行版(2026-10-20)**——mac 侧尚无实机构建记录。与
> [arm64-build-guide.md](arm64-build-guide.md)(三次实战的复盘)不同,本文是
> 开工前的地形图:所有"已核实"条目给出代码行号或当轮镜像实测证据;所有
> "待实测"条目显式标注,**首机构建后逐条回填**。
> 姊妹文档:[builder/BUILD-ENV.md](../builder/BUILD-ENV.md)(镜像预取总论)、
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
| 6 | install.sh 是 Linux 专属 | install.sh:29-32 `uname -m` → linux-x64/arm64 | **独立任务**——mac 走 dmg 拖拽安装;A3 自更新在 mac 的落地是独立设计题(§8/§9);首发版菜单"下载更新"降级为手动下载提示(D15 的 existsSync 守卫 + locale 文案) |

Linux 侧验证记录(2026-10-20,x64 宿主):17 补丁链 fresh 重放全绿
(48 files / 787+ / 175-,MANIFEST 已同步);`node builder/cli.mjs
--dist 0.0.0-test --target mac-x64` 在 Linux 宿主死于官方链宿主守卫
(`desktop package: mac-x64 requires a macOS build host`)——即 AC4 的
预期证据,dist 侧逻辑(dotenv/pre-chain inject/brand/icon)全部先跑通;
main-startup.spec A/B(改前/改后链)同为 10 failed / 121 passed,
失败集合逐项一致(§dset-patch-law §4 的既知集合,零新失败);tsc host
双侧 0 错、client 双侧同 2 行既有官方错误(productAnalytics,非本任务面)。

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
                  # Electron 44 的官方 macOS 下限待实测,首机回填
df -h ~           # ≥ 30G(三仓 + 产物 + pnpm store)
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
npm i -g pnpm@12.6.0
node -v && pnpm -v    # v24.21.0 / 12.6.0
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
git -C deepseek-harness tag -l 'dsh-v0.2.1-rc.2'              # 必须有输出(底座 tag 由 MANIFEST 钉)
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
⚠️ 版本以 pnpm-lock 为准:**44.7.0**——BUILD-ENV.md 里"44.0.0 可下"是
老记录,rc.2 时代已漂移(journal 2026-10-19 教训)。

## 6. 构建

### 6.1 现状:适配已完成(2026-10-20),Linux 侧已验证,等 Mac 真机

```bash
node builder/cli.mjs --dist <版本> --target mac-x64
# Linux 宿主上跑:dist 侧步骤全过,死于官方链宿主守卫
#       "desktop package: mac-x64 requires a macOS build host"(AC4 证据,
#       2026-10-20 实测)——这是预期行为,mac 构建必须在 Mac 真机跑。
```

§1.2 清单的 #1-#4 已落地(D1/D6/D13/D14/D15 补丁重切 + cli.mjs +
release.sh,单 commit);**Mac 真机首建(AC5)是剩余的验证项**——产物
路径 `.desktop-build/targets/mac-x64/unsigned-artifacts/` 下的 dmg 与
`AI Shell.app` 目录名均以真机产物为准回填。

### 6.2 适配完成后的流程(与 arm64 同构)

**构建前必做:x64 侧同步检查(双架构一致性,arm64 指南 §6 铁律同律)**:

```bash
cd ~/project/aishell-dsh-desktop
git fetch origin && git status -sb        # twb 落后 origin/twb 则 git merge --ff-only
git log -1 --oneline                      # 记下本次构建 commit
grep -A2 'mcp-huaweicloud-ops-deploy' builder/payload/in/PAYLOAD-IN.md | head -3
# 对照 x64 侧发布说明钉的版本;不一致 = 还没同步
```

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
# (x64 机 rc.2 增量 1m36s 的同款命令;mac 首装是全量,耗时待实测)
```

首跑观察点(待实测,回填):

- `npm_execpath` 在 mac 的解析:官方 runPnpm 的 pnpm 入口逻辑
  (package-target.ts:320-327)为 win32/linux 各写了替代分支,mac 上
  `npm i -g pnpm` 的 `.cjs` 入口理论可直接被 node 加载——观察即可;
- `--dir` 输出目录名与 `.app` 命名:按 smoke 脚本与 electron-builder 惯例,
  x64 的目录是 `mac/`、arm64 是 `mac-arm64/`,`.app` 名为 `AI Shell.app`
  (D1/D6 后 productName 即 AI Shell);cli.mjs 的 `findMacArtifacts` 按
  此定位,**真机产物为最终回填依据**;
- unsigned mac 的 `localMacOSPackageEnvironment` 路径(适配 #2 已改,
  appId = com.huaweicloud.aishell,真机构建日志里核对)。

构建失败先看 `builder/out/build-log.txt` 的步骤行(同 arm64 律)。
arm64 指南 §6 的三条实测教训(payload 同版本重切先 cmp、补丁链更新后
重置 worktree、手改 .patch 的 hunk 头)**全部同律适用**,不在此复述。

## 7. 验证(不过不发)

**现状:verify.sh 是 Linux 专属**(linux-unpacked 契约、xvfb、Linux 二进
制路径),mac 电池是适配清单 #5 的独立工作量,不在本文预设。首机构建的
最小人工验收(代替电池的过渡清单,全绿才算数):

1. 解包/挂载产物,启动 `.app`,窗口正常出现、自绘 chrome 与主题正常;
2. 首启预装走完(`~/.aishell/profiles/web` 出现插件集,与 Linux 同一
   数据域 D2/D5 是平台无关的 Node 代码);
3. `aishell` 命令:**首发版 mac 无 dist 层 CLI**(PRD §D3 定界)——官方
   `cli/dsh` 模板随 .app 走(官方模板在 mac 是官方原生可用的),但 dist
   启动器 `builder/launcher/aishell` 的 exec 路径解析是 Linux 布局写死的
   (launcher 头部注释:官方模板 exec 路径 macOS 写死在 Linux 是坏的,
   反之我们的启动器在 mac 上同样跑不起来),所以**不注入**。CLI 命令的
   PATH 落地是后续独立任务;
4. 更新检查不炸:检查走 A3 的 darwin 分支(§1.3);菜单"下载更新"在
   mac 上会弹"请手动下载"对话框(D15 的 existsSync 守卫——launcher
   未注入时的降级路径,首发即此形态)。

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
| ~~unsigned mac appId 是官方 ID~~ | ~~desktop-package-environment.mjs:31~~ | **已改(2026-10-20)**——常量 com.huaweicloud.aishell,折在 D1;环境变量路径依旧传不进去(会被剥掉) |
| ~~cli.mjs 不认 mac 目标~~ | ~~cli.mjs:78~~ | **已适配(2026-10-20)**——SUPPORTED/CHAIN/findMacArtifacts/renameArtifact/writeFeed 全套(§1.2 #3) |
| macOS 无 sha256sum | 系统差异 | `shasum -a 256`;cli.mjs 自身走 Node crypto 不受影响 |
| bash 3.2 兼容性 | 系统差异 | apply.sh 已扫无 bash-4 语法;异常时 brew install bash |
| wheel platform tag 错 | arm64 教训同律 | `--platform macosx_11_0_arm64` / `macosx_10_13_x86_64` 逐字符对死 lock |
| wheel cp 版本错 | arm64 教训同律 | `--python-version 3.12 --only-binary=:all:` 显式传 |
| Python darwin 下载截断 | GitHub-only 无镜像 | 以 sha256 校验通过为完成标准 |
| Electron 版本漂移(44.0→44.7) | journal 2026-10-19 | 以 pnpm-lock 的 44.7.0 为准 |
| 拷 Linux 机 downloads/ 缓存 | sha256 寻址 | 全新预取,拷了白拷 |
| Gatekeeper 拦未公证 dmg | macOS 分发现实 | 内测右键打开 / xattr;正式走签名+公证 |
| Rosetta 出 mac-x64 | 官方允许、本仓未实测 | 优先 Intel Mac;Rosetta 路径首机回填 |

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
