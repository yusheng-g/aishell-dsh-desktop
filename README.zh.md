# aishell-dsh-desktop — AI Shell 发行仓

本仓是官方 DeepSeek Harness 桌面版(`deepseek-ai/deepseek-harness`)之上的
**AI Shell 发行仓**:从纯净官方 tag 构建华为云 AI Shell 产品,不 fork 官方
打包链。

[English](README.md) | 中文

设计方案:[AI-Shell-Plan.md](AI-Shell-Plan.md) ·
A1 构建器设计:[docs/a1-builder-design.md](docs/a1-builder-design.md)

## 我要改…… —— 改动路由表

一张表回答所有"改哪里、怎么生效、怎么验证"(方案 §9):

| 我要改…… | 动哪 | 怎么生效 | 验证 |
|---|---|---|---|
| 品牌 / 文案 / 图标 | `assets/` | 重打包 | verify.sh 品牌 |
| 插件功能 | 插件仓 → PR → 合入 | tgz 钉定进 `builder/payload/in/` → 重打包 | verify.sh 预装 |
| 合规配置(遥测等) | `builder/preinstall/`(首启时写 profile patch 层) | 重打包 | 抓包检查(CI) |
| 预装行为 / 闭包 | `builder/preinstall/`、`builder/payload/` | 重打包 + 新用户目录首启 | verify.sh 预装 |
| 预览版弹窗抑制 | `aishell-preinstall.mjs` `writeWelcomeSuppression`(版本字面量——官方 bump `WELCOME_NOTICE_VERSION` 时同步改) | 重打包 | verify.sh cli welcome 检查 |
| 平台支持 | `builder/dset/linux-support.patch`(升 tag 时 rebase) | 重打包 | verify.sh |
| 底座升级 | `builder/dset/MANIFEST.md`(钉定)→ rebase 补丁 → 重打包 | 重打包 | verify 全套 |
| 插件管理边界(内化) | `builder/dset/internalize-plugins.patch` + `builder/preinstall/aishell-preinstall.mjs`(stamp 选中态校验) | 重打包 | verify.sh internalize/restore 检查 |
| 安装器行为 | `builder/install/install.sh` | 发布 | 损坏包拒绝冒烟 |
| CLI 启动器 / 双 profile 预装 / 漂移健康检查 | `builder/launcher/aishell` + `builder/preinstall/aishell-preinstall.mjs`(门卫复用同一模块) | 重打包 | verify.sh cli-form 检查 |

## 构建产物

发版只有一个入口:[docs/release-runbook.md](docs/release-runbook.md) ——
`bash builder/release/release.sh all <V>`(check → build → battery →
publish,跑前先读它的电池段)。下面的手动步骤是**调试路径**——用于单独
检查链上的某一环,不是发版流程。

前置条件(一次性):同级目录有底座仓克隆(`deepseek-harness`,已拉上游
tag)和插件仓(`aishell-dsh-plugins`),并按
[builder/BUILD-LINUX.md](builder/BUILD-LINUX.md) 完成镜像预取——官方链的
node/python/wheels 三类下载不走镜像变量,预取进内容寻址缓存才能在国内
网络确定性构建(有缓存约 10 分钟;无缓存首次约 40 分钟且看网络脸色)。

```bash
node builder/payload/closure.mjs                # ① 可选:手动重新生成插件 payload。
                                                  #    cli.mjs 会自动跑它([2/5] payload 步),
                                                  #    只有想在不完整构建的情况下拿到闭包
                                                  #    digest/manifest 时才需要手动跑。
                                                  #    换插件 pin(builder/payload/in/)后
                                                  #    要核对再生成产物:closure.mjs 自己会
                                                  #    清空 out/(alpha.11 教训已治本),但
                                                  #    cli.mjs 的复用判定只盯预装器源码——
                                                  #    拿不准时把 in/ 的 tgz pin 与
                                                  #    payload/out 逐个 diff。
node builder/cli.mjs --dist 0.0.1-alpha.1       # ② 构建(版本号按发布阶梯;
                                                  #    arm64 加 --target linux-arm64,
                                                  #    见 docs/arm64-build-guide.md)
bash builder/verify/verify.sh <解压目录>         # ③ 在线验证(34 项:
                                                  #    11 项存量 + 3 项 internalize + 2 项 restore)
bash builder/verify/verify.sh <解压目录> --offline   # ④ 断网验证(13 项——3 项 RPC
                                                  #    线上检查在 netns 隔离下跳过)
```

