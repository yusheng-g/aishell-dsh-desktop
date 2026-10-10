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

- `@@ -313,6` telemetry env line → `telemetry.patch` (D4)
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
6. `grep -n DSH_TELEMETRY_DISABLED apps/desktop/src/main.ts` → exactly one insertion
   at line 321.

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
