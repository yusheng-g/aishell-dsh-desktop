# aishell-dsh-desktop — AI Shell brand distribution

This repository is the **AI Shell brand-distribution layer** over the official
DeepSeek Harness desktop (`deepseek-ai/deepseek-harness`, `apps/desktop`):
the customizations that turn the upstream shell into Huawei Cloud AI Shell.

English | [中文](README.zh.md)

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

The base lives in a fork of upstream `deepseek-ai/deepseek-harness`
(currently `Web-Ton/deepseek-harness`). Keep the fork's `master` clean and
apply this layer on top for AI Shell builds; upstream releases are merged into
the baseline fork first, then this layer is rebased (or the patch regenerated)
against the new base.

## Install (end users)

Linux x64 users do not need to clone anything — one line installs and starts
AI Shell from the team OBS bucket:

```sh
curl -fsSL https://t-web.obs.cn-north-4.myhuaweicloud.com/aishell/install-aishell.sh | bash
```

The installer pulls the `latest/` channel by default and verifies the SHA256
checksum of the download before unpacking. To pin a specific release
(e.g. `0.2.1-alpha.1`):

```sh
AISHELL_CHANNEL=0.2.1-alpha.1 curl -fsSL https://t-web.obs.cn-north-4.myhuaweicloud.com/aishell/install-aishell.sh | bash
```

The welcome page has a single "Enter AI Shell" action — Huawei Cloud
credentials are not configured there. After entering, the credential entry on
a blank session's hero (AK/SK from the keyring) handles authentication. The
five DeepSeek identity plugin rows (account login, account LLM, and the
official API-key LLM) are disabled in the aishell bundle, so the settings and
models pages carry no DeepSeek identity entry either.

## Quick start (builders)

The one command that matters — clone the three repositories as sibling
directories (below), then:

```sh
bash aishell-dsh-desktop/scripts/build.sh linux-x64 --apply
```

That applies this layer to the base and produces a shareable AI Shell
artifact. Then:

```sh
bash aishell-dsh-desktop/scripts/run.sh linux-x64    # launch the artifact to verify
bash aishell-dsh-desktop/scripts/pack.sh linux-x64    # wrap it into ai-shell-linux-x64.tar.gz
```

For development instead of an artifact:

```sh
bash aishell-dsh-desktop/scripts/apply.sh deepseek-harness aishell-dsh-plugins
cd deepseek-harness
pnpm install
pnpm run dev:desktop        # development launch
```

Run the commands above from the parent directory holding the three checkouts
(or use absolute paths everywhere).

Three repositories make a working environment — this layer, the base, and the
plugins. Clone the **team-designated baseline forks** below (the baseline is
what guarantees everyone builds the same verified code; when the baseline
moves, the owner announces the new fork):

```sh
# 1) the layer (this repository)
git clone https://github.com/yusheng-g/aishell-dsh-desktop.git -b twb
# 2) the base — fork of upstream deepseek-ai/deepseek-harness
git clone https://github.com/Web-Ton/deepseek-harness.git
# 3) the plugins — fork of the team repository (private; ask the owner
#    yusheng-g for access if the clone is rejected)
git clone https://github.com/Web-Ton/aishell-dsh-plugins.git
```

Keep the three checkouts as **sibling directories** (the plugin preload links
`../aishell-dsh-plugins` from the base).

China-network note: dependency installs and the first build download
Electron/Node/Python payloads from GitHub and nodejs.org; set
`COREPACK_NPM_REGISTRY=https://registry.npmmirror.com`,
`ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`, and mirror the
primary-runtime assets when fetches fail.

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
the base version line). The team repository is private (`yusheng-g` owns it;
access by invitation) and the baseline fork is used for reads. Changes to
plugins go through a branch on the personal fork → PR → owner merge; never
edit them inside the base checkout.

## Linux support

Shipped in `patches/linux-support.patch`: linux-x64 and linux-arm64 join the
desktop build/package/upload targets, the Electron binary path, the Platform
client-header platform union, and the packaging environment (`.env.linux`,
unsigned). The runtime lock already carried full Linux payloads upstream.
Native linux-x64 dev and packaging verified end to end (Host up, aishell×10 in boot; package:linux:x64 produces the shareable artifact).
linux-arm64 entries are in place but await real-hardware verification.
