# AI Shell linux-arm64 构建指南

> 读者:在原生 arm64 机器上搭建 AI Shell 构建环境、出 `linux-arm64` 包的同事。
> 基线:openEuler 22.03 LTS(aarch64,glibc 2.34)。首次实战:0.0.1-alpha.7,
> 在线验证 14/14 + CLI 电池 24/24 全绿;二次实战:0.0.1-alpha.8(D10 菜单
> i18n + D11 自绘 chrome 入包),14/14 + 25/25;三次实战:0.0.1-alpha.11
> (D12 + 插件线 0.0.3/MCP 0.0.4,首上 OBS),14/14 + 25/25。
> 姊妹文档:[builder/BUILD-LINUX.md](../builder/BUILD-LINUX.md)(x64 机经验与镜像预取总论)、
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

mkdir -p /root/tools/node24 && tar xzf /tmp/node24.tar.gz -C /root/tools/node24 --strip-components=1
# ⚠️ 装 /root 下,别装 /opt:本沙箱升级重建时只有 /root 持久化,/opt、
#    /usr/local、dnf 系统目录全部回镜像初始态(三次实测)。装 /opt 的
#    node24 在一次环境升级后就没了。pnpm 装在此 node 前缀下随之持久化。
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

**插件仓 pin 更新后的闭包缺口(实测,比 musl 更隐蔽)**:dist 仓
`builder/payload/in/` 里 vendored 的插件 tgz 升版后(如 MCP 0.0.1→0.0.4),
新 tgz 的**传递依赖**也要在插件仓 store 里,而插件仓没有任何包引用它们
——`pnpm install` 判定"无事可做",1 秒结束,什么都不补。构建时
closure.mjs 报 `closure package not in store: @modelcontextprotocol/node`。
诊断与补法(通用流程):

```bash
# 1) 看新 tgz 要什么(注意 semver 范围,latest 未必满足 ^)
tar xzf builder/payload/in/<新包>.tgz -C /tmp/p && cat /tmp/p/package/package.json
# 2) 对照 store 找缺谁
ls ../aishell-dsh-plugins/node_modules/.pnpm/ | grep -F <依赖名>
# 3) 从 npmmirror 拉 tgz(SCOPED 包 URL 的斜杠要转义成 /-/,不能原样拼)
#    并递归补齐传递依赖;版本必须满足 ^ 范围(npm view versions 挑)
# 4) 按 pnpm store 布局放入: <scope>+<name>@<ver>/node_modules/<scope>/<name>/
# 5) 重跑 closure 单独验证(比整链构建快得多):
rm -rf builder/payload/out && node builder/payload/closure.mjs --target linux-arm64
```

alpha.11 实测:`@modelcontextprotocol/node@2.1.1` 连带 `hono@4.13.13` +
`@hono/node-server@1.19.9`(注意 ^1.19.9 时 latest 2.1.5 **不**满足,要挑
1.x 最新)三个包手放入 store 后 closure 通过(8 插件 + 26 闭包,+2 与提交
说明吻合)。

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

**构建前必做:x64 侧同步检查(双架构一致性)**。本机是三仓独立
clone,不会自动跟随 x64 构建机的进度;x64 侧换了 payload 钉定
(插件 tgz / MCP server 版本)或修了 preinstall/构建脚本后,这里
若不拉最新,会打出**插件版本与 x64 不一致的分裂产物**——不报
错、不失败,静默分裂,最隐蔽。

两类 payload 内容的到达路径不同,检查侧重也不同:
- **7 个 aishell 插件 tgz**:作为二进制提交在 dist 仓 `twb` 里,
  下面的 fetch + ff 一步到位,**无需单独对齐**;
- **MCP server tgz**:同样提交在仓里,但它是从 npm registry
  `npm pack` 来的(服务器仓自管发布),版本决策最容易在两端
  脱节(x64 侧刚决定钉新版本、arm 侧还不知情),所以单独核对。

检查三步:

```bash
cd /root/project/aishell-dsh-desktop
git fetch origin && git status -sb        # 看 twb 是否落后 origin/twb,落后则 git merge --ff-only
git log -1 --oneline                      # 记下本次构建的 commit(发布说明里要写)
grep -A2 'mcp-huaweicloud-ops-deploy' builder/payload/in/PAYLOAD-IN.md | head -3
# 对照 x64 侧发布说明钉的版本;不一致 = 还没同步,先 fetch 再说
```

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
- 构建失败先看 `builder/out/build-log.txt` 的步骤行,定位卡在哪一步;
- **payload 复用前先对 sha(alpha.12 实测抓到)**:`ensurePayload` 的 stale
  检测只比对 preinstall 脚本——上游把 `payload/in/` 的 tgz **同版本号重切**
  (文件名不变、内容变,如 alpha.12 的 "rebuilt clean from merged main")
  时,out/ 会静默复用旧内容,**构建全程不报错,产物打进旧插件**。日志里的
  "reusing existing builder/payload/out" 本身无对错,先比对再说:
  ```bash
  for f in builder/payload/in/*.tgz; do n=$(basename "$f")
    cmp -s "$f" "builder/payload/out/$n" || echo "stale: $n"; done
  # 有 stale 行 → rm -rf builder/payload/out && node builder/payload/closure.mjs --target linux-arm64
  ```

