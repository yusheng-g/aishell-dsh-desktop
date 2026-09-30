# aishell-dsh-desktop — twb

This branch is the **AI Shell brand-distribution layer** over the official
DeepSeek Harness desktop (`deepseek-ai/deepseek-harness`, `apps/desktop`).
It is a clean break from the original self-built shell — that history lives
on `main` (and the annotated copy on `study`) and is not developed further.

## Layout

```
patches/text-customization.patch   # brand + plugin-preload changes vs upstream/master
patches/linux-support.patch         # linux-x64/arm64 target support (upstream ships mac/win only)
assets/                            # binary brand assets (icons, wordmark)
scripts/apply.sh                   # apply the layer onto a base checkout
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
bash scripts/apply.sh ~/project/deepseek-harness ~/project/aishell-dsh-plugins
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

## Linux support

Shipped in `patches/linux-support.patch`: linux-x64 and linux-arm64 join the
desktop build/package/upload targets, the Electron binary path, the Platform
client-header platform union, and the packaging environment (`.env.linux`,
unsigned). The runtime lock already carried full Linux payloads upstream.
Native linux-x64 dev verified end to end (Host up, aishell×10 in boot).
linux-arm64 entries are in place but await real-hardware verification.
