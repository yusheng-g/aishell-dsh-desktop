# D-set manifest — official-source deviations of the aishell distribution

Base tag: `dsh-v0.2.1-alpha.1` (5badb15009ae1756c3afe0ae0cef1faafc290ccc)
Base repo: deepseek-ai/deepseek-harness (mirrored via Web-Ton/deepseek-harness)

**D = 10** — five single-point patches (D1–D5), each independently rebasable and
independently deletable when the official base absorbs the capability, plus five
later entries: D6, a permanent Windows branding patch that is never deleted (the
brand is the distribution, not a feature the upstream will absorb); D7, the
plugin internalization (alpha.5: the internalize-aishell-plugins task
`.trellis/tasks/10-12-internalize-aishell-plugins/` repealed the plan's
equal-footing rule §2.2 "用户选择权" — the preinstalled set is the product, so
its scope is hidden from management surfaces and its write paths refused); D8,
runtime identity isolation (alpha.6: `app.setName('AI Shell')` + `aishell://`
so the AI Shell and official DSH desktops coexist on one machine — the lock key
and URL-handler scheme are the distribution's coexistence identity, never absorbed);
D9, the pnpm JS-entry fix for native pnpm binaries (permanent: Windows
pnpm.cmd sets `npm_execpath` to `pnpm.exe`, and on Linux `@pnpm/exe` ships an
ELF binary as the entry — node's ESM loader can load neither; `runPnpm`
substitutes `bin/pnpm.mjs` in both cases, per-platform path lookup; the
upstream's CI runs under Wine where the behavior may differ, so the Windows
half is unlikely to be absorbed);
and D10, Linux native menu i18n (Electron's role-menu defaults are Chromium's
built-in English on Linux regardless of the OS locale or the in-app language
switch — macOS gets them localized by AppKit and Windows shows no native
menubar, so only Linux needs explicit labels; also repairs the test harness
gap D8 left: `app.setName` missing from the mocked app).
The count is honest, not a
quota: the plan's original D≈4 table omitted the preinstall entry point; the source-level
seam was chosen over artifact-level `lib/main.js` injection because a minified bundle has
no stable anchor to rebind across base bumps (full rationale: A1 design.md §3
(task `.trellis/tasks/10-09-a1-builder-prototype/design.md`) and `docs/a1-builder-design.md` §1.2).

| # | Patch | Files touched | Change |
|---|---|---|---|
| D1 | `linux-support.patch` | 21 files (packaging chain) | Linux platform support: runtime platform gates, electron-builder targets, platform types |
| D2 | `home-dir.patch` | `packages/util/home-paths/src/index.ts` | `DSH_HOME_DIR_NAME` `'.dsh'` → `'.aishell'` (user data isolation) |
| D3 | `welcome.patch` | `apps/desktop/src/welcome-api.ts` | `needsWelcome` hardcoded `false` (auth comes from the preinstalled plugin set) |
| D4 | `telemetry.patch` | `apps/desktop/src/main.ts` | `process.env.DSH_TELEMETRY_DISABLED = '1'` at `main()` start, before any Host spawn |
| D5 | `preinstall-entry.patch` | `apps/desktop/src/project-manager.ts` | `applyRelease()` lock calls `preinstallAishellPayload()` between `createPluginProfile` and `removeLinkProjections`; no-op without the extraResources marker; dynamic import uses `pathToFileURL` for Windows ESM compatibility |
| D6 | `windows-brand.patch` | 6 files (`installer/strings.nsh`, `installer/extract-report.h`, `src/locale.ts`, `renderer/assets/welcome-brand.svg`, `scripts/electron-builder-config.mjs`, `scripts/smoke-packaged-runtime.ts`) | Windows brand + NSIS payload extraResources injection point + smoke exe name fix; **permanent** (the brand is the distribution — not a feature the upstream will absorb) |
| D7 | `internalize-plugins.patch` | 2 files (plugin-manager Host + client page) | AI Shell plugin scope internalized: hidden from the Plugins page's Installed list (scope filter beside BUILTIN_PROFILE_BUNDLES) and Host write refusals (management-required) for enable/disable/uninstall |
| D8 | `identity-isolation.patch` | `apps/desktop/src/main.ts` | Runtime identity isolation from the official DSH desktop: `app.setName('AI Shell')` before `claimDesktopSingleInstance` (single-instance lock keys on `app.name`, which defaults to the shared `package.json` "name" `@deepseek-ai/dsh-desktop` — without this the app that starts second silently quits); `setAsDefaultProtocolClient('aishell')` + `aishell://open` handler (own Windows URL-handler registry entry vs shared `dsh://`); **permanent** (coexistence identity is the distribution's, not a feature the upstream will absorb) |
| D9 | `windows-pnpm-js-entry.patch` | `apps/desktop/scripts/package-target.ts` | Windows + Linux: `runPnpm` substitutes `bin/pnpm.mjs` when `npm_execpath` points at a native pnpm binary — `.exe` on Windows (pnpm.cmd sets it to the @pnpm/exe native binary, which node's ESM loader cannot load — `ERR_UNKNOWN_FILE_EXTENSION`; pnpm re-sets the env in its child, so the builder's own `npm_execpath` override is overwritten before `runPnpm` reads it), ELF on Linux (`SyntaxError: Invalid or unexpected token` when node imports the @pnpm/exe ELF as ESM; the substitution resolves the JS entry from the global install's `lib/node_modules/pnpm/bin/pnpm.mjs`); **permanent** (upstream CI runs under Wine where the behavior may differ) |
| D10 | `linux-menu-i18n.patch` | `apps/desktop/src/main.ts` + `apps/desktop/tests/main-startup.spec.ts` | Linux native menu i18n: explicit dictionary labels for the menubar Edit menu parent+children (roles kept, accelerators native), the 应用 menu's Quit entry, and the webContents context menus (the role→label substitution gate widens from win32 to non-darwin); the spec hunk adds two Linux-localization tests and repairs the `app.setName` harness gap D8 left (without it every main-startup import throws) |

Audit check (AC9): after `apply.sh`, `git -C <worktree> diff --stat` must equal the
table's file set — nothing more, nothing less. The patch list is one list for both
platforms (D7 is platform-independent product logic; the packaging patches
linux-support and windows-brand both apply on either chain's worktree). Verified:
31 files changed, 317 insertions(+), 133 deletions(-) — D1–D5's 21 (packaging
chain + platform types) + D2/D3/D4/D5's source files + D6's 6 + D7's two
(`packages/boot/plugin-manager/src/index.ts` and
`packages/client/ui-plugin-manager/src/client/PluginManagerPage.tsx`) + D8's
`apps/desktop/src/main.ts` + D10's
`apps/desktop/tests/main-startup.spec.ts` (the first D-patch touching the test
suite; 58 insertions, 0 deletions). apply.sh aborts loud on a pristine-tag worktree if any
patch's forward-check fails (the silent-skip that lost D7 from the Windows list
and D6's locale hunk in alpha.2 is closed by that guard plus `.gitattributes`
pinning `*.patch`/`apply.sh` to LF).

Deletion path (A4 direction): each of D1–D5 dies alone the day the official base provides
its capability (Linux support → D1; a real ambient-env injection mechanism → D4 could
move to the installer; an official preinstall hook → D5). D6 is different — it is a
permanent branding patch: the strings, locale, welcome wordmark, and smoke exe name are
the distribution's identity, and the extraResources payload seam retires only when an
official preinstall hook lands (then D6 loses its extraResources hunk but keeps the
brand hunks). D7 dies the day the official base offers an ambient hidden/internal
bundle class. D8 is permanent for the same reason as D6: the single-instance
lock key and the URL-handler scheme are the distribution's coexistence identity —
two DSH-based apps on one machine must not share them, and the upstream has no
reason to absorb an AI-Shell-specific identity. (If the upstream ever ships its
own per-build identity override, D8 retires in favor of configuring that
mechanism — the same shape as D6's extraResources retirement.) D9 is permanent:
the native-pnpm → pnpm.mjs substitution covers Windows (.exe) and Linux (ELF,
found building linux-arm64 on openEuler: the @pnpm/exe entry fails with
`SyntaxError: Invalid or unexpected token`) and the upstream's CI runs under
Wine where `npm_execpath` behavior may differ, so the fix is unlikely
to be absorbed upstream. (If pnpm ever ships a JS-first entry on both platforms,
or the upstream switches to invoking pnpm via `pnpm.mjs` directly, D9 retires.) D10
dies the day the upstream localizes Electron role-menu labels on Linux (or
replaces the native menubar with a cross-platform widget that reads its own
dictionaries); the harness `setName` hunk retires with D8, whose gap it repairs.
