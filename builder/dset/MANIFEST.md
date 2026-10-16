# D-set manifest — official-source deviations of the aishell distribution

Base tag: `dsh-v0.2.1-alpha.1` (5badb15009ae1756c3afe0ae0cef1faafc290ccc)
Base repo: deepseek-ai/deepseek-harness (mirrored via Web-Ton/deepseek-harness)

**D = 15** — five single-point patches (D1–D5), each independently rebasable and
independently deletable when the official base absorbs the capability, plus seven
later entries: D6, a permanent Windows branding patch that is never deleted (the
brand is the distribution, not a feature the upstream will absorb); D7, the
plugin internalization (alpha.5: the internalize-aishell-plugins task repealed the plan's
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
D10, Linux native menu i18n (Electron's role-menu defaults are Chromium's
built-in English on Linux regardless of the OS locale or the in-app language
switch — macOS gets them localized by AppKit and Windows shows no native
menubar, so only Linux needs explicit labels; also repairs the test harness
gap D8 left: `app.setName` missing from the mocked app; slimmed when D11
retired the native menubar: the labeled-menubar hunks went with it, the
context-menu gate, the Quit-label widening, and the harness repair stay);
and D11, Linux self-drawn chrome (the native titlebar and menubar keep
system colors when the in-app appearance switches — the Windows-proven
mechanism rides on Linux too: `titleBarStyle: 'hidden'` + overlay via the
new `SELF_DRAWN_CHROME` gate, the in-page caption menus through the
`windowsMenu`/`windowsAppearance` IPC, palette measured by the renderer probe;
the native menubar retires, so D10's menubar hunks went with it);
and D12, the Windows aishell command (removes the upstream "Manage dsh Command…"
menu item from Windows — the cliCommandMenu gate narrows from `darwin || SELF_DRAWN_CHROME`
to `darwin` only, since Windows now auto-installs the command via NSIS instead
of asking the user to manage it; renames `prepare-cli`'s Windows output from
`dsh.cmd` to `aishell.cmd`; wires the NSIS `customInstall`/`customUnInstall`
macros that prepend the command directory to `HKCU\Environment\Path` and clean
it on uninstall — the same auto-install model Linux's `install.sh` uses, so
Windows users get `aishell` on their PATH with no manual step);
and D13, the mandatory-policy off-switch (A3, 2026-10-15: the official chain
requires a mandatory-update policy origin in every build — our A1-era dotenv
satisfied it with the team's then-live `t-web` OBS bucket, which was deleted
the same week; every shipped alpha consequently baked a dead origin that the
runtime probes on every launch, a silent supply-chain surface since OBS bucket
names are claimable. D13 adds `DSH_DESKTOP_MANDATORY_UPDATE_DISABLED=1`:
`resolveDesktopPolicyEnvironment` returns `undefined`, electron-builder omits
`dshMandatoryUpdatePolicy` from the packaged manifest entirely — the runtime's
own "key absent ⇒ policy disabled" path — and the dotenv loader's shared-setting
whitelist accepts the new key, without which the .env line would be silently
dropped at packaging);
and D14, the first-party update menu (A3, 2026-10-16, user-decision revision:
the official "Check for Updates…" menu item drove the official electron-updater
chain, inert in unsigned builds — a click answered with nothing. D14 rewires the
click to the distribution's own updater: `checkAishellUpdates()` spawns
`resources/aishell-update/aishell-update.mjs check --json --force` through the
packaged Electron in Node mode and reports through the same dialog surface as
About (found-new-version names the `aishell upgrade` command; up-to-date and
failure states likewise). The user-decision law: the click only informs, never
installs. Dev runs without the module stay stock — the click falls back to the
official prompt exactly as upstream shipped it). (A3, 2026-10-15: the official chain
requires a mandatory-update policy origin in every build — our A1-era dotenv
satisfied it with the team's then-live `t-web` OBS bucket, which was deleted
the same week; every shipped alpha consequently baked a dead origin that the
runtime probes on every launch, a silent supply-chain surface since OBS bucket
names are claimable. D13 adds `DSH_DESKTOP_MANDATORY_UPDATE_DISABLED=1`:
`resolveDesktopPolicyEnvironment` returns `undefined`, electron-builder omits
`dshMandatoryUpdatePolicy` from the packaged manifest entirely — the runtime's
own "key absent ⇒ policy disabled" path — and the dotenv loader's shared-setting
whitelist accepts the new key, without which the .env line would be silently
dropped at packaging).
The count is honest, not a
quota: the plan's original D≈4 table omitted the preinstall entry point; the source-level
seam was chosen over artifact-level `lib/main.js` injection because a minified bundle has
no stable anchor to rebind across base bumps (full rationale: `docs/a1-builder-design.md` §1.2).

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
| D10 | `linux-menu-i18n.patch` | `apps/desktop/src/main.ts` + `apps/desktop/tests/main-startup.spec.ts` | Linux native menu i18n (slimmed when D11 retired the native menubar): the webContents context menus (the role→label substitution gate widens from win32 to non-darwin) and the in-page application menu's Quit-label widening; the spec hunk repairs the `app.setName` harness gap D8 left and carries the right-click localization test |
| D11 | `linux-chrome-theme.patch` | 4 files (`apps/desktop/src/windows-layout.ts`, `apps/desktop/src/main.ts`, `apps/desktop/src/preload-windows.ts`, `apps/desktop/tests/main-startup.spec.ts`) | Linux self-drawn chrome: the new `SELF_DRAWN_CHROME` gate (win32+linux) widens the Windows caption mechanism — `titleBarStyle: 'hidden'` + overlay, the `windowsMenu`/`windowsAppearance` IPC, devTools-only application menu — so the titlebar and menus draw in-page and follow the measured app palette and language; About/cliCommandMenu entries join the in-page application menu; spec: linux window-options flip, three new Linux caption tests, File-menu test deparametrized to darwin |
| D12 | `windows-aishell-command.patch` | `apps/desktop/src/main.ts` + `apps/desktop/scripts/prepare-cli.ts` + `apps/desktop/scripts/installer.nsh` + `apps/desktop/installer/aishell-path.nsh` (new file) | Windows aishell command: narrows the cliCommandMenu gate from `darwin \|\| SELF_DRAWN_CHROME` to `darwin` (removes the "Manage dsh Command…" menu item on Windows — auto-install replaces manual management); renames `prepare-cli`'s Windows output `dsh.cmd` → `aishell.cmd`; wires NSIS `customInstall`/`customUnInstall` to prepend `$INSTDIR\resources\runtime\cli\bin` to `HKCU\Environment\Path` (idempotent, ownership-marked, `WM_SETTINGCHANGE` broadcast) and strip it on uninstall — the Windows counterpart of Linux `install.sh`'s `~/.local/bin` auto-install |
| D13 | `mandatory-policy-off.patch` | 5 files (`apps/desktop/scripts/desktop-policy-environment.mjs` + `.d.mts`, `apps/desktop/scripts/desktop-package-environment.mjs`, `apps/desktop/scripts/electron-builder-config.mjs`, `apps/desktop/tests/desktop-policy-environment.spec.ts`) | Mandatory-policy off-switch: `DSH_DESKTOP_MANDATORY_UPDATE_DISABLED=1` makes `resolveDesktopPolicyEnvironment` return `undefined`, electron-builder omit `dshMandatoryUpdatePolicy` from the packaged manifest (the runtime's own absent-key path disables the service), and the dotenv loader whitelist accept the new key; spec carries the off-switch behavior tests (ignores other values, no origin required, loader accepts the key) |
| D14 | `first-party-update-menu.patch` | `apps/desktop/src/main.ts` | First-party update check in the Application menu: the "Check for Updates…" item (present in every build; dev runs keep the official prompt, stock) routes to `resources/aishell-update/aishell-update.mjs` (A3) when the packaged module exists — async off the click path (rev2's ASYNC LAW, after rev1's sync block collided with the quit confirmation), informing only through the standard dialog (new version names the upgrade command, up-to-date, or failure); installs stay user-invoked (`aishell upgrade`). rev3/rev4's caption ⟳ button was withdrawn after field tests: the WSL "popup hang" that motivated it was a synthetic-click artifact — real desktops open the menu fine. rev6 adds decision-path instrumentation (stdout log line for every check result and suppressed-dialog cause) after a field report of "clicked, nothing appeared"; rev7 adopts the official dialog copy verbatim (updateCurrent / updateCurrentDetail / updateDownloadedTitle / updateCheckFailed via formatDesktopMessage) with the DISTRIBUTION version as {version} — never the base version, never the plugin-set version; rev8 replaces the acknowledge-only new-version box with the user-decision pair 「下载更新 / 稍后更新」(official updateDownload/updateLater) — 立即升级 spawns the packaged `aishell upgrade` chain detached with inherited stdio and AISHELL_UPGRADE_ACK=1 (rev9: the click is the consent to close the running app — the detached child has no tty, and the interactive close-ask read /dev/tty, failed, and aborted the install silently; the CLI keeps its interactive flow), 暂不 dismisses cleanly and records no decline (a user-initiated check); rev10 folds the About box into the same version-identity subject (no theme change): two lines — App version (the A3 aishell-version file) + Plugin version (the payload manifest base) — never the base version, degrading to the official single line in dev runs |
| D15 | `dialog-lifecycle.patch` | `apps/desktop/src/update-overlay.ts` + `apps/desktop/src/update-dialog.ts` | Dialog lifecycle robustness, two field-diagnosed defects: (1) the parent-window input blocker released only on `closed`, which a destroy()-teardown bypasses (update-dialog's OK path ends in destroy after the 150ms fade) — menu/shortcuts/close-button dead until restart, X-dismissal fine, restart self-heals; release is now idempotent and wired to closed AND render-process-gone, and close() prefers graceful close() when visible. (2) a dialog whose page never reaches ready-to-show stays an INVISIBLE frameless modal swallowing the parent's input with nothing on screen to dismiss (CDP-diagnosed: the update-dialog.html target lingered hidden; about and check both dead); loads now carry a 10s visibility deadline — neither loaded nor failed in time ⇒ treated as failed, prompt cancelled, parent unblocked. (D17, folded here: ready-to-show does not fire reliably for transparent frameless windows — the update-dialog page loads to completion while the window stays show:false, an invisible modal; ready is now marked on ready-to-show OR did-finish-load, whichever fires first, so a finished page always becomes visible; the 3s deadline that masked this was both too tight for cold VM asar reads and a misdiagnosis — retracted and replaced by the show law + 10s net). Both latent upstream; A3's dialog frequency surfaced them |

Audit check (AC9): after `apply.sh`, `git -C <worktree> diff --stat` must equal the
table's file set — nothing more, nothing less. The patch list is one list for both
platforms (D7 is platform-independent product logic; the packaging patches
linux-support and windows-brand both apply on either chain's worktree). Verified:
34 files changed, 393 insertions(+), 158 deletions(-) → with D13: 37 files,
447 insertions(+), 165 deletions(-); with D14 (rev10, About fold-in): 37 files,
633 insertions(+), 171 deletions(-); with D15 (dialog-lifecycle, incl. the D17 show law): 39 files,
607 insertions(+), 170 deletions(-) (D15 adds update-overlay.ts + update-dialog.ts,
new to the set) (single file — main.ts, already counted; preload-menu.ts returned to D12 state) — rev3 adds `apps/desktop/src/preload-menu.ts`
(new to the set, the direct caption update-check button); main.ts carries the
async check and the updatesOpen reroute to the same first-party path — D1–D5's 21 (packaging
chain + platform types) + D2/D3/D4/D5's source files + D6's 6 + D7's two
(`packages/boot/plugin-manager/src/index.ts` and
`packages/client/ui-plugin-manager/src/client/PluginManagerPage.tsx`) + D8's
`apps/desktop/src/main.ts` + D10's
`apps/desktop/tests/main-startup.spec.ts` (36 insertions, 0 deletions after the
D11-era slim) + D11's `apps/desktop/src/preload-windows.ts` (3 insertions,
3 deletions) and `apps/desktop/src/windows-layout.ts` (10 insertions, 2
deletions)
(D11 also edits main.ts and the spec, files already in the set)
+ D12's `apps/desktop/installer/aishell-path.nsh` (new file; the other
three D12 files — main.ts, prepare-cli.ts, installer.nsh — are already counted
under their earlier patches)
+ D13's three previously-untracked files (`desktop-policy-environment.mjs`
+ its `.d.mts`, and its spec) and its hunks inside the two already-counted
build scripts (loader whitelist +1 alternation; electron-builder-config
extraMetadata omission + the A3 Windows extraResources entries (version
file + updater dir sealed into the .exe); the spec hunk also narrows the
resolved type back to non-undefined for the configured-policy assertions —
the host tsc project compiles the spec, so an un-narrowed undefined type
fails the official chain — the narrowing is an explicit throw, not a bare
`assert`, which is not a TypeScript statement)
+ the 10-14 same-day amendments that landed inside already-counted files:
`5e1f3c8f` (D9 ELF half: +7 in package-target.ts) and `bbb3391f` (D1 arch
half: ±1 in desktop-build-paths.mjs). Re-audited 2026-10-15 during the A3
D13 task after a fresh-tag apply exposed the stale headline (the 33/386/156
numbers predated D12's new file and both amendments); the keep worktree was
found missing both amendment hunks (forward-check read the amended patches as
"already applied" — patch law §8's silent-drift case) and was surgically
byte-aligned from the fresh audit worktree, with numstat equality verified
outside the builder-injected brand PNGs. apply.sh aborts loud on a pristine-tag worktree if any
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
D11 dies the day the upstream ships a self-drawn cross-platform caption (a
`titleBarOverlay`-driven titlebar plus in-page menus following the measured
palette) — then the Windows gate the patch widens is already the upstream's
own cross-platform gate and only the Linux membership remains, which is a
one-line retirement.
D12 dies the day the upstream ships a Windows auto-install of its CLI command
(an NSIS PATH registration in `customInstall` + a menu-less model) — then the
gate narrowing, the `aishell.cmd` rename, and the PATH macros all retire in
favor of the upstream's own install-time command registration.
