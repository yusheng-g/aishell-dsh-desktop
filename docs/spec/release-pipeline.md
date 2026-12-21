# Release Pipeline (release.sh) — Code-Spec

> The unified release entry point: `builder/release/release.sh` — the
> `check` / `build` / `battery` / `all` subcommands wrapping the existing
> chain (cli.mjs / verify.sh). Wrap-only law: the script CALLS those
> tools, never modifies them. Operations walkthrough for humans:
> [docs/release-runbook.md](../../../docs/release-runbook.md) — this spec
> is the executable contract for anyone extending or auditing the script.

---

## 1. Scope / Trigger

- Task 10-18-unified-release-script (born from the A3 marathon: 23 alphas
  in three days, every new session paid an exploration tax; upload /
  self-check / release-record steps had no script at all).
- This spec applies whenever someone edits `builder/release/release.sh`
  or scripts that wrap the release chain. The script encodes field-trap
  knowledge as hard gates; changing a gate changes release safety.

## 2. Signatures

```
bash builder/release/release.sh <subcommand> [flags]

check              no version argument
build <V>          [--target X] [--fast|--full] [--force] [--tag]
battery <V>        [--target X] [--skip-upgrade-leg]
all <V>            [--target X] [--skip-battery] [--fast] [--force]

--target <linux-x64|linux-arm64|win-x64|mac-x64|mac-arm64>   default linux-x64
-h | --help                                usage, exit 2
```

`publish <V>` was REMOVED 2026-11-11 (owner decision): a green-battery
session ran it as a staging step and it flipped `latest/` before the
hand test — the formal release is the manual four steps in
[builder/release/RELEASE-ONE-LINER.md](../../../builder/release/RELEASE-ONE-LINER.md),
on the owner's 传latest word alone; the version-dir staging is plain
`hcloud obs cp`. Passing `publish` as a subcommand exits 2 with that
message (release.sh usage block names it).

Exit codes: `0` green / manual-mode print; `1` guarded failure (red gate,
bad precondition); `2` usage error (unknown flag, unknown subcommand,
missing/misplaced version argument).

## 3. Contracts

Fixed constants (deliberately NOT derived at runtime — they ARE the
release law; changing one is a release decision, not a refactor):

| Constant | Value | Reality anchor |
|---|---|---|
| `PINNED_TAG` | `dsh-v0.2.1-alpha.1` | builder/dset/apply.sh TAG |
| `OFFICIAL_BASE_VERSION` | `0.2.1-alpha.1` | packaged asar manifest `version` — the DIST version lives ONLY in `resources/aishell-version` |
| `KEEP_WORKTREE` | `<dist-repo>/../aishell-base-worktree` | cli.mjs DEFAULT_KEEP |
| `BASE_REPO` | `<dist-repo>/../deepseek-harness` | cli.mjs default baseRepo |
| `OBS_BUCKET` / `OBS_PUBLIC` | `obs://aishell/pkg` / `https://aishell.obs.cn-north-4.myhuaweicloud.com/pkg` | refresh-feeds.sh, install.sh |
| `BATTERY_ROOT` | `/tmp/aishell-release-battery` | fixed path; RED runs leave it for post-mortem, GREEN removes it |

