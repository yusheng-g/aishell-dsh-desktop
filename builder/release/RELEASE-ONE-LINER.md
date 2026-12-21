# Release: One Command (RELEASE-ONE-LINER)

> The whole release is one command. Do not think, do not plan, do not
> open a workflow — run the line, stop on red. All known incident
> classes are behind mechanical gates in `release.sh` (team-sync gate,
> pin-freshness gate, release-tag gate, own-target law, cross-target
> sha gate). This page exists so ANY session, ANY machine, ANY operator
> can ship without archaeology.

## The command (linux-x64) — build, stage + tag automatically, "传latest" flips the whole channel

> Upload discipline (owner decision 2026-10-21, v2): build + battery
> green → the version dir uploads immediately (it is the hand-test
> staging area) AND the release tag pushes to origin + upstream in the
> same breath (a build-time act, no separate instruction). `pkg/latest/`
> and the historical feeds wait for the operator's word after a passing
> hand-test. The word "传latest" IS the formal release, one step: this
> target's artifacts to latest/ + the latest feed's update.json merged
> with this target's entry (other platforms' entries preserved) + the
> historical-feed sweep (every old version dir flips to the new
> version — refresh-feeds.sh).

```bash
cd <dist-repo>            # aishell-dsh-desktop, branch twb
env -u ELECTRON_RUN_AS_NODE bash builder/release/release.sh check --target linux-x64 \
  && env -u ELECTRON_RUN_AS_NODE bash builder/release/release.sh build <VERSION> --target linux-x64 --tag \
  && env -u ELECTRON_RUN_AS_NODE bash builder/release/release.sh battery <VERSION> --target linux-x64
```

Example version: `0.0.1-alpha.36`.

What they do, in order — any red step STOPS the line (and a red build
or battery means NOTHING gets uploaded, version dir included):

1. **check** (10+ items): env traps, mirrors, hcloud, base worktree,
   spec sync, **plugins repo synced to team/main** (fetches `team`
   right there), **payload pins fresh** (in/ tgz versions ==
   team/main declarations).
