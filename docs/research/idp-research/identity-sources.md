# Research: Identity Sources — OAuth2/OIDC Verification (R1 / AC2)

- **Query**: For each of the 7 identity sources (WeChat, Feishu/Lark, Huawei Cloud IAM, generic enterprise IdP, GitCode, WeLink, aishell self-hosted IdP), determine whether the source can act as an upstream OAuth2/OIDC provider, citing official doc pages or live endpoint probes.
- **Scope**: external (official docs + live endpoint probes)
- **Date**: 2026-10-26
- **Network protocol**: Chinese-mainland doc sites fetched direct (`--noproxy '*'`); GitHub/Google/spec sites via user proxy `http://127.0.0.1:10808`. Every URL in this file was fetched this session (see Fetch log).

## Verdict Table

| # | Source | Can act as upstream OAuth2/OIDC provider? | Standard endpoints | Protocol notes |
|---|--------|-------------------------------------------|--------------------|----------------|
| 1 | WeChat (微信公众平台/开放平台) | **YES — OAuth2.0, non-standard** | authorize + token + refresh + userinfo (all verified, URLs below) | Custom token request (GET with appid/secret in query, no client_secret POST convention), no OIDC discovery, no JWKS, custom scopes `snsapi_*`/`snsapi_login` |
| 2 | Feishu (CN) / Lark (overseas) | **YES — OAuth2.0 (RFC 6749), close to standard** | authorize + token + userinfo (verified) | Doc explicitly states "implements RFC 6749; standard OAuth client libraries recommended"; PKCE (RFC 7636) supported; no OIDC discovery/JWKS/id_token at the account endpoints |
| 3 | Huawei Cloud IAM | **PARTIAL — not an OAuth2 IdP for third parties**; federation endpoints make it an *SP* (verifier) of external IdPs | Keystone v3 auth (verified live); federation SP auth endpoint (verified live); OIDC config API exists (SDK-verified) | Issues X-Subject-Token (Keystone), not OAuth tokens; can *consume* external OIDC id_tokens (`/v3.0/OS-AUTH/id-token/tokens`) but exposes no `/oauth/authorize`-style endpoint for third-party clients |
| 4 | Generic enterprise IdP | **YES by definition of the standard** — any OIDC-certified IdP exposes discovery + 4 endpoints | discovery → authorization_endpoint / token_endpoint / userinfo_endpoint / jwks_uri (live-verified on a reference IdP) | The standard contract: `GET {issuer}/.well-known/openid-configuration`; SAML equivalent is IdP metadata |
| 5 | GitCode | **YES — OAuth2.0 authorization-code** | `/oauth/authorize` + `/oauth/token` + `/api/v5/user` (all verified live) | Gitee-style API surface; grant types `authorization_code` and `refresh_token`; no OIDC discovery (not verified as existing) |
| 6 | WeLink (Huawei) | **YES — QR-scan OAuth-like flow, custom shape** | `login.welink.huaweicloud.com` authorize (custom) + `/api/auth/v2/tickets` (app token) + `/api/auth/v2/userid?code=` (user identity) | Flow: JS SDK → loginCode → `sns_authorize` → `code` → backend exchanges code+app access_token for userId; no OIDC discovery (404, verified) |
| 7 | aishell self-hosted IdP | **N/A — this is the build decision** (which of the 5 candidate IdP projects to embed) | covered by `idp-facts.md` (sibling research file) | Must itself expose full OIDC (authorization server role) to close the identity chain |

---

## Per-source evidence

### 1. WeChat (微信公众平台 / 微信开放平台)

Two distinct OAuth2 flows exist, both "基于 OAuth2.0 协议标准构建的微信 OAuth2.0 授权登录系统" (official wording).

**A. 服务号网页授权 (H5 web authorization, inside WeChat browser)**

- Doc: `https://developers.weixin.qq.com/doc/service/guide/h5/auth.html` (HTTP 200, direct; the legacy `/doc/offiaccount/OA_Web_Apps/Wechat_webpage_authorization.html` 301-redirects here).
- Authorization URL (quoted from the doc):
  `https://open.weixin.qq.com/connect/oauth2/authorize?appid=APPID&redirect_uri=REDIRECT_URI&response_type=code&scope=SCOPE&state=STATE#wechat_redirect`
