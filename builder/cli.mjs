#!/usr/bin/env node
/**
 * aishell-builder CLI (A1 Phase 3).
 *
 *   node builder/cli.mjs --base <tag> --dist <version> [--target linux-x64|linux-arm64|win-x64|mac-x64|mac-arm64] [--keep-worktree <path>]
 *
 * One command from a clean official tag to a distributable AI Shell artifact:
 *   1. dset apply   — pristine base tag + the six D-set patches (builder/dset/apply.sh)
 *   2. payload      — regenerate the plugin closure unless already present
 *   3. dotenv       — write apps/desktop/.env.<platform> (release settings; the official
 *                     chain reads ONLY dotenv files, ambient env is regex-dropped)
 *   4. official chain — pnpm run package:<target> -- --unsigned, as-is
 *   5. post-build   — Sealed packagers (Windows NSIS .exe, macOS dmg, the linux-x64
 *                     AppImage) get payload injected pre-chain via extraResources
 *                     (the D14 patch) and the product is located + renamed; the
 *                     linux-arm64 --dir lane injects payload post-chain into the
 *                     unpacked directory, swaps asar brand, and tars it.
 *
 * The official chain is driven, never forked: every step above runs the stock
 * scripts in the prepared worktree. All injection happens at the two points the
 * plan proved safe (shell-layer asar files and extraResources — never the
 * digest-protected dsh tree), and sealed packagers take their dist layer
 * pre-chain because each one writes the product in a single pass a post-inject
 * cannot reach: NSIS compiles the .exe in the same electron-builder call that
 * builds win-unpacked/, the dmg's .app is ad-hoc signed in one call (patching
 * post-chain would break the signature — Gatekeeper reads "damaged"), and the
 * AppImage's mksquashfs snapshots the unpacked tree after the afterPack hook.
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve, dirname, basename } from 'node:path'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { parseReleaseChangelog } from './update/update-lib.mjs'
import { emitStatus, phaseFromRecordLine } from './dashboard/status.mjs'
import { runAsarBrandSwap, readPackedFile } from './brand/asar-brand-swap.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const DIST_REPO = resolve(HERE, '..')
// Use a path without 8.3 short names — TypeScript project references break when
// the same file appears as both C:\Users\WangZhaosen\... and C:\Users\WANGZH~1\...
// (the Temp dir resolves to the short form). Keeping it next to the dist repo
// avoids the issue entirely.
const DEFAULT_KEEP = join(DIST_REPO, '..', 'aishell-base-worktree')

// ---------- cross-platform exec ----------
/**
 * execFileSync wrapper that works on Windows AND Linux.
 *
 * Node.js execFileSync uses CreateProcess on Windows, which does NOT resolve
 * .cmd/.bat extensions — so `execFileSync('npm'/'pnpm', ...)` fails with ENOENT
 * even though npm.cmd/pnpm.cmd is in PATH. `shell: true` makes spawn go through
 * cmd.exe (Windows) / /bin/sh (Linux), which resolves extensions and PATH.
 */
function execSync(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { ...opts, shell: true, encoding: opts.encoding ?? 'utf8' })
  if (r.error) throw r.error
  if (r.status !== 0) {
    const err = new Error(`Command failed: ${cmd} ${args.join(' ')} (exit ${r.status})`)
    err.status = r.status
    err.stderr = r.stderr
    throw err
  }
  return r.stdout
}

// ---------- args ----------
function parseArgs(argv) {
  const out = { base: 'dsh-v0.3.0-rc.2', dist: undefined, target: 'linux-x64', baseRepo: undefined, keep: DEFAULT_KEEP, skipPayload: false, resumePost: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--base') out.base = argv[++i]
    else if (a === '--dist') out.dist = argv[++i]
    else if (a === '--target') out.target = argv[++i]
    else if (a === '--base-repo') out.baseRepo = resolve(argv[++i])
    else if (a === '--keep-worktree') out.keep = resolve(argv[++i])
    else if (a === '--skip-payload') out.skipPayload = true
    else if (a === '--resume-post') out.resumePost = true
    else throw new Error(`unknown argument ${a}`)
  }
  if (out.dist === undefined) throw new Error('--dist <version> is required (e.g. 0.1.0)')
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(out.dist)) throw new Error(`--dist must be semver, got ${out.dist}`)
  const SUPPORTED = new Set(['linux-x64', 'linux-arm64', 'win-x64', 'mac-x64', 'mac-arm64'])
  if (!SUPPORTED.has(out.target)) throw new Error(`unsupported target ${out.target}; expected ${[...SUPPORTED].join(', ')}`)
  out.baseRepo ??= resolve(DIST_REPO, '..', 'deepseek-harness')
  return out
}

/** Sealed-artifact targets: the packager (NSIS / dmg / the x64 AppImage's mksquashfs) writes the product in one shot — injection must be pre-chain. */
const isSealedTarget = t => t === 'win-x64' || t === 'mac-x64' || t === 'mac-arm64' || t === 'linux-x64'

/** Build log lines collected for the audit trail (AC6 evidence lives here). */
const log = []
function record(line) { log.push(line); console.log(line); emitFromRecord(line) }

/**
 * Dashboard telemetry hook (builder/dashboard/status.mjs): every phase marker
 * already funnels through record() ([1/5]…[5/5], feed, done, artifact, sha),
 * so ONE hook here tracks the whole run — no per-phase edits anywhere else.
 * Fire-and-forget by contract: emitStatus swallows its own errors, and this
 * wrapper swallows the rest (args is only read after parseArgs; any earlier
 * record() call — none exist today — is skipped by the TDZ throw landing in
 * the catch).
 */
function emitFromRecord(line) {
  try {
    const hit = phaseFromRecordLine(line)
    if (hit !== null) emitStatus({ dist: args.dist, target: args.target, ...(args.resumePost ? { mode: 'fast' } : {}), ...hit })
  } catch { /* telemetry must never redden a build */ }
}

// Failed-state telemetry: the CLI is top-level sync code, so ANY throw (chain
// exit code, spot check, feed parse) surfaces here. Emit the failed phase for
// the dashboard, then reproduce the default handler's visibility (stack print
// + exit 1). The try around the emit covers the pre-parse window where args
// is still in its temporal dead zone.
process.on('uncaughtException', err => {
  try {
    emitStatus({ dist: args.dist, target: args.target, phase: 'failed',
      error: String(err?.message ?? err).split('\n')[0], ...(args.resumePost ? { mode: 'fast' } : {}) })
  } catch { /* args not parsed yet — nothing to report on */ }
  console.error(err)
  process.exit(1)
})

/**
 * Locate a node-loadable pnpm JS entry (pnpm.mjs) for npm_execpath, so
 * package-target.ts's spawn(node, [npm_execpath, ...]) never receives the
 * native pnpm.exe. Search order mirrors the ways pnpm reaches PATH on
 * Windows: the Node install's bundled copy, the npm-global prefix, and the
 * @pnpm/exe package-manager-store (npm_execpath itself points there when
 * pnpm.cmd from the store runs the chain). Returns undefined when only a
 * native entry exists (non-Windows installs keep their env value as-is).
 */
function resolvePnpmMjs() {
  const candidates = []
  const envPath = process.env.npm_execpath
  if (envPath?.endsWith('.exe')) {
    // dist/pnpm.mjs sits beside the .exe in @pnpm/exe's store layout
    candidates.push(join(dirname(envPath), 'pnpm.mjs'), join(dirname(envPath), 'dist', 'pnpm.mjs'))
  }
  candidates.push(
    join(dirname(process.execPath), 'node_modules', 'pnpm', 'bin', 'pnpm.mjs'),
    join(process.env.APPDATA ?? '', 'npm', 'node_modules', 'pnpm', 'bin', 'pnpm.mjs'),
  )
  for (const c of candidates) if (c && existsSync(c)) return c
  return undefined
}

// ---------- step 1: prepared base worktree ----------
function prepareBase(args) {
  record(`[1/5] dset apply: base ${args.base} -> ${args.keep}`)
  const output = execSync('bash', [join(HERE, 'dset', 'apply.sh'), args.baseRepo, '--keep', args.keep])
  process.stdout.write(output)
  if (!existsSync(join(args.keep, 'apps/desktop'))) throw new Error('prepared worktree missing apps/desktop')
}

