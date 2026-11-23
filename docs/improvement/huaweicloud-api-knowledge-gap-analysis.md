# 线上 agent「不懂华为云 API」根因分析与修复排序

> 2026-11-23 分析。依据:线上会话日志
> `aishell-session-session-3af70456-3dfc-4ac8-b606-ab1486d3fc45.zip`
> (587 事件 / 93 次工具调用,逐事件核对),对照 plugins 仓
> (`aishell-dsh-plugins`,`aishell-deploy` 0.0.38 / `aishell-huaweicloud-docs`)
> 与 desktop 仓(`builder/preinstall/aishell-preinstall.mjs`)源码定位。
> 修复归属:插件仓项走 `team/main` 正常发版;线上基座项不适用补丁链。

## 0. 背景

会话任务链:查询账号资源 → 生产级部署销售看板(ECS + EIP + 独享 ELB,
cn-north-4,无 22 端口、无备案用 8080)→ 验证 → 清理。流程纪律
(门禁、成本确认、销毁预览)全程执行到位;但对华为云 API 的语义层
反复试错,agent 的方法论(假设→实验→收敛)是规范的,缺的是事实源。

### 会话中的六类试错

| # | 事故 | agent 实际行为 | 代价 |
|---|---|---|---|
| 1 | ELB `ipv4_subnet_id` 需 neutron_subnet_id,误用 VPC subnet `.id`(双 ID 体系) | "subnet could not be found" 重试 2 次,最后靠对照存量 ELB 的 `vip_subnet_cidr_id` 反推 | 3 轮 apply + 每轮重跑 4 个门禁 |
| 2 | ELB pool 设 `vpc_id` 未写 `type = "instance"` | apply 报 ELB.8902 才补 | 1 次失败 apply + 4 个门禁 |
| 3 | listener 删除持续 409 "conflict in the request" | 盲猜 6+ 种假设(protection_status、L7 policy、autoscaling、force_delete、PENDING_DELETE…),查 `apiexplorer` 拿到的还是 v2 契约(provider 走 v3) | 10+ 轮,root cause 未定位,靠 pool 删除后自然解开 |
| 4 | `protocol = "any"` 写进 secgroup_rule | v1.98 schema 拒绝(先验来自 AWS/旧版 provider) | 1 轮 validate 失败 |
| 5 | SCP 拒绝公网 ingress(SYS.0403) | 靠"窄 CIDR 试探"生产实验确认 deny 条件;读 Organizations ListPolicies 401 | 半轮 turn |
| 6 | health monitor 挂载误判(NOO_MONITOR / monitor_id 空 / 404 猜错 API 路径) | 凭状态字段猜测,未收敛 | 数轮 |

## 1. 六个结构性原因

