# aishell payload input (build-time contract)

Pinned tgz set from the plugins repo (`aishell-dsh-plugins`, branch state at copy time).
tgz production stays owned by the plugins repo — the dist repo pins copies, never regenerates.

Scope note: the plugins repo renamed its packages from `@huaweicloud/*` to
`@huaweidevtools/*` when making them publishable (2026-10-10, colleague's change;
the dist side adapted in the same day's integration).

The MCP server package (2026-10-12, offline-launch fix): the ops-deploy plugin
now depends on the server exactly and spawns the packaged entry under the
host's own Node runtime, so the server ships in the payload as a seventh
plugin-row tgz — same treatment as the plugins (the closure walk covers its
external deps: `@modelcontextprotocol/server`, `adm-zip`, `jsonpath-plus`,
`zod`, `@napi-rs/keyring@^2.1.0`). The keyring edge must resolve to 2.1.x
(desktop review R1): the server declares `^2.1.0` and its behavior differences
from 2.0.0 are silent, so after regenerating the payload confirm the
`@napi-rs/keyring` closure entry is 2.1.x, not the previous 2.0.0.

The server pin is `0.0.4` (npm latest, the latest formal release; policy
decision 2026-10-15: pin the newest formal release even when the plugin
does not use the new capabilities yet). What 0.0.1→0.0.4 changed: 0.0.2
added a product-documentation pointer to the server instructions; 0.0.3
and 0.0.4 added an HTTP transport mode (`--transport http`) the plugin
never selects — it spawns the server with no arguments over stdio —
plus a new `@modelcontextprotocol/node` dependency (which itself pulls
`@hono/node-server` and `hono`; both small, both shipped in the
closure). The store-resolution requirement: the plugins repo's
devDependencies carry `@modelcontextprotocol/node` at the exact server
version so the pnpm store can satisfy the closure walk — bump that
devDependency in lockstep with every server version bump.

Current pin — the plugins repo's `fix/hero-workspace-picker-shadow` rebased
onto main (Web-Ton/aishell-dsh-plugins @ c681014, i.e. team/main cb525e7 + the
hero workspace-picker un-shadowing fix, branch state 2026-10-15, built for the
dist release that verifies the hero dropdown fix): the 0.0.2 release line —
the credentials hero chip moved off `conversation.hero.workspace` into
`conversation.input.dock` (restores the official WorkspacePicker), llm image
input + gateway model-not-found code + config-edit-without-restart, ops-deploy
realigned to the workspace version. The same 0.0.2 line was first pinned from
plain team/main cb525e7 (wangzhaosen, dist commit d269e6c6) without the hero
fix — this pin supersedes it with the fix included. Pack-to-the-commit law
unchanged: pnpm build emits the bundles and client d.ts files,
scripts/aggregate.mjs regenerates the bundle patch, pnpm pack produces the
tarballs; the same commands were run on c681014 (typecheck pass, 243 tests
pass). The 0.0.2 bump's three LLM fixes over 0.0.1: the gateway's
model-not-found recognized by its published code (b5dee0e), config edits
reach the adapter without a restart (2e49b71), image input carried while an
unconfigured route stops being misreported (3e6cbad).

History — the 0.0.1 pin (plugins repo main after PR #15, 3ac7fba, branch
dist/pin-0.0.1-alpha.6, shipped as dist release 0.0.1-alpha.5): the 0.0.1
release line, peer-ization, the Models-page Edit card, the aishell route
exposure with the aggregate override/disable sections, the ops-deploy 0.0.2
offline MCP-server launch, and the docs package. A first packing attempt of
that set used a local merge head that predates PR #13's 8f82fbb by
an hour — functionally equivalent (type-signature and devDependency-
spelling deltas only, compiled outputs identical) but not the
commit-of-record; it was rebuilt from main before any artifact shipped
to the OBS channel.

| Package | Version | File |
|---|---|---|
| @huaweidevtools/aishell-dsh-base | 0.0.2 | huaweidevtools-aishell-dsh-base-0.0.2.tgz |
| @huaweidevtools/aishell-dsh-brand | 0.0.2 | huaweidevtools-aishell-dsh-brand-0.0.2.tgz |
| @huaweidevtools/aishell-dsh-client-credentials | 0.0.2 | huaweidevtools-aishell-dsh-client-credentials-0.0.2.tgz |
| @huaweidevtools/aishell-dsh-credentials-store | 0.0.2 | huaweidevtools-aishell-dsh-credentials-store-0.0.2.tgz |
| @huaweidevtools/aishell-dsh-huaweicloud-docs | 0.0.2 | huaweidevtools-aishell-dsh-huaweicloud-docs-0.0.2.tgz |
| @huaweidevtools/aishell-dsh-llm | 0.0.2 | huaweidevtools-aishell-dsh-llm-0.0.2.tgz |
| @huaweidevtools/aishell-dsh-ops-deploy | 0.0.2 | huaweidevtools-aishell-dsh-ops-deploy-0.0.2.tgz |
| @huaweidevtools/mcp-huaweicloud-ops-deploy | 0.0.4 | huaweidevtools-mcp-huaweicloud-ops-deploy-0.0.4.tgz |

Refresh procedure: copy `aishell-dsh-plugins/packed/aishell/<scope>-*.tgz` over this
directory and update the table above. The server tgz comes from
`npm pack @huaweidevtools/mcp-huaweicloud-ops-deploy@<version> --ignore-scripts`
(the server repo owns its production; this repo pins the copy).