支持的构建目标:`linux-x64`(默认)与 `linux-arm64`(在原生 arm64 机器上
构建并验证——不做交叉编译,与上游"每个架构一台原生机"的矩阵一致)。
Windows 包在 Windows 机器上构建。macOS 包(`mac-x64` 首发,Intel Mac)产出
unsigned dmg(ad-hoc 签名),payload/版本身份同样预链密封——在 Mac 真机
按 [docs/mac-build-guide.md](docs/mac-build-guide.md) 构建;首机构建待完成。
arm64 环境配方与首次实战经验见
[docs/arm64-build-guide.md](docs/arm64-build-guide.md) 和
[builder/BUILD-LINUX.md](builder/BUILD-LINUX.md)。

从上一版本升级的路径单独跑——`verify.sh <解压目录> --previous <旧解压目录>`
(累计 19 项)——覆盖由旧 payload 播种的 profile。

第 ② 步**原样驱动官方打包链**(纯净 tag → 官方构建脚本 → electron-builder),
只追加两处设计验证过的安全注入:

- **Payload**——华为云插件集的完全自包含离线闭包
  (`resources/aishell-payload/`),首启时由预装器在官方 profile 初始化锁内
  完成安装;
- **壳层品牌替换**——产物 asar 内的 locale 字符串、欢迎页字标、图标
  (digest 保护区之外的壳层)。

输出:`builder/out/<dist>/ai-shell-<platform>.<form>`,附 `.sha256` 校验
文件——**目录即版本、文件名固定**,与 OBS 布局
(pkg/<版本>/ai-shell-<平台>.<form>)同构,发布即整目录拷贝;form 是
各目标的产品形态(linux-x64 为 AppImage,linux-arm64 为 tar.gz,win
为 exe,mac 为 dmg)。底座
tag 记录在 payload manifest 与构建日志中。

构建机配方(国内网络):[builder/BUILD-LINUX.md](builder/BUILD-LINUX.md)——
按内容寻址缓存做镜像预取,让打包链确定性可重跑。

发布操作(构建 → 验证 → 发布):[docs/release-runbook.md](docs/release-runbook.md)——统一入口,五个子命令。

## 目录结构

```
builder/
  cli.mjs             # 构建编排:dset 应用 → 官方链 → 产物后处理
  dset/               # 相对钉定官方 tag 的十五个单点补丁
    apply.sh          # 准备纯净 tag 工作树并贴上全部补丁(幂等)
    MANIFEST.md       # D-set 审计:官方源码偏差全量清单,计数 = 17
  payload/
    in/               # 来自插件仓的钉定插件 tgz(输入契约)
    closure.mjs       # 离线闭包生成器(store 解析、peer 铁律、digest)
    test-offline.sh   # 离线 dry-run:全新 HOME + 官方 pnpm 11.7 + 锚定 peers
  preinstall/         # 随产物 extraResources 分发的预装器(stamp 铁律)
  install/install.sh  # 终端用户一键安装器(OBS 通道,sha256 强校验)
  verify/verify.sh    # 方案 §4 检查 1-4 的单脚本(含 --offline 断网模式)
  out/                # 构建产物(gitignored)
assets/               # 品牌资产:图标、欢迎页字标
docs/                 # 设计文档
```

合规内容(遥测禁用)由预装器在首启时生成为 profile patch 层——
**刻意不设**静态合规目录。

## D-set:十八处可审计的源码偏差

对官方源码的每一处改动都是最小单点补丁,全量枚举于
[builder/dset/MANIFEST.md](builder/dset/MANIFEST.md):