- Artifact names: `ai-shell-linux-x64.AppImage` (the sealed image,
  2026-12-17: the official 0.3.0 AppImage lane — the dist layer rides the
  pre-pack extraResources seal; `--appimage-extract` is the extraction
  primitive), `ai-shell-linux-arm64.tar.gz`,
  `ai-shell-win-x64-setup.exe`; sidecar format `<sha256>  <name>`.
  The x64 build ALSO emits `ai-shell-linux-x64.tar.gz` + sidecar — the
  tar-form companion, the same tree packed in the form every
  pre-AppImage install's upgrade chain consumes by its hardcoded name
  (2026-12-18): old chains curl `<bucket>/<feed-version>/ai-shell-linux-x64.tar.gz`
  and `tar -xzf` it, so the first AppImage-era version dir serves both
  forms. While the companion exists, the linux-x64 feed advertises the
  companion as its url (2026-12-21): a pre-AppImage install's update
  module downloads the feed's url into staging and its launch chain
  `tar -xzf`s that file, so an image-advertised feed stages a file the
  old chain cannot open. The current launcher keys its unpack on the
  staged file's suffix (tar or AppImage), while install.sh and the
  launcher's direct curl name the AppImage themselves and never read the
  feed url. The companion therefore rides latest/ as well as the version
  dir (latest's feed url is self-relative), and later builds can drop it
  once the tar-era base has upgraded past the bridge (the feed flips to
  the AppImage when no companion is emitted).
- Stand-in shape (battery): `<root>/pkg/<V>/` + `<root>/pkg/latest/`
  each carrying artifact + sidecar + update.json (+ the companion tar +
  sidecar on the linux-x64 lane) — exactly what verify.sh's `--update`
  validates (`<root>/pkg/latest/update.json`). The AppImage battery
  extracts the image into the unpacked dir and runs the FULL update
  scenario (the scenario's seed unpacks the re-stamped companion tar; the
  upgrade legs pull the AppImage by the launcher's own name while the
  feed url names the companion).
- tarball inner dir is ALWAYS `linux-unpacked/` (cli.mjs renameArtifact
  normalizes arm64's `linux-arm64-unpacked` — install.sh contract).
- `--fast` = `--resume-post` = operator's ASSERTION that asar-compiled
  content is unchanged (the script cannot detect this; full chain is the
  default). REFUSED for linux-x64: the AppImage seals the asar inside
  squashfs — no tool can re-stamp the {{dist}} version fields, so a
  version bump needs the FULL chain (a same-version post-build resume
  remains valid). `--force` wipes an existing `builder/out/<V>/` for rebuilds.
- **Own-target law** (owner decision 2026-10-20, the alpha.34 arm64
  incident): an upload puts ONLY its own target's tar + sidecar plus the
  (merged) feed onto `<V>/` and `latest/` — never another platform's
  artifact files. The merged feed keeps the channel coherent across
  arches; "helpfully" re-uploading a file the machine did not build is
  how latest/ ended up advertising the new x64 sha over the old x64
  bytes (the arm64 uploader merged the feed, was interrupted before
  uploading the x64 tar it did not own). Publish your own build; leave
  every other file you did not build alone.
- **Plugins team-line pre-build sync** (owner decision 2026-10-21, the
  0.0.6 incident): the plugins repo's merge authority is `team/main`
  (yusheng-g), NOT the local fork's origin. Before every build: fetch
  `team` and make local `main` contain team/main's HEAD, then confirm
  every `builder/payload/in/` plugin tgz matches the version team/main
  declares (re-pack + re-pin per PAYLOAD-IN.md when it drifts; the MCP
  server tgz follows npm's latest formal release instead). The alpha.34
  cut baked the stale 0.0.5 plugin set because only origin was fetched
  while 0.0.6 sat on team/main — check item 10 turns this into a
  stop-the-line.
- **Release tag law** (owner decision 2026-10-21): every built version
  MUST carry an annotated tag `v<V>` on the repo HEAD that built it —
  the tag is the durable record of which commit produced the channel's
  bytes. The build entry refuses to run without it (stale/mispointed
  tags are also refused); `--tag` creates it at HEAD in the same
  command. Pushing the tag to origin + upstream stays the operator's
  explicit act. Alpha.34 was retroactively tagged at ded78340 the day
  after shipping — the law landed the day after that release.
- **Installer-script placement law** (owner decision 2026-10-21, the
  alpha.34 headless-ECS incident): `pkg/install.sh` and
  `pkg/uninstall.sh` at the BUCKET ROOT are the one-click entry the
  world curls. They are NOT versioned artifacts and NEVER go inside a
  version directory — a copy parked under `pkg/<V>/` while the root
  stays stale is how a latest-channel alpha.34 install shipped without
  the runtime-library auto-provision (root + apt present, yet 13
  missing .so: the machine ran the OLD root script). When install.sh or
  uninstall.sh changes, upload to the bucket ROOT in the same session
  as the change ships; a version-dir copy is not a staging area, and
  "latest stays untouched" freezes versioned ARTIFACTS, never the
  entry-point scripts. If you ever find an installer script under a
  version dir, delete it — the root copy is the only legitimate one.
  ENFORCEMENT (owner decision, same day): `build` runs the full check
  gate before doing any work — the guard runs because the entry point
  refuses to proceed without it, not because anyone remembers to.
  Verified by red-item simulation (stale root install.sh -> stopped,
  nothing uploaded). With publish removed, the installer root-sync that
  publish used to perform rides the manual staging upload steps
  (RELEASE-ONE-LINER.md) — a red check item 11 during staging means the
  sync could not run or could not be verified; investigate, it is no
  longer "someone forgot to upload".

## 4. Validation & Error Matrix

| Condition | Behavior |
|---|---|
| proxy var lower/upper case disagree, or `all_proxy` endpoint dead | check FAIL naming the exact variable/endpoint |
| `ELECTRON_RUN_AS_NODE` set | check FAIL (kills packaged Electron) |
| mirror unreachable | WARN (warm cache may carry the build) |
| `hcloud obs ls obs://aishell/pkg/` fails | check FAIL (release-side; WARN in build scope) |
| public channel `$OBS_PUBLIC/latest/update.json` not HTTP 200 (check 4b) | check FAIL — stale-repo guard: unsynced machine fails BEFORE building (channel migration 2026-10-19) |
| worktree HEAD ≠ pinned tag / no D-set diff | check FAIL; file-count vs MANIFEST mismatch → WARN |
| version not semver-shaped | build/battery exit 1 |
| `builder/out/<V>/` already carries the artifact | build refuses without `--force` |
| spot a/b/c/d any red (version stamp, asar base version, `dshMandatoryUpdatePolicy` present, update module missing, sidecar mismatch) | build aborts after a "successful" cli.mjs run — log success ≠ artifact correct |
| OBS version dir carries a feed with targets absent locally | the staging upload must not blind-copy over it (dual-arch stranding guard, arm64 guide §9) |
| local sidecar ≠ feed sha ≠ recomputed bytes | the upload is not allowed BEFORE this is fixed |
| any single `hcloud obs cp` fails | abort the manual staging steps, count failures loudly (no silent half-upload) |
| pull-back HTTP ≠ 200 / size mismatch / gzip magic wrong / three-way sha mismatch | the staging step is not done for that dir until the pull-back matches |
| `refresh-feeds.sh` non-zero | the release flip is incomplete — rerun it (idempotent) |
| plugins repo missing / no `team` remote / `git fetch team` fails / local main behind team/main / any `in/` plugin tgz version ≠ team/main's declaration | check item 10 FAIL — NEVER build on a stale plugins checkout (the 0.0.6 incident); merge `--ff-only team/main` and re-pin per PAYLOAD-IN.md, then re-check |
| tag `v<V>` missing, or points at a commit ≠ the build HEAD | build FAIL at entry — tag first (or pass `--tag`); checkout the tagged commit or re-tag (release-tag law) |
| any OTHER target in the merged feed has no `latest/` sidecar, or its sidecar sha ≠ the feed entry's sha | the latest flip is not done — the channel advertises bytes it does not carry; fix by uploading that target's artifact from the machine that built it (the alpha.34 arm64 incident class) |
| a second arch blind-copies its single-platform update.json over the VERSION DIR's existing multi-platform feed | channel coherence incident (the alpha.38 win incident, 2026-10-22: three platforms wiped from the version dir's feed until manual restore) — the version-dir upload must MERGE (pull remote feed, swap this target's entry, keep the others) exactly like latest/; any manual/`ps1` upload path must implement it too |
| battery for win-x64 | exit 1 (M1.5 pending, Windows release unscheduled) |
| arm64 build/battery on x64 host | manual-mode print (build) / exit 1 (battery) — no cross-compilation, verify.sh's update scenario is x64-only today |
| `xvfb-run` missing on a linux target | check item 7 FAIL — the battery must never draw real windows on the host GPU (WSLg black-screen class); battery is wrapped `xvfb-run -a` for BOTH linux targets since 2026-10-18 |
| `python3 -c 'import Xlib'` fails on a linux target | check item 7 FAIL — V-close leg's hard dependency; missing surfaces only mid-battery with the update scenario skipped entirely (verify.sh exits at its close section), so it is gated in check instead (2026-10-18 cold-session drill finding) |
| battery red | stand-in left at `BATTERY_ROOT` for post-mortem; green removes it |
| a verify.sh assertion is WIDENED (a grep narrowed, a timeout raised, a skip branch added) rather than a bug in the battery fixed | the committing message must answer "what was the old assertion measuring wrongly" — an answer that names a real mis-measurement (e.g. an any-warning grep catching the official loader's on-purpose activation notices) is a battery fix; no answer, or an answer that restates the failure, is editing the check to pass the work (the verifier-is-not-the-builder law, single-agent edition: the same agent writes the work and the check, so loosening a check is the one place the conflict of interest has no independent reviewer — the commit message is the audit trail). A widened assertion without that justification is a review-blocking defect |
| the release flip completes without the domain feed audit | `audit-feeds.sh` runs at two points across a release: pre-sweep (stale-artifact check — old feeds still carry previous-release shas, the only data source for "this platform's artifact was never rebuilt") and post-sweep (BAD check — every entry's sha equals the sidecar of the dir it resolves to; born from the sweep dropping the release dir's mac/win entries). Both must print all-OK before the release is called done |

## 5. Good/Base/Bad Cases

- **Good**: `all 0.0.1-alpha.28` on a clean x64 shell → check green →
  full build → spot checks green → battery 45/45 → the manual staging
  uploads with per-cp exit checks → two-dir pull-back three-way MATCH →
  feed sweep all-green (RELEASE-ONE-LINER.md steps).
- **Base**: `check --target linux-arm64` on x64 without
  `AISHELL_ARM64_HOST` → runs everything else, WARN on the remote probe.
- **Bad**: running the release from `/tmp` with relative-path assumptions →
  the script anchors everything at `$DIST_REPO` (absolute paths; the
  refresh-feeds call is `(cd "$DIST_REPO" && …)` because that script
  resolves its feed input CWD-relative — live-proven 2026-10-18).

## 6. Tests Required

Manual gate matrix (no CI in this task's scope — non-goal C1):
- `bash -n` after every edit.
- Dirty-env traps: mixed-case proxies, dead `all_proxy`,
  `ELECTRON_RUN_AS_NODE=1` → FAIL naming the item, exit 1.
- Guards: same-version rebuild refusal, non-TTY staging refusal (the
  approval gate lives in the manual steps' instructions; zero
  uploads without it), missing-version battery refusal, win-x64
  battery exit 1, `publish` subcommand rejection with the removal
  message.
- Spot checks against a REAL artifact (a/b/c/d) — never a fixture.
- Battery: verify.sh 45/45 incl. the update scenario (x64 only), under
  `xvfb-run -a` (virtual display — the V-close WM_DELETE_WINDOW delivery
  rides python-xlib, window-manager-free, and works on xvfb).
- **Plugin-line swap law (2026-11-14, the 0.0.23 integration): a payload
  re-pin to a new plugin line is NOT done until the battery's activation
  leg imports every installed plugin entry clean.** Rationale: a plugin
  release may change its PACKAGING shape (the 0.0.22 tsdown externalization
  turned bundled-in schemastery into a bare import) — hidden @deepseek-ai
  imports that the author's own workspace resolves fine (so their tests
  stay green) die in the product profile layout where the official-tree
  materialization is not an ancestor of the importer. Only verify.sh's
  per-plugin import sweep catches this class; boot success does NOT
  (non-required plugins fail activation without killing the Host). The
  closure generator's counterpart: its peer collection must include the
  compiled libs' domain import surface, not only declared deps/peers.

## 7. Wrong vs Correct

### Wrong — trust the builder's own log; skip artifact inspection
```bash
node builder/cli.mjs --dist "$V" && echo "release built"   # log success ≠ artifact correct
```

### Correct — independent byte-level spot checks after every build
```bash
# tar lane (arm64): tar -xzOf "$tar" linux-unpacked/resources/aishell-version | grep -qx "$V"
# AppImage lane (x64): extract via "$img" --appimage-extract; read squashfs-root/resources/aishell-version
asar package.json version == OFFICIAL_BASE_VERSION && no dshMandatoryUpdatePolicy
grep -aqF aishell-update "$spot/main.js" && artifact member check
sha256sum "$artifact" == sidecar first field
```

### Wrong — upload then discover the feed is inconsistent
```bash
hcloud obs cp ... # upload first, check local coherence later
```

### Correct — local three-way sha (sidecar == feed == recomputed bytes) BEFORE any byte leaves the machine; after upload, pull back from the public network and verify again; feed sweep LAST (the feed is the uniform switch).
