# Research: IdP candidate facts (license / footprint / audit / org-sync)

- **Query**: For each of the 5 candidate IdP projects (Keycloak, ZITADEL, authentik, Casdoor, Logto) verify: license, language/runtime, deployment footprint, ability to issue its own OIDC tokens, organization/org-structure sync support, audit log capability.
- **Scope**: external (GitHub repo pages + raw file fetches, via user proxy)
- **Date**: 2026-10-26
- **Method**: Every claim below was fetched this session (URL + HTTP status in the Fetch log). No claim from memory.

## Summary table

| Project | Stars (fetched 2026-10-26) | License | Language / runtime | DB dependency | Deploy footprint | Issues own OIDC tokens | Org sync (inbound) | Audit log |
|---|---|---|---|---|---|---|---|---|
| Keycloak | 37,525 | Apache-2.0 | Java (Maven `pom.xml`) | dev-file H2 (dev only); PostgreSQL/MariaDB/MySQL/Oracle/MSSQL in prod | JVM, single container `quay.io/keycloak/keycloak` | Yes (full OIDC OP; realms/apps) | LDAP/AD user federation; SCIM API (users+groups); Organizations feature | Admin + login events, toggle "Save events", Listener SPI |
| ZITADEL | 15,441 | AGPL-3.0-only (Apache-2.0/MIT exceptions for listed dirs) | Go (`go.mod`) | PostgreSQL ≥ 14 (per README); CockroachDB historically | Single Go binary / docker image `ghcr.io/zitadel/zitadel` | Yes (full OIDC OP, multi-instance) | SCIM provisioning (Okta guide); generic OIDC/SAML/LDAP/JWT IdP templates | Event-sourced store = built-in audit trail; Events API pull; Actions webhooks (SIEM doc) |
| authentik | 26,103 | MIT core (LICENSE file: website/ = CC BY-SA 4.0, enterprise/ separate, client JS = MIT) | Python/Django backend + Go outpost (`pyproject.toml`) | PostgreSQL (all data); Redis for tasks | Server + worker containers, ports 9000/9443; Helm chart | Yes (OAuth2/OIDC/SAML/proxy/LDAP/RADIUS providers) | LDAP/AD/FreeIPA/JumpCloud directory sync; SCIM provider (outbound) | Events system: every event logged, searchable, notification rules + webhook/email transports; enhanced audit logging is Enterprise |
| Casdoor | 14,665 | Apache-2.0 (LICENSE file verified) | Go backend (Beego) + React 18 web | MySQL, PostgreSQL, SQLite, SQL Server via XORM; Redis optional (multi-replica) | Single Go binary + DB ("A single Go binary plus a database. No JVM, no operator, no cluster required." — README) | Yes (OIDC discovery + JWKS at `/.well-known/openid-configuration`, `/.well-known/jwks`) | Syncers: WeCom, Lark (Feishu), DingTalk, Azure AD, Keycloak, Okta, Google Workspace, AD, AWS IAM, SCIM, database | Records: every non-GET API call logged w/ masked secrets + webhooks; permission audit log provider |
| Logto | 14,793 | MPL-2.0 | TypeScript/Node.js (core uses `oidc-provider` fork, slonik) | PostgreSQL (`DB_URL=postgres://...`) | Node service ports 3001/3002; single docker image `svhd/logto` | Yes (OIDC provider = node-oidc-provider fork) | Organizations feature (RFC 0001, org tables incl. MFA/branding); SCIM = Enterprise per docs tree? — see caveat below | `logs` table: every sign-in/admin event with jsonb payload, `payload_user_id` etc.; audit log query code in `packages/core/src/queries/log.ts` |

Caveat on Logto org-sync row: I verified the Organizations table schema and the audit-log table/query code, but did NOT verify which org-sync features (if any inbound sync from WeCom/Lark) exist — Logto's connectors are sign-in connectors (see `packages/connectors/` listing: wechat-web, wecom, feishu-web, dingtalk-web, plus generic oauth2/oidc/saml), not directory syncers. Mark inbound directory sync as "absent from verified evidence".