| # | 补丁 | 要点 |
|---|---|---|
| D1 | linux-support | Linux 打包链 + 平台类型 |
| D2 | home-dir | 用户数据落在 `~/.aishell` 而非 `~/.dsh` |
| D3 | welcome | 禁用欢迎页;启动只读 locale |
| D5 | preinstall-entry | profile 初始化锁内的离线 payload 安装 |
| D6 | windows-brand | Windows 品牌:NSIS 字符串、locale、欢迎页字标、安装器资产(exe 内嵌,产物级替换够不着) |
| D7 | internalize-plugins | 预装的 `@huaweidevtools/*` 集合在 Plugins 页隐藏,写路径一律拒绝(`management-required`) |
| D8 | identity-isolation | 运行时身份隔离:`app.setName('AI Shell')` + `aishell://`(单实例锁与 URL handler 绝不与官方桌面端共享) |
| D9 | windows-pnpm-js-entry | Windows + Linux:`runPnpm` 在 `npm_execpath` 指向原生 pnpm 二进制(`.exe` / ELF)时改用 `bin/pnpm.mjs` |
| D10 | linux-menu-i18n | Linux 原生菜单中文化:右键菜单 + 页面内应用菜单的退出文案——Chromium 在 Linux 上只发英文(菜单栏文案随 D11 退场) |
| D11 | linux-chrome-theme | Linux 自绘窗口外观:Windows 的标题栏机制(隐藏系统栏 + overlay、页面内菜单、量色同步)接到 Linux,标题栏和菜单栏跟随应用内主题 |
| D12 | aishell-command | 三平台自动装 `aishell` 命令:Windows 经 NSIS 写 PATH,macOS 经 install.sh 装符号链(`/usr/local/bin` 可写直装,否则 `~/.local/bin` 同 Linux);"管理 dsh 命令"菜单项全平台撤掉(该菜单在 AI Shell 产物里指向坏模板,且与发行版自装命令职责重叠) |
| D13 | workspace-proxy | `--proxy-auth` 条件闸:华为云 Workspace 反向代理剥 Set-Cookie 的场景下跳过 Cookie 鉴权与浏览器信任栏(保 Host 白名单),CLI 传参才生效——本地直连与桌面 App 路径不变 |
| D14 | mandatory-policy-off | `DSH_DESKTOP_MANDATORY_UPDATE_DISABLED=1` 让产物 manifest 不再内嵌强制更新策略——发行版自带更新器(A3),不应焊死一个会被运行时反复探测的策略源 |
| D15 | first-party-update-menu | Application 菜单的"Check for Updates…"改问发行版自有更新器(A3),不再走哑火的官方链——异步执行,菜单不阻塞;只告知不安装,安装永远由用户发起(`aishell upgrade`);rev11(mac 首发)在产物内无启动器时把下载动作降级为手动下载提示;rev13(macOS)把升级全程搬进应用内:钉版复查 + 断点续传下载 + 流式 sha256 校验(osascript 通知),再由更新模块的 `darwin-install` 子命令在干净退出后完成挂载/替换/重启;Linux/Windows 保留剥离产物的手动下载降级;rev17(2026-11-23)修好 Windows「下载更新」死点击:Host 准入锁只排空写请求并加 5 秒上限(常开 deeplink SSE 不再占锁),lock 失败会解锁 Host,交接失败走标准弹窗可见,不再只写 console.error |
| D16 | dialog-lifecycle | 对话框生命周期加固:输入解除幂等覆盖全部关闭路径(destroy() 旁路曾让父窗口输入被永久阻塞);页面永不就绪的对话框按显示定律 + 10 秒兜底自毁,不再作为隐形模态吞掉输入;两者均为底座潜在缺陷,被 A3 弹窗频率触发现形。rev3:更新内容弹窗的正文块改为内部滚动(`max-height: min(420px, 50vh)` + `overflow-y: auto`,卡片 flex 列布局,按钮区钉底)——十几条 changelog 不再把整张卡片拉向视口上限 |
| D17 | linux-close-quits | Linux 点 X 直接退出:官方"关窗即隐藏到后台"在 Linux 没有任何回来通道(托盘/隐藏提示都是 Windows 专属),隐藏窗在用户眼里就是"窗口没了进程还在";改为走 App 自带退出链,运行中任务的确认弹窗照旧保留 |
| D22 | deeplink-host-delivery | `aishell://` 深链宿主投递:OS 交接(scheme 注册、argv/open-url/second-instance 三个入口、单实例 exit(0))原样抵达 Host 的 `deepLinks` 服务——宿主永不解析;Linux 打包形态走 socket 快路径,热点击不经第二个 Electron 进程直达运行中的 App,helper(.desktop 的 Exec 目标)负责 socket 命中与冷启动 spawn 的分流 |

