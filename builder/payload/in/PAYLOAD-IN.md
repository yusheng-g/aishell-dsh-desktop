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

The server pin is `0.0.1` (the release line), not the later 0.0.2+ releases:
0.0.1 is byte-identical to the last beta (0.0.1-beta.9) apart from the version
field — no dependency delta, no change to the paths the plugin uses — while
0.0.2+ add an HTTP transport mode the plugin does not use plus a new
`@modelcontextprotocol/node` dependency (a larger closure for zero gain).

Pinned from the plugins repo's main at commit cb525e7
(yusheng-g/aishell-dsh-plugins, `chore: bump version to 0.0.2`): the 0.0.2
release line of the six plugin packages, built on top of the 0.0.1 line that
PR #15 (3ac7fba) established — peer-ization, the Models-page Edit card, the
aishell route exposure with the aggregate override/disable sections, the
ops-deploy 0.0.2 offline MCP-server launch, and the docs package. The 0.0.2
bump adds three LLM fixes over 0.0.1: the gateway's model-not-found is now
recognized by its published code (b5dee0e), a config edit reaches the adapter
without a restart (2e49b71), and image input is carried through while an
unconfigured route stops being misreported (3e6cbad). ops-deploy and the MCP
server are unchanged from the 0.0.1-pin set (0.0.2 / 0.0.1 respectively).
Pack-to-the-commit: the tgz set is reproducible from cb525e7 alone (pnpm
build emits the bundles and client d.ts files, scripts/aggregate.mjs
regenerates the bundle patch, pnpm pack produces the plugin tarballs; the
server tgz comes from npm pack against the registry pin). The previous pin
(0.0.1 line, 3ac7fba) shipped as dist release 0.0.1-alpha.5; a first packing
attempt of that set used a local merge head that predates PR #13's 8f82fbb by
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
| @huaweidevtools/mcp-huaweicloud-ops-deploy | 0.0.1 | huaweidevtools-mcp-huaweicloud-ops-deploy-0.0.1.tgz |

Refresh procedure: copy `aishell-dsh-plugins/packed/aishell/<scope>-*.tgz` over this
directory and update the table above. The server tgz comes from
`npm pack @huaweidevtools/mcp-huaweicloud-ops-deploy@<version> --ignore-scripts`
(the server repo owns its production; this repo pins the copy).