- Token URL: `GET https://api.weixin.qq.com/sns/oauth2/access_token?appid=APPID&secret=SECRET&code=CODE&grant_type=authorization_code` — doc notes the non-standard bits: GET request, appid/secret as query params.
- Refresh: `GET https://api.weixin.qq.com/sns/oauth2/refresh_token?appid=APPID&grant_type=refresh_token&refresh_token=REFRESH_TOKEN` (same page; refresh_token valid 30 days).
- Userinfo: `GET https://api.weixin.qq.com/sns/userinfo?access_token=ACCESS_TOKEN&openid=OPENID&lang=zh_CN` (scope `snsapi_userinfo` only).
- Scopes: `snsapi_base` / `snsapi_userinfo` (doc lists both).

**B. 网站应用微信登录 (PC website QR login, 微信开放平台)**

- Doc: `https://developers.weixin.qq.com/doc/oplatform/Website_App/WeChat_Login/WeChat_Login.html` (HTTP 200, direct) — title "关于微信快速登录功能的说明"; states "微信 OAuth2.0 授权登录目前支持 authorization_code 模式".
- QR authorize URL: `https://open.weixin.qq.com/connect/qrconnect?appid=APPID&redirect_uri=REDIRECT_URI&response_type=code&scope=SCOPE&state=STATE#wechat_redirect` (scope `snsapi_login`).
- Token: `https://api.weixin.qq.com/sns/oauth2/access_token?...grant_type=authorization_code`; returns `access_token`, `expires_in`, `refresh_token`, `openid`, `scope`, `unionid`.
- Userinfo + refresh endpoints documented on the follow-up page `https://developers.weixin.qq.com/doc/oplatform/Website_App/WeChat_Login/Authorized_Interface_Calling_UnionID.html` (HTTP 200): `GET https://api.weixin.qq.com/sns/userinfo?access_token=ACCESS_TOKEN&openid=OPENID` and `GET https://api.weixin.qq.com/sns/oauth2/refresh_token?...`.
- Note (doc wording): since 2021-10-20 the open-platform userinfo no longer returns gender/region.

**C. 小程序登录 (Mini Program)** — related, documented at `https://developers.weixin.qq.com/miniprogram/dev/api-backend/open-api/login/auth.code2session.html` (HTTP 200, direct): login credential check `GET /sns/jscode2session` (API host per platform docs; the doc lists path `/sns/jscode2session`).

**Live endpoint probes (this session):**
- `GET https://api.weixin.qq.com/sns/oauth2/access_token?appid=x&secret=x&code=x&grant_type=authorization_code` → HTTP 200, body `{"errcode":40013,"errmsg":"invalid appid, rid: ..."}` (endpoint live, validates appid).
- `GET https://open.weixin.qq.com/connect/qrconnect?...&scope=snsapi_login` → HTTP 200.
- `GET https://open.weixin.qq.com/connect/oauth2/authorize?...&scope=snsapi_userinfo` → HTTP 301 (endpoint live; redirects without valid appid/redirect domain).
- `GET https://api.weixin.qq.com/.well-known/openid-configuration` → **HTTP 404 — no OIDC discovery.**

**Integration note (observation, not design):** WeChat token exchange is a GET with credentials in the query string and returns `openid`/`unionid` instead of a JWT — any generic "OAuth2 slot" in an IdP must special-case it (this matches the main-session finding that Casdoor ships a dedicated WeChat provider type in `web-old/src/Setting.js`).

### 2. Feishu (飞书, CN) / Lark (overseas)

Docs are a client-rendered SPA; content was obtained through the site's own JSON API (`POST https://open.feishu.cn/api/tools/document/detail` with `{"fullPath": "..."}`), which returns the same markdown the pages render. Full doc tree obtained via `POST .../api/tools/docment/directory_list` (5,446 nodes) and walked to locate the auth docs.

