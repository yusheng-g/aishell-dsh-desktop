# aishell 身份链选型调研报告 —— 自建 IdP 与身份源接入

> 版本:v1.2(2026-10-27)· 状态:待评审(已经两轮外部 agent 审核+spike 实弹验证,待同事评审)
> 说明:本报告的 IdP 指 Identity Provider(身份提供商),非"内部开发者平台"(Backstage/Port 类)。调研范围:开源身份提供商选型 + 七个身份源的 OAuth2/OIDC 能力验证;架构与部署设计已移交后续任务(`10-27-identity-chain-design`),不在本报告范围。
> 结论速览:**推荐以 Casdoor v4.24.0 作为 aishell 自建 IdP 的首选原型**,七个身份源中五个外部登录门(微信/飞书/GitCode/WeLink/企业 IdP)加自建 IdP 自身,华为云 IAM 不是登录门而是联邦执行方向;WeLink 是唯一需要自写连接器的门,存在 Apache-2.0 的参考实现。**该推荐已经过飞书真凭证全流程实弹验证(第 8 节)。**
> 证据底座:6 份带完整抓取日志的研究文件(见附录 A),候选结论经正式 release tag(v4.24.0)复验,主选结论经本地 spike 实弹检验;查不到证据的主张一律标注 UNVERIFIED。

---

## 1. 背景与问题

战略文档[《aishell 面向企业开发者场景的思考》(v1)](aishell-strategy-v1.md)指出:企业采购的开关不是"能操作云",而是三件事——**每次操作找得到具体的人(身份)、每一步留得下痕迹(审计)、密钥与数据不出边界**。落地到工程,第一块地基是身份链(IdP → 短期凭证 → 执行身份绑定 → 审计可关联)。

本调研回答两个问题:

1. **七个身份源**(微信、飞书、华为云、企业 IdP、GitCode、WeLink、aishell 自建)各自能否作为上游 OAuth2/OIDC 提供方?
2. **自建 IdP 选哪个开源项目**?(aishell 第七个身份源就是它自己)

---

## 2. 身份源验证结果(问题 1)

每个源都做了**官方文档抓取 + 端点活体探测**(发假凭证,看返回的错误码——端点活着才会认真拒绝你):

