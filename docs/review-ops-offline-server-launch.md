# 插件仓审核请求：aishell-ops-deploy MCP 服务器离线自包含拉起 + 断线恢复

> **来自插件仓**（aishell-dsh-plugins，分支 fix/ops-offline-server-launch）。
> 请桌面仓 agent 审核本方案，重点是 **builder 侧联动的 4 处改动是否正确、有无遗漏**。
> 方案全文见文末引用；此处先给桌面仓最关心的联动摘要与证据。

## 一、要解决的问题（测试机实测）

权限模式按钮（Mode unavailable）永久灰。根因：用户机器只有 apt 的 nodejs 18、**没有 npm/npx**；插件默认 `npx -y @huaweidevtools/mcp-huaweicloud-ops-deploy@beta` 永远拉不起来，`connect()` 软失败只记 warn、无重连，`/api/aishell/permission` 永远失败。次生：① 服务器 engines 要求 node>=20，系统 node 18 不够格；② “payload 完全离线自包含”承诺被 npx 首启联网拉包打破。

## 二、方案一句话

插件用 `createRequire(import.meta.url).resolve('@huaweidevtools/mcp-huaweicloud-ops-deploy/package.json')` 在 **profile 的 node_modules** 里定位预装服务器，用 `process.execPath` + `ELECTRON_RUN_AS_NODE=1` 直接 spawn。服务器 tgz 进 payload 成为第 7 个插件条目。

## 三、桌面仓侧需要配合的改动（请审核这 4 处）

1. **`builder/payload/in/`**：新增 `huaweidevtools-mcp-huaweicloud-ops-deploy-0.0.1-beta.9.tgz`；替换 ops-deploy 插件 tgz 为 0.0.1-beta.2（新增服务器依赖）；`PAYLOAD-IN.md` 表 6→7 行。
2. **前置**：插件仓先 `pnpm install`（新依赖入 store，`@modelcontextprotocol/server`、`adm-zip`、`jsonpath-plus` 等传递依赖可被 `resolveInStore` 命中），然后 `node builder/payload/closure.mjs --target linux-x64` 重新生成。
3. **`builder/payload/test-offline.sh`**：插件数断言 `-ge 6` → `-ge 7`。
4. **`builder/verify/verify.sh`**：preinstall 的 "six plugins" 计数同步为 7，并补一条 profile `node_modules/@huaweidevtools/mcp-huaweicloud-ops-deploy/dist/index.js` 存在性检查。

预装器 `aishell-preinstall.mjs` **零改动**。

## 四、为什么这是对的（桌面仓视角的关键证据）

1. **服务器装到哪**：预装器把 `payload/in/*.tgz` 以 `file:` 依赖写进 `~/.aishell/profiles/desktop/package.json`，pnpm `--offline` 装入 profile `node_modules/`。插件包自己也装在那里 → `createRequire(import.meta.url).resolve` 从插件位置出发一定能命中同级服务器包，不碰 PATH。esm 下 `createRequire` 可用（插件是 ESM，`import.meta.url` 有效）。
2. **为什么不用打包的 `resources/runtime/bin/node`**：它是包装脚本，`exec "$DSH_DESKTOP_NODE_EXECUTABLE"`（见产物内该文件），该变量只有 Electron 主进程给子进程时才存在（`aishell-preinstall.mjs` 的 `run()` 和官方 `desktopNodeEnvironment()` 都这么做）。插件运行在 **Host 进程**里，拿不到这个变量；但 Host 的 `process.execPath` 就是 Electron 二进制，子进程显式 `ELECTRON_RUN_AS_NODE=1` 即纯 Node——与官方给 Host/pnpm 子进程用的机制完全同源。Electron 44 内嵌 Node 22.x（桌面 `package.json`：`"electron": "^44.0.0"`），满足服务器 engines>=20；系统 node 18 全程不参与。
3. **`closure.mjs` 对 `@huaweidevtools/*` 的既有规则正好适用**（`closure.mjs` 的 walk 明确 `if (name.startsWith('@huaweidevtools/')) continue`）：payload/in 的 tgz 直发为独立条目，其外部依赖自动进闭包。服务器包名恰好在 `@huaweidevtools/` 域，**闭包生成器与预装器都无需改动**。唯一前提：插件仓 pnpm store 里要有服务器的传递依赖（`@modelcontextprotocol/server`、`adm-zip`、`jsonpath-plus`、`node-machine-id`、`zod`、`@napi-rs/keyring`），插件仓把服务器列为 dependency 后 `pnpm install` 即满足。注意 `@napi-rs/keyring` 已在现有闭包（`@napi-rs-keyring-2.0.0.tgz` + 平台子包裁剪），服务器声明 `^2.1.0`，range 会 pin 到现有 tgz——**版本是否满足 `^2.1.0` 需构建时确认**（若现有 2.0.0 不满足，闭包 walk 会因 store 缺 2.1.x 而报错，届时按报错把 store 刷到 2.1.x 即可，机制不变）。
4. **MCP SDK spawn 语义**：`StdioClientTransport` 用 cross-spawn，env = `getDefaultEnvironment() + 显式 env`；绝对路径 command 不依赖 PATH；`ELECTRON_RUN_AS_NODE` 不在默认继承表（仅 HOME/LOGNAME/PATH/SHELL/TERM/USER），必须显式传——方案已含。

