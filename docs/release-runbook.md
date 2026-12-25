# Release runbook — one entry point, four subcommands

> Audience: any session or teammate driving an AI Shell release from this
> repo. This page is the ONLY document you need to read before releasing;
> the scattered knowledge (mirror prefetch, proxy traps, arm64 field
> lessons, updater-chain discipline) is encoded in `builder/release/release.sh`
> gates and cross-referenced below, not duplicated here.

## Quick start

```bash
bash builder/release/release.sh all 0.0.1-alpha.27
```

Runs the scripted lane and stops at the first red step:

1. `check` — environment self-check (the recorded field traps as gates)
2. `build` — full official chain → `builder/out/<V>/` (~45 min cold /
   ~5–7 min warm cache)
3. `battery` — full verify suite incl. the update scenario vs a local
   OBS-shaped stand-in (~3 min warm / ~25 min cold-ish; see the battery
   section — it rides a virtual display, no host windows)

The scripted lane ENDS at the green battery. Everything after it — the
version-dir staging uploads, the release tag push, and on the owner's
"传latest" word the latest flip + feed sweep — is the manual owner-only
sequence in [builder/release/RELEASE-ONE-LINER.md](../builder/release/RELEASE-ONE-LINER.md).
Every scripted step prints its verdict; a failure prints `STOPPED AT
<step>`. Pure version-bump release (see "skipping the battery" below):

```bash
bash builder/release/release.sh all 0.0.1-alpha.27 --skip-battery --fast
```

## The four commands

### `check [--target X]`

Environment self-check. Runs every check, reports all failures, exits 1 if
any FAIL. WARNs do not fail the run (they name conditions you may accept
deliberately). Gated items, in order:

| # | Item | FAIL / WARN |
|---|---|---|
| 1 | proxy six-variable sweep — FAIL only on upper/lower case disagreement or a dead `all_proxy` endpoint; consistently-set proxies are noted, not failed | FAIL on disagreement / dead endpoint |
| 2 | `ELECTRON_RUN_AS_NODE` unset (kills the packaged Electron) | FAIL |
| 3 | electron mirror (`ELECTRON_MIRROR`, default npmmirror) + huaweicloud node mirror reachability | WARN (warm cache may carry the build) |
| 4 | `hcloud obs ls obs://aishell/pkg/` works (release/staging path) | FAIL |
| 4b | public channel live: `$OBS_PUBLIC/latest/update.json` answers HTTP 200 (stale-repo guard — unsynced machine fails before building) | FAIL |
| 5 | base worktree at the keep path, HEAD == `dsh-v0.2.1-alpha.1`, D-set diff present; file-count vs MANIFEST.md audit line | FAIL on missing/tag mismatch; WARN on count mismatch |
| 6 | payload pins (`builder/payload/in/*.tgz` + out manifest) | WARN (build regenerates) |
| 7 | target specifics — arm64 remote via `AISHELL_ARM64_HOST` (WARN if unset), win-x64 evidence status | WARN |
| 8 | ≥ 10G free on the repo root | WARN |

Run this before anything else; a red check names the exact failing item.

### `build <V> [--target X] [--fast|--full] [--force]`

Builds dist version `V` through `node builder/cli.mjs` (wrap-only). Lane
choice:

- `--full` (default, ~45 min cold / ~5–7 min warm): pristine tag → D-set →
  official chain → injections. The safe lane — the script cannot detect
  asar-content changes, so full is what you get unless you assert otherwise.
- `--fast` (~3 min): `--resume-post`, reuses the worktree's official-chain
  product and re-runs only the injection layer. Valid ONLY when the change
  since the last full build is version identity alone (aishell-version /
  feed / dir name). This is the operator's assertion, not a detection.
- `--force`: wipe an existing `builder/out/<V>/` before rebuilding
  (same-version rebuilds refuse without it).

#### Release changelog (2026-10-22)

