# Research: Verification round — pinning the decision's foundation (V1-V5)

- **Query**: Can the Casdoor-primary recommendation survive contact with a pinned release tag, and can the remaining UNVERIFIED items be closed? This round was defined by the attack-surface section of prior deliverables (per R3: the attack surface defines the next round).
- **Date**: 2026-10-27. All fetches this session; HTTP status per item.
- **R0 enumeration disclosure**: this round's "candidates" are the five load-bearing facts (F1-F5) inherited from idp-comparison.md + the five open UNVERIFIED items (V1-V5) inherited from the attack-surface lists of identity-sources.md / external-sweep.md. No new enumeration was needed — this is a verification round, not a discovery round. The full enumeration provenance of the original candidate set is in external-sweep.md (3 rounds, 3 independent net types).
- **Network route**: GitHub/raw via proxy 127.0.0.1:10808; CN sites (gitcode/welink/feishu-accounts) direct; feishu doc API via proxy.

## Verdict table

| # | Item | Verdict | Evidence |
|---|---|---|---|
| V1 | Casdoor release tag | **v4.24.0, published 2026-10-25** (latest formal release) | GitHub API `/releases/latest`, HTTP 200 |
| V1-F1 | idp/ connectors on tag | ✅ all five present: wechat.go, wecom_internal.go, lark.go, dingtalk.go, gitee.go (first wechat.go probe returned 000 — transient network; retry 200) | raw.githubusercontent.com @ v4.24.0, five fetches 200 |
| V1-F2 | org syncers on tag | ✅ syncer_wecom.go, syncer_lark.go, syncer_dingtalk.go all present | raw @ v4.24.0, three fetches 200 |
| V1-F3 | OIDC discovery + JWKS routes | ✅ wellknown_oidc_discovery.go present, 8 mentions of openid-configuration/jwks | raw @ v4.24.0, 200 |
| V1-F4 | audit Record path | ✅ record.go present; `logPostOnly` config flag + `AddRecord` + audit sending intact — **note: logPostOnly is a CONFIG option**, so non-GET-only default is configurable, better than feared | raw @ v4.24.0, 200 |
| V1-F5 | frontend provider list | ✅ WeChat(1445), DingTalk(1448), Gitee(1450), WeCom(1452), Lark(1453), generic OIDC(1519) all at v4.24.0 | web/src/lib/setting.tsx @ tag, 200, 86,800B |
| V2 | Feishu dual endpoint families | **RESOLVED for third-party web: use accounts.feishu.cn family.** The CURRENT v3 token doc specifies accounts.feishu.cn/oauth/v3/token (3 mentions, 0 mentions of passport.*). passport.feishu.cn appears only in native-SDK component docs (passport-capability family: harmony/android/ios). kratos's provider_lark.go uses passport.* — a real but SDK-oriented family; its comment cites an open.feishu.cn doc for claims. Both authorize endpoints are live (accounts 200; passport 302). DECISION RULE: aishell web/desktop = accounts.* family; revisit passport.* only if building a native app on Feishu's own SDK | feishu doc API detail fetches (200 ×3), tree search (42 passport hits, all native-integration), kratos provider_lark.go raw 200 |
| V3 | WeLink path contradiction | **Doc body says /connect/… (live 404), doc's own sample code uses /sso/… (live 200). Both statements confirmed in the SAME doc (docId 114059271464849408, fetched 200). Ruling: the sample code is the operative truth; treat /sso/oauth2/sns_authorize as the endpoint, keep /connect/ as a doc erratum.** When writing idp/welink.go, verify against a real client_id before shipping | docservice API fetch 200; both paths probed earlier (404 vs 200) |
| V4 | GitCode OIDC discovery | **ABSENT** — `/.well-known/openid-configuration` returns the SPA HTML shell (HTTP 200 but text/html, not JSON) — i.e., site routing fallback, no discovery document. GitCode stays OAuth2-only (matches identity-sources.md verdict) | direct probe, 200 text/html |
| V5 | Gitee final attempt | **CLOSED AS UNREACHABLE**: three routes tried — search.gitee.com → 301; so.gitee.com → 200 but 849B JS shell; gitee.com/explore → 405. Per R2: recorded as unscannable from this environment, not as "nothing there". Impact bounded: round-3 criterion searches already converged; remaining risk is a sub-size Gitee-only project changing nothing | three probes this session |

