# aishell-dsh-desktop — AI Shell 品牌分发层

中文 | [English](README.md)

本仓库是官方 DeepSeek Harness 桌面版(`deepseek-ai/deepseek-harness` 的
`apps/desktop`)之上的 **AI Shell 品牌分发层**:把上游壳定制为华为云
AI Shell 的全部改动。

## 目录结构

```
patches/text-customization.patch   # 品牌与插件预置改动(相对 upstream/master)
patches/linux-support.patch         # linux-x64/arm64 目标支持(官方只发 mac/win)
assets/                            # 二进制品牌资产(图标、欢迎页字标)
scripts/apply.sh                   # 把本层应用到基座检出
```

## 本层包含的改动(相对官方 15 个文件)

| 领域 | 文件 | 内容 |
|------|------|------|
| 插件预置 | `apps/desktop/src/project-manager.ts` | dev 项目的 bundles 加入 `@huaweicloud/aishell-dsh-base`;五个插件包从同盘的 `aishell-dsh-plugins` 检出链接(存在时) |
| 文案与品牌 | `apps/desktop/src/locale.ts`、`apps/desktop/src/main.ts` | 双语的关于/菜单/托盘/更新/欢迎页文案、About 面板名称 |
| 文档标题 | `apps/web/vite.config.ts`、`apps/web/index.html`、`scripts/client-build-environment.ts` | 客户端默认标题 `AI Shell` |
| 构建身份 | `apps/desktop/scripts/electron-builder-config.mjs` | productName、协议名、麦克风权限描述 |
| 品牌资产 | `apps/desktop/resources/*`、`apps/desktop/renderer/assets/welcome-brand.svg` | AI Shell 应用图标、重渲染的 Windows 托盘图标、合成的欢迎页字标 |

## 基座仓库

基座位于上游 `deepseek-ai/deepseek-harness` 的 fork(当前为
`Web-Ton/deepseek-harness`)。保持 fork 的 `master` 干净,AI Shell 构建时
在其上应用本层;上游发版先合入基线 fork,再把本层 rebase(或重新生成
patch)到新基座上。

## 安装(最终用户)

Linux x64 用户无需克隆仓库,一行命令从团队 OBS 桶安装并启动:

```sh
curl -fsSL https://t-web.obs.cn-north-4.myhuaweicloud.com/aishell/install-aishell.sh | bash
```

安装器默认拉取 `latest/` 渠道,下载后先校验 SHA256 再解压。要钉死某个
版本(如 `0.2.1-alpha.1`):

```sh
AISHELL_CHANNEL=0.2.1-alpha.1 curl -fsSL https://t-web.obs.cn-north-4.myhuaweicloud.com/aishell/install-aishell.sh | bash
```

欢迎页只有一个"进入 AI Shell"按钮:华为云凭证不在这里配置——进入应用后,
空白会话 hero 上的凭证入口(读取 keyring 的 AK/SK)负责认证。DeepSeek 的
账号登录、账号 LLM、官方 API-Key LLM 五个插件行在 aishell bundle 里被
禁用,设置页与模型页不再出现 DeepSeek 身份入口。

## 快速开始(构建者)

真正重要的只有一条命令——把三个仓库克隆为同级目录(见下),然后:

```sh
bash aishell-dsh-desktop/scripts/build.sh linux-x64 --apply
```

它会自动把本层应用到基座并产出一个可分享的 AI Shell 产物。接着:

```sh
bash aishell-dsh-desktop/scripts/run.sh linux-x64    # 启动产物做验证
bash aishell-dsh-desktop/scripts/pack.sh linux-x64    # 封装为 ai-shell-linux-x64.tar.gz
```

如果要的是开发环境而不是产物:

```sh
bash aishell-dsh-desktop/scripts/apply.sh deepseek-harness aishell-dsh-plugins
cd deepseek-harness
pnpm install
pnpm run dev:desktop        # 开发模式启动
```

以下命令在三个检出的父目录中执行(或全程使用绝对路径)。

一个可工作的环境由三个仓库组成——本层、基座、插件。克隆下面的
**团队钦定基线 fork**(基线保证所有人构建同一份已验证代码;基线切换时
以 owner 通知为准):

```sh
# 1) 本层(即本仓库)
git clone https://github.com/yusheng-g/aishell-dsh-desktop.git -b twb
# 2) 基座 —— 上游 deepseek-ai/deepseek-harness 的 fork
git clone https://github.com/Web-Ton/deepseek-harness.git
# 3) 插件 —— 团队仓库的 fork(私有;clone 被拒时请 owner yusheng-g 邀请)
git clone https://github.com/Web-Ton/aishell-dsh-plugins.git
```

三个检出保持为**同级的兄弟目录**(插件预置从基座链接
`../aishell-dsh-plugins`)。

国内网络提示:依赖安装与首次构建会从 GitHub、nodejs.org 下载
Electron/Node/Python 物料;建议设置
`COREPACK_NPM_REGISTRY=https://registry.npmmirror.com`、
`ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`,下载失败时对
primary-runtime 物料使用镜像源。

## 应用

```sh
bash scripts/apply.sh ~/project/deepseek-harness ~/project/aishell-dsh-plugins
cd ~/project/deepseek-harness
pnpm run dev:desktop
```

应用后验证:窗口标题 *AI Shell*、欢迎页字标居中、侧栏品牌显示 aishell 标识、
认证后的 index 中包含 aishell 条目(`aishell×10`)。

## 插件仓库

插件来自同盘的 `aishell-dsh-plugins` 检出(peer 依赖锚定基座版本线)。团队
正仓为私有(`yusheng-g` 所有,邀请制),读取使用基线 fork。对插件的改动走
"个人 fork 建分支 → PR → owner 合入",绝不在基座检出内直接改。

## Linux 支持

已随 `patches/linux-support.patch` 交付:linux-x64 与 linux-arm64 加入桌面
构建/打包/上传目标、Electron 二进制路径分支、Platform 客户端平台联合(类型 +
schema)、打包环境(`.env.linux`,无签名)。runtime 锁在上游本就带有完整的
Linux 物料。原生 linux-x64 的 dev 与打包均已端到端验证(Host 起动、boot 清单
aishell×10;`package:linux:x64` 产出可分享产物)。linux-arm64 条目已就位,
等待真机验证。