## Per-project evidence

### 1. Keycloak (keycloak/keycloak)

- **License**: Apache-2.0 — repo page embedded JSON `"license":{"spdxId":"Apache-2.0","name":"Apache License 2.0"}` (github.com/keycloak/keycloak, HTTP 200).
- **Language/runtime**: Java — `pom.xml` at repo root (`https://raw.githubusercontent.com/keycloak/keycloak/main/pom.xml`, HTTP 200). README: "you can use the Docker image by running `docker run quay.io/keycloak/keycloak start-dev`" (`README.md`, HTTP 200).
- **DB**: `docs/guides/server/db.adoc` (HTTP 200): "By default, the server uses the `dev-file` database... only exists for development use-cases... must be replaced before deploying to production." Oracle/MSSQL drivers installed from Maven Central (ojdbc17, mssql-jdbc) per same doc.
- **Issues own OIDC tokens**: documented as OAuth 2.0 / OIDC authorization server across guides; token service and realms are core (server_admin docs tree fetched).
- **Org sync / federation**:
  - LDAP/AD user federation: `docs/documentation/server_admin/topics/user-federation.adoc` (HTTP 200): "{project_name} supports LDAP and Active Directory... The User Storage Provider can opt to store items locally... import users locally and sync periodically with external data storage."
  - SCIM API (inbound provisioning): `topics/scim/intro.adoc` (HTTP 200): "SCIM provides a common set of REST APIs... {project_name} supports SCIM APIs for managing users and groups within a realm." Coverage: user CRUD, group CRUD + membership, filtering/pagination, Enterprise User extension, schema discovery.
  - Organizations: `topics/organizations/intro.adoc` (HTTP 200): "In a realm, an organization represents these third parties... enables multi-tenancy within a realm."
- **Audit**: `topics/events.adoc` (HTTP 200): "includes a suite of auditing capabilities. You can record every login and administrator action and review those actions in the Admin Console." Login events (`events/login.adoc`): "By default, {project_name} does not store or display events in the Admin Console. Only the error events are logged" — so audit must be toggled ON ("Save events" + Expiration). Admin events (`events/admin.adoc`): "You can record all actions that are performed by an administrator... {project_name} audits these REST invocations."
- **Gotchas**: audit storage is OFF by default (login events); SCIM + Organizations are newer features (SCIM intro says "In the current release, the SCIM implementation covers..." — feature maturity varies by version).

### 2. ZITADEL (zitadel/zitadel)

- **License**: AGPL-3.0-only — repo page `"license":{"spdxId":"AGPL-3.0","name":"GNU Affero General Public License v3.0"}` (HTTP 200). `LICENSING.md` (HTTP 200): exceptions — `proto/`, `apps/docs/` = Apache-2.0; `apps/login/`, `packages/zitadel-client/`, `packages/zitadel-proto/` = MIT. Commercial licensing available via zitadel.com contact. **AGPL matters for embedding alongside aishell** (see Comparison doc).
- **Language/runtime**: Go — `go.mod` at root (HTTP 200).
- **DB**: README (HTTP 200): "PostgreSQL (≥ 14) · Zero-downtime updates · High scalability". Compose file `deploy/compose/docker-compose.yml` (HTTP 200) runs `ghcr.io/zitadel/zitadel` + `postgres` + traefik + `ghcr.io/zitadel/zitadel-login`.
- **Issues own OIDC tokens**: full OP; docs tree includes securing-apps, OIDC guides (guides/integrate/application etc.).
- **Org sync**: SCIM provisioning documented for Okta as IdP pushing into ZITADEL: `apps/docs/content/guides/integrate/scim-okta-guide.mdx` (HTTP 200): "Configure SCIM provisioning from Okta to ZITADEL for automated user management and synchronization of identity records." Inbound social/enterprise IdPs documented per-protocol: `guides/integrate/identity-providers/` contains azure-ad-oidc/saml, generic-oidc, github, gitlab, google, keycloak, ldap, linkedin, mocksaml, okta-oidc/saml, onelogin-saml, openldap, pingfederate-saml, jwt_idp, plus `_generic_oauth.mdx`. **No WeCom/Lark/DingTalk-specific IdP docs** in that directory (verified by directory listing) — those would go through the generic OAuth/OIDC slot.
- **Audit**: `concepts/eventstore/overview.mdx` (HTTP 200): "ZITADEL is built on the Event Sourcing pattern... The data is stored as events in an append-only log... Audit: You have a built-in audit trail that tracks all changes over an unlimited period of time." `guides/integrate/external-audit-log.mdx` (HTTP 200) "Streaming audit logs to external systems (SIEM/SOC)": Events-API (pull, self-hosting ✅), Actions Log to Stdout (self-hosting ✅), Actions trigger API/Webhook (✅).