**远端补丁链更新后(尤其上游重写了早期补丁)**:worktree 若停留在旧补丁
状态,新补丁会 `patch does not apply`(实测:alpha.8 时上游的 D11 提交顺带
重写了 D10,我们的 worktree 还带着旧版 D10 的测试文件,D11 的 spec hunk
就对不上了)。处置:把 worktree 的 tracked 文件重置回 pristine,让构建器
重放全链——

```bash
git -C ../aishell-base-worktree checkout -- .
# node_modules、冷缓存、.env 等未跟踪资产不受影响
```

**手改 .patch 文件**(往补丁里加行时):hunk 头 `@@ -a,b +c,d @@` 的新旧行
数必须与实际的 +/-/context 行数一致,差一行 `git apply` 就报
`corrupt patch at line N`。改完务必在 pristine 基线上把整条补丁链
`git apply` 一遍(临时 `git worktree add` 一个底座 tag 副本即可)。

arm64 构建链代码现状(都已入库,无需手改):D9 补丁覆盖 Linux ELF 的 pnpm
入口替换;`desktopTargetPlatform` 的 arm64 映射已在 linux-support 补丁;
`findUnpackedApp` 识别 `linux-arm64-unpacked` 目录名;品牌替换是原地 asar
补丁(不 extract/repack)。

品牌替换为什么必须是原地补丁(alpha.7 复盘,三层坑,层层反直觉):

1. `execSync(shell:true)` 把 `**/*.{node,dylib,dll,so,exe}` 花括号展开成
   多个词,而 asar CLI 的 commander 5.1.0 **同名 flag 只保留最后一个**,
   剩余模式词沦为位置参数——repack 输出落进了 dist 仓根的垃圾文件
   `**/*.dll`,真 asar 一个字节没动,构建日志却照打"成功"(它数的是内存
   变量)。铁证:仓根出现名为 `**` 的目录,时间戳与构建时刻一致;
2. 即便参数没被 shell 吃掉,repack 也复现不了官方 unpack
   split——electron-builder 的 beforePack 钩子**动态**展开 office 依赖树
   (12520 个文件),任何静态 glob 都追不平;错的 split 实测把 asar 从
   135MB 撑到 378MB(写宽了)或缩到 9.4MB(digest 布局漂移);
3. 原地补丁的字节布局公式是 `8 + headerSize + offset`——
   `filesystem.headerSize` 不含文件头 8 字节 sizePickle 前缀。写偏 8 字节
   时**读写对称、自洽地错**(补丁写歪了、校验读也歪,内容看着是对的),
   只有换独立读取方(Electron 原生 asar 读取 / header integrity SHA256
   全量审计)才能暴露——当时 12107/12115 个文件哈希全挂而 main.js
   "看似正常"。

定位方法:构造 3 文件 mini asar(package.json + main.js + svg)复现,十分钟
暴露字节偏移规律;大系统里找不到的错位,缩小系统再找。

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
  已内置 Electron 原生读取 + integrity SHA256 审计双保险;
- **smoke 180s 超时先查 app 日志里的安全检查**:`.credentials.yaml is
  readable beyond its owner (mode 750)` 是产品**故意**的拒绝启动(凭据
  文件权限超过 600)——开发机上跑过旧版测试留下的凭据文件可能带着 750,
  新包验证时炸 smoke。`chmod 600 ~/.aishell/.credentials.yaml` 即过(alpha.11
  实测:11 个插件连锁 waiting 的根因全是它一个)。
- D17 起电池含 close-quits 检查,需要 `python-xlib`——注意**双解释器陷阱**:
  dnf 的 `python3-xlib` 装给系统 3.9,而 PATH 的 `python3` 是 /usr/local 的
  3.11,两边都要能 `import Xlib`(restore 脚本已含此双保险;缺了电池不挂,
  但会跳过 close 检查并提示);
