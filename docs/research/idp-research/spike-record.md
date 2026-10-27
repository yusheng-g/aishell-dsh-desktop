# Spike Record: Casdoor v4.24.0 local bring-up + Feishu real-credential login (2026-10-27)

Task: 10-27-identity-chain-design R1 (pre-design spike). Environment: /tmp/aishell-spike (source build from tag tarball, SQLite, local port 8000). Credentials: user-provided Feishu app (cli_aa6ae1eacb795c1c, owner-registered 自建应用), redirect URL http://localhost:8000/callback configured by user in Feishu open platform.

## Judge scoreboard (report §8.2 criteria)

| # | Judge | Result |
|---|---|---|
| 1 | Feishu real app_id full authorization-code flow | ✅ PASSED — user scanned QR in real browser; Feishu code issued (single-use, replay returns 20003 "code has been used"); Casdoor consumed it, auto-provisioned user `aishell-org/on_8c095b...` with lark binding `ou_1b56...`, session established (session table 17:09, last_signin 19:29) |
| 2 | TS JWKS signature verification of real token | ✅ PASSED — jose verify-token.ts: alg RS256, kid cert-built-in, sub = Feishu open_id, iss/aud/exp/scope conforming; token set (access 3874 chars / id 3869 / refresh, 86400s) minted at the 19:29 login |
| 3 | Real-tenant syncer dept-tree mapping | ⏸ DEFERRED — needs tenant contact-scope credentials beyond this spike's app (out of available scope, not a failure) |
| 4 | logPostOnly semantics | ✅ default=true confirmed (conf/app.conf:17, read ops not audited by default); read-op audit reachability with=false left to design task |
| 5 | Enterprise IdP SAML/OIDC interop sample | ⏸ DEFERRED — needs a second IdP instance (not a failure) |

Per report §8.2 reversal rule: NO failure occurred → Casdoor primary selection SURVIVES live-fire validation.

## Deployment findings (design-task checklist material)

1. **origin/originFrontend must be set explicitly** — unset origin produces a broken discovery document (authorization_endpoint pointing at frontend port 7001 while issuer is 8000).
2. **Frontend is a separate SPA, not embedded** — source-built binary 404s on / and on authorize without session; production must build web/ (or use official image). Build: `npm install && npm run build` in web/ (~3 min via npmmirror).
3. **SQLite write concurrency is a real boundary** — SQLITE_BUSY hit 3× during session writes; fixed via modernc DSN params `?_pragma=busy_timeout(10000)&_pragma=journal_mode(WAL)`; multi-replica/high-write deployments should use MySQL/PG (matches report §7.6 boundary).
4. **Signup is a three-switch AND chain** — application.EnableSignUp × organization != built-in (and matching) × providerItem.CanSignUp; all three must pass or the same "not allowed to sign up" message appears.
5. **Feishu redirect_uri is exact string match** — one trailing space in the configured URL caused error 20029 (user hit it, fixed by exact re-entry).
6. **Codes are single-use at every layer** — Feishu code replay → 20003; Casdoor OAuth code replay → "has been used". Browserless integration must use base64-encoded state (SPA's sessionStorage fallback runs atob on plaintext state and crashes).
7. **Feishu v1 endpoint family still fully operational in 2026** — open.feishu.cn/open-apis/authen/v1/index + tenant_access_token/internal + authen/v1/access_token (the exact path Casdoor's idp/lark.go drives); matches identity-sources.md finding that v1 remains live alongside v3.

## Artifacts

- Spike env: /tmp/aishell-spike/ (casdoor-4.24.0 source + casdoor-bin + web/build + casdoor.db + cookies + token-feishu-final.json (600))
- TS verifier: /tmp/aishell-spike/verify/verify-token.ts (jose + createRemoteJWKSet)
- Credentials: ~/.aishell-spike-env (user's original) + ~/.aishell-spike-env.norm (600, sourceable)
- Evidence trail: casdoor.db rows quoted above (session, user lark binding, token row code=6742dbf0..., user = feishu open_id, code_is_used=1, JWTs present)

## Repro sketch

1. tarball v4.24.0 → go build (GOPROXY=goproxy.cn) → binary 174MB
2. app.conf: sqlite3 + WAL pragmas + origin=http://localhost:8000 + initAdminPassword
3. web/: npm install (npmmirror) && npm run build
4. admin login → add org aishell-org → add Lark provider (clientId/secret from Feishu app) → add application (redirectUris=http://localhost:9753/callback, cert=cert-built-in, enableSignUp=true, enableAutoSignin=true, org=aishell-org, bind provider)
5. User opens Feishu authorize URL (state = base64(application|provider|method + OAuth params)) → scans → Casdoor provisions user → JWT set minted → jose verifies
