# aishell-dsh-desktop — AI Shell distribution

This repository is the **AI Shell distribution repository** over the official
DeepSeek Harness desktop (`deepseek-ai/deepseek-harness`). It builds the
Huawei Cloud AI Shell product from a pristine official tag without forking
the upstream packaging chain.

English | [中文](README.zh.md)

Design: [AI-Shell-Plan.md](AI-Shell-Plan.md) ·
A1 builder design: [docs/a1-builder-design.md](docs/a1-builder-design.md)

## I want to change… — the routing table

The one table that maps every change to where it lives (plan §9):

| I want to change… | Where | How it takes effect | Verify |
|---|---|---|---|
| Brand / copy / icons | `assets/` | rebuild | verify.sh brand |
| Plugin features | plugins repo → PR → merge | tgz pinned in `builder/payload/in/` → rebuild | verify.sh preinstall |
| Compliance (telemetry…) | `builder/preinstall/` (profile patch layer at first launch) | rebuild | capture check (CI) |
| Preinstall behavior / closure | `builder/preinstall/`, `builder/payload/` | rebuild + fresh-home launch | verify.sh preinstall |
| Preview-notice suppression | `aishell-preinstall.mjs` `writeWelcomeSuppression` (version literal — bump when the official base bumps `WELCOME_NOTICE_VERSION`) | rebuild | verify.sh cli welcome checks |
| Platform support | `builder/dset/linux-support.patch` (rebase on tag bumps) | rebuild | verify.sh |
| Base upgrade | `builder/dset/MANIFEST.md` (pin) → rebase patches → rebuild | rebuild | full verify suite |
| Plugin management boundary (internalization) | `builder/dset/internalize-plugins.patch` + `builder/preinstall/aishell-preinstall.mjs` (stamp selection check) | rebuild | verify.sh internalize/restore checks |
| Installer behavior | `builder/install/install.sh` | publish | corrupted-artifact smoke |
| CLI launcher / dual-profile preinstall / drift health check | `builder/launcher/aishell` + `builder/preinstall/aishell-preinstall.mjs` (guard reuses the same module) | rebuild | verify.sh cli-form checks |

## Building an artifact

For a release, the one entry point is
[docs/release-runbook.md](docs/release-runbook.md) —
`bash builder/release/release.sh all <V>` (check → build → battery →
publish; read its battery section first). The manual steps below are the
DEBUG path — for inspecting a single stage of the chain, not for cutting a
release.

Prerequisites (one-time): sibling checkouts of the base repo
(`deepseek-harness`, upstream tags fetched) and the plugins repo
(`aishell-dsh-plugins`), plus the mirror prefetch recipe in
[builder/BUILD-LINUX.md](builder/BUILD-LINUX.md) — the official chain downloads
node/python/wheels from sources that ignore the mirror variables, and
prefetching into the content-addressed caches is what makes builds
deterministic on a China-network machine (~10 min cached; first build
without caches is ~40 min and network-dependent).

```bash
node builder/payload/closure.mjs                # ① OPTIONAL: regenerate the plugin payload
                                                  #    by hand. cli.mjs runs closure.mjs
                                                  #    automatically (its [2/5] payload step),
                                                  #    so this is needed only when you want
                                                  #    the closure's digest/manifest WITHOUT
                                                  #    a full build. After changing the plugin
                                                  #    pins (builder/payload/in/), verify the
                                                  #    regenerated files: closure.mjs clears
                                                  #    out/ itself (alpha.11 lesson), but the
                                                  #    reuse check inside cli.mjs only watches
                                                  #    the preinstaller source — diff the in/
                                                  #    tgz pins against payload/out when in
                                                  #    doubt.
node builder/cli.mjs --dist 0.0.1-alpha.1       # ② build (version per the release ladder;
                                                  #    --target linux-arm64 for arm64 — see
                                                  #    docs/arm64-build-guide.md)
bash builder/verify/verify.sh <unpacked>        # ③ verify online (34 checks:
                                                  #    11 existing + 3 internalize + 2 restore)
bash builder/verify/verify.sh <unpacked> --offline   # ④ verify offline (13 checks — the 3
                                                  #    RPC wire checks skip under netns isolation)
```

