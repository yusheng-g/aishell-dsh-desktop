# Build environment: mirror prefetch (China network)

The official packaging chain downloads three asset classes that do NOT honor
the Electron/pnpm mirror variables. On a China-network build machine each one
is a flaky direct international connection; every failure costs a full chain
restart. Prefetch into the official content-addressed caches instead —
checksums are verified by the chain itself, so a byte-identical mirror copy is
indistinguishable from the original.

| Asset | Source | Mirror | Cache location |
|---|---|---|---|
| Electron zip | github releases | `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` (supported natively) | `.desktop-build/downloads/<sha256>` |
| Node runtime | nodejs.org/dist | `https://mirrors.huaweicloud.com/nodejs/…` | `.desktop-build/downloads/<nodeSha256>` |
| Python runtime | github (python-build-standalone) | (no CN mirror; local proxy or retry) | `.desktop-build/downloads/<pythonSha256>` |
| Python wheels | files.pythonhosted.org | `pip download --index-url https://repo.huaweicloud.com/repository/pypi/simple/` (exact pins from `scripts/primary-runtime/lock.json`), verify sha256, place at `downloads/<wheelSha256>` | `.desktop-build/downloads/<wheelSha256>` |

Verified 2026-10-10: node 24.21.0 and all 13 wheels landed byte-identical
from Huawei Cloud mirrors; the chain's own sha256 checks passed on every hit.

Proxy traps on this machine (recorded for CI runners):

- `ALL_PROXY`/`all_proxy` (lowercase) survives `env -u https_proxy -u http_proxy`
  and silently redirects everything to a dead local proxy — always clear all
  six forms when bypassing.
- `ELECTRON_RUN_AS_NODE=1` in an agent shell turns the packaged Electron into
  a plain Node and makes app flags "bad option" — unset it in every launch
  wrapper.
- **Worktree relocation (2026-10-13, Windows line)**: the builder's default
  keep path moved from `/tmp/aishell-base-worktree` to the project sibling
  `<dist-repo>/../aishell-base-worktree` (8.3 short-name avoidance). The
  content-addressed cache lives INSIDE the worktree
  (`apps/desktop/.desktop-build/downloads/`), so a path change means a cold
  cache: the first alpha.6 build spent 5+ minutes re-fetching node/python/
  wheels and died on one fetch (`TypeError: terminated`). When the keep path
  changes, copy the old `downloads/` over first — filenames are sha256, so
  `cp -n` is safe and idempotent.