// ---------- step 2: payload ----------
function ensurePayload(args) {
  const manifest = join(HERE, 'payload', 'out', 'aishell-payload-manifest.json')
  // The preinstaller travels inside the payload (closure.mjs copies it beside
  // the manifest), so a source edit must invalidate the reuse: comparing the
  // copied file with the source catches a stale out/ (shipped exactly this
  // way in the first alpha.5 build — the new stamp logic never reached the
  // artifact because the old manifest made ensurePayload skip regeneration).
  const preinstallSrc = join(HERE, 'preinstall', 'aishell-preinstall.mjs')
  const preinstallOut = join(HERE, 'payload', 'out', 'aishell-preinstall.mjs')
  let stale = existsSync(manifest) && (!existsSync(preinstallOut)
    || readFileSync(preinstallSrc, 'utf8') !== readFileSync(preinstallOut, 'utf8'))
  // Target gate: the closure is target-shaped (PLATFORM_FOR_TARGET trims the
  // keyring native variants per arch), so a manifest generated for another
  // target must never ride this build — found while wiring the mac-arm64
  // line: out/ held the mac-x64 closure (darwin-x64 keyring tgz) and this
  // gate's absence would have shipped an x64 binary inside an arm64 dmg,
  // detonating at the first keyring call on an M-series machine.
  if (!stale && existsSync(manifest)) {
    try {
      const recordedTarget = JSON.parse(readFileSync(manifest, 'utf8')).target
      if (recordedTarget !== args.target) {
        record(`[2/5] payload: closure target ${recordedTarget} ≠ build target ${args.target} — regenerating closure`)
        stale = true
      }
    } catch { /* unreadable manifest → the generic stale regeneration below is the safe path */ }
  }
  // Pin drift gate: the manifest records every plugin pin's sha256 at
  // generation time (closure.mjs pluginEntries), so comparing each
  // builder/payload/in/*.tgz against it catches a re-pinned input with NO
  // new convention — the manifest IS the authority the verify battery's
  // stamp assertion already trusts. Without this gate the reuse decision
  // watched only the preinstaller source, and a pin change silently rode
  // the STALE closure into the artifact (bit twice: alpha.11 dead-weight
  // tgz, alpha.28 reconcile fix never reached the .29 build until the
  // operator manually regenerated).
  if (!stale && existsSync(manifest)) {
    try {
      const recorded = new Map(JSON.parse(readFileSync(manifest, 'utf8')).plugins
        .map(p => [p.file, p.sha256]))
      const hash = f => createHash('sha256').update(readFileSync(f)).digest('hex')
      for (const f of readdirSync(join(HERE, 'payload', 'in')).filter(f => f.endsWith('.tgz'))) {
        if (recorded.get(f) !== hash(join(HERE, 'payload', 'in', f))) {
          record(`[2/5] payload: pin drift — ${f} differs from the generated manifest — regenerating closure`)
          stale = true
          break
        }
      }
    } catch { /* unreadable manifest → the generic stale regeneration below is the safe path */ }
  }
  if (args.skipPayload || (existsSync(manifest) && !stale)) {
    record('[2/5] payload: reusing existing builder/payload/out')
    return
  }
  if (stale) record('[2/5] payload: preinstaller source or pins changed — regenerating closure')
  record('[2/5] payload: generating closure')
  const output = execSync('node', [join(HERE, 'payload', 'closure.mjs'), '--target', args.target], { cwd: DIST_REPO })
  process.stdout.write(output)
}

// ---------- step 3: release dotenv ----------
function writeDotenv(args) {
  // The official chain reads ONLY the platform dotenv (loadDesktopPackageEnvironment:
  // win32 → .env.windows, linux → .env.linux, darwin → .env.macos). Ambient env is
  // regex-dropped, so every release setting must land in this file. Unsigned internal
  // builds carry the minimum: appId + mirror registry. The version triple-check means
  // the dist version lives only in artifact naming, never in the base manifests.
  // NOTE: an unsigned mac run goes through localMacOSPackageEnvironment() which does
  // NOT read the dotenv — the D1 patch pins the appId constant on that path instead.
  // The file is still written so a future SIGNED mac lane (loadDesktopPackageEnvironment)
  // consumes the same settings with no second source to drift.
  const envName = args.target === 'win-x64' ? '.env.windows' : args.target.startsWith('mac-') ? '.env.macos' : '.env.linux'
  const envPath = join(args.keep, 'apps/desktop', envName)
  const appId = 'com.huaweicloud.aishell'
  writeFileSync(envPath, [
    '# aishell-builder generated (unsigned internal build).',
    `DSH_DESKTOP_APP_ID=${appId}`,
    'DSH_DESKTOP_NPM_REGISTRY=https://registry.npmmirror.com',
    // Mandatory-update policy OFF (D13): the official chain would otherwise bake a
    // policy origin into every packaged manifest, and the runtime probes it on every
    // launch — the A1-era t-web origin outlived its deleted bucket through eleven
    // alphas (silent 404 loop + a claimable-bucket-name supply-chain surface). The
    // distribution ships its own updater (A3) on the dist layer; no official update
    // surface may activate or probe anything in our builds (the ordinary
    // electron-updater is already inert: unsigned builds carry no app-update.yml).
    'DSH_DESKTOP_AUTO_UPDATE_ENV=production',
    'DSH_DESKTOP_MANDATORY_UPDATE_DISABLED=1',
    // W2 signing stage appends (W1 unsigned leaves these unset):
    // DSH_DESKTOP_WINDOWS_CER_FILE=
    // DSH_DESKTOP_WINDOWS_SIGNTOOL=
    // DSH_DESKTOP_WINDOWS_KEY_CONTAINER=
    // DSH_DESKTOP_WINDOWS_TOKEN_PIN=
    '',
  ].join('\n'))
  record(`[3/5] dotenv: ${envPath} (appId ${appId}, npmmirror registry, mandatory-update policy OFF)`)
}

// ---------- step 3.5: pre-chain payload (sealed-packager timing) ----------
/**
 * Sealed packagers (Windows NSIS, macOS dmg, the linux-x64 AppImage) write
 * the final product in one electron-builder call (NSIS builds win-unpacked/
 * and compiles the .exe in the same invocation; dmg seals the ad-hoc-signed
 * .app the same way; mksquashfs snapshots the unpacked tree into the
 * AppImage after the afterPack hook), so payload must land in extraResources
 * BEFORE the chain runs — a post-inject cannot reach the sealed artifact.
 * The D14 patch adds the extraResources entry pointing at
 * buildPaths.root/aishell-payload; this step copies the generated payload
 * there before the chain starts.
 *
 * The arm64 --dir lane (no seal) keeps the existing post-chain inject path and
 * this is a no-op for it.
 */
function injectPayloadPreChain(args) {
  if (!isSealedTarget(args.target)) return
  const payloadSrc = join(HERE, 'payload', 'out')
  if (!existsSync(payloadSrc)) throw new Error('payload not generated — run ensurePayload first')
  const dst = join(args.keep, 'apps/desktop', '.desktop-build', 'targets', args.target, 'aishell-payload')
  rmSync(dst, { recursive: true, force: true })
  cpSync(payloadSrc, dst, { recursive: true })
  record(`  payload (pre-chain): ${readdirSync(dst).length} entries -> ${args.target}/aishell-payload/ (sealed in-chain)`)
  // D12: inject the Windows aishell.cmd launcher into the worktree's cli/
  // source dir so prepare-cli's prepareDesktopCli() copies it (not dsh.cmd)
  // into resources/runtime/cli/bin/ during the official chain. The D12 patch
  // renamed prepare-cli's Windows output to 'aishell.cmd'; this supplies the
  // file it copies. Same pre-chain timing as the payload — NSIS seals the
  // .exe in one call, so the file must be in place before the chain runs.
  // Windows-only: the mac chain's CLI ships through the official cli/dsh
  // template (prepare-cli copies 'dsh' and chmods it there), not this file.
  if (args.target === 'win-x64') {
    const launcherSrc = join(HERE, 'launcher', 'aishell.cmd')
    const launcherDst = join(args.keep, 'apps/desktop', 'cli', 'aishell.cmd')
    cpSync(launcherSrc, launcherDst)
    record(`  launcher (pre-chain): aishell.cmd -> apps/desktop/cli/ (sealed in-chain)`)
  }
}