Supported build targets: `linux-x64` (default) and `linux-arm64` (built and
verified on a native arm64 host — no cross-compilation; mirror the upstream
matrix of one runner per arch). Windows builds run on the Windows machine.
macOS builds (`mac-x64` first, Intel Mac) produce an unsigned dmg
(ad-hoc signed) with the same pre-sealed payload/version identity — run on
the Mac per [docs/mac-build-guide.md](docs/mac-build-guide.md); first
real-mac build pending. The arm64 environment recipe and first-build field
lessons live in
[docs/arm64-build-guide.md](docs/arm64-build-guide.md) plus
[builder/BUILD-LINUX.md](builder/BUILD-LINUX.md).

The upgrade path from a previous build is its own run — `verify.sh <unpacked>
--previous <old-unpacked>` (19 checks cumulative) — covering a profile seeded
by the old payload.

Step ② runs the **official packaging chain as-is** (pristine tag → official
build scripts → electron-builder) and adds the two injections the design
proved safe:

- **Payload** — the Huawei Cloud plugin set as a fully self-contained offline
  closure (`resources/aishell-payload/`), installed on first launch by the
  preinstaller inside the official profile-init lock;
- **Shell-layer brand swap** — locale strings, welcome wordmark, and icons in
  the packaged asar (outside the digest-protected dsh tree).

Output: `builder/out/<dist>/ai-shell-<platform>.<form>` with a `.sha256`
sidecar — the directory is the version and the filename is fixed, mirroring
the OBS layout (pkg/<version>/ai-shell-<platform>.<form>) so publishing
is a directory copy. The form is the target's product shape: the linux-x64
AppImage, the linux-arm64 tar.gz, the win-x64 NSIS .exe, the mac dmg.
The base tag travels in the payload manifest and the
build log.

Build-machine recipe (China network): [builder/BUILD-LINUX.md](builder/BUILD-LINUX.md) —
mirror prefetch into the content-addressed download caches makes the chain
deterministic.

Release operations (build → verify → publish): [docs/release-runbook.md](docs/release-runbook.md) — one entry point, five subcommands.

## Layout

```
builder/
  cli.mjs             # build orchestration: dset apply → official chain → post-build
  dset/               # the eighteen single-point patches vs the pinned official tag
    apply.sh          # prepare a pristine-tag worktree with all patches (idempotent)
    MANIFEST.md       # D-set audit: every official-source deviation, count = 15
  payload/
    in/               # pinned plugin tgz from the plugins repo (input contract)
    closure.mjs       # offline closure generator (store resolution, peer law, digest)
    test-offline.sh   # offline dry-run: fresh HOME + bundled pnpm 11.7 + anchored peers
  preinstall/         # runtime preinstaller shipped in extraResources (stamp law)
  install/install.sh  # end-user one-line installer (OBS channel, sha256 enforced)
  verify/verify.sh    # plan §4 checks 1–4 as one script (incl. --offline netns mode)
  out/                # build artifacts (gitignored)
assets/               # brand assets: icons, welcome wordmark
docs/                 # design docs
```

Compliance content (telemetry disables) is generated by the preinstaller at
first launch as a profile patch layer — there is deliberately no static
compliance directory.

## The D-set: eighteen audited source deviations

Every change to official source is a single, minimal patch, enumerated in
[builder/dset/MANIFEST.md](builder/dset/MANIFEST.md):