## 五、插件仓侧改动（桌面仓只需知道接口契约）

- 新 `src/server-launch.ts`：`resolveServerLaunch()` 默认返回 `{ command: process.execPath, args: [<profile 内服务器入口>], env: { ELECTRON_RUN_AS_NODE: '1' } }`；显式 `config.command/args` 原样胜出（npx 逃生口保留）；解析失败报可读中文错误（不 fallback）。
- package.json：dependencies 精确 pin `"@huaweidevtools/mcp-huaweicloud-ops-deploy": "0.0.1-beta.9"`（当前 beta dist-tag，已 `npm view` 核实）；版本 bump 至 0.0.1-beta.2。
- 新 `src/supervisor.ts`：连接死线管理——`acquire()` 单飞懒恢复（失败后 ~10s 冷却）+ 初始失败后台有限重试（5s/15s/45s 各一次，共 3 次）+ 每次成功后 `syncTools` 换代、重读 permission mode、logger.info；connect 失败的 warn 带完整拉起命令。
- `permission-route.ts` / `credential-route.ts`：deps 增加可选 `revive`，路由入口先 `await revive?.()` 再判 `client`——连接已死先重拉一次，消除“一次失败、永久灰”。
- 测试：新增 server-launch / supervisor spec，更新 mount / route spec（全 mock/DI 不落盘）。

## 六、验收标准

1. 无 npx/node 的干净机器：按钮显示 Read-only/Read-write 且可切换。
2. 断网冷启动零网络；首连失败后路由懒恢复 + 后台重试让按钮恢复（重启 app 场景由预装器 stamp 机制覆盖）。
3. 显式 `config.command`（npx 路径）行为不回退。

## 七、请桌面仓 agent 重点审核的问题

1. 联动 4 处改动有无遗漏（尤其：payload 体积增加服务器 tgz 后，`closure.mjs` 的 overrides 逻辑是否会因服务器包的 range 依赖生成新 override 行——预期会，且正是离线定律要求的；确认无循环/遗漏）。
2. `ELECTRON_RUN_AS_NODE=1` 传给 MCP 服务器子进程，是否有桌面仓已知的坑（例如 Electron-as-Node 下服务器用到的 API 差异：服务器依赖 adm-zip/jsonpath-plus/@napi-rs/keyring，均为纯 JS 或 napi 原生——`@napi-rs/keyring` 在 Electron-as-Node 下的 napi 加载是否有已知问题？预装器自身也在 Electron 主进程里跑，但那是不同上下文）。
3. profile 内路径解析：预装器是否保证插件与服务器包最终都在 profile 顶层 `node_modules`（`nodeLinker: hoisted`），即 `resolve('<pkg>/package.json')` 从插件位置可达——按预装器代码应是，请确认。
4. 验收节奏：插件仓先行合入（接口契约不变，对旧 payload 无影响——旧 payload 无服务器包，插件会报“找不到服务器包”的可读错误而不是崩，且 `config.command` 逃生口可用），桌面仓随后更新 payload 并重打包。这个顺序有无异议。

方案全文：`/root/.claude/plans/snug-drifting-pond.md`（两仓完整方案，含插件仓全部改动明细）。