// ---------- step 3.6: pre-chain brand assets (icons + installer images) ----------
/**
 * Replace upstream DSH brand assets at source level BEFORE the official chain
 * runs.  NSIS seals the .exe in one electron-builder call, so every resource
 * that ends up compiled into the .exe — the PE icon, tray .ico, installer UI
 * brand images, and the artifactName template — must already be in place.
 *
 * Three groups of replacements:
 *
 * 1. Icon resources (resources/icon-windows.png, icon.png, tray-windows.ico)
 *    electron-builder reads win.icon from the PNG and embeds it as the .exe PE
 *    icon (what Windows Explorer shows).  The ICO is copied via extraResources
 *    into the runtime tray icon.  Both are sealed at compile time.
 *
 * 2. Installer brand PNGs (installer/assets/brand*.png, uninstaller-sidebar.png)
 *    prepare-windows-installer.ps1 (beforeBuild hook) rasterises these 5 PNGs
 *    to 24bpp BMP and embeds them in the NSIS installer UI — the sidebar,
 *    progress-page brand image, and uninstaller sidebar.
 *
 * 3. artifactName template in electron-builder-config.mjs
 *    "deepseek-harness-${version}…" → "ai-shell-${version}…" so the NSIS window
 *    title and product metadata no longer carry the upstream name.
 *
 * Linux also benefits from (1) (extraResources copies icon.png).  (2) is
 * win-x64 only because Linux has no NSIS installer.  (3) applies to both.
 */
function injectBrandAssets(args) {
  const isWin = args.target === 'win-x64'
  const isMac = args.target.startsWith('mac-')
  const desktop = join(args.keep, 'apps/desktop')

  // 1. Icon resources at source level
  const iconSwaps = [
    ['icon-windows.png', join(desktop, 'resources', 'icon-windows.png')],
    ['icon-windows.png', join(desktop, 'resources', 'icon.png')],
  ]
  if (isWin) {
    iconSwaps.push(['tray-windows.ico', join(desktop, 'resources', 'tray-windows.ico')])
  }
  // macOS only: electron-builder's mac.icon reads icon-macos.png — the dmg's
  // .app icon is sealed at pack time, so the swap must happen at source level
  // (same law as the Windows PE icon). Other targets never consume this file.
  if (isMac) {
    iconSwaps.push(['icon-macos.png', join(desktop, 'resources', 'icon-macos.png')])
  }
  for (const [src, dst] of iconSwaps) {
    const from = join(DIST_REPO, 'assets', src)
    if (!existsSync(from)) throw new Error(`brand asset missing: ${from}`)
    cpSync(from, dst)
  }
  record(`  brand: icon resources swapped at source (${iconSwaps.length} files)`)

  // 2. Installer brand PNGs (Windows only — Linux has no NSIS installer)
  if (isWin) {
    const installerAssetsDir = join(desktop, 'installer', 'assets')
    if (!existsSync(installerAssetsDir)) throw new Error(`installer assets dir missing: ${installerAssetsDir}`)
    const installerSrcDir = join(DIST_REPO, 'assets', 'installer')
    const brandSwaps = [
      'brand.png',
      'brand-2x.png',
      'brand-dark.png',
      'brand-dark-2x.png',
      'uninstaller-sidebar.png',
    ]
    for (const f of brandSwaps) {
      const from = join(installerSrcDir, f)
      if (!existsSync(from)) throw new Error(`installer brand asset missing: ${from}`)
      cpSync(from, join(installerAssetsDir, f))
    }
    record(`  brand: installer assets swapped at source (${brandSwaps.length} files)`)
  }

  // 3. artifactName template: deepseek-harness → ai-shell. The 0.3.0 base
  //    escapes the dollars in the template literal
  //    (`deepseek-harness-\${version}-\${os}-\${arch}`); the escaped and
  //    unescaped byte forms both name the official product, so both swap.
  const configPath = join(desktop, 'scripts', 'electron-builder-config.mjs')
  if (existsSync(configPath)) {
    const before = readFileSync(configPath, 'utf8')
    const after = before
      .replaceAll('deepseek-harness-${version}-${os}-${arch}', 'ai-shell-${version}-${os}-${arch}')
      .replaceAll('deepseek-harness-\\${version}-\\${os}-\\${arch}', 'ai-shell-\\${version}-\\${os}-\\${arch}')
    if (after !== before) {
      writeFileSync(configPath, after)
      record('  brand: artifactName patched (deepseek-harness -> ai-shell)')
    }
  }
}

// ---------- step 4: official chain ----------
function runOfficialChain(args) {
  // Windows: package:win:x64 (no :dir) → NSIS single-call seals the .exe.
  // Linux x64: package:linux:x64 (no :dir) → the official 0.3.0 AppImage
  //            lane — electron-builder stages linux-unpacked/, the afterPack
  //            hook brand-swaps the asar, then the AppImage target seals the
  //            tree with mksquashfs and the chain's own packaged smoke runs
  //            (the smoke skip only guards the --dir debug lane).
  // Linux arm64: --dir, unpacked directory only (no seal; the official base
  //            has no arm64 target — our custom lane, S7 will extend it).
  // macOS:   package:mac:<arch> (no :dir) → dmg single-call seals the
  //          ad-hoc-signed .app (the :dir variants exist but are debug-only —
  //          the product form is the dmg, user decision 2026-10-20).
  const CHAIN_FOR_TARGET = {
    'win-x64': ['run', 'package:win:x64', '--', '--unsigned'],
    'linux-x64': ['run', 'package:linux:x64', '--', '--unsigned'],
    'linux-arm64': ['run', 'package:linux:arm64', '--', '--unsigned'],
    'mac-x64': ['run', 'package:mac:x64', '--', '--unsigned'],
    'mac-arm64': ['run', 'package:mac:arm64', '--', '--unsigned'],
  }
  const cmd = CHAIN_FOR_TARGET[args.target]
  record(`[4/5] official chain: pnpm ${cmd.join(' ')}`)
  const desktop = join(args.keep, 'apps/desktop')

  // On Windows, pnpm.cmd sets npm_execpath to pnpm.exe (a native binary).
  // package-target.ts does spawn(node, [npm_execpath, ...args]) — node cannot
  // load a .exe as an ESM module (ERR_UNKNOWN_FILE_EXTENSION). Fix: point
  // npm_execpath at the JS entry (pnpm.mjs) so node can require it. The entry
  // lives in different places depending on how pnpm was installed: the Node
  // install's own node_modules, the npm-global prefix, or the @pnpm/exe
  // package-manager-store (whose dist/ carries pnpm.mjs beside the .exe).
  const npmExecpath = resolvePnpmMjs() ?? process.env.npm_execpath

  const env = {
    ...process.env,
    ...(npmExecpath !== undefined ? { npm_execpath: npmExecpath } : {}),
    // China-network mirrors, same conventions as scripts/build.sh.
    ELECTRON_MIRROR: process.env.ELECTRON_MIRROR ?? 'https://npmmirror.com/mirrors/electron/',
    COREPACK_NPM_REGISTRY: process.env.COREPACK_NPM_REGISTRY ?? 'https://registry.npmmirror.com',
    DSH_DESKTOP_NPM_REGISTRY: process.env.DSH_DESKTOP_NPM_REGISTRY ?? 'https://registry.npmmirror.com',
    // AppImage toolset mirror (the static-runtime lane downloads
    // appimage-tools-runtime from electron-builder-binaries; the github
    // default is the flaky direct international hop — same convention as
    // ELECTRON_MIRROR. Verified byte-identical on npmmirror against the
    // in-source checksum).
    ELECTRON_BUILDER_BINARIES_MIRROR: process.env.ELECTRON_BUILDER_BINARIES_MIRROR ?? 'https://npmmirror.com/mirrors/electron-builder-binaries/',
    // D18 cross-build gate: an Intel Mac cutting the mac-arm64 dmg opts the
    // official chain into the cross mode (host gate + host-node pnpm driver +
    // target-arch linking + smoke skips — see builder/dset/mac-cross-build.patch).
    // Explicitly exported by the operator it still wins; on any other host or
    // target the variable is absent and the official gate fails closed.
    ...(args.target === 'mac-arm64' && process.platform === 'darwin' && process.arch === 'x64'
      ? { AISHELL_CROSS_MAC_ARM64: process.env.AISHELL_CROSS_MAC_ARM64 ?? '1' } : {}),
    // Brand surgery hook (2026-11-23): the chain's afterPack (base patch
    // brand-afterpack-swap) runs the dist's audited rule table over the
    // freshly packed app.asar on EVERY target — the mac/win lanes' only
    // brand pass (their post-seal asar is covered by a signature). The
    // module path, asar lib, dist version, and swap log reach the hook via
    // env; absent vars leave the hook a no-op (upstream-shaped builds).
    AISHELL_BRAND_SWAP_SCRIPT: join(HERE, 'brand', 'asar-brand-swap.mjs'),
    AISHELL_BRAND_ASAR_LIB: asarLibDirFor(args),
    AISHELL_BRAND_DIST: args.dist,
    AISHELL_BRAND_LOG: brandHookLogPath(args),
  }
  // One swap log per chain run: a stale partial log from a failed chain
  // never rides into the next one (the ingest below only reads what this
  // chain wrote).
  rmSync(brandHookLogPath(args), { force: true })
  const result = spawnSync('pnpm', cmd, { cwd: desktop, env, stdio: 'inherit', shell: true })
  if (result.status !== 0) {
    // The hook's log is the only detailed trace of the in-chain swap; the
    // chain's own console carried only the failure. Dump the tail so the
    // operator sees how far the surgery got.
    const logPath = brandHookLogPath(args)
    if (existsSync(logPath)) {
      const tail = readFileSync(logPath, 'utf8').trim().split('\n').slice(-8)
      for (const line of tail) record(line)
      record(`official chain failed — the brand swap log tail above is preserved at ${logPath}`)
    }
    throw new Error(`official chain failed with exit ${result.status}`)
  }
}

