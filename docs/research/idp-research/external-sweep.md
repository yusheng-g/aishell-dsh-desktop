# Research: External candidate sweep — user-supplied list + GitHub topics/idp (supplementary)

- **Query**: The user supplied an external candidate list (Dex, authentik, Pocket ID, Goiabada, Vigilo, OpenAM, OpenIG, OpenChoreo, ArkID) and pointed to https://github.com/topics/idp. The original 5-candidate shortlist was enumerated from the main session's prior knowledge — the enumeration itself was NOT evidence-based. This sweep closes that gap.
- **Scope**: external (GitHub repo pages, raw README, contents/git-trees API), fetched 2026-10-26 via user proxy `http://127.0.0.1:10808`.
- **Method**: same as sibling files — every claim fetched this session; UNVERIFIED where not provable.

## Species check (two meanings of "IDP")

The topics/idp page (fetched, HTTP 200, 20 repos on page 1) mixes two species:
- **Identity Provider** (login/federation — our subject): dexidp/dex, pocket-id/pocket-id, longguikeji/arkid, vmware/pinniped, tailscale/tsidp (last two seen on the page, NOT evaluated — no evidence gathered).
- **Internal Developer Platform** (platform engineering — a different subject entirely): Zipstack/unstract, seal-io/walrus, gimlet-io/gimlet, awslabs/harmonix, cloudogu/gitops-playground, drodil/backstage-plugin-qeta, toptechevangelist/awesome-platform-engineering. Same acronym, different species; excluded from this research.
- OpenIG (per the user's own description) is a reverse-proxy identity gateway, not an IdP; excluded. OpenChoreo is platform-engineering; excluded.

## Verdict table (user's list, evidence-based)

| Project | Verdict for aishell's use case | Key evidence (fetched this session) |
|---|---|---|
| **Dex** (dexidp/dex) | ❌ Role mismatch + zero China connectors | 11,213★, Apache-2.0, Go (repo page JSON). Connector dirs (contents API, `connector/`): atlassiancrowd authproxy bitbucketcloud gitea github gitlab google keystone ldap linkedin microsoft mock oauth oidc openshift saml — **no WeChat/WeCom/Lark/DingTalk**. README (raw, 200): "A federated OpenID Connect provider… Dex acts as a shim between a client app and the upstream identity provider… the user's identity is usually stored in another user-management system" — **Dex deliberately has no local user directory**, so it cannot BE the aishell self-hosted IdP (source #7); it fronts EXISTING IdPs (its home turf is Kubernetes API-server auth). |
| **authentik** | already in the original five | see `idp-comparison.md` [A1]-[A8] |
| **Pocket ID** (pocket-id/pocket-id) | ❌ Passkey-only by design; no upstream federation | 9,725★, BSD-2-Clause (repo page JSON). README (raw, 200): "it only supports passkey authentication"; grep for ldap/saml/upstream/federat/social/wechat/feishu in README = 0 hits. Wrong shape for a 7-door federation hub. |
| **Goiabada** (leodip/goiabada) | ❌ Community too small for an identity foundation | 204★, MIT (repo page JSON; located via GitHub search — danilloalvez/leobalter same-name repos are unrelated). |
| **Vigilo** | UNVERIFIED — could not locate | GitHub HTML search returned HTTP 429 twice (rate-limited). No repo fetched, no claims made. |
| **OpenAM** (OpenIdentityPlatform/OpenAM) | ❌ Legacy heavyweight, license unclear | 901★, license NOASSERTION (repo page JSON), pushed_at 2026-10-22 (alive). Java monolith class (heavier than Keycloak at 1/40 the community). CDDL-heritage licensing not clean for embedding. |
| **ArkID** (longguikeji/arkid) | ⚠️ The genuinely interesting omission — but AGPL + small | 1,284★, **AGPL-3.0** (repo page JSON), Python, pushed 2026-10-20 (alive). git-trees scan (1,178 files, not truncated): China IdP support ships as PLUGINS — `com_longgui_external_idp_wechatscan` (17 files), `com_longgui_external_idp_feishu` (8), `com_longgui_external_idp_dingding` (9), `com_longgui_external_idp_gitee` (4); plus `docs/…/app_protocol_saml2/HuaweiCloudConfiguration.md` (Huawei Cloud SAML federation doc). Zero hits for wecom/welink/gitcode. Same AGPL trap as Zitadel; would be the China-focused runner-up if the license were permissive. |

## Does the recommendation change?

No — Casdoor remains the primary prototype. The sweep reinforced it:
- The strongest omitted general-purpose candidates (Dex, Pocket ID) fail on role-fit (no local directory / no upstream federation), not on quality.
- The strongest omitted China-focused candidate (ArkID) carries AGPL-3.0, same disqualifier as Zitadel for embedding alongside aishell.
- No swept candidate has the China-doors + org-sync + permissive-license + single-binary combination together.

Process lesson (for the record): the ORIGINAL shortlist enumeration came from model memory; every FACT about the five was evidence-verified, but the ENUMERATION was not. The user's external list exposed exactly that gap. Future selection research should sweep a discovery surface (topics pages, awesome lists) as step zero, before diving into per-candidate verification.

## Fetch log (all via proxy, 2026-10-26)

| URL | HTTP | What it proved |
|---|---|---|
| https://github.com/topics/idp | 200 | page-1 repo list, species mix |
| https://github.com/dexidp/dex | 200 | 11,213★, Apache-2.0 |
| https://github.com/dexidp/dex/tree/master/connector (HTML) | 200 | partial listing |
| https://api.github.com/repos/dexidp/dex/contents/connector | 200 | full 17 connector dirs (zero China) |
| https://raw.githubusercontent.com/dexidp/dex/master/README.md | 200 | "shim" positioning, no own user store; connector capability table |
| https://github.com/longguikeji/arkid | 200 | 1,284★, AGPL-3.0, Python |
| https://api.github.com/repos/longguikeji/arkid | 200 | pushed_at 2026-10-20, not archived |
| https://api.github.com/repos/longguikeji/arkid/git/trees/main?recursive=1 | 200 | 1,178 files; wechatscan/feishu/dingding/gitee plugins; HuaweiCloud SAML doc; no wecom/welink/gitcode |
| https://github.com/leodip/goiabada | 200 | 204★, MIT |
| https://github.com/search?q=goiabada&type=repositories | 200 | located real repo among same-name hits |
| https://github.com/pocket-id/pocket-id | 200 | 9,725★, BSD-2-Clause |
| https://raw.githubusercontent.com/pocket-id/pocket-id/master/README.md | 200 | passkey-only, zero federation keywords |
| https://github.com/OpenAM/OpenAM | 404 | wrong org guess |
| https://github.com/OpenIdentityPlatform/OpenAM | 200 | 901★, license NOASSERTION |
| https://api.github.com/repos/OpenIdentityPlatform/OpenAM | 200 | pushed_at 2026-10-22 (alive) |
| https://github.com/search?q=vigilo+oauth&type=repositories | 429 | rate-limited — Vigilo UNVERIFIED |
| https://github.com/search?q=vigilo+in%3Aname+oauth&type=repositories | 429 | second attempt, also limited |

## Saturation sweep (2026-10-26, second round — "is the discovery surface complete?")

User challenged: how do you know the discovery surface was complete? Answer: it was not, and this round proves the boundary. Six nets cast (all fetched via proxy):

| Net | Fetched | Result |
|---|---|---|
| topics/idp star-sorted pages 1-3 | 200 ×3 | 60 unique repos, all species mixed |
| best-of-digital-identity README (raw) | 200 | 163 unique GitHub projects linked |
| awesome-selfhosted identity section | 200 | parse missed section (grabbed home-automation); NOT a useful net here |
| topics/oidc (star-sorted p1) | 200 | 20 repos |
| topics/identity (star-sorted p1) | 200 | 20 repos |
| MaxKey (memory candidate, verify-or-bust) | 200 | real home = **dromara/MaxKey** (MaxKeyTop/MaxKey is a stale 8-star shell) |

New candidates surfaced and triaged this round:

| Candidate | Stars | License | China sources (code-level) | Verdict |
|---|---|---|---|---|
| **dromara/MaxKey** | 1,980★ (repo page JSON) | Apache-2.0 (repo page JSON; WeLink class header also Apache-2.0) | **WeLink ✅ (AuthHuaweiWeLinkRequest.java)**, WeCom ✅ (synchronizer-workweixin), Feishu ✅ (AuthFeishu2Request.java), DingTalk ✅ (synchronizer-dingtalk), WeChat ✅, Gitee ✅; GitCode ❌ | **The discovery that changes the map**: the ONLY known project with a built-in WeLink connector (Casdoor lacks it). Full IdP: OAuth2.x/OIDC/SAML2.0/CAS/JWT/SCIM per README. BUT: Java/Spring + MySQL + Tomcat + Redis stack (README), 4,060-file tree, ~2k★ community — heavy footprint class (Keycloak-like), not single-binary. |
| authelia/authelia | 29,418★ | Apache-2.0 | none found (providers dir 404 on probe; no China keywords in fetched pages) | ❌ SSO portal for web apps; upstream China sources absent from verified evidence |
| kanidm/kanidm | 5,505★ | MPL-2.0 | 0 hits for any China keyword in README | ❌ Rust IDM, no China connectors |
| better-auth/better-auth | 30,476★ | MIT | wechat.mdx docs only (3 files: docs/content/docs/authentication/wechat.mdx); tree scan: no wecom/feishu/dingtalk/welink | ❌ TS auth framework for apps, single WeChat provider, not an IdP/federation hub (and not self-hosted OP) |
| authgear/authgear-server | 2,128★ | Apache-2.0 | wechat ✅ real (pkg/lib/oauthrelyingparty/wechat/provider.go); no wecom/feishu/lark/dingtalk/welink | ❌ WeChat-only; Auth0-alternative shape |
| pomerium/pomerium | 5,072★ | Apache-2.0 | n/a (access proxy, not IdP with local directory) | ❌ species mismatch (identity-aware proxy) |
| ory/hydra + ory/kratos | seen on topics nets | — | not triaged this round | UNVERIFIED (noted for completeness) |
| ory/oathkeeper | 3,606★ | Apache-2.0 | n/a | ❌ species mismatch (IAP proxy) |

**Verdict on the Casdoor recommendation: still stands, but now with a real footnote.**
MaxKey is the first candidate that covers a door Casdoor does not (WeLink) with a permissive license (Apache-2.0). It does NOT displace Casdoor as primary prototype (Java/Spring+MySQL+Redis footprint vs single Go binary; ~2k★ vs 14.7k★; GitCode absent in both). But it changes the WeLink story: if WeLink turns out to be a hard requirement with real usage, the options are (a) write idp/welink.go for Casdoor (~hundreds of lines, template exists), (b) borrow MaxKey's Apache-2.0 AuthHuaweiWeLinkRequest.java implementation as reference (source-level reference for endpoints/params — the exact flow our identity-sources.md verified), or (c) relegate WeLink to a later phase. MaxKey's synchronizers (workweixin/dingtalk) also exist — but Casdoor already has those.

**Process answer to the user's question**: you cannot know a discovery surface is complete; you can only saturate it. The operational test: cast DIFFERENT KINDS of nets (topic pages, rankings, awesome lists, memory candidates) until new nets stop yielding candidates that (1) clear a size bar and (2) change the decision. Round 1 (user's list + topics/idp p1) yielded ArkID (AGPL, interesting). Round 2 (topics deep pages, rankings, memory) yielded MaxKey (WeLink, genuinely decision-relevant). A third round would still yield names (Gitee ecosystem unscanned, ory/hydra untriaged, tencent SSO unsearched) — but the marginal candidates are now either species-mismatched or sub-size, i.e., the sweep hit diminishing returns for THIS decision. Remaining known-unknowns are recorded, not hidden.

## Round-3 sweep (2026-10-27): the unscanned regions + the MaxKey question

User pressed on both: (1) why were the known-unscanned regions not scanned, and (2) why was MaxKey, which was in the model's memory, not analyzed properly in round 1?

Honest answers, now recorded in the file: (1) no good reason — the "diminishing returns" call was made without evidence, violating this research's own no-guessing rule; (2) the round-1 enumeration recalled candidates under the query "mainstream IdP comparison" (English-ecosystem framing), not under the decision criterion "who covers our seven Chinese identity sources". Memory retrieval is query-shaped: MaxKey/ArkID surface under the second query, not the first. Round-0 should have enumerated FROM the decision keywords; that is now the recorded protocol.

### Net G: criterion-driven GitHub searches (the skipped round-0 technique)

Searches "tencent sso" (3 hits, none relevant), "企业微信 sso" (13 hits — ArkID top at 1,284★, then jeesuite-passport 124★ Apache-2.0, Django-sso-server 82★ AGPL), "飞书 sso" (11 hits — all <20★). Nothing above the size bar except ArkID (already swept).

### Net H: Gitee (Chinese forge)

Gitee API v5 search returned empty arrays for all five queries (SSO/IAM/OAuth/统一认证/单点登录) — API likely requires auth now; HTML explore/search pages: repo page is a 22KB JS shell, explore search returned 405. **Gitee remains an open hole — net effect: partial.** MaxKey's Gitee star count could not be read; known only that dromara/MaxKey mirrors there.

### Net I: ory stack triage (previously UNVERIFIED) — ONE CORRECTION to round-2

- ory/hydra 17,634★ Apache-2.0, pushed 2026-07-29. README: OAuth2/OIDC server only, "connects to your existing identity provider through a login and ..." — no user store, no China sources (0 keyword hits). ❌ role mismatch (same class as Dex).
- **ory/kratos 13,940★ Apache-2.0, pushed 2026-07-29 — CORRECTION: it HAS China connectors.** `selfservice/strategy/oidc/provider_lark.go` + `provider_dingtalk.go` verified (raw fetch 200). Tree scan of all 50+ provider files: lark + dingtalk only; NO wechat/wecom/welink/gitee/gitcode. Round-2 had not triaged kratos; had it been, it would have been scored wrong by omission.
- GluuFederation/oxauth 423★ MIT, pushed 2025-04-03 — sub-size and stale-ish. ❌.

### New technical finding: third Feishu endpoint set (passport.feishu.cn)

kratos's provider_lark.go uses `https://passport.feishu.cn/suite/passport/oauth/{authorize,token,userinfo}` — a DIFFERENT host/path from both endpoints recorded in identity-sources.md (`accounts.feishu.cn/open-apis/authen/v1/authorize` + `accounts.feishu.cn/oauth/v3/token`). Live probes this session: authorize → 302 (redirects to login — endpoint live), userinfo → 400 (parameter validation — endpoint live), token → 404 on GET (POST-only endpoint presumed; UNVERIFIED for POST behavior). Implication: Feishu appears to maintain (at least) two parallel OAuth endpoint families; the passport.* family is closer to plain-OIDC shape (single host, /oauth/ paths). Whichever family aishell integrates should be chosen deliberately and re-verified with a real app id; cross-referencing kratos's working implementation (Apache-2.0) is a valid reference.

### Updated decision landscape (all rounds combined)

| Project | WeChat | WeCom | Feishu/Lark | DingTalk | WeLink | Gitee | GitCode | License | Footprint | Stars |
|---|---|---|---|---|---|---|---|---|---|--- section |
| Casdoor | ✅ | ✅ | ✅ | ✅ | ❌ | ✅ | ❌ | Apache-2.0 | single Go binary | 14.7k |
| MaxKey (dromara) | ✅ | ✅(sync) | ✅ | ✅(sync) | ✅ | ✅ | ❌ | Apache-2.0 | Java/Spring+MySQL+Redis | ~2k |
| ory/kratos | ❌ | ❌ | ✅ | ✅ | ❌ | ❌ | ❌ | Apache-2.0 | Go+DB (headless) | 13.9k |
| Logto | ✅ | ✅ | ✅ | ✅ | ❌ | ❌ | ❌ | MPL-2.0 | Node+PG | 14.8k |
| Keycloak | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | Apache-2.0 | JVM+DB | 37.5k |

WeLink remains Casdoor's only missing door, MaxKey the only WeLink-native option. **Recommendation unchanged (Casdoor primary), with MaxKey promoted from "footnote" to "documented alternative" whose WeLink connector and syncers are source-level references for aishell-side work.**

### Saturation status after round 3

Still open (recorded, not hidden): Gitee ecosystem (API auth-walled), ory/hydra-kratos Cloud packaging, tencent-alibaba commercial SSO (out of scope — not open-source), awesome-selfhosted identity section (parse failed, low expected yield given other nets). The criterion-driven searches (net G) yielded nothing above the bar that other nets had not already surfaced — combined with round 2's results, the sweep has hit diminishing returns for the Casdoor-vs-alternatives decision. Three independent nets now agree on the same candidate set.