| # | Patch | Point |
|---|---|---|
| D1 | linux-support | Linux packaging chain + platform types |
| D2 | home-dir | user data under `~/.aishell` instead of `~/.dsh` |
| D3 | welcome | welcome entry disabled; locale-only startup read |
| D5 | preinstall-entry | offline payload install inside the profile-init lock |
| D6 | windows-brand | Windows brand: NSIS strings, locale, welcome wordmark, installer assets (embedded in the exe where post-build swaps cannot reach) |
| D7 | internalize-plugins | the preinstalled `@huaweidevtools/*` set hidden from the Plugins page and its write paths refused (`management-required`) |
| D8 | identity-isolation | runtime identity isolation: `app.setName('AI Shell')` + `aishell://` (single-instance lock and URL handler never shared with the official desktop) |
| D9 | windows-pnpm-js-entry | Windows + Linux: `runPnpm` substitutes `bin/pnpm.mjs` when `npm_execpath` points at a native pnpm binary (`.exe` / ELF) |
| D10 | linux-menu-i18n | Linux native menu i18n: context menus and the in-page application menu's Quit label — Chromium's role defaults are English-only on Linux (menubar labels retired with D11) |
| D11 | linux-chrome-theme | Linux self-drawn chrome: the Windows caption mechanism (hidden titlebar + overlay, in-page menus, measured-palette sync) rides on Linux, so the titlebar and menus follow the in-app theme |
| D12 | aishell-command | Auto-installs the `aishell` command on all platforms: Windows via the NSIS PATH entry, macOS via install.sh's symlink (`/usr/local/bin` when writable, else `~/.local/bin` as on Linux); the "Manage dsh Command" menu item is retired everywhere (it pointed at a broken template in AI Shell artifacts and duplicated the dist's own install) |
| D13 | workspace-proxy | The `--proxy-auth` conditional gate: under Huawei Cloud Workspace's Set-Cookie-stripping reverse proxy, cookie auth and the browser-trust fence are skipped (the Host allow-list stays) — opt-in via the CLI flag; local direct-connect and the desktop App paths are unchanged |
| D14 | mandatory-policy-off | `DSH_DESKTOP_MANDATORY_UPDATE_DISABLED=1` omits the mandatory-update policy from the packaged manifest — the distribution ships its own updater (A3) and must not bake a probe-able policy origin |
| D15 | first-party-update-menu | The Application menu's "Check for Updates…" asks the distribution's own updater (A3) instead of the inert official one — async, so the menu never blocks; informs only — installs stay user-invoked (`aishell upgrade`); rev11 (mac first release) degrades the download action to a manual-download dialog when the packaged launcher is absent; rev13 (macOS) runs the whole upgrade in-app: pinned re-check, resumable curl download + streamed sha256 verify (osascript notifications), then the update module's `darwin-install` subcommand finishes mount/replace/relaunch after a consent-clean quit; the stripped-artifact manual-download fallback stays for Linux/Windows; rev17 (2026-11-23) fixes the Windows 下载更新 dead click: the Host's admission lock drains only writes and caps the drain at 5 s (the deeplink plugin's permanent GET SSE no longer holds it), a failed lock unlocks the Host, and a failed handoff shows the standard failure dialog instead of a silent console.error |
| D16 | dialog-lifecycle | Dialog lifecycle robustness: input release is idempotent on every teardown path (destroy()-bypass left the parent input-blocked), and a page that never reaches ready-to-show now hits the show-law + 10s visibility deadline instead of lingering as an invisible modal swallowing input; both latent upstream, surfaced by A3. rev3: the changelog dialog's detail block scrolls INSIDE itself (`max-height: min(420px, 50vh)` + `overflow-y: auto`, card a flex column, actions pinned) — a 15+ line changelog no longer stretches the whole card toward the viewport cap |
| D17 | linux-close-quits | Linux X-button exits: the official close-to-background design has no return channel on Linux (tray and hide-notice are Windows-only), so a hidden window read as "window gone, processes stay"; close now routes through the app's own quit chain, keeping the running-task confirmation |
| D22 | deeplink-host-delivery | `aishell://` deep-link host delivery: the OS hand-off (scheme registration, argv/open-url/second-instance entry points, single-instance exit(0)) reaches the Host's `deepLinks` service unmodified — the host never parses; a Linux-packaged socket fast path lets warm clicks reach the running app without a second Electron process, with a helper (the .desktop Exec target) routing socket-hit vs cold-start spawn |

Base follow-up = pull a new tag → `apply.sh` (rebase one patch if it fails) →
rebuild. Each patch dies independently when upstream absorbs its capability.

## Plugin payload contract

- Input: `aishell-dsh-plugins/packed/aishell/*.tgz` (tgz production is owned
  by the plugins repo; this repo pins copies in `builder/payload/in/`);
- Offline law: every registry range (plugin-to-plugin, external, platform
  subpackages) is pinned to a payload tgz via workspace overrides; pnpm 11.7
  `--offline` reads no cache;
- Peer law: every `@deepseek-ai/*` package resolves against the packaged
  official tree (never shipped in the payload), so plugins and the Host share
  one version — no dual-version split.

## Install / Uninstall (end users)

```bash
# One-line install (downloads from the OBS latest channel, verifies the
# checksum before unpacking, sets up the aishell command and the
# applications-menu entry, then starts the app: under the curl pipe it
# launches directly; run interactively it asks "Start AI Shell now?"
# and Enter starts it; a headless server prints the web-form guidance
# instead and starts nothing; asks before closing an
# already-running instance when UPGRADING):
curl -fsSL https://aishell.obs.cn-north-4.myhuaweicloud.com/pkg/install.sh | bash

# One-line uninstall (removes the app, launcher, menu entry, and PATH lines;
# asks whether to also delete user data in ~/.aishell — consent then requires
# typing "yes" on a second confirmation naming what is lost; declining,
# or no answer, keeps it; --purge-data skips both questions):
curl -fsSL https://aishell.obs.cn-north-4.myhuaweicloud.com/pkg/uninstall.sh | bash
```

Headless servers: the installer detects missing Electron runtime libraries
(the GTK/NSS/ALSA chain a no-desktop image lacks) against the unpacked
binary and installs them via the host's package manager (apt / dnf / yum).
With root it just does it; without usable sudo it prints the exact manual
command instead — the install itself still completes.

## The `aishell` command (CLI form)

The `aishell` command on PATH is the **CLI entry** (plan §1.5, route A5) —
the same allocation the official DSH uses for `dsh` on macOS (PATH command
= CLI; the desktop launches via its icon/menu). The desktop GUI is not
launched through the command anymore: an upgrade from an earlier alpha
rebinds `aishell` from the desktop exec to the CLI launcher (a behavior
change — deliberate, documented here in both languages).

All three desktop platforms install the command: Linux via install.sh's
symlink into `~/.local/bin`, Windows via the NSIS user-PATH entry, macOS
via install.sh's symlink (`/usr/local/bin` when writable, else
`~/.local/bin` plus a shell-rc PATH line). On macOS, a machine upgrading
from an earlier alpha (whose menu installed `dsh`) gets the legacy command
retired automatically by ownership. **CLI `upgrade` is not supported on
macOS yet** — running it there points you at the in-app menu upgrade (the
menu chain performs the same download, verify, and replace).

