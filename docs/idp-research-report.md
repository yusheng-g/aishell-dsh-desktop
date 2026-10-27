# aishell 身份链选型调研报告 —— 自建 IdP 与身份源接入

> 版本:v1.0(2026-10-27)· 状态:定稿
> 结论速览:**推荐以 Casdoor v4.24.0 作为 aishell 自建 IdP 的首选原型**,七个身份源中六个可作登录门,华为云 IAM 不是登录门而是联邦执行方向;WeLink 是唯一需要自写连接器的门,存在 Apache-2.0 的参考实现。
> 证据底座:6 份带完整抓取日志的研究文件(见附录 A),候选结论经正式 release tag(v4.24.0)复验;查不到证据的主张一律标注 UNVERIFIED。

---

## 1. 背景与问题

战略文档《aishell 面向企业开发者场景的思考》指出:企业采购的开关不是"能操作云",而是三件事——**每次操作找得到具体的人(身份)、每一步留得下痕迹(审计)、密钥与数据不出边界**。落地到工程,第一块地基是身份链(IdP → 短期凭证 → 执行身份绑定 → 审计可关联)。

本调研回答两个问题:

1. **七个身份源**(微信、飞书、华为云、企业 IdP、GitCode、WeLink、aishell 自建)各自能否作为上游 OAuth2/OIDC 提供方?
2. **自建 IdP 选哪个开源项目**?(aishell 第七个身份源就是它自己)

---

## 2. 身份源验证结果(问题 1)

每个源都做了**官方文档抓取 + 端点活体探测**(发假凭证,看返回的错误码——端点活着才会认真拒绝你):