/** Locate the unpacked application directory the official chain just produced (Linux/Windows; macOS uses findMacArtifacts). */
function findUnpackedApp(args) {
  const isWin = args.target === 'win-x64'
  const targets = join(args.keep, 'apps/desktop', '.desktop-build', 'targets', args.target)
  const prefix = isWin ? 'win-unpacked' : args.target === 'linux-arm64' ? 'linux-arm64-unpacked' : 'linux-unpacked'
  // NSIS mode still leaves win-unpacked/ on disk (electron-builder keeps it; smoke
  // reads it). The builder no longer injects into it (payload is pre-chain), but
  // needs it for icon swapping and to locate the sibling .exe. The x64 AppImage
  // lane equally keeps linux-unpacked/ as the image's staging tree — the brand
  // gate and audits read the sealed bytes through it.
  for (const root of [join(targets, 'unsigned-artifacts'), join(targets, 'artifacts')]) {
    const candidates = existsSync(root) ? readdirSync(root).filter(f => f.startsWith(prefix)) : []
    for (const c of candidates) {
      const dir = join(root, c)
      if (statSync(dir).isDirectory() && existsSync(join(dir, 'resources'))) return dir
    }
  }
  throw new Error(`no unpacked app under ${targets} — check the official chain output`)
}

/**
 * Locate the AppImage the official chain just produced (linux-x64). The
 * image is the product; the sibling linux-unpacked/ staging directory is
 * verified to exist (the chain's own packaged smoke reads it) so a chain
 * that produced only a partial output fails loud here, not at publish.
 *
 * Names are DISCOVERED from the output directory (readdir + suffix match),
 * never constructed from a version template — the image filename carries
 * the electron-builder artifactName template's base version
 * (ai-shell-<basever>-linux-x64-unsigned.AppImage after the brand swap),
 * which the builder does not know and must not guess (same law as
 * findNsisExe/findMacArtifacts).
 */
function findAppImage(args) {
  const targets = join(args.keep, 'apps/desktop', '.desktop-build', 'targets', args.target)
  for (const root of [join(targets, 'unsigned-artifacts'), join(targets, 'artifacts')]) {
    if (!existsSync(root)) continue
    // The ${os}-${arch} macros render as electron-builder's platform labels
    // (linux-x86_64, linux-arm64), not the target names — match the suffix
    // generically over both forms.
    const image = readdirSync(root).find(f =>
      (f.startsWith('ai-shell-') || f.startsWith('deepseek-harness-')) && /-linux-(x86_64|arm64|x64)-unsigned\.AppImage$/.test(f))
    if (image !== undefined) return { imagePath: join(root, image), sourceName: image }
  }
  throw new Error(`no AppImage under ${targets} — the official chain may not have produced one (expected *-linux-<arch>-unsigned.AppImage)`)
}

/**
 * Locate the macOS artifacts the official chain just produced. The dmg is the
 * product; the sibling .app directory (its content source) is verified to exist
 * so a chain that produced only a partial output fails loud here, not at publish.
 *
 * Names are DISCOVERED from the output directory (readdir + suffix match), never
 * constructed from a version template: the dmg filename carries the electron-builder
 * artifactName template's base version (ai-shell-<basever>-mac-<arch>-unsigned.dmg
 * after the brand swap), which the builder does not know and must not guess (same
 * law as findNsisExe — the arm64 line's standing lesson: names come from the
 * artifact directory, not from templates).
 */
function findMacArtifacts(args) {
  const targets = join(args.keep, 'apps/desktop', '.desktop-build', 'targets', args.target)
  for (const root of [join(targets, 'unsigned-artifacts'), join(targets, 'artifacts')]) {
    if (!existsSync(root)) continue
    const dmg = readdirSync(root).find(f =>
      (f.startsWith('ai-shell-') || f.startsWith('deepseek-harness-')) && f.endsWith(`-${args.target}-unsigned.dmg`))
    if (dmg !== undefined) {
      const dmgPath = join(root, dmg)
      // The .app sits beside the dmg (electron-builder keeps it as the dmg's
      // content source; the arch dir is 'mac' for x64 and 'mac-arm64' for arm64).
      const appDir = args.target === 'mac-arm64' ? 'mac-arm64' : 'mac'
      const appPath = join(root, appDir, 'AI Shell.app')
      if (!existsSync(appPath)) throw new Error(`dmg found (${dmg}) but no AI Shell.app under ${join(root, appDir)} — check the official chain output`)
      return { dmgPath, appPath, sourceName: dmg }
    }
  }
  throw new Error(`no dmg under ${targets} — the official chain may not have produced one (expected *-${args.target}-unsigned.dmg)`)
}

// ---------- step 5: post-build ----------
function injectPayload(args, appDir) {
  // Sealed targets (win-x64, mac-*, linux-x64 AppImage) had payload sealed
  // pre-chain (injectPayloadPreChain + the D14 extraResources rows); nothing
  // to do here. The arm64 --dir lane still injects post-chain — its
  // unpacked directory stays a plain directory the builder can write into.
  if (isSealedTarget(args.target)) {
    record(`[5/5] post-build: (${args.target} payload sealed pre-chain — skipping post-inject)`)
    return
  }
  record('[5/5] post-build: payload injection + launcher + brand swap + rename')
  const payloadSrc = join(HERE, 'payload', 'out')
  const payloadDst = join(appDir, 'resources', 'aishell-payload')
  rmSync(payloadDst, { recursive: true, force: true })
  cpSync(payloadSrc, payloadDst, { recursive: true })
  record(`  payload: ${readdirSync(payloadDst).length} files -> resources/aishell-payload/`)
  injectCliLauncher(args, appDir)
  injectCliTools(args, appDir)
  injectUpdateIdentity(args, appDir)
}

/**
 * Ship the first-party CLI tools (resources/aishell-cli/) — currently the
 * credential CLI (`aishell credentials set|status|clear`), the formless-
 * profile entry to the credential store the browser form also writes. The
 * script imports the store/verify modules from the guarded web profile's
 * node_modules at RUNTIME, so the artifact only needs to carry the script
 * itself; the launcher's credentials branch spawns it in Node mode beside
 * the payload (the same invocation shape as the preinstaller/updater).
 */
function injectCliTools(args, appDir) {
  // Sealed targets (win-x64, mac-*) had the script sealed pre-chain
  // (injectUpdatePreChain + the D13 extraResources aishell-cli-src entry);
  // Linux injects post-build because --dir leaves linux-unpacked/ writable.
  if (isSealedTarget(args.target)) {
    record(`[5/5] post-build: (${args.target} cli-tools sealed pre-chain — skipping post-inject)`)
    return
  }
  const dstDir = join(appDir, 'resources', 'aishell-cli')
  rmSync(dstDir, { recursive: true, force: true })
  mkdirSync(dstDir, { recursive: true })
  cpSync(join(HERE, 'cli-tools', 'aishell-credentials-cli.mjs'), join(dstDir, 'aishell-credentials-cli.mjs'))
  record(`  cli-tools: resources/aishell-cli/aishell-credentials-cli.mjs (credentials CLI)`)
}

