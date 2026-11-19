# D-set manifest — official-source deviations of the aishell distribution

Base tag: `dsh-v0.2.2-rc.5` (9c2670d3bce5275e0d1610272958121af87787bb)
Base repo: deepseek-ai/deepseek-harness (mirrored via Web-Ton/deepseek-harness)

Chain audit (fresh-replay measured on the 0.2.2-rc.5 base, 2026-11-18,
19 patches — D20 retired 2026-11-14 (the rc.3 base absorbed the whole
desktop cookie-header capability); the rc.3 rebase re-cut every patch's
hunks via chain-checkpoint generation and the close-out sweep found three
hunk families to heal: welcome's main.ts hunks duplicated linux-support's
platformView/About/policy-widening rows (removed), D15/D19's main.ts
segments carried stale comma-style contexts plus a lint follow-up
(semicolons) and D19's bridge wiring drifted against the rc.3
updatePresentation rename (regenerated from the byte-final worktree), and
D1's retention-runner routing needed the same narrow as its retainDesktopCi
sibling after rc.3 tightened the publish-runners schema type; the welcome
spec's readPreferences mock and D11's palette line joined their patches —
73 files / 3498 insertions / 305 deletions with `git add -N`, measured on
the 19/19 clean fresh replay, byte-identical to the keep worktree across
every patch-domain file — the count moved 72→73 on 2026-11-15 when the
boot preferences read gained its 1s deadline and the hung-Host regression
test joined D3's file set; later the same day the Linux display backend
pin joined D1 — Chromium 152's auto-Wayland selection broke window
activation under GNOME Wayland (VM-proven), the pin restores the
XWayland mode every prior build and the battery run under); 73 files /
3520 insertions / 305 deletions with `git add -N`, re-measured on
2026-11-16 after the EPIPE-proof log sinks landed in
deeplink-host-delivery.patch (259a716: +8 files — the log sink modules
and their EPIPE guards — +1676 insertions over the 65/1844 record,
19/19 clean fresh replay); re-measured the same day twice. First after
d760664 stripped the 20 brand-reverting hunks first-party-update-menu.patch
had carried over windows-brand's replacements (the win battery's brand
gate went red on the packaged lib/main.js; locale.ts now carries zero
official identity strings) — the exposed AI Shell lines read as fresh
replacements against the tag, moving the record to
74 files / 3571 insertions / 337 deletions with `git add -N`. Then after
the ozone advisory comment joined D1 (Electron 44 selects its ozone
backend before JS runs — the appendSwitch is intent, the launcher argv
is the selector; +10 comment lines) with D22's main.ts hunk absorbing
the block, re-measured on the 19/19 clean fresh replay with `git add -N`
(the count includes apply.sh's own .aishell-patch-stamp fingerprint
file, 19 lines, as measured; the chain's file set is the 73 tracked
modifications — the stamp joins through add -N): 74 files / 3581 / 337.
Then the 0.2.2-rc.5 base bump (2026-11-18): the only content change is
windows-brand's package.json hunk re-anchored to the rc.5 version line
(a context line, zero audit movement); the +6 over 3581 comes from the
credentials round (708b991f, 2026-11-17) adding 7 lines to D16
mandatory-policy-off's CLI-guard hunk (the prior 3581 record predated
it), re-measured on the 19/19 clean fresh rc.5 replay with `git add -N`
(same convention — the stamp's 19 lines included):
74 files changed, 3587 insertions(+), 337 deletions(-) — release.sh check
item 5 reads the FIRST "files changed" line in this file and compares it
against the keep worktree's plain `git diff --stat` vs the tag minus the
brand PNGs the build injects (tracked modifications only; the chain's NEW
files stay untracked and enter the count only through the recorded
audit-convention stats in the history below — a fresh worktree reads this
line exactly, a built one reads it once the injected PNGs are excluded).
Keep THIS line current with every patch-chain change (the historical audit
records below keep their as-measured numbers and must not be edited).

**D = 20** — four single-point patches (D1, D2, D3, D5), each independently rebasable and
independently deletable when the official base absorbs the capability, plus thirteen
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
and D12, the aishell command (five revs — rev3, 2026-10-22: removes the upstream
"Manage dsh Command…" menu item on EVERY platform — the dist installs the
`aishell` command itself and never routes through the upstream
command-manager, whose macOS contract manages `dsh` for the official
desktop; the command itself is dist-owned: Windows ships `aishell.cmd`
through prepare-cli into runtime/cli/bin, macOS seals the dist launcher
`resources/aishell-launcher/aishell` via the D14 extraResources entry that
install.sh symlinks onto the PATH — one command allocation, three platforms;
rev1 (2026-10-14) was Windows-only: the menu-gate narrowing
`darwin || SELF_DRAWN_CHROME` → `darwin`, the `dsh.cmd` → `aishell.cmd`
prepare-cli rename, and the NSIS `customInstall`/`customUnInstall` PATH
macros that prepend the command directory to `HKCU\Environment\Path` and
clean it on uninstall; rev2 (2026-10-21, remote line) fixed the NSIS
`customCheckAppRunning` self-detection halt under `/S` silent install —
the first-party upgrade chain's own ELECTRON_RUN_AS_NODE exe is what the
window-frame probe finds, so `$R0` is forced "not found" under `${Silent}`;
rev3 deletes the darwin menu item outright — macOS gets install.sh's symlink
instead of a broken-template menu — and retires the two D11-era linux
caption spec reds the rev1 narrowing had created).
and D13, the workspace proxy-auth gate (Huawei Cloud Workspace's reverse proxy
unconditionally strips `Set-Cookie` response headers, breaking AI Shell's web
token→Cookie exchange — `authorizeIndex` mints the session cookie via a 303 +
`Set-Cookie`, which never reaches the browser; `isAuthenticated` then rejects
every subsequent request; `isTrustedApiRequest`'s Sec-Fetch-Site/Origin fence
blocks the cross-authority API calls the proxy fronts). D13 adds a `--proxy-auth`
CLI flag that conditionally short-circuits `authorizeIndex` and `isAuthenticated`
(`return true`), skips the browser-trust fence while keeping the Host/trustedHosts
authority check, and injects `__DSH_PROXY_AUTH__` into the page so the client-side
`isLoopback` follows suit for settings persistence. The gate is opt-in: without
`--proxy-auth` the auth path is identical to the official base — local
direct-connect and the desktop App (which uses `dsh-app://` + `ownsHost`, not
cookie auth) are untouched). The Workspace WAF remains the security boundary).
and D14, the mandatory-policy off-switch (A3, 2026-10-15: the official chain
requires a mandatory-update policy origin in every build — our A1-era dotenv
satisfied it with the team's then-live `t-web` OBS bucket, which was deleted
the same week; every shipped alpha consequently baked a dead origin that the
runtime probes on every launch, a silent supply-chain surface since OBS bucket
names are claimable. D14 adds `DSH_DESKTOP_MANDATORY_UPDATE_DISABLED=1`:
`resolveDesktopPolicyEnvironment` returns `undefined`, electron-builder omits
`dshMandatoryUpdatePolicy` from the packaged manifest entirely — the runtime's
own "key absent ⇒ policy disabled" path — and the dotenv loader's shared-setting
whitelist accepts the new key, without which the .env line would be silently
dropped at packaging);
and D15, the first-party update menu (A3, 2026-10-16, user-decision revision:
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
names are claimable. D14 adds `DSH_DESKTOP_MANDATORY_UPDATE_DISABLED=1`:
`resolveDesktopPolicyEnvironment` returns `undefined`, electron-builder omits
`dshMandatoryUpdatePolicy` from the packaged manifest entirely — the runtime's
own "key absent ⇒ policy disabled" path — and the dotenv loader's shared-setting
whitelist accepts the new key, without which the .env line would be silently
dropped at packaging).
and D16, the dialog-lifecycle hardening (A3, 2026-10-16: three latent
upstream defects surfaced by the updater's new dialog frequency — the
parent-window input blocker released only on `closed`, which a destroy()
teardown bypasses, leaving menu/shortcuts/close dead until restart;
ready-to-show unreliable on transparent frameless windows, so the dialog
page loads to completion while the window stays show:false — an invisible
modal; and a load failure lingering as that same invisible modal. Release
is now idempotent across all teardown paths, close() prefers the graceful
lifecycle when the window is visible, ready is marked on ready-to-show OR
did-finish-load whichever fires first, and a 10s load-failure net cancels
the prompt and unblocks the parent).
The count is honest, not a
quota: the plan's original D≈4 table omitted the preinstall entry point; the source-level
seam was chosen over artifact-level `lib/main.js` injection because a minified bundle has
no stable anchor to rebind across base bumps (full rationale: A1 design.md §3
(task `.trellis/tasks/10-09-a1-builder-prototype/design.md`) and `docs/a1-builder-design.md` §1.2).