- **电池中途 shell 报错 ≠ 产物问题(alpha.12 实测)**:桌面 14 项全过之后
  脚本以 `CLI_LAUNCHER: unbound variable` 中止——exit 1 但没有任何
  FAIL 行。那是 verify.sh 自己的 bug(D13 把 proxy 段加在了变量定义之前,
  set -u 下 use-before-define;修复 7883db8)。判别法:中止行以 `FAIL:`
  开头 → 产物问题,查 app 日志;是 unbound variable / syntax error 一类
  shell 错误 → 脚本自身,修脚本重跑,别动产物。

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
   `file` 看真身;Go 伪版本格式(`v0.0.0-20260807...`)是指纹。改名有现成
   幂等脚本 `builder/install/free-aishell-name.sh`(ELF 魔数校验、同步改
   环境脚本引用、看门狗协作重启 skill-hub)。⚠️ 该脚本要 kill 并重启
   skill-hub,而**网页终端的 PTY 主端由 skill-hub 持有——在网页终端里跑
   会杀死自己所在的终端**(现象:第 3 步警告后终端死掉,"卡住")。脚本已
   内置 setsid 脱离会话逻辑:需要重启时自动转入后台执行,日志在
   `/tmp/free-aishell-name.*.log`,跑完 tail 看结果;
3. **端口占用**:`aishell web` 默认端口若被机器上常驻服务占了会 EADDRINUSE
   (launcher 已改默认 `--port 0` 由 OS 分配)。
4. **PATH 的三层真相**(实测排障结论):安装器**确实**写了 rc 文件并当场
   export,但 `curl | bash` 是子进程,**物理上改不了父 shell 的环境**——
   当前终端要么手动 export 要么重开;新终端对 bash 生效;"x64 机器没这
   问题"多半是 Debian/Ubuntu 的 skel `.profile` 本来就自动加
   `~/.local/bin`(发行版的功劳,不是安装器的)。真缺口是 zsh:它不读
   `.profile`/`.bashrc`,早期安装器只写 bash 文件,zsh 用户连新终端都
   找不到命令——现在 ensure_path 按 `$SHELL` 分发(zsh → `.zshrc`,
   fish → `fish_add_path`),装完打印明确的"当前终端请 export"提示。

安装链路验证(模拟 OBS 分发):

```bash
# file:// 当桶,跑通 install.sh 全流程
bash builder/install/install.sh   # AISHELL_BUCKET_BASE=file:///tmp/arm-test-dist 前置
aishell --version
aishell web & curl -sI http://127.0.0.1:<port>   # HTTP 303/401 = 鉴权流正常
```

## 9. 发布(等明确指令)

验证全绿即停。上传 OBS 用 `hcloud obs`(禁 obsutil/SDK),传版本目录必须
同步 `latest/`,文件必须 `-acl=public-read`——**这不是提醒,是硬约束:桶上
挂着 Deny 策略(2026-10-19 起),不带 `-acl=public-read` 的上传会被服务端
403 直接拒收**(那次事故:arm 侧漏了该旗标,feed 静默变私,用户升级弹窗
报 exit 1)。忘带旗标 = 上传当场失败,改旗标重传即可,不会污染线上。
**大文件(>50MB)必须加 `-threshold=419430400`**:hcloud 的分段上传通道
不在 Initiate 请求上带 acl 头,同一策略会把 >50MB 的上传 403 拒掉,加该
旗标走单请求通道即正常(release.sh 已内置,手工传同样要带)。

**各架构只管自己的产物(own-arch 模型,2026-10-20)**:arm 侧 publish 传
自己的 arm64 tar/sidecar 进版本目录和 `latest/`,feed 走 publish 的合并
逻辑(后发方自动吸收先发方 target)。**不要替 x64 传任何文件**,也不要
期待 x64 替你传——latest 里自己的架构文件是自己的责任。对方未发时
latest 就是单架构 feed,属正常中间态,不是事故。
双架构版本目录里放两套文件
(x64 + arm64 并存,install.sh 按 `uname -m` 自动挑)。**打包和上传必须等
用户明确指令**——这条不因本文档存在而豁免。

A3 自更新器的新发布合同(alpha.15 起)——每次发布多一个 `update.json` feed:

- 构建器写出的是**单架构** feed(`builder/out/<版本>/update.json`,只含
  本次 target);
- 双架构合并:先从 OBS 版本目录拉另一架构已传的 feed,同版本吸收其
  target(**保留先发者的 releasedAt**),再回传版本目录——cli.mjs 的合并
  逻辑只在本地存在先发 feed 时生效,单架构构建机必须先拉;
