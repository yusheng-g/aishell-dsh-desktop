<!-- TRELLIS:START -->
# Trellis Instructions

These instructions are for AI assistants working in this project.

This project is managed by Trellis. The working knowledge you need lives under `.trellis/`:

- `.trellis/workflow.md` — development phases, when to create tasks, skill routing
- `.trellis/spec/` — package- and layer-scoped coding guidelines (read before writing code in a given layer)
- `docs/spec/` — the git-tracked laws of record (dset-patch-law, base-upgrade-law, release-pipeline): the durable copy a fresh clone carries; keep it in sync with the `.trellis/spec/` working mirror in the same commit
- **Spec two-copy sync law**: updating any law in `.trellis/spec/` (e.g. via `trellis-update-spec`) MUST also update its `docs/spec/` twin in the same commit, then `bash builder/release/spec-sync.sh` must print 0 failures — `release.sh check` gates on it (check item 9). New laws: author under `.trellis/spec/`, copy to `docs/spec/`, register in both indexes, add the filename to `spec-sync.sh`'s law arrays.
- `.trellis/workspace/` — per-developer journals and session traces
- `.trellis/tasks/` — active and archived tasks (PRDs, research, jsonl context)

If a Trellis command is available on your platform (e.g. `/trellis:finish-work`, `/trellis:continue`), prefer it over manual steps. Not every platform exposes every command.

If you're using Codex or another agent-capable tool, additional project-scoped helpers may live in:
- `.agents/skills/` — reusable Trellis skills
- `.codex/agents/` — optional custom subagents

Managed by Trellis. Edits outside this block are preserved; edits inside may be overwritten by a future `trellis update`.

<!-- TRELLIS:END -->

# Windows build & release — the single entry point

Any session that builds, verifies, or releases the win-x64 target (fixing a
build-chain bug, shipping a product change, cutting a version) reads
[builder/BUILD-WIN.md](builder/BUILD-WIN.md) FIRST — it carries the
four-repo map, the what-changed-which-lane table (patch / worktree source /
builder script), the environment-prefetch recipes, and the full trap table
(msys tar, pnpm.exe-as-ESM, cdn.sheetjs.com, MSYS `/S` conversion, …).
The one-liner lane is `builder/release/release-win.ps1` (check → build →
battery → publish; the `/release` skill drives it). Persistent product
changes go into `builder/dset/*.patch`, never stay in the worktree.

Product-code changes read `docs/spec/` first (the laws of record indexed
below). After a change: typecheck + relevant vitest suites pass before
delivery — the full-chain build only validates packaging, not logic.
Release stays open to any session via `/release`: whoever fixes it ships
it, gated by check, three-way sha, and the owner's hand-tested
"传latest" word.

# Linux build & release — the single entry point

Any session that builds, verifies, or releases a linux target (x64 or
arm64) reads [builder/BUILD-LINUX.md](builder/BUILD-LINUX.md) first —
the mirror-prefetch recipes (China network), the arm64 machine
walkthrough, and the battery display traps (WSLg black-screen class).
The repo map and the what-changed-which-lane rules live in
[docs/spec/dset-patch-law.md](docs/spec/dset-patch-law.md); the
one-command release lane is
[builder/release/RELEASE-ONE-LINER.md](builder/release/RELEASE-ONE-LINER.md)
(`release.sh` check → build → battery → publish; the `/release` skill
drives it). Persistent product changes go into `builder/dset/*.patch`,
never stay in the worktree.

The product-code and release rules are the same on every platform —
see the paragraph above (docs/spec/ first; typecheck + relevant suites;
release open to any session, gated by check, three-way sha, and the
hand-tested "传latest" word).

# Mac build & release — the single entry point

Any session that builds, verifies, or releases a mac target (x64 or
arm64) reads [docs/mac-build-guide.md](docs/mac-build-guide.md) first —
the environment sections (Node 24 mirror, plugins repo, prefetch), the
§6.2 one-command lane, and the §7 first-release acceptance checklist.
The release lane is native in `release.sh` since 2026-10-26 (darwin host:
check gate with build scope → tag gate → cli.mjs → dmg spot checks
incl. sealed-payload sha pins — the alpha.40 empty-model-catalog
lesson); non-darwin hosts get the manual-mode copy-back print. No mac
battery exists yet — verify.sh is Linux-only, acceptance is the guide's
manual checklist. Persistent product changes go into
`builder/dset/*.patch`, never stay in the worktree.
