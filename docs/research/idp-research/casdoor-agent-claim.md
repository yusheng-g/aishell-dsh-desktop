# Research: Casdoor "Agent-first IAM / LLM MCP gateway" — what actually ships

- **Query**: Casdoor's repo self-describes as "Agent-first IAM / LLM MCP & agent gateway" (per PRD background). What does it actually ship (MCP server? agent gateway?), and does it overlap with aishell's "governed execution layer" positioning — threat or reference architecture?
- **Scope**: external (Casdoor repo source code + casdoor.ai docs, via user proxy)
- **Date**: 2026-10-26
- **Method**: source-level verification — every feature claim below is tied to a specific file/route in casdoor/casdoor@master or a casdoor.ai docs page fetched this session.

## Verdict (short)

**The claim is real and ships as three distinct mechanisms**, all present in the master branch today:

1. **Built-in MCP server** (`/api/mcp`) — Casdoor exposes its own admin functions (applications/users/orgs/roles/permissions/providers/tokens CRUD) as MCP tools, gated by OAuth scopes.
2. **MCP gateway / registry of external MCP servers** — Casdoor stores upstream MCP servers (URL + token + per-tool allowlist) and reverse-proxies JSON-RPC to them with credential substitution; plus intranet auto-discovery by port/path probing.
3. **Agent telemetry ingestion** (OpenClaw) — Casdoor receives OpenTelemetry traces/metrics/logs from agents, stores them as Entries, and renders session graphs + raw session transcripts.

**Assessment: this is substantial functional overlap with aishell's identity-chain and governance direction** — see the clearly-labeled assessment section at the end.

---

## Evidence detail

### 1. Built-in MCP server at `/api/mcp`

- Router: `routers/router.go` line 434: `web.Router("/api/mcp", &mcpself.McpController{}, "POST:HandleMcp")` (fetched HTTP 200).
- Implementation: `mcpself/base.go` — `HandleMcp()` dispatches JSON-RPC 2.0 methods `initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`; `handleInitialize` returns `ProtocolVersion: "2024-11-05"`, `ServerInfo: {Name: "Casdoor MCP Server", Version: "1.0.0"}`.
- Tools are Casdoor object CRUD: `mcpself/user.go` implements `get_users`, `get_user`, `add_user`, `update_user` (with guards: "cannot modify the built-in admin user identity", "only the global admin can move a user to another organization"); `mcpself/application.go` implements `get_applications`, `get_application`, `add_application`, `update_application`, `delete_application`; `mcpself/permission.go` and organization/role/provider/token handlers complete the set (scope map below).
- **Scope-based tool authorization**: `mcpself/permission.go` defines `BuiltinScopes` mapping e.g. `application:read` → `[get_applications, get_application]`, `user:write` → `[add_user, update_user, delete_user]`, up to `token:write` → `[delete_token]`. `tools/list` filters tools by granted scopes when the token is scoped ("Session-authenticated and unauthenticated requests both see all tools for discovery", `base.go`).
- Session auth: `mcpself/auth.go` — `GetSessionUsername()` reads `currentUserId` from Beego context (set by ApiFilter) with session-expiry fallback.
- Docs: casdoor.ai `/docs/how-to-connect/mcp/overview/` (fetched HTTP 200): "Casdoor has a built-in Model Context Protocol (MCP) server at /api/mcp. MCP clients, such as AI assistants and automation tools, call it to manage applications, users, and other Casdoor objects, without using the REST API directly."

### 2. MCP gateway for external MCP servers (the "gateway" claim)

- **Server object**: `object/server.go` — `type Server struct { Owner, Name, ...; Url string; Token string; Application string; Tools []*Tool }` where `type Tool struct { mcpsdk.Tool; IsAllowed bool }`. Uses the official SDK `github.com/modelcontextprotocol/go-sdk/mcp`.
- **Reverse proxy**: `controllers/mcp_server.go` — `ProxyServer()` at route `/server/:owner/:name` (GET+POST):
  - validates the upstream URL (absolute, http/https only);
  - **per-tool allowlist enforcement**: for `tools/call`, if `server.Tools` is non-empty, the called tool must be listed AND `IsAllowed`, otherwise JSON-RPC error `-32600 "tool is forbidden"` / `"tool is not in the allowlist"`;
  - **credential substitution**: proxy Director deletes the caller's `Cookie`, and sets `Authorization: Bearer <server.Token>` if the stored token is non-empty (upstream token never comes from the caller);
  - non-`built-in` owners are forced through `util.NewInternetOnlyHttpClient(30s)` transport.