跟随官方演进 = 拉新 tag → `apply.sh`(某个补丁失败就单独 rebase 它)→
重新构建。每个补丁在官方吸收对应能力后独立删除。

## 插件 payload 契约

- 输入:`aishell-dsh-plugins/packed/aishell/*.tgz`(tgz 生产归插件仓,
  本仓只在 `builder/payload/in/` 钉定副本);
- 离线铁律:所有 registry range(插件互依、外部依赖、平台子包)经
  workspace overrides 钉到 payload 内 tgz;pnpm 11.7 的 `--offline`
  不读缓存;
- peer 铁律:所有 `@deepseek-ai/*` 包对产物内官方树解析(绝不进
  payload),插件与 Host 永远同版本——无双版本分裂。

## 安装 / 卸载(终端用户)

```bash
# 一键安装(从 OBS latest 通道下载,解包前校验 sha256,配置 aishell 命令与
# 应用菜单项,装完启动应用:curl 管道形态直接拉起;交互运行会问一句
# "Start AI Shell now?",回车即启动;无桌面的服务器打印网页版用法指引、
# 不启动任何东西;升级时检测到正在运行的实例会先询问):
curl -fsSL https://aishell.obs.cn-north-4.myhuaweicloud.com/pkg/install.sh | bash

# 一键卸载(移除应用、启动器、菜单项与 PATH 配置;删除 ~/.aishell 用户数据需
# 两步确认——同意后第二问列出将失去的内容并要求输入 yes;拒绝或未应答
# 则保留;--purge-data 跳过两问直接删):
curl -fsSL https://aishell.obs.cn-north-4.myhuaweicloud.com/pkg/uninstall.sh | bash
```

无桌面服务器:安装器会对照解压后的二进制检测缺失的 Electron 运行库
(无桌面镜像普遍缺的 GTK/NSS/ALSA 链),并用系统包管理器(apt / dnf /
yum)自动补装。有 root 直接装;没有可用 sudo 时打印精确的手工安装命令,
安装本身照常完成。

## `aishell` 命令(CLI 形态)

PATH 上的 `aishell` 命令是 **CLI 入口**(方案 §1.5,路线 A5)——与官方
DSH 在 macOS 上对 `dsh` 的分配同构(PATH 命令 = CLI,桌面走图标/菜单)。
桌面 GUI 不再从命令启动:从早期 alpha 升级会把 `aishell` 从桌面程序改绑
到 CLI 启动器(行为变更,刻意为之,中英 README 成对说明)。

三个桌面平台都装这条命令:Linux 经 install.sh 符号链到 `~/.local/bin`,
Windows 经 NSIS 写入用户 PATH,macOS 经 install.sh 符号链(`/usr/local/bin`
可写则直装,否则 `~/.local/bin` 并写 shell rc)。macOS 上从更早 alpha
(菜单装的 `dsh`)升级的机器,安装器会按归属自动退役旧 `dsh` 命令。
**macOS 的 CLI `upgrade` 暂不支持**——在 mac 上执行会提示改走应用内菜单
升级(菜单升级链同样完成下载、校验与替换)。

```bash
aishell web                 # 启动 web profile:本地起网页 UI 服务
aishell acp                 # 启动 ACP stdio 服务(供编辑器/IDE 智能体集成;Linux)
aishell credentials status  # 查看已存的华为云凭据(另有 set/clear)
aishell --version           # 打印发行版版本号
aishell plugin --profile web add <包名>   # 官方 plugin 子命令(转发给 pnpm)
aishell --permission danger-full-access --huaweicloud-permission read-write web
                            # 声明本次启动的权限姿态(见下文)
```

