# Workspace 代理认证源码补丁方案设计（D13）

> 2026-10-15 创建 · 状态：待评审
> 关联文档：`~/下载/aishell-workspace-patch-guide.md`（环境运行时补丁总结）、`AI-Shell-Plan.md`、`builder/dset/MANIFEST.md`

---

## 0. 问题陈述

在华为云 Workspace 代理环境部署 AI Shell Web 时，遇到四类认证/功能失效：页面 401、API 403、设置不可用、插件/模型加载失败。根因已由环境实测确认（见补丁指南 §2）：

**Workspace 代理无条件剥离所有 `Set-Cookie` 响应头。** AI Shell 的 Web 认证链依赖 token → Cookie 交换（303 重定向 + `Set-Cookie`），代理剥离使浏览器永远收不到 Cookie，认证链在第二步断裂。

当前环境上的解法是**运行时补丁**：解压 asar → 用 `apply_patches.py` 改 `node_modules/@deepseek-ai/dsh-client-connection/lib/index.js` 与 `lib/client.js` 的编译产物 → 重新打包。该方案有两个结构性缺陷：

1. **升级即丢失**——每次底座发版覆盖 asar，四补丁全部失效，需人工重跑脚本；
2. **D 预算外**——补丁不在 D-set 审计面内，`apply.sh` / `verify.sh` 不覆盖，无声退化风险与 D5/D7/D6-locale 同类（见 `NOTES.md` D7 Windows loss 事故）。

本方案目标：**将环境运行时补丁升级为源码级 D-set 补丁（D13），打包前改官方源码，修复随产物持久化，纳入 D-set 审计与验证电池。**

---

## 1. 约束与设计原则

继承 `AI-Shell-Plan.md` 的三条铁律：

| 约束 | 对本方案的含义 |
|------|---------------|
| D 最小化（每处源码改动都是官方演进的合并成本） | D13 只改实现认证短路的**最小必要源码点**，不重构认证体系 |
| 本地直连零行为变化 | 非 Workspace 环境下补丁必须透明——本地 `127.0.0.1:3080` 访问行为不变 |
| 安全边界不降级 | Workspace 场景的认证由 WAF + Workspace session 承担，AI Shell 自身 Cookie/围栏冗余；但补丁**不得在无代理环境关闭认证** |

**核心设计抉择：条件短路，而非无条件短路。**

环境补丁指南的做法是 `return true` / `isLoopback: true` 硬编码——这等于在所有环境关闭认证。源码补丁必须受一个**显式开关**守护，仅在 Workspace（或同类 `Set-Cookie` 剥离代理）环境激活：

- 启动期声明（如 `--proxy-auth` flag 或 `DSH_PROXY_AUTH` env）；
- 本地直连（不声明开关）时，认证链原样运行，补丁零效果。

这与 D4（遥测）、D8（身份隔离）同型：一个环境驱动的单点源码改动。

---

## 2. 补丁目标源码（base tag `dsh-v0.2.1-alpha.1`）

环境补丁改的是编译产物 `lib/index.js` / `lib/client.js`（minified，无稳定锚点）。源码补丁改 TypeScript 源，经官方打包链编译后生效——这是 `AI-Shell-Plan.md` §0 明示的取舍（"minified bundle 没有跨 base bump 的稳定锚点"，见 D5 选源码缝而非产物注入的理由，`docs/a1-builder-design.md` §1.2）。

四处改动，分服务端三处 + 客户端一处，映射环境补丁的 Patch 1-4：

### 2.1 服务端：`packages/client/connection/src/browser-auth.ts`

**Patch 1 + Patch 2 的源码落点。** 标签态 `authorizeIndex` 与 `isAuthenticated`（约 263-305 行 / 356-358 行，标签态 `isAuthenticated` 无 `secure` 形参——这是 alpha.1 的签名，HEAD 已加 `secure`，补丁基于 tag）。

设计：`BrowserAuth` 构造时接收一个 `proxyAuth: boolean` 字段（由 `ConnectionConfig` 传入），两方法在 `proxyAuth === true` 时短路：

```ts
authorizeIndex(req, res): boolean {
  if (this.proxyAuth) return true   // PATCHED: workspace proxy strips Set-Cookie
  // ... 原始 token→Cookie 交换逻辑不变
}
isAuthenticated(request): boolean {
  if (this.proxyAuth) return true   // PATCHED: 同上
  // ... 原始 Cookie 签名校验不变
}
```