- **Tool discovery/sync**: `controllers/server.go` — `SyncMcpTool()` route `/api/sync-mcp-tool [post]` calls `object.SyncMcpTool(id, &server, isCleared)`; `mcp/util.go` has `GetServerTools(owner, name, url, token)` (fetches tools/list from upstream).
- **Intranet auto-discovery**: `controllers/server_sync.go` — `SyncIntranetServers()`: "scan intranet IP/CIDR targets and detect MCP servers by probing common ports and paths" (implemented in `mcp/util.go` `ProbeHost`, `ParseScanTargets`, `ParseCIDRHosts`, `SanitizePorts/Paths` with host-count caps). `controllers/server_online.go` — `GetOnlineServers()`: "get online MCP server list".
- **User access token for MCP**: `controllers/server.go` — `GetMcpAccessToken()` route `/api/get-mcp-access-token [get]`: for the current session user + application, checks `checkSigninCompleted`, `checkApplicationSignin`, `checkUserOfApplication`, then mints a token via `object.GetTokenByUser(application, user, "read", "", sessionID, host)` and returns `token.AccessToken`.
- **Agent object**: `object/agent.go` — `type Agent struct { Owner, Name, ...; Url, Token, Application }` with CRUD routes `/api/get-agents` etc. (router lines 143-147). (The UI has `web/src/pages/AgentEditPage.tsx` / `AgentListPage.tsx`.)
- **OAuth 2.1 machinery backing it** (docs + code):
  - Dynamic Client Registration RFC 7591: `controllers/oauth_dcr.go` — routes `/api/oauth/register [post]` ("Register a new OAuth 2.0 client dynamically (RFC 7591)") and RFC 7592 read at `/api/oauth/register/:clientId [get]`.
  - PKCE: `controllers/auth.go` accepts `code_challenge` / `code_challenge_method` (lines ~227-251, passed into `object.GetOAuthCode(...)`); `controllers/token.go` documents both params.
  - Resource indicators (RFC 8707), JWKS at `/.well-known/jwks`, per-application consent config: `controllers/wellknown_oidc_discovery.go` + docs page below.
  - Docs: casdoor.ai `/docs/llm/mcp-security/` (HTTP 200): "It acts as the OAuth 2.1 authorization server that gates access, and as the telemetry backend that records what happened... The client fetches /.well-known/oauth-protected-resource... The client completes an authorization code + PKCE flow against Casdoor... The MCP server validates the JWT against Casdoor's JWKS endpoint before executing any tool." Includes a "What Casdoor provides out of the box" table (DCR at /api/oauth/register, PKCE enforced, RFC 8707, JWKS, consent screen, custom scopes, multi-tenancy) and a threat-model section (scope creep, token lifetime 15–60 min, open DCR on internal deployments).
  - Setup guide: casdoor.ai `/docs/mcp-auth/setup/` (HTTP 200): "make Casdoor the authorization server of your own MCP server"; application **Category = Agent** "turns on custom scopes".

### 3. Agent telemetry: OpenClaw ingestion + session graphs

- **Provider**: `log/agent_openclaw.go` — `OpenClawProvider` "receives OpenTelemetry data pushed by an OpenClaw agent over HTTP and persists each record as an Entry row"; passive push via `AddTrace` / `AddMetrics` / `AddLogs` (OTLP).
- **Registration**: `object/log_provider.go` — `InitLogProviders()` starts OpenClaw providers and `startOpenClawTranscriptSync(p)` for `SubType == "OpenClaw"`; `GetOpenClawProviderByIP` matches by Host field.
- **Session graph**: `object/openclaw_session_graph.go` — `OpenClawSessionGraph{Nodes, Edges, Stats, RawTranscript}`; nodes carry `Kind`, `Tool`, `Query`, `ToolCallID` — i.e., a tree of agent turns and tool calls.
- **Transcript storage**: `object/openclaw_transcript_storage.go` — uploads raw session transcripts to a Storage provider (`openclaw-transcript-storage` default), object keys per session; `openclaw_transcript_sync.go` syncs them.
- **UI/API**: routes `/api/get-openclaw-session-graph`, `/api/get-openclaw-session-transcript` (router lines 164-165); page `web/src/pages/OpenClawSessionTranscriptPage.tsx`.
- **Docs**: casdoor.ai `/docs/llm/openclaw/` (HTTP 200): "OpenClaw is an open-source, self-hosted AI assistant: a gateway that connects chat apps to AI agents. Its diagnostics-otel plugin exports the agent's traces, metrics, and logs over OpenTelemetry (OTLP/HTTP). Casdoor can receive that data, store each payload as an Entry, and show OpenClaw sessions as a graph, so you can see what your agents did next to who they act for." Ingest endpoints: `POST /api/v1/traces`, `/api/v1/metrics`, `/api/v1/logs` (Content-Type application/x-protobuf).
- What OpenClaw is: an external open-source project (not part of the Casdoor repo); Casdoor only implements the receiving side. (I did not research OpenClaw itself further — out of scope.)