2. **build** (with `--tag`): creates the annotated tag `v<VERSION>` at
   HEAD, then the full chain (~45 min; `--fast` = ~3 min
   version-identity-only lane, operator's assertion). Includes the
   asar read-back gate (16711-entry integrity check).
3. **battery**: verify.sh 45+ checks incl. the update scenario (x64
   only), under xvfb.

Green → stage + tag, automatically (no separate instruction needed):

> **STOP — read before the first hcloud command after a green battery.**
> The green-battery staging step is the THREE manual `hcloud obs cp`
> lines below ONLY. The `publish` subcommand was REMOVED (owner decision
> 2026-11-11, after it ran on a green battery and flipped latest before
> the hand test): there is no scripted release anymore. `latest/` flips
> ONLY by the owner's "传latest" word, through the four manual steps in
> the 传latest section below — never on your own initiative.

```bash
# 1) the version dir (the hand-test area)
out=builder/out/<VERSION>
hcloud obs cp "$out/ai-shell-linux-x64.AppImage" "obs://aishell/pkg/<VERSION>/ai-shell-linux-x64.AppImage" -f -acl=public-read -threshold=419430400
hcloud obs cp "$out/ai-shell-linux-x64.AppImage.sha256" "obs://aishell/pkg/<VERSION>/ai-shell-linux-x64.AppImage.sha256" -f -acl=public-read
# 1b) the tar-form companion (x64 only — the pre-AppImage upgrade bridge):
# the version dir serves BOTH forms. While the companion exists the
# build's update.json advertises it as the linux-x64 url: a pre-AppImage
# install's update module downloads the feed's url into staging and its
# launch chain tar-unpacks that file; fresh installs (install.sh) and the
# launcher's direct curl name the AppImage themselves. Upload the feed as
# built (the companion entry); it flips back to the AppImage only when a
# later build stops emitting the companion.
hcloud obs cp "$out/ai-shell-linux-x64.tar.gz" "obs://aishell/pkg/<VERSION>/ai-shell-linux-x64.tar.gz" -f -acl=public-read -threshold=419430400
hcloud obs cp "$out/ai-shell-linux-x64.tar.gz.sha256" "obs://aishell/pkg/<VERSION>/ai-shell-linux-x64.tar.gz.sha256" -f -acl=public-read
# update.json: MERGE, never blind-copy. If pkg/<VERSION>/ already carries a
# feed (another arch published here first), pulling your single-platform
# local feed over it ERASES their entries — the alpha.38 win incident
# (2026-10-22): the version dir's feed lost three platforms for a day's
# manual-test window. Pull the remote feed if present, swap in THIS
# target's entry, keep every other entry, push back.
# then pull the sidecar + tar head back from the public URL and verify
# (sha match, gzip magic, byte size match) — never trust the upload
# tool's own success; and confirm latest/ still points at the previous
# version.

# 2) the release tag (build-time act, pushed right here)
git push origin v<VERSION>
git push git@github.com:yusheng-g/aishell-dsh-desktop.git v<VERSION>   # upstream via SSH (HTTPS times out)
```

Hand-test from `pkg/<VERSION>/` → then, on the word ("传latest") — this
IS the formal release, all three parts in one step:

```bash
# a) this target's artifacts to latest/ (own-target law: never touch
#    another platform's files). Both forms on the x64 lane while the
#    companion exists — latest's feed url is self-relative, so the feed
#    that advertises the companion resolves it against latest/.
hcloud obs cp "$out/ai-shell-linux-x64.AppImage" "obs://aishell/pkg/latest/ai-shell-linux-x64.AppImage" -f -acl=public-read -threshold=419430400
hcloud obs cp "$out/ai-shell-linux-x64.AppImage.sha256" "obs://aishell/pkg/latest/ai-shell-linux-x64.AppImage.sha256" -f -acl=public-read
# companion tar (x64, while emitted; same condition as the version dir)
hcloud obs cp "$out/ai-shell-linux-x64.tar.gz" "obs://aishell/pkg/latest/ai-shell-linux-x64.tar.gz" -f -acl=public-read -threshold=419430400
hcloud obs cp "$out/ai-shell-linux-x64.tar.gz.sha256" "obs://aishell/pkg/latest/ai-shell-linux-x64.tar.gz.sha256" -f -acl=public-read
# b) merge latest/update.json: pull the remote feed, swap THIS target's
#    entry (sha from this build), keep every other platform's entry as-is,
#    set version/channel to <VERSION>, update releasedAt, push back.
# c) historical-feed sweep: every old version dir flips to <VERSION>
bash builder/release/refresh-feeds.sh <VERSION>
# d) verify from the public URL: latest feed's this-target sha ==
#    sidecar == this build's sha; latest AND every historical dir
#    advertise <VERSION>.
# e) DOMAIN FEED AUDIT — two run points, both mandatory (born from two
#    live incidents: the sweep dropped the release dir's mac/win entries;
#    win/mac artifacts rode previous-release bytes with self-consistent
#    feeds — only the cross-version view exposes that):
#    e1) PRE-SWEEP, BEFORE step c (old feeds still live — the
#        stale-artifact check only has data here):
bash builder/release/audit-feeds.sh <VERSION> --pre-sweep
#    e2) POST-SWEEP, after step c (domain-wide BAD check — every entry's
#        sha equals the sidecar of the dir it resolves to):
bash builder/release/audit-feeds.sh <VERSION>
#    Any BAD/STALE line: fix before calling the release done (merge
#    missing entries from the dir's own sidecars; a STALE entry means
#    that platform's artifact was never rebuilt — flag it to the owning
#    machine, never overwrite another platform's sha).
```

## Other targets (run ON that machine — no cross-compilation, ever)

```bash
# same three steps, --target linux-arm64 / win-x64 / mac-arm64 / mac-x64
bash builder/release/release.sh check  --target linux-arm64
bash builder/release/release.sh build  <VERSION> --target linux-arm64 --tag
bash builder/release/release.sh battery <VERSION> --target linux-arm64
```

Multi-arch order does not matter (dual-arch feed merge absorbs
automatically; whichever side runs second merges). Each machine
uploads ONLY its own target (own-target law).

## Pre-flight (30 seconds, prevents the 0.0.6-class incident)

```bash
cd ../aishell-dsh-plugins && git fetch team && git merge --ff-only team/main && cd ../aishell-dsh-desktop
git fetch origin && git merge --ff-only
```

(If the plugins version line moved: re-pack + re-pin per
`builder/payload/in/PAYLOAD-IN.md`, commit, then release. Check item
10 will refuse to let you forget.)

## On red

- Read the FAIL line — every gate message names the exact fix command.
- Do NOT bypass, do NOT retry with different flags, do NOT
  "helpfully" touch other platforms' files on the channel.
- A half-published state (feed says X, bytes say Y) is fixed by the
  machine that BUILT that target re-uploading its own files and re-running
  the manual steps — never by a machine that does not hold the bytes.

## After green

- Report: sha + artifact path + battery count → the operator's manual
  test gate → the manual 传latest steps on the explicit word (see above).
- Tag push is YOUR explicit act (the gate only demands honesty, not
  publication): `git push origin v<VERSION> && git push upstream v<VERSION>`
