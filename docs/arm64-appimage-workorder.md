# Work order — linux-arm64 AppImage lane

> Audience: the engineer building the `linux-arm64` package on the arm64 machine.
> Baseline: `aishell-dsh-desktop` branch `twb` at `eddb7199` (2026-12-21).
> Line numbers below refer to that commit; re-derive them if the tree has moved.

## 0. Goal

The 0.0.10 Linux x64 product moved from `tar.gz` to the official 0.3.0
AppImage lane. This work order extends the same product form to
`linux-arm64`: the Linux arm64 artifact becomes
`ai-shell-linux-arm64.AppImage` (plus the tar-form companion described
below) instead of `ai-shell-linux-arm64.tar.gz`.

Why this is feasible without upstream help:

- Base `dsh-v0.3.0-rc.2` already ships the Linux AppImage target
  (`apps/desktop/scripts/electron-builder-config.mjs`: `linux.target:
  ['AppImage']`, `toolsets: { appimage: '1.0.3' }`, `executableName:
  'deepseek-harness'`).
- The static AppImage toolset `appimage@1.0.3`
  (`appimage-tools-runtime-20251108.tar.gz`) ships both `linux/arm64`
  tools and `runtimes/runtime-arm64` (static-pie aarch64) — verified by
  listing the cached toolset on the x64 machine. The format has no
  arm64 limitation.
- What is missing is our dist-side wiring: today `linux-arm64` is a
  `--dir` (unpacked directory → tar) lane with post-build injection,
  while `linux-x64` rides the chain's sealed AppImage lane with
  pre-pack injection.

Non-goals / boundaries:

- No release decision: version numbers, tags, OBS uploads and the
  `latest` flip stay with the owner. Use a throwaway test version
  (see §5) and no tag.
- No cross-build: the arm64 build and battery run on the arm machine
  (same law as before — the chain executes target binaries).
- The x64 lane must not regress. Every shared file you touch
  (`cli.mjs`, launcher, `install.sh`, `release.sh`, `verify.sh`, the two
  base patches) is exercised by the x64 lane too — the x64 battery must
  be re-run on an x64 machine before release.

## 1. Read first

