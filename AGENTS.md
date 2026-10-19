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
