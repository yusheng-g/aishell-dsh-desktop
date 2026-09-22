# aishell-dsh-desktop

AI Shell 桌面应用 — 一个 Electron 壳，打包 DSH host + Node runtime + aishell 插件，用户下载安装后零配置即用。

## 架构

```
Electron 主进程 (src/main.cjs)
  ├── 启动时 seed ~/.aishell/profiles/aishell（从打包的 profile seed 复制）
  ├── spawn 打包的 Node runtime 运行 dsh host（端口 3090+，不冲突 dsh CLI 的 3080/3081）
  ├── 等待 GUI 就绪，加载 tokenized URL
  └── 退出时 graceful stop host

DSH_HOME = ~/.aishell（不污染用户的 ~/.dsh）
```

## 与用户的 dsh CLI 隔离

- DSH_HOME: `~/.aishell`（独立于 `~/.dsh`）
- 端口: 3090+（避开 dsh CLI 的 3080/3081）
- Node runtime: 打包在应用内（不依赖用户系统的 Node）
- 两个应用可同时运行，互不干扰

## 开发

```sh
# 安装依赖
pnpm install

# 准备 runtime（下载 Node + pnpm，install host + profile）
pnpm run prepare-runtime

# 开发模式启动
pnpm start

# 测试
pnpm test

# 打包
pnpm run dist:mac   # macOS .dmg + .zip
pnpm run dist:win   # Windows .exe + .zip
```

## 依赖

只依赖官方 DSH 包 + aishell 自己的插件包：
- `@deepseek-ai/dsh` — DSH CLI runtime
- `@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-web-app` — 官方 web bundle
- `@huaweicloud/aishell-dsh-base` — aishell 插件聚合包（tokenhub + credentials + brand）

## License

Apache License 2.0.