`proxyAuth` 经 `BrowserAuth.create` 透传（新增形参），`writeUnauthorized` 不动（短路后成死代码，但保留以免影响其他调用路径与测试）。

### 2.2 服务端：`packages/client/connection/src/api-request-trust.ts`

**Patch 3 的源码落点。** 标签态 `isTrustedApiRequest(request, trustedHosts)`（两形参，alpha.1 签名）。

设计：新增 `proxyAuth` 形参，`true` 时跳过 `sec-fetch-site` / `Origin` 浏览器围栏，**保留 Host + trustedHosts 检查**（环境补丁同此——`--trusted-host` 仍必须传）：

```ts
export function isTrustedApiRequest(
  request, trustedHosts, proxyAuth = false,
): boolean {
  // Host fence —— 保留（DNS-rebinding 防御，trustedHosts 仍校验）
  const host = header(request.headers, 'host')
  if (host === undefined) return false
  const hostUrl = parseAuthority(host)
  if (hostUrl === undefined) return false
  if (!isLoopbackHostname(hostUrl.hostname) && !isTrustedAuthority(hostUrl, trustedHosts)) return false
  if (proxyAuth) return true   // PATCHED: 跳过浏览器围栏
  // ... 原始 sec-fetch-site / Origin 检查不变
}
```

调用方 `rpc-host.ts` 的 `isTrusted()` 透传 `this.proxyAuth`（`HostConnectionService` 构造新增 `proxyAuth` 字段）。

### 2.3 客户端：`packages/client/connection/src/client/index.ts`

**Patch 4 的源码落点。** 标签态 `isLoopback` 赋值（约 248 行）。

设计：不硬编码 `true`，而是读一个注入的页面全局 `__DSH_PROXY_AUTH__`（与服务端开关同源，经 `index-inject` 注入，§2.4）：

```ts
isLoopback: transport?.ownsHost === true
  || pageLocation === undefined
  || isLoopbackHostname(pageLocation.hostname)
  || globals.__DSH_PROXY_AUTH__ === true,   // PATCHED
```

`ClientTransportGlobal` 接口新增 `__DSH_PROXY_AUTH__?: boolean` 字段（与现有 `__DSH_CONNECTION_RECOVERY__` 同层）。

### 2.4 开关注入：`packages/client/connection/src/index.ts`

`ConnectionConfig` 新增 `proxyAuth?: boolean`（默认 `false`）。`apply()` 把它透传给 `HostConnectionService` 与 `BrowserAuth.create`，并在 `webserver/index-inject` 钩子注入客户端全局：

```ts
webCtx.on('webserver/index-inject', (table) => {
  table.push({ kind: 'global', name: '__DSH_CONNECTION_RECOVERY__', value: recovery })
  if (config?.proxyAuth) {
    table.push({ kind: 'global', name: '__DSH_PROXY_AUTH__', value: true })
  }
})
```

仅在 `proxyAuth === true` 时注入——本地直连不注入，客户端 `isLoopback` 走原始判定，零行为变化。

### 2.5 开关到源码的接线：`packages/bundle/web-app/`

CLI flag / env → `webStartup` service → `cordis.patch.yml` → `ConnectionConfig`。复用现有 `--trusted-host` 的同条管道：

- `src/startup.ts`：`webCommand()` 新增 `.option('--proxy-auth', '...')`，`WebStartupValues` 加 `proxyAuth: boolean`；
- `cordis.patch.yml` 的 `connection` 行 config 加 `proxyAuth: !!js ctx.webStartup.proxyAuth`；
- `src/index.ts` 的 `Config` / `resolveLanTrust` 透传。

**env 通道（可选）**：`DSH_PROXY_AUTH=1` 作为 `--proxy-auth` 的等价 env，由 startup 读取——便于无法改启动命令的环境（如沙箱预配脚本）。此项是否做，评审定。

---

## 3. 改动清单与 D 预算影响