**编辑器/IDE 智能体集成(ACP)**:`aishell acp` 通过 stdio 说 Agent Client
Protocol。把支持 ACP 的编辑器或客户端指到这条命令(`aishell acp`,等价于
`aishell --profile acp`);profile 首次使用自动装配,智能体以 `aishell-acp`
身份应答。品牌当前仅 Linux 生效:Windows/macOS 构建走源码级补丁品牌,
尚未包含 ACP 身份替换,那两个平台上的客户端仍会看到上游智能体名。

端口行为:`aishell web` 默认用系统随机空闲端口(启动器注入 `--port 0`——
与桌面形态同款机制——因此不会与同机的 dsh 沙箱或官方默认 3080 端口上的
任何服务相撞;实际地址在启动时打印)。用户显式传 `--port N` 时始终尊重。

### 无桌面与远程使用(服务器、ECS、SSH)

`aishell web` 不需要桌面环境——它就是个普通 HTTP 服务。下面这些是官方
web profile 自己的启动参数,启动器原样透传(完整列表看 `aishell web -h`):

- `--no-open` —— 不尝试打开浏览器(无桌面机器上的合理默认;SSH 下
  web 应用本来也会自动跳过浏览器)
- `--host <ip>` —— 绑定本机某块网卡的地址,而不是默认的 127.0.0.1。
  `0.0.0.0` 会被**上游故意拒绝**(等于把远程代码执行暴露给整个网络)——
  永远写具体地址(查本机地址一行命令:`hostname -I`,或 `ip addr`)
- `--port <n>` —— 固定端口,不用系统随机分配的
- `--trusted-host <权威>` —— 在 /api 浏览器信任围栏里放行一个非回环
  authority(写 host 或 host:port,可重复);通过绑定 IP/回环以外的
  途径访问服务时需要
- `--tls-cert <文件>` + `--tls-key <文件>` —— 用自己的证书链和(未加密
  的)私钥起 HTTPS;两个必须成对给出
- `--public-url <url>` —— 对外通告另一个根地址(比如在前缀剥离的
  HTTPS 反向代理后面)

**方式一 —— SSH 端口转发(推荐)。** 零新参数、零额外暴露:服务端
仍然只绑回环,你把它隧道回本地。

```bash
# 在你的笔记本上:
ssh -L 8080:127.0.0.1:8080 root@<服务器>
# 在服务器上:
aishell web --no-open --port 8080
# 然后在笔记本浏览器打开服务器打印的 URL:
#   http://127.0.0.1:8080/?token=…
```

**方式二 —— 服务器网卡直绑。** 适用于 SSH 隧道不便的局域网/虚拟机
场景。`--host` 填机器自己的内网地址——一行命令可查:`hostname -I`
(或 `ip addr`)。云服务器上,这个内网地址就是公网 IP 背后映射到的
那个地址:**绑内网地址,把公网地址交给 `--public-url` /
`--trusted-host`**——这样程序打印出来的 URL 就是公网、可直接打开的
形态。启动 URL 里带 token;非回环绑定时应用打印的明文 HTTP 警告是
认真的——网络不完全可信时务必上 TLS。

```bash
# 局域网(hostname -I 查到 10.0.0.7):
aishell web --no-open --host 10.0.0.7 --port 8080 --trusted-host 10.0.0.7:8080
# 云服务器公网直连,无代理(hostname -I 查到 192.168.0.151;
# 程序打印 http://120.46.149.9:8080/?token=…,直接复制可用):
aishell web --no-open --host 192.168.0.151 --port 8080 \
  --public-url http://120.46.149.9:8080/ --trusted-host 120.46.149.9
# HTTPS 变体(自有证书;经代理或域名):
aishell web --no-open --host 10.0.0.7 --port 8080 \
  --public-url https://app.example/ui/ --trusted-host app.example \
  --tls-cert ./server-chain.pem --tls-key ./server-key.pem
```

同样的这组参数也服务于下面描述的 proxy-auth 场景。

### 服务器上的华为云凭据(无表单环境)

