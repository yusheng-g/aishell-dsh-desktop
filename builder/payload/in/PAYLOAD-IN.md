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

The server pin is `0.0.6` (npm latest formal release since 2026-10-21; the 0.0.5→0.0.6 hop keeps the lockstep devDependency `@modelcontextprotocol/node` at the matching version. policy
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

Current pin — the 0.0.45 line (team/main @ 04ab259, 2026-12-22): FOURTEEN
registry tarballs, sha1-verified against `npm view dist.shasum` per package
on registry.npmjs.org (the tgz provenance law). The dead-domain retirement
cut (1785062): the five packages whose backends lived on the offline
*.aishell.openbuildlab.com domains left the aggregate bundle — the LLM
gateway adapter (aishell-llm), the sandbox gateway (aishell-e2b), the
share/import service (aishell-share), the client-credentials form
(aishell-credentials), and the OIDC login (aishell-oidc); their source
packages stay in the plugins repo for a future `dsh plugin add`. The
agent-default-model override row retired with the adapter (no route to
point at), the telemetry mode default moved to DISABLED (the collector
domain is gone), and the handbook dropped its feedback and share
sections. ed4ad3e keeps the aggregate's dependency list in step with the
manifest. All fourteen tarballs were fetched from registry.npmjs.org
directly at pin time (no mirror dependence).

Previous pin — the 0.0.43 line (team/main @ 2b53057, 2026-12-17): NINETEEN
registry tarballs, sha1-verified against `npm view dist.shasum` per package
on registry.npmjs.org (the tgz provenance law). The first line vetted for
the 0.3.0-rc.2 base: 9b73234 moves every dsh-* range to `0.3.0-rc.2`
exactly (the bundle compatibility gate the 0.2.2-rc.5 era required, cut
again for the minor-version jump — the 0.0.40 line's rc.5-stopped ranges
made the aggregate silently skip on a 0.3.0-rc.2 runtime). The package set
RE-COMPOSED over the 0.0.40 line: eaad5d4 replaces the deploy package with
the connector framework (aishell-connectors), ddce980 folds the
huawei-cloud documentation pointer into aishell-huaweicloud and drops the
skills market, 07f4e9c adds the cross-workspace Recents block
(aishell-recents), 547d7fc replaces the browser login with an identity
provider (aishell-oidc), and the huaweicloud integration absorbed the
deploy surface (aishell-huaweicloud) with the kubernetes/mysql/redis/ssh
connector packages riding the framework. 7ef9621 (huaweicloud) reads every
ECS page; 908b278 (connectors) states the route's rule where a caller
reads it; 9d2aea4 drops the AK/SK surface. All nineteen tarballs were
fetched from registry.npmjs.org directly at pin time (no mirror
dependence). No MCP server package ships in the set (the 0.0.12 line
removed it — in-process cloud tools).

Previous pin — the 0.0.40 line (team/main @ d1f9311, 2026-11-30): FOURTEEN
registry tarballs, sha1-verified against `npm view dist.shasum` per package
on registry.npmjs.org (the tgz provenance law). One commit over 0.0.39:
44897a0 (credentials) opens the login page directly when the staging tab
is refused; d1f9311 is the bump itself. All fourteen tarballs were
fetched from registry.npmjs.org directly at pin time (no mirror
dependence). The MCP server pin stays 0.0.6 (npm latest formal
unchanged).

Previous pin — the 0.0.39 line (team/main @ aa6613b, 2026-11-24): FOURTEEN
registry tarballs, sha1-verified against `npm view dist.shasum` per package
on registry.npmjs.org (the tgz provenance law). Three commits over 0.0.38:
2a6a85a (brand) retitles the hero tagline to "Agent for shipping and
running on Huawei Cloud", 9c7fbc7 (deploy) exports the provider's
terraform examples, c7a0cac (credentials/e2b) gives the tool errors a
code the harness routes on; aa6613b is the bump itself. All fourteen
tarballs were fetched from registry.npmjs.org directly at pin time (no
mirror dependence). The MCP server pin stays 0.0.6 (npm latest formal
unchanged).

Previous pin — the 0.0.38 line (team/main @ b6a6ca5, 2026-11-20): FOURTEEN
registry tarballs, sha1-verified against `npm view dist.shasum` per package
on registry.npmjs.org (the tgz provenance law). This is the first line
vetted on the 0.2.2-rc.5 base: b9afe50 moves every dsh-* range to
`0.2.2-rc.5` exactly (the --replace form — older hosts dropped, not
continued), which the rc.4 base's new bundle compatibility gate requires
(a bundle whose peerDependencies range omits the running DSH version is
skipped whole by the profile loader; the 0.0.37 line's rc.3-stopped
ranges made the aggregate silently vanish on an rc.5 runtime, caught
red by the battery's sdk route assertion — agent-default-model stayed
on the official default). Two fixes ride the bump: 92d8b5d (llm) names a
refusal with a failure code the harness routes on (pairs with the rc.5
base's CONTENT_REFUSED machinery), c5ea460 (credentials) keeps reading
the permission mode past start-up. Published to npm at 2026-11-20
11:11 +0800; all fourteen tarballs fetched from registry.npmjs.org
directly at pin time. The MCP server pin stays 0.0.6 (npm latest formal
unchanged).

Previous pin — the 0.0.37 line (team/main @ 15f4f8d, 2026-11-19): FOURTEEN
registry tarballs, sha1-verified against `npm view dist.shasum` per package
on registry.npmjs.org (the tgz provenance law). New package:
aishell-dsh-huaweicloud-skills-market (c522b8c) browses and installs
Huawei Cloud skills from the Plugins page — the set grew from thirteen to
fourteen and both count gates moved with it. Two lines over 0.0.35:
c522b8c (skills market, the new package), 33a837e (deploy) scopes the
permission mode to one Session — the 0.0.36 bump (4b0e451) and the
render-check harness drop (c1eefa2) ride beneath them; 15f4f8d is the
0.0.37 bump itself. All fourteen tarballs were fetched from
registry.npmjs.org directly at pin time (no mirror dependence). The MCP
server pin stays 0.0.6 (npm latest formal unchanged).

Previous pin — the 0.0.35 line (team/main @ f0beb64, 2026-11-18): THIRTEEN
registry tarballs, sha1-verified against `npm view dist.shasum` per package
on registry.npmjs.org (the tgz provenance law). New package: aishell-dsh-audit
(97523b2) records non-conversational actions to an audit trail — the set grew
from twelve to thirteen and both count gates moved with it. Three lines over
0.0.34: bb8961c (brand) tells the model not to reconfigure AI Shell,
97523b2 (audit, the new package), 93df6bc (llm) serves the model catalog
without blocking a message; f0beb64 is the bump itself. All thirteen tarballs
were fetched from registry.npmjs.org directly at pin time (no mirror
dependence). The MCP server pin stays 0.0.6 (npm latest formal unchanged).

Previous pin — the 0.0.34 line (team/main @ 9a37869, 2026-11-17): ALL twelve
packages are registry tarballs, sha1-verified against `npm view dist.shasum`
per package on registry.npmjs.org (the tgz provenance law). One line over
0.0.33: e8aa583 (brand) reads the reply notice as a caption and leads it
with a sparkle, 9a37869 is the bump itself. All twelve tarballs were fetched
from registry.npmjs.org directly at pin time (no mirror dependence; the
mirror lagged on deploy@0.0.34 at pin time — pulled from the official
registry, sha1 verified against the source of record, same as the 0.0.31
llm case). The MCP server pin stays 0.0.6 (npm latest formal unchanged).

Previous pin — the 0.0.33 line (team/main @ 23e8e16, 2026-11-17): ALL twelve
packages are registry tarballs, sha1-verified against `npm view dist.shasum`
per package on registry.npmjs.org (the tgz provenance law). Three lines over
0.0.32: 06afb4e (brand) hides the home whale decoration, 572ec52 (brand)
trails every reply with an AI-generated notice, 33c54d4 (credentials-store)
makes the five-second status poll cheap and prompt-free; 23e8e16 is the bump
itself. All twelve tarballs were fetched from registry.npmjs.org directly at
pin time (no mirror dependence). The MCP server pin stays 0.0.6 (npm latest
formal unchanged).

Previous pin — the 0.0.32 line (team/main @ cd2c728, 2026-11-16): ALL twelve
packages are registry tarballs, sha1-verified against `npm view dist.shasum`
per package on registry.npmjs.org (the tgz provenance law). One line over
0.0.31: 5e8f806 (share) carries the surface head so an imported shared
conversation can be continued, cd2c728 is the bump itself. All twelve
tarballs were fetched from registry.npmjs.org directly at pin time (no
mirror dependence). The MCP server pin stays 0.0.6 (npm latest formal
unchanged).

Previous pin — the 0.0.31 line (team/main @ 120ab96, 2026-11-16): ALL twelve
packages are registry tarballs, sha1-verified against `npm view dist.shasum`
per package on registry.npmjs.org (the tgz provenance law). One line over
0.0.30, no functional plugin-set change: 2cb6829 points every package's
metadata at huaweidevtools/aishell-dsh-plugins, 94d60d7 teaches the
handbook plugin how sharing and importing work, 9021789 pins the deploy
OBS sub-resource whitelist, a0624fc hashes deploy configuration files
concurrently, 120ab96 is the bump itself. Registry note: npmmirror had
synced only 11 of 12 when the pin was cut — aishell-dsh-llm@0.0.31 was
pulled from registry.npmjs.org directly (the mirror is expected to
catch up; the sha1 is verified against the source of record).

Previous pin — the 0.0.30 line (team/main @ 1bcf456, 2026-11-16): ALL twelve
packages are local pnpm -r pack tarballs (check-packages 12/12), two lines
over 0.0.28: 0.0.29 puts an imported share session in its group and shows
the whole conversation (2eeb145), 0.0.30 shows the conversation and folds
only the work behind it (61b9f1b) — the share import UX fixes the owner
will hand-test. The 0.0.28 hop (workspace-menu import + post-open list
refresh) rides beneath them.

Previous pin — the 0.0.28 line (team/main @ 44ea06a, 2026-11-16): ALL twelve
packages are local pnpm -r pack tarballs from the plugins repo at 44ea06a
(check-packages 12/12), one line over 0.0.27: the 0.0.28 bump itself plus
the share-import from a workspace menu (60d6329) and the session-list
refresh after an imported session opens (53a9a48). The 0.0.25→0.0.27 hops
(0.0.26: display-backend and welcome-recovery work; 0.0.27: rc.3 re-pin)
carried no plugin-set composition change beyond version bumps.

Previous pin — the 0.0.25 line (team/main @ 86f5e6a, 2026-11-14): ALL eleven
packages are registry tarballs, sha1-verified against `npm view dist.shasum`
per package — the tgz provenance law is satisfied with no exceptions. Two
lines over 0.0.23: 0.0.24 (4387c69 deps aligned on DSH 0.2.2-rc.3; the
brand/huaweicloud-docs 0.0.24 publishes were missed upstream, later re-cut
at 0.0.25) and 0.0.25 (a2c022f credentials: keep the signed-in state
honest, stop a banner outliving its card).
Previous pin (0.0.23, npm-published 2026-11-13, all eleven packages
registry-verified per the tgz provenance law): Two new packages join the set, both
by the colleague: `aishell-dsh-deeplink` (sha1 424f39bd…) and
`aishell-dsh-share` (sha1 deff4c65…). Provenance note: the 0.0.23 line is
currently npm-first — at pack time team/main still sat at 0.0.21 (00c622b)
with NO source directory for either new package; the colleague packed
locally and published straight to the registry (0.0.22 at 09:00 UTC,
0.0.23 at 10:33 UTC — the 0.0.23 delta over 0.0.22 is a message-level
share: the Turn action-row share button whose package is cut at that
message's turn end; the deeplink package is version-bump-only over
0.0.22). The source landed on team/main later the same day (df1a665,
2026-11-13 evening — both package dirs present, versions matching), so
the line is now git-verifiable end to end; the npm-fallback lane in
release.sh check item 10 remains for future npm-first releases. The 0.0.22 line was audited first, superseded within 1.5h, never
shipped by the dist. What 0.0.22→0.0.23 changed in share: message-level
share (slot `conversation.chat.assistant-actions`, cut-for-message host
logic refusing message-not-found/turn-not-complete), `@deepseek-ai/dsh-llm`
and `@deepseek-ai/dsh-client-ui-chat` peer rows, schemastery 3.18.4 →
3.19.0. Decision recorded 2026-11-13 (owner): the deep-link VERIFY plugin
(huaweidevtools-aishell-deeplink-verify 0.0.1, the previous local-test pin)
is RETIRED from the product — the colleague's aishell-dsh-deeplink is the
sole `deepLinks` provider (Cordis double-provision throws at load; his
npm aishell-dsh-base aggregate already carries both new packages in
patchFrom + deps, so the swap is pin-only on this side). The verify plugin
package directory survives in the plugins repo as test tier.

Previous pin — the 0.0.21 line PLUS one local test package (2026-11-12):
the nine 0.0.21 tgz files (provenance of the 0.0.21 line in the paragraph
below), plus one ADDED local package not from the main branch:
huaweidevtools-aishell-deeplink-verify 0.0.1 (20476 bytes, sha256
d83622ac…e9666e) — the deep-link verification plugin built from the
aishell-dsh-plugins LOCAL working tree (packages/aishell-deeplink-verify,
uncommitted, test-tier 0.0.1). Role: the plugin half of the deep-link
contract (docs/deeplink.md in this repo) — deepLinks service + SSE route +
aishellDeepLinks claim registry + dev-gated demo claim. Shipped for VM
acceptance of the deep-link host delivery; RETIRED from the product pin by
the 0.0.23 line above (the official aishell-dsh-deeplink package became
the provider; double-provision made coexistence impossible). The
plugins-side tree added an @deepseek-ai/dsh-host-webserver devDep for this
package; the closure walk covers its external dependencies.

Current pin — the 0.0.21 line (yusheng-g/aishell-dsh-plugins main
@ 00c622b, 2026-11-10): two commits over the 0.0.20 line — 5aa633a
(credentials: clear a credential IAM refused instead of offering it
back — the auth tool discards the stored pair on a 401/403 before the
form opens, and deploy's credentials path matches) plus the 00c622b
version bump. Packed with pnpm build + pnpm -r pack; check-packages
9/9 (all 0.0.21).

Previous pin — the 0.0.20 line (yusheng-g/aishell-dsh-plugins main
@ bc4eefe, 2026-11-10): one bump over the 0.0.19 line - fe4e91b (refactor
deploy: drop the D2 renderer) plus the version bump. Packed with pnpm
pack; check-packages 9/9.

Previous pin - the 0.0.19 line (yusheng-g/aishell-dsh-plugins main
@ 3044238, 2026-11-09): version bumps 0.0.15 -> 0.0.19 across the set,
the ops-deploy package renamed to aishell-deploy (the old aishell-ops-
deploy directory is gone upstream; its mcp server companion ships
separately as mcp-huaweicloud-ops-deploy 0.0.4 unchanged), the dsh peer
enumeration extended to 0.2.2-rc.1 (146ab1b), and the deploy package
gained an intrinsic-size SVG fix (e26c825). Packed with pnpm pack
(workspace protocol rewrite; check-packages 9/9).

Previous pin - the 0.0.14 line (yusheng-g/aishell-dsh-plugins main
@ 3354738, 2026-11-03): the formal release of the identity-section
change. Two commits over the 3387613 0.0.13 line: PR #29
(feat(brand): introduce the model as AI Shell in the harness identity
slot, af42d98) adding the `aishell:identity` system-prompt section
(exports IDENTITY_SECTION_NAME / IDENTITY_PROMPT) plus a new declared
peer `@deepseek-ai/dsh-system-prompt` (manifest source
plugin-declared-peer, resolved from the official tree), and the 3354738
version bump. All eight tgzs are the npm-published 0.0.14 tarballs,
downloaded from the registry and sha1-verified against
`npm view dist.shasum` per package (the tgz provenance law: the npm
tarball is the authority, never a locally re-cut copy). New brand sha
256: 1b6a8d79353127134612b751142560cda20349fb74126c3498ab0efbafdfe397.
During verification the line briefly carried an intermediate brand-only
cut at af42d98 with the version field still 0.0.13 (same content, sha
aa88e383…); superseded by this formal line. Companion desktop change
(same task): preinstall writePromptRows — system-prompt row
(includeHarnessIdentity off, personaPrefix restated) for every guard
target, harness-dev-context disabled for the web-form profiles (web +
desktop) only; the acp/sdk/headless compositions never mount that row
id and the loader fails their boot if the patch names it.

Current pin — the 0.0.15 line (yusheng-g/aishell-dsh-plugins main
@ 817fa17, 2026-11-04, packed for the 0.0.2 re-cut): four commits over
the 3387613 line — the team-agreed identity copy v2 (75584cf), the
handbook plugin (962ee44, NEW ninth package: tells the LLM how AI Shell
behaves), and the permission-mode widening prompt (1d24702: ask before
widening, as Full access does). Gates on 817fa17: typecheck pass, 655
tests pass (50 files), lint clean, check-packages 9/9 (all 0.0.15).
Nine plugin tgzs re-cut with pnpm build before pack; the closure
regenerates at the next build via pin drift (the 8→9 package-set
change also grows the expected plugin count).

Current pin — the 0.0.13 line (yusheng-g/aishell-dsh-plugins main
@ 3387613, 2026-11-02, packed for the formal 0.0.1 release): three
commits over the 30a5b3a 0.0.12 line — two credentials fixes (0fda23c:
show the conversation that has the form, stop treating a refused popup
as an error; 38126c1: open the sign-in tab on about:blank, say when it
was refused) plus the 3387613 version bump. No package-structure change
over 0.0.12: still eight plugin tgzs, no MCP server (deploy/e2b split
carried over). Gates on 3387613: pnpm run fetch-examples FIRST, then
typecheck pass, tests pass, lint clean, check-packages 8/8 (all 0.0.13).
Eight plugin tgzs re-cut with the full pack discipline (pnpm build before
pack). Payload regeneration triggers automatically: pin drift gate (the
in/ hashes no longer match the 0.0.12 manifest).

Current pin — the 0.0.12 line (yusheng-g/aishell-dsh-plugins main
@ 30a5b3a, 2026-11-02, packed for the formal 0.0.1 release): eleven
commits over the ad5487b line — the credential rework (sign in to
Huawei Cloud in a browser, one card with two states, a probe that is
not a login, a security review card), cloud tools running in-process
(the MCP server is GONE from the plugin set — no separate spawned
server, deploy runs the tools directly), the e2b sandbox-deploy plugin
(ops-deploy split into aishell-deploy + aishell-e2b), and the IdP
dual-half plugin's UX iteration landing via the merge. Gates on
30a5b3a: pnpm run fetch-examples FIRST (terraform-examples.zip is
fetched, not committed — a fresh clone fails build/deploy-bridge tests
without it), then typecheck pass, 625 tests pass (47 files), lint
clean, check-packages 8/8 (all 0.0.12). Eight plugin tgzs re-cut with
the full pack discipline (pnpm build before pack — the 0.0.7 stale-lib
lesson). The dist side adapts in the same commit: verify.sh's
plugin-count assertion moves 7 → 8 and the MCP-server entry assertion
is deleted; check item 10's name map trades ops-deploy for
deploy/e2b.

Current pin — the 0.0.7 line RE-CUT (team/main @ ad5487b, 2026-10-26, mac side): the
first 0.0.7 cut shipped STALE BUILD OUTPUT — `pnpm pack` ran without a preceding
`pnpm build`, so the llm tgz's compiled `lib/index.js` still carried the pre-migration
endpoint `api.aishell.openbuildlab.com` (404 since the gateway moved) while its src and
version said 0.0.7 — the compiled artifact silently swallows the 404 and returns an empty
model list (the alpha.40 field report: v40 installed, model catalog empty). The re-cut
runs the full pack discipline: `pnpm build` (tsdown + tsc -b + aggregate) FIRST, gates on
ad5487b re-verified (typecheck pass, 349 tests pass, check-packages 7/7), then
`pnpm -r --filter "./packages/*" pack`. All seven plugin tgzs CHANGED content over the
bad cut (llm carries `openai.aishell.openbuildlab.com` in lib/index.js:1661 — verified in
the unpacked tarball); the server tgz stays 0.0.6 (untouched, sha 922de575…). Same
commit, same version table — payload regeneration triggers on the pin drift gate (the
in/ hashes no longer match the bad cut's manifest).

Current pin — the 0.0.7 line (team/main @ ad5487b, 2026-10-23, re-pinned from the Linux
side during the changelog-gate task's chain check): two commits over the 3330ce3 0.0.6 line —
6e582f5 (llm,base: gateway and feedback endpoints point at their published hosts) and
3a30ed6 (errors: every host-side message in English) plus the ad5487b version bump.
Gates on ad5487b: typecheck pass, 349 tests pass, check-packages 7/7 (all 0.0.7).
Seven plugin tgzs re-cut at 0.0.7 (`pnpm -r --filter "./packages/*" pack`); the server
tgz re-cut at 0.0.6 (`npm pack @huaweidevtools/mcp-huaweicloud-ops-deploy@0.0.6
--ignore-scripts`, npm latest formal; keyring closure entry confirmed ^2.1.0).

Current pin — the 0.0.6 line (yusheng-g/aishell-dsh-plugins main
@ 3330ce3, 2026-10-20, packed for the 0.0.1-alpha.34 re-cut): three
commits over the 2705018 line — 39aac27 (brand: the example-prompt cards
reworked into a carousel), e86022b (llm/ops-deploy: credential errors
describe the condition, not our plumbing), and 3330ce3 (the version bump
to 0.0.6). The server pin stays 0.0.5 (unchanged from the 2705018 line —
npm's latest formal release; no new formal release since). Gates on
3330ce3: typecheck pass, 349 tests pass (up from 330), lint 0 errors,
check-packages 7/7 (all 0.0.6). Seven plugin tgzs re-cut at 0.0.6;
version table below updated. Payload regeneration will trigger
automatically: pin drift gate (manifest records 0.0.5 hashes, in/ now
carries 0.0.6).

Current pin — the 0.0.5 line (yusheng-g/aishell-dsh-plugins main
@ 2705018, 2026-10-20, packed for the 0.0.1-alpha.32 taskbar-icon
release): two commits over the ff59dc0 line — 8c86b22 (brand: example
prompts / SuggestionCards on the New-Session page) and 2e83a57
(telemetry: session feedback sent to the AI Shell collector), plus the
version bump to 0.0.5 (e2400e3) and PR #28's server pin 0.0.4 → 0.0.5
(merge 2705018; dependency-identical release, verified against the
registry — same seven deps at the same ranges; the plugin spawns the
server over stdio and never selects the HTTP transport mode). Gates on
2705018: typecheck pass, 330 tests pass, lint 0 errors, check-packages
7/7 (all 0.0.5). All seven plugin tgzs and the server tgz re-cut at
0.0.5; version table below updated. Payload regeneration triggered
automatically: pin drift gate (manifest recorded 0.0.4 hashes, in/ now
carries 0.0.5).

Current pin — the merged 0.0.4 line (yusheng-g/aishell-dsh-plugins main
@ ff59dc0, 2026-10-19, packed for the 0.0.1-alpha.31 dual-arch re-cut):
one merge over the f955e63 line — ff59dc0 (merge PR #27, the dsh peer
enumeration: every @deepseek-ai/dsh-* declaration that carried
'>=0.2.0-0 <0.3.0-0' becomes '0.2.0-rc.1 || 0.2.1-rc.1 || 0.2.1-rc.2 ||
0.2.1'; 32 entries across the six packages plus README compatibility
sections). Version table unchanged (all 0.0.4, server 0.0.4);
same-version re-cut — all seven plugin tgzs changed content (manifest
peer/dev declarations + lockfile), driven by the enumeration flip.
Runtime behavior unchanged (preinstall resolves official-tree peers to
'*' either way; the declarations now match what the artifact actually
runs on). Gates on ff59dc0: typecheck pass, 313 tests pass, lint clean.
Previous line for reference (f955e63, packed for the 0.0.1-alpha.29
arm64 release):
three commits over the 8ca2ce9 line — 09ca376 (require the Linux keyring
store, harden the status mirror, and stop the brand DOM leak), 80120e1
(own the chips' style sheet on the plugin fiber), f955e63 (reap a
connection that lands after dispose in ops-deploy). Version table
unchanged (all 0.0.4, server 0.0.4); same-version re-cut — five tgzs
changed content (brand DOM-leak fix + chip style-sheet ownership;
client-credentials status mirror; credentials-store keyring bumped
@napi-rs/keyring ^2.0.0 → ^2.1.1; ops-deploy supervisor connection
reap; base aggregate dependency-key ordering only), huaweicloud-docs and
llm IDENTICAL (the §6 in/out cmp rule applies). Gates on f955e63:
typecheck pass, 313 tests pass (295 + 18 new: brand-installs 7,
chip-styles 4, status-mirror 3, favicon-shadow, supervisor, keyring
failover growth), lint 0 errors (45 warnings). Owner decision 2026-10-19:
plugins main remains the payload authority.

Current pin — the merged 0.0.4 line (yusheng-g/aishell-dsh-plugins main
@ 8ca2ce9, 2026-10-18, packed for the 0.0.1-alpha.28 arm64 release):
one commit over the 1318430 line — PR #26, the credentials reconcile
fix (stored flag and hint reconcile independently; src/reconcile.ts +
258-line spec; the wzs branch's content landed on main via this PR,
and the wzs test-cut pin below is thereby superseded). Owner decision
2026-10-18: plugins main is the payload authority from here on. Version
table unchanged (all 0.0.4, server 0.0.4); only
huaweidevtools-aishell-dsh-client-credentials-0.0.4.tgz re-cut — same
filename, different content (the §6 in/out cmp rule applies). Gates on
8ca2ce9: typecheck pass, 295 tests pass (288 + 7 reconcile), lint 0
errors. Note: x64's 0.0.1-alpha.27 shipped the 1318430 line (no
reconcile) — alpha.28 is the first release carrying it; x64 follow-up
expected.

Current pin — the merged 0.0.4 line (Web-Ton/aishell-dsh-plugins @
1318430, team/main state 2026-10-18, PR #25 merged, packed for the
0.0.1-alpha.26 release): the chip-opened credential form. The Settings →
AI Shell section is deleted; both credential chips (composer + hero)
open the credential form directly; the form gains a clear button; the
Models-page dot title and the ops-deploy blocked-call error copy point
at the chip, bilingual (the zh-only hardcoded strings gained en). PR
#25 merged 94ba12c unchanged (merge commit 1318430 is the only commit
over it), so this pin's tarballs are byte-equivalent to the 0.0.1-alpha.25
test cut: same-version re-cut (all 0.0.4, server 0.0.4, no bumps) with
credentials/llm/ops-deploy changed over the 365a99c line (functional),
base dependency-key ordering only (cordis.patch.yml byte-identical),
brand/credentials-store/huaweicloud-docs IDENTICAL — repacked from
merged main and hash-compared per file. Gates on 94ba12c (= team/main
content): typecheck pass, 287 tests (280 + 7 new visibility specs), lint
0 errors (45 warnings). The pre-merge 0.0.1-alpha.25 test cut shipped
this same content to the version directory only (latest untouched);
alpha.26 is its formal release.

Superseded test cut (NOT the OBS pin-of-record; verification build for
the owner's manual check, alpha.25, version dir only) — plugins repo
branch `feat/chip-opened-credential-form` tip (Web-Ton/
aishell-dsh-plugins @ 94ba12c, 2026-10-17, packed for the 0.0.1-alpha.25
test cut, uploaded to the version directory only: latest untouched, no
feed sweep, per owner instruction): three commits over the 365a99c line
— PR #23's chip-copy shortening (1012738 + merge eb18e9a) plus 94ba12c
itself (amended once the same evening to add the
request-takes-over-the-manual-form fix: a Host request landing on the
manual form's session republishes a request-owned interaction instead
of flipping a local flag the renderer never sees). The first alpha.25
cut (190d5c2, pre-amend, sha ba881988…) was uploaded and then
overwritten in place by the amended cut — same version dir, so the OBS
channel never carried both. Superseded by the merged-main 1318430 pin
above (byte-equivalent content, formal release channel).

Test-cut pin (NOT the OBS pin-of-record; verification build for wzs PR #22)
— plugins repo wzs branch tip (yusheng-g/aishell-dsh-plugins @ ff62a65,
2026-10-17, packed for the 0.0.1-alpha.22 test cut): one commit over the
365a99c line — PR #22, the credentials reconcile fix (stored flag and hint
reconcile independently; new src/reconcile.ts + client credential-status
module; 258-line spec). Version table unchanged (all 0.0.4, server 0.0.4);
only huaweidevtools-aishell-dsh-client-credentials-0.0.4.tgz re-cut — same
filename, different content (the §6 in/out cmp rule applies). Gates on
ff62a65: typecheck pass, 288 tests pass (280 + 8 new reconcile specs),
lint 0 errors (75 warnings). The wzs branch rides ahead of plugins main on
purpose (owner decision: ship a verification package first, merge after) —
when PR #22 merges to main, the merged-main pin supersedes this cut.

Current pin — the 0.0.4 line (Web-Ton/aishell-dsh-plugins @ 365a99c,
team/main state 2026-10-17, packed for the D17 close-quits release): all seven
plugin packages moved together to 0.0.4 (the bump commit 3c90cd4 riding PR #20
+ #21). Over the 0.0.3 pin: PR #20 removed the version badge beside the
sidebar brand name (brand shadow change), PR #21 landed the settings modal on
the AI Shell section (credentials), and the owner's follow-up 7539298 (already
in the previous pin's line but now first shipped) reads the gateway's model
name, defaults the agent model to the reserved `trial` alias, and unifies the
provider display name. Gates on 365a99c: typecheck pass, 280 tests pass (280 +
new settings specs), lint 0 errors (75 warnings). The server pin stays 0.0.4
(unchanged).

Superseded pin — plugins repo main after PR #19 merged, plus the owner's
follow-up (Web-Ton/aishell-dsh-plugins @ 7539298, team/main state
2026-10-15 21:50, packed for the clean alpha.12 rebuild that supersedes
the two pre-merge OBS-uploaded test cuts): still the 0.0.3 line, version
table and server pin (0.0.4) unchanged. Two changes over the 4c2668a
test cut: adb8abb merged PR #19 itself (the row status dot, unchanged
from the force-updated head), and 7539298 (owner, post-merge same
evening) landed three llm-surface changes following what the gateway now
publishes — listModels/resolveModel prefer the wire `name` field with
id fallback (`name: m.name ?? m.id`, matching the official adapters),
the agent-default-model override moves from the literal `glm-5.3-flash`
catalog entry to the reserved `trial` alias (the synchronous Config
getter cannot enumerate the dynamic catalog; a real id coupled every
fresh session to one gateway entry — the day it drops, first messages
fail with AISHELL.1004), and the provider display name unifies in
provider-name. Gates on 7539298: typecheck pass, 276 tests pass (274 +
2 new gateway specs), lint 0 errors (76 warnings). Tarball delta vs the
4c2668a cut, all explained: llm CHANGED (adapter/types/listModels name
mapping — verified in the unpacked bundle), base CHANGED (aggregate.yml
+ cordis.patch.yml carry the trial default; content verified), the
other five IDENTICAL. This is the OBS channel's alpha.12
commit-of-record: the two earlier cuts (966e430, 4c2668a, pre-merge
branch states) are superseded.

Current pin (superseded by the merged-main 7539298 rebuild above, was
the second OBS alpha.12 upload) — plugins repo PR #19 head, second cut
(Web-Ton/
aishell-dsh-plugins @ 4c2668a, `feat/models-row-status-dot` force-updated
on main 45d400e, branch state 2026-10-15, packed for the alpha.12 rebuild
that supersedes the same version's first OBS-uploaded cut): still the 0.0.3
line, version table and server pin (0.0.4) unchanged. The second cut is
the PR's own review hardening of the shadow — three fixes over 966e430,
all in provider-row-shadow: the Edit-button hide is now a marker-keyed
`display: none !important` CSS rule (the button's own class declares
`display: inline-flex`, which beat both the UA sheet's `[hidden]` and any
non-important author rule — the first cut's `hidden` attribute left the
button visible); the sweep climbs the whole ancestor chain of a mutated
node (a rebuilt header button sits several levels below the row) and
checks the sweep root itself; every matching Edit button is marked, not
just the first (a re-render leaving a second copy gets both). Gates on
4c2668a: typecheck pass, 274 tests pass (272 + 2 amended specs), lint 0
errors (76 warnings). Tarball delta vs the first cut, all explained: llm
CHANGED (client.js + provider-row-shadow.d.ts only), base CHANGED
(aggregate dependency-key ordering again, content verified equal), the
other five IDENTICAL. Superseded by the merged-main rebuild above.

Current pin (superseded by the 4c2668a rebuild above, was the first
alpha.12 OBS upload) — plugins repo PR #19 head (Web-Ton/
aishell-dsh-plugins @ 966e430, `feat/models-row-status-dot` on main
45d400e, branch state 2026-10-15, packed for the alpha.12 test cut):
still the 0.0.3 release
line — no version bump in the PR, so the version table below is unchanged
and the server pin stays 0.0.4. The only functional change over the
alpha.11 pin (45d400e) is in aishell-llm's client surface: the Models-page
Edit card is gone, replaced by a status dot on the provider row
(provider-row-shadow: green when AK/SK are stored, warn otherwise, Edit
button hidden — the row is read-only for this family). Packed-to-the-
commit gates on 966e430: typecheck pass, 272 tests pass (269 + the
shadow's 3 new specs), lint 0 errors (76 warnings, down from main's 89 —
the deleted card code carried more). Tarball delta vs the alpha.11 pin,
all explained: llm CHANGED (shadow in, card out — verified by grep both
ways in the unpacked tgz), base CHANGED (aggregate dependency-key
ordering only, content verified equal — same phenomenon as the alpha.11
rebuild), the other five IDENTICAL. This is a pre-merge test cut by
explicit decision (user, 2026-10-15): the PR still needs testing and may
be amended in review — if it is, the amended pin supersedes this one and
the OBS channel should carry the merged result, not this branch state.

Current pin (superseded by the PR #19 test cut above, still the OBS
channel's alpha.11 commit-of-record) — plugins repo main after PR #18
merged (Web-Ton/
aishell-dsh-plugins @ 45d400e, team/main state 2026-10-15, packed for the
alpha.11 rebuild that supersedes the same version's first cut): the 0.0.3
release line — all seven packages move together, but the only code change
over the 0.0.2 pin is the brand plugin's three runtime shadows
(favicon-shadow, running-mark-shadow, running-text-shadow in
aishell-brand): the web-surface DeepSeek residues reported by the user on
2026-10-15 — the whale tab icon, the running-status whale tail, and the
"深度求索中 / Deep diving" copy, all baked into the digest-protected dsh
tree with no slot to occupy. Pack-to-the-commit law unchanged: pnpm build
emits the bundles and client d.ts files, scripts/aggregate.mjs regenerates
the bundle patch, pnpm pack produces the tarballs; the same commands were
run on 45d400e (typecheck pass, 269 tests pass, lint 0 errors). The
ops-deploy tarball changed over the first alpha.11 cut: owner's b186447
aligned the plugin's server dependency declaration 0.0.1 → 0.0.4 to match
the payload's server pin (the closure walk had already been resolving
0.0.4 — the declaration was the straggler, not the artifact). The base
tarball's byte diff is dependency-key ordering only (aggregate output
order); content verified equal. The server stays at 0.0.4; the PR #17
devDependency (`@modelcontextprotocol/node` 2.0.0) rides along.

First alpha.11 cut (superseded within the day, never referenced by a
latest pointer): `fix/brand-deepseek-residue` rebased onto main after PR
#17 (@ accf641, PR #18 open at packing time) — same 0.0.3 line before the
merge and the server-declaration alignment. Rebuilt from merged main
because the OBS channel should carry the commit-of-record, not a branch
state a PR later amended.

Previous pin — the 0.0.2 line (Web-Ton/aishell-dsh-plugins @ c681014,
`fix/hero-workspace-picker-shadow` rebased onto team/main cb525e7, branch
state 2026-10-15, shipped as dist release 0.0.1-alpha.10): the credentials
hero chip moved off `conversation.hero.workspace` into
`conversation.input.dock` (restores the official WorkspacePicker), llm image
input + gateway model-not-found code + config-edit-without-restart,
ops-deploy realigned to the workspace version. The same 0.0.2 line was first
pinned from plain team/main cb525e7 (wangzhaosen, dist commit d269e6c6)
without the hero fix — that pin superseded it with the fix included. The
0.0.2 bump's three LLM fixes over 0.0.1: the gateway's model-not-found
recognized by its published code (b5dee0e), config edits reach the adapter
without a restart (2e49b71), image input carried while an unconfigured route
stops being misreported (3e6cbad).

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
| @huaweidevtools/aishell-dsh-base | 0.0.43 | huaweidevtools-aishell-dsh-base-0.0.43.tgz |
| @huaweidevtools/aishell-dsh-brand | 0.0.43 | huaweidevtools-aishell-dsh-brand-0.0.43.tgz |
| @huaweidevtools/aishell-dsh-client-credentials | 0.0.43 | huaweidevtools-aishell-dsh-client-credentials-0.0.43.tgz |
| @huaweidevtools/aishell-dsh-connectors | 0.0.43 | huaweidevtools-aishell-dsh-connectors-0.0.43.tgz |
| @huaweidevtools/aishell-dsh-credentials-store | 0.0.43 | huaweidevtools-aishell-dsh-credentials-store-0.0.43.tgz |
| @huaweidevtools/aishell-dsh-deeplink | 0.0.43 | huaweidevtools-aishell-dsh-deeplink-0.0.43.tgz |
| @huaweidevtools/aishell-dsh-e2b | 0.0.43 | huaweidevtools-aishell-dsh-e2b-0.0.43.tgz |
| @huaweidevtools/aishell-dsh-handbook | 0.0.43 | huaweidevtools-aishell-dsh-handbook-0.0.43.tgz |
| @huaweidevtools/aishell-dsh-huaweicloud | 0.0.43 | huaweidevtools-aishell-dsh-huaweicloud-0.0.43.tgz |
| @huaweidevtools/aishell-dsh-kubernetes | 0.0.43 | huaweidevtools-aishell-dsh-kubernetes-0.0.43.tgz |
| @huaweidevtools/aishell-dsh-llm | 0.0.43 | huaweidevtools-aishell-dsh-llm-0.0.43.tgz |
| @huaweidevtools/aishell-dsh-mysql | 0.0.43 | huaweidevtools-aishell-dsh-mysql-0.0.43.tgz |
| @huaweidevtools/aishell-dsh-oidc | 0.0.43 | huaweidevtools-aishell-dsh-oidc-0.0.43.tgz |
| @huaweidevtools/aishell-dsh-qr | 0.0.43 | huaweidevtools-aishell-dsh-qr-0.0.43.tgz |
| @huaweidevtools/aishell-dsh-recents | 0.0.43 | huaweidevtools-aishell-dsh-recents-0.0.43.tgz |
| @huaweidevtools/aishell-dsh-redis | 0.0.43 | huaweidevtools-aishell-dsh-redis-0.0.43.tgz |
| @huaweidevtools/aishell-dsh-share | 0.0.43 | huaweidevtools-aishell-dsh-share-0.0.43.tgz |
| @huaweidevtools/aishell-dsh-ssh | 0.0.43 | huaweidevtools-aishell-dsh-ssh-0.0.43.tgz |
| @huaweidevtools/aishell-dsh-audit | 0.0.43 | huaweidevtools-aishell-dsh-audit-0.0.43.tgz |

Refresh procedure: copy `aishell-dsh-plugins/packed/aishell/<scope>-*.tgz` over this
directory and update the table above. The server tgz comes from
`npm pack @huaweidevtools/mcp-huaweicloud-ops-deploy@<version> --ignore-scripts`
(the server repo owns its production; this repo pins the copy).
