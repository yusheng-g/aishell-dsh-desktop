# AI Shell linux-arm64 构建指南

> 读者:在原生 arm64 机器上搭建 AI Shell 构建环境、出 `linux-arm64` 包的同事。
> 基线:openEuler 22.03 LTS(aarch64,glibc 2.34)。首次实战:0.0.1-alpha.7,
> 在线验证 14/14 + CLI 电池 24/24 全绿。
> 姊妹文档:[builder/BUILD-ENV.md](../builder/BUILD-ENV.md)(x64 机经验与镜像预取总论)、
> [docs/windows-build-design.md](windows-build-design.md)(Windows 线)。
>
> 原则:同 x64——**驱动官方链,不改链**;所有官方源码偏差固化在 D-set 补丁
> (`builder/dset/MANIFEST.md`),不在 worktree 里留裸改动。

## 0. 为什么是原生机构建(不交叉)

官方链在打包过程中会**执行目标架构的二进制**(prepare-runtime 下载完目标
Electron 后直接运行取 Node 版本号),x64 机器执行不了 arm64 二进制;验证
电池也必须跑在真硬件上才算数。官方仓自己的矩阵就是"每个架构一台原生机、
不搞交叉工具链"。可行性边界(均实测):Electron 44 arm64 全部二进制 glibc
需求上限 2.25(机器 2.34,余量 9 个小版本);所有原生 npm 子包在 npmmirror
有 arm64 精确版本;官方 primary-runtime lock 已锁全套 arm64 资产。

## 1. 机器体检

```bash
uname -m        # aarch64
ldd --version   # ≥ 2.25 即可(openEuler 22.03 = 2.34,富余)
df -h /root     # ≥ 30G(三仓 + ~1.4G 产物 + pnpm store)
free -h         # ≥ 8G
```

## 2. 基础工具与 Electron 运行库(dnf 系,没有 apt)

```bash
dnf install -y git curl tar xz gzip wget python3 python3-pip \
  procps-ng iproute xorg-x11-server-Xvfb mesa-libGL mesa-dri-drivers
```

Electron 运行库按缺啥补啥,第一次跑 verify 报 `libnspr4.so not found`
一类错误时,一次装齐:

```bash
dnf install -y gtk3 nss nspr at-spi2-atk atk cups-libs libdrm \
  mesa-libgbm alsa-lib pango libXcomposite libXdamage libXrandr \
  libXScrnSaver libXtst xcb-util-wm xcb-util-image
ldconfig    # ⚠️ nspr 装完必须 ldconfig,缓存不刷新等于没装
```

无显示器的机器上跑验证用 `xvfb-run -a`(见 §7)。

## 3. Node 24 + pnpm

openEuler 源里没有 Node 24,走华为云二进制直装(与构建链内部锁定的
Node 同版本):

```bash
curl -fL -o /tmp/node24.tar.gz \
  https://mirrors.huaweicloud.com/nodejs/v24.21.0/node-v24.21.0-linux-arm64.tar.gz
sha256sum /tmp/node24.tar.gz   # 必须等于 lock.json 里 targets["linux-arm64"].nodeSha256
tar xzf /tmp/node24.tar.gz -C /tmp/node24x && /tmp/node24x/node-v24.21.0-linux-arm64/bin/node --version
# ⚠️ 先验证版本再装:实测遇到过"名字叫 24 的包解出 v22"(传输截断+续传错包)。
#    sha256 对表 + 解压后 --version 双确认,缺一不可。

mkdir -p /opt/node24 && tar xzf /tmp/node24.tar.gz -C /opt/node24 --strip-components=1
# PATH 遮蔽排查:先看现有 node 是文件还是软链
ls -la /usr/local/nodejs/bin/node 2>/dev/null; which -a node
# 若被旧 Node 遮蔽且遮蔽物是"真文件"(非软链),备份后替换为软链:
# mv /usr/local/nodejs/bin/node /usr/local/nodejs/bin/node.bak
# ln -sf /opt/node24/bin/node /usr/local/nodejs/bin/node

npm config set registry https://registry.npmmirror.com
npm i -g pnpm@12.6.0
node -v && pnpm -v    # v24.21.0 / 12.6.0
```

## 4. 三仓并排 clone + plugins 重装

