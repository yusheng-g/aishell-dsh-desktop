# Base-Upgrade Law — 底座升级的法定流程(任何会话/任何人)

Scope: 任何把 `builder/dset/apply.sh` 的 TAG / `builder/cli.mjs` 的默认
base / `builder/dset/MANIFEST.md` 头部换到新官方 tag 的任务(即"底座
升级")。本文是施工合同——**底座升级未走完本流程的产物禁止上 OBS**。

## 0. 为什么有这部法

2026-10-19 的 alpha.30 → alpha.31(rc.2 底座)现场事故:电池全绿
的产物,真人 VMware 升级后 Host 启动死锁(18 插件等 systemPrompt)。
根因:profile 的 `@deepseek-ai/*` 符号链接指向
`.aishell/.official-tree/<旧底座版本>/`,pnpm 离线安装看到旧链接满足
同 `'*'` 规格就跳过重链,profile 半新半旧。**电池盲区:全链验证永远
全新 HOME,"升级保留 HOME"路径自动化从未走过。**修复(8f09bd03)
只堵了已发现的一个口子;本法定义的是**结构性防线**,防的是下一类
"底座变了而某处还指着旧底座"的坑。

## 1. 升级面清单(底座升级的改动面 = D-set 补丁 + 这些)

底座升级不只是 rebase 补丁。**自有代码面**必须逐项过:

| 面 | 位置 | 检查什么 |
|---|---|---|
| D-set 补丁 | `builder/dset/*.patch` | 按 dset-patch-law rebase |
| preinstall | `builder/preinstall/aishell-preinstall.mjs` | **一切 runtime 路径拼接**(pnpm/node 入口、primary-runtime 布局、asar 内树)——官方挪目录不会通知你 |
| launcher/wrapper | `builder/launcher/*` | 二进制名、runtime 布局引用 |
| update 链 | `builder/update/*.mjs` | asar 路径、版本比较语义 |
| install 链 | `builder/install/*` | unpacked 布局假设 |
| verify 电池 | `builder/verify/verify.sh` | 官方 stdout 格式变化("dsh web: http" 等 grep 锚点)、asar 树布局假设 |

### 物化闭包的形态法(2026-11-13,0.0.4-test.1 VM 实战立法)

`materializeOfficialTree` 的依赖闭包遍历**必须同时支持 pnpm 平铺与 npm 嵌套两种 node_modules 形态**。沉睡盲区的实测案例:闭包按"asar 根平铺"假设读每个包的 manifest,遇到嵌套包(`dsh-host-webserver/node_modules/negotiator`)时 `existsSync(asarRoot/<name>)` 为假→静默跳过→其依赖(content-type)永不物化→Host 启动即死 `Cannot find module 'content-type'`。修复后遍历按**位置**解析(Node 向上查找链:消费方自身 node_modules→祖先链→根),拷贝保留嵌套形态(asar 实测 10 个同名多位置包、9 个双版本并存——平铺拷贝必丢版本)。**任何 materialize/link 遍历的测试必须覆盖两种形态**;验收前的金标准:用真实 16-peer 清单对真 asar 物化,断言新旧输出树 diff 为严格超集。

**施工动作:底座 tag 切换后,`grep -rn "runtime\|asar\|primary-runtime" builder/{preinstall,launcher,update,install,verify}/` 逐条人审**——rc.2 那轮 preinstall 的 pnpm 路径就是这么漏的(电池才抓到,代价一轮)。

## 2. 升级路径必须进电池(结构性防线,缺一不可)

发布前必须有一条**真实 HOME 保留**的升级腿,四选一(推荐 A):

- **A. verify.sh --previous <旧版 unpacked>**:旧版应用先启动 seed
  profile → 新应用在同一 HOME 启动 → Host ready 即绿。release.sh
  的 `battery` 子命令应把它接进默认流程(现状:--update 有、
  --previous 无人调用,盲区即在此)。
- B. 手工等价序列(见 §3 的复现脚本)。
- C. 真机升级测试(用户/同事机器)——最终裁决,但不能替代 A/B。
- D. 电池新 HOME 全绿 + 明示记录"升级腿本轮未跑"——**仅在旧
  HOME 形态与本版完全同代时可用**(payload digest 未变且底座未变,
  即纯版本戳 bump;与 runbook 的 --skip-battery 同一裁量级别)。

**判定标准:升级腿的产物必须用与本轮发布同一 sha 的包跑出 Host
ready。**

**形态迁移律(2026-12-18,AppImage 迁移实战立法;2026-12-21 修订)**:
当产物的传输形态换代(tar.gz → AppImage),执行迁移跳的是**旧安装里
的升级链字节**——CLI 路径硬编码旧形态名(产物名来自 feed 的 version
字段拼 URL,不读 url 字段),解包原语也是旧的;应用内按钮路径则由旧
update 模块下载 **feed 的 url** 进暂存区,再由旧启动链用 `tar -xzf`
解包这个暂存文件。治法不是改旧字节(不可能),而是:(a) 在**版本目录**
和 **latest/** 里同时供应旧形态名的等价产物(tar-form companion:同
一棵树、旧链的原语可解包),让旧链用它自己的名字、自己的原语、自己
的原子换树完成这一跳;(b) companion 存在期间 **feed 的 url 广告
companion**(否则按钮路径暂存 AppImage,旧链解不开);(c) 新启动链的
解包分支按**手上的文件后缀**选原语(暂存文件名来自 feed url,可能与
目标直连名不同)。新装(install.sh)与新版启动链的直连 curl 自己按名
下 AppImage,不读 feed url。companion 一直带到 tar 时代存量升级清空为
止,无 companion 的构建 feed 自动回到 AppImage。

**电池攻击目标随插件线迁移律(2026-12-23,arm64 线 0.0.45 判例)**:
电池 tamper 腿的攻击行/移除断言/Host verdict 钉的是**具体产品插件 id**,
而守卫 `productRowIds()` 动态从已装 bundle manifest 读——插件线摘掉某包
(如 aishell-llm 随死域名退休)后,该 id 不再是产品行,断言钉死它必红
(产物其实健康)。修法:攻击目标换**每条插件线都携带**的产品行(判例:
aishell-brand),并在提交信息写明迁移依据。

**正则锚点三向验证律(2026-12-23,launcher/install 锚点三连判例)**:
改任何 pgrep/pkill/grep 的模式字面量,必须三向验证:(a) 真实目标命中
(真进程/cmdline);(b) 不误伤(别家 HOME/别的目录不命中——注意 ERE 优先
级:`$DIR/a|$b` 的 DIR 前缀只绑左半边,右半边须自带 `$DIR` 前缀);
(c) 不自匹配(链自身 cmdline 内嵌模式文本——方括号单字符守卫 `[d]`
让正则不匹配携带字面 `[d]` 的串;`--expose-internals` 子进程是升级链
自身机械,不是"运行中的应用",锚点须排除)。禁改完不验。

**快照重锚律(2026-12-22,0.3.0 preset 判例)**:dist 侧存在三类
"官方形态的重述快照"——preset 人格行(PRESET_PERSONA_ROWS)、品牌
规则表、插件钉定清单。底座/插件线变更时它们**不会自动跟随**,官方
改了 preset/文案/包集,快照就过期(后果:新会话 agent-preset/invalid、
品牌计数漂移、插件静默失活)。底座升级必做:diff 官方新形态与快照,
逐键对齐。电池没有新建会话腿,preset 类漂移只能手测暴露——别指望
电池兜底。

## 3. 手工升级腿(五分钟,任何机器)

```bash
# 旧版 seed(上一版的 unpacked,或公网拉回解包)
HOME=/tmp/upg-test <旧版>/linux-unpacked/@deepseek-aidsh-desktop \
  --no-sandbox --disable-gpu &   # 等它打出 dsh web: http 后关掉
# 新版同 HOME 启动 —— 唯一判定
HOME=/tmp/upg-test <新版>/linux-unpacked/@deepseek-aidsh-desktop \
  --no-sandbox --disable-gpu 2>&1 | grep -m1 "dsh web: http" \
  && echo UPGRADE-LEG-GREEN || echo UPGRADE-LEG-RED
```

RED 时第一证物:`~/.config/@deepseek-ai/dsh-desktop/logs/crash-*-host.log`
+ profile 链接审计
`ls -la ~/.aishell/profiles/*/node_modules/@deepseek-ai/ | grep -c <新底座版本>`
(应为全部;混指旧版本 = 本法 §0 同族缺陷)。

## 4. 同事在自己电脑上升级的 SOP(终端用户视角)

底座升级版发布后,普通升级用户**什么都不用做**——修复后的
preinstall 在启动时自动清旧链重装。**但发布方**(你/任何会话)必须:

1. §2 的升级腿绿了才允许动 latest(手动四步,见 RELEASE-ONE-LINER.md;publish 子命令已于 2026-11-11 移除);
2. 版本目录预传(测试)时,在发布说明里写明"升级腿已跑/未跑";
3. 升级腿 RED 的包**必须从版本目录撤下**(hcloud obs rm),防
   pinned-channel 用户撞上。

## 5. 错误矩阵

| 条件 | 预期 |
|---|---|
| 底座升级未跑升级腿就 publish | 流程违规(§2),回滚发布 |
| 升级腿日志混指旧树(`grep -c <新版本>` ≠ 链接总数) | 本法 §0 同族缺陷,preinstall 清理范围再扩 |
| verify.sh update 场景(feed 流)绿但 --previous 腿 RED | 以 --previous 为准——feed 流不覆盖 HOME 保留 |
| 官方 tag 大版本(0.3) | 本法全流程 + payload peers 重切 + 插件仓 PR 先行 |
| 品牌兜底腿 RED(底座新增了泄漏表面) | 本法 §5a 协议:逐条分诊,加规则或加豁免,电池再绿才算完 |
| brandRules hard 规则构建红(底座改了已知字符串) | 按报错更新 find/expect(数新形态),不许删规则糊弄过去 |

## 5a. 品牌协议(每次底座升级必做)

品牌替换是"两半一份契约",升级 agent 必须同时知道两半:

- **编辑半**: `builder/brand/asar-brand-swap.mjs` 的 brandRules 表
  (精确字符串替换,hard 计数锁)+ brandInserts(锚点插入;
  `builder/cli.mjs` 导入并驱动它)。上游**改动**任何被替换
  字符串 → 构建红(计数双向漂移都拦)。
- **发现半**: `builder/verify/asar-brand-audit.mjs`(全量兜底扫荡,
  白名单内置于脚本)。上游**新增**任何泄漏表面(新 UI 文案文件、
  新 profile 帮助、新报错前缀)→ 电池红。verify.sh 的
  `brand: backstop sweep` 腿在每次电池运行时自动执行它。

底座升级时的操作序:

1. 电池跑起来,`brand: backstop sweep` 腿会给出 file:line 级泄漏
   清单(手工路径: `node builder/verify/asar-brand-audit.mjs
   <app.asar>`)。
2. 逐条分诊,只有两类归宿:
   - **用户可见**(帮助/报错/界面文案/协议身份/写给用户的文件)→
     brandRules 加 hard 规则,find/expect 按实测计数;
   - **内部标识**(包名/DSH_* 环境变量/manifest 键/禁用或未挂载
     的包/README 元数据)→ asar-brand-audit.mjs 的白名单加条目,
     **必须写理由注释**。
3. 禁止:删规则或删白名单条目来"消红"而不记录原因——表面若真
   在上游消失了,删除时要在提交信息里写明依据。
4. 电池再绿(含兜底腿),品牌面才算升级完成。

教训背景(2026-10-30):早期的全量扫荡带 3MB 文件早退,漏了
settings-account 的 18 处文案;兜底腿第一次真跑就抓到了它。
封闭清单(逐文件 grep)永远追不上开放表面(整个 asar),这就是
兜底腿存在的原因。

### 品牌规则表的内容寻址路径(2026-11-09,rc.5 构建实红)

`dsh` 包的 CLI 插件命令助手 chunk 是打包器**内容寻址**的文件名
(rc.2 线为 `plugin-BiveYA7h.js`,rc.5 为 `plugin-CII1YVYV.js`)。
brandRules 里指向它的规则**禁止钉死哈希路径**——底座一升
级哈希必变,hard 规则对不存在的文件路径直接构建红。规则表用
`{ glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/plugin-*.js' }` 形态,
由 `swapAsarBrand` 的 `resolveRulePath` 对**活体 asar 头**解析:
恰好一个匹配才放行,0 或多个都大声失败(静默零匹配会让插件命令
面漏品牌)。

平台专属包的品牌规则带 `platforms` 字段:包的 `package.json os` 只列出
部分平台时(如 `dsh-cua-windows` 为 `[win32, linux]`),其它平台的目标
asar 里没有该包文件。规则在 `platforms` 未含当前平台且 asar 头里没有该
文件时跳过并记日志;文件存在则照常执行 hard 计数校验。没有 `platforms`
的规则遇到缺失文件必须大声失败(`@electron/asar` 的 `getFile` 抛 not
found),不许静默跳过。

两条配套教训:

- **asr 头遍历的层级**: `filesystem.header` 是 `{files:{...}}`,
  遍历入口传 `headerObj`(不是 `headerObj.files`)——传入
  `.files` 后内层再取 `node.files` 就差了一层,第一层拿到 0 条目。
- **验证物必须是实际代码**: 解析器逻辑的离线验证脚本从"想当然
  的正确层级"起遍历,验证绿了构建却红。验证方式是把 cli.mjs 里
  **实际的解析器源码**提取出来跑真 asar;想象中的逻辑副本不算数
  (真样本法在构建链的翻版)。

## 6. 与既有规范的关系

- dset-patch-law:补丁怎么 rebase——本法的 §1 第一步。
- release-pipeline(battery/publish 闸):本法的 §2 是它电池腿的
  **新增必选项**(底座升级类发布)。
- runbook 的 --skip-battery 裁量:不适用底座升级,§2 的 D 档是
  更窄的例外(payload 与底座均未变的纯戳 bump)。

## The rebase close-out law (2026-11-10, the mac-builder fresh-clone incident)

A base-upgrade session that replays the D-set onto a new tag MUST re-cut the
`.patch` files in the SAME session, and the close-out gate is mechanical:
on a PRISTINE worktree of the pinned tag, `apply.sh`'s chain must apply
clean, and the replayed tree must be byte-identical to the verified
worktree across every patch-domain file. A worktree-replay that leaves the
patch files at the old era greenlights every local build while a fresh
clone cannot apply the chain at all (13/19 mismatched found by the mac
builder); the same blind spot is how D11 silently vanished once. The
re-cut method: chain-checkpoint generation — patch i's baseline is the
checkpoint after patches 1..i-1, its content is that checkpoint diffed
against the verified final state restricted to patch i's file set. Never
hand-edit hunk headers.