### 4. README feature bullets (the marketing text)

From `README.md` (fetched HTTP 200):

> **🤖 AI and agents**
> - **MCP gateway** — expose Model Context Protocol servers and control access to them
> - **A2A** — agent-to-agent communication support

The header also lists protocols: "It speaks OAuth 2.0, OIDC, SAML 2.0, CAS, LDAP, SCIM 2.0, WebAuthn, TOTP/MFA and **MCP**".

**A2A status: UNVERIFIED at code level.** I found no `a2a` file or route in the repo (object/, controllers/, routers listing fetched; no A2A route in router.go). The OpenClaw docs mention "agent-to-agent traffic" being traced, and the repo description used by the PRD says "agent gateway", but I could not verify a concrete A2A protocol implementation. Treat the README's A2A bullet as a claim, not a shipped verified feature. (GitHub code search for `a2a` in the repo returned a login-walled page — no results extractable.)

### 5. Audit logging tie-in (relevant to aishell's audit wall)

- `object/record.go` — `AddRecord()` records non-GET API calls (with `alwaysLoggedActions` exceptions), masks secrets, fires webhooks, calls `sendAuditRecord(record)`.
- Docs (mcp-security page): "Enable a Casdoor Permission Log provider... Casdoor then records every non-GET API call as a permission entry: `[info] sub=org/user method=POST url=/api/update-application allowed=true`... Denied requests show as warnings." Plus: "the permission log covers authorization decisions at the Casdoor API layer, while OpenClaw traces cover the agent's internal behavior and external tool calls."

---

## Assessment: overlap with aishell's "governed execution layer" (clearly labeled opinion — not evidence)

**This section is a recommendation-input, not verified fact.**

Casdoor has already built a meaningful slice of what aishell's identity chain slide calls for: it is an OAuth 2.1 authorization server that gates MCP tool calls with scoped, short-lived tokens (PKCE + DCR + RFC 8707 + JWKS), proxies external MCP servers with per-tool allowlists and credential substitution, and pairs authorization decisions with an audit trail plus optional agent traces (OpenClaw) — i.e., "who is allowed to call what" and "what did they actually do" in one product. That is the same two load-bearing walls (identity + audit) aishell identified, applied to the agent/MCP layer rather than to a shell execution layer. The overlap is real but partial: Casdoor governs MCP tool calls and API-object mutations; it does not itself provide a governed execution environment (sandboxing, command execution, session recording of a shell) — aishell's "governed execution layer" would sit on the resource side, exactly where Casdoor's own docs position an MCP server ("The MCP server delegates authentication entirely to an external provider — it never manages users or issues tokens. Casdoor fills that role."). Practically this cuts both ways: Casdoor is a credible reference architecture (and its OAuth 2.1 + MCP security doc is almost a blueprint for aishell's identity chain), and simultaneously a competitive signal that IAM vendors are moving up the stack into agent governance — so aishell's defensible ground is the execution/governance side (what runs, where, with what credentials, and full-session evidence), not the IdP/token-issuance side, which Casdoor and peers already do well. Decision on threat-vs-reference belongs to the user; the evidence above is what ships today.

## Caveats / Not verified

- **A2A**: no code-level verification (see section 4). UNVERIFIED.
- Casdoor Cloud / commercial packaging not researched (self-hosted repo only).
- OpenClaw itself (the external agent project) not researched beyond what Casdoor's docs say.
- All file claims are against `master` at fetch time (2026-10-26); Casdoor moves fast (copyright headers say 2026), so re-pin to a release tag before making build decisions.

## Fetch log

All fetches via proxy `http://127.0.0.1:10808`.