/**
 * Ship the aishell CLI launcher (plan §1.5 / route A5) as an artifact-level
 * file next to the payload. The official launcher template
 * (resources/runtime/cli/bin/dsh) is macOS-hardcoded in its exec path and
 * carries no Linux PATH-install mechanism at all (command-manager-entry
 * throws EUNSUPPORTED off darwin/win32), so the CLI form ships its own
 * launcher: same self-resolution form, per-layout binary path, DSH_HOME
 * pinned to the AI Shell data domain, and the preinstall guard calling the
 * SAME module the D5 seam imports. install.sh copies it to PATH as
 * `aishell`.
 */
function injectCliLauncher(args, appDir) {
  const src = join(HERE, 'launcher', 'aishell')
  const dstDir = join(appDir, 'resources', 'aishell-launcher')
  rmSync(dstDir, { recursive: true, force: true })
  const dst = join(dstDir, 'aishell')
  cpSync(src, dst)
  // Preserve the executable bit through the tar artifact (cpSync mode is
  // best-effort on some filesystems; chmodSync makes it explicit).
  chmodSync(dst, 0o755)
  record(`  launcher: resources/aishell-launcher/aishell (CLI form, A5)`)
  // A3 desktop wrapper (design §5): ships beside the launcher; install.sh
  // points the XDG menu Exec at it for the apply-on-quit semantics.
  const wrapperSrc = join(HERE, 'launcher', 'aishell-desktop')
  const wrapperDst = join(dstDir, 'aishell-desktop')
  cpSync(wrapperSrc, wrapperDst)
  chmodSync(wrapperDst, 0o755)
  record(`  launcher: resources/aishell-launcher/aishell-desktop (desktop wrapper, A3)`)
  // Deep-link helper (deeplink host delivery, design §10.1): the Exec
  // target of the aishell:// URL-handler .desktop entry install.sh writes.
  // The shell helper resolves the layout and execs the Electron binary in
  // Node mode against this handler; the handler routes socket-hit (warm
  // delivery) vs socket-miss (spawn the app with the URL on its argv).
  const deeplinkHelperSrc = join(HERE, 'launcher', 'aishell-deeplink-helper')
  const deeplinkHelperDst = join(dstDir, 'aishell-deeplink-helper')
  cpSync(deeplinkHelperSrc, deeplinkHelperDst)
  chmodSync(deeplinkHelperDst, 0o755)
  const handlerSrc = join(HERE, 'launcher', 'handler.mjs')
  const handlerDst = join(dstDir, 'handler.mjs')
  cpSync(handlerSrc, handlerDst)
  record(`  launcher: resources/aishell-launcher/aishell-deeplink-helper + handler.mjs (deep-link URL handler)`)
}

/**
 * A3 update identity + runtime module, artifact-level (base-agnostic law).
 *
 * `resources/aishell-version` (one line, the --dist value) is the
 * authoritative local version every form reads (launcher, update module,
 * verify). The packaged asar manifest's `version` stays the official base
 * version by the triple-check law, so this file is the only dist-version
 * carrier inside the artifact.
 *
 * `resources/aishell-update/` carries the first-party updater runtime
 * (aishell-update.mjs + update-lib.mjs). Shipped the same way as the
 * payload — extraResources, zero registry dependencies (offline law) —
 * but OUTSIDE the payload closure: the payload manifest gates the
 * preinstaller; the updater must run even against a stripped artifact
 * state, and its staleness is governed by the launcher guard instead.
 *
 * Windows note: called from BOTH the pre-chain (extraResources copy, sealed
 * in the .exe) and the post-build path — see injectUpdatePreChain; the
 * post-build call for win-x64 is a no-op guard.
 */
function injectUpdateIdentity(args, appDir) {
  writeFileSync(join(appDir, 'resources', 'aishell-version'), `${args.dist}\n`)
  const dstDir = join(appDir, 'resources', 'aishell-update')
  rmSync(dstDir, { recursive: true, force: true })
  mkdirSync(dstDir, { recursive: true })
  cpSync(join(HERE, 'update', 'aishell-update.mjs'), join(dstDir, 'aishell-update.mjs'))
  cpSync(join(HERE, 'update', 'update-lib.mjs'), join(dstDir, 'update-lib.mjs'))
  record(`  update: resources/aishell-version (${args.dist}) + aishell-update/ (A3)`)
}

/**
 * Pre-chain half of the A3 update identity for sealed packagers
 * (.exe / dmg / the linux-x64 AppImage): electron-builder's
 * extraResources entries copy from buildPaths.root; the
 * version file and updater ride the same copy by landing them beside the
 * payload BEFORE the chain runs (each sealed product is written in one
 * invocation).
 */
function injectUpdatePreChain(args) {
  if (!isSealedTarget(args.target)) return
  // buildPaths.root = .desktop-build/targets/<target> — the layer the D14
  // extraResources entries read from (aishell-version file + aishell-update-src
  // dir), mirroring how injectPayloadPreChain stages aishell-payload there.
  const targetRoot = join(args.keep, 'apps/desktop', '.desktop-build', 'targets', args.target)
  if (!existsSync(join(targetRoot, 'aishell-payload'))) throw new Error('pre-chain payload missing — run injectPayloadPreChain first')
  writeFileSync(join(targetRoot, 'aishell-version'), `${args.dist}\n`)
  const updateDir = join(targetRoot, 'aishell-update-src')
  rmSync(updateDir, { recursive: true, force: true })
  mkdirSync(updateDir, { recursive: true })
  cpSync(join(HERE, 'update', 'aishell-update.mjs'), join(updateDir, 'aishell-update.mjs'))
  cpSync(join(HERE, 'update', 'update-lib.mjs'), join(updateDir, 'update-lib.mjs'))
  // aishell-upgrade.mjs (A3 Windows upgrade chain, design §4.1): rides the
  // same extraResources seal as its sibling check module — the D14 patch's
  // `to: 'aishell-update', filter: ['**/*']` directory-level copy picks it up
  // automatically once staged here. Shipped at resources/aishell-update/
  // beside aishell-update.mjs; aishell.cmd's %UPGRADE% path resolves to it.
  cpSync(join(HERE, 'update', 'aishell-upgrade.mjs'), join(updateDir, 'aishell-upgrade.mjs'))
  record(`  update (pre-chain): aishell-version + aishell-update-src staged for the seal`)
  // Credentials CLI (formless-profile credential entry): rides the same
  // pre-pack seal as the payload/updater — the D14 extraResources entry
  // `from: aishell-cli-src, to: 'aishell-cli'` copies it into the sealed
  // artifact (.exe NSIS / .dmg hdiutil / .AppImage mksquashfs). The arm64
  // --dir lane keeps the post-build inject (the unpacked directory stays
  // writable).
  const cliDir = join(targetRoot, 'aishell-cli-src')
  rmSync(cliDir, { recursive: true, force: true })
  mkdirSync(cliDir, { recursive: true })
  cpSync(join(HERE, 'cli-tools', 'aishell-credentials-cli.mjs'), join(cliDir, 'aishell-credentials-cli.mjs'))
  record(`  cli-tools (pre-chain): aishell-cli-src staged for the seal (credentials CLI)`)
}

/**
 * D12 rev3 (mac aishell command): stage the dist CLI launcher for the dmg
 * seal. The macOS .app is ad-hoc signed in one electron-builder call, so the
 * launcher must sit in buildPaths.root/aishell-launcher-src BEFORE the chain
 * runs — the D14 extraResources entry copies it into the bundle at
 * resources/aishell-launcher/aishell, where install.sh symlinks the `aishell`
 * command at it. Windows ships aishell.cmd through prepare-cli into
 * runtime/cli/bin (D12 rev1); Linux x64 rides the same seal since the
 * AppImage lane landed (mksquashfs snapshots the tree in one pass, post-build
 * inject cannot reach the sealed image), and the arm64 --dir lane keeps the
 * post-build inject (the unpacked directory stays writable).
 */