| 文件（base repo，tag 态） | 改动 | 映射环境补丁 |
|--------------------------|------|-------------|
| `packages/client/connection/src/browser-auth.ts` | `BrowserAuth` 加 `proxyAuth` 字段；`authorizeIndex`/`isAuthenticated` 短路 | Patch 1, 2 |
| `packages/client/connection/src/api-request-trust.ts` | `isTrustedApiRequest` 加 `proxyAuth` 形参，跳过浏览器围栏 | Patch 3 |
| `packages/client/connection/src/rpc-host.ts` | `HostConnectionService` 构造加 `proxyAuth`，`isTrusted()` 透传 | （接线） |
| `packages/client/connection/src/index.ts` | `ConnectionConfig.proxyAuth`；`apply` 透传 + index-inject 注入 `__DSH_PROXY_AUTH__` | （接线 + Patch 4 注入侧） |
| `packages/client/connection/src/client/index.ts` | `ClientTransportGlobal.__DSH_PROXY_AUTH__`；`isLoopback` 读全局 | Patch 4 |
| `packages/bundle/web-app/src/startup.ts` | `--proxy-auth` flag + `WebStartupValues.proxyAuth` | （CLI 通道） |
| `packages/bundle/web-app/cordis.patch.yml` | `connection.proxyAuth` 表达式 | （配置接线） |
| `packages/bundle/web-app/src/index.ts` | `Config.proxyAuth` 透传 | （配置接线） |

**D = 13**（D1-D12 + D13）。全部集中在 `packages/client/connection/` 与 `packages/bundle/web-app/`，单主题（Workspace 代理认证兼容），可整体 rebase / 整体删除（上游若原生支持 `Set-Cookie` 剥离代理，D13 退休）。

**审计面（AC9）**：`apply.sh` 后 `git diff --stat` 新增上述 8 文件，补丁 hunk 数纳入 `MANIFEST.md`。

---

## 4. 启动用法

```bash
EXTERNAL_HOST="3080-<hash>.workspace.developer.huaweicloud.com"

aishell web --port 0 --no-open \
  --public-url "https://${EXTERNAL_HOST}/" \
  --trusted-host "${EXTERNAL_HOST}" \
  --proxy-auth
```

| 参数 | 作用 | 必须 |
|------|------|------|
| `--port 0` | 随机端口（启动器默认已注入，避免 3080 冲突） | 是（启动器默认） |
| `--no-open` | 沙箱无桌面浏览器 | 是 |
| `--public-url` | 外部公告 URL | 是 |
| `--trusted-host` | 外部域名（Host 检查保留，Patch 3 同理） | **是** |
| `--proxy-auth` | 激活 D13 短路（不传则认证链原样运行） | Workspace 环境必须 |

**与启动器的关系**：`builder/launcher/aishell` 现已注入 `--port 0`。是否让启动器在检测到 Workspace 环境（如 `WORKSPACE_*` env）时自动注入 `--proxy-auth`，评审定——倾向**不自检**，显式传参更显式可审计（与 `--trusted-host` 同型，用户必须声明外部域名）。

---

## 5. 安全性分析

### 5.1 与环境补丁指南 §6 的对照

环境补丁是无条件短路（所有环境关闭认证）。源码补丁是**条件短路**（仅 `--proxy-auth` 时），安全面更紧：

| 场景 | 环境补丁 | 源码补丁（本方案） |
|------|---------|-------------------|
| Workspace 代理（`--proxy-auth`） | 认证全关 | 认证全关（同）—— WAF + session 承担 |
| 本地直连 `127.0.0.1:3080` | 认证全关（**退化**） | 认证原样运行（**不变**） |
| 无 WAF 公网暴露 | 认证全关（**危险**） | 认证原样运行（用户不传 `--proxy-auth` 即安全） |

### 5.2 保留的检查

`--proxy-auth` 下仍保留：

- **Host + trustedHosts**（`isTrustedApiRequest` 的 Host fence 不跳）——未声明 `--trusted-host` 的主机仍 403；
- **WAF + Workspace session**（环境层，非 AI Shell 代码）。

### 5.3 风险

| 风险 | 等级 | 缓解 |
|------|------|------|
| 用户误在无代理环境传 `--proxy-auth` | 中 | flag 帮助文案显式警示；verify 电池含"未传 --proxy-auth 时本地认证仍生效"反向断言 |
| 底座 bump 后 `isTrustedApiRequest` 签名变（HEAD 已加 `bindHost`/`protocol`） | 低 | apply.sh 前向检查失败即 abort loud（与 D1-D12 同机制）；rebase 时同步形参 |
| index-inject 注入点被上游重构 | 低 | 与 `__DSH_CONNECTION_RECOVERY__` 同钩子，上游动则两者同动 |

---