Before (or during) the build, author
`builder/release/changelog/<V>.md` — the release agent drafts both
languages from this version's git log (user-perspective bullets, no dev
jargon), the release owner reviews. Format (owner-reviewed 2026-10-23):
each bullet opens with a verb-prefix from the fixed five-class list
below — the past-tense pair Added/Fixed mirrors VS Code release notes
("New:" was retired: an adjective breaking the verb series); zh uses the
matching 动词. Never mix dev commit jargon (feat:/fix:) into user copy.

```markdown
## en
- Added: …      (new capability)
- Fixed: …      (bug repaired)
- Improved: …   (optimization, better behavior)
- Changed: …    (behavior change users must know)
- Removed: …    (rare; feature retired)

## zh
- 新增:…
- 修复:…
- 优化:…
- 变更:…
- 移除:…
```

Bullet ORDER (owner-reviewed 2026-10-23): bullets are ordered by class
— Added first, then Fixed, Improved, Changed, Removed — same-class items
adjacent, most user-relevant first within a class. The mechanism accepts
any order (each surface renders the block verbatim; the feed merge keeps whole
blocks, never mixes per-bullet), so the deterministic layout is a
drafting convention, not a runtime rule: git-log order is commit
chronology, not user relevance — reorder when drafting.

AUDIENCE (owner-reviewed 2026-10-26, the alpha.40 draft held 9 tooling
lines of 12): the changelog's reader is the USER, not this repo's
developers. The one test per bullet: after installing this version, what
does the user perceive DIFFERENTLY from the previous one? Ships in the
package (asar application behavior, upgrade-chain experience, bundled
plugin content, package metadata) → in. Repo-internal tooling —
builder/ build/release/battery/check work, docs for this repo's own
process — → out, however substantial. "The gate stopped wiping
other platforms' feed entries" is real engineering but zero user-perceived
change; it belongs in git history, not in the dialog. Placeholder lines
("Removed: nothing this cycle") are forbidden — the five classes are a
pick-list, not a checklist.

