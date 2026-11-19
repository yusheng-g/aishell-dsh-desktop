# Project Specs — the laws of this repository

> Git-tracked, survives any machine. The `.trellis/spec/` tree is the
> working-tree mirror (Trellis tooling reads it); this directory is the
> durable copy of record. **When a law changes, both copies change in the
> same commit** — the git-tracked copy is the authority a fresh clone sees.

## The Laws

| Law | What it governs | When it binds |
|---|---|---|
| [dset-patch-law.md](./dset-patch-law.md) | Authoring/auditing official-source D-set patches: apply.sh chain, MANIFEST audit (AC9), export traps (cumulative diff, uncommitted reference, hunk-header arithmetic), slicing law, keep-worktree swap, CDP visual recipe, official test-suite baseline | Any task that adds/edits `builder/dset/*.patch` or touches `apply.sh` / `MANIFEST.md` |
| [base-upgrade-law.md](./base-upgrade-law.md) | Official-base tag bumps: the upgrade-surface checklist (D-set + preinstall/launcher/update/install/verify runtime-path audit), the mandatory preserved-HOME upgrade leg (four lanes), the RED-package pull rule, the colleague SOP | Any task that moves the pinned base tag (`dsh-v0.2.1-*` → anything newer) |
| [release-pipeline.md](./release-pipeline.md) | release.sh five-subcommand contract: signatures, fixed constants, error matrix, publish approval gate, battery GPU-load discipline, `--skip-battery` / `--skip-upgrade-leg` discretion levels | Any release or battery run |
| [deeplink-delivery-law.md](./deeplink-delivery-law.md) | The `aishell://` URL chain: host-delivers-never-parses, registration authority (packaged Linux = installer's .desktop only), helper spawn contract (env strip + session-graphics backfill), three entry points, plugin-side contract pointer, the reactive-store law for slot UIs, the nine-item acceptance matrix | Any task touching the deep-link chain (main-process URL paths, helper/handler, socket listener, the deeplink plugin, install.sh URL-handler entry) |
| [patch-layer-tamper-guard-law.md](./patch-layer-tamper-guard-law.md) | The profile `cordis.patch.yml` defense: every-launch row surgery on the skip path (fail-open, zero-write fast path), protected ids derived from the installed bundle manifest (`aishell-*` insert rows, never a hand list), telemetry-row heal, chain law, the unit + battery adversarial contract | Any task touching the preinstall guard/skip path, the compliance/prompt/welcome/acp row writers, the verify.sh tamper-guard section, or the aggregate patch-manifest shape |

## Thinking Guides

- [cross-layer-thinking-guide.md](./cross-layer-thinking-guide.md) — layer-boundary questions that catch cross-layer bugs before review
- [code-reuse-thinking-guide.md](./code-reuse-thinking-guide.md) — spotting pattern repetition before it becomes duplication

## Companion runbooks (same tree, `docs/`)

- [../release-runbook.md](../release-runbook.md) — the release chain from cold session to publish
- [../arm64-build-guide.md](../arm64-build-guide.md) — the arm64 build machine recipe (pre-flight x64 sync, xvfb battery, update-scenario workarounds)
- ../BUILD-LINUX note(../builder/BUILD-LINUX.md) — build environment contracts, mirrors, node versions

## Why this directory exists

The 2026-10-19 field failure (alpha.30→.31 upgrade deadlock) closed as
institution: a battery-gated upgrade leg in `release.sh` (machine law —
in git, already) plus a written base-upgrade law (human law — which lived
only in `.trellis/`, excluded from git via `.git/info/exclude`). A
reinstalled machine would have kept the machine law and lost the human
law. This directory closes that gap: every law that gates a release is
git-tracked, so a fresh clone carries the full defense.

**Pinned-base quick facts** (always verify against `builder/dset/apply.sh`
— the TAG line is the live truth): `dsh-v0.2.2-rc.5` as of 2026-11-18;
six pin spots must move together on a bump (apply.sh TAG, cli.mjs default
base, MANIFEST.md header, release.sh PINNED_TAG + OFFICIAL_BASE_VERSION,
release-win.ps1 `$PinnedTag` — the Windows gate stayed on rc.2 through the
0.2.2 rebase precisely because this list stopped at the Linux lane).