## 6. 验证电池扩展（verify.sh）

在现有 `cli-form` 段后新增 `workspace-proxy` 段：

| 检查 | 方法 | 期望 |
|------|------|------|
| V-proxy-flag-absent | 不传 `--proxy-auth`，curl `/?token=` 无 Cookie | 401（认证原样） |
| V-proxy-flag-present | 传 `--proxy-auth`，curl `/` 无 token 无 Cookie | 200（短路生效） |
| V-proxy-api-cross-site | 传 `--proxy-auth`，`Sec-Fetch-Site: cross-site` POST `/api/llm/listProviders` | 200（浏览器围栏跳过） |
| V-proxy-host-fence | 传 `--proxy-auth` + `--trusted-host`，未知 Host POST `/api` | 403（Host 检查保留） |
| V-proxy-settings | 浏览器侧 `__DSH_PROXY_AUTH__` 注入 → 设置页可用 | 设置页加载无 "unavailable" |
| V-proxy-local-parity | 不传 `--proxy-auth`，本地直连全链路 | 与无补丁产物行为一致（回归保护） |

V-proxy-local-parity 是关键回归项：证明补丁不污染本地直连场景。

---

## 7. 落地步骤

1. **补丁编写**：在 `/tmp/dset-build` worktree（tag 态 + D1-D12）上改 8 文件，`tsc --noEmit` 过；
2. **导出 patch**：`git diff` → `builder/dset/workspace-proxy.patch`（参照 `NOTES.md` 的切片规则：相对 D1-D12 状态导出，commit 后再 diff）；
3. **apply.sh**：`AISHELL_PATCHES` 末尾加 `workspace-proxy`；
4. **MANIFEST.md**：加 D13 行（文件集、改动、退休条件）；
5. **verify.sh**：加 `workspace-proxy` 段（§6）；
6. **install.sh / launcher**：`--proxy-auth` 文档化；启动器是否自动注入待评审；
7. **产物验证**：alpha.N 构建过 verify 全套 + 真机 Workspace 部署验收（浏览器实跑，§7.3 排查清单归入）；
8. **环境补丁脚本退役**：`apply_patches.py` 标记废弃，文档指向 `--proxy-auth`。

---

## 8. 与现有 D-set 的关系

- **D2（home-dir）/ D3（welcome）/ D4（telemetry）**：同为环境驱动的单点源码短路，D13 形态一致；
- **D7（internalize-plugins）**：D7 改的是 `plugin-manager` + 客户端 `PluginManagerPage`，D13 改的是 `client-connection`——文件集不交叉，rebase 独立；
- **D9（pnpm JS-entry）**：同为"打包态无 env 注入机制"的源码级修复（D4/D9 同因），D13 的 `--proxy-auth` flag 走 CLI 通道不经 env，规避该约束；
- **A4 退休路径**：上游若原生支持 `Set-Cookie` 剥离代理（如 token-in-URL 持久认证或 proxy-aware cookie 模式），D13 整体删除，D→12。

---

## 9. 待评审决策点

1. **env 通道**：是否支持 `DSH_PROXY_AUTH=1` 作为 `--proxy-auth` 的等价 env（便于无法改启动命令的沙箱预配）？倾向：做。
2. **启动器自检**：`builder/launcher/aishell` 是否在检测到 Workspace 环境 env 时自动注入 `--proxy-auth`？倾向：不做（显式优于隐式）。
3. **`cookieMaxAgeDays` 在 proxyAuth 下的处理**：短路后 Cookie 不再签发，`BrowserAuth.create` 仍会初始化 signing secret（写 `~/.aishell/.credentials.yaml`）——是否在 proxyAuth 下跳过 secret 初始化以避免无谓写入？倾向：不跳（保持构造路径单一，secret 写入无害且未来可复用）。
4. **patch 切片粒度**：D13 是单 patch（8 文件一主题）还是拆服务端/客户端两 patch？倾向：单 patch（主题单一：Workspace 代理认证）。

---

## 10. 一句话总结

> **把环境上的 asar 运行时补丁（4 处无条件短路）升级为源码级 D13 补丁（8 文件条件短路，受 `--proxy-auth` 守护），打包前改官方 TypeScript 源，经 index-inject 注入客户端全局，本地直连零行为变化，Workspace 环境显式激活；D=13，纳入 apply.sh / MANIFEST.md / verify.sh 审计面，升级不丢。**
