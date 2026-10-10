# aishell-dsh-desktop — AI Shell distribution

This repository is the **AI Shell distribution layer** over the official DeepSeek
Harness desktop (`deepseek-ai/deepseek-harness`). It builds the Huawei Cloud
AI Shell product from a pristine official tag without forking the upstream
packaging chain.

English | [中文](README.zh.md)

Design: [AI-Shell-App-Plan.md](AI-Shell-App-Plan.md) (three-layer architecture) ·
A1 builder design: [docs/a1-builder-design.md](docs/a1-builder-design.md)

## One command to a distributable artifact

```bash
node builder/cli.mjs --dist <version>            # e.g. 0.1.0-a2
```

This runs the **official packaging chain as-is** (pristine tag → official
build scripts → electron-builder) and adds the two injections the design
proved safe:

- **Payload** — the Huawei Cloud plugin set as a fully self-contained offline
  closure (`resources/aishell-payload/`), installed on first launch by the
  preinstaller inside the official profile-init lock;
- **Shell-layer brand swap** — locale strings, welcome wordmark, and icons in
  the packaged asar (outside the digest-protected dsh tree).

Output: `builder/out/ai-shell-<dist>+base<base-tag>-linux-x64.tar.gz` with a
`.sha256` sidecar.

## Layout

```
builder/
  cli.mjs             # build orchestration: dset apply → official chain → post-build
  dset/               # the five single-point patches vs the pinned official tag
    apply.sh          # prepare a pristine-tag worktree with all patches (idempotent)
    MANIFEST.md       # D-set audit: every official-source deviation, count = 5
  payload/
    in/               # pinned plugin tgz from the plugins repo (input contract)
    closure.mjs       # offline closure generator (store resolution, peer law, digest)
    test-offline.sh   # offline dry-run: fresh HOME + bundled pnpm 11.7 + anchored peers
  preinstall/         # runtime preinstaller shipped in extraResources (stamp law)
  out/                # build artifacts (gitignored)
assets/               # brand assets: icons, welcome wordmark
docs/                 # design docs for review
scripts/              # legacy distribution scripts (to be retired in A2; see below)
patches/              # legacy monolithic patches (superseded by builder/dset/)
resources/runtime/    # gitignored experiment trees (knowledge harvested; A2 cleanup)
```

## The D-set: five audited source deviations

Every change to official source is a single, minimal patch, enumerated in
[builder/dset/MANIFEST.md](builder/dset/MANIFEST.md):

| # | Patch | Point |
|---|---|---|
| D1 | linux-support | Linux packaging chain + platform types |
| D2 | home-dir | user data under `~/.aishell` instead of `~/.dsh` |
| D3 | welcome | welcome entry disabled; locale-only startup read |
| D4 | telemetry | `DSH_TELEMETRY_DISABLED=1` before any Host spawn |
| D5 | preinstall-entry | offline payload install inside the profile-init lock |

Base follow-up = pull a new tag → `apply.sh` (rebase one patch if it fails) →
rebuild. Each patch dies independently when upstream absorbs its capability.

## Plugin payload contract

- Input: `aishell-dsh-plugins/packed/aishell/*.tgz` (tgz production is owned
  by the plugins repo; this repo only pins copies in `builder/payload/in/`);
- Offline law: every registry range (plugin-to-plugin, external, platform
  subpackages) is pinned to a payload tgz via workspace overrides; pnpm 11.7
  `--offline` reads no cache;
- Peer law: every `@deepseek-ai/*` package resolves against the packaged
  official tree (never shipped in the payload), so plugins and the Host share
  one version — no dual-version split.

## Verification

Per-build smoke (see `builder/dset/NOTES.md` for the recorded runs):

1. Fresh `HOME` launch → Host ready (`dsh web: http://…`) → window appears;
2. First launch installs all 6 plugins into the desktop profile (stamp with
   digest under `~/.aishell/profiles/desktop/`);
3. `@deepseek-ai/dsh-mcp-client` in the profile resolves to the packaged
   official-tree version.

Known A1 boundaries (tracked in the task artifacts): window title still reads
the official web-document title (digest-protected dsh tree; the brand plugin
owns this in the product track), first-launch has no progress UI yet, and the
offline-network rerun (§4 check 2) is pending the formal verify suite.

## Status

A1 (builder minimal prototype) — in progress. The full §4 verification suite
(offline rerun, packet capture, brand audit) lands with the verify tooling;
repo reorganization (retiring `patches/`, `scripts/apply|build|pack|run`,
`resources/runtime/`) happens in A2 once A1 is accepted.

Legacy note: the `scripts/` and `patches/` trees predate the three-layer
architecture and are kept only as reference until A2 cleanup.
