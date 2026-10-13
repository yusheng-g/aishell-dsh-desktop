# D-set manifest — official-source deviations of the aishell distribution

Base tag: `dsh-v0.2.1-alpha.1` (5badb15009ae1756c3afe0ae0cef1faafc290ccc)
Base repo: deepseek-ai/deepseek-harness (mirrored via Web-Ton/deepseek-harness)

**D = 8** — five single-point patches (D1–D5), each independently rebasable and
independently deletable when the official base absorbs the capability, plus three
later entries: D6, a permanent Windows branding patch that is never deleted (the
brand is the distribution, not a feature the upstream will absorb); D7, the
Linux plugin internalization (alpha.5: the internalize-aishell-plugins task
`.trellis/tasks/10-12-internalize-aishell-plugins/` repealed the plan's
equal-footing rule §2.2 "用户选择权" — the preinstalled set is the product, so
its scope is hidden from management surfaces and its write paths refused); and
D8, runtime identity isolation (alpha.6: `app.setName('AI Shell')` + `aishell://`
so the AI Shell and official DSH desktops coexist on one machine — the lock key
and URL-handler scheme are the distribution's coexistence identity, never absorbed).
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

Audit check (AC9): after `apply.sh`, `git -C <worktree> diff --stat` must equal the
table's file set — nothing more, nothing less. On Linux (the seven-patch set) that is
32 files total vs the tag: D1–D5's 24, D6's 6, and D7's two
(`packages/boot/plugin-manager/src/index.ts` and
`packages/client/ui-plugin-manager/src/client/PluginManagerPage.tsx`). On Windows the
same count applies via windows-brand.patch in place of the Linux packaging chain where
the chains differ.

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
mechanism — the same shape as D6's extraResources retirement.)