| # | 结构性原因 | 会话中的直接表现 | 说明 |
|---|---|---|---|
| 1 | 知识设计就是「只给指针不给事实」 | 华为云知识全部依赖现场试错 | 系统提示 28KB 几乎全是部署流程与门禁纪律,没有一行华为云 API 语义;华为云文档插件注入的只有一个 llms.txt URL 加一条"禁止凭记忆回答"的纪律。persona 却宣称"擅长华为云部署运维"——能力承诺和知识注入是脱节的,模型只能靠通用语料的旧印象 + 现场检索。 |
| 2 | 检索通道止步于「参数契约」,拿不到语义 | ELB listener 删除 409 盲猜 10+ 轮未收敛 | `apiexplorer` 的 compact 契约只有 method/path/参数表,不含错误码、字段间约束和行为语义,而且数据源是 APIExplorer 文档元数据,会过期错版(查 DeleteListener 返回 v2 契约,provider 实际调 v3);`provider_schema` 来自 terraform 的 JSON 输出,天然不含字段 description。409 该排查什么、`vpc_id ⇒ type=instance` 这类条件约束,这三条路都给不出答案。 |
| 3 | 内置语料存在但不可见 | examples 里有正确写法的坑全部踩一遍 | deploy 插件打包时 fetch 了 provider 官方 examples 全量 zip(ipv4_subnet_id 双 ID、pool→listener 创建顺序等坑的正确写法都在里面),但流程提示里它只占一行"参考目标",没有"写 .tf 前先看 examples"的时机指引——整场 93 次工具调用中它被调用 0 次,等于语料白背在包里。 |
| 4 | 校验器在注入错误知识 | 只开 8080 的规则被误报"全端口开放" | 网络检查启发式(`network-checks.ts` `checkSecurityGroups`)只认字面量 `ports` 属性,不认 provider 文档钦定的 `port_range_min/max` 写法;而同一插件 plan 输出的安全组提取层(`security-groups.ts`)两种写法都处理了——同仓两处逻辑不一致。结果 agent 没有坚持正确写法,反而改成 `ports="8080"` 去迎合误报,校验器在把错误知识写回给模型。 |
| 5 | cost gate 把「已知免费」当「未报价」制造死锁 | 靠混入 EIP tags update 凑出报价记录过门 | 询价模块(`rating-map.ts`)只映射 9 类计费资源,ELB 的 listener/pool/member/monitor 这类真免费对象全部落入 unpriced 桶;而"空报价 ≠ 已批准"的门禁逻辑(`statesNothingBillable`:quoted==0 && unpriced==0)把 quoted=0、unpriced>0 一律拒绝。变更集只剩免费对象时 apply 永远过不去,agent 只能把已有资源的 tags update 混进变更集凑 priced record——环境在教它做 workaround。 |
| 6 | 线上环境把「自行验证」的能力全砍了 | 规格存在性靠存量 ECS 反推,每个"不懂"只能生产 apply 试错 | 线上 Linux 无 bubblewrap,文件沙箱直接拒绝执行任何 bash 命令(`lookup_specs` 大 JSON 截断 spill 到 /tmp 后无法解析);e2b 沙箱又因签名凭据问题创建失败(页面预览、user_data 尺寸测量全做不了)。模型本可用低成本手段自己验证假设,现在唯一的学习通道只剩对生产资源的真实 apply——错误成本被放大且全程可见。 |

**一句话**:不是模型学得慢,是架构没有给"懂华为云 API"留任何载体——
文档只给 URL、契约不含语义、语料不可见、校验器还误报,最后只能 apply 试错。

模型侧注脚:会话由 gateway 保留别名路由至 flash 档
(`aishell-preinstall.mjs` `writeAcpModelRoute` 钉死 `model: trial`)。
华为云在通用语料中占比低(双 ID 体系、SCP 语义、ELB 409 语义这类
只有文档和工单才知道的事实),任何通用权重都得靠外部检索补——
检索通道是主要矛盾,但换模型不解决 1–6 任何一条。

## 2. 修复方案排序

**评分口径**:
- 紧急度:不修的话,每个线上会话持续付出的代价(错误知识注入 > 流程阻塞 > 效率损耗)
- 工作量:S(<半天)/ M(1–3 天)/ L(3 天以上或需跨团队)
- 收益:修复后消除的试错轮次与波及面
- 风险:改动引入回归的可能性

| 排名 | 修复项 | 紧急度 | 工作量 | 收益 | 风险 | 优先级 |
|---|---|---|---|---|---|---|
| 1 | examples 语料前置进部署流程 | 高 | S | 大 | 无 | P0 |
| 2 | 修复安全组校验器"全端口开放"误报 | 高 | S | 中大 | 低 | P0 |
| 3 | 询价三分类(billable / known-free / unknown) | 中高 | M | 大 | 中 | P1 |
| 4 | apiexplorer 补错误码维度 + 修 v2/v3 错位 | 中 | M | 中大 | 中 | P1 |
| 5 | 恢复线上自验证能力(bash 沙箱后端 / e2b 凭据) | 高 | L | 大 | 中 | P1(并行线) |
| 6 | 线上预装华为云 per-service 技能包 | 低 | L | 中 | 低 | P2 |

### 2.1 examples 语料前置进部署流程(P0,第 1 名)

- **改什么**:部署流程指引(`aishell-deploy` `prompt.ts` FLOW)中,把
  `terraform_examples_export` 从一句话参考目标改成写任何资源 `.tf` 之前的
  必经步骤("先看 examples 里同类资源怎么写,再落笔")。