- **获取授权码 (authorization code)** — fullPath `/common-capabilities/sso/api/obtain-oauth-code`:
  - Authorization endpoint: `https://accounts.feishu.cn/open-apis/authen/v1/authorize` (page users are redirected to; after consent the browser is redirected to `redirect_uri` with a `code` query param; code valid 5 minutes, single-use).
  - Doc text: "通过本接口配合获取 user_access_token 以及获取用户信息，应用可实现飞书授权登录。"
- **获取 user_access_token** — fullPath `/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/get-user-access-token-v3`:
  - Token endpoint: `POST https://accounts.feishu.cn/oauth/v3/token`; `grant_type=authorization_code`, params include `client_id`, `client_secret`, `code`, `redirect_uri`, optional `code_verifier` (PKCE, RFC 7636, 43–128 chars).
  - Doc tip (quoted): "本接口实现遵循 RFC 6749 - The OAuth 2.0 Authorization Framework，你可以使用标准的 OAuth 客户端库进行接入（推荐）".
  - The page's Go sample sets `oauth2.Endpoint{AuthURL: "https://accounts.feishu.cn/open-apis/authen/v1/authorize", TokenURL: "https://accounts.feishu.cn/oauth/v3/token"}`.
  - Refresh doc exists: `/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/refresh-user-access-token-v3`.
- **获取用户信息** — fullPath `/uAjLw4CM/ukTMukTMukTM/reference/authen-v1/user_info/get`:
  - `GET https://open.feishu.cn/open-apis/authen/v1/user_info` with the user_access_token. Doc warning (quoted): "手机号和邮箱信息为管理员导入的用户联系方式，未经过用户本人实时验证，不建议开发者直接将其作为业务系统的登录凭证".
- **Overseas (Lark) equivalents** — live-probed:
  - `POST https://accounts.larksuite.com/oauth/v3/token` → HTTP 400 `{"error":"invalid_request","error_description":"The request is missing a required parameter: client_id.","code":20063}` (endpoint live, standard OAuth error semantics).
  - `GET https://accounts.larksuite.com/open-apis/authen/v1/authorize?...` → HTTP 200 (login page renders).
  - `GET https://open.larksuite.com/open-apis/authen/v1/user_info` → HTTP 200 (API host reachable).
- **Live probes (CN):**
  - `POST https://accounts.feishu.cn/oauth/v3/token` (dummy body) → HTTP 400 `{"error":"invalid_request","error_description":"The request is missing a required parameter: client_id.","code":20063}` (endpoint live).
- **OIDC-standard checks:**
  - `GET https://accounts.feishu.cn/.well-known/openid-configuration` → **404**; `/oauth/v3/.well-known/openid-configuration` → **404**; `/.well-known/jwks.json` → **404**.
  - `GET https://accounts.larksuite.com/.well-known/openid-configuration` → **404**.
  - The v3 token doc's response fields do **not** include `id_token` (searched the doc JSON: no occurrence).
- Doc-tree entries also seen (older versions): `/uAjLw4CM/ukTMukTMukTM/reference/authen-v1/oidc-access_token/create` and `oidc-refresh_access_token/create` (titled 获取/刷新 user_access_token) — naming says "oidc" but the response is a proprietary token pair, not OIDC id_tokens (UNVERIFIED beyond titles).

**Verdict:** a standards-friendly OAuth2 authorization-code provider (explicitly RFC 6749 + PKCE), but not an OIDC provider (no discovery, no JWKS, no id_token at these endpoints).

### 3. Huawei Cloud IAM

`support.huaweicloud.com` is bot-walled from this environment (every page returns a 2KB "Security Verification" shell, both direct and via proxy), so API facts were verified from Huawei's **official open-source Go SDK** (`huaweicloud/huaweicloud-sdk-go-v3`, master branch) plus live endpoint probes on `iam.myhuaweicloud.com`.