## Impact on the recommendation

**Unchanged and now pinned**: Casdoor v4.24.0 carries every load-bearing fact the recommendation rests on. The identity-chain design task can cite tag v4.24.0 instead of master. Two refinements: (a) audit non-GET-only default is configurable via `logPostOnly` (read-op audit is a config flip + possible extension, not a code fork); (b) Feishu integration should target the accounts.* endpoint family — decision rule recorded above.

## UNSCANNED MAP (per R2)

- Gitee ecosystem: unscannable from this environment (V5 closed). A Gitee-only China IAM project >size bar would be a surprise but not impossible; bounded by three-net convergence.
- Commercial SSO (Tencent/alibaba): out of scope by definition (not open-source).
- ory/hydra+kratos Cloud packaging; Casdoor Cloud commercial tiers: out of scope (self-hosted evidence only).
- Vivo/OPPO/Xiaomi account OAuth, DingTalk-on-GitCode: never queried (below size bar for an enterprise login door).

## ATTACK SURFACE (per R3 — where I would attack this conclusion)

1. **Tag drift**: v4.24.0 was published 2026-10-25 — yesterday. Casdoor releases fast; the design task must re-pin at its own start and diff F1-F5 if a newer tag exists.
2. **V2 ruling rests on documentation, not a live client**: the accounts.*-vs-passport.* ruling is doc-based; a real app_id integration test (the planned spike) is the only final arbiter. If the spike finds passport.* required for web, the ruling flips.
3. **V3 ruling rests on sample code**: WeLink /sso/ ruling is inferred from one sample block; no real client_id test yet. Same spike caveat.
4. **Syncer depth untested**: syncer_wecom/lark/dingtalk existing as files ≠ verified working sync (fields, pagination, dept-tree mapping untested). The spike should exercise one syncer with a real tenant.
5. **logPostOnly semantics**: "configurable" was read from the flag + comment; the exact config key name and default value were not traced through conf.GetConfigBool. Verify during design.

## Fetch log

| URL/endpoint | HTTP | Route |
|---|---|---|
| api.github.com/repos/casdoor/casdoor/releases/latest | 200 | proxy |
| raw…casdoor/v4.24.0/idp/{wechat,wecom_internal,lark,dingtalk,gitee}.go | 200 ×5 (wechat 000→200 retry) | proxy |
| raw…casdoor/v4.24.0/object/{syncer_wecom,syncer_lark,syncer_dingtalk}.go | 200 ×3 | proxy |
| raw…casdoor/v4.24.0/controllers/wellknown_oidc_discovery.go | 200 | proxy |
| raw…casdoor/v4.24.0/object/record.go | 200 | proxy |
| raw…casdoor/v4.24.0/web/src/lib/setting.tsx | 200 (86,800B) | proxy |
| gitcode.com/.well-known/openid-configuration | 200 (text/html shell) | direct |
| search.gitee.com / so.gitee.com / gitee.com/explore | 301 / 200(849B) / 405 | direct |
| open.welink…docservice/v1/doc?docId=114059271464849408 | 200 (14KB) | direct |
| open.feishu.cn/api/tools/document/detail (v3 token doc) | 200 | proxy |
| open.feishu.cn/api/tools/docment/directory_list | 200 (tree) | proxy |
| open.feishu.cn/api/tools/document/detail (passport-capability, android doc) | 200 ×2 | proxy |
| accounts.feishu.cn/open-apis/authen/v1/authorize (probe) | 200 | direct |
| accounts.feishu.cn/oauth/v3/token (POST dummy) | 400 (live) | direct |
| raw…ory/kratos/master/selfservice/strategy/oidc/provider_lark.go | 200 | proxy |

---

## Round 5 — post-review evidence capture (2026-10-27, closing reviewer findings S1/S2/I5)

Reviewer report: `../review/report-review.md`. Root cause of S1/S2: the round-4 fetches for §5 happened in the main session and were never persisted to research files. This round re-fetches everything with logs below.

