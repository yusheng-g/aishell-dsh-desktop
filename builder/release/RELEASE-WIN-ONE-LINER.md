# Release on Windows: One Page (RELEASE-WIN-ONE-LINER)

> The Windows twin of RELEASE-ONE-LINER.md. Same discipline, PowerShell
> shape: build + verify green → the version dir uploads automatically +
> the release tag pushes → the operator hand-tests → the word "传latest"
> flips the whole channel. Red steps stop the line; nothing bypasses a
> gate. Born 2026-10-21 from the x64-side discipline after four alphas
> shipped through it in one day.

## Prerequisites (already installed on this machine)

- Git for Windows (Git Bash rides along — apply.sh is bash), Node 24,
  pnpm, KooCLI (`hcloud.exe`, credentials configured: `hcloud obs ls
  obs://aishell/pkg/` must list), Claude Code (Windows native).
- Three repos side by side under e.g. `C:\Users\<you>\project\`:
  `aishell-dsh-desktop` (branch twb), `aishell-dsh-plugins` (main +
  `team` remote), `deepseek-harness` (clone shallow: `git clone --depth
  1 --branch master ...`; the `dsh-v*` tags live ONLY on the official
  `deepseek-ai/deepseek-harness` — the Web-Ton fork carries none — so
  add `upstream` and fetch the pinned tag from there:
  `git fetch --depth 1 upstream tag dsh-v0.2.1-rc.2`).
- Global git config done: `core.autocrlf false`, `core.longpaths true`.

## Prefetch (first build only — China network)

The official chain's `prepare:runtime` pulls Node/Python/wheels from
international sources and WILL time out. Follow
[docs/windows-build-troubleshooting.md](../../docs/windows-build-troubleshooting.md)
sections 1.1–1.3 exactly (mirror URLs + sha checks against
`aishell-base-worktree/scripts/primary-runtime/lock.json`).
Also: `pnpm config set registry https://registry.npmmirror.com`.

## The command — build + verify

```powershell
cd C:\Users\<you>\project\aishell-dsh-desktop

# 30-second pre-sync (the 0.0.6 incident's law: team/main is the authority)
cd ..\aishell-dsh-plugins; git fetch team; git merge --ff-only team/main
cd ..\aishell-dsh-desktop; git fetch origin; git merge --ff-only
# If the plugins version line moved: re-pack + re-pin per
# builder/payload/in/PAYLOAD-IN.md, commit, push — THEN release.

# Build (tag law: no tag, no build — same as the Linux side)
node builder/cli.mjs --dist <VERSION> --target win-x64
git tag -a v<VERSION> -m "dist release <VERSION> (win-x64)"
git push origin v<VERSION>
git push upstream v<VERSION>   # SSH URL — upstream's HTTPS times out from CN
# Multi-platform note: a version the OTHER side already released carries its
# tag (check `git ls-remote origin refs/tags/v<VERSION>` FIRST). Do NOT
# re-create or re-push it — build from the tagged commit (checkout the tag)
# and skip both tag lines above. Pushing anyway is harmless ("up-to-date")
# but is noise that hides a real question: which commit is the tag on?

# Branch pushes are DUAL too (owner decision 2026-10-22, after a missed
# push hid three commits from team/main): every `git push origin twb` pairs
# with `git push upstream twb`. upstream's remote URL must be the SSH form
# (git@github.com:yusheng-g/aishell-dsh-desktop.git) — HTTPS times out.

# Verify (the Windows battery — NSIS install + all sections + update)
powershell -ExecutionPolicy Bypass -File builder\verify\verify-win.ps1 `
  -Installer builder\out\<VERSION>\ai-shell-win-x64-setup.exe
```

A red step STOPS everything: read the FAIL line, fix, re-run. Never
bypass, never touch another platform's files on the channel.

## Green → auto-finish (no extra instruction)

1. Version dir (the hand-test staging area):
   ```powershell
   hcloud obs cp builder\out\<VERSION>\ai-shell-win-x64-setup.exe "obs://aishell/pkg/<VERSION>/" -f -acl=public-read -threshold=419430400
   hcloud obs cp builder\out\<VERSION>\ai-shell-win-x64-setup.exe.sha256 "obs://aishell/pkg/<VERSION>/" -f -acl=public-read
   # update.json: MERGE, never blind-copy. If pkg/<VERSION>/ already carries
   # a feed (another arch published here first — linux-x64 usually has),
   # copying YOUR single-platform feed over it ERASES their entries — the
   # alpha.38 incident (2026-10-22): a win-side blind upload wiped three
   # platforms from the version dir's feed. Pull the remote feed if present,
   # swap in win-x64's entry (sha from this build), keep every other entry
   # as-is, then push back.
   ```
2. Pull-back verify: download the sidecar + exe head from
   `https://aishell.obs.cn-north-4.myhuaweicloud.com/pkg/<VERSION>/`
   — sha match, byte size match. Never trust the upload tool's success.
3. Tag push (origin; upstream too if you own it from this machine) —
   skip when the tag already exists remotely (other platform released this
   version first; see the multi-platform note in the build section).
4. Report sha + download link → "latest 待你手测后说'传latest'".

## "传latest" — the formal release, one step

```powershell
# a) this target's artifacts to latest/ (own-target law: ONLY win-x64's files)
hcloud obs cp builder\out\<VERSION>\ai-shell-win-x64-setup.exe "obs://aishell/pkg/latest/ai-shell-win-x64-setup.exe" -f -acl=public-read -threshold=419430400
hcloud obs cp builder\out\<VERSION>\ai-shell-win-x64-setup.exe.sha256 "obs://aishell/pkg/latest/ai-shell-win-x64-setup.exe.sha256" -f -acl=public-read

# b) merge latest/update.json: pull the remote feed, swap the win-x64
#    entry's sha with this build's, KEEP every other platform's entry,
#    set version/channel to <VERSION>, update releasedAt, push back.

# c) historical-feed sweep: every old version dir flips to <VERSION>.
#    PowerShell equivalent of refresh-feeds.sh (list pkg/ version dirs,
#    copy the root-relative rewritten feed to each). Until release.ps1
#    lands, this can be driven by the WSL side or by a small ps1 loop.

# d) verify from the public URL: latest feed's win-x64 sha == sidecar ==
#    this build; latest and every historical dir advertise <VERSION>.
```

## Notes the Windows side owns

- Spot checks a/b/c are SKIP for win-x64 by design (sealed .exe — the
  battery IS the verification).
- The win-x64 closure regenerates per-target (win keyring natives) —
  the pin-drift gate handles it; just don't copy Linux's payload/out.
- `release.sh` (bash) refuses win publish on purpose: Windows publishing
  is THIS machine's job. Don't fight that guard from WSL.
- release.ps1 (Windows gate twin: team-sync, pin freshness, tag,
  installer freshness) is planned — until it lands, the pre-sync block
  above is the discipline. Keep it honest.