凭据表单渲染在网页版输入区里——凡是浏览器页面不存在的地方
(`aishell acp`、`aishell --profile sdk`、CI 流水线),结构上就没有表单
可填。`aishell credentials` 命令就是这些"无表单环境"的凭据入口,写入
的凭据库与表单完全同一个:

```bash
aishell credentials set       # 终端上交互式逐项输入
aishell credentials status    # 查询已配置/未配置及所属账号
aishell credentials clear     # 移除已存的华为云凭据
```

`set` 先把密钥对送华为云 IAM 验证,通过后才落盘——输错或密钥已被
吊销会被直接拒绝,不会影响机器上已存的可用凭据。无法交互输入的
环境(CI)用管道喂入:第 1 行 Access Key,第 2 行 Secret Key,
第 3 行可选的 SecurityToken:

```bash
printf '%s\n%s' "$CI_ACCESS_KEY" "$CI_SECRET_KEY" | aishell credentials set
```

密钥**只经 stdin 进入**——绝不作为命令行参数(`ps` 和 `/proc` 会把
命令行暴露给同机所有用户),输入不回显,`status` 也从不打印密钥。
若 IAM 网络不可达,`set` 报告网络故障并什么也不写——绝不把可用凭据
说成无效。

### 代理环境(可选)

`aishell web --proxy-auth` —— 适用于华为云桌面 Workspace 反向代理环境:该类代理
会剥离 Set-Cookie 响应头,导致网页版 token→Cookie 交换失败。此标志条件性跳过
Cookie 认证和 /api 浏览器信任围栏(保留 Host 权威校验)。仅在代理环境使用;不加
此标志时认证行为与官方基线完全一致。Workspace WAF 仍是安全边界。

### 权限标志(启动姿态)

AI Shell 里有**两套互相独立的权限系统**,两个启动标志刻意分开命名——
`--permission` 管的是 AI 在**本机磁盘与 shell** 上能做什么(沙箱与审批姿态),
`--huaweicloud-permission` 管的是它对**华为云账号里的真实资源**能做什么
(创建/修改/删除)。声明了其中一个,对另一个没有任何影响:

```bash
aishell --permission <read-only|workspace-write|danger-full-access> <命令>
aishell --huaweicloud-permission <read-only|read-write> <命令>
```

- `--permission` 的取值是官方三级预设。默认即 `workspace-write`;
  `danger-full-access` 把本地沙箱完全打开(AI 可以读写执行任何东西、无需确认
  ——启动时会打印警告);`read-only` 则锁死沙箱姿态之外的一切写入。
- `--huaweicloud-permission` 取 `read-only`(内置默认——AI 只能查看云资源,
  不能改动)或 `read-write`(可以创建、修改、删除真实云资源——启动时会打印
  警告)。取值在内部归一为 `read_only`/`read_write`。
- 两个标志都支持 `--标志 值` 和 `--标志=值`,位置不限(子命令前后都行)。
  重复给出时以**最后一次**为准。取值非法或缺值是使用错误(exit 2),不会启动
  任何东西。
- 优先级:命令行标志 > 环境变量导出 > 内置默认。

设置权限姿态有**三个层次**,按"想让它维持多久"来选:

| 层次 | 生效范围 | 生命周期 |
|---|---|---|
| `--permission` / `--huaweicloud-permission` 命令行标志 | 本次启动 | 命令退出即失效 |
| 网页 UI 预设选择器 + `/permission` 命令 | 本次会话 | 会话日志记录;重启后回到默认 |
| `export DSH_PERMISSION_MODE=…` | 本机 | 直到从 shell 配置里删掉这行 |

两个启动标志由启动器本身消费——不会传给官方 CLI(官方解析器会把它们当未知
选项拒绝),也不会写进任何文件:声明的姿态随被声明的进程生灭。桌面(图标)
启动刻意没有标志通道——UI 就是它们的界面。

```bash
# 网页版,本次启动本地沙箱完全打开:
aishell --permission danger-full-access web
# 编辑器集成(ACP),仅允许读取本机:
aishell --permission read-only acp
# 服务器上的一次性任务,允许改动真实云资源:
aishell --huaweicloud-permission read-write headless "规划这次发布"
# CI 流水线:显式声明姿态,绝不依赖机器上的环境残留:
aishell --permission danger-full-access --huaweicloud-permission read-write \
  headless "把标签打到生产集群上"
```

