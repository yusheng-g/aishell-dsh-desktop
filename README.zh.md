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

基座位于 fork `Web-Ton/deepseek-harness`(上游:
`deepseek-ai/deepseek-harness`)。保持 fork 的 `master` 干净,AI Shell 构建时
在其上应用本层;上游发版先合入 fork,再把本层 rebase(或重新生成 patch)到
新基座上。

## 应用

```sh
bash scripts/apply.sh ~/project/deepseek-harness ~/project/aishell-dsh-plugins
cd ~/project/deepseek-harness
pnpm run dev:desktop
```

应用后验证:窗口标题 *AI Shell*、欢迎页字标居中、侧栏品牌显示 aishell 标识、
认证后的 index 中包含 aishell 条目(`aishell×10`)。

## 插件仓库

插件来自同盘的 `aishell-dsh-plugins` 检出(peer 依赖锚定基座版本线)。对插件
的改动走"个人 fork 建分支 → PR → owner 合入",绝不在基座检出内直接改。

## Linux 支持

已随 `patches/linux-support.patch` 交付:linux-x64 与 linux-arm64 加入桌面
构建/打包/上传目标、Electron 二进制路径分支、Platform 客户端平台联合(类型 +
schema)、打包环境(`.env.linux`,无签名)。runtime 锁在上游本就带有完整的
Linux 物料。原生 linux-x64 的 dev 已端到端验证(Host 起动、boot 清单
aishell×10)。linux-arm64 条目已就位,等待真机验证。