| # | URL | HTTP | What it proved |
|---|---|---|---|
| 1 | https://raw.githubusercontent.com/casdoor/casdoor/master/README.md | 200 | MCP/A2A feature bullets, protocol list incl. MCP |
| 2 | https://github.com/casdoor/casdoor/tree/master | 200 | mcp/, mcpself/ dirs exist |
| 3 | https://github.com/casdoor/casdoor/tree/master/mcp | 200 | mcp/util.go |
| 4 | https://github.com/casdoor/casdoor/tree/master/mcpself | 200 | application.go auth.go base.go permission.go user.go |
| 5 | https://raw.githubusercontent.com/casdoor/casdoor/master/mcpself/base.go | 200 | HandleMcp JSON-RPC dispatch, initialize 2024-11-05 |
| 6 | https://raw.githubusercontent.com/casdoor/casdoor/master/mcpself/auth.go | 200 | session username resolution |
| 7 | https://raw.githubusercontent.com/casdoor/casdoor/master/mcpself/user.go | 200 | user CRUD tools + admin guards |
| 8 | https://raw.githubusercontent.com/casdoor/casdoor/master/mcpself/application.go | 200 | application CRUD tools |
| 9 | https://raw.githubusercontent.com/casdoor/casdoor/master/mcpself/permission.go | 200 | BuiltinScopes scope→tool map |
| 10 | https://raw.githubusercontent.com/casdoor/casdoor/master/routers/router.go | 200 | /api/mcp, /server/:owner/:name, agent & MCP routes |
| 11 | https://raw.githubusercontent.com/casdoor/casdoor/master/controllers/mcp_server.go | 200 | ProxyServer reverse proxy + allowlist + token substitution |
| 12 | https://raw.githubusercontent.com/casdoor/casdoor/master/object/server.go | 200 | Server{Url,Token,Tools} + mcpsdk import |
| 13 | https://raw.githubusercontent.com/casdoor/casdoor/master/controllers/server.go | 200 | SyncMcpTool, GetMcpAccessToken |
| 14 | https://raw.githubusercontent.com/casdoor/casdoor/master/controllers/server_sync.go | 200 | SyncIntranetServers port/path probing |
| 15 | https://raw.githubusercontent.com/casdoor/casdoor/master/controllers/server_online.go | 200 | GetOnlineServers |
| 16 | https://raw.githubusercontent.com/casdoor/casdoor/master/mcp/util.go | 200 | GetServerTools, ProbeHost, CIDR parsing |
| 17 | https://raw.githubusercontent.com/casdoor/casdoor/master/object/agent.go | 200 | Agent{Url,Token,Application} |
| 18 | https://raw.githubusercontent.com/casdoor/casdoor/master/controllers/agent.go | 200 | Agent CRUD endpoints |
| 19 | https://raw.githubusercontent.com/casdoor/casdoor/master/controllers/oauth_dcr.go | 200 | RFC 7591/7592 DCR endpoints |
| 20 | https://raw.githubusercontent.com/casdoor/casdoor/master/controllers/auth.go | 200 | code_challenge/PKCE params |
| 21 | https://raw.githubusercontent.com/casdoor/casdoor/master/controllers/token.go | 200 | /login/oauth/* endpoints |
| 22 | https://raw.githubusercontent.com/casdoor/casdoor/master/controllers/wellknown_oidc_discovery.go | 200 | /.well-known/openid-configuration, /jwks |
| 23 | https://raw.githubusercontent.com/casdoor/casdoor/master/log/agent_openclaw.go | 200 | OpenClawProvider OTLP ingest |
| 24 | https://raw.githubusercontent.com/casdoor/casdoor/master/object/log_provider.go | 200 | InitLogProviders starts OpenClaw + transcript sync |
| 25 | https://raw.githubusercontent.com/casdoor/casdoor/master/object/openclaw_session_graph.go | 200 | session graph nodes/edges |
| 26 | https://raw.githubusercontent.com/casdoor/casdoor/master/object/openclaw_transcript_storage.go | 200 | transcript upload to storage provider |
| 27 | https://github.com/casdoor/casdoor/tree/master/web/src/pages | 200 | AgentListPage, ServerListPage, OpenClawSessionTranscriptPage, RecordListPage |
| 28 | https://casdoor.ai/docs/overview/ | 200 | "first open-source IAM platform with native MCP server... OAuth 2.1 for AI agent authentication" tagline, MCP nav item |
| 29 | https://casdoor.ai/docs/how-to-connect/mcp/overview/ | 200 | built-in MCP server + registry of external servers |
| 30 | https://casdoor.ai/docs/llm/mcp-security/ | 200 | OAuth 2.1 AS for MCP, DCR/PKCE/RFC8707/JWKS table, threat model, permission audit log |
| 31 | https://casdoor.ai/docs/llm/openclaw/ | 200 | OpenClaw OTLP ingest endpoints + session graph |
| 32 | https://casdoor.ai/docs/mcp-auth/setup/ | 200 | "make Casdoor the authorization server of your own MCP server", Category=Agent |
| 33 | https://casdoor.ai/docs/how-to-connect/mcp/mcp-auth-setup/ | 404 | wrong slug — corrected to /docs/mcp-auth/setup/ (#32) |
| 34 | https://github.com/search?q=repo%3Acasdoor%2Fcasdoor+a2a&type=code | 200 (login-walled) | no extractable results — A2A stays UNVERIFIED |
| 35 | https://raw.githubusercontent.com/casdoor/casdoor/master/object/record.go | 200 | AddRecord non-GET audit + webhooks |