```bash
aishell web                 # boot the web profile: serves the web UI locally
aishell acp                 # serve the ACP stdio API (for editor/IDE agent integrations; Linux)
aishell credentials status  # check the stored Huawei Cloud credentials (set/clear too)
aishell --version           # print the distribution version
aishell plugin --profile web add <pkg>   # official plugin subcommand (forwarded to pnpm)
aishell --permission danger-full-access --huaweicloud-permission read-write web
                            # declare the permission posture of this launch (see below)
```

**Editor/IDE agent integration (ACP)**: `aishell acp` speaks the Agent
Client Protocol over stdio. Point an ACP-capable editor or client at the
command (`aishell acp` — equivalent to `aishell --profile acp`); the
profile seeds itself on first use and the agent answers with the
`aishell-acp` identity. Currently Linux-only branding: the Windows/macOS
builds brand at the source-patch level and do not yet carry the ACP
identity swap, so clients there still see the upstream agent name.

Port behavior: `aishell web` serves on an OS-assigned free port by default
(the launcher injects `--port 0` — the same mechanism the desktop form
uses — so it never collides with a native dsh sandbox or anything else on
the official 3080 default; the actual URL is printed on startup). An
explicit `--port N` is always respected.

### Headless and remote use (servers, ECS, SSH)

`aishell web` needs no desktop — it is a plain HTTP server. The flags
below are the official web profile's own startup flags, passed through
by the launcher unchanged (see `aishell web -h` for the full list):

- `--no-open` — never try to launch a browser (the sensible default on a
  headless box; over SSH the web app already skips the browser on its own)
- `--host <ip>` — bind one concrete local interface address instead of
  127.0.0.1. `0.0.0.0` is **rejected on purpose** upstream (it would
  expose remote code execution to the whole network) — always name a
  specific address (find yours: `hostname -I`, or `ip addr`)
- `--port <n>` — fixed port instead of the OS-assigned one
- `--trusted-host <authority>` — admit a non-loopback authority (host or
  host:port, repeatable) at the `/api` browser-trust fence; needed when
  you reach the server through anything other than its bind IP/loopback
- `--tls-cert <file>` + `--tls-key <file>` — serve HTTPS with your own
  certificate chain and (unencrypted) private key; both must be given
  together
- `--public-url <url>` — advertise a different root (e.g. behind a
  prefix-stripping HTTPS reverse proxy)

**Option 1 — SSH port forward (recommended).** Zero new flags, zero extra
exposure: the server keeps binding loopback, and you tunnel it home.

```bash
# on your laptop:
ssh -L 8080:127.0.0.1:8080 root@<server>
# on the server:
aishell web --no-open --port 8080
# then open, on the laptop, the URL the server printed:
#   http://127.0.0.1:8080/?token=…
```