function injectLauncherPreChain(args) {
  if (!args.target.startsWith('mac-') && args.target !== 'linux-x64') return
  const targetRoot = join(args.keep, 'apps/desktop', '.desktop-build', 'targets', args.target)
  const launcherDir = join(targetRoot, 'aishell-launcher-src')
  rmSync(launcherDir, { recursive: true, force: true })
  mkdirSync(launcherDir, { recursive: true })
  const dst = join(launcherDir, 'aishell')
  cpSync(join(HERE, 'launcher', 'aishell'), dst)
  chmodSync(dst, 0o755)
  record(`  launcher (pre-chain): aishell staged for the seal (${args.target.startsWith('mac-') ? 'dmg, D12 rev3 mac leg' : 'AppImage'})`)
  if (args.target === 'linux-x64') {
    // The AppImage seal copies the whole launcher directory (D14 rev3's
    // filter names each file), so the desktop wrapper, the deep-link
    // helper, and its handler land beside the CLI form — the same trio
    // the tar lane used to inject post-build.
    cpSync(join(HERE, 'launcher', 'aishell-desktop'), join(launcherDir, 'aishell-desktop'))
    chmodSync(join(launcherDir, 'aishell-desktop'), 0o755)
    cpSync(join(HERE, 'launcher', 'aishell-deeplink-helper'), join(launcherDir, 'aishell-deeplink-helper'))
    chmodSync(join(launcherDir, 'aishell-deeplink-helper'), 0o755)
    cpSync(join(HERE, 'launcher', 'handler.mjs'), join(launcherDir, 'handler.mjs'))
    record('  launcher (pre-chain): aishell-desktop + aishell-deeplink-helper + handler.mjs staged for the AppImage seal')
  }
}

/** Replace icon files (extraResources level — no asar work needed for these). */
function swapIcons(args, appDir) {
  const isWin = args.target === 'win-x64'
  // The AppImage seals icon.png through the extraResources row from the
  // source-level-swapped resources/icon-windows.png (injectBrandAssets) —
  // the image carries the branded icon and the sealed squashfs is not
  // writable. Every other lane keeps the post-build copy (win-unpacked and
  // the arm64 --dir tree stay on disk as writable directories).
  if (args.target === 'linux-x64') return
  // icon.png ships for both platforms; Windows additionally swaps tray.ico.
  const swaps = [
    ['icon.png', join(appDir, 'resources', 'icon.png')],
    ...(isWin ? [['tray-windows.ico', join(appDir, 'resources', 'tray.ico')]] : []),
  ]
  for (const [src, dst] of swaps) {
    const from = join(DIST_REPO, 'assets', src)
    if (!existsSync(from)) throw new Error(`brand asset missing: ${from}`)
    cpSync(from, dst)
  }
  record(`  brand: icon.png swapped${isWin ? ' + tray.ico swapped' : ''} (extraResources level)`)
}

// ---------- asar brand surgery + the brand gate (surgery: brand/asar-brand-swap.mjs) ----------

/** The worktree pnpm store's @electron/asar package dir (the audit and the surgery require its internals). */
function asarLibDirFor(args) {
  const dir = resolve(args.keep, 'node_modules', '.pnpm', '@electron+asar@3.4.1', 'node_modules', '@electron', 'asar')
  if (!existsSync(join(dir, 'package.json'))) throw new Error(`no @electron/asar in the worktree pnpm store (${dir})`)
  return dir
}

/** The afterPack hook's swap log (written by the chain, ingested by cli.mjs after it). */
function brandHookLogPath(args) {
  return join(args.keep, 'apps', 'desktop', '.desktop-build', 'brand-swap.log')
}

/**
 * Record + clear the afterPack hook's swap log. The chain's own console
 * already showed its failure if any; these lines reach the build log and
 * the dashboard here.
 */
function ingestBrandHookLog(args) {
  const logPath = brandHookLogPath(args)
  if (!existsSync(logPath)) {
    record('  brand: afterPack hook wrote no swap log — the brand gate below fails if the asar is unbranded')
    return
  }
  for (const line of readFileSync(logPath, 'utf8').split('\n')) if (line !== '') record(line)
  rmSync(logPath)
}

/**
 * Whole-archive brand gate (mac/win battery parity, 2026-11-23): the mac/win
 * lanes have no verify.sh battery — this gate runs the same backstop audit the
 * linux battery runs, over the final artifact's packed app.asar, for EVERY
 * target (on linux it is redundancy; on mac/win it is the only gate).
 *
 * Second leg — the {{dist}} stamp check: the afterPack hook stamps the dist
 * version into the ACP agentInfo and the LLM attribution fields. A --fast
 * (resume-post) run never re-fires the hook, so a version bump on top of an
 * older FULL run would ship a stale stamp; the check pins the stamped version
 * to THIS run's --dist and fails with the FULL-chain instruction.
 */
function brandGate(args, appDir) {
  const isMac = args.target.startsWith('mac-')
  const asarPath = isMac
    ? join(appDir, 'Contents', 'Resources', 'app.asar')
    : join(appDir, 'resources', 'app.asar')
  const asarLibDir = asarLibDirFor(args)
  const audit = spawnSync(process.execPath, [join(HERE, 'verify', 'asar-brand-audit.mjs'), asarPath, '--asar-lib', asarLibDir], { encoding: 'utf8' })
  if (audit.status !== 0) {
    throw new Error(`brand gate RED — the packed asar still carries user-visible official brand strings (mac/win have no verify.sh battery; this gate IS the battery):\n${(audit.stdout ?? '') + (audit.stderr ?? '')}`)
  }
  const verdict = `${audit.stdout ?? ''}`.trim().split('\n').pop() ?? ''
  record(`  brand gate: ${verdict}`)
  const acpText = readPackedFile({ asarPath, asarLibDir, relPath: 'dsh/node_modules/@deepseek-ai/dsh-acp/lib/index.js' })
  const llmText = readPackedFile({ asarPath, asarLibDir, relPath: 'dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js' })
  const acpStamp = acpText.match(/name: "aishell-acp",\n\t\t\t\t\ttitle: "AI Shell",\n\t\t\t\t\tversion: "([^"]*)"/)
  const llmStamp = llmText.match(/const version = "([^"]*)";/)
  if (acpStamp === null || llmStamp === null) {
    throw new Error(`brand gate RED — the {{dist}} version stamps are absent from the packed asar (acp: ${acpStamp === null ? 'missing' : acpStamp[1]}, llm: ${llmStamp === null ? 'missing' : llmStamp[1]}); the afterPack brand hook did not run — rebuild on the FULL chain (the brand-afterpack-swap base patch wires the hook)`)
  }
  if (acpStamp[1] !== args.dist || llmStamp[1] !== args.dist) {
    throw new Error(`brand gate RED — {{dist}} stamps are stale: acp "${acpStamp[1]}", llm "${llmStamp[1]}", expected "${args.dist}". A --fast (resume-post) run does not re-fire the afterPack hook; re-run the FULL chain for this version`)
  }
  record(`  brand gate: {{dist}} stamps present and current (${args.dist}: acp agentInfo + llm attribution)`)
}


/**
 * Windows/macOS/linux-x64: the sealed packager's product is the terminal
 * artifact — locate it in the output directory (NSIS .exe / dmg / AppImage,
 * named by the electron-builder artifactName template), copy to the fixed
 * dist name, and write the sha256 sidecar. No tar step (all three are
 * self-contained installers).
 *
 * Linux arm64 (--dir): tar the unpacked directory into
 * ai-shell-linux-arm64.tar.gz + sha256 sidecar.
 */