| # | Item | Verdict | Evidence |
|---|---|---|---|
| S2a | MCP spec RFC requirement list | **Confirmed verbatim**: OAuth 2.1 draft-ietf-oauth-v2-1-13, RFC6750, **RFC8414**, RFC7591, RFC8707, RFC9728, RFC9207, client-id-metadata draft, OIDC Discovery 1.0 | modelcontextprotocol.io/specification/draft/basic/authorization, HTTP 200, 52,939B, quote extracted in-session |
| S2b | Casdoor RFC8414 support — now VERIFIED at source level | `controllers/wellknown_oidc_discovery.go:146-161` (comment "Get OAuth 2.0 Authorization Server Metadata (RFC 8414)") + `routers/router.go:414-415` routes `/.well-known/oauth-authorization-server` (+ per-application variant); **live probe demo.casdoor.com returned a valid RFC8414 metadata JSON** (issuer, authorization_endpoint, token_endpoint, token_endpoint_auth_methods_supported) | raw fetch @ v4.24.0 HTTP 200 ×2; live probe HTTP 200 |
| S1a | MCP servers stars | 91,597 (not 91.6k — precise value recorded), pushed 2026-10-27 | api.github.com/repos/modelcontextprotocol/servers, HTTP 200 |
| S1b | GitHub search "agent identity oauth MCP" | Confirmed top results: casdoor/casdoor #1, glincker/theauth, mishrasanjeev/grantex, descope-sample-apps/descope-playwright-mcp-auth (server-rendered HTML, no API quota) | github.com/search HTML, HTTP 200 |
| S1c | Entra Agent ID page | **404 twice** (2026-10-27: /entra/identity/entra-agentid 404; /security/business/microsoft-entra/agent-id 404 "Page cannot be found") — recorded here as the fetch log the round-4 report falsely claimed existed | 2 fetches |
| S1d | Auth0 AI page | 404 on /docs/ai-interactive-applications; auth0.com/docs/get-started/auth0-overview is 200 (site reachable, specific page moved/renamed) | 2 fetches |
| I5 | Casdoor security posture | **GitHub security advisories: 0** (api + HTML page both empty). **NVD keyword search "casdoor": 29 CVEs**, incl. CVE-2022-24124 (SQL injection, pre-1.13.1), CVE-2024-5587, CVE-2025-4210 (critical, up to 1.81x), CVE-2025-61524 (permission verification module). Interpretation: project does not use GitHub advisory workflow, but has a real CVE history including critical ones — mandatory review item for embedding | api /security-advisories 200 (empty list); services.nvd.nist.gov keywordSearch, HTTP 200, totalResults 29 |

### Fetch log (round 5, all via proxy 127.0.0.1:10808)

| URL | HTTP |
|---|---|
| modelcontextprotocol.io/specification/draft/basic/authorization | 200 |
| raw…casdoor/v4.24.0/controllers/wellknown_oidc_discovery.go | 200 |
| raw…casdoor/v4.24.0/routers/router.go | 200 |
| demo.casdoor.com/.well-known/oauth-authorization-server | 200 (JSON) |
| api.github.com/repos/modelcontextprotocol/servers | 200 |
| github.com/search?q=agent+identity+oauth+MCP&type=repositories | 200 |
| api.github.com/repos/casdoor/casdoor/security-advisories | 200 ([]) |
| github.com/casdoor/casdoor/security/advisories | 200 (0 GHSA) |
| services.nvd.nist.gov/rest/json/cves/2.0?keywordSearch=casdoor | 200 (29) |
| microsoft.com/…/entra/identity/entra-agentid | 404 |
| microsoft.com/…/microsoft-entra/agent-id | 404 |
| auth0.com/docs/ai-interactive-applications | 404 |
| auth0.com/docs/get-started/auth0-overview | 200 |

### Round 5 addendum — CVE classification detail (closing review-round2 N1/N2)

Raw NVD payload (first 10 of 29 results, keywordSearch=casdoor) parsed for type + affected version:

| CVE | Type (from NVD description) | Affected version |
|---|---|---|
| CVE-2022-24124 | SQL injection (query API, file filter) | before 1.13.1 |
| CVE-2022-38638 | arbitrary file write (fu endpoint) | v1.97.3 |
| CVE-2022-44942 | arbitrary file deletion | before v1.126.1 |
| CVE-2023-34927 | CSRF (password module) | v1.331.0 and below |
| CVE-2024-5587 | config file handler issue (/conf/app.conf) | up to 1.335.0 |
| CVE-2024-41264 | sensitive information disclosure | v1.636.0 |
| CVE-2024-41657 | CORS filter logic flaw | 1.577.0 and earlier |
| CVE-2024-41658 | reflected XSS (WechatPay QR purchase URL) | 1.577.0 and earlier |
| CVE-2025-4210 | **critical** — SCIM user creation endpoint (controllers/scim.go HandleScim) | up to 1.811.0 |
| CVE-2025-61524 | permission verification module (org/app editing) | (sample) |

