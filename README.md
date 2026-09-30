# aishell-dsh-desktop — twb (brand distribution)

This branch is the **AI Shell brand-distribution layer** over the official
DeepSeek Harness desktop. It is a clean break from the original self-built
shell: that history lives on `main` (and the annotated copy on `study`) and
is not developed further.

Everything here lives in [`brand-distribution/`](brand-distribution/):

- `patches/` — source customizations against upstream `apps/desktop`
- `assets/` — AI Shell icons and the welcome wordmark
- `scripts/apply.sh` — apply the layer onto a base checkout
- `README.md` — layout, apply/verify instructions, sync discipline, and the
  Linux-first support plan

The product is built from a `deepseek-harness` fork (see
`brand-distribution/README.md`) with this layer applied on top. Versioning
follows the base repository's line.