### 3. authentik (goauthentik/authentik)

- **License**: repo page says `"license":{"spdxId":"NOASSERTION","name":"Other"}`; actual `LICENSE` file (HTTP 200, raw): "Portions of this software are licensed as follows: website/ = CC BY-SA 4.0; authentik/enterprise/ = separate license; client-side JavaScript = MIT; Content outside of the above... is available under the 'MIT' license." → **core is MIT**, enterprise features are paid/licensed separately.
- **Language/runtime**: Python (Django) server + Go outposts — `pyproject.toml` at root (HTTP 200); architecture doc: "The server container consists of two sub-components, the actual server itself and the embedded outpost."
- **DB**: PostgreSQL only — `website/docs/core/architecture.mdx` (HTTP 200): "authentik uses PostgreSQL to store all of its configuration and other data (excluding uploaded files)."
- **Deploy**: README (HTTP 200): "Docker Compose: recommended for small/test setups... Kubernetes (Helm Chart): recommended for larger setups." Install doc `install-config/install/docker-compose.mdx` (HTTP 200): PostgreSQL password + secret key env, ports 9000 (HTTP) / 9443 (HTTPS).
- **Issues own OIDC tokens**: providers documented under `add-secure-apps/providers/`: oauth2, saml, proxy, ldap, radius, rac, scim, ssf, wsfed, entra, gws (directory listing fetched).
- **Org sync**: `users-sources/sources/directory-sync/`: active-directory, freeipa, jumpcloud (listing fetched). Protocols: kerberos, ldap, oauth, saml, scim (`sources/protocols/`). Enterprise features doc (`enterprise/enterprise-features.mdx`, HTTP 200): Google Workspace + Entra ID integrations "synchronizes users and groups", "OAuth authentication for SCIM... for SCIM provisioning" — these sync features are Enterprise-licensed.
- **Audit**: `sys-mgmt/events/index.mdx` (HTTP 200): "Events are authentik's built-in logging system. Every event is logged, whether it is initiated by a user or by authentik... a full, searchable list of all events... in the Admin interface under Events > Logs." Notification rules with transports local/email/webhook. **"Enhanced audit logging" (before-and-after object diffs) is Enterprise** (enterprise-features.mdx).
- **WeChat**: `sources/social-logins/wechat/index.mdx` exists (HTTP 200): "This source lets users authenticate with their WeChat credentials by configuring WeChat as a federated identity provider with OAuth 2.0" — registers a 网站应用 on WeChat Open Platform, QR login flow.

### 4. Casdoor (casdoor/casdoor)