1. `docs/spec/base-upgrade-law.md` — especially the form-migration law
   (transport-form generation change: the executing bytes are the OLD
   install's upgrade chain and update module; the remedy is serving the
   old form's name with an equivalent artifact — the tar-form companion —
   in the version directory AND latest/, with the feed advertising the
   companion as its url while it exists; the current launcher keys its
   unpack on the staged file's suffix).
2. `docs/spec/release-pipeline.md` — artifact names, the stand-in shape,
   the battery contract, the sealed-asar `--fast` refusal, the
   verifier-is-not-the-builder rule (a widened assertion needs the
   commit message to justify the mis-measurement).
3. `docs/spec/dset-patch-law.md` — how D-set patches are authored and
   re-cut (`builder/dset/export.sh`; never hand-edit hunk headers;
   full-chain replay must be byte-identical; MANIFEST audit numbers
   updated). The `.trellis/spec/` mirror and `docs/spec/` must stay in
   sync — `bash builder/release/spec-sync.sh` must print 0 failures.
4. `docs/arm64-build-guide.md` — the arm64 machine setup (openEuler
   22.03, Node 24, pnpm, Electron runtime libs, cold-cache prefetch,
   closure musl/arm64 pitfalls). Some sections still describe the
   tar-era; update what this task changes.
5. `builder/BUILD-LINUX.md` — the Linux build lane overview.

## 2. What the arm64 lane looks like today (inventory)

Each row is a site that knows the arm64 lane is the tar/`--dir` lane.

Base patches (`builder/dset/`):

| Patch | Site | Today |
|---|---|---|
| `linux-support.patch` | `apps/desktop/package.json` | adds `package:linux:arm64` → `package-target.ts linux-arm64 --dir` (x64 has non-dir `package:linux:x64` + `:dir`) |
| `linux-support.patch` | `package-target.ts` | `TARGETS['linux-arm64']` = `{ platform: 'linux', arch: 'arm64', builderPlatform: '--linux', builderArch: '--arm64' }`; guards in desktop-upload-plan / retain-desktop-ci / desktop-edgeone throw for linux-arm64 |
| `linux-support.patch` | `electron-builder-config.mjs` | unsigned-build guard allows linux |
| `mandatory-policy-off.patch` | `electron-builder-config.mjs` | `packagesLinuxX64 = resolvedPlatform === 'linux' && resolvedArch === 'x64'` gates the pre-pack `extraResources` seal rows (`aishell-payload`, update source + `aishell-version`, `aishell-launcher` trio, `aishell-cli`) — only x64 rides the seal; arm64 is the unpacked-dir lane with post-build inject |
| `brand-afterpack-swap.patch` | `electron-builder-config.mjs` | `afterPack` brand hook is target/arch-agnostic (env-gated by `AISHELL_BRAND_SWAP_SCRIPT`) — it already runs for arm64 builds |

Dist repo:

| File | Site | Today |
|---|---|---|
| `builder/cli.mjs` | `isSealedTarget` (:92) | excludes `linux-arm64` |
| `builder/cli.mjs` | `CHAIN_FOR_TARGET` (:401) | `linux-arm64` → `package:linux:arm64` (which is `--dir`) |
| `builder/cli.mjs` | pre-chain staging (`:273`, `:548-580`, `:666-673`, `:718-749`) | gated on sealed target / linux-x64 |
| `builder/cli.mjs` | post-build inject + `runAsarBrandSwap` (`:1026-1028`) | arm64 keeps the post-chain path because `--dir` leaves the asar writable |
| `builder/cli.mjs` | `findAppImage` (:489-520) | suffix regex already accepts `-linux-arm64-...AppImage` |
| `builder/cli.mjs` | `renameArtifact` (:927-955) | arm64 branch packs the unpacked dir to `ai-shell-linux-arm64.tar.gz` (normalizing `linux-arm64-unpacked/` → `linux-unpacked/`) |
| `builder/cli.mjs` | `writeFeed` (:1057-1058) | `linux-arm64` → `ai-shell-linux-arm64.tar.gz` |
| `builder/launcher/aishell` | two embedded upgrade chains (:719-731, :974-986) | `TARGET` by `uname -m`; `ARTIFACT` case: `linux-x64` → `.AppImage`, `*)` → `.tar.gz`; the unpack branch `*.AppImage` (:890, :1066) is already form-generic |
| `builder/install/install.sh` | header comments (:20-23, :42-45), `ARTIFACT` map (:283-284) | `linux-arm64` → `.tar.gz`; the `*.AppImage` extraction branch (:354) is already generic |
| `builder/install/uninstall.sh` | kill anchor | already layout-scoped (form-agnostic) |
| `builder/release/release.sh` | `artifact_name()` (:118) | `linux-arm64` → `ai-shell-linux-arm64.tar.gz` |
| `builder/release/release.sh` | `--fast` refusal (:949) | only `linux-x64` refuses (sealed asar in squashfs) |
| `builder/release/release.sh` | `build_spot_checks` (:1171) | AppImage spot-check branch keyed `[ "$target" = "linux-x64" ]`; arm64 falls through to the tar branch |
| `builder/release/release.sh` | battery leg (:1354-1376) | AppImage extraction + companion stand-in staging keyed `linux-x64`; arm64 takes `tar -xzf` |
| `builder/release/release.sh` | previous-version leg (:1400+) | x64 filenames (`ai-shell-linux-x64.*`) |
| `builder/release/release.sh` | manual-mode print for arm64 (:980-997) | describes the tar-era flow |
| `builder/release/audit-feeds.sh` | `FILES` (:35) and the name map (:58-59) | `linux-arm64` → `.tar.gz` |
| `builder/verify/verify.sh` | update scenario (:2438-2485) | arch-aware (host `uname -m` → `UPD_TARGET`); distinguishes the product form (image vs tar, by the AppImage present in the stand-in) from the feed-advertised name. Check it end to end on arm64 |
| `builder/update/*.mjs` | `aishell-update.mjs` target by host | already returns `linux-arm64`; the module reads the feed url — no form hardcode |

## 3. Required changes

### 3.1 Base patches (rev the existing patches; fold-first law — no new patch number)

1. `linux-support.patch` — `apps/desktop/package.json`:
   make `package:linux:arm64` the product (AppImage) lane, mirroring
   x64's `package:linux:x64` (non-dir) and add `package:linux:arm64:dir`
   for the debug `--dir` lane, e.g.:
   - `package:linux:arm64` → `tsx scripts/package-target.ts linux-arm64`
   - `package:linux:arm64:dir` → `tsx scripts/package-target.ts linux-arm64 --dir`
   Update `builder/cli.mjs`'s `CHAIN_FOR_TARGET` row accordingly.
2. `linux-support.patch` / `mandatory-policy-off.patch` —
   `electron-builder-config.mjs`: widen the pre-pack seal guard so the
   arm64 AppImage also seals `aishell-payload`, the update modules +
   `aishell-version`, the `aishell-launcher` trio + handler, and
   `aishell-cli` (the same rows x64 seals through `packagesLinuxX64`).
   Decide and record the guard shape (e.g. seal for every Linux target
   that is not the `--dir` debug lane, or for both Linux arches when
   building the AppImage). Keep the `--dir` debug lane working (it may
   keep post-build inject) or retire its special case explicitly —
   state which in the patch comment.
3. Check `package-target.ts` for the non-dir arm64 path: the official
   packaged smoke runs for unsigned non-dir builds (the skip only
   guards `linux && unsigned && directory`). Run it on arm64; if it
   fails on arm64, do NOT silently skip — root-cause it, and either fix
   it in the official-source patch (with a comment) or record the
   failure with evidence and the decision taken.
4. Re-cut the touched patches with `builder/dset/export.sh` and prove
   the full chain replays byte-identically; update `builder/dset/MANIFEST.md`
   audit numbers; re-run the apply.sh fresh + idempotent checks.

### 3.2 Builder (`builder/cli.mjs`)

- Add `linux-arm64` to `isSealedTarget` (and every sealed-target guard
  that follows from it): pre-chain staging of payload, update identity +
  version, launcher trio, cli-src; no post-chain inject; retire the
  post-build `runAsarBrandSwap` for arm64 (the afterPack hook is the
  only brand pass, same as x64); `injectPayload`/`injectUpdate`/
  `injectLauncher` post-chain paths no-op for arm64.
- `findUnpackedApp`: arm64 AppImage staging dir — verify the directory
  electron-builder leaves beside the image (expected `linux-arm64-unpacked`).
- `renameArtifact`: arm64 branch mirrors the x64 branch — discover the
  chain's AppImage via `findAppImage`, copy to
  `ai-shell-linux-arm64.AppImage`, write the `.sha256` sidecar. ALSO
  emit the tar-form companion `ai-shell-linux-arm64.tar.gz` +
  `.sha256` from the staged unpacked dir beside the image (same tree,
  inner root `linux-unpacked/`), per the form-migration law: tar-era
  arm64 installs' upgrade chains hardcode `ai-shell-linux-arm64.tar.gz`
  and `tar -xzf` it; the companion is the bridge. While it exists the
  feed advertises it as the linux-arm64 url (the version dir and latest/
  carry both forms; the `writeFeed` override block is already generic
  over both Linux targets).
- `writeFeed`: the base list maps `linux-arm64` to
  `ai-shell-linux-arm64.AppImage`; the companion override then takes
  over while the companion exists.
- Update the header/comments that describe the arm64 `--dir` lane.

### 3.3 Launcher (`builder/launcher/aishell`)

- Both embedded upgrade chains: `linux-arm64` now resolves to
  `ai-shell-${TARGET}.AppImage` (keep the per-target case explicit; x64
  and arm64 are both AppImage now).
- Verify each chain step under arm64: staging reuse (`ready.json` file
  name match), `--appimage-extract` + `squashfs-root/*` normalize,
  atomic swap, disk pre-check, pgrep/pkill layout-scoped anchor
  (`.../linux-unpacked/\(@deepseek-aidsh-desktop\|deepseek-harness\)`),
  symlink refresh, desktop entries, deeplink registration.
- Keep the two chain blocks in step (verify.sh is the drift detector).

### 3.4 Installer (`builder/install/install.sh`, `uninstall.sh`)

- `ARTIFACT` map: `linux-arm64` → `ai-shell-linux-arm64.AppImage`.
- Update the header comment (both Linux targets are AppImage now).
- The extraction branch and the rest of the install/uninstall flow are
  form-generic; walk them on the arm machine (§6).

### 3.5 Release / feed scripts

- `release.sh`: `artifact_name` arm64 → AppImage; AppImage
  `build_spot_checks` branch applies to both Linux targets; `--fast`
  refusal extended to `linux-arm64` (and drop the arm64 `--fast` hint);
  battery leg extracts the arm64 AppImage via `--appimage-extract` and
  stages the companion tar in the stand-in exactly like x64; the
  previous-version leg must handle an arm64 tar-form previous build
  (form-aware, both names); manual-mode print updated.
- `audit-feeds.sh`: arm64 filename rows → `.AppImage` (check the
  `refresh-feeds.sh` merge logic still resolves the arm64 target by the
  feed's url).
- `verify.sh`: exercise the update scenario on arm64; fix whatever
  arm64-specific gap surfaces (it was last proven on x64 AppImage). Any
  widened assertion needs the commit-message justification per
  `docs/spec/release-pipeline.md`.

### 3.6 Docs / laws

- `docs/arm64-build-guide.md`: describe the AppImage build lane and any
  new arm64 field lessons you hit (toolset cache, smoke, closure,
  battery). Fix stale references that would mislead the next reader.
- `docs/spec/release-pipeline.md` + `.trellis/spec/backend/release-pipeline.md`:
  the arm64 artifact name / battery lane rows. Keep the two copies in
  sync (`bash builder/release/spec-sync.sh` → 0 failures).
- README pairs (`README.md` / `README.zh.md`) only if user-facing
  wording changes (pair rule).

## 4. Environment notes (arm machine)

Follow `docs/arm64-build-guide.md` §§1-5. Points specific to this task:

- Base repo must carry tag `dsh-v0.3.0-rc.2`; worktree is
  `~/project/aishell-base-worktree` (path as on x64).
- Node 24 / Python / wheels for `linux-arm64` from the base repo's
  `scripts/primary-runtime/lock.json` (never hand-copy; extract by
  script).
- Electron zip: auto via `ELECTRON_MIRROR` (npmmirror).
- AppImage toolset: `toolsets: { appimage: '1.0.3' }` downloads
  `appimage-tools-runtime-20251108.tar.gz` (contains `linux/arm64` +
  `runtimes/runtime-arm64`). `cli.mjs` already defaults
  `ELECTRON_BUILDER_BINARIES_MIRROR` to npmmirror; prefetch into
  `~/.cache/electron-builder/appimage@1.0.3/` on a slow link.
- Plugins repo: `team/main` merged, `pnpm install` on the arm host,
  closure `--target linux-arm64` (watch the arm64/musl keyring store
  trap in the guide §4).
- Before building: x64-sync check (guide §6): fetch `origin/twb`, ff
  merge; confirm the payload tgz set matches the x64 line (plugin line
  0.0.44 at this baseline); `cmp` `builder/payload/in/*.tgz` against
  `builder/payload/out/` to catch stale payload reuse.
- `runOfficialChain` needs network access to the mirrors on first run.

## 5. Build & test commands (arm machine)

Use an obviously-temporary test version matching release.sh's
`test_version` regex, e.g. `0.0.10-test.arm64appimage.1`. Never create a
tag or upload anything.

```bash
cd ~/project/aishell-dsh-desktop
git fetch origin twb && git merge --ff-only origin/twb   # expect >= eddb7199

bash builder/release/release.sh check --target linux-arm64
bash builder/release/release.sh build 0.0.10-test.arm64appimage.1 --target linux-arm64 --force
bash builder/release/release.sh battery 0.0.10-test.arm64appimage.1 --target linux-arm64
```

(The battery wraps verify.sh with `xvfb-run -a` itself; `xvfb-run` and
`python3 -c 'import Xlib'` are gated by check item 7 — see the arm64
build guide §7.)

## 6. Acceptance criteria

Report each item as PASSED (with evidence: command, output excerpt,
hashes) / UNVERIFIED (with reason) / FAILED — no silent skips.

1. `check --target linux-arm64` passes (host-only WARNs identified and
   explained).
2. Full build on the arm machine produces in `builder/out/<V>/`:
   `ai-shell-linux-arm64.AppImage` + `.sha256`,
   `ai-shell-linux-arm64.tar.gz` + `.sha256` (companion), and
   `update.json` whose `targets["linux-arm64"]` entry names the
   companion tar while it exists (url + sha matching its sidecar); the
   entry flips to the AppImage when a build stops emitting the companion.
3. Byte audit of the built AppImage (independent of the builder's log):
   `--appimage-extract` shows `deepseek-harness` + `resources/`;
   `resources/aishell-version` == `<V>`; `resources/aishell-update`,
   `resources/aishell-launcher/{aishell,aishell-desktop,aishell-deeplink-helper,handler.mjs}`,
   `resources/aishell-cli`, `resources/aishell-payload` present; asar
   manifest `version` == `0.3.0-rc.2`; `dshMandatoryUpdatePolicy`
   absent; brand checks: no upstream product name in the user-visible
   surfaces (the same brand gate / audit the x64 lane runs); payload
   tgz set == 0.0.44 pinned inputs (sha256).
4. Battery on the arm machine passes in full, including the update
   scenario and the upgrade legs; record the exact tallies. Any SKIP is
   justified (host graphics probe class etc.).
5. Real install smoke (file:// bucket + `install.sh`): installs the
   AppImage, `aishell --version` reports the test version, `aishell web`
   prints the entry URL line, desktop entry/menu installed, `uninstall.sh`
   removes cleanly, `~/.aishell` user data untouched across reinstall.
6. Upgrade migration on the arm machine: seed a previous arm64 tar-form
   release's HOME (or the battery's seeded leg), run the upgrade through
   a local OBS stand-in; the tar-era chain lands the new tree through
   the companion tar; user data canary survives; the upgraded install
   reports the new version and its own chain speaks AppImage for a
   second hop (no-op on same version).
7. x64 no-regression: the shared changes (patches, `cli.mjs`, launcher,
   `install.sh`, `release.sh`, `verify.sh`) are reviewed against the x64
   lane and the x64 battery is re-run on an x64 machine before release.
8. Commit hygiene: English commit messages, no attribution lines, no
   session-internal vocabulary; patches re-cut via `export.sh` and
   replayed byte-identical; `spec-sync.sh` 0 failures; `bash -n` on
   every edited shell script.

## 7. Open questions to settle with evidence (do not guess)

- Does the official packaged smoke (`smoke-packaged-runtime.ts`) pass on
  an unsigned non-dir arm64 build? If not, exact failure and proposed
  handling.
- `electron-builder-config.mjs`'s `unpack` list names
  `@deepseek-ai/node-addon-system-linux-x64/bin/landlock-run` — check
  whether arm64 has an arm64 counterpart that must be unpacked too.
- Which previous arm64 release exists to seed the upgrade leg (the
  x64 previous-version picker looks for x64 filenames; extend it for
  arm64 names on the arm machine).
- Whether a tar-era arm64 install base exists in the field (if yes the
  companion tar is mandatory in the arm64 version dir and latest/, with
  the feed advertising it while it exists — exactly like x64).
- The formal version number for the arm64 release and the upload —
  owner's decision, outside this work order.

## 8. Reference: the x64 lane changes this work mirrors

The x64 AppImage transition landed in the commits from `32379787`
through `eddb7199`; read those diffs for the exact shapes. The base
patch chain at this baseline is 24 patches (including D27
`atomic-write-lock-recovery`); any worktree edit re-cuts through
`builder/dset/export.sh`.

- Packaging lane: official `linux.target: ['AppImage']` adoption,
  pre-pack `extraResources` seal, `executableName: deepseek-harness`,
  `findAppImage` discovery, `appimage@1.0.3` toolset + mirror default.
- Install lane: `--appimage-extract` into
  `~/.aishell-app/linux-unpacked`, normalize `squashfs-root/*`,
  atomic swap, layout-scoped kill anchors.
- Upgrade migration: the tar-form companion
  (`ai-shell-linux-x64.tar.gz` beside the image in the version dir and
  latest/, advertised by the feed as the linux-x64 url while it exists),
  the launcher's two chains migrated to download by name, extract by the
  staged file's suffix, and the update scenario run in full in the
  battery.
- `docs/spec/release-pipeline.md` carries the durable contracts.