| 身份源 | 能当登录门? | 协议形态 | 关键证据 |
|---|---|---|---|
| 微信 | ✅ | OAuth2"方言版":换 token 用 GET、appid/secret 走 query;无 OIDC discovery(404 实测) | [官方文档](https://developers.weixin.qq.com/doc/oplatform/Website_App/WeChat_Login/Wechat_Login.html)原话"基于 OAuth2.0 协议标准构建";token 端点假凭证探测返回 errcode 40013 |
| 飞书 | ✅ | **七源中最标准**:文档原话"本接口实现遵循 RFC 6749,推荐使用标准 OAuth 客户端库",支持 PKCE;无 OIDC discovery(404 实测) | [获取授权码](https://open.feishu.cn/document/common-capabilities/sso/api/obtain-oauth-code) → [获取 user_access_token](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/get-user-access-token-v3) → [获取用户信息](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/authen-v1/user_info/get);token 端点假请求返回标准 OAuth 错误(code 20063) |
| GitCode | ✅ | 标准授权码流程 | [官方文档](https://docs.gitcode.com/docs/apis/oauth):`gitcode.com/oauth/authorize` + `/oauth/token` + `api.gitcode.com/api/v5/user`;token 端点活体 400"授权码错误";无 OIDC discovery(返回 SPA 壳页) |
| WeLink | ✅ | 私有形态(类微信):JS SDK 扫码 → loginCode → 授权端点 → code → 后端 app ticket 换 userId | [WeLink 开放平台文档](https://open.welink.huaweicloud.com/docs/)(扫码登录第三方网站集成指导,企业内部应用目录);`login.welink.huaweicloud.com/sso/oauth2/sns_authorize` 实测 200(文档正文写的 `/connect/` 路径实测 404,**示例代码里的 `/sso/` 才是活路径**);无 OIDC discovery |
| 企业 IdP | ✅ | 标准 OIDC 契约(discovery 暴露四端点)/ SAML 元数据 | [OIDC Discovery 规范](https://openid.net/specs/openid-connect-discovery-1_0.html);拿 Google 的 `/.well-known/openid-configuration` 实测验证了契约形态 |
| **华为云 IAM** | ⚠️ **不是登录门** | 实测为 OpenStack Keystone v3(`iam.myhuaweicloud.com/v3` 返回 Keystone v3.6 版本文档);官方 Go SDK 的 150 个 API 路径中**无任何 `/oauth/authorize`**;它的角色是**联邦消费方**(验证外部 IdP 的 token)+ AK/SK 执行方 | SDK 源码 `iam_meta.go` 全量枚举;联邦端点 `/v3.0/OS-AUTH/id-token/tokens` 是消费外部 id_token |
| aishell 自建 | — | 即选型决策本身,见下文 | — |

**架构含义**:华为云不是第七扇门,而是"被联邦进去的执行方向"——正确链路是自建 IdP 作为门,华为云 IAM 注册它为联邦 IdP,执行用 STS/agency 临时凭证。这直接改写了最初的"七源并列"假设。

---

## 3. 候选项目对比(问题 2)

候选范围:主流开源 IdP(Keycloak/Zitadel/authentik/Logto/Casdoor)加中文生态项目(MaxKey、ArkID)、GitHub topics(idp/oidc/identity)、best-of-digital-identity 排行榜、ory 家族;未被覆盖的区域见第 7 节未扫地图。

### 3.2 对比矩阵(全部源码级验证,引用见附录 A 研究文件)

| 维度 | **Casdoor** | Keycloak | Zitadel | authentik | Logto | MaxKey |
|---|---|---|---|---|---|---|
| 星数(2026-10-26) | ~14.7k | ~37.5k | ~15.4k | ~26.1k | ~14.8k | ~2.0k |
| 许可证 | **Apache-2.0** | Apache-2.0 | **AGPL-3.0** | MIT 核心+企业收费 | MPL-2.0 | Apache-2.0 |
| 微信/企微/飞书 内置 | **✅✅✅ 全一等公民** | ❌(仅三方插件) | ❌ | 仅微信 | ✅ | ✅ |
| 钉钉/Gitee 内置 | ✅✅ | ❌ | ❌ | ❌ | 钉钉✅ | ✅✅ |
| **WeLink 内置** | ❌ | ❌ | ❌ | ❌ | ❌ | **✅(唯一)** |
| 组织架构同步(企微/飞书/钉钉) | **✅ 代码内建** | LDAP/SCIM | SCIM | AD/FreeIPA | ❌ | ✅ |
| OIDC/SAML/LDAP 企业门 | ✅/✅双向/✅ | ✅/✅/✅ | ✅/✅/✅ | ✅/✅/✅ | ✅/✅/❌ | ✅/✅/✅ |
| 审计日志 | ✅ Records(非 GET 默认,**logPostOnly 可配置**)+webhook | 默认关闭需手动开 | 事件溯源=内建审计 | Events 系统(增强审计收费) | logs 表(jsonb) | 全生命周期审计 |
| 部署形态 | **单 Go 二进制+SQLite 可选** | JVM+外置 DB | 单二进制+PG | Python+PG+Redis | Node+PG | Java/Spring+MySQL+Redis |
| 自建 IdP 能力(发自家 OIDC token) | ✅ 完整 OP | ✅ | ✅ | ✅ | ✅ | ✅ |

### 3.3 淘汰理由速记

- **Zitadel**:AGPL-3.0 传染风险,嵌入商用产品的法律包袱;零中国源。
- **Keycloak**:内建社交登录仅 12 个欧美平台([官方文档](https://www.keycloak.org/docs/latest/server_admin/)零命中中国平台);JVM+外置 DB 是五个里最重的;审计默认关闭。
- **authentik**:仅微信一等公民;谷歌/微软同步与增强审计是企业收费项;PG+Redis 双依赖。
- **Logto**:登录门齐(微信/企微/飞书/钉钉都有连接器)但**无组织架构同步、无 LDAP**——审计墙的供血管道缺失;自写同步模块的工作量远大于收益。
- **MaxKey(dromara,Apache-2.0)**:唯一 WeLink 原生(`AuthHuaweiWeLinkRequest.java`),但 Java 全家桶形态+~2k 社区,不适合作主选;**定位为 WeLink 连接器的源码级参考**。
- **Dex/Pocket ID/OpenAM/ArkID/Goiabada 等**:Dex 无本地用户库(联邦壳)、Pocket ID 仅 Passkey、OpenAM 遗老(901★/许可证不明)、ArkID AGPL、Goiabada 204★——均不改变格局。

---

## 4. 推荐:Casdoor v4.24.0,以及为什么

**钉死版本**:v4.24.0(2026-10-25 发布的最新正式版)。五件承重事实**全部在 tag 上复验通过**:`idp/` 下微信/企微/飞书/钉钉/Gitee 连接器、`object/` 下三个 syncer、OIDC discovery+JWKS 路由、审计 Record 路径(`logPostOnly` 为配置项)、前端门清单(`web/src/lib/setting.tsx:1445-1453`)。

四条核心理由,每条可溯源:

1. **中国三大门全是一等公民**——微信/企微/飞书的连接器是源码内建(`idp/wechat.go`、`idp/wecom_internal.go`、`idp/lark.go`),不是三方插件。这是目标客户实际走的门。
2. **许可证+形态最适合陪跑**:Apache-2.0 无传染;单 Go 二进制+SQLite 可选(README 原话"A single Go binary plus a database. No JVM, no operator, no cluster required.")——唯一能 plausible 嵌在 aishell 旁边的体量。
3. **组织架构同步是审计墙的供血管道**:企微/飞书/钉钉 syncer 内建(`object/syncer_wecom.go` 等)——"人是哪个部门的、归谁管、离职了没"从这里来,权限判定与有意义审计记录的前提。
4. **与 agent 生态同构**(详见第 5 节):它的 MCP 授权实现(OAuth 2.1+PKCE+RFC8414)与 MCP 官方规范同构,是现成的参考架构。

**与 aishell 技术栈的关系**:aishell 是 TS,Casdoor 是 Go——**这是协议级对接不是代码级对接**(OIDC 标准契约+JWKS 本地验签+webhook 审计回调),aishell 侧全部新代码都是 TS;唯一要写的 Go 是 WeLink 连接器(几百行,照 `idp/` 模板,参考 MaxKey 的 Apache-2.0 实现),可隔离在 fork/上游贡献。

---

## 5. 业界实践与标准参照(agent 相关)

这是本报告的重点参照部分:aishell 的"受治理执行层"定位与 agent 生态的身份实践直接相关。

### 5.1 MCP 官方授权规范:agent 生态已经选定 OAuth 2.1

MCP(Model Context Protocol)是当前 agent-工具互操作的事实标准。其[授权规范](https://modelcontextprotocol.io/specification/draft/basic/authorization)明确规定:HTTP 传输的 MCP 实现**必须**基于 OAuth 2.1([IETF draft-ietf-oauth-v2-1-13](https://datatracker.ietf.org/doc/html/draft-ietf-oauth-v2-1-13))、授权码流程强制 PKCE、授权服务器元数据发现(RFC 8414)、动态客户端注册(RFC 7591)、资源指示器(RFC 8707)。**这与 Casdoor 实现的授权机制逐条对应**——不是巧合,是同一套标准。

含义:aishell 若把"给 agent 发短期窄权限凭证"作为身份链的一环,遵循 MCP 授权规范即自动与主流 agent 客户端生态兼容;Casdoor 的 OAuth 2.1 机制(DCR 端点 `/api/oauth/register`、PKCE 参数、JWKS)已在源码级验证。

### 5.2 "Agent-first IAM"是真实趋势,且有人已跑在前面

- [Casdoor 仓库](https://github.com/casdoor/casdoor)(~14.7k★,Apache-2.0)自述"Agent-first IAM / LLM MCP & agent gateway"——**源码级查证为真**:内置 MCP 服务器(`/api/mcp`,把管理操作暴露为带 scope 门控的工具)、MCP 反向代理(每工具白名单+调用者凭证自动替换为上游 token)、agent 遥测摄入(OTLP)。它的 [MCP 安全文档](https://casdoor.ai/docs/llm/mcp-security/)几乎就是 aishell 身份链的蓝图("作为 OAuth 2.1 授权服务器守门 + 遥测后端记录发生了什么")。
- [MCP 官方 servers 仓库](https://github.com/modelcontextprotocol/servers)(91.6k★)证明生态规模。
- GitHub 搜索 "agent identity oauth MCP":第一名就是 Casdoor,其后 auth-agent("first OpenID Connect Provider for Agents")等新生项目——方向被生态确认,但 Casdoor 是唯一同时具备企业 IdP 完整能力的成熟实现。
- headless 先例:[ory/kratos](https://github.com/ory/kratos)(~13.9k★)证明"API-first 身份服务"形态可行,它甚至内建了[飞书](https://raw.githubusercontent.com/ory/kratos/master/selfservice/strategy/oidc/provider_lark.go)与钉钉连接器(Apache-2.0,可作参考)。

**对 aishell 的定位启示**(继承自研究评估):Casdoor 的地盘是"授权服务器+工具门控",**不做执行治理**(沙箱、命令执行、会话记录)。aishell 的护城河在执行侧——两者互补大于竞争,但时间窗口真实存在。

### 5.3 企业侧参照

- 微软 Entra Agent ID、Auth0 AI 等厂商页面本轮**不可达**(404/连接失败,已记录),无法引用——但从 MCP 规范与 Casdoor 路线已可确认"agent 身份治理"是企业 IAM 厂商的共同移动方向。
- 传统企业门(AD/LDAP/SAML)在五个候选里全覆盖,Casdoor 另有 [SAML 双向](https://casdoor.ai/docs/how-to-connect/saml/overview/)与 [LDAP 同步+认证](https://casdoor.ai/docs/ldap/overview/)文档。

---

## 6. 七源接入路线图(推荐映射)

| 源 | 路线 | aishell 侧工作量 |
|---|---|---|
| 飞书 | Casdoor 内置 `idp/lark.go`,端点用 `accounts.feishu.cn` 家族(现行 v3 文档指定;`passport.*` 是其原生 SDK 专用) | 零代码,注册自建应用+配置 |
| 企业 IdP | 内置通用 OIDC(自动 discovery)/SAML/LDAP | 零代码,每客户配置 |
| 微信/企微 | 内置连接器+syncer | 零代码,平台注册应用 |
| 钉钉/Gitee | 内置 | 零代码 |
| GitCode | 通用 Custom OAuth 槽(端点已验证标准形态);或仿 `idp/gitee.go` 写薄连接器 | 小:配置为主 |
| **WeLink** | **自写 `idp/welink.go`**(唯一缺口);参考 MaxKey 的 Apache-2.0 实现;路径用 `/sso/oauth2/sns_authorize` | 中:几百行 Go,可 fork 隔离或上游贡献 |
| 华为云 | **不作为登录门**:自建 IdP 联邦进 IAM(OIDC IdP 注册),执行用 STS/agency 临时凭证 | 架构级:身份链设计的核心环节 |
| 华为云审计关联 | Casdoor Record.user ↔ aishell 执行日志 ↔ CloudTrail 的 join 键设计 | 设计任务待定 |

---

## 7. 风险与攻击面

1. **tag 漂移**:v4.24.0 发布于 2026-10-25——Casdoor 发版很快,设计/实施开工时需重新钉 tag 并 diff 五件承重事实。
2. **文档级裁决未经实弹**:飞书端点家族、WeLink `/sso/` 路径的裁决来自文档与活体探测,**未经真实 app_id 全流程验证**——spike 的职责。
3. **syncer 存在 ≠ 同步好用**:字段映射、分页、部门树折叠未实测,需拿真租户跑一个。
4. **审计覆盖**:`logPostOnly` 是配置项(好消息),但读操作审计的完整语义(配置键名、默认值、扩展点)未追到底。
5. **社区体量**:~14.7k★ vs Keycloak ~37.5k★;边界路径(SAML 互操作怪癖、LDAP 变体)成熟度未经本调研测试。
6. **未扫区域**:Gitee 生态(API 对游客关墙)、商业方案(范围外)、ory Cloud 打包、Entra/Auth0 厂商页(调研期间不可达)。

---

## 8. 建议的下一步

1. **立身份链设计任务**(已建:`10-27-identity-chain-design`),第一个硬动作是真 spike:本地起 Casdoor v4.24.0 → 飞书真登录(accounts.* 家族)→ TS 拿真 token + JWKS 验签 → 跑一个真租户 syncer → 验 `logPostOnly`。
2. spike 有外部依赖:**飞书自建应用的 app_id/secret**(需在开放平台注册);凭证到位前可先跑本地账号+JWKS 验签半段。
3. WeLink 连接器的"现在写 vs 缓一缓"在设计任务里裁决(推荐:首发不带 WeLink,作为独立后续任务)。
4. 决策记录需明确:**只用 Casdoor 的 OP 角色**(发 token+联邦),MCP 网关按需后置——aishell 自己的执行网关才是护城河。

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
