# A1:builder 最小版原型——设计与实施计划(评审稿)

> 2026-10-09 · 本文是 [AI-Shell-App-Plan.md](../AI-Shell-App-Plan.md) 架构轨 A1 阶段的落地设计。规划已完成,待评审通过后开工。评审意见请直接回复或批注在本文上。

## 0. A1 要证明什么

一句话:**三层架构端到端跑通**——官方打包链原样执行 + 构建期钩子(asar 品牌替换、payload 注入)+ 运行期钩子(首启预装),产出一个过方案 §4 验证 1-4 的 linux-x64 安装包。

A1 同时要闭环方案里三个显式标注"未实测"的点:

| 项 | 方案编号 | A1 验收 |
|---|---|---|
| peer 化后 profile 实际解析到官方树版本 | R15 | AC5 |
| asar 重封体积膨胀(实测 142→370MB) | R1 | AC6 |
| 预装触发铁律(stamp 唯一判据) | R12 | AC7 |

范围外:A2 dist 仓成型与发版、A3 更新 feed、CI/签名(unsigned 内测)、mac/win/arm64、B 轨功能、全文件 SHA256SUMS、共存验证(§4-6)、R16 崩溃恢复实测(P2+)。

## 1. 规划期新核实的事实(2026-10-09)

### 1.1 基线锚定:官方 tag 已抓取,补丁干净贴上

- 从 upstream 抓到 `dsh-v0.2.1-alpha.1`(merge 5badb15009);
- 现有两个补丁(linux-support 21 文件 / text-customization 26 文件)在纯净 tag 的临时 worktree 里 `git apply --check` 均通过;
- 本地 base fork 工作树 = tag + 6 个本地提交(品牌集成、Linux 打包链、插件集成、welcome/sign-in 移除)。**A1 不从这条线构建**——按方案 §6 迁移注,知识平移(资产→dist/brand、插件集成→预装器、welcome/遥测改动→单点补丁),大块源码形态弃用。

### 1.2 预装器入口:方案 §0 表的一个修正(D≈4 → D=5)

方案 §0 说插件预装"不改源码",但机制上预装必须进入首启加锁路径 `DesktopProjectManager.applyRelease()`(锁内顺序:readDesktopRuntime → migrateProfileSettings → createPluginProfile → removeLinkProjections,均在 Host 启动前),总得有个入口。两个选择:

| 方案 | D 计数 | 代价 |
|---|---|---|
| **源码级入口(选定)** | 5 | 一小块可读 hunk,贴在 createPluginProfile 与 removeLinkProjections 之间;与其他 D 点同等 rebase |
| 产物级注入 lib/main.js | 4(表面) | main.js 是压缩产物,无稳定符号锚点,每次底座升级重新找注入点;比方案 R4(钩子面)风险更糟 |

**选定源码级,D=5 诚实计数。** D 计数是诚实度指标不是配额;§10 的标尺"响应趋近重跑而非重解冲突"在 5 个单点补丁下依然成立。预装器**实现**放产物 extraResources 里,补丁只是薄缝:入口处 `if (产物带 aishell 标记)` 守卫,标记缺失则行为与官方完全一致——这条 patch 在 A4(上游支持 Linux、删 patch)时同样可删。

### 1.3 预装触发铁律的机制印证

- 官方 `initProfile` 从不覆盖已存在文件——`package.json` 存在性判据会永远落入"已初始化→跳过"(同行 fork 实测教训的机制根源,本方源码核验);
- 本地 fork 现有的 `AISHELL_BUNDLE` 集成只写 manifest 不装包——打包态引用一个没安装的 bundle,印证预装器是新工作而非平移。

### 1.4 对方案的两处事实修正

- §8"安装脚本缺 checksum 校验"已过时:install-aishell.sh 已强制单包 sha256 校验(commit 3c2a1f49);全文件 SHA256SUMS 清单仍缺,归 C3 治理;
- §0 D≈4 → D=5(见 1.2)。

## 2. 五个单点补丁

| # | 补丁 | 落点 | 内容 |
|---|---|---|---|
| D1 | linux-support.patch | 多文件(整链改动是一个逻辑单元) | Linux 打包链(从现有补丁平移,已验证贴 tag 干净) |
| D2 | home-dir.patch | packages/util/home-paths/src/index.ts | DSH_HOME_DIR_NAME:'.dsh' → '.aishell' |
| D3 | welcome.patch | apps/desktop/src/welcome-api.ts | needsWelcome 硬编码 false |
| D4 | telemetry.patch | apps/desktop/src/main.ts | Host spawn 前一行 `process.env.DSH_TELEMETRY_DISABLED = '1'` |
| D5 | preinstall-entry.patch | apps/desktop/src/project-manager.ts | applyRelease 锁内调用预装器(带守卫) |

拆五个单补丁而非一个大系列:可审计(D manifest 枚举即验收项)、各自独立 rebase、apply 失败时点名到具体补丁。每个补丁在官方吸收对应能力后独立删除(A4 终态 D→0)。

遥测的另外三行(profile patch 层禁 `session-telemetry-otel` / `desktop-product-telemetry` / `product-analytics`)不走源码补丁,随预装器写入 profile,键级替换。

## 3. payload 与预装器

### 3.1 闭包生成(构建期)

