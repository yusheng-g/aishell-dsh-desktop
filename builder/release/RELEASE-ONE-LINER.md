# Release: One Command (RELEASE-ONE-LINER)

> The whole release is one command. Do not think, do not plan, do not
> open a workflow — run the line, stop on red. All known incident
> classes are behind mechanical gates in `release.sh` (team-sync gate,
> pin-freshness gate, release-tag gate, own-target law, cross-target
> sha gate). This page exists so ANY session, ANY machine, ANY operator
> can ship without archaeology.

## The command (linux-x64) — build first, upload on your word

> Upload discipline (owner decision 2026-10-21): BUILD AND BATTERY
> first, hand-test, then publish on an explicit word ("upload /
> 传"). The commands below stop before any byte reaches OBS.

```bash
cd <dist-repo>            # aishell-dsh-desktop, branch twb
env -u ELECTRON_RUN_AS_NODE bash builder/release/release.sh check --target linux-x64 \
  && env -u ELECTRON_RUN_AS_NODE bash builder/release/release.sh build <VERSION> --target linux-x64 --tag \
  && env -u ELECTRON_RUN_AS_NODE bash builder/release/release.sh battery <VERSION> --target linux-x64
```

Example version: `0.0.1-alpha.36`.

What they do, in order — any red step STOPS the line:

1. **check** (10 items): env traps, mirrors, hcloud, base worktree,
   spec sync, **plugins repo synced to team/main** (fetches `team`
   right there), **payload pins fresh** (in/ tgz versions ==
   team/main declarations).
2. **build** (with `--tag`): creates the annotated tag `v<VERSION>` at
   HEAD, then the full chain (~45 min; `--fast` = ~3 min
   version-identity-only lane, operator's assertion). Includes the
   asar read-back gate (16711-entry integrity check).
3. **battery**: verify.sh 45+ checks incl. the update scenario (x64
   only), under xvfb.

Green → report sha + artifact path → **your manual test** → then, on
your word:

```bash
env -u ELECTRON_RUN_AS_NODE bash builder/release/release.sh publish <VERSION> --target linux-x64 --yes
```

publish uploads ONLY this target's tar + sidecar + the merged feed to
`pkg/<VERSION>/` AND `pkg/latest/` (one step — version dir + latest +
historical-feed sweep + public pull-back verification + cross-target
sha coherence gate). "传" is the one-time approval for all of it.
For a staged release (version dir only, latest untouched — the
alpha.34 pattern), copy the three files by hand with hcloud obs cp
instead and say so.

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
  machine that BUILT that target re-running publish — never by a
  machine that does not hold the bytes.

## After green

- Report: sha + artifact path + battery count → the operator's manual
  test gate → publish on the explicit word (see above).
- Tag push is YOUR explicit act (the gate only demands honesty, not
  publication): `git push origin v<VERSION> && git push upstream v<VERSION>`