Hard gates enforced at build time (a red build names the file + line):
each section ≤ 12 bullet lines, each line ≤ 120 chars (code points), and
NO `"` `\` `<` `>` `&` `}` characters (quotes/backslashes break the
startup dialog's sed extraction; `<` `>` `&` break zenity's Pango
rendering; a `}` in one language's value truncates the sed scan and
silently suppresses the OTHER language's block).
Allowed beyond ASCII: CJK text/punctuation/fullwidth forms, em/en dashes,
and ellipsis. Either section may be omitted (that language's users simply
see no changelog block); omit the whole file and the feed carries no
`changelog` field — nothing blocks the release. The field rides
`update.json` into the startup ask and the menu check dialog, in the UI
language of each surface. Platform reach: every build path goes through
`builder/cli.mjs` writeFeed — Linux `release.sh build` and Windows
`release-win.ps1 build` alike (both invoke the same `node builder/cli.mjs
--dist <V> --target <T>`), so a Windows-built version directory's
update.json carries the identical changelog with zero extra steps;
only a raw official-chain build outside this repo's builder (not a
distribution build) would lack it. Display form (owner-reviewed,
2026-10-22): the startup ask with a changelog is ONE scrollable,
user-resizable text window (full changelog above the question, height
capped — write as much as the release genuinely needs, the window
handles it); the menu check dialog shows the full text in its detail
area. Re-running the build for the same version (sibling target,
`--force`) re-reads the file — it is the authority, so edits land and
deleting it removes the field.

Coverage audit (the alpha.39 lesson, gate added 2026-10-26): the
changelog is drafted from the git log at draft time, and later fixes can
keep landing for hours after — alpha.39 shipped 62 commits on a 3-line
changelog. The check gate (item 9b, fed the version by build)
now counts fix/feat commits since the last tag against the md's bullet
count; a gap over 6 WARNs (never fails — same philosophy as the
missing-md path: an emergency release is never blocked by copywriting).
The warning is a reminder to re-read the span, not an equality demand:
bullets legitimately merge several commits, and many fix(dset)/fix(verify)
commits are chain-internal. One-unreleased-version discipline: the
changelog directory holds the NEXT version's md only — a future
version's md is authored when that version is actually next in line.

Post-build spot checks (independent of the builder's own log): tarball
`aishell-version` == V; asar manifest version == the official base
`0.2.1-alpha.1` and NO `dshMandatoryUpdatePolicy` (D13 baseline);
first-party update module present (asar main.js marker + `aishell-update/`
in the tar); sidecar sha256 == recomputed. A red spot check aborts.

arm64 on an x64 host and win-x64 always run in MANUAL MODE: the exact
on-machine command block is printed and the script exits 0 without
building (no cross-compilation — the official chain executes target-arch
binaries during packaging).

### `battery <V> [--target X]`

Stands up the OBS-shaped stand-in at `/tmp/aishell-release-battery/`
(`pkg/<V>/` + `pkg/latest/`, each with tar + sidecar + feed),
extracts the new tarball, and runs `bash builder/verify/verify.sh <unpacked>
--update <root>` under `xvfb-run -a` (a virtual display — see the battery
section below). Exit code is verify.sh's. On RED the stand-in stays in
place for post-mortem; on green it is removed.

linux-arm64: the battery runs ON the arm machine (verify.sh executes the
artifact binary; the x64 host refuses with exit 1), including the update
scenario — verify.sh's `--update` derives the tarball name from the host
arch (UPD_TARGET, same uname -m convention as install.sh), so the update
legs run on both x64 and arm64; the run is wrapped in `xvfb-run -a`
because the arm machines have no display server. win-x64: no battery yet
(the M1.5 evidence build owns Windows verification).

**⚠️ Every battery rides a virtual display (`xvfb-run -a`) — x64 since
2026-10-18, arm64 since day one.** The battery launches the desktop app
dozens of times over ~25 minutes; without xvfb every launch is a real
window with real rendering, and on a WSL build host those windows and the
SwiftShader software-rendering load land on the Windows host's GPU
paravirtualization. The 2026-10-18 field record: black-screen host freezes
happened TWICE IN ONE DAY on this class of machine — once backgrounded
while the host was in normal use, and once in the foreground with the
operator watching and the host otherwise idle (dead ~2 minutes in; the
4th incident of its class). The conclusion recorded from that pair: the
battery's own serial window load is sufficient to kill the host GPU
paravirtualization on a WSL host — host idleness and operator presence are
NOT safety factors. The cure is structural, not procedural: `xvfb-run -a`
draws every battery window on an in-memory virtual display, so nothing
reaches the host GPU at all (the arm64 recipe, now the x64 law too).
`check` item 7 FAILs if `xvfb-run` is missing. The V-close leg still works
under xvfb — it delivers WM_DELETE_WINDOW via python-xlib directly to the
content window, no window manager involved. One composition rule: xvfb and
verify.sh's `--offline` (netns) do not compose (the X socket is
unreachable inside the namespace) — the battery never runs `--offline`, so
this is safe; a manual `verify.sh --offline` run stays bare (no xvfb).

**⚠️ xvfb alone is not the whole fence — the Wayland channel must be
closed too, and unsetting `WAYLAND_DISPLAY` is NOT enough (found live
2026-10-18, both halves the same day).** `xvfb-run` swaps only `DISPLAY`;
WSLg always exports `WAYLAND_DISPLAY`, and GTK programs try Wayland
before X11 — the launcher upgrade chain's zenity dialog escaped to the
REAL host screen mid-battery through exactly this channel while every
Electron window stayed virtual (Electron rides X11, which is why only the
zenity legs were affected). The first cure tried, `env -u
WAYLAND_DISPLAY`, was itself insufficient: libwayland falls back to the
DEFAULT socket name `wayland-0` under `XDG_RUNTIME_DIR` when the variable
is unset, and WSLg always provides that socket — a scrubbed test run
still flashed a dialog on the host screen. The complete fence is
`env -u WAYLAND_DISPLAY GDK_BACKEND=x11 xvfb-run -a …`: `GDK_BACKEND=x11`
makes GTK skip the Wayland backend entirely (no socket probing at all),
and the unset is belt-and-braces for non-GTK libwayland consumers
(release.sh applies both for you). A manual `verify.sh` on a WSLg host
needs the same pair when a leg can spawn a GTK tool. Verification lesson:
an X11 window-tree snapshot of the real display CANNOT see Wayland
windows — "no new X window" is not "no new window"; the ground truth for
"nothing reached the real screen" is the human at the screen.

**Reading the battery output.** The update scenario's "old version" (e.g.
`0.0.1-alpha.99` when batterying `alpha.100`) is a SYNTHETIC sibling:
verify.sh clones the new tarball into a lower fake version dir and
re-stamps its `aishell-version` (verify.sh ~880-913) — no such version
exists in `builder/out/` or on OBS, and that is by design (the old
artifact must itself carry the A3 updater, so a genuinely old release
cannot serve). The same leg installs into throwaway HOMEs under
`/tmp/aishell-verify-*`.

**Disk note (what a battery leaves in /tmp).** On GREEN the OBS stand-in
(`/tmp/aishell-release-battery/`) is removed, but verify.sh's throwaway
HOMEs, logs, and netcut homes (`/tmp/aishell-verify-*`,
`/tmp/aishell-test-home-*`) are deliberately NOT auto-deleted — on RED
they are the post-mortem evidence (same law as the kept stand-in). Expect
~4-5G per full battery run; clean between runs with
`rm -rf /tmp/aishell-verify-* /tmp/aishell-test-home-*` when the evidence
is no longer needed, and `rm -rf /tmp/aishell-release-battery` after a RED
post-mortem.

### `publish <V>` — REMOVED (owner decision 2026-11-11)

The subcommand no longer exists: a green-battery session ran it as a
staging step and it flipped `latest/` before the hand test. Passing
`publish` exits 2 with the removal message. Its former duties live on
as the manual, owner-gated sequence in
[builder/release/RELEASE-ONE-LINER.md](../builder/release/RELEASE-ONE-LINER.md):

- version-dir staging (three `hcloud obs cp` lines, the hand-test area)
  and the release-tag push — build-time acts after a green battery;
- the formal release on the owner's "传latest" word: latest/ upload
  (own-target law), latest feed merge, historical-feed sweep
  (`refresh-feeds.sh`), public pull-back verify, domain feed audit
  (`audit-feeds.sh` pre-sweep and post-sweep).

The knowledge the old section carried (approval gate, installer
root-sync, upload discipline, own-arch responsibility, bucket policy
guard, multipart trap, pull-back standard, dual-arch merge) still
applies — to those manual steps. It is restated inline in
RELEASE-ONE-LINER.md's manual blocks and in the sections below; read
it there before the first `hcloud` command after a green battery.

**Installer root-sync (2026-10-30, now a manual-steps duty)**: the
bucket-root `install.sh` / `uninstall.sh` are compared against
`builder/install/` and the repo version uploaded to the ROOT whenever
they differ (or the root copy is missing), then re-pulled from the
public URL and byte-verified; byte-identical scripts skip. A failed
sync upload or verify stops the staging sequence before any feed flip —
the one-click entry never outlives its fix session. This is the
placement law's executor: install.sh is never a versioned artifact,
and its upload rides the same session that ships the change (the
alpha.34 incident's class). A red check item 11 therefore means the
sync could not run or could not verify — investigate; it is no longer
"someone forgot to upload".

Upload: `hcloud obs cp` each of tar / sidecar / feed (`-f
-acl=public-read`; obsutil and SDK are forbidden; the version-dir
staging lines are in RELEASE-ONE-LINER.md). Every cp's exit code is
checked individually — a half-uploaded release never passes silently
(a real incident: a cp run under a relative path failed entirely with
zero successes and zero loud errors).

**Own-arch responsibility (owner model, 2026-10-20)**: each build machine
uploads ONLY its own arch's three files (tar/sidecar/feed-merge) to the
version dir and latest — never the counterpart's files, and never on its
behalf. The dual-arch merge already makes this safe from either side:
whichever arch runs second absorbs the remote feed's targets and
uploads the MERGED feed (first uploader's releasedAt kept), so each side
writes its own bytes and the feed converges. If your counterpart arch
has not uploaded yet, latest simply carries a single-arch feed until they
do (pinned-channel users of that arch are unaffected; they read their own
version dirs). Do NOT "help" by uploading the counterpart's tarball from
another machine — the coordination cost exceeds the problem (design tried
and reverted 2026-10-20: backfill + flags + feed variants, three layers
to answer one edge case).

**Bucket policy guard (2026-10-19, after the 403-feed incident)**: the
aishell bucket carries a Deny policy — any PutObject without
`-acl=public-read` is rejected server-side with 403 AccessDenied. An
uploader who forgets the flag fails AT THE UPLOAD, loud, instead of
shipping an unreadable feed that surfaces as "exit 1" in a user's update
dialog three days later. The policy lives on the bucket (not in this
repo); view it with `hcloud obs bucketpolicy obs://aishell -method=get`.
If a legitimate workflow ever needs private objects in this bucket, the
policy's Resource/Condition needs a scoped exception — do not delete the
policy wholesale. An existing object with the wrong ACL is repaired in
place with `hcloud obs chattri obs://aishell/<key> -acl=public-read`
(no re-upload needed).