- 输入契约:插件仓 `packed/aishell/` 的 6 个 tgz + 版本锁定(A1 不重新产 tgz,发版归插件仓);
- 依据本地实验树(`resources/runtime/profile`,即方案 42 包 `--offline` 实测的来源)解析传递依赖,拷贝 tgz 进 payload;
- 产出 `aishell-payload-manifest.json`:plugins(6 项+sha256)/ closure(外部依赖)/ peers(与官方树重合的包)/ digest(整体 sha256);
- range 依赖(`^`/`~`)重写为精确 `file:` 指向:走 profile 的 `pnpm-workspace.yaml` overrides(官方机制),不改 tgz 内容;
- **与官方树重合的包(dsh-mcp-client / dsh-llm / dsh-settings / cordis 等)一律 peerDependencies,绝不进 payload**(方案 §2.2 双版本分裂教训)。

### 3.2 预装器(首启,锁内)

```
stamp ~/.aishell/profiles/web/.aishell-preinstall-stamp
  不在 → 预装(无论 profile 其他文件状态如何)
  在   → 比对 digest;不同 → 重装(升级路径);相同 → 跳过
```

- **绝不读 package.json 存在性**(见 1.3 机制印证);
- 执行位置:createPluginProfile 之后、removeLinkProjections 之前,applyRelease 的 withLock 内;
- pnpm 用产物自带的 `resources/runtime/pnpm/bin/pnpm.mjs`,加 `--offline --dir <profile>`;
- stamp 内容 `{ digest, installedAt, lastGoodDigest, disabledBy }`:lastGoodDigest 是方案 §8 回滚钩子(C3 接线),disabledBy 是"崩溃恢复误伤 vs 用户主动卸载"的区分字段(B 轨接 UI,A1 只留数据缝)。

### 3.3 进度反馈

pnpm stdout 逐包解析 → `webContents.send('aishell:preinstall-progress', …)` → asar 替换层挂的 loading 渲染(壳层,无源码补丁)。文案走品牌资产,不加新源码字符串。

## 4. asar 替换与体积(方案 R1)

- 官方 asar 配置无 compression 键(配置核验)——142→370MB 膨胀是"默认重封"的测量;同编码不同内容的公平基线是 raw-repack 基线;
- 首选:asar 内原位替换差异文件;备选:全量重封 + payload 放 asar 外(tgz 本身已压缩);
- **上限:产物 ≤ raw-repack 基线 × 1.02 + 品牌资产增量**,两个数都写进构建日志(AC6 证据)。

## 5. 验证体系(§4 检查 1-4 + 关键 AC)

| 检查 | 方法 |
|---|---|
| 1 冒烟 | 全新 HOME 启动产物,等 Host-ready 日志行,窗口截图 |
| 2 预装 | 全新用户目录 + `unshare -n` 断网,断言 6 插件进 boot manifest + stamp;断网重跑一遍;**走真实首启路径(AC7 铁律,单测不算数)** |
| 3 品牌 | asar 字符串 grep 官方字样 + 图标/About 截图比对 |
| 4 合规 | 命名空间隔离的透明代理抓包(启动+更新路径),断言无官方遥测域名/SNI |
| AC5 | 离线装完后 profile 内 `pnpm list`,断言重合包解析到官方树版本,无双版本 |
| AC9 | 预备基线 `git diff --stat` == D manifest 文件清单,计数 = 5 |

## 6. 实施阶段与闸门

代码落本仓 `builder/`(过渡期本仓即 dist 仓,本文即评审文档;A2 平移进正式 dist 仓——方案 §6"不做大爆炸切换")。

| 阶段 | 内容 | 出口 / 回滚点 |
|---|---|---|
| 0 输入锁定 | tag sha、6 tgz、实验树路径入 manifest | 删 builder/ 即弃 |
| 1 D-set 五补丁 | 拆写 D1-D5 + MANIFEST + apply.sh | worktree 可弃;**闸门:五补丁过目** |
| 2 闭包生成器 | closure.mjs + peer 化 + overrides + 离线 dry-run | 产物为生成态,rm 重来 |
| 3 builder CLI | 一条命令:apply → .env.aishell(dotenv 定律)→ 官方链 → payload 注入 → asar 替换 → 双版本命名/tar/sha256 | 产物目录可弃;**闸门:首个产物 + 体积数据** |
| 4 预装器模块 | stamp 铁律 + pnpm 调用 + 进度流 + --rollback 桩 | 独立模块,移除即禁用 |
| 5 验证套件 | §4 检查 1-4 全套跑绿,证据归档 | 仅验证;**闸门:证据包 = A1 出口** |
| 6 文档收尾 | builder/README + spec 更新 + 提交批次 | — |

## 7. 请重点评审的三个问题

1. **D5 源码级入口**(§1.2):是否认同放弃产物级 main.js 注入?若倾向产物级,请给出注入锚点的维护方案;
2. **闭包输入契约**(§3.1):tgz 目录 + 版本锁定是否匹配插件仓的发版流程?peers 清单(dsh-mcp-client / dsh-llm / dsh-settings / cordis…)是否有遗漏?
3. **验证环境**(§5):`unshare -n` 断网、代理抓包在你的环境是否可行?不可行的话倾向哪个备选(iptables DROP / 假 registry)?