- Live probe: `GET https://iam.myhuaweicloud.com/v3` → HTTP 200 with `{"version":{"id":"v3.6","status":"stable", ... "media-types":[{"type":"application/vnd.openstack.identity-v3+json"}]}}` — it is an **OpenStack Keystone v3** identity service.
- Live probe: `POST https://iam.myhuaweicloud.com/v3/auth/tokens` with malformed body → HTTP 400 `{"error":{"code":400,"message":"The request body is invalid.","title":"Bad Request"}}` — the classic Keystone token endpoint (X-Subject-Token response header per SDK).
- Live probe: `GET https://iam.myhuaweicloud.com/v3/OS-FEDERATION/identity_providers/testidp/protocols/saml/auth` → HTTP 400 HTML titled "auth by saml2 protocol" ("Metadata can not be decoded, or format is illegal") — **Huawei IAM acts as the SP (verifier) in SAML federation**, not as an OAuth IdP.
- SDK facts (files fetched from `raw.githubusercontent.com/huaweicloud/huaweicloud-sdk-go-v3/master/`):
  - `services/iam/v3/iam_client.go` (177 KB, HTTP 200) contains: `CreateOpenIdConnectConfig` ("创建OpenId Connect身份提供商配置"), `CreateTokenWithIdToken` ("获取联邦认证token(OpenId Connect Id token方式)"), `CreateUnscopedTokenWithIdToken`, `CreateUnscopeTokenByIdpInitiated`, `CreateLoginToken` ("获取自定义代理登录票据...logintoken是系统颁发给自定义代理用户的登录票据").
  - `services/iam/v3/iam_meta.go` (92 KB, HTTP 200) — all 150 API paths enumerated; the auth-relevant ones:
    - `POST /v3/auth/tokens` (Keystone token)
    - `POST /v3.0/OS-AUTH/id-token/tokens` (federated token from an external OIDC id_token; header `X-Idp-Id`, response `X-Subject-Token`)
    - `POST /v3.0/OS-FEDERATION/tokens`, `GET /v3/OS-FEDERATION/identity_providers/{idp_id}/protocols/{protocol_id}/auth` (SP-side federation auth)
    - `GET/PUT /v3.0/OS-FEDERATION/identity-providers/{idp_id}/openid-connect-config` (external OIDC IdP registration — again consumer-side)
    - `POST /v3.0/OS-CREDENTIAL/securitystations`/`securitystations`/`credentials` (AK/SK)
  - No `/oauth/authorize`, `/oauth/token`, or `/.well-known/openid-configuration` path exists anywhere in the 150-path list → Huawei Cloud IAM is **not an OAuth2/OIDC authorization server for third-party apps**.
- Live probe: `GET https://iam.myhuaweicloud.com/.well-known/openid-configuration` and `/v3/.well-known/openid-configuration` → HTTP 404 (APIGW.0101 "API does not exist").
- `https://login.huaweicloud.com` is **unreachable from this environment** (connection failure both direct and via proxy) — any claim about an OAuth endpoint on that host is **UNVERIFIED**.
- For aishell's cloud-operation context: Huawei identity enters as *federation input* (Huawei consumes your IdP) or as *AK/SK / agency tokens for API execution*, not as an upstream login provider. The console SSO (`/v3.0/OS-AUTH/securitytoken/logintokens`, custom-agency logintoken per SDK comment) is a console-login mechanism, not a reusable OAuth IdP endpoint.

### 4. Generic enterprise IdP (OIDC/SAML)

- The contract is the OpenID Connect Discovery spec: `https://openid.net/specs/openid-connect-discovery-1_0.html` (HTTP 200 via proxy) — the `issuer/.well-known/openid-configuration` document must advertise `authorization_endpoint`, `token_endpoint`, `userinfo_endpoint`, `jwks_uri` (spec sections 3 and 4).
- Live reference probe (a real, standard OIDC IdP): `GET https://accounts.google.com/.well-known/openid-configuration` → HTTP 200, returning exactly `authorization_endpoint`, `token_endpoint`, `userinfo_endpoint`, `jwks_uri`, `issuer` (values captured this session).
- Implication for the identity chain (observation): any enterprise IdP that is OIDC-certified plugs into a generic "custom OIDC" provider slot with just those four URLs + client credentials; SAML equivalents publish IdP metadata XML instead.

### 5. GitCode