**Option 2 — direct bind on a server interface.** For LAN/VM access where
an SSH tunnel is impractical. The `--host` value is the machine's own LAN
address — one line finds it: `hostname -I` (or `ip addr`). On a cloud
server that is the internal address the public IP maps to: bind the LAN
address, and hand the public one to `--public-url` / `--trusted-host` —
the printed URL is then the public, directly-openable one. The startup URL
carries the token; the plain-HTTP warning the app prints on non-loopback
binds is real — prefer TLS whenever the network is not fully trusted.

```bash
# LAN (hostname -I printed 10.0.0.7):
aishell web --no-open --host 10.0.0.7 --port 8080 --trusted-host 10.0.0.7:8080
# cloud server, public IP, no proxy (hostname -I printed 192.168.0.151;
# the app prints http://120.46.149.9:8080/?token=… — paste-ready):
aishell web --no-open --host 192.168.0.151 --port 8080 \
  --public-url http://120.46.149.9:8080/ --trusted-host 120.46.149.9
# HTTPS variant (your own certificate; behind a proxy or domain):
aishell web --no-open --host 10.0.0.7 --port 8080 \
  --public-url https://app.example/ui/ --trusted-host app.example \
  --tls-cert ./server-chain.pem --tls-key ./server-key.pem
```

The same flags serve the proxy-auth scenario described next.

### Huawei Cloud credentials on a server (no browser form)

The credential form lives in the web UI's composer — wherever no browser
page exists (`aishell acp`, `aishell --profile sdk`, a CI pipeline), there
is structurally no form to fill. The `aishell credentials` command is the
formless entry into the same credential store the form writes:

```bash
aishell credentials set       # interactive prompts on a terminal
aishell credentials status    # configured/unconfigured + which account
aishell credentials clear     # remove the stored Huawei Cloud credentials
```

`set` verifies the pair against Huawei Cloud IAM before storing it, so a
typo or a revoked key is refused and never disturbs credentials already
stored. On a machine where no terminal interaction is possible (CI), pipe
the values in — line 1 Access Key, line 2 Secret Key, line 3 the optional
SecurityToken:

```bash
printf '%s\n%s' "$CI_ACCESS_KEY" "$CI_SECRET_KEY" | aishell credentials set
```

Secrets are accepted **only via stdin** — never as command arguments
(`ps` and `/proc` expose the command line to every user on the machine),
never echoed, and never printed back by `status`. If IAM cannot be
reached, `set` reports a network failure and stores nothing — it never
reports working credentials as invalid.

### Proxy environments (optional)

`aishell web --proxy-auth` — for Huawei Cloud Workspace (华为云桌面) reverse-
proxy environments where the proxy strips Set-Cookie response headers and the
web form's token→Cookie exchange fails. The flag conditionally skips cookie
authentication and the /api browser-trust fence (the Host authority check
stays). Only use it inside such a proxy environment; without the flag the
authentication behavior is identical to the official baseline. The Workspace
WAF remains the security boundary.

### Permission flags (launch posture)

AI Shell has **two independent permission systems**, and the two launch
flags keep them separate on purpose — `--permission` governs what the AI
may do on **this machine's local disk and shell** (the sandbox + approval
posture), `--huaweicloud-permission` governs what it may do to **real
Huawei Cloud resources in the account** (create/modify/delete). Naming one
says nothing about the other:

```bash
aishell --permission <read-only|workspace-write|danger-full-access> <command>
aishell --huaweicloud-permission <read-only|read-write> <command>
```

- `--permission` accepts the official three-level presets. `workspace-write`
  is the default; `danger-full-access` fully opens the local sandbox (the AI
  may read, write, and run anything without asking — a warning is printed).
  `read-only` additionally locks every write outside the sandbox posture.
- `--huaweicloud-permission` accepts `read-only` (the built-in default —
  the AI can inspect cloud resources but not change them) and `read-write`
  (it may create, modify, and delete real cloud resources — a warning is
  printed). The value normalizes to `read_only`/`read_write` internally.
- Both flags accept `--flag value` and `--flag=value`, in any position
  before or after the subcommand. Repeating a flag is legal: the last
  occurrence wins. An invalid or missing value is a usage error (exit 2)
  and launches nothing.
- Precedence: flag > ambient environment export > built-in default.

There are **three scopes** for setting the posture — pick the one that
matches how long you want it to hold:

| Surface | Scope | Lifespan |
|---|---|---|
| `--permission` / `--huaweicloud-permission` flag | this launch | expires when the command exits |
| Web UI preset picker + `/permission` command | this session | session log; a restart returns to the default |
| `export DSH_PERMISSION_MODE=…` | this machine | until you remove the line from your shell profile |