- **License**: Apache-2.0 — `LICENSE` file fetched (raw, HTTP 200): "Apache License Version 2.0, January 2004". Repo page JSON confirms Apache-2.0.
- **Language/runtime**: Go (Beego) backend + React 18 (shadcn/ui, Vite) frontend — README "Technology stack" section (HTTP 200): "Backend — Go with the Beego framework... Frontend — React 18 with shadcn/ui on Tailwind CSS... web-old/ no longer built or served." `go.mod` at root (HTTP 200).
- **DB**: README: "Database — MySQL, PostgreSQL, SQLite, SQL Server and others through XORM"; "Cache — Redis, optional; needed if you run more than one Casdoor replica".
- **Deploy footprint**: README: "Straightforward to self-host. A single Go binary plus a database. No JVM, no operator, no cluster required." Docker all-in-one: `docker run -p 8000:8000 casbin/casdoor-all-in-one`. docker-compose.yml + Dockerfile exist at repo root (both HTTP 200).
- **Issues own OIDC tokens**: `controllers/wellknown_oidc_discovery.go` (HTTP 200): routes `/.well-known/openid-configuration` and `/.well-known/jwks` (+ per-application variants `/.well-known/:application/openid-configuration`, `/.well-known/:application/jwks`, webfinger). Token issuance endpoints in `controllers/token.go`: `/login/oauth/access_token`, `/login/oauth/refresh_token`, `/login/oauth/revoke`, `/login/oauth/introspect`.
- **Org sync (strongest of the 5 for China sources)**: `object/syncer_*.go` files (directory listing fetched): **syncer_wecom.go, syncer_lark.go, syncer_dingtalk.go**, syncer_azuread.go, syncer_keycloak.go, syncer_okta.go, syncer_googleworkspace.go, syncer_activedirectory.go, syncer_awsiam.go, syncer_scim.go, syncer_database.go. Verified contents: `syncer_wecom.go` (HTTP 200) "WecomSyncerProvider implements SyncerProvider for WeCom (WeChat Work) API-based syncers... GetOriginalUsers retrieves all users from WeCom API... WeCom syncer is typically read-only"; `syncer_lark.go` (HTTP 200) same pattern for Lark.
- **Upstream social login providers**: `idp/` directory listing fetched: wechat.go, wechat_miniprogram.go, wechat_mobile.go, wecom_internal.go, wecom_third_party.go, lark.go (Feishu), dingtalk.go, gitee.go, github.go, gitlab.go, okta.go, oidc.go (generic OIDC), custom.go, adfs.go, infoflow_*.go, qq/weibo/baidu/douyin/kwai/alipay etc. — the broadest China-source coverage of the five.
- **Audit**: `object/record.go` (HTTP 200): `Record` struct (organization, clientIp, user, method, requestUri, action, object, response); `AddRecord()`: "if logPostOnly { if record.Method == GET && !alwaysLoggedActions[...] return false }" → **by default only non-GET API calls are recorded**; masks secrets (`maskSecrets`), fires webhooks (`SendWebhooks`), `sendAuditRecord(record)`. README features list: "Audit logs — a record of sign-ins and administrative changes". UI page `web/src/pages/RecordListPage.tsx` exists (listing fetched).
- **MCP/agent extras**: see `research/casdoor-agent-claim.md`.

### 5. Logto (logto-io/logto)