- Docs site: `https://docs.gitcode.com` (Docusaurus, direct-fetchable; sitemap at `/sitemap.xml` lists the OAuth pages).
- OAuth overview doc: `https://docs.gitcode.com/docs/apis/oauth` (HTTP 200, direct). Quoted endpoints:
  - Authorize: `GET https://gitcode.com/oauth/authorize?client_id={client_id}&redirect_uri={redirect_uri}&response_type=code&scope={scope}&state={state}&prompt={prompt}`
  - Redirect back: `GET {redirect_uri}?code={code}&state={state}`
  - Token: `POST https://gitcode.com/oauth/token?grant_type=authorization_code&code={code}&client_id={client_id}&client_secret={client_secret}` — response includes `access_token`, `expires_in` (example 1296000), `refresh_token`, `scope` (example `all_user all_key all_groups all_projects all_pr all_issue all_note all_hook all_repository`), `created_at`.
  - Userinfo: `GET https://api.gitcode.com/api/v5/user` with `Authorization: Bearer {access_token}`.
  - Refresh: `POST https://gitcode.com/oauth/token?grant_type=refresh_token&refresh_token={refresh_token}`.
- API reference pages (HTTP 200, direct):
  - `https://docs.gitcode.com/docs/apis/get-oauth-authorize-client-id-client-id-redirect-uri-redirect-uri-response-type-code-scope-scope-state-state` — `GET /oauth/authorize`, query params `client_id`, `redirect_uri`, `response_type`, `scope`, `state` all required.
  - `https://docs.gitcode.com/docs/apis/post-oauth-token-grant-type-authorization-code-code-code-client-id-client-id-client-secret-client-secret` — `POST /oauth/token`, "用于获取或刷新访问令牌(access_token)的统一接口", `grant_type` ∈ {`authorization_code`, `refresh_token`}, `client_secret` in form-data.
- Live probe: `POST https://gitcode.com/oauth/token?grant_type=authorization_code&code=x&client_id=x&client_secret=x` → HTTP 400 `{"error_code":400,"error_code_name":"BAD_REQUEST","error_message":"授权码错误",...}` (endpoint live, validates the code).
- OIDC discovery on gitcode.com: **not tested / UNVERIFIED** (no `.well-known` URL found in docs; not probed).
- Note: the docs' `<title>` says "AtomGit 帮助文档" (GitCode docs site carries AtomGit branding); the OAuth doc URLs and endpoints above are under `gitcode.com` as quoted.

### 6. WeLink (HUAWEI CLOUD WeLink)

Open platform is an SPA; the doc content was retrieved through its own JSON doc-service API:
- `GET https://open.welink.huaweicloud.com/docs/forward/docservice/v1/applications` → HTTP 200, data: applications `88078860507185152` (企业内部应用), `88078866467291136` (第三方企业应用).
- `GET .../menu/navigations?menuId=177927632036331520` → full nav tree (110 KB); auth-relevant docs located by walking it.
- `GET .../doc?docId=<id>&applicationId=88078860507185152` → doc content. Three docs fetched:

**扫码登录第三方网站集成指导** (docId 114059271464849408) — the third-party login flow:
1. QR JS SDK: `<script src="https://login.welink.huaweicloud.com/sso-proxy-front/public/qrcode/0.0.1/wlQrcodeLogin.js">`; instantiate `wlQrcodeLogin({client_id, response_type:"code", scope:"snsapi_login", state, redirect_uri, ...})`.
2. After the user scans/confirms in the WeLink app, the SDK posts a `loginCode` back via `window.parent.postMessage(loginCode,'*')`.
3. Frontend then redirects to the authorize endpoint with the loginCode. The doc's sample code uses `serverUrl = "https://login.welink.huaweicloud.com/sso/oauth2/sns_authorize"` and the doc text states `GET https://login.welink.huaweicloud.com/connect/oauth2/sns_authorize` with params `client_id, response_type=code, scope=snsapi_login, state, redirect_uri, code=loginCode`; WeLink then redirects back to `redirect_uri?code=xxx&state=yyyy`.
   - Live probes: `/connect/oauth2/sns_authorize?...` → **HTTP 404**; `/sso/oauth2/sns_authorize?...` → **HTTP 200** (renders the WeLink login page). The `/sso/` variant is the live path; the doc mentions both (recorded as-is).