function renameArtifact(args, appDir) {
  const outRoot = join(DIST_REPO, 'builder', 'out')
  mkdirSync(outRoot, { recursive: true })
  // Artifact layout (user decision 2026-10-10): the directory IS the version and the
  // filename is fixed per platform, mirroring the OBS shape (pkg/<version>/ai-shell-<platform>)
  // so publishing is a directory copy. The base tag stays traceable through the payload
  // manifest and the build log.
  const versionDir = join(outRoot, args.dist)
  mkdirSync(versionDir, { recursive: true })

  if (args.target === 'win-x64') {
    const srcExe = findNsisExe(args, appDir)
    const name = 'ai-shell-win-x64-setup'
    const exePath = join(versionDir, `${name}.exe`)
    rmSync(exePath, { force: true })
    cpSync(srcExe, exePath)
    const sha = createHash('sha256').update(readFileSync(exePath)).digest('hex')
    writeFileSync(`${exePath}.sha256`, `${sha}  ${name}.exe\n`)
    const sizeMb = (statSync(exePath).size / 1024 / 1024).toFixed(1)
    record(`  artifact: ${exePath} (${sizeMb} MB)`)
    record(`  sha256: ${sha}`)
    return exePath
  }

  if (args.target.startsWith('mac-')) {
    // Product form is the dmg (user decision 2026-10-20); the .app inside it is
    // ad-hoc signed, so NO post-processing of the dmg content is possible —
    // everything dist-layer rides the pre-chain extraResources seal.
    const { dmgPath, sourceName } = findMacArtifacts(args)
    const name = `ai-shell-${args.target}`
    const dmgOut = join(versionDir, `${name}.dmg`)
    rmSync(dmgOut, { force: true })
    cpSync(dmgPath, dmgOut)
    const sha = createHash('sha256').update(readFileSync(dmgOut)).digest('hex')
    writeFileSync(`${dmgOut}.sha256`, `${sha}  ${name}.dmg\n`)
    const sizeMb = (statSync(dmgOut).size / 1024 / 1024).toFixed(1)
    record(`  artifact: ${dmgOut} (${sizeMb} MB; chain source name: ${sourceName})`)
    record(`  sha256: ${sha}`)
    return dmgOut
  }

  // Linux x64: the AppImage is the product. The chain's own image name is
  // DISCOVERED from the output directory (readdir + suffix match), never
  // constructed from a version template — the image filename carries the
  // electron-builder artifactName template's base version (ai-shell-<basever>
  // -linux-x64-unsigned.AppImage after the brand swap), which the builder does
  // not know and must not guess (same law as findNsisExe/findMacArtifacts).
  if (args.target === 'linux-x64') {
    const { imagePath, sourceName } = findAppImage(args)
    const name = 'ai-shell-linux-x64'
    const imagePathOut = join(versionDir, `${name}.AppImage`)
    rmSync(imagePathOut, { force: true })
    cpSync(imagePath, imagePathOut)
    const sha = createHash('sha256').update(readFileSync(imagePathOut)).digest('hex')
    writeFileSync(`${imagePathOut}.sha256`, `${sha}  ${name}.AppImage\n`)
    const sizeMb = (statSync(imagePathOut).size / 1024 / 1024).toFixed(1)
    record(`  artifact: ${imagePathOut} (${sizeMb} MB; chain source name: ${sourceName})`)
    record(`  sha256: ${sha}`)
    // Tar companion for the pre-AppImage upgrade chains: the launcher
    // upgrade chains shipped in every tar-era install HARDCODE the
    // ai-shell-linux-x64.tar.gz name — they curl the channel dir for it and
    // tar -xzf it — and the tar-era in-app update module downloads the
    // feed's url into staging for that same chain to unpack. Serving only
    // the AppImage would 404 or unstageably freeze every still-tar-era
    // upgrade (the executing bytes are the OLD install's, unfixable in
    // place). The companion is the same tree the AppImage transports, packed
    // as a tar.gz with the linux-unpacked/ inner root the old chains unpack
    // — the bridge that lets those installs migrate through their own
    // `aishell upgrade` in one hop. While it exists writeFeed advertises it
    // as the linux-x64 feed url; writeFeed falls back to the AppImage when
    // no companion is emitted. Built from the STAGED unpacked dir beside the
    // image, byte-equivalent to the sealed tree.
    const stagedDir = join(dirname(imagePath), 'linux-unpacked')
    if (existsSync(stagedDir)) {
      const companionName = 'ai-shell-linux-x64.tar.gz'
      const tarPathOut = join(versionDir, companionName)
      rmSync(tarPathOut, { force: true })
      execSync('tar', ['-czf', tarPathOut, 'linux-unpacked'], { cwd: dirname(stagedDir) })
      const cSha = createHash('sha256').update(readFileSync(tarPathOut)).digest('hex')
      writeFileSync(`${tarPathOut}.sha256`, `${cSha}  ${companionName}\n`)
      const cMb = (statSync(tarPathOut).size / 1024 / 1024).toFixed(1)
      record(`  companion: ${tarPathOut} (${cMb} MB, tar-form twin for pre-AppImage upgrade chains; advertised by the feed while present)`)
    } else {
      record('  companion: no staged linux-unpacked beside the image — companion skipped (old-chain migration unavailable for this build)')
    }
    return imagePathOut
  }

  // Linux arm64 (--dir): tar package (the unpacked directory is the product;
  // the .tar.gz wraps it).
  const name = `ai-shell-${args.target}`
  const tarPath = join(versionDir, `${name}.tar.gz`)
  rmSync(tarPath, { force: true })
  const parent = dirname(appDir)
  // install.sh's contract is a fixed `linux-unpacked/` top-level dir — it
  // hardcodes that name for unpack, pgrep/pkill, the desktop icon path and the
  // launcher lookup. electron-builder's x64 --dir output already matches, but
  // the arm64 output dir is `linux-arm64-unpacked`, so the archive MUST be
  // normalized here (found on the first arm64 install: the tar unpacked to
  // linux-arm64-unpacked/ and install.sh aborted with "artifact is missing
  // the CLI launcher").
  const appDirName = basename(appDir)
  const contractName = 'linux-unpacked'
  let tarSrcName = appDirName
  if (appDirName !== contractName) {
    const contractDir = join(parent, contractName)
    rmSync(contractDir, { recursive: true, force: true })
    execSync('mv', [appDirName, contractName], { cwd: parent })
    tarSrcName = contractName
  }
  execSync('tar', ['-czf', tarPath, tarSrcName], { cwd: parent })
  if (tarSrcName !== appDirName) {
    execSync('mv', [tarSrcName, appDirName], { cwd: parent })
  }
  const sha = createHash('sha256').update(readFileSync(tarPath)).digest('hex')
  writeFileSync(`${tarPath}.sha256`, `${sha}  ${name}.tar.gz\n`)
  const sizeMb = (statSync(tarPath).size / 1024 / 1024).toFixed(1)
  record(`  artifact: ${tarPath} (${sizeMb} MB)`)
  record(`  sha256: ${sha}`)
  return tarPath
}

/**
 * Locate the NSIS .exe the official chain produced.
 *
 * After injectBrandAssets patches the artifactName template, the product is
 * ai-shell-<ver>-win-x64-unsigned.exe (unsigned) or ai-shell-<ver>-win-x64.exe
 * (signed).  For backward compatibility with unpatched worktrees, also match
 * the original deepseek-harness-* prefix.
 */
function findNsisExe(args, appDir) {
  const targets = join(args.keep, 'apps/desktop', '.desktop-build', 'targets', args.target)
  for (const root of [join(targets, 'unsigned-artifacts'), join(targets, 'artifacts')]) {
    if (!existsSync(root)) continue
    const exe = readdirSync(root).find(f =>
      (f.startsWith('ai-shell-') || f.startsWith('deepseek-harness-')) &&
      (f.endsWith('-win-x64-unsigned.exe') || f.endsWith('-win-x64.exe')))
    if (exe !== undefined) return join(root, exe)
  }
  throw new Error(`no NSIS .exe under ${targets} — the official chain may not have produced one`)
}