**Version-range verdict**: every classified sample affects versions ≤ 1.811.0 — **none reaches the 4.x line**. Caveat: only 10 of 29 results were fetched (resultsPerPage=10); the remaining 19 are UNVERIFIED for version range — flagged as the first item for the design-task security review. Fair-comparison note: Keycloak/MaxKey CVE histories were NOT pulled this round; a like-for-like comparison belongs to the security review, not to this report.

### Round 6 — real-world adoption evidence (user request 2026-10-27: "show me real products doing this")

Question: are there real products/organizations actually self-hosting an open-source IdP (the pattern recommended for aishell)?

Findings, by evidence quality:

1. **Keycloak official case studies** (keycloak.org/case-studies, HTTP 200) — the hardest evidence. Named orgs, each linking to a cncf.io case study:
   - CERN — "Single Sign-On is a core service at CERN with 300k users and 13k clients" (https://www.cncf.io/case-studies/cern — tile text on the page; cncf link captured)
   - BRZ / Austrian Business Service Portal (USP) — government portal, 2M users migrated to Keycloak (https://www.cncf.io/case-studies/brz-migrated-the-austrian-business-service-portal-with-2m-users-to-keycloak/)
   - Japanese pharmaceutical company — Keycloak on Azure, 200k healthcare users (https://www.cncf.io/case-studies/infosys-ltd-client-5/)
   - IFTM (Brazil federal institute) SSO modernization (https://www.cncf.io/case-studies/iftm/)
   - OpenTalk, Hitachi (https://www.cncf.io/case-studies/opentalk, /hitachi-ltd)
2. **Casdoor's own showcase** (casdoor.ai/users/, HTTP 200) — 23 logo tiles BUT the links point mostly to casbin (the authorization library, a sibling project) issues/PRs/LinkedIn searches, NOT to Casdoor-as-IdP deployments. Marketing-grade, not decision-grade. Only verifiable code-level adoptions of the *casbin* library: intel/rmd (casbin in go.mod), tkestack/tke (casbin in go.mod). **No Casdoor-as-IdP named production deployment was verified this round.**
3. **ZITADEL customers page**: 404 at zitadel.com/customers.

Implication for the report: the "self-host an open-source IdP" pattern is industry-proven (Keycloak cases above); Casdoor-specific named-adoption evidence is weak/absent — this is an honest caveat to add, balanced by the fact that aishell's exposure is bounded by the OIDC-standard-contract ceiling (migration is cheap if Casdoor disappoints).

Fetch log (all via proxy):
- casdoor.ai/users/ 200 (24,102B; 23 showcase tiles extracted)
- casdoor.ai/ 200; casdoor.ai/ecosystem/ 200 (integration catalog, not adopters)
- keycloak.org/case-studies 200 (14,384B; 5+ case tiles with cncf.io links)
- keycloak.org/about/users.html 404; keycloak.org/about 404; keycloak.org/community 200
- zitadel.com/customers 404
- raw…casdoor/v4.24.0/README.md 200 (no adopters section)
- github.com/{intel/rmd, goharbor/harbor, skydive-project/skydive, tkestack/tke} 200 each; casbin in go.mod verified for intel/rmd and tkestack/tke

### Round 6 correction (same session, link-content verification)

Content-level check of each Keycloak-linked CNCF page (keycloak mention counts): BRZ 23, IFTM 19, OpenTalk 17, Infosys client 15, Hitachi 5 — **all genuine Keycloak cases**. CERN slug (`/case-studies/cern/`): 0 Keycloak mentions — the page is CERN's cloud-native/data case; Keycloak.org's CERN tile text (300k users/13k clients) does not match its own link target. The CERN numbers are therefore UNVERIFIED at source and were demoted in the report to "tile text, not citable". Report links now: BRZ / Infosys / IFTM / OpenTalk / Hitachi only.

Fetch log addendum: cncf.io/case-studies/ (200, listing), ?project=keycloak (200, JS-filtered same payload), cncf.io/case-studies/cern/ (200, 0 Keycloak), keycloak.org/case-studies (200).