- `latest/` 从两件变**三件**:tar + sha256 + update.json;
- 发布终检把**两个架构**的 latest sha 都对一遍版本目录(alpha.12 实测:
  latest 的 x64 停在旧版——latest 是双架构共享频道,任何一方都可能漏
  同步;alpha.15 复查时对方已同步)。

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
| **环境被外部重置**(沙箱升级重建) | node 回 v22、`libnspr4.so not found`、`xvfb-run: No such file` 三连挂 | 跑 `bash /root/restore-build-env.sh`(持久化在 /root 的一键恢复:软链/dnf 包/ldconfig/凭据与 SSH 权限,幂等);**每次开构建前 `node --version` 体检** |
| 凭据文件权限宽 | smoke 180s 超时,app 日志见 `mode 750` | `chmod 600 ~/.aishell/.credentials.yaml`(产品故意的安全行为) |
| 插件 pin 升版,传递依赖缺 | `closure package not in store: <新依赖>` | 见 §4 闭包缺口流程(tgz 手放入 store) |
| payload 同版本重切 | 构建正常但打进旧插件(无报错) | 构建前 in/out tgz 逐个 `cmp`,stale 清 out/ 重生成(见 §6) |
| verify.sh 自身 bug | 电池 N 项绿后 shell 报错中止,无 FAIL 行 | unbound/syntax=脚本问题,修脚本;`FAIL:` 行才是产物问题 |
| 环境重置后 mode 假改动 | 几十个文件 M 挡 ff-merge | `git diff --numstat` 全 0 确认纯 mode 后 `git checkout -- .` |

**持久化边界(环境层关键知识,2026-10-16 确认)**:沙箱升级重建时只有
`/root` 存活——三仓、worktree、冷缓存、pnpm store、`/root/tools/node24`
都在其中,升级后原样可用;`/opt`、`/usr/local` 软链、dnf 系统包、
`~/.aishell/.credentials.yaml` 的权限位、SSH key 权限位会回初始态。
`/root/restore-build-env.sh` 把这些一次性修齐(破坏-恢复实测通过:
删软链→重建,凭据 750→600,dnf 缺包幂等补装)。

## 11. 八条流程铁律

1. **构建前先做 §6 的 x64 同步检查**。本机三仓独立 clone,
   x64 侧的 payload 钉定变更(preinstall 修复、插件/MCP 版本)
   不会自动到达这里;不检查就构建 = 静默打出与 x64 插件版本
   不一致的分裂产物,不报错、不失败,只在用户侧表现为
   "同一个 alpha 号两台机器行为不同"。
2. **worktree 里的修复必须当场固化进 D-set 补丁**。每改一处 worktree 代码,
   同步问一句"这个改动活在哪个补丁里?"——裸改动会在下次 dset apply 重建
   worktree 时无声消失,"上次明明能过"的诡异故障就是这么来的。活案例:
   `desktopTargetPlatform` 的 arch 映射,首次构建时只在 worktree 手修
   (当时初版 linux-support 补丁只改了 platform 没改 arch),alpha.7 蒙混
   过关;alpha.8 重置重放补丁链,冒烟测试 `assert 'arm64' !== 'x64'`
   当场复发——规则本身犯过规则警告的错,靠重放才抓回来;
3. **日志成功 ≠ 产物正确**。验收要验落盘的产物,用独立于生产方的工具
   (Electron 原生读取 / sha256 审计);
4. **二进制格式 bug 用最小复现定位**。大系统里找不到的错位,构造 3 文件的
   mini 样本十分钟就能暴露规律。

5. **rebase 前先提交本地工作**。工作区裸改动去 rebase 远端新提交是自找
   冲突;先 commit(哪怕是 WIP),rebase 就只剩自动重放。arm64 线多次
   rebase 远端(D10、D11、launcher 端口修复)全因本地已提交而零冲突。

6. **给 CLI 传重复 flag 前先查它的解析行为**。commander 5 的同名 flag
   只留最后一个(见 §6 品牌替换第一层坑);起个 3 行 `program.parse` 测试
   脚本验证,比读源码快。"工具静默吞参数"这类行为是三层坑的地基。

7. **`pnpm install` "Done in 1s" ≠ 补齐了依赖**。插件仓不引用的传递
   依赖,vendored tgz 升版后要靠 store 直查(`ls node_modules/.pnpm/`)——
   1 秒结束只是"你声明的依赖都好了",不是"closure 需要的都在"。构建失败
   先分辨**环境层**(node 版本/库缺失/工具没了)还是**代码层**:alpha.11
   一天内三连挂(v22、libnspr、xvfb)全是沙箱被外部重置,一次 `node
   --version` + `which xvfb-run` 体检能提前十分钟发现。

8. **发布校验的是整个频道,不止自己这一架构**。latest/ 与 update.json
   都是双架构共享物:任何一方漏同步,用户侧就是"同版本号、两架构不同
   内容"(alpha.12 实测 latest 的 x64 停在旧版)。发布终检把两个架构的
   latest sha、feed targets 都对一遍版本目录;发现对方落后,明确告知,
   别默认"他传过了"。
