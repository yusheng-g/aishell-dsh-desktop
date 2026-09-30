# AI Shell brand distribution (twb)

This branch carries the **AI Shell customization layer** over the official
DeepSeek Harness desktop (`deepseek-ai/deepseek-harness`, `apps/desktop`).

Per the team decision this branch is a **clean break (3b)**: it does not
continue the original self-built shell (that history stays on `main` /
`study`). The distribution follows the **base repository's version line**
(currently `0.2.0-rc.1`) instead of carrying its own version.

## Repository layout

```
brand-distribution/
├── patches/text-customization.patch   # source changes vs upstream/master
├── assets/                           # binary brand assets (icons, wordmark)
├── scripts/apply.sh                  # apply the layer onto a base checkout
└── README.md
```

## What the layer contains (15 files over upstream)

| Area | Files | Content |
|------|-------|---------|
| Plugin preload | `apps/desktop/src/project-manager.ts` | dev project bundles gain `@huaweicloud/aishell-dsh-base`; the five plugin packages are linked from the sibling `aishell-dsh-plugins` checkout when present |
| Copy & branding | `apps/desktop/src/locale.ts`, `apps/desktop/src/main.ts` | About/menu/tray/update/welcome strings in both locales, About panel name |
| Document title | `apps/web/vite.config.ts`, `apps/web/index.html`, `scripts/client-build-environment.ts` | default client title `AI Shell` |
| Builder identity | `apps/desktop/scripts/electron-builder-config.mjs` | productName, protocol name, mic usage description |
| Assets | `apps/desktop/resources/*`, `apps/desktop/renderer/assets/welcome-brand.svg` | AI Shell application icons, re-rendered Windows tray icon, composed welcome wordmark |

## Base repository

The base lives in the fork `Web-Ton/deepseek-harness` (upstream:
`deepseek-ai/deepseek-harness`). Keep the fork's `master` clean and apply
this layer on top for AI Shell builds; upstream releases are merged into the
fork first, then this layer is rebased (or the patch regenerated) against the
new base.

## Apply

```sh
bash brand-distribution/scripts/apply.sh ~/project/deepseek-harness ~/project/aishell-dsh-plugins
cd ~/project/deepseek-harness
pnpm run dev:desktop
```

Verify after applying: window title *AI Shell*, welcome wordmark centered,
sidebar brand shows the aishell mark, and the boot manifest contains the
aishell entries (`aishell×10` over the authenticated index).

## Plugin repository

Plugins come from the sibling `aishell-dsh-plugins` checkout (peer-pinned to
the base version line). Changes to plugins go through a branch on the
personal fork → PR → owner merge; never edit them inside the base checkout.

## Linux support (next engineering task, first-priority)

Upstream only ships mac/win targets. AI Shell must support Linux **first**:
add `linux-x64` to `SUPPORTED_TARGETS`, wire the native build, and enable
electron-builder Linux targets. Keep the diff minimal and upstreamable.
