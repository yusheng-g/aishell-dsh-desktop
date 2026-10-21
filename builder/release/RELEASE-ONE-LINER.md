# Release: One Command (RELEASE-ONE-LINER)

> The whole release is one command. Do not think, do not plan, do not
> open a workflow — run the line, stop on red. All known incident
> classes are behind mechanical gates in `release.sh` (team-sync gate,
> pin-freshness gate, release-tag gate, own-target law, cross-target
> sha gate). This page exists so ANY session, ANY machine, ANY operator
> can ship without archaeology.

## The command (linux-x64)

```bash
cd <dist-repo>            # aishell-dsh-desktop, branch twb
env -u ELECTRON_RUN_AS_NODE bash builder/release/release.sh all <VERSION> --target linux-x64 --tag --yes
```

Example: `bash builder/release/release.sh all 0.0.1-alpha.36 --target linux-x64 --tag --yes`

What it does, in order — any red step STOPS the line:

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
4. **publish**: uploads ONLY this target's tar + sidecar + the merged
   feed to `pkg/<VERSION>/` and `pkg/latest/`, public pull-back
   verification, feed sweep of every historical dir, cross-target sha
   coherence gate.

`--yes` = your explicit approval to upload to OBS.

## Other targets (run ON that machine — no cross-compilation, ever)

```bash
bash builder/release/release.sh all <VERSION> --target linux-arm64 --tag --yes   # on the arm64 box
bash builder/release/release.sh all <VERSION> --target win-x64    --tag --yes    # on the Windows box (build prints manual steps until the win chain lands)
bash builder/release/release.sh all <VERSION> --target mac-arm64  --tag --yes    # on the Mac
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

- Tag push is YOUR explicit act (the gate only demands honesty, not
  publication): `git push origin v<VERSION> && git push upstream v<VERSION>`
- Report: sha + artifact path + feed state.