**Multipart trap (same policy, second face)**: hcloud's multipart channel
(uploads over 50MB by default) does NOT carry the acl header on the
InitiateMultipartUpload call, so a >50MB upload with `-acl=public-read`
still hits the policy's 403 while small files pass. Add
`-threshold=419430400` (400MB) to push artifact-sized uploads onto the
single-request channel, which carries the header correctly — release.sh
does this on every cp; any manual upload of a tarball must do the same.
Server-side obs-to-obs copy is not a workaround (same rejection).

Public pull-back (never trust the upload tool): fetch the feed, sidecar,
and the FULL tarball back from
`https://aishell.obs.cn-north-4.myhuaweicloud.com/pkg` for both the
version dir and latest — HTTP 200, downloaded size == local size, gzip
magic, and a three-way sha MATCH (local sidecar == feed sha == remote
sidecar == remote bytes).

Then `bash builder/release/refresh-feeds.sh <V>` — the feed is the
uniform switch: a release refreshes EVERY version dir's feed plus latest,
flipped last. Idempotent by construction (fixed filenames, OBS overwrite).

Dual-arch note: `latest/` and the version-dir feed are SHARED channels.
`cli.mjs` writes a single-target feed and merges only from local disk, so
staging the second arch of a version from a machine that holds only that
arch's artifact would overwrite the merged feed and strand the first arch.
The manual merge recipe is the guard now (the scripted guard died with
`publish`): when the OBS version dir already carries a feed with targets
the local feed lacks, follow the [arm64 guide §9](arm64-build-guide.md)
merge recipe (pull the remote feed, absorb its targets, upload the merged
feed) before uploading.