- **License**: MPL-2.0 — repo page `"license":{"spdxId":"MPL-2.0","name":"Mozilla Public License 2.0"}` (HTTP 200); README: "[MPL-2.0](LICENSE)".
- **Language/runtime**: TypeScript/Node.js — `package.json` at root (master branch, HTTP 200). Core deps (`packages/core/package.json`, HTTP 200): `oidc-provider` pinned to a Logto fork `github:logto-io/node-oidc-provider#513c523c...`, DB access via `@silverhand/slonik`.
- **DB**: PostgreSQL — `docker-compose.yml` (HTTP 200): `DB_URL=postgres://postgres:p0stgr3s@postgres:5432/logto`. README: "Using Node.js (requires PostgreSQL)".
- **Deploy footprint**: single Node service, ports 3001 (core) / 3002 (admin); compose image `svhd/logto:${TAG-latest}`, entrypoint `npm run cli db seed -- --swe && npm start`. Compose file self-describes as "for demonstration only, do not use in prod."
- **Issues own OIDC tokens**: yes — the service IS an OIDC provider (node-oidc-provider fork); README: "Full support for OIDC, OAuth 2.1, and SAML". OIDC private key rotation env var in compose (`PRIVATE_KEY_ROTATION_GRACE_PERIOD`).
- **Sign-in connectors (upstream IdPs)**: `packages/connectors/` listing fetched: **connector-wechat-web, connector-wechat-native, connector-wecom, connector-feishu-web, connector-dingtalk-web**, plus qq, alipay, github, gitlab, google, azuread, apple, discord, facebook, kakao, line, linkedin, naver, slack, twitch, twitter/x, siwe, **generic connector-oauth2, connector-oidc, connector-saml** (for enterprise SSO). package.json names verified: `@logto/connector-wechat-web 1.6.6`, `@logto/connector-wecom 0.6.3`, `@logto/connector-feishu-web 1.4.7`.
- **Organizations**: `packages/schemas/tables/organizations.sql` (HTTP 200): RFC 0001 org model with `is_mfa_required`, `is_trusted_device_allowed`, branding. **No inbound directory syncer from WeCom/Lark/DingTalk found** (connectors are sign-in connectors; no syncer code located).
- **Audit**: `packages/schemas/tables/logs.sql` (HTTP 200): `logs` table with jsonb `payload`, `created_at`, plus trigger-maintained `payload_user_id` / `payload_application_id` / `payload_hook_id` lookup columns. `packages/core/src/queries/log.ts` (HTTP 200): `AuditLogPrefix` types — audit logs are a first-class query surface.
- **Gotchas**: docs are not in-repo (website is separate); compose is demo-grade; SSRF protection on by default (`SSRF_ALLOWED_ADDRESSES` needed to reach private-network webhooks/SSO endpoints — noted in compose file).

## Caveats / Not verified

- Logto inbound directory-sync: absent from verified evidence (no syncer code located in `packages/`); if needed, confirm against Logto Cloud/enterprise docs separately.
- authentik "SCIM provider" (outbound, authentik → apps) is Enterprise-licensed per enterprise-features.mdx; inbound directory sync (AD/FreeIPA/JumpCloud/LDAP) is OSS.
- Keycloak SCIM API maturity is version-dependent ("In the current release, the SCIM implementation covers..." — intro.adoc); check the target version's docs before relying on it.
- Star counts are point-in-time from repo HTML pages (not API), see Fetch log.
- I did not run any of these projects; footprint claims come from their own READMEs/docs, not from a benchmark.

## Fetch log

All fetches via proxy `http://127.0.0.1:10808` (https_proxy + http_proxy exported) unless noted.