The launch flags are consumed by the launcher itself — they never reach the
official CLI (which would reject them as unknown options), and neither
value is written to any file: the declared posture lives and dies with the
process it was declared for. Desktop (icon) launches have no flag path by
design — the UI is their surface.

```bash
# web form with the local sandbox fully open for this launch:
aishell --permission danger-full-access web
# editor integration (ACP) that may only read this machine:
aishell --permission read-only acp
# one-shot task on a server, allowed to modify real cloud resources:
aishell --huaweicloud-permission read-write headless "plan the rollout"
# CI pipeline: declare the posture explicitly, never rely on ambient state:
aishell --permission danger-full-access --huaweicloud-permission read-write \
  headless "apply the tag to the production cluster"
```

**What the launch flags govern — new sessions.** `--permission` decides
what a session *begins with*; sessions are individual state (each keeps
the posture it started with, which is the harness's per-session design).
Two consequences worth knowing:

- The web client reuses a stored *blank* session (zero turns, same
  workspace) instead of minting one — a space- and state-saving design.
  A blank pinned by an earlier launch answers to that launch's
  declaration, not this one's. When a `--permission` flag rides the
  launch, the launcher archives every stored blank session first, so
  the first conversation you open is born under the flag you just
  declared. Archiving never deletes: the sessions stay in the archive
  and can be restored from the UI at any time. Caveat: an unsent draft
  in a blank session is not reachable while it is archived — send or
  copy drafts you care about before launching with the flag.
- Opening a *historical* session shows that session's own recorded
  posture — the launch flags do not reach into it. Switch those with
  the in-conversation permission picker.

## Self-update (first-party updater, plan A3)

Updates are discovered, downloaded, and installed by the distribution's
own machinery — feed metadata on our OBS, sha256-verified downloads, and
the same install chain the one-line installer uses. No electron-updater;
no update prompt ever interrupts you.

```bash
aishell --version         # prints the DISTRIBUTION version (not the base)
aishell upgrade           # check + download + install the newer release
```

- **CLI/Web form**: every `aishell` invocation runs a background update
  check (cached 12h; offline reuse, no startup delay). A newer release
  prints one line — `new version <ver> available, run: aishell upgrade`.
  `aishell upgrade` then runs the full install chain (asks before closing
  a running instance; a refusal aborts with nothing changed).
- **Desktop form**: the applications-menu entry asks, you decide. A newer
  version brings up a dialog ("现在升级 / 暂不升级") — choosing "not now"
  records the decline and that version is never asked about again; the
  menu's "Check for Updates…" re-asks on demand, any time you want it.
  Nothing downloads, stages, or installs without your choice.
- **Channels**: an install tracks `latest/` (or the pinned version dir it
  was installed from — `AISHELL_CHANNEL=<version>` at install time);
  upgrades preserve that choice. Downgrades are refused (feed version ≤
  local → no update).
- **Failure behavior**: a failed download leaves the current install
  untouched — no half-installed state.

What the launcher does before the CLI starts (one sub-second check per
invocation):

- pins `DSH_HOME` to `~/.aishell` — the official data-directory knob, so
  CLI invocations share the desktop's data domain (plugins, credentials);
- runs the same preinstaller module the desktop's first launch uses
  (`resources/aishell-payload/aishell-preinstall.mjs`) against the web
  profile: a fresh home installs the full Huawei Cloud plugin set offline
  before the web Host boots; a drifted profile (e.g. a manual
  `plugin add` rewrote a dependency to a registry range) is pulled back to
  the verified payload combination (plan §2.2 health check);
- a profile-local lock serializes concurrent first-runs.

Coexistence with the official DSH: separate command names (`aishell` vs
`dsh`), separate data domains (`~/.aishell` vs `~/.dsh`), independent
profile locks (desktop and web profiles are different directories); the
installer prints a note when it detects an official `dsh` on the machine.

## Releases

- Dist versions are independent semver (plan §8); 0.x marks the
  externally-unstable stage. First release: `0.0.1-alpha.1`.
- OBS layout: version directories side by side with a `latest/` pointer —
  `pkg/<version>/ai-shell-<platform>.<form>` (+ `.sha256`; the form is
  the target's product shape — AppImage, tar.gz, exe, dmg) and the same
  file set under `pkg/latest/`; the installer defaults to `latest`
  (`AISHELL_CHANNEL=<version>` pins a release) and verifies the checksum
  before unpacking.
- Uploads happen only on explicit maintainer instruction.