### `all <V> [--target X] [--skip-battery] [--fast] [--force]`

check → build → battery, `[n/3]`-prefixed verdicts, `STOPPED AT
<step>` on any red. The lane ends at the battery on purpose (the
staging and the latest flip are the owner's manual steps,
RELEASE-ONE-LINER.md). `--fast`/`--force` pass through to build.

## When the battery may be skipped

The recorded convention (owner's decision, from the A3 marathon):
`--skip-battery` is legitimate ONLY for a pure version bump with zero
content diff — the new version's tarball differs from the already-battered
previous one in nothing but the version identity (aishell-version file,
feed, directory name). Any source, D-set, payload, or brand change
requires the full battery. Evidence standard: what the battery ran green
on must be byte-equivalent to what ships except the version identity.
Rationale and incident history:
`.trellis/tasks/archive/2026-10/10-15-a3-first-party-updater/research/official-updater-chain.md`.

## Common failures — where to look

| Symptom | Look in |
|---|---|
| proxy case mismatch, dead all_proxy, mirror timeouts, cold-cache fetch deaths, `ELECTRON_RUN_AS_NODE` | [builder/BUILD-LINUX.md](../builder/BUILD-LINUX.md) — mirror prefetch recipe + proxy trap list |
| arm64 build dies (node/libnspr/xvfb/musl/wheel variants/payload pins) | [docs/arm64-build-guide.md](arm64-build-guide.md) — environment table + closure-gap flow |
| battery fails with no `FAIL:` line | verify.sh's own health, not the artifact (unbound variable / syntax = script; see arm64 guide §7) |
| staging upload fails / half-uploaded | every manual cp's exit is checked; fix `hcloud` auth or the network and rerun the same lines (idempotent overwrites) |
| pinned users don't see the new version | feed sweep — `refresh-feeds.sh <V>` must have run (uniform-switch law) |
| a pinned-channel install 403s on the AppImage | older channel dirs carry only the tar.gz — the installer probes and falls back (2026-12-24, channel 0.0.9 live); a REGRESSION of this means a stale bucket-root install.sh: byte-compare `pkg/install.sh` against `builder/install/` and re-upload |
| `audit-feeds.sh` reports BAD | the dir's feed entry sha ≠ the sidecar of the dir the entry resolves to — pull that feed, fix the entry from the dir's own sidecar (pull-merge-push), re-audit; the sweep has been known to drop mac/win entries (0.0.5 win, 0.0.9 mac+win — the release dir now MERGES, but verify) |
| `audit-feeds.sh` reports STALE (pre-sweep) | that platform's sha equals a previous release's sha — the artifact was never rebuilt for this release; flag the owning machine, never overwrite its sha locally |
| feed flips but a platform's users get the old bytes | latest feed sha must == latest sidecar == downloaded bytes for EVERY target — the /release skill's post-sweep audit runs this domain-wide; run it before calling the release done |

## Platforms

### linux-x64 (the default)

Scripted-lane automation: `all <V>` runs check → build → battery. Build on
the x64 host; battery and the manual staging steps run there too.

### linux-arm64 (manual mode)

No cross-compilation — build on the native arm64 machine. On the x64 host,
`check` probes the arm machine only if `AISHELL_ARM64_HOST` is set
(`ssh -o ConnectTimeout=5`); `build` prints the exact on-machine command
block (environment prep → plugins `pnpm install` → dset apply →
`node builder/cli.mjs --dist V --target linux-arm64`) and exits 0. Then
`battery` must run on the arm machine too (verify.sh executes the artifact
binary; the x64 host refuses with exit 1). Run the manual staging steps on
the arm machine directly, or copy `builder/out/<V>/` back to the x64 host
and stage from there; either way, read the dual-arch note in the own-arch
section above first (never overwrite the other arch's feed entries). Full
field walkthrough: [docs/arm64-build-guide.md](arm64-build-guide.md).

### win-x64 (evidence-build status: M1.5 pending)

The Windows chain (NSIS `.exe`, sealed artifact) has no historical green
run yet — the evidence build is the M1.5 milestone's business. `check`
always WARNs; `build` prints the on-machine command and exits 0;
`battery` exits 1 (no Windows battery); the Windows release is unscheduled
(there is no scripted publish at all since 2026-11-11). Design:
[docs/windows-build-design.md](windows-build-design.md).

## The staging approval gate — why it exists

OBS is the team's public distribution surface: every upload is
user-visible immediately (`-acl=public-read`) and feeds drive real
self-updaters. The standing rule (memory: obs-pack-upload-needs-explicit-
approval) is that packaging and uploading wait for an explicit user
instruction — a green battery means "ready to stage", never "staged",
and `latest/` waits for the owner's "传latest" word (the historical
`--yes` / version-typing forms belonged to the removed `publish`
subcommand and are gone with it; the approval is now simply the owner
issuing the manual steps).
