# A1 Phase 0–1 build notes

## External alignment (2026-10-09)

While Phase 1 was being authored, the patch-authoring worktree `/tmp/dset-build` was
updated outside this session (per the harness's on-disk-change notices: project-manager.ts,
main.ts, welcome-api.ts, home-paths/src/index.ts). The changes were directionally identical
to this task's design — D5 with `app.isPackaged` guard and default/preinstall dual-export
compat, richer compliance comments on D2–D4 — evidently a colleague-session alignment pass
on the same seam. Decision: **adopt the worktree state as the golden D-set** and export
the patches from it (better guard semantics than the first-draft D5), rather than
overwriting with the earlier draft. The exported patches and the applied worktree are
byte-identical by construction.

## Patch slicing detail

`apps/desktop/src/main.ts` carries hunks belonging to two different D-points:

- `@@ -313,6` telemetry env line → `telemetry.patch` (D4) — patch deleted 2026-11-04
  (session feedback enabled by product decision; see MANIFEST's RETIRED row)
- `@@ -438 / -925 / -1294` Linux platform branches → `linux-support.patch` (D1)

Hunks were split with a per-hunk filter (`/tmp/split-hunks.py`, throwaway) so each patch
stays single-purpose. D1 therefore touches 21 files including 3 src files
(main.ts platform hunks, mandatory-update-policy.ts, platform-view.ts) — the manifest
table records it as "packaging chain + platform types".

## Verification evidence (Phase 1 exit)

1. `bash builder/dset/apply.sh /root/project/deepseek-harness` from scratch: 5 patches
   apply in order, 24 files changed, 119 insertions(+), 50 deletions(-).
2. Idempotent rerun: all 5 patches detected as already applied (reverse-check), no-op.
3. Coverage audit: `git diff --numstat` filename set == union of the 5 patches' files,
   exactly (first attempt with `--stat` produced a false mismatch from ellipsized names —
   use `--numstat`).
4. apps/desktop project `tsc --noEmit`: exit 0.
5. packages/credentials/deepseek-account (D1-touched): patched vs pristine-tag error
   sets are identical after path normalization (10 pre-existing TS6305 reference-build
   errors each, zero new). Same class verified for deepseek-account-platform.
6. (Historical, ex-D4 telemetry hunk — retired 2026-11-04, see MANIFEST's RETIRED row.)
   The retired hunk once required exactly one `DSH_TELEMETRY_DISABLED` insertion in
   apps/desktop/src/main.ts; today the string must yield ZERO hits there, and the
   verify batteries fail any packaged lib/main.js that carries it.

## apply.sh fix log

- First draft's idempotence branch was self-contradictory (required a *clean* diff on a
  patched worktree, then still ran `worktree add`); rewritten with arg parsing + tag-sha
  reuse guard + reverse-check skip. Verified both paths (fresh + rerun).

## Carry-forward

- The 42-package offline experiment tree uses `link:` deps to the plugins repo
  (dev shape); Phase 2's closure generator converts to `file:` tgz specs — the
  payload manifest is the single contract between builder and preinstaller.
- Phase 3 note: worktree `pnpm install` needed `COREPACK_NPM_REGISTRY` mirror env
  (3 s with npmmirror; plain registry untested — China network).

## Post-welcome-fix round (2026-10-09 late)

- D3 expanded beyond needsWelcome=false: `openInitialWindow` now reads only the
  locale preference (`welcomeBackend.readLocalePreference()`, no account/provider
  RPCs) — the full `readWelcomeState()` requires the official account plugin's
  RPCs (account/getState → 404 in our profile) and broke first boot with
  "Web request failed". Found by the user's manual verification; root cause
  probed via direct RPC calls. welcome.patch now carries 2 files (main.ts hunk
  + welcome-api.ts).
- Verified on artifact a2 (`0.1.0-a2+base…`): fresh HOME first launch → Host
  ready, 0 welcome errors, 6 plugins installed, stamp digest 4d6bba01…, second
  launch skips preinstall.
- Build environment notes: primary-runtime downloads (nodejs.org, github.com)
  bypass mirrors — prefetch into `.desktop-build/downloads/<sha256>` (cache hit
  skips network; verified byte-identical from Huawei Cloud node mirror).
- Manual-verification environment pitfalls recorded (WSL2-specific, NOT product
  bugs): xdg-user-dirs missing → default workspace creation fails; zenity
  absent → native directory picker unavailable; no PAM → gnome-keyring default
  collection absent (Secret Service write fails; create via seahorse); WSLg
  compositor can wedge for new windows after `wsl --shutdown` (taskbar icon but
  no window; needs LxssManager restart or wsl --update on the Windows side).

## D7 Windows loss + apply.sh silent-skip (2026-10-13, alpha.2 postmortem)

alpha.2 (0.0.1-alpha.2, win-x64, built 15:34) shipped without D7
(internalize-plugins): the Plugins page showed the `@huaweidevtools/` set with
working on/off switches, and turning a plugin off regressed the product to
vanilla DSH for that session. The same build also lost D6's locale brand hunk
(`lib/main.js` carried 27 "DeepSeek Harness" strings — `aboutMenu`, `startupFailed`,
`welcomeTitle`, etc. — where D6 patches them to "AI Shell").

Two root causes, both in the patch-application layer:

1. **Per-platform patch list drift.** apply.sh carried a two-line conditional:
   Linux got `internalize-plugins`, Windows did not. The f7b86f4 merge
   (2026-10-13 10:11) resolved an apply.sh conflict by taking the Windows branch
   from a pre-alpha.5 state — fef9d0f (10:09) had added `internalize-plugins`
   to the then-single list, but the merge's Windows branch predated that.
   D7 is platform-independent; the fix is a single list for both platforms
   (the per-platform conditional is gone).

2. **Forward-check silent-skip.** Idempotency read "forward-check fails → already
   applied → skip". On a *fresh* tag worktree nothing is already applied, so a
   forward-check failure there can only mean "does not apply" — yet it was
   skipped silently. This is the same mechanism a19df0e recorded for the D5/D8
   loss, and it struck again for D6's locale hunk (the patch file gained the
   locale hunk after an already-partially-applied worktree existed). Two fixes:
   - `.gitattributes` pins `*.patch` and `apply.sh` to LF (CRLF checkout was the
     primary false-failure cause on Windows; the dist repo had `core.autocrlf=true`
     and no `.gitattributes`, so patches hit disk as CRLF while the harness
     worktree is LF — every hunk's context lines mismatched).
   - apply.sh now aborts on a pristine-tag worktree (`FRESH=1`) when a patch's
     forward-check fails, instead of skipping. Existing-worktree reruns keep the
     skip (legitimate idempotency); fresh worktrees fail loud.

Verified after fix (historical record, D=8 era): all eight patches then applied
in order on a pristine `dsh-v0.2.1-alpha.1` worktree — 30 files, 219
insertions(+), 126 deletions(-). Current chain (D=11, 2026-10-14): 11 patches,
33 files, 386 insertions(+), 156 deletions(-) — 378 before D9 grew its Linux
ELF branch (upstream merge 5e1f3c8f), +1 for the D11 comment marker (check
round: the SELF_DRAWN_CHROME JSDoc gained its `AI Shell distribution` line,
and the hunk header missed its +1 — git apply silently dropped the export
line while reporting CLEAN; caught by grepping the applied source, the same
silent-death family as the battery traps above).

## D10/D11 slicing (2026-10-14, linux-chrome-theme task)

D11 (linux-chrome-theme) retires the native Linux menubar; D10 slimmed with it.
main.ts and main-startup.spec.ts each carry hunks for BOTH patches, so the
slicing reference matters (the §"Patch slicing detail" rule generalizes):

- D10-slim is exported against the **D1–D9 state** (pristine + D1–D9), because
  the ORIGINAL D10 diffed that same state. Exporting the slim patch against the
  D1–D10 state instead made the still-kept hunks (context-menu gate, Quit-label
  widening, the `setName` harness repair, the right-click test) invisible as
  "unchanged context" — the fresh chain then silently shipped without them
  (caught by the fresh-apply audit: `linux-menu-i18n` read "skipped" on a
  pristine worktree, i.e. it applied nothing).
- D11 is exported as diff(D10-slim state → final state), both taken from the
  same D1–D9 reference worktree with git's index pinning the intermediate.
- Slicer: throwaway `/tmp/slice-d11.py`; the D1–D9 reference must be a
  committed state (`git add -A && commit`) or `git diff` emits the whole
  uncommitted D-set, not the increment.

Content split (both vs their correct bases):
- D10-slim keeps: context-menu role→label gate (win32 → non-darwin), Quit-label
  widening (now consumed by the in-page 应用 menu on Linux too), the `setName`
  harness repair, the right-click localization test.
- D11 carries: SELF_DRAWN_CHROME gate + all five win32-gate widenings in
  main.ts, preload-windows platform gate, windows-layout module, and the spec
  (linux window-options flip, three new Linux caption tests — windowsMenu
  mapping, windowsAppearance follow, label localization — plus the File-menu
  test deparametrized to darwin-only and the caption test replacing the
  removed menubar test).

## D17 slicing (2026-10-17, linux-close-quits task)

- D15/D16 were already taken by other sessions (first-party-update-menu,
  dialog-lifecycle) — this patch is D17. The first export attempt baked the
  D17 edit into the "baseline" commit (lefthook rejected the commit but the
  `git add -A` had already staged everything); redone by revert-in-place →
  commit pure D16 → restore → `git diff HEAD` two-file increment (70 lines).
- Fresh-apply audit: 17/17 on a pristine tag worktree
  (/tmp/d17-fresh-verify), D17 marker present in both files; idempotent rerun
  reads 17 skipped. Whole-chain stat vs tag: 50 files, 782(+), 198(-).
- Spec baseline note: the D-set-state failure baseline for
  main-startup.spec.ts is now TEN (9 menu/brand + 1 D3 welcome-recovery) —
  the journal's "8" dates from the D10 era; verified by exact-block removal
  of the D17 cases (10 failed with them removed, 10 failed + 3 new passing
  with them restored).