| # | Patch | Files touched | Change |
|---|---|---|---|
| D1 | `linux-support.patch` | 22 files (packaging chain) | Linux platform support: runtime platform gates, electron-builder targets, platform types; mac widening (2026-10-20): the three unsigned guards (electron-builder-config, package-target `--unsigned`, smoke) admit darwin unsigned internal builds, `localMacOSPackageEnvironment` pins `com.huaweicloud.aishell`, and the smoke mac path reads `AI Shell.app` (productName is this patch's own); display-backend advisory (2026-11-16): the ozone x11 pin's comment block now carries the ADVISORY finding — Electron 44 chooses its ozone backend BEFORE JS runs, so `appendSwitch('ozone-platform','x11')` is intent, not selector (VM-measured: getSwitchValue says x11 while logs show wayland_surface.cc); the SELECTOR is the launcher argv `--ozone-platform=x11`, threaded by the dist repo's `aishell-desktop` exec and the deep-link helper's spawnApp |
| D2 | `home-dir.patch` | `packages/util/home-paths/src/index.ts` | `DSH_HOME_DIR_NAME` `'.dsh'` → `'.aishell'` (user data isolation) |
| D3 | `welcome.patch` | `apps/desktop/src/welcome-api.ts` + `apps/desktop/src/main.ts` (readWelcomeState) + `apps/desktop/src/welcome-backend.ts` + spec hunks (main-startup mock + welcome-host regression) | `needsWelcome` hardcoded `false` (auth comes from the preinstalled plugin set); the rc.3 rework keeps the boot's light preference read — one settings.describe RPC feeds locale+theme with a 1s deadline (the hung-Host floor: a silent Host used to hang the boot's only window-creation path — process/socket healthy, zero windows, the 2026-11-15 VM cold-start finding), the caller falls back to system locale/theme on failure |
| RETIRED | ~~D4~~ `telemetry.patch` (deleted 2026-11-04) | `apps/desktop/src/main.ts` | Was `process.env.DSH_TELEMETRY_DISABLED = '1'` at `main()` start. Retired by product decision: session feedback (Like/Dislike + `/feedback`) now ships ON, uploaded via the base plugin's OTLP config to the AI Shell collector `https://public.aishell.openbuildlab.com/feedback` (FEEDBACK_ONLY mode — the official feedback dialog discloses what a submission carries). The account-entry and product-analytics rows stay disabled in the preinstall compliance layer, which also deletes any stale session-telemetry-otel disable row from old installs. The row number is not reused. Follow-up (2026-11-05): the retirement left the residue burned into the persistent keep worktree — main.ts was last touched 2026-10-29, so the 0.0.3 builds still shipped the switch and feedback never uploaded (toast shows, database empty). The worktree was healed by reversing the hunk (0 applied / 20 skipped replay, 57-file chain audit restored), and both verify batteries now fail any packaged lib/main.js carrying the string. Retired-patch law: retiring a D-set patch requires reversing its hunks in the keep worktree and proving it — the replay diff stat is the evidence, not a commit message. |
| D5 | `preinstall-entry.patch` | `apps/desktop/src/project-manager.ts` | `applyRelease()` lock calls `preinstallAishellPayload()` between `createPluginProfile` and `removeLinkProjections`; no-op without the extraResources marker; dynamic import uses `pathToFileURL` for Windows ESM compatibility |
| D6 | `windows-brand.patch` | 7 files (`installer/strings.nsh`, `installer/extract-report.h`, `src/locale.ts`, `renderer/assets/welcome-brand.svg`, `scripts/electron-builder-config.mjs`, `scripts/smoke-packaged-runtime.ts`, `package.json`) | Windows brand + NSIS payload extraResources injection point + smoke exe name fix; the extraResources payload gate widened to sealed packagers (win NSIS + mac dmg, 2026-10-20 — the dmg's .app is ad-hoc signed in the same one-shot call, so mac rides the identical pre-pack seal); package.json `description` rewritten to "AI Shell Desktop" so the NSIS installer exe FileDescription and the shortcut tooltip stop showing the dsh-native "Electron desktop shell for a bundled dsh runtime…" (the field was the lone brand string D6 missed); **permanent** (the brand is the distribution — not a feature the upstream will absorb) |
| D7 | `internalize-plugins.patch` | 4 files (plugin-manager Host + client page + CLI plugin command + the CLI spec file) | AI Shell plugin scope internalized: hidden from the Plugins page's Installed list (scope filter beside BUILTIN_PROFILE_BUNDLES) and Host write refusals (management-required) for enable/disable/uninstall. CLI-scope guard (2026-11-09): `runPlugin` refuses `add`/`remove`/`update` when any non-flag argument names the product scope, before any pnpm run — `dsh plugin remove/update` deletes by name regardless of manifest field, so it would delete a product devDependency row and prune the package (field-proven on the test VM; the next launch's health check healed it, but the product must never be removable at all — the distribution owns the plugin set); the market's uninstall/update-over routes funnel through this exact seam, so one guard closes both; every non-flag argument is treated as a target (pnpm takes multi-package operands and flags before the names — a first-positional-only check left those forms open, closed by the check-agent audit) and a flag's separate value is scanned too (`--filter @huaweidevtools/…` is itself a scope-directed operation); the decision lives in the exported pure function `refuseProtectedPluginCommand` (the CLI's spec file `apps/cli/tests/plugin-scope.spec.ts` ships INSIDE this patch and drives the decision table: version-suffix stripping for `add`/`update`, multi-operand and flag-first forms, non-target commands pass through; the version-exemption door `allow-version` is NOT a management write and stays reachable for scope names); listing and exemptions never target a package name and pass through untouched |
| D8 | `identity-isolation.patch` | `apps/desktop/src/main.ts` | Runtime identity isolation from the official DSH desktop: `app.setName('AI Shell')` before `claimDesktopSingleInstance` (single-instance lock keys on `app.name`, which defaults to the shared `package.json` "name" `@deepseek-ai/dsh-desktop` — without this the app that starts second silently quits); `setAsDefaultProtocolClient('aishell')` + `aishell://open` handler (own Windows URL-handler registry entry vs shared `dsh://`); **permanent** (coexistence identity is the distribution's, not a feature the upstream will absorb) |
| D9 | `windows-pnpm-js-entry.patch` | `apps/desktop/scripts/package-target.ts` + `apps/desktop/scripts/prepare-package-set.ts` | Windows + Linux: `runPnpm` substitutes `bin/pnpm.mjs` when `npm_execpath` points at a native pnpm binary — `.exe` on Windows (pnpm.cmd sets it to the @pnpm/exe native binary, which node's ESM loader cannot load — `ERR_UNKNOWN_FILE_EXTENSION`; pnpm re-sets the env in its child, so the builder's own `npm_execpath` override is overwritten before `runPnpm` reads it; **rev2, 2026-10-22 first win-x64 release**: the Windows substitution now searches `dist/pnpm.mjs` BESIDE the .exe first — @pnpm/exe's package-manager-store layout ships one there, same version — then the bare-directory `pnpm.mjs`, then the Node-install bundle; machines where pnpm lives in the store and the bundle does not exist died at `run build:official`), ELF on Linux (`SyntaxError: Invalid or unexpected token` when node imports the @pnpm/exe ELF as ESM; the substitution resolves the JS entry from the global install's `lib/node_modules/pnpm/bin/pnpm.mjs`); **permanent** (upstream CI runs under Wine where the behavior may differ). Same patch also carries the `prepare-package-set.ts` tar fix (2026-10-22): `packedManifest` now runs tar beside the archive (`cwd: dirname` + `basename`) exactly like `scripts/release/tarball.ts` — a PATH whose first `tar` is Git-for-Windows' msys GNU tar reads `E:\...` as the remote-host syntax (`Cannot connect to E`) and dies exit 2 on every manifest read; cd+basename is host-agnostic and byte-identical in behavior on Linux |
| D10 | `linux-menu-i18n.patch` | `apps/desktop/src/main.ts` + `apps/desktop/tests/main-startup.spec.ts` | Linux native menu i18n (slimmed when D11 retired the native menubar): the webContents context menus (the role→label substitution gate widens from win32 to non-darwin) and the in-page application menu's Quit-label widening; the spec hunk repairs the `app.setName` harness gap D8 left and carries the right-click localization test |
| D11 | `linux-chrome-theme.patch` | 4 files (`apps/desktop/src/windows-layout.ts`, `apps/desktop/src/main.ts`, `apps/desktop/src/preload-windows.ts`, `apps/desktop/tests/main-startup.spec.ts`) | Linux self-drawn chrome: the new `SELF_DRAWN_CHROME` gate (win32+linux) widens the Windows caption mechanism — `titleBarStyle: 'hidden'` + overlay, the `windowsMenu`/`windowsAppearance` IPC, devTools-only application menu — so the titlebar and menus draw in-page and follow the measured app palette and language; About/cliCommandMenu entries join the in-page application menu; spec: linux window-options flip, three new Linux caption tests, File-menu test deparametrized to darwin |
| D12 | `windows-aishell-command.patch` | `apps/desktop/src/main.ts` + `apps/desktop/scripts/prepare-cli.ts` + `apps/desktop/scripts/installer.nsh` + `apps/desktop/installer/aishell-path.nsh` (new file) + `apps/desktop/tests/main-startup.spec.ts` + `apps/desktop/tests/expected/application-menu-en-US.json` + `apps/desktop/tests/expected/application-menu-zh-CN.json` | aishell command, five revs. rev1 (2026-10-14, Windows-only): narrows the cliCommandMenu gate from `darwin \|\| SELF_DRAWN_CHROME` to `darwin`; renames `prepare-cli`'s Windows output `dsh.cmd` → `aishell.cmd`; wires NSIS `customInstall`/`customUnInstall` to prepend `$INSTDIR\resources\runtime\cli\bin` to `HKCU\Environment\Path` (idempotent, ownership-marked, `WM_SETTINGCHANGE` broadcast) and strip it on uninstall — the Windows counterpart of Linux `install.sh`'s `~/.local/bin` auto-install. rev2 (2026-10-21, NSIS self-detection fix): the upstream `customCheckAppRunning` macro probes `$INSTDIR\AI Shell.exe` via `window-frame.dll::InstallerFindProcess` before install — but the first-party upgrade chain (aishell-upgrade.mjs) runs in ELECTRON_RUN_AS_NODE mode from that very exe, so the probe finds the chain itself, loops 40×250ms waiting for it to exit (it won't — it's waiting for the installer), then `SetErrorLevel 2; Quit` → the exit-2 halt that left the staged setup.exe un-deleted and the user with no feedback. The fix overrides `$R0` to "not found" under `${Silent}` alone (the chain has already killed the real GUI app in step 5 before spawning the installer, so any AI Shell.exe still alive IS the chain) — every branch below falls through and the install proceeds. Gated on `${Silent}` and NOT `${isUpdated}` because electron-builder's NSIS template never injects a `!define` for `isUpdated`, so `${isUpdated}` resolves to an empty/false condition and a compound gate `${Silent}${AndIf} ${isUpdated}` would never fire — a silent install is unambiguously the upgrade-chain path (a user double-clicking setup.exe runs interactive, never `/S`). Non-upgrade installs (user double-clicks setup.exe) keep the original probe. rev3 (2026-10-22, all platforms + mac): the cliCommandMenu menu item is deleted outright — the dist installs `aishell` itself on every platform (NSIS PATH entry on Windows, install.sh symlink on Linux and macOS) and never routes through the upstream command-manager, whose macOS contract manages `dsh` for the official desktop; the manager instance stays wired for update coordination; macOS seals the dist launcher via the D14 rev2 extraResources entry that install.sh symlinks onto the PATH; spec: darwin File-menu + two linux caption expectations drop the menu entry — retiring the two D11-era reds the rev1 narrowing had created — and the two application-menu snapshots re-record without the item. rev4 (folded, 2026-10-26, installer process sweep): the upstream running-probe only watches AI Shell.exe, but the install dir hosts more long-lived images — office/python runtimes, libreoffice-kit, orphaned backends — and ANY process with an image under $INSTDIR pins the directory backup rename (dshPromoteDirectories → MoveFileExW), which fails error 5/32 after ten retries and the install dies mid-swap (field-confirmed twice the same day: an alpha.40 fresh-over-installed upgrade AND a manual 38→39 upgrade; a fresh install with no prior dir never swaps, which is why alpha.38 installed fine — every overwrite gambles). Two-layer fix, interactive-gated only (never under /S — the upgrade chain itself runs from the dir and must not be reaped, the rev2 case): (1) customCheckAppRunning sweeps the dir via a new window-frame.dll export InstallerTerminateDirectoryProcesses (Toolhelp snapshot + QueryFullProcessImageNameW prefix match + TerminateProcess, bounded 40×250ms handle-release wait); (2) dshDirectoryOperation's retry loop reaps on error 5 mid-swap (a process started after the init sweep) before the ten-attempt give-up fires, sweeping the source (or $INSTDIR itself on the backup phase). File set grows window-frame.cpp + installer-directories.nsh (the installer-UI layer this subject already owned; no vitest surface — the chain is exercised by the win battery's install legs + operator hand-test). rev5 (2026-10-26, the cwd-lock incident §2.2 — external PATH-scanner lock): rev4 reaps processes whose IMAGE is under the install dir, but the field report (`docs/win-upgrade-cwd-lock-incident.md`) showed a SECOND lock class rev4 cannot touch — an external process (VS Code, image in `Program Files`) holds an open handle to a CHILD of the install dir (`resources\runtime\cli\bin`) because PATH pointed there, and Windows fails the parent-dir `MoveFileExW` rename with error 5 ACCESS_DENIED when any child is handle-locked. The first layer of that incident (error 32, the spawned powershells' inherited cwd) was fixed in `f27dba8` (aishell-upgrade.mjs Set-Location + taskkill); rev5 closes the second layer by moving the PATH entry OUT of the install tree. `InstallAishellCommand`/`un.RemoveAishellCommand` now write `%LOCALAPPDATA%\Programs\aishell\bin\aishell.cmd` — a 3-line shim (`call "<$INSTDIR-expanded real cmd>" %*` + `exit /b %errorlevel%`) that forwards to the real aishell.cmd still shipped in `resources\runtime\cli\bin` (prepare-cli + the sealing chain are UNCHANGED — the real cmd and all its logic stay in place). PATH + the ownership marker now record the shim dir, not the install bin. The shim content is forward-stable across upgrades (the install root path is invariant under NSIS's same-name reinstall), so the install skips rewriting a pre-existing shim (IfFileExists guard) — a re-install over a live VS Code holding the shim dir handle never conflicts on the file write. External PATH scanners can now only ever lock the shim dir; the install tree's children stay free for the `MoveFileExW` swap. No vitest surface (NSIS macro layer); the win battery's aishell section gains shim-lane checks (shim file exists + forwards to real cmd + shim dir on PATH + marker == shim dir + `aishell --version` runs via the shim) and U0's idempotent leg flips to the shim dir. rev4's sweep and rev5's shim are complementary: rev4 reaps install-dir image processes, rev5 prevents external handle-lockers — both stay until the upstream ships its own swap-safe install. Dies the day the upstream ships its own kill-before-swap AND a swap-safe command registration (PATH outside the install tree) — then the sweep and the shim both retire |
| D13 | `workspace-proxy.patch` | 11 files (`packages/client/connection/src/browser-auth.ts`, `api-request-trust.ts`, `rpc-host.ts`, `index.ts`, `client/index.ts` + `packages/bundle/web-app/src/startup.ts`, `index.ts`, `cordis.patch.yml` + `packages/bundle/web-app/tests/startup.spec.ts`, `trusted-hosts.spec.ts`, `web-app.spec.ts`) | Workspace proxy-auth gate: `--proxy-auth` CLI flag conditionally short-circuits cookie auth (`authorizeIndex`/`isAuthenticated` → `return true`) and skips the `/api` browser-trust fence (`isTrustedApiRequest` keeps the Host/trustedHosts check, drops Sec-Fetch-Site/Origin) when a Set-Cookie-stripping reverse proxy fronts the listener; `__DSH_PROXY_AUTH__` page global makes client-side `isLoopback` follow suit; without the flag the auth path is identical to the official base (opt-in, not unconditional) |
| D14 | `mandatory-policy-off.patch` | 5 files (`apps/desktop/scripts/desktop-policy-environment.mjs` + `.d.mts`, `apps/desktop/scripts/desktop-package-environment.mjs`, `apps/desktop/scripts/electron-builder-config.mjs`, `apps/desktop/tests/desktop-policy-environment.spec.ts`) | Mandatory-policy off-switch: `DSH_DESKTOP_MANDATORY_UPDATE_DISABLED=1` makes `resolveDesktopPolicyEnvironment` return `undefined`, electron-builder omit `dshMandatoryUpdatePolicy` from the packaged manifest (the runtime's own absent-key path disables the service), and the dotenv loader whitelist accept the new key; spec carries the off-switch behavior tests (ignores other values, no origin required, loader accepts the key); the version-file + updater-src extraResources gate widened to sealed packagers (win + mac dmg, 2026-10-20); rev2 (D12 rev3, 2026-10-22): a mac-only third extraResources entry stages the dist CLI launcher (`aishell-launcher-src` → `resources/aishell-launcher`, filter `aishell`) so the dmg seal carries the `aishell` command target install.sh symlinks at — the mac counterpart of D12's Windows aishell.cmd lane, riding the same seal timing this patch owns |
| D15 | `first-party-update-menu.patch` | `apps/desktop/src/main.ts` + `apps/desktop/src/locale.ts` + `apps/desktop/tests/main-startup.spec.ts` (rev15, About identity relabel 2026-11-05) | First-party update check in the Application menu: the "Check for Updates…" item (present in every build; dev runs keep the official prompt, stock) routes to `resources/aishell-update/aishell-update.mjs` (A3) when the packaged module exists — async off the click path (rev2's ASYNC LAW, after rev1's sync block collided with the quit confirmation), informing only through the standard dialog (new version names the upgrade command, up-to-date, or failure); installs stay user-invoked (`aishell upgrade`). rev3/rev4's caption ⟳ button was withdrawn after field tests: the WSL "popup hang" that motivated it was a synthetic-click artifact — real desktops open the menu fine. rev6 adds decision-path instrumentation (stdout log line for every check result and suppressed-dialog cause) after a field report of "clicked, nothing appeared"; rev7 adopts the official dialog copy verbatim (updateCurrent / updateCurrentDetail / updateDownloadedTitle / updateCheckFailed via formatDesktopMessage) with the DISTRIBUTION version as {version} — never the base version, never the plugin-set version; rev8 replaces the acknowledge-only new-version box with the user-decision pair 「下载更新 / 稍后更新」(official updateDownload/updateLater) — 立即升级 spawns the packaged `aishell upgrade` chain detached with inherited stdio and AISHELL_UPGRADE_ACK=1 (rev9: the click is the consent to close the running app — the detached child has no tty, and the interactive close-ask read /dev/tty, failed, and aborted the install silently; the CLI keeps its interactive flow), 暂不 dismisses cleanly and records no decline (a user-initiated check); rev10 folds the About box into the same version-identity subject (no theme change): two lines — App version (the A3 aishell-version file) + Plugin version (the payload manifest base) — never the base version, degrading to the official single line in dev runs; rev11 (mac first release, 2026-10-20): the 下载更新 action guards on `existsSync(launcher)` — the packaged launcher is Linux-layout-bound, so its absence (mac dmg) degrades to a manual-download dialog (locale keys updateManualDownloadTitle/updateManualDownloadDetail, en + zh) instead of an ENOENT spawn crash; rev12 (mac first build, 2026-10-20): the About ITEM now routes to the dist dialog on every platform — mac's `role:'about'` fell through to the system panel, whose `applicationVersion` was `app.getVersion()` (the base version, 0.2.1-rc.2), so the mac About box never showed the two-line identity; `setAboutPanelOptions.applicationVersion` now reads the A3 aishell-version file (dev falls back to app.getVersion()) so the panel stays aligned for other trigger paths; the darwin menu spec assertion follows (en.aboutMenu + click, never the role); rev12 (win32 upgrade path, 2026-10-20): the 下载更新 action gains a `process.platform === 'win32'` branch that fronts task protection — `host.updateTasks('inspect'/'lock')` + `platformView.closeAndWait()` + `backend.stop()` mirroring the official beforeRestart hook (main.ts:591-638) — BEFORE spawning `cmd.exe /c aishell.cmd upgrade` (Node 20+ rejects spawn('.cmd') without a shell, CVE-2024-27980) detached with `AISHELL_UPGRADE_ACK=1`; the chain (aishell-upgrade.mjs, A3) then handles only the residual Electron shell + the NSIS /S install. Skipping task protection here would hard-kill the Host and lose running work (W-U15). The merge recut (2026-10-21, rebasing rev13 onto the win32 line) adds the stripped-artifact guard BEFORE task protection: a missing runtime/cli/bin/aishell.cmd degrades to the manual-download instruction (same law as the Linux launcher guard in the else branch) — checking first avoids locking the Host for an install that can never run; the spec's non-macOS fallback test drives it. The else branch keeps the Linux launcher spawn (mac left this pair in rev13 for its own in-app chain); module-side (builder/update/aishell-update.mjs, dist repo — no patch): the win32 state externalizes to %USERPROFILE%\.aishell\update-state (NSIS /S reinstall triggers the old uninstaller's install-dir cleanup, which would wipe an in-install-dir cache) with .release-channel following it; rev13 (2026-10-21, macOS in-app upgrade): the 下载更新 click on darwin runs IN the app — pinned re-check at click time (the dialog that asked may have aged in a cache; the module's check --json now also answers `artifactUrl`, the feed-relative url resolved absolute), osascript notification, resumable curl download (-C -, five attempts, install.sh's fetch contract) into a mkdtemp workdir, streamed sha256 verify, then a detached spawn of the module's NEW `darwin-install` subcommand (dmg path + version + own pid) and a consent-clean self-quit via shellInstallerOwnsQuit (the click already consented — the quit confirmation must not ask twice); the module's subcommand waits for the pid, mounts, replaces /Applications (falls back to ~/Applications), clears quarantine, relaunches with single-instance-lock retry, and owns its log + failure dialogs under the user state dir (AISHELL_UPGRADE_LOCALE carries the app language). Spec: child_process spawn is now an arm-gated test double in main-startup.spec (un-armed tests delegate to the real spawn untouched — zero behavior change); four new tests (happy chain incl. handoff argv/env/curl args and the clean quit, pinned-re-check-finds-nothing → up-to-date box, checksum mismatch keeps the app alive with the failure box, and the non-macOS stripped-artifact manual-download fallback); two of them switch to real timers around the click (fs streams settle on setImmediate, which the suite's fake timers pin). Found while driving the chain in the spec: two CONCURRENT dynamic imports of the same mocked builtin race in the module runner and the loser resolves the NATIVE module (curl escaped the double and spawned for real) — the mac chain now imports child_process once per helper and passes the handle. The module-side counterpart lives in builder/update/aishell-update.mjs (dist repo, no patch): darwin state dir moves OUT of the bundle (~/Library/Application Support/AI Shell — cache writes inside Contents/ broke the ad-hoc signature and died with every upgrade), channel() pins latest on darwin (the bundle is sealed, no channel file), and `darwin-install` is the post-quit install half; rev14 (changelog task, 2026-10-22): the update-available dialog's detail optionally heads with the feed's changelog for the UI language — AishellCheckResult.update gains `changelog?: { en?, zh? }` (the module's check --json projects the feed's optional field; build-time authoring gates exclude quotes/backslashes/markup chars, parseFeed strips malformed shapes so a hand-edited feed can never gate an update), locale key updateWhatsNew (en "What's new:" / zh 更新内容:), and the detail construction `header + changelog + blank line + official updateDownloadedDetail`; a missing language key hides the whole block (one window one language, never mixed) and the detail is byte-identical to today's. Spec: four cases (en heads, zh-CN picks zh, missing-key hides, no-changelog = today's detail); the zh case stubs getPreferredSystemLanguages BEFORE the boot (main() resolves its locale once at startup) and clicks the zh-labeled menu item (menuCheckClickZh). The startup-zenity and publish-merge counterparts live in builder/launcher/aishell-desktop and builder/release/release.sh (dist repo, no patch); rev15 (2026-11-05, About identity relabel): the About box's second line stops being the plugin set — it now reports the DSH BASE version via `app.getVersion()` (the asar manifest's version, which stays the official base version by the triple-check law), labeled zh 应用版本/DSH 版本, en App/DSH version; the payload-manifest read and the pluginVersion fallback branch are gone. Motivation: the plugin-set version (0.0.15) is packaging-internal and means nothing to a user, while the DSH base (e.g. 0.2.1-rc.2) is the version release management tracks and the update feed sells. The first line keeps reading the A3 aishell-version file; dev runs without it degrade to the official single line exactly as before; `setAboutPanelOptions` alignment and the menu routing are untouched. The patch file was REGENERATED with git on the fresh-tag 19-patch boundary (the stored hunk headers had drifted ~6 lines from the current chain state — stale numbers git apply tolerated by context match; the regenerated file is context- and header-canonical, content identical apart from headers). Verified: fresh-tag chain replay 20/20 (incl. the regenerated D15), main-startup.spec exactly the recorded 8 red / 131 green (failure list byte-identical pre/post), update-overlay + aishell-update-bridge 19/19 green, desktop `tsc` clean, label expression smoke-tested for all four (locale × appVersion-present) shapes. Manual acceptance prompts in builder/update/test-mac-menu-upgrade.sh updated to the 应用版本 wording || D16 | `dialog-lifecycle.patch` | `apps/desktop/src/update-overlay.ts` + `apps/desktop/src/update-dialog.ts` + `apps/desktop/tests/update-overlay.spec.ts` + `apps/desktop/renderer/update-dialog.css` + `apps/desktop/renderer/update-dialog.js` (rev3, 2026-10-23) | Dialog lifecycle robustness, two field-diagnosed defects: (1) the parent-window input blocker released only on `closed`, which a destroy()-teardown bypasses (update-dialog's OK path ends in destroy after the 150ms fade) — menu/shortcuts/close-button dead until restart, X-dismissal fine, restart self-heals; release is now idempotent and wired to closed AND render-process-gone, and close() prefers graceful close() when visible. (2) a dialog whose page never reaches ready-to-show stays an INVISIBLE frameless modal swallowing the parent's input with nothing on screen to dismiss (CDP-diagnosed: the update-dialog.html target lingered hidden; about and check both dead); loads now carry a 10s visibility deadline — neither loaded nor failed in time ⇒ treated as failed, prompt cancelled, parent unblocked. (D17, folded here: ready-to-show does not fire reliably for transparent frameless windows — the update-dialog page loads to completion while the window stays show:false, an invisible modal; ready is now marked on ready-to-show OR did-finish-load, whichever fires first, so a finished page always becomes visible; the 3s deadline that masked this was both too tight for cold VM asar reads and a misdiagnosis — retracted and replaced by the show law + 10s net). Both latent upstream; A3's dialog frequency surfaced them. rev2 (2026-10-22, fullscreen black-screen): the overlay window gains `fullscreenable: false` — not cosmetic, the capability declaration keeps the child out of macOS fullscreen-space compositing entirely; a fullscreen-CAPABLE child opened over a fullscreen macOS parent leaves the parent's space black and input-dead after the child closes (electron#32374; field-confirmed on the packaged mac build, Electron 44.7: fullscreen Check-for-Updates → 确认 → permanent black screen, Cmd+Q dead, force-quit the only exit — the updater-confirmed 0.0.1-alpha.38 = local case, so the app never even quit). The spec joins the patch's file set: the macOS mandatory-overlay assertion now pins `fullscreenable: false` (regression guard), and the stock fixture's window webContents gains EventEmitter — rev1's release hook calls `webContents.once('render-process-gone')` and the bare `{ setWindowOpenHandler }` object made all six stock tests fail under the patched source (a debt rev1 owed for never adding the spec to its file set; the harness repair rides the same rev). rev3 (2026-10-23, changelog-scroll layout): the dialog CARD stops being the scroll container — `main` becomes a flex column (`overflow: hidden`), `#detail` gets its own cap (`max-height: min(420px, 50vh)`) and internal `overflow-y: auto` with `flex: 1 1 auto; min-height: 0`, and `#actions`/header/details go `flex: none` (replacing the official sticky-bottom hack, which only worked because the card itself scrolled); update-dialog.js resets `#detail`'s scrollTop on every render beside the card's. The defect: D15 rev14's changelog block put 15+ lines into a `<p>` with no height constraint — the whole card stretched toward its viewport cap and the top (title) scrolled away; now the card stays at natural height and only the changelog region scrolls (Windows-verified: card 718→634px, wheel scrolls the detail block bidirectionally, buttons always visible/clickable, technical-details `<pre>` unaffected, short dialog unchanged); rev15 (module-side, 2026-10-27, macOS relaunch env fix, changelog 0.0.1-alpha.41): the darwin-install relaunch `open` spawn inherited THIS updater's environment — and macOS `open` passes the caller's env through LaunchServices into the launched app (runningboardd-proven): ELECTRON_RUN_AS_NODE=1 leaked, the relaunched app booted as bare node (instant exit, no window, no crash report) — the alpha.39→40 field incident 旧版退出、新版不自动打开. The relaunch now scrubs the updater-injected vars (ELECTRON_RUN_AS_NODE plus the AISHELL_* pins — the same law as the Windows relay's RELAUNCH_ENV; helpers scrubRelaunchEnv/lsappinfoReportsPid exported from update-lib.mjs), the lsappinfo confirm check matches any-case pid output (macOS 15 prints lowercase pid= — the old case-sensitive regex matched NOTHING, so every verdict read not-confirmed even on success), every retry miss is logged with the open status and raw probe output, the confirmed path logs too, and the final notification names 请手动打开应用 when the relaunch is unconfirmed. Spec: update.test.mjs ×2 (scrub law, pid matcher) plus test-darwin-install.sh leg 2 — a probe bundle whose CFBundleExecutable dumps its launch environment, reproducing the leak red pre-fix |
| D17 | `linux-close-quits.patch` | `apps/desktop/src/main.ts` + `apps/desktop/tests/main-startup.spec.ts` | Linux close-quits: the window close (X) handler gains a `process.platform === 'linux'` branch that routes `app.quit()` instead of the official hide-to-background — the design has no return channel on Linux (tray and background notice are win32-only, the Dock is darwin-only), so a hidden window read as a dead window with resident processes that the upgrade chain's pgrep kept hitting. The quit goes through the application's own quit chain, so the active/scheduled-task confirmation still asks before stopping (session-end/installer/restart bypasses unchanged); Windows and macOS keep the official close-to-background semantics. Spec: three Linux cases (no-tasks close quits via the chain, active-tasks close asks and a cancelled ask keeps running with a re-ask on the next close, approved ask stops the Host). Dies the day the upstream ships a Linux tray or its own close-exits semantics for platforms without a return channel. |
| D18 | `mac-cross-build.patch` | 4 files (`apps/desktop/scripts/package-target.ts`, `apps/desktop/scripts/prepare-dsh.ts`, `apps/desktop/scripts/smoke-packaged-runtime.ts`, `apps/desktop/scripts/prepare-runtime.ts`; package-target already in the set via D9, the others via D1/D6) | mac-arm64 cross-build from an Intel Mac, env-gated (`AISHELL_CROSS_MAC_ARM64=1`; cli.mjs sets it automatically for a mac-arm64 target on a darwin-x64 host): the native-host gate admits the opt-in cross with a loud warn (default still hard-fail — fail closed); the runtime project's pnpm-workspace.yaml gains `supportedArchitectures` (APPENDED after the lockfile verifications, before the frozen install — rev3: a bare-settings overwrite dropped the staged patchedDependencies/overrides and the patch-hash verify failed) so the target arch's optional platform packages (sharp, koffi, sherpa-onnx, node-addon-*, libreoffice-kit) link into the project the materialize step copies — pnpm 11 reads this setting from pnpm-workspace.yaml only, a `.npmrc` is ignored (verified 2026-10-20 against the plugins repo); `runPnpm` drives pnpm with the host node instead of the target-arch Electron (the spawn would die `Bad CPU type` before pnpm even starts); `prepareElectron`'s Node-version probe runs a host-arch copy of the SAME Electron version (rev2 — the first cross run died EBADARCH executing the packaged arm64 binary; the embedded Node version is a release property, identical across arch variants); both execution smokes (prepare-dsh `runtime:smoke`, smoke-packaged-runtime) skip on arch mismatch with a warn while the structural verifies (`verifyDesktopRuntime`, `verify-after-smoke`) keep running. `prepare-command-link`'s clang compile needs no patch — `-arch arm64` is a cross-compile by design, independent of the host arch. The artifact leaves the build machine without ever having executed: **acceptance on Apple Silicon is a release precondition for every cross-cut mac-arm64 build.** Dies the day the official chain grows its own cross-build mode (gate + host-executable pnpm driver + host-arch version probe + target-arch linking + smoke skips all retire together). **2026-11-11 re-cut onto 0.2.2-rc.1**: d76790a had retired the patch with the 0.2.2 rebase (its find-contexts moved), but mac-arm64 is the mac lane's deliverable and the mac builder is an Intel host (owner decision: the arm64 dmg is cross-cut here, not built natively) — so the patch is back, with two adapted hunks in prepare-dsh: the supportedArchitectures append moved to the new verifyDesktopCoreLockfile call's closing seam (the upstream lockfile-verify restructure), and the runtime-smoke skip wraps the win32 write-descriptor block that absorbed the old call site; the other six hunks carried over unchanged (fresh-tag replay 19/19). |
| D19 | `settings-update-button.patch` | 3 files (`apps/desktop/src/aishell-update-bridge.ts` new, `apps/desktop/tests/aishell-update-bridge.spec.ts` new, `apps/desktop/src/main.ts` wiring hunks) | The official Settings-sidebar update indicator (web-owned, upstream-shipped and dormant without an electron-updater feed) is driven by the first-party A3 updater on Linux packaged runs: a bridge class translates the module's `check --json --force` / `download --progress-fd 3` child protocol into the official `DesktopUpdateState` phases and publishes through the existing `publishUpdate` seam (single-writer: the official coordinator's polling is skipped while the bridge is active — no app-update.yml exists here, so every tick would publish a no-packaged-source error and the button would flip to retry). `updatesStatus` reads the bridge, `updatesOpen` routes to it (official semantics: available → inline download with real percentages → ready), and a 10-minute background cadence plus a startup pass replaces the official schedule. Reliability laws baked in: busy-phase clicks are swallowed main-process-side (the web's guards are untrusted); the install chain spawns exactly once; startup restores the ready phase from a persisted staging only when the staged version is newer than local AND current against the feed (otherwise the staging is cleared — the button must promise the version the chain installs); app quit SIGTERMs an in-flight download (the module's handler removes its .part); the bridge is fail-open — every async path is wrapped, a bridge defect hides the button, never kills the app; background check failures stay silent, only user-initiated opens surface error phases. Win/mac keep the D14 menu-dialog flow; dev runs are stock. Spec: ten vitest cases (phase walk, busy guards, install-once, silent-vs-manual errors, network classification, staging recovery ×3, fail-open) — 10/10 green; the main-startup baseline stays exactly the recorded 10 red (zero new). Folded into the same patch: the D14 repair (the 2026-10-20 win32 rework dropped f25a4042's rev12 About hunks — aboutPanelVersion + always-click menu routing — while keeping the spec hunk that expected them, leaving one baseline-EXTERNAL red; restored, bringing the spec back to the recorded set) lives in `first-party-update-menu.patch` itself. Dies the day the official base ships its own indicator drivable by an external feed (then the bridge retires and the module speaks the official protocol directly). |

| RETIRED | ~~D20~~ `desktop-cookie-header-slim.patch` (deleted 2026-11-14, base 0.2.2-rc.3) | the desktop cookie layer | Was the desktop sending EXACTLY the live session cookie and sweeps the stale jar. Root cause (field incident 2026-10-22, strace-proven): the official cookie name embeds hash(host:PORT) — designed so one Harness home runs multiple fixed-port `dsh web` services without cookie collisions — but the desktop host binds an OS-picked RANDOM port (`--port 0`), so every launch mints a NEW name; the welcome callback joined the WHOLE Electron jar into one Cookie header, and a test machine's dense relaunch cycle accumulated 71 cookies ≈ 12KB → the Host answered HTTP 431 (Request Header Fields Too Large), which the main process misreported as "Web authentication failed" (the app then shut the Host down cleanly). The fix touches only the DESKTOP layer: the callback filters the jar to the one name the current authority owns (derivation replicated verbatim from the official cookieName law in the new pure module), and a best-effort launch sweep removes every OTHER dsh-auth-* leftover so an accumulated jar self-heals on the first post-upgrade launch instead of waiting 30 days of expiry. CLI and browser-Web keep the official naming and its multi-port coexistence untouched — zero changes to browser-auth.ts or any shared code. VS Code validated the fixed-name form at scale; Jupyter's authority-named form works only with fixed ports + invalid-cookie clearing (both absent here). Spec: 6 cases (official-law cross-check, port distinctness, path/query invariance, https audience, filter law, 71-cookie accumulation bound). Dies the day the official base fixes the accumulation (fixed name, jar sweep, or per-request cookie selection) — then the desktop layer reverts to stock. RETIRED because 0.2.2-rc.3 absorbed the whole capability upstream: authenticateWebHost now returns ONE cookie (no jar join), removeLegacyHostCookies sweeps every dsh-auth-* leftover for the hostname (the comment even names "earlier releases"), and set-cookie is withheld from the renderer jar — the incident class the patch existed for is closed by the base itself. The patch file is deleted; the chain is 20 patches. The retired-patch law still applies: a residue sweep proved the worktree clean (the surgery reverted the partially-applied files before commit). |
| D22 | `deeplink-host-delivery.patch` | 10 files (4 new: `apps/desktop/src/aishell-deeplink.ts`, `apps/desktop-host/src/deep-links.ts`, `apps/desktop/tests/aishell-deeplink.spec.ts`, `apps/desktop-host/tests/deep-links.spec.ts`; 6 wired: `apps/desktop/src/main.ts`, `apps/desktop/src/single-instance.ts`, `apps/desktop/src/host-process.ts`, `apps/desktop-host/src/index.ts`, `apps/desktop/scripts/electron-builder-config.mjs`, `apps/desktop/tests/single-instance.spec.ts`) | Deep-link host delivery (task 11-12-deeplink-host-delivery, child A `11-12-deeplink-host-pipeline`): every HOST-side obligation of the aishell:// deep-link contract, with the socket fast path (contract §12, adopted). The host DELIVERS, never parses — `new URL()` appears in no host file (grep-enforced); the raw URL string passes unmodified through every hop to `ctx.deepLinks.deliver(raw)` (the aishell-dsh-deeplink plugin, in the plugins repo, owns everything after that — D2 ruling). Main process: `setAsDefaultProtocolClient('aishell', execPath, ['--open-url','--'])` with the exec args, called ONLY when NOT packaged-Linux (design §10.1 registration-authority ruling — install.sh's helper-pointing .desktop entry is the sole authority there; runtime registration would steal the xdg default back to the bare binary and downgrade the socket fast path on every start); `open-url` moved to module scope under `will-finish-launching` (macOS early events; the `aishell://open` literal keeps focus-only dead-code behavior, D1 ruling); `second-instance` argv scan (kept as the cold-start-race fallback); cold-start `process.argv` scan; the socket listener binds `$XDG_RUNTIME_DIR/aishell-deeplink.sock` (~/.cache/aishell 0700 fallback, WSL edge) on Linux-packaged runs, unlink-before-bind, line-delimited URLs, EADDRINUSE-after-unlink → log+skip, dispose on quit; `deliverToHost` stashes `pendingDeepLink` LAST-wins (frozen) and flushes once on Host readiness. Host child: the `process.on('message')` dispatch gains the `{type:'deep-link', url}` branch (contract §5.5 shape verbatim); a bounded queue (cap 16, drop-oldest, family-only warn — D3/D4 refinements) holds URLs until the `deepLinks` service appears, then drains. Single-instance loser: `exit(0)` not `quit()` (contract §5.4 — module-scope-proof against future before-quit dialogs; the loser is a delivery-only process). electron-builder `protocols:` declares `aishell` (identity-isolation: each app owns its scheme; mac Info.plist is build-time authority there). Spec surfaces: 17 main-process cases (findUrl multi-arg/no-URL/mid-args/foreign-scheme, family-label log discipline incl. hostile strings + the env-tiered both-branch pair, hub stash/flush-once/LAST/re-stash, socket listener against REAL net sockets — line delivery incl. partial-line reassembly, non-scheme drop with env-tiered log asserted both ways, stale-file unlink-before-bind, EADDRINUSE skip via a unlink-refusing platform double, XDG fallback 0700) + 6 Host-child cases (queue/drain, direct delivery, raw-string forwarding, cap-16 drop-oldest, malformed label, env-tiered queue-drop warn both branches) + the rewritten single-instance spec (exit(0) never quit; argv forwarded verbatim). Second VM round (2026-11-14, the t023test.3 share-plugin session): focus gains force-summon semantics — a visible-but-unentered window (fresh install, credential state left enteredWorkspace false) still skipped focus on every warm deep link; the no-peek guard is upstream privacy design (startup/sign-out), correct for menu/tray callers but wrong for a link the user explicitly clicked. focusPrimaryWindow(force) bypasses the guard only on the deep-link paths (socket + open-url, both pass true); navigation callers keep the guard. VM acceptance round (2026-11-13): focus-before-deliver — the socket fast path and the open-url non-literal branch called deliverDeepLink() without focusPrimaryWindow(), so a warm click delivered the preview BEHIND the dispatching browser (contract §10 case 3's raise requirement). Both paths now focus then deliver; the socket spec asserts the call order. Check-round fixes (2026-11-12): the delivery hub moved to MODULE SCOPE — a module-scope noop placeholder dropped cold-start argv URLs and macOS pre-ready open-url events before main() ran (buffer #1 must cover module-load → Host-ready, contract §6.3); drop evidence became env-tiered per design §8 D3 (dev appends the raw URL, production stays family-only — both branches unit-asserted). Dist-repo counterparts (no patch): `builder/launcher/aishell-deeplink-helper` + `handler.mjs` (the .desktop Exec target; socket hit = warm delivery, miss = spawn app with URL on argv), `builder/launcher/test-deeplink-handler.mjs` (release check item 14), install.sh's `aishell-url-handler.desktop` (NoDisplay, MimeType=x-scheme-handler/aishell, Exec → helper), uninstall.sh symmetry, cli.mjs staging. Real OS dispatch is VM-only (the parent's AC12-14 matrix) — unit tests cover the logic against real net sockets. Dies the day the official base ships its own deep-link delivery chain (scheme registration + argv/open-url/second-instance entry points + Host IPC + a deepLinks service seam) — then the host side reverts to stock and the plugin contract speaks to the official seam. |
| RETIRED | ~~D21~~ `scheduler-symbol.patch` (deleted 2026-11-10, base 0.2.2-rc.1) | `packages/core/tools/src/index.ts` | Was the cross-instance scheduler key: `TOOL_RUNTIME_SCHEDULER` as `Symbol.for('@deepseek-ai/dsh-tools.scheduler')` so the asar copy and the disk-tree copy of dsh-tools resolve the same registration key (the 0.0.1 field incident: `Symbol()` per-instance keys made `ctx.tools[TOOL_RUNTIME_SCHEDULER]` read undefined across the two module copies and every tool call died at `agent-loop startCall`). Retired because the 0.2.2-rc.1 upstream removed `TOOL_RUNTIME_SCHEDULER` from `packages/core/tools/src/index.ts` entirely — the patch's find-context no longer exists on this base, and the worktree carries no residue (verified: grep for the const and the registry string over the worktree's tools source returns nothing; the 0.0.2→0.0.3 chain replay with D21 dropped from the list applies 19/19). The row number is not reused. The retired-patch law still applies to any FUTURE retirement: reverse the hunks in the keep worktree and prove it with the replay diff stat — this retirement needed no reversal because the 0.2.2 rebase never carried the hunk forward (upstream's own deletion consumed it). |


(D12 rev3 + rebase merge audit, 2026-10-22: 53 files / 2107 insertions / 199
deletions — with `git add -N` on the three new files so they appear in the
stat, the audit convention every prior new-file patch followed. Over the
D19-rev4 chain (51/2062/−191) the delta is the union of the two rev2 lines
merged by rebase: the remote NSIS self-detection fix (+20 in
installer.nsh/aishell-path.nsh) + the remote D15 win32 upgrade-spawn recut
(+13 in main.ts) + the local rev3 (menu-item deletion, spec/snapshot
re-records, D14 launcher entry). Fresh-tag apply: 19 applied, 0 skipped;
the walk verified the merged chain end-to-end and the spec baseline stays
8 red / zero new.)

(D7 CLI-scope widening audit, 2026-11-09: 58 files / 1659 insertions / 214
deletions vs the tag — over the 2026-11-05 record (57/1617/213) the delta is
exactly the widening's increment: `apps/cli/src/plugin.ts` +42/−1 (the
`refuseProtectedPluginCommand` decision function + the `runPlugin` entry
guard) and its spec file `apps/cli/tests/plugin-scope.spec.ts` (109 lines,
a NEW file shipped as a `new file mode` segment INSIDE the patch — the same
convention as D12's aishell-path.nsh and D19/D20's module+spec segments —
invisible to the plain `git diff --stat` because the keep worktree carries
new patch files untracked; the release.sh count of 58 = the tracked 60-file
diff minus the two brand PNGs). The two existing D7 files' hunks are
byte-identical to the previous patch (their index blobs unchanged:
6734d2872b, 77be2faf9f). The guard treats EVERY non-flag argument as a
target and scans a flag's separate value: a first-positional-only check left
pnpm's legal multi-operand (`remove a b`) and flag-first (`remove --dev
<name>`) forms unrefused, and the check-agent audit closed both — the spec's
refusal table covers them. Verified: fresh-rc.5 chain replay 20 applied /
0 skipped, idempotent rerun 0/20, end-state diff 58/1659/−214, the four D7
files byte-compared identical to the keep worktree; keep worktree
`git apply --check --reverse` clean; patch grep
`claude|anthropic|/tmp/|/root/` zero matches; plugin-scope.spec 25/25 green
(`env -u ELECTRON_RUN_AS_NODE vitest run apps/cli/tests/plugin-scope.spec.ts
--project=thread-safe`), plugin.spec 22/22 green (no regression in the
command's existing behavior, the version-exemption flow included),
manager.spec 108/108 green, `tsc --noEmit` clean on apps/cli and
plugin-manager. The live-profile acceptance (the CLI `remove` refusal on a
product name, a community `remove` still working, on a real installation) is
a release precondition for the build that first carries this widening —
recorded with the build evidence when it runs.)
(D16 rev2 audit, 2026-10-22 fullscreen black-screen fix: 55 files / 2254 insertions / 206 deletions — the +1 file / +17 / −5 over the merged pre-rev2 state is the overlay's `fullscreenable: false` + its comment and the spec joining the patch's file set (the fullscreenable assertion + the three fixture repairs). That pre-rev2 state itself measured 54 files / 2237 / −201 — the D19 rev5 record above (51/2223/−191, "53 files there") predates the merge commit's D9 tar fix (`prepare-package-set.ts`, +1 file / +14 / −10) and was never re-measured after it; this audit re-measures the full merged chain so AC9 holds again. Sequence apply 19/0 on the fresh swap, idempotent rerun 0/19, update-overlay.spec 6/6 green (the stock file ran 0-for-6 under rev1's source — the harness debt is now repaired and recorded in the D16 row), main-startup exactly the 8-red baseline (7 brand + 1 welcome) with 131 green, tsc zero errors, patch grep clean, byte-compare of all three files against the pinned pre-D16-sequence export worktree identical.)

(D16 rev3 audit, 2026-10-23 changelog-scroll layout fix: 59 files / 2424 insertions / 212 deletions, `git add -N` on the FIVE new files (aishell-path.nsh, aishell-update-bridge.ts/.spec.ts, desktop-cookie-slim.ts/.spec.ts) per the audit convention. Over the D20-landing state the delta is exactly rev3's two newly-owned files: `renderer/update-dialog.css` (+5/−4: main becomes a flex column with `overflow: hidden`, `#detail` gains `flex: 1 1 auto; min-height: 0; max-height: min(420px, 50vh); overflow-y: auto`, `#actions`/header/details become `flex: none` replacing the sticky-bottom hack) and `renderer/update-dialog.js` (+1: `#detail`'s scrollTop resets on every render alongside the card's). The bug: the update-available dialog's changelog detail had NO height constraint — 15+ feed lines stretched the whole card toward its viewport-relative max-height and the scroll lived on the CARD (menu-copy at top scrolled away with it); the fix pins the scroll INSIDE the detail block, so the card stays at natural height (measured on Windows/Electron 44.7 with a stub-fed 18-line changelog: card 718px→634px, detail 400px viewport over 484px content scrolling bidirectionally on real wheel input, 立即升级/暂不 buttons always visible and click-responsive at scroll-bottom, technical-details `<pre>` keeps its own 180px/30vh cap and internal scroll — shrinks #detail via flex instead of overflowing, short no-changelog dialog byte-identical at 224px). Evidence: builder/out/verify-evidence-d16rev3/ (before/after/short PNGs). Export shape per §5: pinned pre-D16-sequence commit (tag + the 19 patches before D16 in apply.sh's list, D15 rev14 included) + old D16 + the two edits, `git diff` of the five files; the three old files' index-base blobs match rev2's exactly. Fresh-tag apply 20/0, idempotent rerun 0/20, update-overlay.spec 6/6 green, main-startup exactly the recorded 8 red (7 menu/brand + 1 welcome-recovery) with 131 green, `tsc -p tsconfig.host.json` clean (renderer css/js are outside every tsconfig's scope; tsconfig.client.json's 648 errors reproduce identically without the patch — pre-existing official-base client-codegen debt, not chain content), patch grep clean. Linux inherits the same CSS — re-verified on the Linux side when its chain re-checks.)

(D19 rev5 audit, 2026-10-22 flicker guard: 51 files / 2223 insertions / 191 deletions in the shared tree (53 files there — the delta over rev4 is the bridge guard + its spec test; the sibling session's fixture edits ride the same sequence). rev5: known-outcome states (available, ready) hold against background triggers; rev6 (second field report, same day): idle/error also needed the official schedule's DEADLINE throttle — a dialog-close focus burst ran the phase machine at event rate (idle→checking→idle per close, the button blinking into existence), because rev5 only froze known outcomes. The bridge now ports the official nextCheck law: background triggers (focus/timer) honor a 60s monotonic floor; manual opens bypass it, exactly as the official force flag does. The module's cache TTL keeps gating the network ask; this gates the phase flip — the official window-on-focus hook fires on every dialog close, and a re-check there flipped the button to checking and back with zero information gain (field report: closing the About or Check-for-Updates dialog made the 新版本 button blink 正在检查更新…). The official coordinator holds its candidate; the bridge now holds its known states — only idle/error still re-check on focus/timer, and the background TIMER keeps refreshing through the module cache TTL. Prior rev4 audit read 51/2062/191 — with `git add -N` on the three new files so they appear in the stat, the audit convention every prior new-file patch followed. The +631/+3 over the D18-carried state (48/891/−186 at the win32 merge, measured 48/1020/−188 with the repaired D14) is the bridge module (~260 lines) + its spec (~230) + the five main.ts wiring hunks + the D14 About repair folded into the same change set.)

(D15 rev14 audit, 2026-10-22 changelog task, rebased onto the D12-rev3 line: 53 files / 2195 insertions / 199 deletions — the +88/+0 over the D12-rev3 record (53/2107/199) is D15's changelog increment: two locale keys (updateWhatsNew en+zh with comments), the AishellCheckResult.changelog type widening, the dialog detail construction (one replaced line + one new const pair), and the spec's menuCheckClickZh helper + changelogDialog driver + four cases. Sequence apply 19/0, idempotent rerun 0/19, main-startup exactly the recorded 10 red plus the four new green, tsc zero, patch grep clean. Exported from a pinned pre-D15-sequence worktree: the first export attempt diffed against the TAG instead (dragging D6-brand hunks into the patch — the forward-check on the pre-D15 sequence caught it) and the second against the prior-D full state (an increment, not a full patch — the index-base mismatch against the recorded 8006e14bca blob gave it away); the correct base is tag + the 14 patches before D15 in apply.sh's list, + old D15, then the four edits, then `git diff` of the three files.)

Audit check (AC9): after `apply.sh`, `git -C <worktree> diff --stat` must equal the
table's file set — nothing more, nothing less. The patch list is one list for both
platforms (D7 is platform-independent product logic; the packaging patches
linux-support and windows-brand both apply on either chain's worktree). Verified:
with the full 17-patch chain on dsh-v0.2.1-rc.2 (fresh-tag apply, 2026-10-20,
mac-adaptation rev: D1's three unsigned-guard widenings + appId + smoke mac name,
D6/D14's extraResources gates widened to `(packagesWindows || packagesMacOS)`,
D15's launcher existsSync guard + locale fallback; D15 win32 upgrade hunk rev,
2026-10-20: the 下载更新 action gains a `process.platform === 'win32'` branch
that fronts task protection — `host.updateTasks('inspect'/'lock')` +
`platformView.closeAndWait()` + `backend.stop()` mirroring the official
beforeRestart hook (main.ts:591-638) — BEFORE spawning
`cmd.exe /c aishell.cmd upgrade` detached with `AISHELL_UPGRADE_ACK=1`; the
else branch keeps the Linux/mac path unchanged): 48 files changed,
838 insertions(+), 175 deletions(-), plus one new file's numstat:
`apps/desktop/installer/aishell-path.nsh` (151 insertions, 0 deletions).
(rev12 audit, 2026-10-20 mac-x64 first build, same day: 48 files / 801
insertions / 179 deletions — the +14/+4 delta over the mac-adaptation audit
is D15 rev12: the About item routes to the dist dialog on every platform
(mac's role:'about' system panel reported the base version 0.2.1-rc.2), the
setAboutPanelOptions applicationVersion reads the A3 aishell-version file,
and the darwin spec assertion follows; fresh-tag full-chain replay, all 17
patches clean, byte-verified against the build worktree.)
(D18 audit, 2026-10-20 mac-arm64 cross-build wiring, same day: 48 files /
891 insertions / 186 deletions — the +90/+7 delta over the rev12 audit is
exactly D18's four files (package-target +13/-1, prepare-dsh +46/-4,
prepare-runtime +22/-2, smoke-packaged-runtime +10/-2; cumulative numstat
57/9, 47/4, 22/2, 18/5);
fresh-tag full-chain replay 18/18 clean, byte-verified against the build
worktree modulo the three swapped icon PNGs, and the worktree passes the
repo typecheck gates 5/5. rev1 measured 48/851/184 (+50/+5, three files);
rev2 adds the prepare-runtime host-arch Node-version probe after the first
cross run died EBADARCH executing the packaged arm64 Electron; rev3 fixes
the runtime-project yaml write — rev2 OVERWROTE the pnpm-workspace.yaml
that prepareRuntimePatches had just staged patchedDependencies + overrides
into, so the lockfile came out patchless and the patch-hash verify failed
(second cross run). The setting is now APPENDED after the lockfile
verifications and before the frozen install: the verifies see the exact
official lockfile, --frozen-lockfile links both arches — lockfiles are
arch-complete by default, and a frozen install with the setting widened
re-links without drift, verified against the plugins repo the same day.
rev4 points DSH_DESKTOP_NODE_EXECUTABLE at the host node on cross — the
runtime/bin shim execs it for install-time scripts (node-pty prebuild,
koffi cnoke) and the target-arch Electron died `Bad CPU type` (third cross
run). Safe because the scripts' products never enter the artifact: the
load paths are the arch-variant packages themselves, linked by the widened
setting and trimmed to the target by the materialize filter.)
(rev13 audit, 2026-10-21 macOS in-app upgrade, merged with the remote line's
win32 upgrade path and rebased onto the D19 landing: 51 files / 1997
insertions / 191 deletions (with `git add -N` on the three new files, the
audit convention) — the D19-landing record (51/1700/188) plus our D15's
delta over the remote D15 (+297/+3: the macOS in-app chain + the win32
stripped-artifact guard); cumulative D15 numstat main.ts 343/10, locale.ts
10/0, main-startup.spec.ts 169/2; fresh-tag full-chain replay 19/19 clean
(D-set apply: 19 applied, 0 skipped; idempotent rerun 0/19). Spec on the
full-chain worktree: 10 failed / 125 passed — the 10 are exactly the
documented baseline (9 menu/brand-family + 1 D3 welcome-recovery), the four
new rev13 tests green (each also verified by name filter), D16/D17's tests
unaffected, and D19's bridge spec 10/10 green. tsc -p tsconfig.host.json +
tsconfig -p tsconfig.client.json
clean — the -p AGGREGATE form, not -b: the first alpha.35 build died in
the official chain's host aggregate check on three unused symbols in the
spec (existsSync import + two handler params) that the law's own
`tsc -b tsconfig.host.json` never saw (-b builds the referenced projects,
the tests file set rides only the -p aggregate). Lesson recorded: a patch
touching apps/desktop/tests/ must be verified with `tsc -p
tsconfig.host.json` before build. That exact trap recurred in the D19
landing: its spec imported `AishellProgressLine` while the bridge declared
the interface locally (visible only to -p; the landing's own -b validation
passed) — repaired in the same rebase by exporting the interface from
settings-update-button.patch (one word; bridge spec stays 10/10). The
module-side darwin state-dir fix +
darwin-install subcommand live in builder/update/aishell-update.mjs with
their own standalone test (builder/update/test-darwin-install.sh, real
hdiutil against a fake dmg — PASS).)
(Prior rc.2 audit, 2026-10-19: 48/764/174 — the +23/+1 delta is exactly the
four reworked patches' increments, measured per file: W1's guard + comment +2
(electron-builder-config), W2/W3's guard widenings and the smoke mac-name fix
are in-place line rewrites (zero net), W4 appId +1/+1
(desktop-package-environment), D6/D14 gate widenings with their comment
expansions +3 (electron-builder-config), D15's existsSync guard +11 (main.ts)
plus en/zh locale keys +6 (locale.ts). The 2026-10-20 win32 hunk adds +51
insertions to main.ts — the task-protection fronting + cmd.exe spawn branch;
file count unchanged.)
Idempotent rerun: 0 applied, 18 skipped. File-set provenance: D1's 22
(packaging chain + platform types) + D2/D3/D4/D5's source files + D6's 6 + D7's four
(`packages/boot/plugin-manager/src/index.ts`,
`packages/client/ui-plugin-manager/src/client/PluginManagerPage.tsx`, and —
since the CLI-scope widening, 2026-11-09 — `apps/cli/src/plugin.ts` plus its
spec file `apps/cli/tests/plugin-scope.spec.ts`, both shipped inside the
patch, the spec untracked in the keep worktree like every new patch file) + D8's
`apps/desktop/src/main.ts` + D10's
`apps/desktop/tests/main-startup.spec.ts` (36 insertions, 0 deletions after the
D11-era slim) + D11's `apps/desktop/src/preload-windows.ts` (3 insertions,
3 deletions) and `apps/desktop/src/windows-layout.ts` (10 insertions, 2
deletions)
(D11 also edits main.ts and the spec, files already in the set)
+ D12's `apps/desktop/installer/aishell-path.nsh` (new file; the other
three D12 files — main.ts, prepare-cli.ts, installer.nsh — are already counted
under their earlier patches)
+ D13's five new connection-src files
(`packages/client/connection/src/browser-auth.ts`, `api-request-trust.ts`,
`rpc-host.ts`, `index.ts`, `client/index.ts`) and six web-app files already in
no earlier patch's set but D13 introduces
(`packages/bundle/web-app/src/startup.ts`, `index.ts`, `cordis.patch.yml` +
the three test files). apply.sh aborts loud on a pristine-tag worktree if any
patch's forward-check fails (the silent-skip that lost D7 from the Windows list
and D6's locale hunk in alpha.2 is closed by that guard plus `.gitattributes`
pinning `*.patch`/`apply.sh` to LF).
Deletion path (A4 direction): each of D1–D5 dies alone the day the official base provides
its capability (Linux support → D1; an official preinstall hook → D5; D4 already died
this way on 2026-11-04, by product decision rather than base absorption — session
feedback was turned on and the master switch deleted). D6 is different — it is a
permanent branding patch: the strings, locale, welcome wordmark, and smoke exe name are
the distribution's identity, and the extraResources payload seam retires only when an
official preinstall hook lands (then D6 loses its extraResources hunk but keeps the
brand hunks). D7 dies the day the official base offers an ambient hidden/internal
bundle class (its CLI-scope guard retires with it — the same law at the same
surfaces). D8 is permanent for the same reason as D6: the single-instance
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
(an NSIS PATH registration in `customInstall` + a menu-less model) that is
SWAP-SAFE — i.e. the PATH entry lives outside the install tree (or the install
no longer swaps the dir) — then the gate narrowing, the `aishell.cmd` rename,
the PATH macros, and the rev5 shim all retire in favor of the upstream's own
install-time command registration.
D13 dies the day the upstream ships an official proxy-auth mode (a built-in flag
that skips cookie auth + the browser fence under a trusted reverse proxy), or
when the Workspace deployment moves to a proxy that preserves `Set-Cookie`
headers — then the conditional gate retires entirely and the unconditional
short-circuit the environment patches used is no longer needed.