```bash
mkdir -p /root/project && cd /root/project
git clone git@github.com:Web-Ton/aishell-dsh-desktop.git     # dist 仓,检出 twb
git clone git@github.com:deepseek-ai/deepseek-harness.git     # base 仓
git -C deepseek-harness fetch origin 'refs/tags/dsh-*:refs/tags/dsh-*'
git -C deepseek-harness tag -l 'dsh-v0.2.1-alpha.1'           # 必须有输出(底座 tag 由 MANIFEST 钉)
git clone git@github.com:Web-Ton/aishell-dsh-plugins.git      # plugins 仓

cd aishell-dsh-plugins && pnpm install
ls node_modules/.pnpm | grep keyring     # 应见 @napi-rs+keyring-linux-arm64-gnu
```

**musl 变体坑(实测)**:closure.mjs 对 `linux-arm64` 目标要求 gnu + musl
两个 keyring 变体都在 store,但 pnpm 在 glibc 系统上只装 gnu——构建会报
`package not in store: @napi-rs/keyring-linux-arm64-musl`。补法:

```bash
pnpm add @napi-rs/keyring-linux-arm64-musl   # 若版本对不上 lock,用 npm tarball 手动解压进 store
```

## 5. 冷缓存预取(首次必做;以后构建 ~10 分钟)

**不要拷 x64 机的 `downloads/` 缓存**——x64 二进制 + sha256 命名对不上,
拷了白拷。先建工作树,再往里放三样:

```bash
cd /root/project/aishell-dsh-desktop
bash builder/dset/apply.sh ../deepseek-harness --keep ../aishell-base-worktree
# 末尾 D-set audit 必须与 builder/dset/MANIFEST.md 一致

W=../aishell-base-worktree/apps/desktop/.desktop-build/downloads
mkdir -p "$W"
```

锁值用脚本从 lock.json 提取(**永远别手抄**):

```bash
python3 - <<'EOF'
import json
lock = json.load(open('/root/project/aishell-base-worktree/scripts/primary-runtime/lock.json'))
t = lock['targets']['linux-arm64']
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

**(a) Node**:华为云镜像下载,sha256 对表后以 sha256 为文件名放进 `$W`。

**(b) Python aarch64**:GitHub-only,无国内镜像。下载以 **sha256 校验通过**
为完成标准,不以"命令退出"为准(实测 29MB 能下 10 分钟且中途截断,退码 0
但文件是坏的——用 `wget` 后台重试到校验通过)。

**(c) wheels**(实测两个坑,都在 lxml 上翻过车):
- **platform tag 逐字符对死 lock**:华为云镜像可能给 `manylinux_2_26_aarch64`
  变体而 lock 要 `manylinux2014_aarch64`——文件名差一个字符就是不同的包,
  变体不通用;
- **cp 版本对死 3.12**:系统 Python 是 3.11 时 `pip download` 会预取成
  cp311 轮子,必须加 `--python-version 3.12 --only-binary=:all:`。

```bash
pip3 download --no-deps --python-version 3.12 --only-binary=:all: \
  -d /tmp/wheels <按 lock 的包名==版本>