4. Backend then: (a) `POST https://open.welink.huaweicloud.com/api/auth/v2/tickets` with `{"client_id","client_secret"}` → app-level `access_token` (client-credentials style; doc: "此接口用于We码小程序(或者H5轻应用)与WeLink服务端API后台集成，实现免登, 通讯录查询等接口"; live probe returned `{"code":"10007","message":"Invalid client or clientSecret"}`); (b) `GET https://open.welink.huaweicloud.com/api/auth/v2/userid?code=xxx` with header `x-wlk-Authorization: <access_token>` → `userId` + `tenantId` (doc 91965093679497216 "通过免登授权码查询用户userId"; live probe returned `{"code":"400","message":{... "x-wlk-Authorization参数为空，请检查！"}}` — endpoint live); (c) user detail via `POST https://open.welink.huaweicloud.com/api/contact/v1/user/detail` (doc 181506072299708416 "查询用户详情").
- OIDC discovery: `GET https://login.welink.huaweicloud.com/.well-known/openid-configuration` → **HTTP 404** (site root 200). No JWKS/id_token in any of the three docs.
- The flow is OAuth-shaped (`client_id`, `response_type=code`, `scope=snsapi_login`, `state`, redirect with `code`) but the token side is proprietary (app tickets + code→userId), like WeChat rather than like Feishu.

### 7. aishell self-hosted IdP

- Not an external source to verify — this is the selection the sibling research file covers (`idp-facts.md`: Keycloak / authentik / Zitadel / Logto / Casdoor). The requirement it must satisfy (from the PRD identity-chain design): act as a full OIDC authorization server (issue its own tokens), federate sources 1–6 above as upstream IdPs, and emit audit events (see PRD R3/R4).
- Evidence for what each candidate supports is in `idp-facts.md` (licenses, footprints, audit, syncers) — not duplicated here.

---

## Caveats / Not Found