| 身份源 | 能当登录门? | 协议形态 | 关键证据 |
|---|---|---|---|
| 微信 | ✅ | OAuth2"方言版":换 token 用 GET、appid/secret 走 query;无 OIDC discovery(404 实测) | [官方文档](https://developers.weixin.qq.com/doc/oplatform/Website_App/WeChat_Login/Wechat_Login.html)原话"基于 OAuth2.0 协议标准构建";token 端点假凭证探测返回 errcode 40013 |
| 飞书 | ✅ | **七源中最标准**:文档原话"本接口实现遵循 RFC 6749,推荐使用标准 OAuth 客户端库",支持 PKCE;无 OIDC discovery(404 实测)。spike 实测补充:v1 端点家族(`authen/v1/index` 等)与 v3 并存且至今全通 | [获取授权码](https://open.feishu.cn/document/common-capabilities/sso/api/obtain-oauth-code) → [获取 user_access_token](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/get-user-access-token-v3) → [获取用户信息](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/authen-v1/user_info/get);token 端点假请求返回标准 OAuth 错误(code 20063) |
| GitCode | ✅ | 标准授权码流程 | [官方文档](https://docs.gitcode.com/docs/apis/oauth):`gitcode.com/oauth/authorize` + `/oauth/token` + `api.gitcode.com/api/v5/user`;token 端点活体 400"授权码错误";无 OIDC discovery(返回 SPA 壳页) |
| WeLink | ✅ | 私有形态(类微信):JS SDK 扫码 → loginCode → 授权端点 → code → 后端 app ticket 换 userId | [WeLink 开放平台文档](https://open.welink.huaweicloud.com/docs/)(扫码登录第三方网站集成指导,企业内部应用目录);`login.welink.huaweicloud.com/sso/oauth2/sns_authorize` 实测 200(文档正文写的 `/connect/` 路径实测 404,**示例代码里的 `/sso/` 才是活路径**);无 OIDC discovery |
| 企业 IdP | ✅ | 标准 OIDC 契约(discovery 暴露四端点);SAML 侧为标准 IdP 元数据交换(未做探测验证) | [OIDC Discovery 规范](https://openid.net/specs/openid-connect-discovery-1_0.html);拿 Google 的 `/.well-known/openid-configuration` 实测验证了契约形态 |
| **华为云 IAM** | ⚠️ **不是登录门** | 实测为 OpenStack Keystone v3(`iam.myhuaweicloud.com/v3` 返回 Keystone v3.6 版本文档);官方 Go SDK 的 150 个 API 路径中**无任何 `/oauth/authorize`**;它的角色是**联邦消费方**(验证外部 IdP 的 token)+ AK/SK 执行方 | SDK 源码 `iam_meta.go` 全量枚举;联邦端点 `/v3.0/OS-AUTH/id-token/tokens` 是消费外部 id_token |
| aishell 自建 | — | 即选型决策本身,见下文 | — |

**架构含义**:华为云不是第七扇门,而是"被联邦进去的执行方向"——正确链路是自建 IdP 作为门,华为云 IAM 注册它为联邦 IdP,执行用 STS/agency 临时凭证。这直接改写了最初的"七源并列"假设。

---

## 3. 候选项目对比(问题 2)

候选范围:主流开源 IdP(Keycloak/Zitadel/authentik/Logto/Casdoor)加中文生态项目(MaxKey、ArkID)、GitHub topics(idp/oidc/identity)、best-of-digital-identity 排行榜、ory 家族;未被覆盖的区域见第 7 节未扫地图。

### 3.0 先排除从零自研 IdP

本报告的"自建"指**自托管**:自己运营、自己掌控数据与边界,但代码采用开源项目。**从零自己设计+实现一个 IdP 在第一步就被排除**,理由如下:

- **正确性等级不同**:业务代码出错是某个功能坏;IdP 出错是所有人以所有人身份登录、伪造 token 验不出来。token 签发/密钥轮换/防重放是密码学级的正确性要求,由数十年沉淀的规范栈(RFC 6749/7519/7636/8414…)和大量实战修正支撑,自研等于重走一遍。
- **零 CVE 不是奖状**:开源 IdP 的每条 CVE 都是一发真实打来、被发现、被修复的子弹——Casdoor 的 29 条 CVE 恰是 4.x 比 1.x 安全的原因。新写的安全代码"没有洞"的真相是**还没被打过**。
- **主场错位**:token 签发是全世界最卷的赛道之一(Keycloak 37.5k★、MCP 官方规范直接钦定 OAuth 2.1 栈),自研是用一个团队的工时追全职团队+社区的战斗测试,追平时人家又跑远了。
- **机会成本最致命**:aishell 的差异化地盘是"策略/审批/执行控制/验证/审计"治理内核(战略文档第 5 页)——市面上没人做好这个;同样火力砸进自研 IdP 是给开源世界当分母,砸进治理内核是修自己的护城河。
- **自研的优点也如实列出**:代码完全自有(某些合规场景硬要求)、无上游依赖与升级节奏绑定、可以做任意深度定制。若未来出现这类硬合规需求,正确的重开条件是"合规明文要求代码自有",而不是"感觉更可控"。

业界佐证:奥地利政府门户(200 万用户迁移)、日本制药企业(20 万医疗用户)、巴西联邦学院等——大规模机构全部选择自托管开源 IdP 而非自研(案例链接见 5.4 节)。

### 3.1 对比矩阵(源码/官方文档级验证,引用见附录 A 研究文件)

| 维度 | **Casdoor** | Keycloak | Zitadel | authentik | Logto | MaxKey |
|---|---|---|---|---|---|---|
| 星数(2026-10-26 时点值) | ~14.7k | ~37.5k | ~15.4k | ~26.1k | ~14.8k | ~2.0k |
| 许可证 | **Apache-2.0** | Apache-2.0 | **AGPL-3.0** | MIT 核心+企业收费 | MPL-2.0 | Apache-2.0 |
| 微信/企微/飞书 内置 | **✅✅✅ 全一等公民** | ❌(仅三方插件) | ❌ | 仅微信 | ✅ | ✅ |
| 钉钉/Gitee 内置 | ✅✅ | ❌ | ❌ | ❌ | 钉钉✅ | ✅✅ |
| **WeLink 内置** | ❌ | ❌ | ❌ | ❌ | ❌ | **✅(唯一)** |
| 组织架构同步(企微/飞书/钉钉) | **✅ 代码内建** | LDAP/SCIM | SCIM | AD/FreeIPA | ❌ | ✅ |
| OIDC/SAML/LDAP 企业门 | ✅/✅双向/✅ | ✅/✅/✅ | ✅/✅/✅ | ✅/✅/✅ | ✅/✅/❌ | ✅/✅/✅ |
| 审计日志 | ✅ Records(非 GET 默认,**logPostOnly 可配置**)+webhook | 默认关闭需手动开 | 事件溯源=内建审计 | Events 系统(增强审计收费) | logs 表(jsonb) | 全生命周期审计 |
| 部署形态 | **单 Go 二进制+SQLite 可选** | JVM+外置 DB | 单二进制+PG | Python+PG+Redis | Node+PG | Java/Spring+MySQL+Redis |
| 自建 IdP 能力(发自家 OIDC token) | ✅ 完整 OP | ✅ | ✅ | ✅ | ✅ | ✅ |

### 3.2 淘汰理由速记

- **Zitadel**:AGPL-3.0 传染风险,嵌入商用产品的法律包袱;零中国源。
- **Keycloak**:内建社交登录仅 12 个欧美平台([官方文档](https://www.keycloak.org/docs/latest/server_admin/)零命中中国平台);JVM+外置 DB 是五个里最重的;审计默认关闭。
- **authentik**:仅微信一等公民;谷歌/微软同步与增强审计是企业收费项;PG+Redis 双依赖。
- **Logto**:登录门齐(微信/企微/飞书/钉钉都有连接器)但**无组织架构同步、无 LDAP**——审计墙的供血管道缺失;自写同步模块的工作量远大于收益。
- **ory/kratos**:headless 身份服务、内建飞书/钉钉连接器(Apache-2.0),但无微信/企微/WeLink/Gitee,组织同步与本地账号目录形态也不满足联邦中枢的定位;保留其飞书连接器作参考。
- **MaxKey(dromara,Apache-2.0)**:唯一 WeLink 原生(`AuthHuaweiWeLinkRequest.java`),但 Java 全家桶形态+~2k 社区,不适合作主选;**定位为 WeLink 连接器的源码级参考**。
- **Dex/Pocket ID/OpenAM/ArkID/Goiabada 等**:Dex 无本地用户库(联邦壳)、Pocket ID 仅 Passkey、OpenAM 遗老(901★/许可证不明)、ArkID AGPL、Goiabada 204★——均不改变格局。

---

## 4. 推荐:Casdoor v4.24.0,以及为什么

**钉死版本**:v4.24.0(2026-10-25 发布的最新正式版)。五件承重事实**全部在 tag 上复验通过**:`idp/` 下微信/企微/飞书/钉钉/Gitee 连接器、`object/` 下三个 syncer、OIDC discovery+JWKS 路由、审计 Record 路径(`logPostOnly` 为配置项)、前端门清单(`web/src/lib/setting.tsx:1445-1453`)。

四条核心理由,每条可溯源:

1. **中国三大门全是一等公民**——微信/企微/飞书的连接器是源码内建(`idp/wechat.go`、`idp/wecom_internal.go`、`idp/lark.go`),不是三方插件。**假设:目标客户的登录门以微信/企微/飞书为主**(依据待客户调研确认;aishell 处于华为云生态,华为系客户以 WeLink 为主要门的可能性不低——那将是权重重排的触发条件,见第 7 节翻案条件)。
2. **许可证+形态最适合陪跑**:Apache-2.0 无传染;单 Go 二进制+SQLite 可选(README 原话"A single Go binary plus a database. No JVM, no operator, no cluster required.")——唯一能 plausible 嵌在 aishell 旁边的体量。
3. **组织架构同步是审计墙的供血管道**:企微/飞书/钉钉 syncer 内建(`object/syncer_wecom.go` 等)——"人是哪个部门的、归谁管、离职了没"从这里来,权限判定与有意义审计记录的前提。
4. **与 agent 生态同构**(详见第 5 节):它的 MCP 授权实现(OAuth 2.1+PKCE+RFC8414)与 MCP 官方规范同构,是现成的参考架构。

**与 aishell 技术栈的关系**:aishell 是 TS,Casdoor 是 Go——**这是协议级对接不是代码级对接**(OIDC 标准契约+JWKS 本地验签+webhook 审计回调),aishell 侧全部新代码都是 TS;唯一要写的 Go 是 WeLink 连接器(几百行,照 `idp/` 模板,参考 MaxKey 的 Apache-2.0 实现),可隔离在 fork/上游贡献。

---

## 5. 业界实践与标准参照(agent 相关)

这是本报告的重点参照部分:aishell 的"受治理执行层"定位与 agent 生态的身份实践直接相关。

### 5.1 MCP 官方授权规范:agent 生态已经选定 OAuth 2.1

MCP(Model Context Protocol)是当前 agent-工具互操作的事实标准。其[授权规范](https://modelcontextprotocol.io/specification/draft/basic/authorization)声明基于以下规范构建:OAuth 2.1([IETF draft-ietf-oauth-v2-1-13](https://datatracker.ietf.org/doc/html/draft-ietf-oauth-v2-1-13))、RFC 6750、RFC 8414、RFC 7591、RFC 8707、RFC 9728、RFC 9207、OIDC Discovery 1.0(规范清单及抓取记录见研究文件 verification-round.md)。

Casdoor 与该规范栈的对应关系(逐项标注验证状态):

| 规范项 | Casdoor v4.24.0 | 验证状态 |
|---|---|---|
| OAuth 2.1 / PKCE | `code_challenge`/`code_challenge_method` 参数 | ✅ 源码级(casdoor-agent-claim.md) |
| RFC 7591 DCR | `/api/oauth/register` 端点 | ✅ 源码级(同上) |
| RFC 8707 资源指示器 | 实现于授权流程 | ✅ 源码级(同上) |
| JWKS | `/.well-known/jwks` 路由 | ✅ 源码级(同上) |
| RFC 8414 授权服务器元数据 | `/.well-known/oauth-authorization-server` 路由(`routers/router.go:414`,注释明写 RFC 8414);demo 实例活体探测返回合法元数据 JSON | ✅ 源码级+活体(verification-round.md 第五轮) |

含义:aishell 若把"给 agent 发短期窄权限凭证"作为身份链的一环,遵循 MCP 授权规范即与主流 agent 客户端生态同栈;Casdoor 的对应机制已在源码级逐项验证。

### 5.2 "Agent-first IAM"是真实趋势,且有人已跑在前面

- [Casdoor 仓库](https://github.com/casdoor/casdoor)(~14.7k★,Apache-2.0)自述"Agent-first IAM / LLM MCP & agent gateway"——**源码级查证为真**:内置 MCP 服务器(`/api/mcp`,把管理操作暴露为带 scope 门控的工具)、MCP 反向代理(每工具白名单+调用者凭证自动替换为上游 token)、agent 遥测摄入(OTLP)。它的 [MCP 安全文档](https://casdoor.ai/docs/llm/mcp-security/)几乎就是 aishell 身份链的蓝图("作为 OAuth 2.1 授权服务器守门 + 遥测后端记录发生了什么")。
- [MCP 官方 servers 仓库](https://github.com/modelcontextprotocol/servers)(91,597★,2026-10-27 时点)证明生态规模。
- GitHub 搜索 "agent identity oauth MCP"(服务端渲染结果):第一名是 Casdoor,其后是 theauth、grantex、descope-playwright-mcp-auth 等 agent 身份新生项目——方向被生态确认,但 Casdoor 是其中唯一同时具备企业 IdP 完整能力的实现。
- headless 先例:[ory/kratos](https://github.com/ory/kratos)(~13.9k★)证明"API-first 身份服务"形态可行,它内建了[飞书](https://raw.githubusercontent.com/ory/kratos/master/selfservice/strategy/oidc/provider_lark.go)与钉钉连接器(Apache-2.0,可作参考)。

**对 aishell 的定位启示**(继承自研究评估):Casdoor 的地盘是"授权服务器+工具门控",**不做执行治理**(沙箱、命令执行、会话记录)。aishell 的护城河在执行侧——两者互补大于竞争,但时间窗口真实存在。

### 5.3 企业侧参照

- 微软 Entra Agent ID、Auth0 AI 的产品页在调研期间两次尝试均 404(抓取记录见 verification-round.md 第五轮),无法引用原话——"agent 身份治理是企业 IAM 厂商的共同移动方向"这一判断目前**仅有 MCP 规范与 Casdoor 路线两条独立证据**,厂商侧佐证 UNVERIFIED。
- 传统企业门(AD/LDAP/SAML)在五个候选里全覆盖,Casdoor 另有 [SAML 双向](https://casdoor.ai/docs/how-to-connect/saml/overview/)与 [LDAP 同步+认证](https://casdoor.ai/docs/ldap/overview/)文档。

### 5.4 真实产品/机构的自托管案例

"自托管开源 IdP"这个模式本身的业界实证——[Keycloak 官方案例墙](https://www.keycloak.org/case-studies),机构点名、量级明确、每条链到 CNCF 官方案例页(全部实测可达):

- [奥地利政府企业服务门户(USP/BRZ)](https://www.cncf.io/case-studies/brz-migrated-the-austrian-business-service-portal-with-2m-users-to-keycloak/):**200 万用户**整体迁移到 Keycloak 的电子政务门户(案例正文 23 处 Keycloak 实述);
- [日本某制药企业(Infosys 客户)](https://www.cncf.io/case-studies/infosys-ltd-client-5/):Azure 上自托管 Keycloak,**20 万医疗用户**统一认证;
- [IFTM(巴西联邦学院)](https://www.cncf.io/case-studies/iftm/)、[OpenTalk](https://www.cncf.io/case-studies/opentalk)、[日立](https://www.cncf.io/case-studies/hitachi-ltd):SSO 现代化/合规认证案例。
- CERN:Keycloak 官网案例墙称其 SSO 为核心服务(30 万用户/1.3 万客户端),但其链接指向的 CNCF 页面是 CERN 的云原生案例(零处 Keycloak)——**tile 文案与链接内容脱节,该组数字源不可核,仅作参考不作引用**。

**对 Casdoor 的诚实减分项**:其官方用户墙(casdoor.ai/users/)列了 23 个 logo(Intel/VMware/思科/腾讯等),但逐条核对后**多数链接指向 casbin(其兄弟授权库)的 issue/PR 甚至 LinkedIn 检索页,不是"拿 Casdoor 当 IdP"的部署证据**;代码级核实的仅 intel/rmd 与腾讯 TKE 在 go.mod 引用 casbin 库。**Casdoor 缺少点名的 IdP 级生产部署公开案例**(证据见 verification-round.md Round 6)。这个弱点被两个事实对冲:自托管开源 IdP 的模式本身已被上列机构验证;且 aishell 只依赖 OIDC 标准契约(第 7 节迁移预案),Casdoor 若失约有廉价的退路。**第一手实证已由 spike 补上**(第 8 节:飞书真凭证全流程 + TS 验签通过)。

---

## 6. 七源接入路线图(推荐映射)

| 源 | 路线 | aishell 侧工作量 |
|---|---|---|
| 飞书 | Casdoor 内置 `idp/lark.go`(spike 实测走通:真 app_id 扫码→自动建档→JWT 签发→TS 验签,见第 8 节;实测走的是飞书 v1 端点家族,至今全通) | 零代码,注册自建应用+配置(已按此方式实弹验证) |
| 企业 IdP | 内置通用 OIDC(自动 discovery)/SAML/LDAP | 零代码,每客户配置 |
| 微信/企微 | 内置连接器+syncer | 零代码,平台注册应用 |
| 钉钉/Gitee | 内置 | 零代码 |
| GitCode | 通用 Custom OAuth 槽(端点已验证标准形态);`api/v5/user` 响应形态进槽可能仍需薄适配(仿 `idp/gitee.go`) | 小:配置+可能一个薄模块 |
| **WeLink** | **自写 `idp/welink.go`**(唯一缺口);参考 MaxKey 的 Apache-2.0 实现;路径用 `/sso/oauth2/sns_authorize` | 中:估几百行 Go,可 fork 隔离或上游贡献 |
| 华为云 | **不作为登录门**:自建 IdP 联邦进 IAM(OIDC IdP 注册),执行用 STS/agency 临时凭证 | 架构级:身份链设计的核心环节 |
| 华为云审计关联 | Casdoor Record.user ↔ aishell 执行日志 ↔ 华为云 Cloud Trace Service(CTS)的 join 键设计 | 设计任务待定 |

---

## 7. 风险与攻击面

1. **tag 漂移**:v4.24.0 发布于 2026-10-25——Casdoor 发版很快,设计/实施开工时需重新钉 tag 并 diff 五件承重事实。
2. **WeLink 路径为文档级裁决**:飞书登录已由 spike 实测走通(见第 8 节);WeLink `/sso/` 路径仍来自文档与活体探测,留待其连接器任务实测。
3. **syncer 存在 ≠ 同步好用**:字段映射、分页、部门树折叠未实测,需拿真租户跑一个。
4. **审计覆盖**:`logPostOnly` 是配置项(好消息),但读操作审计的完整语义(配置键名、默认值、扩展点)未追到底。
5. **社区体量**:~14.7k★ vs Keycloak ~37.5k★;边界路径(SAML 互操作怪癖、LDAP 变体)成熟度未经本调研测试。
6. **安全态势**:GitHub 安全通告为零(不走 GitHub advisory 流程),但 NVD 收录 **29 条 CVE**(含 2025 年 critical 级 CVE-2025-4210,SCIM 端点;SQL 注入、任意文件写入/删除、CSRF、XSS、权限校验缺陷类——逐条分类见 verification-round.md Round 5 addendum)。已分类样例的影响版本均 ≤1.811.0,**未触及 4.x 线**(v4.24.0 中招与否:样例层面无,但 29 条只核对了 10 条,余 19 条版本范围 UNVERIFIED——安全评审首查项)。同口径公平性:Keycloak/MaxKey 的 CVE 史未在本报告拉取对照(老牌 IAM 项目 CVE 史普遍更长,29 这个数字不构成 Casdoor 特有风险信号),一并留给安全评审。嵌入企业身份链前必须做一轮安全评审;SQLite 单机形态的适用边界(多副本需换 MySQL/PG+Redis)也需在设计任务里裁决。**运维/维护成本测算(TCO)显式留给设计任务**,不在本报告范围。
7. **未扫区域**:Gitee 生态(API 对游客关墙)、商业方案(范围外)、ory Cloud 打包、Entra/Auth0 厂商页(两次尝试 404)。

**翻案条件**(什么证据出现时应重开选型):

- WeLink 成为硬需求且自写连接器不可接受 → 重估 MaxKey(唯一 WeLink 原生,Apache-2.0)。
- 客户调研发现目标客户以企业 IdP(AD/LDAP/SAML)为主、中国 IM 门占比低 → Keycloak/Logto 权重回升。
- spike 阶段任一承重事实在真实环境失效(飞书登录、syncer、验签) → 回到对比矩阵重新裁决。

**迁移预案**(结构性优点,说破):aishell 侧只依赖 OIDC 标准契约 + JWKS 验签 + webhook 审计回调(见第 4 节技术栈关系),理论上可换任何兼容 OP——**切换成本被标准契约封顶**,项目锁定风险敞口是"重新配置+重导账号数据",不是"重写集成"。

---

## 8. 建议的下一步

1. **spike 已完成**(2026-10-27,记录见 `.trellis/tasks/10-27-identity-chain-design/research/spike-record.md`):本地 Casdoor v4.24.0(tag 源码编译,单二进制+SQLite+WAL)→ 飞书真凭证扫码登录 → 用户自动建档(`aishell-org`,lark 字段绑定飞书 open_id)→ 三枚 JWT 签发 → **TS 侧 jose/JWKS 验签通过**(RS256,sub=飞书 open_id)。五条判据:**1/2/4 通过**(判据 4 确认 `logPostOnly` 默认 true),**3/5 如实挂起**(需真租户通讯录凭证与第二个 IdP 实例,超出本轮 spike 可用范围,非失败)。**无判据失败——重开选型条件未触发,Casdoor 主选经实弹检验成立。**
2. spike 实测沉淀的部署事实(设计任务检查单):origin/originFrontend 必须显式配置(否则 discovery 文档损坏);前端是独立 SPA 需单独构建;SQLite 写并发需 WAL+busy_timeout(高写场景换 MySQL/PG);注册三开关与链(应用 EnableSignUp × 组织非 built-in × provider canSignUp);飞书 redirect_uri 精确字符串匹配(20029);各层 code 均一次性;**飞书 v1 端点家族 2026 年依然全通**(Casdoor 的 Lark 连接器走的正是这条)。
3. 遗留验证项(移交设计任务):真租户 syncer 部门树映射、`logPostOnly=false` 的读操作审计范围、企业 IdP SAML/OIDC 互操作样本。
4. 设计任务必须先裁决的开放问题:**部署形态**(Casdoor 作为企业侧服务独立运营,还是随 aishell 打包交付——直接影响"单二进制+SQLite 适合陪跑"论证的适用场景)、目标客户身份源分布调研、WeLink 连接器"现在写 vs 缓一缓"(推荐:首发不带 WeLink,独立后续任务)、Casdoor 安全评审(CVE 史+部署形态加固)。
5. 决策记录需明确:**只用 Casdoor 的 OP 角色**(发 token+联邦),MCP 网关按需后置——aishell 自己的执行网关才是护城河。

---

## 附录 A:证据文件清单(6 份,含完整抓取日志)

存于 `.trellis/tasks/archive/2026-10/10-26-idp-research/research/`(本地):

| 文件 | 内容 | 抓取量 |
|---|---|---|
| identity-sources.md | 七源 OAuth/OIDC 验证,逐源端点+活体探测 | ~70 条 fetch 记录 |
| idp-comparison.md | 11×5 连接器矩阵+推荐 | ~60 条 |
| idp-facts.md | 五项目许可证/形态/审计/同步 | ~56 条 |
| casdoor-agent-claim.md | Casdoor MCP 网关源码级查证+竞争评估 | ~33 条 |
| external-sweep.md | 外部候选扫描(MaxKey/kratos 纳入对比) | ~30 条 |
| verification-round.md | v4.24.0 tag 复验+V2 飞书双端点裁决+WeLink 路径裁决 | ~20 条 |

## 附录 B:核心引用链接汇总(均为调研期间实际抓取)

**标准与规范**
- MCP 授权规范:https://modelcontextprotocol.io/specification/draft/basic/authorization
- OAuth 2.1 草案:https://datatracker.ietf.org/doc/html/draft-ietf-oauth-v2-1-13
- OIDC Discovery:https://openid.net/specs/openid-connect-discovery-1_0.html

**推荐项与其源码**
- Casdoor 仓库:https://github.com/casdoor/casdoor (Apache-2.0)
- v4.24.0 tag 源码(承重文件):https://github.com/casdoor/casdoor/tree/v4.24.0/idp · …/object/syncer_wecom.go · …/controllers/wellknown_oidc_discovery.go
- Casdoor MCP 安全文档:https://casdoor.ai/docs/llm/mcp-security/
- Casdoor MCP 认证配置:https://casdoor.ai/docs/mcp-auth/setup/

**身份源官方文档**
- 微信网站应用登录:https://developers.weixin.qq.com/doc/oplatform/Website_App/WeChat_Login/Wechat_Login.html
- 飞书 user_access_token(v3):https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/get-user-access-token-v3
- GitCode OAuth:https://docs.gitcode.com/docs/apis/oauth
- WeLink 开放平台文档(扫码登录第三方网站集成指导):https://open.welink.huaweicloud.com/docs/
- 华为云 IAM SDK(联邦端点枚举):https://github.com/huaweicloud/huaweicloud-sdk-go-v3

**对照与参考实现**
- MCP 官方 servers:https://github.com/modelcontextprotocol/servers
- ory/kratos(飞书/钉钉连接器):https://github.com/ory/kratos
- MaxKey(WeLink 连接器参考):https://github.com/dromara/MaxKey · https://raw.githubusercontent.com/dromara/MaxKey/main/maxkey-starter/maxkey-starter-social/src/main/java/me/zhyd/oauth/request/AuthHuaweiWeLinkRequest.java
- Keycloak 服务端管理文档(社交登录清单):https://www.keycloak.org/docs/latest/server_admin/

---

*过程材料(约 270 条带 HTTP 状态的抓取记录)见附录 A。*