- **为什么排第一**:投入产出比最高——纯提示文案改动,不碰任何门禁和工具
  逻辑,零回归风险。本场踩过的坑(ipv4_subnet_id 双 ID、pool→listener
  顺序、type="instance")examples 里全是正确写法;语料已在包里,只是不可见。
- **验收**:重放同类 ELB 部署任务,examples 工具被调用,首轮 `.tf` 即通过 apply。

### 2.2 修复安全组校验器误报(P0,第 2 名)

- **改什么**:`network-checks.ts` 的端口识别支持 `port_range_min/max`
  写法,与同仓 `security-groups.ts` 提取层对齐。
- **为什么排第二**:唯一一个**主动向模型注入错误知识**的问题——每条按
  官方文档写法的 ingress 规则都被误报"全端口开放",且已实际诱导 agent
  放弃正确写法迎合误报。改动小(一个函数),影响每台带 Web 服务的部署。
- **验收**:`port_range_min/max=8080` 的规则零告警;既有测试回放。

### 2.3 询价三分类(P1,第 3 名)

- **改什么**:询价模块区分三种结果——可计价 / 已知免费(ELB 子对象、
  路由表等维护清单)/ 无法报价;已知免费计入 `nothing_billable`,
  只有"无法报价"才拦 apply。
- **为什么排第三**:一旦命中 apply 直接死锁,已实际诱导 agent 混入无关
  变更凑报价记录——在训练模型做 workaround,性质比效率损耗严重。
  不排 P0 是因为工作量中等:免费类型清单要维护,门禁判定要补测试,
  防止"免费清单"变成绕过成本确认的通道。
- **验收**:只含 ELB 子对象的变更集可直接过门;含变量规格的 RDS 仍被拦。

### 2.4 apiexplorer 补错误码 + 修版本错位(P1,第 4 名)

- **改什么**:契约输出带上 swagger responses 里的错误码表;对 v2/v3
  双版本服务(ELB 等)标注实际版本或提供版本选择。
- **为什么排第四**:只在故障路径显形,但显形时代价极高(listener 409 盲猜
  10+ 轮、查到 v2 契约而 provider 走 v3)。工作量中等且版本错位可能
  是 APIExplorer 数据源侧问题,需先探测元数据里有无版本信息。
- **验收**:查 DeleteListener 返回 v3 路径;错误码表出现在 compact 契约里。

### 2.5 恢复线上自验证能力(P1 并行线,第 5 名)

- **改什么**:二选一或都做——线上 Linux 镜像补沙箱后端(bubblewrap 或
  Landlock 内核)使 bash 工具可用;排查 e2b 沙箱签名凭据问题
  ("key service rejected the request signature")。
- **为什么排第五而不更靠前**:紧急度其实最高(bash + e2b 双失效砍掉了
  模型全部低成本验证手段,其他修复的效果都被它放大),但工作量 L 且
  **不在插件仓控制范围内**(涉及线上镜像基座与凭据运维,需跨团队协作),
  不应阻塞插件仓 P0/P1 发版节奏。建议独立并行线推进。
- **验收**:线上会话可执行 bash 解析 spill 大 JSON;可创建 e2b 沙箱出预览 URL。

### 2.6 线上预装华为云技能包(P2,第 6 名)

- **改什么**:把 per-service 的华为云技能(资源查询、ECS 诊断、OBS 管理
  等,技能市场已有成品)预装进线上 profile。
- **为什么排最后**:收益是分散的锦上添花,成本是持续的内容维护;
  在 2.1–2.5 落地后,技能包解决的多半是已被覆盖的问题。
  适合作为长期增强,不进本轮。

## 3. 建议节奏

1. **下一版插件发版搭载 2.1 + 2.2**(合计约一天:文案 + 单函数修复 + 测试);
2. **2.3 + 2.4 随后一版**(都在询价/契约模块,测试面有重叠,一起做省一轮回归);
3. **2.5 单开运维线**,按线上发版节奏走,不互相等;
4. **2.6 视 2.1–2.5 落地后的实测效果决定**是否启动。