// ---------- main ----------
const args = parseArgs(process.argv.slice(2))
record(`aishell-builder: dist ${args.dist}, base ${args.base}, target ${args.target}${args.resumePost ? ' (resume post-build)' : ''}`)
// --resume-post: the worktree already ran the official chain (e.g. it was
// re-driven manually); redo ONLY the post-build phase. prepareBase is skipped
// on purpose — dset apply would regenerate the worktree and wipe any manual
// fixes the operator applied to it since the last full run.
if (!args.resumePost) {
  prepareBase(args)
  ensurePayload(args)
  writeDotenv(args)
  injectPayloadPreChain(args)  // Sealed targets: payload before the chain (NSIS / dmg / AppImage mksquashfs)
  injectUpdatePreChain(args)   // Sealed targets: A3 version file + updater module, same seal timing
  injectLauncherPreChain(args) // macOS dmg + linux-x64 AppImage: dist CLI launcher trio, same seal timing (D12 rev3)
  injectBrandAssets(args)     // Source-level brand swap: icons + installer PNGs + artifactName
  runOfficialChain(args)
}
// macOS: the dmg chain seals the .app in one electron-builder call; the
// post-build phase only verifies the artifacts and renames the dmg. Windows
// locates win-unpacked (electron-builder keeps it on disk beside the .exe);
// the linux-x64 AppImage's staging dir (linux-unpacked) stays on disk beside
// the .AppImage — the gate and audit read it, the artifact is the image; the
// arm64 --dir lane's unpacked dir IS the product.
const isMac = args.target.startsWith('mac-')
const macArtifacts = isMac ? findMacArtifacts(args) : undefined
const appDir = isMac ? macArtifacts.appPath : findUnpackedApp(args)
// The chain's afterPack brand swap ran inside runOfficialChain; bring its
// log lines into the build log + dashboard now (resume-post runs have no
// chain and expect no log — the ingest records that and the gate decides).
if (!args.resumePost) ingestBrandHookLog(args)
const baselineSize = totalSize(appDir)
injectPayload(args, appDir)                  // arm64 --dir post-inject (no-op for sealed targets)
if (!isMac) swapIcons(args, appDir)          // mac: icons sealed at source level (injectBrandAssets)
// The arm64 --dir lane keeps a post-build brand-swap pass: --dir leaves the
// unpacked asar editable, and the idempotent re-run also re-stamps the
// {{dist}} version fields on a --fast (resume-post) version bump — the
// chain's afterPack hook never fires on a resume. Every other target
// (mac/win dmg+exe, the linux-x64 AppImage) is sealed by the chain: the
// afterPack hook (base patch brand-afterpack-swap) is its ONLY brand pass
// (the 0.0.7/0.0.8-test1 lesson — the old linux-only post-build gate left
// the sealed targets 100% official-brand), and the brand gate below proves
// the pass ran on every target. For the AppImage the hook's timing is
// structural: electron-builder runs emitAfterPack inside doPack, the
// AppImage target's mksquashfs seal runs after it — the branded asar is
// what the squashfs snapshots.
if (args.target === 'linux-arm64') {
  runAsarBrandSwap({ asarPath: join(appDir, 'resources', 'app.asar'), asarLibDir: asarLibDirFor(args), dist: args.dist, record })
}
brandGate(args, appDir)
const finalSize = totalSize(appDir)
// macOS .app layout: Contents/Resources/ instead of the flat resources/ the
// Linux/Windows unpacked dirs use (electron-builder maps extraResources there).
const payloadSize = totalSize(join(appDir, isMac ? join('Contents', 'Resources', 'aishell-payload') : join('resources', 'aishell-payload')))
record(`  size evidence: official chain ${mb(baselineSize)} MB + payload ${mb(payloadSize)} MB = final ${mb(finalSize)} MB`)
const artifact = renameArtifact(args, appDir)
writeFeed(args)
writeFileSync(join(DIST_REPO, 'builder', 'out', 'build-log.txt'), `${log.join('\n')}\n`)
record(`done: ${artifact}`)

/**
 * A3 feed generation (design §3): one update.json per channel directory in
 * builder/out/<dist>/ — version + per-target URL + sha256, RELATIVE URLs so
 * the same file serves pkg/<ver>/, pkg/latest/ (the copy step) and
 * a local verify stand-in unchanged. Multi-target runs merge: the version
 * dir is the accumulation point, a second target adds its entry beside the
 * first instead of dropping it (merge-with-disk semantics). The feed's
 * `version` must equal the artifacts in the same directory — enforced here
 * because cli.mjs owns --dist.
 */
function writeFeed(args) {
  const versionDir = join(DIST_REPO, 'builder', 'out', args.dist)
  const feedPath = join(versionDir, 'update.json')
  // Collect every target that exists on disk in this version dir (this run's
  // artifact plus artifacts from sibling-target runs of the same --dist).
  const targets = {}
  for (const [target, file] of [
    ['linux-x64', 'ai-shell-linux-x64.AppImage'],
    ['linux-arm64', 'ai-shell-linux-arm64.tar.gz'],
    ['win-x64', 'ai-shell-win-x64-setup.exe'],
    ['mac-x64', 'ai-shell-mac-x64.dmg'],
    ['mac-arm64', 'ai-shell-mac-arm64.dmg'],
  ]) {
    const artifactPath = join(versionDir, file)
    const sidecar = `${artifactPath}.sha256`
    if (existsSync(sidecar)) {
      const digest = readFileSync(sidecar, 'utf8').trim().split(/\s+/)[0]
      if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error(`feed: sidecar for ${target} is not a sha256 digest`)
      targets[target] = { url: file, sha256: digest }
    }
  }
  if (Object.keys(targets).length === 0) throw new Error('feed: no artifact sidecars found — nothing to publish')
  // Feed-advertised form on an AppImage-product lane while its tar-form
  // companion exists: the companion, not the AppImage. The in-app update
  // button downloads the feed's url into staging and the install's own
  // launch chain unpacks that file — a tar-era chain can only tar-unpack,
  // so a feed pointing at the AppImage stages a file that chain cannot
  // open. Advertising the companion makes every consumer of the url work:
  // old chains tar-unpack it, the current launcher keys its unpack on the
  // staged file's suffix, fresh installs (install.sh) and the launcher's
  // direct curl name the AppImage themselves and never read this url. A
  // build without the companion (once the tar-era base has upgraded past
  // the bridge) advertises the AppImage again. The arm64 entry is the
  // same rule for when that lane emits its AppImage plus companion.
  for (const [target, companion] of [
    ['linux-x64', 'ai-shell-linux-x64.tar.gz'],
    ['linux-arm64', 'ai-shell-linux-arm64.tar.gz'],
  ]) {
    if (targets[target] === undefined || targets[target].url === companion) continue
    const companionSidecar = join(versionDir, `${companion}.sha256`)
    if (existsSync(companionSidecar)) {
      const digest = readFileSync(companionSidecar, 'utf8').trim().split(/\s+/)[0]
      if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error(`feed: companion sidecar for ${target} is not a sha256 digest`)
      targets[target] = { url: companion, sha256: digest }
    }
  }
  // Release changelog (2026-10-22): optional per-version source file; the
  // file is the authority and is re-read EVERY run (a re-run after editing
  // the file wins over a prior embedded copy — deliberately NOT merge-
  // preserved, unlike targets). Missing file → no field, build proceeds
  // (an emergency hotfix must never be blocked by copywriting); malformed
  // file → throw, the build goes RED so the author fixes the copy now.
  let changelog
  const changelogFile = join(DIST_REPO, 'builder', 'release', 'changelog', `${args.dist}.md`)
  if (existsSync(changelogFile)) {
    const parsed = parseReleaseChangelog(readFileSync(changelogFile, 'utf8'), changelogFile)
    if (parsed.error !== undefined) throw new Error(`feed: ${parsed.error}`)
    changelog = parsed.changelog
  } else {
    record(`  feed: no changelog file for ${args.dist} — changelog will not display`)
  }
  let feed = { format: 1, channel: args.dist, version: args.dist, releasedAt: new Date().toISOString(), targets,
    ...(changelog === undefined ? {} : { changelog }) }
  // Merge-with-disk: preserve targets recorded by earlier runs of the same
  // version that this run did not rebuild (e.g. linux first, win later).
  // The changelog is re-applied AFTER the merge (found in check, 2026-10-22):
  // `{ ...prior }` carries the prior run's changelog forward verbatim, which
  // silently reverted the file-is-the-authority rule — a sibling-target rerun
  // never picked up a newly added file, an owner-reviewed edit never landed,
  // and deleting the file (the documented rollback) left the field in place.
  // Deleting the key when the file is absent is the same law's other half.
  if (existsSync(feedPath)) {
    try {
      const prior = JSON.parse(readFileSync(feedPath, 'utf8'))
      if (prior.version === args.dist && prior.format === 1) {
        for (const [target, entry] of Object.entries(prior.targets ?? {})) {
          if (targets[target] === undefined && typeof entry?.url === 'string') targets[target] = entry
        }
        feed = { ...prior, releasedAt: feed.releasedAt, targets: { ...targets } }
        if (changelog === undefined) delete feed.changelog
        else feed.changelog = changelog
      }
    } catch { /* corrupt prior feed → overwrite whole (this run is the authority) */ }
  }
  writeFileSync(feedPath, `${JSON.stringify(feed, null, 2)}\n`)
  record(`  feed: ${feedPath} (${Object.keys(feed.targets).join(', ')}, version ${args.dist}) — copy to pkg/latest/ at publish`)
}

function totalSize(dir) {
  let total = 0
  const walk = d => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, entry.name)
      if (entry.isDirectory()) walk(p)
      else total += statSync(p).size
    }
  }
  walk(dir)
  return total
}
function mb(bytes) { return (bytes / 1024 / 1024).toFixed(1) }