| # | URL | HTTP | What it proved |
|---|---|---|---|
| 1 | https://github.com/keycloak/keycloak | 200 | license Apache-2.0, stargazerCount 37525 |
| 2 | https://github.com/zitadel/zitadel | 200 | license AGPL-3.0, stars 15441 |
| 3 | https://github.com/goauthentik/authentik | 200 | license NOASSERTION→LICENSE file, stars 26103 |
| 4 | https://github.com/casdoor/casdoor | 200 | license Apache-2.0, stars 14665 |
| 5 | https://github.com/logto-io/logto | 200 | license MPL-2.0, stars 14793 |
| 6 | https://raw.githubusercontent.com/goauthentik/authentik/master/LICENSE | 200 | MIT core + exceptions |
| 7 | https://raw.githubusercontent.com/casdoor/casdoor/master/LICENSE | 200 | Apache-2.0 full text |
| 8 | https://raw.githubusercontent.com/keycloak/keycloak/main/pom.xml | 200 | Java/Maven |
| 9 | https://raw.githubusercontent.com/zitadel/zitadel/main/go.mod | 200 | Go |
| 10 | https://raw.githubusercontent.com/goauthentik/authentik/main/pyproject.toml | 200 | Python |
| 11 | https://raw.githubusercontent.com/casdoor/casdoor/master/go.mod | 200 | Go |
| 12 | https://raw.githubusercontent.com/logto-io/logto/master/package.json | 200 | Node/TS (main=404, master=200) |
| 13 | https://raw.githubusercontent.com/keycloak/keycloak/main/README.md | 200 | docker run quay.io/keycloak/keycloak |
| 14 | https://raw.githubusercontent.com/keycloak/keycloak/main/docs/guides/server/db.adoc | 200 | dev-file default, Oracle/MSSQL drivers |
| 15 | https://raw.githubusercontent.com/keycloak/keycloak/main/docs/documentation/server_admin/topics/events.adoc | 200 | auditing capabilities suite |
| 16 | https://raw.githubusercontent.com/keycloak/keycloak/main/docs/documentation/server_admin/topics/events/login.adoc | 200 | events off by default, Save events toggle |
| 17 | https://raw.githubusercontent.com/keycloak/keycloak/main/docs/documentation/server_admin/topics/events/admin.adoc | 200 | admin REST audit |
| 18 | https://raw.githubusercontent.com/keycloak/keycloak/main/docs/documentation/server_admin/topics/user-federation.adoc | 200 | LDAP/AD federation + periodic sync |
| 19 | https://raw.githubusercontent.com/keycloak/keycloak/main/docs/documentation/server_admin/topics/organizations/intro.adoc | 200 | Organizations multi-tenancy |
| 20 | https://raw.githubusercontent.com/keycloak/keycloak/main/docs/documentation/server_admin/topics/scim/intro.adoc | 200 | SCIM users+groups API |
| 21 | https://raw.githubusercontent.com/zitadel/zitadel/main/README.md | 200 | PostgreSQL ≥14, AGPL link, compose quickstart |
| 22 | https://raw.githubusercontent.com/zitadel/zitadel/main/LICENSING.md | 200 | AGPL-3.0-only + Apache/MIT exceptions |
| 23 | https://raw.githubusercontent.com/zitadel/zitadel/main/deploy/compose/docker-compose.yml | 200 | zitadel + postgres + traefik images |
| 24 | https://raw.githubusercontent.com/zitadel/zitadel/main/apps/docs/content/concepts/eventstore/overview.mdx | 200 | event sourcing = built-in audit trail |
| 25 | https://raw.githubusercontent.com/zitadel/zitadel/main/apps/docs/content/guides/integrate/external-audit-log.mdx | 200 | SIEM/SOC streaming: Events API / Actions |
| 26 | https://raw.githubusercontent.com/zitadel/zitadel/main/apps/docs/content/guides/integrate/scim-okta-guide.mdx | 200 | SCIM provisioning into ZITADEL |
| 27 | https://github.com/zitadel/zitadel/tree/main/apps/docs/content/guides/integrate/identity-providers | 200 | IdP guide list (no WeCom/Lark files) |
| 28 | https://raw.githubusercontent.com/goauthentik/authentik/main/README.md | 200 | compose + helm recommendations |
| 29 | https://raw.githubusercontent.com/goauthentik/authentik/main/website/docs/core/architecture.mdx | 200 | server/worker/outpost, PostgreSQL |
| 30 | https://raw.githubusercontent.com/goauthentik/authentik/main/website/docs/install-config/install/docker-compose.mdx | 200 | ports 9000/9443, PG password |
| 31 | https://raw.githubusercontent.com/goauthentik/authentik/main/website/docs/sys-mgmt/events/index.mdx | 200 | events = built-in logging system |
| 32 | https://raw.githubusercontent.com/goauthentik/authentik/main/website/docs/enterprise/enterprise-features.mdx | 200 | GWS/Entra sync + enhanced audit = Enterprise |
| 33 | https://github.com/goauthentik/authentik/tree/main/website/docs/users-sources/sources/directory-sync | 200 | AD/FreeIPA/JumpCloud sync |
| 34 | https://github.com/goauthentik/authentik/tree/main/website/docs/users-sources/sources/social-logins | 200 | wechat source doc exists |
| 35 | https://raw.githubusercontent.com/goauthentik/authentik/main/website/docs/users-sources/sources/social-logins/wechat/index.mdx | 200 | WeChat OAuth2 federated source |
| 36 | https://github.com/goauthentik/authentik/tree/main/website/docs/add-secure-apps/providers | 200 | oauth2/saml/proxy/ldap/scim providers |
| 37 | https://raw.githubusercontent.com/casdoor/casdoor/master/README.md | 200 | single Go binary claim, stack, features, MCP/A2A bullets |
| 38 | https://github.com/casdoor/casdoor/tree/master | 200 | root layout (mcp/, mcpself/) |
| 39 | https://github.com/casdoor/casdoor/tree/master/object | 200 | syncer_* listing incl. wecom/lark/dingtalk |
| 40 | https://raw.githubusercontent.com/casdoor/casdoor/master/object/syncer_wecom.go | 200 | WecomSyncerProvider |
| 41 | https://raw.githubusercontent.com/casdoor/casdoor/master/object/syncer_lark.go | 200 | LarkSyncerProvider |
| 42 | https://github.com/casdoor/casdoor/tree/master/idp | 200 | wechat/wecom/lark/gitee/github/gitlab/oidc/custom idps |
| 43 | https://raw.githubusercontent.com/casdoor/casdoor/master/controllers/wellknown_oidc_discovery.go | 200 | /.well-known/openid-configuration + /jwks routes |
| 44 | https://raw.githubusercontent.com/casdoor/casdoor/master/object/record.go | 200 | Record struct + AddRecord (non-GET default) |
| 45 | https://raw.githubusercontent.com/casdoor/casdoor/master/routers/router.go | 200 | all /api routes incl. MCP + agent |
| 46 | https://raw.githubusercontent.com/logto-io/logto/master/README.md | 200 | OIDC/OAuth2.1/SAML claim, MPL-2.0, Node+PG |
| 47 | https://raw.githubusercontent.com/logto-io/logto/master/docker-compose.yml | 200 | svhd/logto, DB_URL, SSRF notes |
| 48 | https://github.com/logto-io/logto/tree/master/packages/connectors | 200 | wechat-web/wecom/feishu-web/oauth2/oidc/saml connectors |
| 49 | https://raw.githubusercontent.com/logto-io/logto/master/packages/connectors/connector-wechat-web/package.json | 200 | @logto/connector-wechat-web 1.6.6 |
| 50 | https://raw.githubusercontent.com/logto-io/logto/master/packages/connectors/connector-wecom/package.json | 200 | @logto/connector-wecom 0.6.3 |
| 51 | https://raw.githubusercontent.com/logto-io/logto/master/packages/connectors/connector-feishu-web/package.json | 200 | @logto/connector-feishu-web 1.4.7 |
| 52 | https://raw.githubusercontent.com/logto-io/logto/master/packages/core/package.json | 200 | oidc-provider fork, slonik |
| 53 | https://raw.githubusercontent.com/logto-io/logto/master/packages/schemas/tables/logs.sql | 200 | logs table + payload lookup columns |
| 54 | https://raw.githubusercontent.com/logto-io/logto/master/packages/core/src/queries/log.ts | 200 | audit log queries |
| 55 | https://raw.githubusercontent.com/logto-io/logto/master/packages/schemas/tables/organizations.sql | 200 | org table w/ MFA + branding |
| 56 | https://github.com/keycloak/keycloak/tree/main/docs/documentation/server_admin/topics | 200 | doc tree for events/organizations/scim dirs |
| 57 | https://raw.githubusercontent.com/keycloak/keycloak/main/docs/guides/getting-started/getting-started-docker.adoc | 200 | docker start guide |