# 逐个 sha256 对表后按 sha256 命名放进 $W
```

Electron 不用手动预取:`ELECTRON_MIRROR` 默认走 npmmirror,arm64 zip 实测可下。

## 6. 构建

```bash
cd /root/project/aishell-dsh-desktop
node builder/cli.mjs --dist <版本> --target linux-arm64
# 例:--dist 0.0.1-alpha.7 --target linux-arm64
```

与 x64 同一条命令,只多 `--target`。产物:
`builder/out/<版本>/ai-shell-linux-arm64.tar.gz` + `.sha256`
(顶层目录已由 builder 规范化为 `linux-unpacked/`,见 §8 合同说明)。

实用旗标:
- `--resume-post`:官方链已跑完的 worktree 上**只重跑后处理阶段**
  (payload 注入 / 品牌替换 / 打 tar)——调后处理逻辑时省掉整条链;
- 构建失败先看 `builder/out/build-log.txt` 的步骤行,定位卡在哪一步。

arm64 构建链代码现状(都已入库,无需手改):D9 补丁覆盖 Linux ELF 的 pnpm
入口替换;`desktopTargetPlatform` 的 arm64 映射已在 linux-support 补丁;
`findUnpackedApp` 识别 `linux-arm64-unpacked` 目录名;品牌替换是原地 asar
补丁(不 extract/repack)。

## 7. 验证(不过不发)

```bash
mkdir -p /tmp/arm-test
tar xzf builder/out/<版本>/ai-shell-linux-arm64.tar.gz -C /tmp/arm-test
xvfb-run -a bash builder/verify/verify.sh /tmp/arm-test/linux-unpacked
```

- 无显示服务器:全程 `xvfb-run -a` 包裹(报 `Trace/breakpoint trap` 基本就是缺它);
- **xvfb-run 与 `--offline`(netns)冲突**:X socket 在 netns 里不可达。
  离线验证要拆开:`xvfb-run` 跑在线部分,`--offline` 单独裸跑(不包 xvfb);
  沙箱环境若禁止 `unshare --net`(需 CAP_SYS_ADMIN),这是**环境限制而非
  构建缺陷**,结果里如实标注即可;
- asar 内容不要只信 asar CLI 的 extract(读写对称错误会自洽)——verify
  已内置 Electron 原生读取 + integrity SHA256 审计双保险。

## 8. 安装合同:verify 全绿 ≠ 装得上

**必须在同架构真机上把安装链路走完**(alpha.7 实测三连坑,全部只有这一步
能暴露):

1. **tar 顶层目录名**:install.sh 的合同是固定 `linux-unpacked/`(解压、
   launcher 查找、图标路径、pgrep 模式全部硬编码)。x64 的 electron-builder
   输出恰好叫这个名,**arm64 输出叫 `linux-arm64-unpacked`**——builder 的
   `renameArtifact` 已在打 tar 前做目录规范化,升级 builder 前的老产物要
   注意这个坑;
2. **命令名冲突**:机器上若预装了同名命令(实测遇过 17MB 的 Go 二进制冒名
   `aishell`),会抢占安装结果。排查第一步:`readlink -f $(which aishell)` +
   `file` 看真身;Go 伪版本格式(`v0.0.0-20260807...`)是指纹;
3. **端口占用**:`aishell web` 默认端口若被机器上常驻服务占了会 EADDRINUSE
   (launcher 已改默认 `--port 0` 由 OS 分配)。

安装链路验证(模拟 OBS 分发):

```bash
# file:// 当桶,跑通 install.sh 全流程
bash builder/install/install.sh   # AISHELL_BUCKET_BASE=file:///tmp/arm-test-dist 前置
aishell --version
aishell web & curl -sI http://127.0.0.1:<port>   # HTTP 303/401 = 鉴权流正常
```

## 9. 发布(等明确指令)

验证全绿即停。上传 OBS 用 `hcloud obs`(禁 obsutil/SDK),传版本目录必须
同步 `latest/`,文件必须 `-acl=public-read`。双架构版本目录里放两套文件
(x64 + arm64 并存,install.sh 按 `uname -m` 自动挑)。**打包和上传必须等
用户明确指令**——这条不因本文档存在而豁免。

## 10. 环境层坑速查(全部实测)

| 坑 | 症状 | 一句话处置 |
|---|---|---|
| Node 包名说谎 | tar 包解出 v22 | sha256 对表 + 解压后 `--version` 双确认 |
| PATH 真文件遮蔽 | 装了新 Node 还是旧版本 | `ls -la` 看遮蔽物,真文件先备份再换软链 |
| nspr 装完无效 | 还是 `libnspr4.so not found` | `ldconfig` 刷新缓存 |
| wheel 变体不符 | lxml 构建失败 | platform tag 与 lock **逐字符**对死 |
| wheel cp 版本错 | 装上但运行时缺 | `--python-version 3.12 --only-binary=:all:` |
| musl 变体缺 | `keyring-linux-arm64-musl not in store` | `pnpm add` 补装(npm tarball 兜底) |
| GitHub 大文件截断 | sha256 对不上 | wget 重试,**以校验和为完成标准** |
| 无 X server | `Trace/breakpoint trap` | `xvfb-run -a` |
| xvfb × netns 冲突 | 离线验证起不来 | 拆开跑;沙箱禁 unshare 属环境限制 |

## 11. 三条流程铁律

1. **worktree 里的修复必须当场固化进 D-set 补丁**。每改一处 worktree 代码,
   同步问一句"这个改动活在哪个补丁里?"——裸改动会在下次 dset apply 重建
   worktree 时无声消失,"上次明明能过"的诡异故障就是这么来的;
2. **日志成功 ≠ 产物正确**。验收要验落盘的产物,用独立于生产方的工具
   (Electron 原生读取 / sha256 审计);
3. **二进制格式 bug 用最小复现定位**。大系统里找不到的错位,构造 3 文件的
   mini 样本十分钟就能暴露规律。