**启动标志管的是新会话。** `--permission` 决定的是一个会话的**出生值**;
会话各自持有状态(每个会话保留它出生时的姿态——这是底座按会话设计的
本意)。两个值得知道的推论:

- 网页客户端打开时会**复用**磁盘上已有的空白会话(零轮次、同工作区),
  而不是每次新建——这是底座省空间、保状态的既有设计。被复用的空白会话
  回答的是**创建它那次启动**的声明,不是本次的。因此:带 `--permission`
  启动时,启动器会先把所有空白会话归档,保证你打开的第一个对话出生在你
  刚声明的姿态下。归档不删除——会话进入归档区,随时可在界面里恢复。
  注意:空白会话里未发送的草稿在归档期间不可见——在意草稿的话,带标志
  启动前先发送或复制出来。
- 打开**历史会话**显示的是该会话自己记录的姿态——启动标志对它无效,
  需要改就在对话内的权限选择器里切换。

## 自更新(自有更新器,方案 A3)

更新这件事由发行版自己的机制完成:发现(feed 元数据在自有 OBS)、下载
(sha256 校验)、安装(与一键安装器同一条链)。不依赖 electron-updater;
任何更新提示都不会打断你。

```bash
aishell --version         # 打印发行版版本号(不是底座版本)
aishell upgrade           # 检查 + 下载 + 安装更新的版本
```

- **CLI/Web 形态**:每次 `aishell` 调用后台静默查一次更新(缓存 12 小时;
  无网走缓存,启动零延迟)。发现新版只打一行英文提示
  `new version <版本> available, run: aishell upgrade`。`aishell upgrade`
  跑完整安装链(若应用在运行会先询问关闭;拒绝则中止且无任何改动)。
- **桌面形态**:应用菜单入口会问你,由你决定。发现新版弹出对话框
  ("现在升级 / 暂不升级")——选"暂不"后该版本不再询问;菜单里的
  "Check for Updates…" 随时可主动再查。没有你的选择,任何下载、暂存、
  安装都不会发生。
- **通道**:安装默认跟随 `latest/`(装时可用 `AISHELL_CHANNEL=<版本>` 钉
  版);升级保持你原来的通道选择。降级一律拒绝(feed 版本 ≤ 本地即忽略)。
- **失败行为**:下载失败时当前安装原样保留——不会出现半装状态。

启动器在 CLI 启动前做的事(每次调用约 0.1 秒):

- 钉死 `DSH_HOME` 为 `~/.aishell`——官方的数据目录旋钮,CLI 调用与桌面
  共享同一数据域(插件、凭据);
- 跑与桌面首启**同一个**预装器模块
  (`resources/aishell-payload/aishell-preinstall.mjs`)处理 web
  profile:全新 HOME 会在 web Host 启动前离线装齐华为云插件;已漂移的
  profile(如手动 `plugin add` 把依赖改成了 registry 范围)会被拉回
  验证过的 payload 组合(方案 §2.2 健康检查);
- profile 级锁序列化并发的首启。

与官方 DSH 共存:命令名独立(`aishell` 与 `dsh`)、数据域独立
(`~/.aishell` 与 `~/.dsh`)、profile 锁独立(desktop 与 web 是不同目录);
安装器检测到机器上有官方 `dsh` 时会打印共存提示。

## 发版

- dist 版本独立语义化(方案 §8);0.x 表示对外未稳定阶段。首个版本:
  `0.0.1-alpha.1`;
- OBS 布局:版本目录平铺 + `latest/` 指针——
  `pkg/<版本>/ai-shell-<平台>.<form>`(附 `.sha256`;form 为各目标的
  产品形态——AppImage、tar.gz、exe、dmg),同一套文件复制到
  `pkg/latest/`;安装器默认 `latest`(`AISHELL_CHANNEL=<版本>` 钉定
  指定版),解包前强制校验;
- 上传仅在维护者明确指令后执行。