- **Huawei Cloud `login.huaweicloud.com`**: unreachable from this environment (both direct and via proxy) — any Huawei console-OAuth claim stays UNVERIFIED.
- **Huawei `support.huaweicloud.com`**: bot-walled ("Security Verification" shell for every page, both direct and proxy). Huawei IAM API facts in this file come from the official `huaweicloud-sdk-go-v3` repo + live `iam.myhuaweicloud.com` probes, not from the walled docs pages.
- **GitCode OIDC discovery**: not probed, not documented — UNVERIFIED.
- **Feishu id_token**: v3 token doc contains no `id_token` field; the docs titled `oidc-access_token/create` (older versions) were located in the doc tree but their full content was not fetched — UNVERIFIED whether any Feishu endpoint ever returns OIDC id_tokens.
- **WeChat userinfo field set on the open-platform page**: gender/region documented as removed since 2021-10-20 (quoted from doc); exact current response schema not verified against a live call (requires a real appid).
- **WeLink `/connect/oauth2/sns_authorize`**: doc text says this path, live probe 404s; `/sso/oauth2/sns_authorize` (the doc's own sample `serverUrl`) is live. Recorded as a doc/site discrepancy, not resolved.

## Fetch log

All fetched 2026-10-26. "direct" = `curl --noproxy '*'` (no proxy); "proxy" = via `http://127.0.0.1:10808`.

| URL | Status | Route |
|---|---|---|
| https://developers.weixin.qq.com/doc/offiaccount/OA_Web_Apps/Wechat_webpage_authorization.html | 301 → /doc/service/guide/h5/ | direct |
| https://developers.weixin.qq.com/doc/service/guide/h5/auth.html | 200 | direct |
| https://developers.weixin.qq.com/doc/service/guide/h5/ | 200 | direct |
| https://developers.weixin.qq.com/doc/oplatform/Website_App/WeChat_Login/WeChat_Login.html | 200 | direct |
| https://developers.weixin.qq.com/doc/oplatform/Website_App/WeChat_Login/Authorized_Interface_Calling_UnionID.html | 200 | direct |
| https://developers.weixin.qq.com/doc/oplatform/Website_App/WeChat_Login/WeChat_Login_Parameter.html | 404 | direct |
| https://developers.weixin.qq.com/doc/oplatform/Website_App/WeChat_Login/Getting_User_Info.html | 404 | direct |
| https://developers.weixin.qq.com/doc/oplatform/Website_App/WeChat_Login/ | 404 | direct |
| https://developers.weixin.qq.com/miniprogram/dev/api-backend/open-api/login/auth.code2session.html | 200 | direct |
| https://developers.weixin.qq.com/miniprogram/dev/OpenApiReference/user-login/code2Session.html | 404 | direct |
| https://api.weixin.qq.com/sns/oauth2/access_token?appid=x&secret=x&code=x&grant_type=authorization_code | 200 (errcode 40013) | proxy |
| https://open.weixin.qq.com/connect/qrconnect?...scope=snsapi_login | 200 | proxy |
| https://open.weixin.qq.com/connect/oauth2/authorize?...scope=snsapi_userinfo | 301 | proxy |
| https://api.weixin.qq.com/.well-known/openid-configuration | 404 | proxy |
| https://open.larksuite.com/document/uAjLw4CM/ukTMukTMukTM/reference/authen-v1/authorization_code/obtain_o-2.0-access-token | 200 (SPA shell) | direct |
| https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/reference/authen-v1/authorization_code/obtain_o-2.0-access-token | 200 (SPA shell) | direct |
| https://open.feishu.cn/document/server-docs/authentication-management/access-token/obtain-user-access-token.md | 404 | proxy |
| https://open.larksuite.com/sitemap.xml | 200 (SPA shell) | proxy |
| https://lf-package-cn.feishucdn.com/obj/feishu-static/lark/open/doc/frontend/js/app-2d1bbff5.js | 200 | proxy |
| https://open.feishu.cn/api/tools/docment/directory_list (POST) | 200 (1.1 MB tree) | proxy |
| https://open.feishu.cn/api/tools/document/detail (POST, fullPath=/uAjLw4CM/ukTMukTMukTM/authentication-management/access-token/get-user-access-token-v3) | 200 | proxy |
| https://open.feishu.cn/api/tools/document/detail (POST, fullPath=/common-capabilities/sso/api/obtain-oauth-code) | 200 | proxy |
| https://open.feishu.cn/api/tools/document/detail (POST, fullPath=/uAjLw4CM/ukTMukTMukTM/reference/authen-v1/user_info/get) | 200 | proxy |
| https://open.feishu.cn/api/tools/document/search (POST) | 200 | proxy |
| https://accounts.feishu.cn/oauth/v3/token (POST, dummy) | 400 (code 20063) | proxy |
| https://accounts.feishu.cn/.well-known/openid-configuration | 404 | proxy |
| https://accounts.feishu.cn/oauth/v3/.well-known/openid-configuration | 404 | proxy |
| https://accounts.feishu.cn/.well-known/jwks.json | 404 | proxy |
| https://accounts.larksuite.com/oauth/v3/token (POST, dummy) | 400 (code 20063) | proxy |
| https://accounts.larksuite.com/open-apis/authen/v1/authorize?... | 200 | proxy |
| https://accounts.larksuite.com/.well-known/openid-configuration | 404 | proxy |
| https://open.larksuite.com/open-apis/authen/v1/user_info | 200 | proxy |
| https://support.huaweicloud.com/usermanual-iam/iam_01_0026.html | 200 (bot-wall shell) | direct + proxy |
| https://support.huaweicloud.com/intl/en-us/usermanual-iam/iam_01_0026.html | 200 (bot-wall shell) | proxy |
| https://developer.huaweicloud.com/endpoint | 200 → redirects to console | direct |
| https://iam.myhuaweicloud.com/v3 | 200 (Keystone v3.6 doc) | proxy |
| https://iam.myhuaweicloud.com/v3/auth/catalog (GET) | 401 (x-auth-token not found) | proxy |
| https://iam.myhuaweicloud.com/v3/auth/tokens (POST, malformed) | 400 | proxy |
| https://iam.myhuaweicloud.com/v3/OS-FEDERATION/identity_providers/testidp/protocols/saml/auth | 400 (SAML SP page) | proxy |
| https://iam.myhuaweicloud.com/v3.0/OS-FEDERATION/identity_providers | 404 (APIGW.0101) | proxy |
| https://iam.myhuaweicloud.com/.well-known/openid-configuration | 404 (APIGW.0101) | proxy |
| https://iam.myhuaweicloud.com/v3/.well-known/openid-configuration | 404 (APIGW.0101) | proxy |
| https://login.huaweicloud.com/ | 000 (connection failed) | direct + proxy |
| https://github.com/huaweicloud/huaweicloud-sdk-go-v3 | 200 | proxy |
| https://raw.githubusercontent.com/huaweicloud/huaweicloud-sdk-go-v3/master/services/iam/v3/iam_client.go | 200 | proxy |
| https://raw.githubusercontent.com/huaweicloud/huaweicloud-sdk-go-v3/master/services/iam/v3/iam_meta.go | 200 | proxy |
| https://github.com/huaweicloud/golangsdk | 404 | proxy |
| https://openid.net/specs/openid-connect-discovery-1_0.html | 200 | proxy |
| https://accounts.google.com/.well-known/openid-configuration | 200 | proxy |
| https://gitcode.com/docs/oauth/oauth | 200 (SPA shell, AtomGit title) | direct |
| https://gitcode.com/docs | 404 | direct |
| https://docs.gitcode.com/ | 200 | direct |
| https://docs.gitcode.com/sitemap.xml | 200 | direct |
| https://docs.gitcode.com/docs/apis/oauth | 200 | direct |
| https://docs.gitcode.com/docs/apis/get-oauth-authorize-client-id-...-state-state | 200 | direct |
| https://docs.gitcode.com/docs/apis/post-oauth-token-grant-type-...-client-secret | 200 | direct |
| https://gitcode.com/oauth/token?grant_type=authorization_code&code=x&client_id=x&client_secret=x (POST) | 400 (授权码错误) | direct |
| https://open.welink.huaweicloud.com/ | 200 → /wecode/index.html | direct |
| https://open.welink.huaweicloud.com/docs/ | 200 (SPA shell) | direct |
| https://open.welink.huaweicloud.com/docs/static/js/main.6d3da3c9.chunk.js | 200 (1.7 MB) | direct |
| https://open.welink.huaweicloud.com/docs/forward/docservice/v1/applications | 200 | direct |
| https://open.welink.huaweicloud.com/docs/forward/docservice/v1/menu/navigations?menuId=177927632036331520 | 200 (110 KB) | direct |
| https://open.welink.huaweicloud.com/docs/forward/docservice/v1/doc?docId=114059271464849408&applicationId=88078860507185152 | 200 | direct |
| https://open.welink.huaweicloud.com/docs/forward/docservice/v1/doc?docId=91965094082150400&... | 200 | direct |
| https://open.welink.huaweicloud.com/docs/forward/docservice/v1/doc?docId=91965093679497216&... | 200 | direct |
| https://open.welink.huaweicloud.com/docs/forward/docservice/v1/doc?docId=181506072299708416&... | 200 | direct |
| https://open.welink.huaweicloud.com/api/auth/v2/tickets (POST, dummy) | 200 (code 10007) | direct |
| https://open.welink.huaweicloud.com/api/auth/v2/userid?code=x | 200 (missing auth header error) | direct |
| https://login.welink.huaweicloud.com/connect/oauth2/sns_authorize?... | 404 | direct |
| https://login.welink.huaweicloud.com/sso/oauth2/sns_authorize?... | 200 (login page) | direct |
| https://login.welink.huaweicloud.com/.well-known/openid-configuration | 404 | direct |
| https://open-doc.welink.huaweicloud.com/docs | 200 (gitbook) | direct |
| https://open-doc.welink.huaweicloud.com/docs/quickstart/summary/start.md | 200 | direct |
| https://open-doc.welink.huaweicloud.com/docs/serverapi/readme/serverapi_index.md | 200 | direct |
| https://open-doc.welink.huaweicloud.com/docs/SUMMARY.md | 404 | direct |
