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

前置条件(一次性):同级目录有底座仓克隆(`deepseek-harness`,已拉上游
tag)和插件仓(`aishell-dsh-plugins`),并按
[builder/BUILD-ENV.md](builder/BUILD-ENV.md) 完成镜像预取——官方链的
node/python/wheels 三类下载不走镜像变量,预取进内容寻址缓存才能在国内
网络确定性构建(有缓存约 10 分钟;无缓存首次约 40 分钟且看网络脸色)。

```bash
node builder/payload/closure.mjs                # ① 重新生成插件 payload
node builder/cli.mjs --dist 0.0.1-alpha.1       # ② 构建(版本号按发布阶梯;
                                                  #    arm64 加 --target linux-arm64,
                                                  #    见 docs/arm64-build-guide.md)
bash builder/verify/verify.sh <解压目录>         # ③ 在线验证(16 项:
                                                  #    11 项存量 + 3 项 internalize + 2 项 restore)
bash builder/verify/verify.sh <解压目录> --offline   # ④ 断网验证(13 项——3 项 RPC
                                                  #    线上检查在 netns 隔离下跳过)
```

支持的构建目标:`linux-x64`(默认)与 `linux-arm64`(在原生 arm64 机器上
构建并验证——不做交叉编译,与上游"每个架构一台原生机"的矩阵一致)。
Windows 包在 Windows 机器上构建。arm64 环境配方与首次实战经验见
[docs/arm64-build-guide.md](docs/arm64-build-guide.md) 和
[builder/BUILD-ENV.md](builder/BUILD-ENV.md)。

从上一版本升级的路径单独跑——`verify.sh <解压目录> --previous <旧解压目录>`
(累计 19 项)——覆盖由旧 payload 播种的 profile。

第 ② 步**原样驱动官方打包链**(纯净 tag → 官方构建脚本 → electron-builder),
只追加两处设计验证过的安全注入:

- **Payload**——华为云插件集的完全自包含离线闭包
  (`resources/aishell-payload/`),首启时由预装器在官方 profile 初始化锁内
  完成安装;
- **壳层品牌替换**——产物 asar 内的 locale 字符串、欢迎页字标、图标
  (digest 保护区之外的壳层)。

输出:`builder/out/<dist>/ai-shell-<platform>.tar.gz`,附 `.sha256` 校验
文件——**目录即版本、文件名固定**,与 OBS 布局
(`aishell/<版本>/ai-shell-<平台>.tar.gz`)同构,发布即整目录拷贝。底座
tag 记录在 payload manifest 与构建日志中。

构建机配方(国内网络):[builder/BUILD-ENV.md](builder/BUILD-ENV.md)——
按内容寻址缓存做镜像预取,让打包链确定性可重跑。

## 目录结构

```
builder/
  cli.mjs             # 构建编排:dset 应用 → 官方链 → 产物后处理
  dset/               # 相对钉定官方 tag 的十一个单点补丁
    apply.sh          # 准备纯净 tag 工作树并贴上全部补丁(幂等)
    MANIFEST.md       # D-set 审计:官方源码偏差全量清单,计数 = 11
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

## D-set:十一处可审计的源码偏差

对官方源码的每一处改动都是最小单点补丁,全量枚举于
[builder/dset/MANIFEST.md](builder/dset/MANIFEST.md):

| # | 补丁 | 要点 |
|---|---|---|
| D1 | linux-support | Linux 打包链 + 平台类型 |
| D2 | home-dir | 用户数据落在 `~/.aishell` 而非 `~/.dsh` |
| D3 | welcome | 禁用欢迎页;启动只读 locale |
| D4 | telemetry | Host 启动前置位 `DSH_TELEMETRY_DISABLED=1` |
| D5 | preinstall-entry | profile 初始化锁内的离线 payload 安装 |
| D6 | windows-brand | Windows 品牌:NSIS 字符串、locale、欢迎页字标、安装器资产(exe 内嵌,产物级替换够不着) |
| D7 | internalize-plugins | 预装的 `@huaweidevtools/*` 集合在 Plugins 页隐藏,写路径一律拒绝(`management-required`) |
| D8 | identity-isolation | 运行时身份隔离:`app.setName('AI Shell')` + `aishell://`(单实例锁与 URL handler 绝不与官方桌面端共享) |
| D9 | windows-pnpm-js-entry | Windows + Linux:`runPnpm` 在 `npm_execpath` 指向原生 pnpm 二进制(`.exe` / ELF)时改用 `bin/pnpm.mjs` |
| D10 | linux-menu-i18n | Linux 原生菜单中文化:右键菜单 + 页面内应用菜单的退出文案——Chromium 在 Linux 上只发英文(菜单栏文案随 D11 退场) |
| D11 | linux-chrome-theme | Linux 自绘窗口外观:Windows 的标题栏机制(隐藏系统栏 + overlay、页面内菜单、量色同步)接到 Linux,标题栏和菜单栏跟随应用内主题 |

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
# 应用菜单项;装完不自动启动——打印用法即还终端;升级时检测到正在运行的
# 实例会先询问):
curl -fsSL https://aicore.obs.cn-north-4.myhuaweicloud.com/aishell/install.sh | bash

# 一键卸载(移除应用、启动器、菜单项与 PATH 配置;删除 ~/.aishell 用户数据需
# 两步确认——同意后第二问列出将失去的内容并要求输入 yes;拒绝或未应答
# 则保留;--purge-data 跳过两问直接删):
curl -fsSL https://aicore.obs.cn-north-4.myhuaweicloud.com/aishell/uninstall.sh | bash
```

## `aishell` 命令(CLI 形态)

PATH 上的 `aishell` 命令是 **CLI 入口**(方案 §1.5,路线 A5)——与官方
DSH 在 macOS 上对 `dsh` 的分配同构(PATH 命令 = CLI,桌面走图标/菜单)。
桌面 GUI 不再从命令启动:从早期 alpha 升级会把 `aishell` 从桌面程序改绑
到 CLI 启动器(行为变更,刻意为之,中英 README 成对说明)。

```bash
aishell web                 # 启动 web profile:本地起网页 UI 服务
aishell --version           # 打印底座版本号
aishell plugin --profile web add <包名>   # 官方 plugin 子命令(转发给 pnpm)
```

端口行为:`aishell web` 默认用系统随机空闲端口(启动器注入 `--port 0`——
与桌面形态同款机制——因此不会与同机的 dsh 沙箱或官方默认 3080 端口上的
任何服务相撞;实际地址在启动时打印)。用户显式传 `--port N` 时始终尊重。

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
  `aishell/<版本>/ai-shell-<平台>.tar.gz`(附 `.sha256`),同一套文件复制到
  `aishell/latest/`;安装器默认 `latest`(`AISHELL_CHANNEL=<版本>` 钉定
  指定版),解包前强制校验;
- 上传仅在维护者明确指令后执行。
