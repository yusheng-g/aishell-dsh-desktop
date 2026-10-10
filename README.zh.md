# aishell-dsh-desktop — AI Shell 发行仓

本仓是官方 DeepSeek Harness 桌面版(`deepseek-ai/deepseek-harness`)之上的
**AI Shell 发行层**:从纯净官方 tag 构建华为云 AI Shell 产品,不 fork 官方
打包链。

[English](README.md) | 中文

设计方案:[AI-Shell-App-Plan.md](AI-Shell-App-Plan.md)(三层架构)·
A1 构建器设计:[docs/a1-builder-design.md](docs/a1-builder-design.md)

## 一条命令出产物

```bash
node builder/cli.mjs --dist <版本号>          # 如 0.1.0-a2
```

该命令**原样驱动官方打包链**(纯净 tag → 官方构建脚本 → electron-builder),
只追加两处设计验证过的安全注入:

- **Payload**——华为云插件集的完全自包含离线闭包
  (`resources/aishell-payload/`),首启时由预装器在官方 profile 初始化锁内
  完成安装;
- **壳层品牌替换**——产物 asar 内的 locale 字符串、欢迎页字标、图标
  (digest 保护区之外的壳层)。

输出:`builder/out/ai-shell-<dist>+base<base-tag>-linux-x64.tar.gz`,
附 `.sha256` 校验文件。

## 目录结构

```
builder/
  cli.mjs             # 构建编排:dset 应用 → 官方链 → 产物后处理
  dset/               # 相对钉定官方 tag 的五个单点补丁
    apply.sh          # 准备纯净 tag 工作树并贴上全部补丁(幂等)
    MANIFEST.md       # D-set 审计:官方源码偏差全量清单,计数 = 5
  payload/
    in/               # 来自插件仓的钉定插件 tgz(输入契约)
    closure.mjs       # 离线闭包生成器(store 解析、peer 铁律、digest)
    test-offline.sh   # 离线 dry-run:全新 HOME + 官方 pnpm 11.7 + 锚定 peers
  preinstall/         # 随产物 extraResources 分发的预装器(stamp 铁律)
  out/                # 构建产物(gitignored)
assets/               # 品牌资产:图标、欢迎页字标
docs/                 # 评审用设计文档
scripts/              # 旧发行脚本(A2 淘汰;见下)
patches/              # 旧整体式补丁(已被 builder/dset/ 取代)
resources/runtime/    # gitignored 实验树(知识已收割;A2 清理)
```

## D-set:五处可审计的源码偏差

对官方源码的每一处改动都是最小单点补丁,全量枚举于
[builder/dset/MANIFEST.md](builder/dset/MANIFEST.md):

| # | 补丁 | 要点 |
|---|---|---|
| D1 | linux-support | Linux 打包链 + 平台类型 |
| D2 | home-dir | 用户数据落在 `~/.aishell` 而非 `~/.dsh` |
| D3 | welcome | 禁用欢迎页;启动只读 locale |
| D4 | telemetry | Host 启动前置位 `DSH_TELEMETRY_DISABLED=1` |
| D5 | preinstall-entry | profile 初始化锁内的离线 payload 安装 |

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

## 验证

每次构建的冒烟(实测记录见 `builder/dset/NOTES.md`):

1. 全新 `HOME` 启动 → Host 就绪(`dsh web: http://…`)→ 窗口出现;
2. 首启把全部 6 个插件装进 desktop profile
   (`~/.aishell/profiles/desktop/` 下带 digest 的 stamp);
3. profile 内 `@deepseek-ai/dsh-mcp-client` 解析到产物内官方树版本。

A1 已知边界(任务工件中有跟踪):窗口标题仍显示官方 web 文档标题
(digest 保护的 dsh 树;产品轨由品牌插件负责)、首启暂无进度反馈 UI、
断网重跑(§4 验证 2)待正式验证套件。

## 状态

A1(构建器最小原型)——进行中。完整 §4 验证套件(断网重跑、抓包、
品牌审计)随验证工具落地;仓库重组(淘汰 `patches/`、
`scripts/apply|build|pack|run`、`resources/runtime/`)在 A1 验收后于
A2 进行。

遗留说明:`scripts/` 与 `patches/` 早于三层架构,仅作参照保留至 A2 清理。
