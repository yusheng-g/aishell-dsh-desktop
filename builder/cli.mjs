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
 *   5. post-build   — Sealed packagers (Windows NSIS .exe, macOS dmg) get payload
 *                     injected pre-chain via extraResources (D6/D13 patches) and the
 *                     product is located + renamed; Linux injects payload post-chain
 *                     into the unpacked directory, swaps asar brand, and tars it.
 *
 * The official chain is driven, never forked: every step above runs the stock
 * scripts in the prepared worktree. All injection happens at the two points the
 * plan proved safe (shell-layer asar files and extraResources — never the
 * digest-protected dsh tree), and Windows payload injection moves pre-chain only
 * because NSIS compiles the .exe in the same electron-builder call that builds
 * win-unpacked/ (a post-inject cannot reach a sealed .exe). macOS rides the same
 * sealed-artifact model: the dmg's .app is ad-hoc signed in one electron-builder
 * call, so patching anything post-chain would break the signature (Gatekeeper
 * reads "damaged") — payload, version file, updater, and icons are all injected
 * pre-chain instead.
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
  const out = { base: 'dsh-v0.2.2-rc.5', dist: undefined, target: 'linux-x64', baseRepo: undefined, keep: DEFAULT_KEEP, skipPayload: false, resumePost: false }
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

/** Sealed-artifact targets: the packager (NSIS / dmg) writes the product in one shot — injection must be pre-chain. */
const isSealedTarget = t => t === 'win-x64' || t === 'mac-x64' || t === 'mac-arm64'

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

// ---------- step 3.5: Windows pre-chain payload (NSIS timing) ----------
/**
 * Sealed packagers (Windows NSIS, macOS dmg) write the final product in one
 * electron-builder call (NSIS builds win-unpacked/ and compiles the .exe in the
 * same invocation; dmg seals the ad-hoc-signed .app the same way), so payload
 * must land in extraResources BEFORE the chain runs — a post-inject cannot
 * reach the sealed artifact. The D6 patch adds the extraResources entry pointing
 * at buildPaths.root/aishell-payload; this step copies the generated payload
 * there before the chain starts.
 *
 * Linux uses --dir (no seal), so it keeps the existing post-chain inject path and
 * this is a no-op.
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

  // 3. artifactName template: deepseek-harness → ai-shell
  const configPath = join(desktop, 'scripts', 'electron-builder-config.mjs')
  if (existsSync(configPath)) {
    const before = readFileSync(configPath, 'utf8')
    const after = before.replaceAll(
      'deepseek-harness-${version}-${os}-${arch}',
      'ai-shell-${version}-${os}-${arch}',
    )
    if (after !== before) {
      writeFileSync(configPath, after)
      record('  brand: artifactName patched (deepseek-harness -> ai-shell)')
    }
  }
}

// ---------- step 4: official chain ----------
function runOfficialChain(args) {
  // Windows: package:win:x64 (no :dir) → NSIS single-call seals the .exe.
  // Linux:   --dir, unpacked directory only (no seal). x64 and arm64 each
  //          have their own script (both added by the linux-support patch);
  //          the arm64 script already carries --dir, x64 has a :dir variant.
  // macOS:   package:mac:<arch> (no :dir) → dmg single-call seals the
  //          ad-hoc-signed .app (the :dir variants exist but are debug-only —
  //          the product form is the dmg, user decision 2026-10-20).
  const CHAIN_FOR_TARGET = {
    'win-x64': ['run', 'package:win:x64', '--', '--unsigned'],
    'linux-x64': ['run', 'package:linux:x64:dir', '--', '--unsigned'],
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
    // D18 cross-build gate: an Intel Mac cutting the mac-arm64 dmg opts the
    // official chain into the cross mode (host gate + host-node pnpm driver +
    // target-arch linking + smoke skips — see builder/dset/mac-cross-build.patch).
    // Explicitly exported by the operator it still wins; on any other host or
    // target the variable is absent and the official gate fails closed.
    ...(args.target === 'mac-arm64' && process.platform === 'darwin' && process.arch === 'x64'
      ? { AISHELL_CROSS_MAC_ARM64: process.env.AISHELL_CROSS_MAC_ARM64 ?? '1' } : {}),
  }
  const result = spawnSync('pnpm', cmd, { cwd: desktop, env, stdio: 'inherit', shell: true })
  if (result.status !== 0) throw new Error(`official chain failed with exit ${result.status}`)
}

/** Locate the unpacked application directory the official chain just produced (Linux/Windows; macOS uses findMacArtifacts). */
function findUnpackedApp(args) {
  const isWin = args.target === 'win-x64'
  const targets = join(args.keep, 'apps/desktop', '.desktop-build', 'targets', args.target)
  const prefix = isWin ? 'win-unpacked' : args.target === 'linux-arm64' ? 'linux-arm64-unpacked' : 'linux-unpacked'
  // NSIS mode still leaves win-unpacked/ on disk (electron-builder keeps it; smoke
  // reads it). The builder no longer injects into it (payload is pre-chain), but
  // needs it for icon swapping and to locate the sibling .exe.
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
  // Sealed targets (win-x64, mac-*) had payload sealed pre-chain
  // (injectPayloadPreChain + D6 extraResources); nothing to do here. Linux
  // injects post-chain because --dir leaves linux-unpacked/ as a plain
  // directory the builder can still write into.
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
 * Windows pre-chain half of the A3 update identity: electron-builder's
 * extraResources entries copy from buildPaths.root/aishell-payload; the
 * version file and updater ride the same copy by landing them beside the
 * payload BEFORE the chain runs (the .exe is sealed in one invocation).
 */
function injectUpdatePreChain(args) {
  if (!isSealedTarget(args.target)) return
  // buildPaths.root = .desktop-build/targets/<target> — the layer the D13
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
  // same extraResources seal as its sibling check module — the D13 patch's
  // `to: 'aishell-update', filter: ['**/*']` directory-level copy picks it up
  // automatically once staged here. Shipped at resources/aishell-update/
  // beside aishell-update.mjs; aishell.cmd's %UPGRADE% path resolves to it.
  cpSync(join(HERE, 'update', 'aishell-upgrade.mjs'), join(updateDir, 'aishell-upgrade.mjs'))
  record(`  update (pre-chain): aishell-version + aishell-update-src staged for the seal`)
  // Credentials CLI (formless-profile credential entry): rides the same
  // pre-pack seal as the payload/updater — the D13 extraResources entry
  // `from: aishell-cli-src, to: 'aishell-cli'` copies it into the sealed
  // artifact (.exe NSIS / .dmg hdiutil). Linux keeps the post-build inject
  // (the unpacked directory stays writable).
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
 * command at it. Mac-only: Windows ships aishell.cmd through prepare-cli into
 * runtime/cli/bin (D12 rev1), Linux injects the launcher post-build (the
 * unpacked directory stays writable).
 */
function injectLauncherPreChain(args) {
  if (!args.target.startsWith('mac-')) return
  const targetRoot = join(args.keep, 'apps/desktop', '.desktop-build', 'targets', args.target)
  const launcherDir = join(targetRoot, 'aishell-launcher-src')
  rmSync(launcherDir, { recursive: true, force: true })
  mkdirSync(launcherDir, { recursive: true })
  const dst = join(launcherDir, 'aishell')
  cpSync(join(HERE, 'launcher', 'aishell'), dst)
  chmodSync(dst, 0o755)
  record('  launcher (pre-chain): aishell staged for the dmg seal (D12 rev3 mac leg)')
}

/** Replace icon files (extraResources level — no asar work needed for these). */
function swapIcons(args, appDir) {
  const isWin = args.target === 'win-x64'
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

/**
 * Shell-layer brand swap inside the asar (plan §2.1): the desktop-runtime
 * digest protects only the dsh tree, so locale strings and welcome assets in
 * the shell bundle can be replaced in the packaged artifact without touching
 * official source.
 *
 * Replacements:
 * - "DeepSeek Harness" → "AI Shell" in lib/main.js locale strings/comments
 *   (both en and zh-CN tables live in that bundle);
 * - renderer/assets/welcome-brand.svg → the AI Shell wordmark.
 *
 * Deliberately NOT replaced: lowercase "deepseek" identifiers (package names,
 * protocol, domains) — those are functional, not brand.
 *
 * Implementation: IN-PLACE binary patch, never extract+repack. The asar CLI's
 * commander 5.1.0 keeps only the LAST --unpack flag (verified: repeated flags
 * overwrite each other), so a repack cannot reproduce electron-builder's
 * official unpack split — the beforePack hook unpacks the whole office-package
 * dependency tree, which no static glob reproduces; a wrong glob either bloats
 * the archive (~135→378MB measured) or drifts the desktop-runtime digest
 * layout. Instead we rewrite only the archive header (sizes + offsets of the
 * files after each patched one) and splice the new file contents in at their
 * original offsets — the unpack split is preserved byte-for-byte.
 */
function swapAsarBrand(args, appDir) {
  const asarPath = join(appDir, 'resources', 'app.asar')
  if (!existsSync(asarPath)) throw new Error(`no app.asar at ${asarPath}`)
  const asarDir = resolve(args.keep, 'node_modules', '.pnpm', '@electron+asar@3.4.1', 'node_modules', '@electron', 'asar')
  if (!existsSync(join(asarDir, 'package.json'))) throw new Error('no @electron/asar in the worktree pnpm store')
  // Load the asar library internals directly (CommonJS): disk.js reads the
  // archive header, pickle.js writes it back in Chromium pickle format.
  const requireFromCli = createRequire(import.meta.url)
  const { readFilesystemSync } = requireFromCli(join(asarDir, 'lib', 'disk.js'))
  const { Pickle } = requireFromCli(join(asarDir, 'lib', 'pickle.js'))

  const filesystem = readFilesystemSync(asarPath)
  // CAREFUL: @electron/asar's filesystem.headerSize is the headerPickle length
  // ONLY — the physical content section starts 8 bytes later (the sizePickle
  // prefix). disk.readFileSync uses `8 + headerSize + offset` (verified in
  // @electron/asar@3.4.1 lib/disk.js); all reads and splices here must use the
  // same base or every file lands 8 bytes off (found via a minimal repro).
  const headerSize = filesystem.headerSize
  const base = 8 + headerSize
  const buf = readFileSync(asarPath)
  const headerObj = filesystem.header // live parsed header: { files: {...} }

  // Planned patches, spliced in later at their original offsets.
  const patches = []

  // Rule-driven brand surgery (plan: web CLI branding, 2026-10-20). The
  // dsh-runtime tree's own CLI surfaces leak the official brand — the web
  // app's help (`aishell web -h` printed "Usage: dsh --profile web" and
  // "Serve the DeepSeek Harness browser UI."), the headless app's help, the
  // outer launcher help (`aishell --help`), and the runtime URL line
  // (`dsh web: http://…`). The runtime copy IS the asar copy (verified:
  // `-h` output shows the D13-only --proxy-auth flag; profiles/official-tree
  // carry no second dsh-web-app). Rules are EXACT-STRING replacements with
  // per-rule expected counts — never word-boundary regexes: `dsh` inside
  // package names (@deepseek-ai/dsh-cmdline), import paths, and env-domain
  // identifiers (DSH_HOME, DSH_WEB_URL — the shell variable the web app
  // registers into agent bash sessions and the tool catalog documents) is a
  // functional contract, not brand, and must survive untouched.
  // `hard: true` rules THROW on 0 occurrences (the leak's main surface —
  // a silently skipped hard rule is a regression); soft rules log a skip so
  // --resume-post re-runs over a patched asar stay idempotent, matching the
  // lib/main.js branch below.
  const readAsarText = relPath => {
    const entry = filesystem.getFile(relPath)
    if (entry === null || entry.unpacked) throw new Error(`brand swap: ${relPath} missing or unpacked`)
    const offset = parseInt(entry.offset, 10) + base
    return buf.subarray(offset, offset + entry.size).toString('utf8')
  }
  // Build-time value injection (brand-sweep task, 2026-10-29): a rule's
  // replace/insert text may carry `{{dist}}`, resolved from --dist before
  // the rule loop — single resolution point so the idempotent re-run's
  // "already branded" comparison sees the same resolved string this run
  // would write. The ACP agentInfo version is the one consumer today (the
  // protocol identity must report the DIST version, not the base's 0.0.1
  // placeholder and not the base tag).
  const resolveTemplate = text => text.replaceAll('{{dist}}', args.dist)
  const brandRules = [
    // dsh-web-app/lib/startup.js — `aishell web -h` surface.
    { path: 'dsh/node_modules/@deepseek-ai/dsh-web-app/lib/startup.js', find: 'dsh --profile web', replace: 'aishell web', expect: 8, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-web-app/lib/startup.js', find: 'Serve the DeepSeek Harness browser UI.', replace: 'Serve the AI Shell browser UI.', expect: 1, hard: true },
    // Wildcard-host rejection guidance (plan B, 2026-10-20): '0.0.0.0' is the
    // first thing a headless user tries; the official error says what NOT to
    // do but not how to find the address it demands. Append the one-liner
    // that answers it (same guidance the README pair and the installer's
    // usage block carry). Append-once: the find-string targets the UNGUIDED
    // form and the replace adds the guidance, so a re-run over an already
    // guided file finds 0 and skips (the generic soft-rule skip) — never
    // appending twice.
    { path: 'dsh/node_modules/@deepseek-ai/dsh-web-app/lib/startup.js', find: 'bind one concrete IPv4 or IPv6 address instead`)', replace: 'bind one concrete IPv4 or IPv6 address instead (find this machine\'s: hostname -I, or ip addr)`)', expect: 1, soft: true },
    // dsh-web-app/lib/index.js — runtime URL line, browser-handoff notice,
    // plain-HTTP warning, shell-env description, startup-audit label ("dsh web"
    // is a diagnostics prefix, not a storage key — verified in dsh-app-boot).
    { path: 'dsh/node_modules/@deepseek-ai/dsh-web-app/lib/index.js', find: 'dsh web: ', replace: 'aishell web: ', expect: 3, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-web-app/lib/index.js', find: 'use the dsh web URL printed at startup', replace: 'use the aishell web URL printed at startup', expect: 1, soft: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-web-app/lib/index.js', find: 'Advertised URL of the DeepSeek Harness Web GUI serving this session.', replace: 'Advertised URL of the AI Shell Web GUI serving this session.', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-web-app/lib/index.js', find: 'auditStartupEntries(connectionCtx.root, "dsh web"', replace: 'auditStartupEntries(connectionCtx.root, "aishell web"', expect: 1, soft: true },
    // dsh-headless/lib/startup.js — `aishell headless -h` surface (the outer
    // help example documents the command, so it is reachable in this dist).
    { path: 'dsh/node_modules/@deepseek-ai/dsh-headless/lib/startup.js', find: 'dsh --profile headless', replace: 'aishell headless', expect: 8, hard: true },
    // dsh/lib/bin-*.js (the compiled CLI chunk; rc.3 split bin.js into a
    // loader shim + content-addressed chunk) — outer `aishell --help` + Usage
    // + error prefixes. Glob-anchored: the chunk hash changes per official
    // release, the single-file requirement stays enforced by resolveRulePath.
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: 'program.name("dsh")', replace: 'program.name("aishell")', expect: 1, hard: true },
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: 'dsh plugin --profile <name> <pnpm-args...', replace: 'aishell plugin --profile <name> <pnpm-args...', expect: 1, hard: true },
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: 'description("dsh: boot a DeepSeek Harness profile', replace: 'description("aishell: boot an AI Shell profile', expect: 1, hard: true },
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: '(see: dsh --profile <name> --help)', replace: '(see: aishell --profile <name> --help)', expect: 1, soft: true },
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: 'throw new Error("dsh: no invocation resolved")', replace: 'throw new Error("aishell: no invocation resolved")', expect: 1, soft: true },
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: '\\ndsh: warning: could not write startup diagnostics', replace: '\\naishell: warning: could not write startup diagnostics', expect: 1, soft: true },
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: 'throw new Error(`dsh: unhandled invocation mode', replace: 'throw new Error(`aishell: unhandled invocation mode', expect: 1, soft: true },
    // HELP_EXAMPLES command prefixes (help "after" text, user-visible).
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: 'dsh web ', replace: 'aishell web ', expect: 2, hard: true },
    // L41's parenthetical second reference: 'boot the web profile (same as:
    // dsh --profile web)' — the chain above consumed the leading command.
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: '(same as: dsh --profile web)', replace: '(same as: aishell web)', expect: 1, hard: true },
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: 'dsh rescue ', replace: 'aishell rescue ', expect: 1, soft: true },
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: 'dsh headless ', replace: 'aishell headless ', expect: 1, soft: true },
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: 'dsh tui ', replace: 'aishell tui ', expect: 2, soft: true },
    // Count 1, not 2: the Usage template's 'dsh plugin --profile <name>…' is
    // consumed by the earlier longer rule, so by chain position only the
    // HELP_EXAMPLES line matches here.
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: 'dsh plugin ', replace: 'aishell plugin ', expect: 1, soft: true },
    // bin.js doc comments that quote the command line (kept in step with the
    // strings they describe so future edits don't copy dsh back into user copy).
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: '`dsh --profile tui --resume abc`', replace: '`aishell --profile tui --resume abc`', expect: 1, soft: true },
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: '`dsh --profile web -h`', replace: '`aishell --profile web -h`', expect: 1, soft: true },
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: '`dsh <name>` abbreviates `dsh --profile <name>`', replace: '`aishell <name>` abbreviates `aishell --profile <name>`', expect: 1, soft: true },
    // ---- brand-sweep extension (2026-10-29): the full-sweep surfaces ----
    // Every count below was measured against the rc.2 compiled asar
    // (the 2026-10-29 pre-surgery artifact; re-derive with
    // `node builder/verify/asar-brand-audit.mjs <asar>` on a fresh
    // extraction); a drift in EITHER direction on a hard rule fails the
    // build.
    // dsh-acp-app/lib/index.js — `aishell acp -h` surface. The .name feeds
    // the Usage line; the Example line is help "after" text. Both print on
    // --profile acp --help (live-verified against alpha.42).
    { path: 'dsh/node_modules/@deepseek-ai/dsh-acp-app/lib/index.js', find: '.name("dsh --profile acp")', replace: '.name("aishell acp")', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-acp-app/lib/index.js', find: 'dsh --profile acp     serve ACP until the client disconnects', replace: 'aishell acp             serve ACP until the client disconnects', expect: 1, hard: true },
    // dsh-sdk-app/lib/index.js — `aishell --profile sdk -h` surface
    // (reachable: any profile name boots, the template auto-seeds —
    // live-verified). The ${profile} hole stays intact: find/replace are
    // the compiled template-literal text, the interpolation survives.
    { path: 'dsh/node_modules/@deepseek-ai/dsh-sdk-app/lib/index.js', find: '.name(`dsh --profile ${profile}`)', replace: '.name(`aishell --profile ${profile}`)', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-sdk-app/lib/index.js', find: 'dsh --profile ${profile}     serve one SDK runtime until its client disconnects', replace: 'aishell --profile ${profile}     serve one SDK runtime until its client disconnects', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-sdk-app/lib/index.js', find: 'Serve DeepSeek Harness SDK clients over stdio JSON-RPC.', replace: 'Serve AI Shell SDK clients over stdio JSON-RPC.', expect: 1, hard: true },
    // dsh-acp/lib/index.js — ACP protocol identity. One rule spans
    // name+version (adjacent in the compiled agentInfo literal) so `title`
    // is injected between them in a single splice; field order name/title/
    // version matches the SDK 1.4.0 Implementation schema. {{dist}} carries
    // the DIST version (the 0.0.1 placeholder is upstream's, the base tag
    // belongs to the official product — neither is this channel's number).
    // The second occurrence (agent({ name }) connection diagnostic) is
    // presentation-only in the SDK (builder.name sets a connection label).
    { path: 'dsh/node_modules/@deepseek-ai/dsh-acp/lib/index.js', find: 'name: "deepseek-harness-acp",\n\t\t\t\t\tversion: "0.0.1"', replace: 'name: "aishell-acp",\n\t\t\t\t\ttitle: "AI Shell",\n\t\t\t\t\tversion: "{{dist}}"', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-acp/lib/index.js', find: 'agent({ name: "deepseek-harness-acp" })', replace: 'agent({ name: "aishell-acp" })', expect: 1, hard: true },
    // dsh-headless/lib/index.js — stderr error prefixes. startup.js's 7
    // occurrences are branded by the rule above; these four are index.js's
    // (reasoning header, direct-driver failure, empty-task guidance, error
    // outcome line).
    { path: 'dsh/node_modules/@deepseek-ai/dsh-headless/lib/index.js', find: '"dsh: reasoning:\\n"', replace: '"aishell: reasoning:\\n"', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-headless/lib/index.js', find: '`dsh: ${message}\\n`', replace: '`aishell: ${message}\\n`', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-headless/lib/index.js', find: 'for example: dsh --profile headless \\"run the tests\\"', replace: 'for example: aishell headless \\"run the tests\\"', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-headless/lib/index.js', find: '`dsh: ${outcome.reason.error.code}: ${outcome.reason.error.message}\\n`', replace: '`aishell: ${outcome.reason.error.code}: ${outcome.reason.error.message}\\n`', expect: 1, hard: true },
    // dsh-plugin-manager/lib/index.js — pnpm-operation stderr prefixes.
    // The find-strings stop where inner FUNCTIONAL dsh tokens begin
    // (`dsh.bundle` is a manifest key and keeps its spelling). The
    // installation-rejected pair appears twice (two call sites).
    { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: 'dsh: warning: ${name} declares no dsh.bundle', replace: 'aishell: warning: ${name} declares no dsh.bundle', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: 'dsh: ${path} does not name a package run', replace: 'aishell: ${path} does not name a package run', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: 'dsh: process ${String(tree.pid)}', replace: 'aishell: process ${String(tree.pid)}', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: 'dsh: installation rejected:', replace: 'aishell: installation rejected:', expect: 2, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: 'dsh: ${restoration}.', replace: 'aishell: ${restoration}.', expect: 2, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: 'dsh: pnpm output was cut short', replace: 'aishell: pnpm output was cut short', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: 'dsh: pnpm printed nothing for', replace: 'aishell: pnpm printed nothing for', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: 'dsh: warning: ${found.join', replace: 'aishell: warning: ${found.join', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: 'dsh: it stays installed but profile startup denies', replace: 'aishell: it stays installed but profile startup denies', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: 'dsh: connection to ${spec.host} timed out', replace: 'aishell: connection to ${spec.host} timed out', expect: 1, hard: true },
    // dsh/lib/plugin-*.js — the `aishell plugin` subcommand helper. The
    // bundler content-addresses this chunk (plugin-BiveYA7h.js on the rc.2
    // line, plugin-CII1YVYV.js on rc.5), so the rule path carries a
    // { glob } marker resolved against the asar header before the rule
    // loop (see the resolution block below): exactly one lib/plugin-*.js
    // chunk must match, or the build fails loudly.
    // `for DSH ${...}` is the runtime-version label (DSH = the engine
    // compatibility domain) and stays. The two `run: dsh plugin …` /
    // `before running dsh plugin …` tails are user-copyable commands.
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/plugin-*.js', find: 'Open DeepSeek Harness Desktop once to initialize its profile, then fully quit it before running dsh plugin --profile desktop.', replace: 'Open AI Shell Desktop once to initialize its profile, then fully quit it before running aishell plugin --profile desktop.', expect: 1, hard: true },
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/plugin-*.js', find: 'dsh: warning: allowing incompatible plugin versions', replace: 'aishell: warning: allowing incompatible plugin versions', expect: 1, hard: true },
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/plugin-*.js', find: 'dsh: warning: ${warning}', replace: 'aishell: warning: ${warning}', expect: 2, hard: true },
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/plugin-*.js', find: 'dsh: ${command === "allow-version"', replace: 'aishell: ${command === "allow-version"', expect: 1, hard: true },
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/plugin-*.js', find: 'dsh: ${String(error)}', replace: 'aishell: ${String(error)}', expect: 2, hard: true },
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/plugin-*.js', find: 'dsh: pnpm was not found', replace: 'aishell: pnpm was not found', expect: 1, hard: true },
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/plugin-*.js', find: 'dsh: to accept the risk, run: dsh plugin --profile', replace: 'aishell: to accept the risk, run: aishell plugin --profile', expect: 1, hard: true },
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/plugin-*.js', find: 'dsh: plugin command failed', replace: 'aishell: plugin command failed', expect: 1, hard: true },
    // The 'dsh: ${refusal}' plugin-refusal shape: deleted during the 0.2.2
    // re-cut (the official base had removed it), then REBORN in the D7 CLI
    // guard rebuild — refuseProtectedPluginCommand's output line. The battery
    // backstop caught the regression on the first build that carried the
    // rebuilt guard (0.0.4-test.1). expect:1 — one refusal echo in the chunk.
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/plugin-*.js', find: 'dsh: ${refusal}', replace: 'aishell: ${refusal}', expect: 1, hard: true },
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/plugin-*.js', find: 'dsh: git-hosted plugins', replace: 'aishell: git-hosted plugins', expect: 1, hard: true },
    // dsh/lib/profile-boot-C14i-8IN.js — the CLI's profile boot. NAME is
    // the diagnostic prefix feeding every ${NAME}: boot error at once.
    // PROFILE_ROOT_CONFIG is written into the user's profile dir as
    // cordis.yml (user-visible file header); its body's
    // dsh.profile.bundles is the manifest JSON key and keeps its spelling.
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/profile-boot-*.js', find: 'const NAME = "dsh"', replace: 'const NAME = "aishell"', expect: 1, hard: true },
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/profile-boot-*.js', find: 'dsh: profile cleanup failed', replace: 'aishell: profile cleanup failed', expect: 1, hard: true },
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/profile-boot-*.js', find: 'dsh: profile startup and cleanup failed', replace: 'aishell: profile startup and cleanup failed', expect: 1, hard: true },
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/profile-boot-*.js', find: '# dsh profile root — an empty entry list.', replace: '# AI Shell profile root — an empty entry list.', expect: 1, hard: true },
    // dsh-app-boot/lib/index.js — profile-name validation error, the
    // cannot-resolve guidance tail (binName is runtime-provided; the
    // user-copyable command form is ours), and the profile patch template
    // header written into the user's cordis.patch.yml on first seed.
    { path: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js', find: 'dsh: invalid profile name', replace: 'aishell: invalid profile name', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js', find: "run 'dsh plugin --profile", replace: "run 'aishell plugin --profile", expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js', find: '# Your patch layer for this dsh profile, applied after every bundle layer:', replace: '# Your patch layer for this AI Shell profile, applied after every bundle layer:', expect: 1, hard: true },
    // app-boot doc comments quoting the command family (kept in step with
    // the strings they describe; the battery's file-level grep reads raw
    // lines, comments included).
    { path: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js', find: '`dsh --profile` launcher family', replace: '`aishell --profile` launcher family', expect: 1, soft: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js', find: '(`dsh --profile <name>`)', replace: '(`aishell --profile <name>`)', expect: 1, soft: true },
    // Browser UI locale/identity strings. Scoped whole-phrase rules per
    // file: every occurrence in these files is locale table prose (no
    // functional identifier shares the spelling — verified per file).
    // 0.2.2 dropped the productTitle constant (the layout composes from
    // productTitle params now). Rule deleted per the same retirement law.
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/lib/client.js', find: 'can damage DeepSeek Harness or leak your data', replace: 'can damage AI Shell or leak your data', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/lib/client.js', find: '可能损坏 DeepSeek Harness，或读取和泄露你的数据', replace: '可能损坏 AI Shell，或读取和泄露你的数据', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-settings-models/lib/client.js', find: 'DeepSeek Harness', replace: 'AI Shell', expect: 24, hard: true },
    // settings-account (2026-10-30, found by the whole-archive backstop
    // audit's first real run): the onboarding/account/quota locale
    // strings — 18 occurrences across the zh+en tables. It had escaped
    // the earlier sweep because the file is 3.3MB and that sweep
    // early-exited at 3MB; the in-repo audit (which has no size gate)
    // caught it. The plugin IS mounted in the shipped web profile (no
    // disabled row in web-app's patch yml), so the strings render.
    // Scoped whole-phrase rule like settings-models: every occurrence in
    // this file is locale-table prose (verified — no functional
    // identifier shares the spelling).
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-settings-account/lib/client.js', find: 'DeepSeek Harness', replace: 'AI Shell', expect: 72, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-sidebar-documentpreview/lib/client.js', find: 'running DeepSeek Harness', replace: 'running AI Shell', expect: 1, hard: true },
    // 0.2.2 widened the UI locale set (ja/es/fr/de/ru/pt rows joined the
    // en/zh pair the scoped rules above cover) - whole-file count rules
    // like settings-account's, one per new 8-locale file.
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/lib/client.js', find: 'DeepSeek Harness', replace: 'AI Shell', expect: 6, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-sidebar-documentpreview/lib/client.js', find: 'DeepSeek Harness', replace: 'AI Shell', expect: 7, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-sidebar-documentpreview/lib/client.js', find: '运行 DeepSeek Harness', replace: '运行 AI Shell', expect: 1, hard: true },
    // Model-facing identity prose: the system-prompt harness-identity
    // section and the dev-context prompt/legacy-prefix paragraphs (mounted
    // in the web template — dump-config row harness-dev-context). Old
    // sessions admitted under the previous wording keep their logged
    // prompt (the frozen-prefix match simply never fires again), the same
    // effect an upstream reword has.
    { path: 'dsh/node_modules/@deepseek-ai/dsh-system-prompt/lib/index.js', find: 'You are an AI agent powered by DeepSeek Harness.', replace: 'You are an AI agent powered by AI Shell.', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-harness-dev-context/lib/index.js', find: 'DeepSeek Harness', replace: 'AI Shell', expect: 7, hard: true },
    // SDK/error surfaces naming the product.
    { path: 'dsh/node_modules/@deepseek-ai/dsh-sdk-jsonrpc-server/lib/index.js', find: 'unknown DeepSeek Harness SDK runtime method', replace: 'unknown AI Shell SDK runtime method', expect: 1, hard: true },
    // rc.5 moved the refusal-string family from llm-deepseek-account to
    // llm-deepseek (listed-catalog.ts now throws the upgrade-required error).
    { path: 'dsh/node_modules/@deepseek-ai/dsh-llm-deepseek/lib/index.js', find: 'requires DeepSeek Harness ${refusal.requiredVersion}', replace: 'requires AI Shell ${refusal.requiredVersion}', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-llm-deepseek/lib/index.js', find: 'is not supported by DeepSeek Harness', replace: 'is not supported by AI Shell', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-llm-deepseek/lib/index.js', find: 'declares no input modality DeepSeek Harness supports', replace: 'declares no input modality AI Shell supports', expect: 1, hard: true },
    // ---- bare command forms + the running-DSH family (2026-10-30,
    // external review). The first sweep's markers covered 'dsh: ' and
    // 'dsh --profile' but NOT the bare 'dsh web' / 'dsh plugin' shapes or
    // the uppercase DSH-as-product-name prose; the review caught 5, the
    // same-class sweep below found the whole family (53 lines). All counts
    // measured against the rc.2 compiled asar.
    // dsh-client-connection: the auth-required HTML body — user-visible in
    // a browser tab.
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-connection/lib/index.js', find: 'dsh web authentication required; reopen the URL printed by dsh web.', replace: 'aishell web authentication required; reopen the URL printed by aishell web.', expect: 1, hard: true },
    // UI locale tables, sessionInUse error (zh+en), 2 lines per file.
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-model-selection/lib/client.js', find: '当前会话已被占用，可能是其他正在运行的 DSH 导致的（如其他 dsh web、桌面端），请退出其他正在运行的 DSH 后重试。', replace: '当前会话已被占用，可能是其他正在运行的 AI Shell 导致的（如其他 aishell web、桌面端），请退出其他正在运行的 AI Shell 后重试。', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-model-selection/lib/client.js', find: 'This session is already in use, possibly by another running DSH instance (such as dsh web or the desktop app). Quit other running DSH instances and try again.', replace: 'This session is already in use, possibly by another running AI Shell instance (such as aishell web or the desktop app). Quit other running AI Shell instances and try again.', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js', find: '当前会话已被占用，可能是其他正在运行的 DSH 导致的（如其他 dsh web、桌面端），请退出其他正在运行的 DSH 后重试。', replace: '当前会话已被占用，可能是其他正在运行的 AI Shell 导致的（如其他 aishell web、桌面端），请退出其他正在运行的 AI Shell 后重试。', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js', find: 'This session is already in use, possibly by another running DSH instance (such as dsh web or the desktop app). Quit other running DSH instances and try again.', replace: 'This session is already in use, possibly by another running AI Shell instance (such as aishell web or the desktop app). Quit other running AI Shell instances and try again.', expect: 1, hard: true },
    // 0.2.2 widened sessionInUse to eight locales (the scoped en/zh rules
    // above carry their two); the ja/pt rows' 'dsh web' mentions are what
    // the battery's brand grep flags. Whole-file count rules per file.
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-model-selection/lib/client.js', find: 'dsh web', replace: 'aishell web', expect: 2, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js', find: 'dsh web', replace: 'aishell web', expect: 2, hard: true },
    // 0.2.2 plugin-manager UI locale rows mention 'dsh plugin add' and
    // 'running DSH' beyond the scoped rules - whole-file counts.
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/lib/client.js', find: 'dsh plugin add', replace: 'aishell plugin add', expect: 6, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/lib/client.js', find: 'running DSH', replace: 'running AI Shell', expect: 2, hard: true },
    // The ja locale row's stop-profile advice says 'dsh plugin' (no add):
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/lib/client.js', find: 'dsh plugin でパッケージ', replace: 'aishell plugin でパッケージ', expect: 1, hard: true },
    // 0.2.2 liveshare surface: the share-service name in UI dialogs.
    { path: 'dsh/node_modules/@deepseek-ai/dsh-experimental-liveshare/lib/client.js', find: 'DSH Liveshare', replace: 'AI Shell Liveshare', expect: 7, hard: true },
    // 0.2.2's --unsigned lane compiles the client with profile 'local', which
    // injects no DSH_CLIENT_TITLE — the product title falls back to the
    // locale key brand.localBuild on every surface (sidebar brand row, the
    // GTK window title via document.title), and the web dist index.html
    // carries the build-time 'DSH Local Build' literal. The dist builds
    // unsigned (no signing identity) but IS the product, so the fallback
    // text names the product: one rule per locale row (8 languages), plus
    // the index.html title. Without these, the shipped app calls itself
    // "DSH 本地构建 / DSH Local Build" in the user's face (the 0.0.3 VM
    // field report).
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-locale/lib/client.js', find: '"brand.localBuild":`DSH 本地构建`', replace: '"brand.localBuild":`AI Shell`', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-locale/lib/client.js', find: '"brand.localBuild":`DSH Local Build`', replace: '"brand.localBuild":`AI Shell`', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-locale/lib/client.js', find: '"brand.localBuild":`DSHローカルビルド`', replace: '"brand.localBuild":`AI Shell`', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-locale/lib/client.js', find: '"brand.localBuild":`Compilación local de DSH`', replace: '"brand.localBuild":`AI Shell`', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-locale/lib/client.js', find: '"brand.localBuild":`Version locale de DSH`', replace: '"brand.localBuild":`AI Shell`', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-locale/lib/client.js', find: '"brand.localBuild":`Lokaler DSH-Build`', replace: '"brand.localBuild":`AI Shell`', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-locale/lib/client.js', find: '"brand.localBuild":`Локальная сборка DSH`', replace: '"brand.localBuild":`AI Shell`', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-locale/lib/client.js', find: '"brand.localBuild":`Versão local do DSH`', replace: '"brand.localBuild":`AI Shell`', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-web-frontend/dist/index.html', find: '<title>DSH Local Build</title>', replace: '<title>AI Shell</title>', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-web-frontend/dist/manifest.webmanifest', find: '"name": "DeepSeek Harness"', replace: '"name": "AI Shell"', expect: 1, hard: true },
    // 0.2.2 creation-recommendations: the schema key is a wire protocol
    // namespace - keep the key, but the backstop counts it; verify it is
    // genuinely a key (dsh: z.object) and retire the mention via an
    // allowlist instead (see verify.sh) - no rule here.
    // dev-context prompt prose: the two 'only dsh web injects' mentions
    // ride inside the WEB_SURFACE template + its frozen legacy suffix
    // (whole-file DeepSeek Harness rule above covers the brand tokens;
    // these two rules close the bare-command tokens in the same lines).
    { path: 'dsh/node_modules/@deepseek-ai/dsh-harness-dev-context/lib/index.js', find: 'only dsh web injects', replace: 'only aishell web injects', expect: 2, hard: true },
    // Plugin-market / plugin-manager / agent-preset locale rows — DSH as
    // the product name ("running DSH {runtime}", "your DSH plugin").
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-market/lib/client.js', find: '此版本与当前的 DSH {runtime} 不兼容，它要求 DSH {range}', replace: '此版本与当前的 AI Shell {runtime} 不兼容，它要求 AI Shell {range}', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-market/lib/client.js', find: 'This version is not compatible with the running DSH {runtime}; it requires DSH {range}.', replace: 'This version is not compatible with the running AI Shell {runtime}; it requires AI Shell {range}.', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-market/lib/client.js', find: 'This version is not compatible with the running DSH, but you set a compatibility exemption for it.', replace: 'This version is not compatible with the running AI Shell, but you set a compatibility exemption for it.', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/lib/client.js', find: 'the change replaces a package the DSH installation provides', replace: 'the change replaces a package the AI Shell installation provides', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/lib/client.js', find: 'This plugin is incompatible with the running DSH version; running it may cause crashes or data loss.', replace: 'This plugin is incompatible with the running AI Shell version; running it may cause crashes or data loss.', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-agent-preset/lib/client.js', find: '制作属于你的 DSH 插件', replace: '制作属于你的 AI Shell 插件', expect: 1, hard: true },
    // rc.5 navigation-entry customization (#6247): the createPrompt rows name
    // the product inside the sidebar/rightbar creation copy.
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-entry-customization/lib/client.js', find: 'Create a DSH plugin with a left sidebar entry.', replace: 'Create an AI Shell plugin with a left sidebar entry.', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-entry-customization/lib/client.js', find: 'Create a DSH conversation view plugin.', replace: 'Create an AI Shell conversation view plugin.', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-entry-customization/lib/client.js', find: 'Create a DSH plugin with a right sidebar entry.', replace: 'Create an AI Shell plugin with a right sidebar entry.', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-entry-customization/lib/client.js', find: '创建一个带左侧栏入口的 DSH 插件。', replace: '创建一个带左侧栏入口的 AI Shell 插件。', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-entry-customization/lib/client.js', find: '创建一个 DSH 会话视图插件。', replace: '创建一个 AI Shell 会话视图插件。', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-entry-customization/lib/client.js', find: '创建一个带右侧栏入口的 DSH 插件。', replace: '创建一个带右侧栏入口的 AI Shell 插件。', expect: 1, hard: true },
    // Embedded-browser origin errors (zh+en locale rows).
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-sidebar-browser/lib/client.js', find: '不能在嵌入浏览器中打开 DSH 应用自身。', replace: '不能在嵌入浏览器中打开 AI Shell 应用自身。', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-sidebar-browser/lib/client.js', find: 'The embedded browser cannot open the DSH application itself.', replace: 'The embedded browser cannot open the AI Shell application itself.', expect: 1, hard: true },
    // voice-input locale: "the machine running DSH" ×8 — scoped
    // whole-phrase rule (every occurrence is locale prose; no functional
    // identifier shares the spelling).
    { path: 'dsh/node_modules/@deepseek-ai/dsh-experimental-client-ui-voice-input/lib/client.js', find: 'the machine running DSH', replace: 'the machine running AI Shell', expect: 8, hard: true },
    // MCP/typert tool-schema descriptions (model-visible: describe()
    // strings travel to LLM tool consumers) — 13 identical rows per file.
    // 0.2.2 KEEPS the 17x 'packages the running DSH version rejects' family
    // (the earlier 'removed' verdict was measured on a partially-branded
    // asar - the battery23 backstop on the true fresh artifact caught the
    // mistake). Restored, plus the new API-description shapes:
    { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/typert.host.js', find: 'the packages the running DSH version rejects', replace: 'the packages the running AI Shell version rejects', expect: 17, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/typert.remote-client.js', find: 'the packages the running DSH version rejects', replace: 'the packages the running AI Shell version rejects', expect: 17, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js', find: 'the packages the running DSH version rejects', replace: 'the packages the running AI Shell version rejects', expect: 17, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/typert.host.js', find: 'DSH peers reject the running DSH version', replace: 'AI Shell peers reject the running AI Shell version', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/typert.host.js', find: 'follow the DSH version', replace: 'follow the AI Shell version', expect: 2, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/typert.remote-client.js', find: 'DSH peers reject the running DSH version', replace: 'AI Shell peers reject the running AI Shell version', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/typert.remote-client.js', find: 'follow the DSH version', replace: 'follow the AI Shell version', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js', find: 'DSH peers reject the running DSH version', replace: 'AI Shell peers reject the running AI Shell version', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js', find: 'follow the DSH version', replace: 'follow the AI Shell version', expect: 1, hard: true },
    // 0.2.2 installBundle description: 'accept the running DSH version'
    { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/typert.host.js', find: 'accept the running DSH version', replace: 'accept the running AI Shell version', expect: 2, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/typert.remote-client.js', find: 'accept the running DSH version', replace: 'accept the running AI Shell version', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js', find: 'accept the running DSH version', replace: 'accept the running AI Shell version', expect: 1, hard: true },
    // 0.2.2 plugin-manager diagnostics and app-boot platform error:
    { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: 'dsh: bundle activation rejected', replace: 'aishell: bundle activation rejected', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: 'dsh: installed dependencies remain', replace: 'aishell: installed dependencies remain', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: "dsh plugin remove", replace: "aishell plugin remove", expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: 'dsh plugin-manager: operation diagnostic delivery failed', replace: 'aishell plugin-manager: operation diagnostic delivery failed', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js', find: 'the DSH Host is running', replace: 'the AI Shell Host is running', expect: 1, hard: true },
    // Sandbox-policy tool-result prose (model-visible: returned to the
    // agent on every policy query). Six DSH tokens across three return
    // strings — two whole-phrase rules cover them exactly.
    { path: 'dsh/node_modules/@deepseek-ai/dsh-sandbox-policy/lib/index.js', find: 'Current DSH file policy', replace: 'Current AI Shell file policy', expect: 3, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-sandbox-policy/lib/index.js', find: 'DSH file sandbox', replace: 'AI Shell file sandbox', expect: 3, hard: true },
    // Plugin-subcommand helper: the two USER-VISIBLE DSH tokens — the
    // warning's "package and DSH versions" and the confirmation's
    // "for DSH ${runtimeVersion}". The `for DSH` form is the engine
    // runtime-version label on FIRST read, but the confirmation line is
    // copy a user reads and acts on; keeping the product name consistent
    // there wins over the engine-label reading. Doc comments (DSH-owned,
    // DSH exemption) stay — not runtime output.
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/plugin-*.js', find: 'the exact package and DSH versions', replace: 'the exact package and AI Shell versions', expect: 1, hard: true },
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/plugin-*.js', find: 'for DSH ${request.runtimeVersion}', replace: 'for AI Shell ${request.runtimeVersion}', expect: 1, hard: true },
    // The helper's usage strings (user-copyable commands).
    { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/plugin-*.js', find: 'usage: dsh plugin', replace: 'usage: aishell plugin', expect: 2, hard: true },
    // Plugin-manager runtime: the one user-copyable restoration hint (the
    // other 'dsh plugin' mentions in this file are doc comments —
    // excluded from user visibility and from the audit by its comment
    // filter).
    { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: "run 'dsh plugin install'", replace: "run 'aishell plugin install'", expect: 1, hard: true },
    // MCP/typert tool-schema descriptions referencing the command family
    // (model-visible; the jsDoc JSON blobs embed the same sentences).
    // Scoped whole-phrase per file: every non-comment occurrence names
    // the command a user/agent would type.
    { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/typert.host.js', find: 'dsh plugin', replace: 'aishell plugin', expect: 6, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/typert.remote-client.js', find: 'dsh plugin', replace: 'aishell plugin', expect: 2, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js', find: 'dsh plugin', replace: 'aishell plugin', expect: 2, hard: true },
    // Plugin-manager UI locale rows that teach the uninstall/add commands.
    // 'dsh-xxx' stays: a generic npm package-name example, not a command.
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/lib/client.js', find: '中 dsh plugin add 或 pnpm add 之后的部分', replace: '中 aishell plugin add 或 pnpm add 之后的部分', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/lib/client.js', find: '要停止后用 dsh plugin 卸载', replace: '要停止后用 aishell plugin 卸载', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/lib/client.js', find: 'the part after dsh plugin add or pnpm add', replace: 'the part after aishell plugin add or pnpm add', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/lib/client.js', find: 'uninstall the package with dsh plugin.', replace: 'uninstall the package with aishell plugin.', expect: 1, hard: true },
    // app-boot compatibility diagnostic (user-visible on plugin refusal).
    // One long sentence carrying four brand tokens — the first covered
    // above, these three close the rest of it.
    { path: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js', find: 'is incompatible with dsh ${issue.runtimeVersion}', replace: 'is incompatible with AI Shell ${issue.runtimeVersion}', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js', find: 'compatible with this dsh runtime', replace: 'compatible with this AI Shell runtime', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js', find: 'on dsh ${issue.runtimeVersion}', replace: 'on AI Shell ${issue.runtimeVersion}', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js', find: 'dsh plugin allow-version', replace: 'aishell plugin allow-version', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js', find: 'then retry the installation or restart dsh.', replace: 'then retry the installation or restart AI Shell.', expect: 1, hard: true },
    // app-boot create-profile guidance (user-copyable command).
    { path: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js', find: "create it with 'dsh plugin --profile", replace: "create it with 'aishell plugin --profile", expect: 1, hard: true },
    // ---- product-self-reference inventory (2026-11-04, from the 0.0.2
    // artifact sweep): the deepseek-harness spelling family and the bare
    // 'harness' self-reference sentences. Every count measured on the
    // 0.0.2 asar; the per-occurrence decision table lives in the task's
    // research/inventory-002.md.
    // D1 workspace directory segment: the on-disk first-use Workspace the
    // user sees (~/Documents/<segment>/default-workspace). Spelling aligns
    // with the ~/.aishell data domain (dist convention: single-word
    // aishell* for domain-internal identifiers; ai-shell-* is the
    // artifact-FILENAME layer only). Existing users keep their old
    // directory: the registry reuses the recorded defaultWorkspaceId and
    // never re-resolves the path (workspace initializeDefault source law)
    // — only NEW first-use creation gets the new segment. The compiled
    // pair lives in index.js + types/default-directory.js (same string,
    // two sites: the bundler emits the module both as a top-level export
    // and in the types/ dir).
    { path: 'dsh/node_modules/@deepseek-ai/dsh-api-workspace-controller/lib/index.js', find: 'join(directory, "deepseek-harness", DEFAULT_WORKSPACE_DIRECTORY)', replace: 'join(directory, "aishell", DEFAULT_WORKSPACE_DIRECTORY)', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-api-workspace-controller/lib/types/default-directory.js', find: "join(directory, 'deepseek-harness', DEFAULT_WORKSPACE_DIRECTORY)", replace: "join(directory, 'aishell', DEFAULT_WORKSPACE_DIRECTORY)", expect: 1, hard: true },
    // D2 SDK runtime identity: the name SDK clients display for the
    // runtime server — same class as the ACP agentInfo identity, same
    // aishell- spelling.
    { path: 'dsh/node_modules/@deepseek-ai/dsh-sdk-jsonrpc-server/lib/index.js', find: 'name: "deepseek-harness-sdk-runtime"', replace: 'name: "aishell-sdk-runtime"', expect: 1, hard: true },
    // D3 LLM attribution identity (the User-Agent every base-adapter LLM
    // request carries; the upstream explicitly designs it as the
    // white-label seam). Three coordinated fields, two files:
    // - product token: deepseek-harness -> aishell (domain-identifier
    //   spelling, aligned with D1/D2).
    // - version: upstream reads the BASE package version at runtime
    //   (createRequire('../package.json')); the dist's identity is the
    //   CHANNEL version (the aishell-version artifact-side law: the
    //   number the gateway should use to correlate a user's report is
    //   the one they can name). Injection: the compiled expression is
    //   replaced with the {{dist}} literal — this drops the
    //   package.json linkage (acceptable: the base version is recorded
    //   beside the artifact in the feed and the spot checks; the UA
    //   carries the number a user knows). Idempotence: the sentinel
    //   (isDistRule) matches the aishell product + any stamped version.
    // - url: the upstream repo pointer -> the dist's public channel
    //   (OBS), the address that actually answers 200 for "what is this
    //   client" (the GitHub repos are private; a 404 self-reference is
    //   worse than none). Same literal the installer's BUCKET_BASE uses.
    { path: 'dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js', find: 'product: "deepseek-harness",', replace: 'product: "aishell",', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js', find: 'url: "https://github.com/deepseek-ai/deepseek-harness"', replace: 'url: "https://aishell.obs.cn-north-4.myhuaweicloud.com/pkg"', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js', find: 'const { version } = createRequire(import.meta.url)("../package.json");', replace: 'const version = "{{dist}}";', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-llm/lib/types/attribution.js', find: "product: 'deepseek-harness',", replace: "product: 'aishell',", expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-llm/lib/types/attribution.js', find: "url: 'https://github.com/deepseek-ai/deepseek-harness'", replace: "url: 'https://aishell.obs.cn-north-4.myhuaweicloud.com/pkg'", expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-llm/lib/types/attribution.js', find: "const { version } = createRequire(import.meta.url)('../package.json');", replace: "const version = '{{dist}}';", expect: 1, hard: true },
    // D4 web User-Agents (search/fetch/api): product token swap only; the
    // literal 0.0.1 version stays (its semantics — an upstream-compiled
    // constant, not the dist channel — change nothing user-facing; a
    // token-swap rule keeps the blast radius minimal). 'explicit product
    // agent, never a browser disguise' is the upstream design stance; we
    // change the product name, not the stance. Watch point (recorded in
    // the task doc): any future 'site X started blocking fetches' report
    // names these three rules first.
    { path: 'dsh/node_modules/@deepseek-ai/dsh-web-search-deepseek/lib/index.js', find: 'deepseek-harness/0.0.1', replace: 'aishell/0.0.1', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-web-deepseek-api/lib/index.js', find: 'deepseek-harness/0.0.1', replace: 'aishell/0.0.1', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-web-fetch-http/lib/index.js', find: 'deepseek-harness/0.0.1', replace: 'aishell/0.0.1', expect: 1, hard: true },
    // D5 bare-'harness' self-reference sentences, judged per CONTEXT (the
    // word refers to different things in different sentences — a blanket
    // swap would corrupt semantics). Decision table: inventory-002.md.
    // Context A: the interrogation-credential promise in the MCP tool
    // schema (model-facing). typert.host/remote-client + api-remotes
    // carry the same sentence (4+4+4 occurrences).
    { path: 'dsh/node_modules/@deepseek-ai/dsh-llm/lib/typert.host.js', find: 'the harness never stores it.', replace: 'AI Shell never stores it.', expect: 4, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-llm/lib/typert.remote-client.js', find: 'the harness never stores it.', replace: 'AI Shell never stores it.', expect: 4, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js', find: 'the harness never stores it.', replace: 'AI Shell never stores it.', expect: 4, hard: true },
    // Context B: session-format-mismatch error (user-facing). 'harness'
    // twice means THIS BUILD's capability (the product is not
    // 'reads-only-v2'), once means the product to upgrade — reworded
    // per-sense, not blanket-swapped. The line 184 sibling carries
    // 'unknown to this harness' (same build-capability sense).
    { path: 'dsh/node_modules/@deepseek-ai/dsh-session-persistence/lib/index.js', find: 'but this harness reads only v', replace: 'but this build reads only v', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-session-persistence/lib/index.js', find: 'the log was written by a newer harness — upgrade the harness to open it', replace: 'the log was written by a newer build — upgrade AI Shell to open it', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-session-persistence/lib/index.js', find: 'unknown to this harness', replace: 'unknown to this build', expect: 1, hard: true },
    // Context B's fourth variant (found by the battery's backstop sweep,
    // 0.0.2 re-cut on the 0.0.15 line): the ignorable-event refusal message
    // carries the same 'written by a newer harness' build-capability sense —
    // the party that wrote the log is the product.
    { path: 'dsh/node_modules/@deepseek-ai/dsh-session-persistence/lib/index.js', find: 'it was likely written by a newer harness', replace: 'it was likely written by a newer AI Shell', expect: 1, hard: true },
    // Context C: image-normalization error (user-facing): the party that
    // normalized the bytes is the product.
    { path: 'dsh/node_modules/@deepseek-ai/dsh-llm-deepseek/lib/index.js', find: 'already normalized by the harness;', replace: 'already normalized by AI Shell;', expect: 2, hard: true },
    // Context D: tool-cordis API catalog descriptions (model-facing):
    // 'the harness host' = this product's host process.
    { path: 'dsh/node_modules/@deepseek-ai/dsh-tool-cordis/lib/types/api-catalog.js', find: 'the harness host filesystem.', replace: 'the AI Shell host filesystem.', expect: 3, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-tool-cordis/lib/types/api-catalog.js', find: 'the harness listeners that raise their events.', replace: 'the AI Shell listeners that raise their events.', expect: 2, hard: true },
    // Context E ('test harnesses', the generic CS term) is DELIBERATELY
    // untouched: rebranding a common noun would corrupt the sentence.
    // Terminal prompt (2026-11-04, found while answering the bare-dsh
    // audit question): the bash PS1 / pwsh prompt literal "dsh> " — the
    // string a user sees before EVERY command in the terminal panel.
    // Escaped every earlier sweep because no marker shape matches a
    // non-letter suffix (dsh needed ': ' or a following word). Three
    // sites in one file, changed IN SYNC: the CONTROLLED_PROMPT constant,
    // the prompt-tail echo comparison at the graceful-exit check, and the
    // pwsh prompt function's literal — the detection logic compares the
    // shell's echoed tail against the same constant, so a partial swap
    // breaks the "command finished" boundary detection (a mismatched
    // tail reads as mid-command output forever). Replacement
    // "aishell> ": same self-reference class as the launcher diagnostic
    // prefix, same domain spelling.
    { path: 'dsh/node_modules/@deepseek-ai/dsh-terminal-bash/lib/index.js', find: 'const CONTROLLED_PROMPT = "dsh> ";', replace: 'const CONTROLLED_PROMPT = "aishell> ";', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-terminal-bash/lib/index.js', find: '"dsh> ".startsWith(this.promptTail)', replace: '"aishell> ".startsWith(this.promptTail)', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-terminal-bash/lib/index.js', find: "]133;D;' + [int]$LASTEXITCODE + [char]7); 'dsh> ' }", replace: "]133;D;' + [int]$LASTEXITCODE + [char]7); 'aishell> ' }", expect: 1, hard: true },
    // Session-log export filename (2026-11-04, found by an END USER and
    // relayed by the owner): the browser download lands on the user's
    // disk as dsh-session-<id>.zip — a brand leak in the user's own
    // filesystem, harder visibility than UI copy. Same non-letter-suffix
    // family as the terminal prompt: no earlier marker matched a
    // filename-template shape. Verified SAFE to change: the export is
    // download-only (no upload/restore path filters by filename prefix —
    // restore reads the persistence directory, not user zip files), so
    // the template is pure presentation. Existing old-named zips on
    // user disks keep working forever (nothing parses their name).
    { path: 'dsh/node_modules/@deepseek-ai/dsh-session-log-export/lib/client.js', find: 'dsh-session-${String(sessionId).replace(/[^A-Za-z0-9_-]/g,`_`)}.zip', replace: 'aishell-session-${String(sessionId).replace(/[^A-Za-z0-9_-]/g,`_`)}.zip', expect: 1, hard: true },
    // Host-side twin of the same download template (the bundle compiles
    // the filename helper into both client.js and index.js — the
    // filename-marker's first run surfaced this second site).
    { path: 'dsh/node_modules/@deepseek-ai/dsh-session-log-export/lib/index.js', find: 'dsh-session-${safeSessionIdSegment(sessionId)}.zip', replace: 'aishell-session-${safeSessionIdSegment(sessionId)}.zip', expect: 1, hard: true },
    // rc.3 new surface: the computer-use authorization dialog (dsh-cua,
    // 0.2.2-rc.3's new package) names the product in its risk notice on
    // every locale row — user-visible, swap to the distribution's name.
    { path: 'dsh/node_modules/@deepseek-ai/dsh-cua/lib/client.js', find: 'DeepSeek Harness', replace: 'AI Shell', expect: 8, hard: true },
    // rc.3 new surface: the plugin market's update-eligibility describe
    // text names the running product (typert schema description — shown
    // in agent tool listings). The bundle compiles it into both typert
    // halves, one occurrence each.
    { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-market/lib/typert.host.js', find: 'the running DSH accepts it', replace: 'the running AI Shell accepts it', expect: 1, hard: true },
    { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-market/lib/typert.remote-client.js', find: 'the running DSH accepts it', replace: 'the running AI Shell accepts it', expect: 1, hard: true },
    // rc.3's api-remotes bundles the same update-eligibility describe into
    // its minified single-line client (the commit-pin compatibility text).
    { path: 'dsh/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js', find: 'the running DSH accepts it', replace: 'the running AI Shell accepts it', expect: 1, hard: true },
  ]
  // Anchor-INSERT rules (brand-sweep task, 2026-10-29): content ADDITION,
  // not replacement — the launcher help's Examples block has no acp row and
  // upstream will never add one worded for this dist. Semantics: the anchor
  // must appear exactly once in the working text (which chains after the
  // replace rules — anchor on the POST-replace form); the insert line is
  // spliced after the anchor's line; if the insert is already present the
  // rule skips (idempotent); anchor drift (0 or >1, or insert present while
  // anchor absent) throws. insert may carry {{dist}}.
  const brandInserts = [
    {
      // Placed after the headless example (the closest kin: a one-shot
      // serve-then-exit form; acp serves until the client disconnects).
      // Column alignment matches the neighboring example rows' command
      // column (aishell + verb phrases pad to the same 45-char column as
      // the compiled HELP_EXAMPLES block).
      glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js',
      anchor: 'aishell headless "run the tests"              answer one task, print the result, and exit\n',
      insert: '  aishell acp                                   serve automation clients over ACP stdio until the client disconnects\n',
    },
    {
      // sdk row (2026-10-30, same-class sweep): the Examples block named
      // acp but not sdk, one of the five official profile templates
      // (user-reachable: `--profile sdk -h`). Anchored on the acp row's
      // POST-INSERT form (the chain above already spliced it), so the two
      // dist-added rows stay adjacent and ordered.
      // `--profile sdk` spelling matches the sdk-app's own branded help
      // name (`Usage: aishell --profile sdk`), keeping the launcher and
      // the app help in agreement.
      glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js',
      anchor: 'aishell acp                                   serve automation clients over ACP stdio until the client disconnects\n',
      insert: '  aishell --profile sdk                         serve one SDK runtime until its client disconnects\n',
    },
  ]
  const appliedCounts = new Map()
  // Working text per file: every rule for a file applies to the output of the
  // previous one (the loop reads the ORIGINAL buffer each time via
  // readAsarText, so rules must chain on this map, not re-read).
  const workText = new Map()
  let brandedAnything = false
  // Glob-rule resolution (rc.5 build, 2026-11-09): the CLI's plugin-command
  // helper chunk is content-addressed by the base's bundler
  // (plugin-BiveYA7h.js on the rc.2 line, plugin-CII1YVYV.js on rc.5) — a
  // pinned hash breaks the build on every base bump. Rules carry
  // { glob } instead of { path }; each resolves against the LIVE asar
  // header to exactly one file, else the build fails loudly (a silent
  // zero-match would strand the plugin-command surfaces unbranded).
  const globCache = new Map()
  const resolveRulePath = rule => {
    if (rule.path !== undefined || rule.glob === undefined) return rule.path
    if (globCache.has(rule.glob)) return globCache.get(rule.glob)
    const prefix = rule.glob.slice(0, rule.glob.indexOf('*'))
    const suffix = rule.glob.slice(rule.glob.indexOf('*') + 1)
    const matches = []
    // Walk the header object generically (the header tree nests one files
    // level per path segment): collect every path whose segments match
    // the glob's single-* form.
    const collect = (node, segs) => {
      for (const [name, child] of Object.entries(node.files ?? {})) {
        const next = [...segs, name]
        if (child.files !== undefined) collect(child, next)
        else {
          const joined = next.join('/')
          if (joined.startsWith(prefix) && joined.endsWith(suffix)
            && joined.length >= prefix.length + suffix.length) matches.push(joined)
        }
      }
    }
    collect(headerObj, [])
    if (matches.length !== 1) {
      throw new Error(`brand swap: glob ${rule.glob} resolved to ${matches.length} files (${matches.slice(0, 3).join(', ')}); the rule table needs exactly one`)
    }
    const [resolved] = matches
    globCache.set(rule.glob, resolved)
    return resolved
  }
  for (const rule of brandRules) {
    rule.path = resolveRulePath(rule)
    const replace = resolveTemplate(rule.replace)
    const before = workText.get(rule.path) ?? readAsarText(rule.path)
    const occurrences = countOccurrences(before, rule.find)
    if (occurrences === 0) {
      // Idempotent re-run (--resume-post over an asar this function already
      // branded): the find-string is gone. A hard rule at 0 is a SKIP only
      // when the replacement is present (proof the surgery ran); with the
      // replacement ALSO absent the base changed the string — that drift
      // must fail the build, not pass silently.
      // {{dist}} rules (external review, 2026-10-30): a re-run with a
      // DIFFERENT --dist (the --fast lane's whole job: version-identity-
      // only change) finds 0 (the literal 0.0.1 placeholder is gone) AND
      // 0 of this run's resolved replace (the asar carries the OLD channel
      // number). The version-shaped sentinel closes that false "drift" —
      // AND the re-stamp below keeps the lane honest: skipping would leave
      // the handshake reporting the old channel number (the battery's
      // identity asserts would fail later and worse, a shipped artifact
      // would lie). So for {{dist}} rules the "skip" is actually a
      // RE-STAMP: replace any prior dist-version at the replacement's
      // position with this run's resolved string.
      // versionStamped is gated on isDistRule at its only CONSUMPTION
      // point (the re-stamp below) but leaks into the generic `branded`
      // check, where it could mask a REAL drift on a non-{{dist}} rule in
      // the same file (the title+version shape proving one rule ran must
      // not vouch for another). Two-step form: `branded` stays generic,
      // the dist-aware acceptance is only consulted by the {{dist}} rule.
      const versionStamped = countOccurrences(before, 'title: "AI Shell",') > 0
        && /version: "\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?"/.test(before)
      const isDistRule = rule.replace.includes('{{dist}}')
      const branded = countOccurrences(before, replace) > 0
        || countOccurrences(before, 'aishell web') > 0 || countOccurrences(before, 'program.name("aishell")')
        || (isDistRule && versionStamped)
      if (!rule.hard || !branded) {
        if (!rule.hard) {
          record(`  brand: ${rule.path.split('/').pop()} skip (already clean): ${rule.find.slice(0, 50)}`)
          continue
        }
        throw new Error(`brand swap: ${rule.path}: expected ${rule.expect} x ${JSON.stringify(rule.find.slice(0, 60))}, found 0, and the replacement is absent — base string drift, inspect and update the rule table`)
      }
      if (isDistRule && versionStamped) {
        // Re-stamp: swap the previously-baked dist version for this run's.
        // Anchored on the title line so the splice cannot wander into
        // unrelated version literals; only the version VALUE changes.
        const restamped = before.replace(
          /(name: "aishell-acp",\n\t\t\t\t\ttitle: "AI Shell",\n\t\t\t\t\tversion: ")[^"]*(")/,
          `$1${args.dist}$2`,
        )
        if (restamped !== before) {
          workText.set(rule.path, restamped)
          appliedCounts.set(rule.path, (appliedCounts.get(rule.path) ?? 0) + 1)
          brandedAnything = true
          record(`  brand: ${rule.path.split('/').pop()} re-stamp dist version → ${args.dist}`)
          continue
        }
      }
      record(`  brand: ${rule.path.split('/').pop()} skip (already branded): ${rule.find.slice(0, 50)}`)
      continue
    }
    if (occurrences !== rule.expect) {
      // Exact-count contract: a drift in EITHER direction means the base
      // changed the string — fail the build rather than half-branding.
      throw new Error(`brand swap: ${rule.path}: expected ${rule.expect} x ${JSON.stringify(rule.find.slice(0, 60))}, found ${occurrences}`)
    }
    const after = before.split(rule.find).join(replace)
    workText.set(rule.path, after)
    appliedCounts.set(rule.path, (appliedCounts.get(rule.path) ?? 0) + occurrences)
    brandedAnything = true
  }
  for (const rule of brandInserts) {
    rule.path = resolveRulePath(rule)
    const insert = resolveTemplate(rule.insert)
    const before = workText.get(rule.path) ?? readAsarText(rule.path)
    if (countOccurrences(before, insert) > 0) {
      record(`  brand: ${rule.path.split('/').pop()} insert skip (already present)`)
      continue
    }
    const anchors = countOccurrences(before, rule.anchor)
    if (anchors !== 1) {
      throw new Error(`brand swap: ${rule.path}: insert anchor expected 1 x ${JSON.stringify(rule.anchor.slice(0, 60))}, found ${anchors} — base string drift, inspect and update the insert table`)
    }
    const after = before.replace(rule.anchor, `${rule.anchor}${insert}`)
    workText.set(rule.path, after)
    appliedCounts.set(rule.path, (appliedCounts.get(rule.path) ?? 0) + 1)
    brandedAnything = true
    record(`  brand: ${rule.path.split('/').pop()} — inserted example row`)
  }
  // One patch entry per file, built from the fully-chained working text.
  for (const [path, text] of workText) {
    const entry = filesystem.getFile(path)
    patches.push({ path, origOffset: parseInt(entry.offset, 10), origSize: entry.size, content: Buffer.from(text, 'utf8') })
  }
  for (const [path, count] of appliedCounts) {
    record(`  brand: ${path.split('/').pop()} — ${count} strings`)
  }

  // desktop-runtime.json (design §2.2b): the runtime descriptor records
  // sha256+bytes of EVERY file in the dsh tree. Production main.js only
  // reads its structure (no hash verification — verified in the shipped
  // bundle), but the patched files must stay self-consistent so a future
  // base that turns verification on, or an upgrade-qualification script,
  // never sees a stale hash. Refresh each patched dsh-tree entry, then
  // patch the descriptor itself through the same splice chain.
  const runtimeDescPath = 'dsh/desktop-runtime.json'
  const runtimeDescEntry = filesystem.getFile(runtimeDescPath)
  if (runtimeDescEntry !== null && !runtimeDescEntry.unpacked && appliedCounts.size > 0) {
    const descriptor = JSON.parse(readAsarText(runtimeDescPath))
    let refreshed = 0
    for (const file of descriptor.files ?? []) {
      const patch = patches.find(p => p.path === `dsh/${file.path}`)
      if (patch === undefined) continue
      file.sha256 = createHash('sha256').update(patch.content).digest('hex')
      file.bytes = patch.content.length
      refreshed++
    }
    const descContent = Buffer.from(`${JSON.stringify(descriptor, undefined, 2)}\n`, 'utf8')
    // The original descriptor ends with a newline (writeDesktopRuntime uses
    // the same template); preserve byte shape by matching the original's
    // trailing-newline convention.
    const origDesc = readAsarText(runtimeDescPath)
    const normalized = origDesc.endsWith('\n') ? descContent : Buffer.from(JSON.stringify(descriptor, undefined, 2), 'utf8')
    patches.push({ path: runtimeDescPath, origOffset: parseInt(runtimeDescEntry.offset, 10), origSize: runtimeDescEntry.size, content: normalized })
    record(`  brand: desktop-runtime.json — ${refreshed} file hashes refreshed`)
  }

  // 1. Locale brand strings (en + zh tables plus code comments) in lib/main.js.
  // Idempotent: --resume-post can run over an asar this function already
  // patched (0 occurrences left) — skip instead of erroring, so the post-build
  // phase is safely re-runnable.
  const mainEntry = filesystem.getFile('lib/main.js')
  if (mainEntry === null || mainEntry.unpacked) throw new Error('brand swap: lib/main.js missing or unpacked')
  const mainOffset = parseInt(mainEntry.offset, 10) + base
  const before = buf.subarray(mainOffset, mainOffset + mainEntry.size).toString('utf8')
  const after = before.replaceAll('DeepSeek Harness', 'AI Shell')
  if (after !== before) {
    patches.push({ path: 'lib/main.js', origOffset: parseInt(mainEntry.offset, 10), origSize: mainEntry.size, content: Buffer.from(after, 'utf8') })
  } else {
    record('  brand: lib/main.js already clean (0 DeepSeek Harness strings) — skip')
  }

  // 2. Welcome wordmark (byte copy; a size change shifts later offsets).
  const svgEntry = filesystem.getFile('renderer/assets/welcome-brand.svg')
  if (svgEntry === null || svgEntry.unpacked) throw new Error('brand swap: welcome-brand.svg missing or unpacked')
  patches.push({ path: 'renderer/assets/welcome-brand.svg', origOffset: parseInt(svgEntry.offset, 10), origSize: svgEntry.size, content: readFileSync(join(DIST_REPO, 'assets', 'welcome-brand.svg')) })

  // Update header entry sizes and shift the offsets of every LATER file.
  // Comparisons use original offsets throughout, so the per-patch deltas
  // accumulate correctly regardless of patch order or size changes.
  patches.sort((a, b) => a.origOffset - b.origOffset)
  const entryFor = path => {
    const parts = path.split('/')
    let node = headerObj
    for (let i = 0; i < parts.length - 1; i++) node = node.files[parts[i]]
    return node.files[parts[parts.length - 1]]
  }
  const setEntrySize = (path, size) => { entryFor(path).size = size }
  // electron-builder stamps every packed file with a SHA256 integrity record
  // (whole-file hash + per-4MiB block hashes). Patched content must refresh
  // it or the archive is self-inconsistent (Electron's embedded-integrity
  // fuse would reject the file where enabled).
  const refreshIntegrity = (path, content) => {
    const entry = entryFor(path)
    if (entry.integrity === undefined) return
    const BLOCK = entry.integrity.blockSize ?? 4194304
    const blocks = []
    for (let off = 0; off < content.length || off === 0; off += BLOCK) {
      blocks.push(createHash('sha256').update(content.subarray(off, off + BLOCK)).digest('hex'))
      if (off + BLOCK >= content.length) break
    }
    entry.integrity.hash = blocks.length === 1 && content.length <= BLOCK ? blocks[0] : createHash('sha256').update(content).digest('hex')
    entry.integrity.blocks = blocks
  }
  // Snapshot every entry's ORIGINAL offset BEFORE the first patch is applied.
  // The shift loop must compare the snapshotted original — not the entry's
  // live offset, which earlier iterations of this very loop have already
  // moved (0.0.1-alpha.34 full build: patches at mixed +/- deltas left
  // lib/main.js recorded 40 bytes early — its live offset had drifted past a
  // later patch's origOffset and got shifted twice; the main process died
  // with a SyntaxError mid-regex at a truncated file head. Proven by
  // /tmp/asar-splice-repro.mjs: live-offset comparison corrupts a synthetic
  // 5-file archive, snapshotted comparison reads back clean).
  const origOffsetOf = new Map()
  const snapshotOffsets = n => {
    if (!n.files) return
    for (const child of Object.values(n.files)) {
      if (child.offset !== undefined) origOffsetOf.set(child, parseInt(child.offset, 10))
      snapshotOffsets(child)
    }
  }
  snapshotOffsets(headerObj)
  for (const p of patches) {
    const delta = p.content.length - p.origSize
    setEntrySize(p.path, p.content.length)
    refreshIntegrity(p.path, p.content)
    const walk = n => {
      if (!n.files) return
      for (const child of Object.values(n.files)) {
        if (child.offset !== undefined && origOffsetOf.get(child) > p.origOffset) {
          child.offset = String(parseInt(child.offset, 10) + delta)
        }
        walk(child)
      }
    }
    walk(headerObj)
  }

  // Rebuild: [sizePickle][headerPickle][original content with patches spliced in].
  const headerPickle = Pickle.createEmpty()
  headerPickle.writeString(JSON.stringify(headerObj))
  const headerBuf = headerPickle.toBuffer()
  const sizePickle = Pickle.createEmpty()
  sizePickle.writeUInt32(headerBuf.length)
  const sizeBuf = sizePickle.toBuffer()

  const beforeSize = buf.length
  const chunks = [sizeBuf, headerBuf]
  let lastEnd = base
  for (const p of patches) {
    const start = p.origOffset + base
    chunks.push(buf.subarray(lastEnd, start), p.content)
    lastEnd = start + p.origSize
  }
  chunks.push(buf.subarray(lastEnd))
  writeFileSync(asarPath, Buffer.concat(chunks))
  const afterSize = statSync(asarPath).size

  // Post-splice read-back gate (the alpha.34 lesson): counting replacement
  // hits can NEVER catch an offset bookkeeping error — the brand rule counts
  // matched, the file sizes matched, yet the directory pointed 40 bytes into
  // the wrong file. Re-read the patched archive with @electron/asar's own
  // reader and verify EVERY integrity-carrying entry's bytes at its RECORDED
  // offset. Files the surgery intentionally rewrote (desktop-runtime.json
  // keeps a stale integrity by design — its content is refreshed but the
  // entry's integrity record dates from electron-builder's original stamp)
  // are exempted; their content correctness is covered by the JSON parse +
  // hash refresh above.
  {
    const reread = readFilesystemSync(asarPath)
    const rereadBase = 8 + reread.headerSize
    const rereadBuf = readFileSync(asarPath)
    const exempt = new Set([runtimeDescPath])
    const mismatches = []
    const verifyWalk = (n, prefix) => {
      if (!n.files) return
      for (const [name, child] of Object.entries(n.files)) {
        const path = prefix === '' ? name : `${prefix}/${name}`
        if (child.offset !== undefined && !child.unpacked && child.integrity !== undefined && !exempt.has(path)) {
          const off = parseInt(child.offset, 10) + rereadBase
          const got = createHash('sha256').update(rereadBuf.subarray(off, off + child.size)).digest('hex')
          if (got !== child.integrity.hash) mismatches.push(path)
        }
        verifyWalk(child, path)
      }
    }
    verifyWalk(reread.header, '')
    if (mismatches.length > 0) {
      throw new Error(`brand swap: asar read-back gate FAILED — ${mismatches.length} entry(ies) fail their integrity hash at the RECORDED offset (${mismatches.slice(0, 5).join(', ')}${mismatches.length > 5 ? ', …' : ''}); the archive on disk is corrupt, do NOT ship — this is a splice bookkeeping defect, not a packaging flake`)
    }
    record(`  brand: asar read-back gate — every integrity-carrying entry verified at its recorded offset (${filesWithIntegrity(reread.header)} entries)`)
  }
  record(`  brand: asar patched in place (${(beforeSize / 1048576).toFixed(1)} → ${(afterSize / 1048576).toFixed(1)} MB, ${[...appliedCounts.values()].reduce((a, b) => a + b, 0) + countOccurrences(after, 'AI Shell')} AI Shell strings)`)
}

/** Count integrity-carrying, non-unpacked entries (read-back gate log line). */
function filesWithIntegrity(headerNode) {
  let count = 0
  const walk = n => {
    if (!n.files) return
    for (const child of Object.values(n.files)) {
      if (child.offset !== undefined && !child.unpacked && child.integrity !== undefined) count++
      walk(child)
    }
  }
  walk(headerNode)
  return count
}

function countOccurrences(haystack, needle) {
  return haystack.split(needle).length - 1
}

/**
 * Windows/macOS: the sealed packager's product is the terminal artifact —
 * locate it in the output directory (NSIS .exe / dmg, named by the
 * electron-builder artifactName template), copy to the fixed dist name, and
 * write the sha256 sidecar. No tar step (both are self-contained installers,
 * unlike Linux's directory tarball).
 *
 * Linux: tar the unpacked directory into ai-shell-linux-x64.tar.gz + sha256 sidecar.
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

  // Linux: tar package (the unpacked directory is the product; the .tar.gz wraps it).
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
  injectPayloadPreChain(args)  // Windows NSIS: payload before the chain (seals into the .exe)
  injectUpdatePreChain(args)   // Windows NSIS: A3 version file + updater module, same seal timing
  injectLauncherPreChain(args) // macOS dmg: dist CLI launcher, same seal timing (D12 rev3)
  injectBrandAssets(args)     // Source-level brand swap: icons + installer PNGs + artifactName
  runOfficialChain(args)
}
// macOS: the dmg chain seals the .app in one electron-builder call; the
// post-build phase only verifies the artifacts and renames the dmg. Windows and
// Linux locate the unpacked directory (win-unpacked stays on disk beside the
// .exe; Linux's unpacked dir IS the product).
const isMac = args.target.startsWith('mac-')
const macArtifacts = isMac ? findMacArtifacts(args) : undefined
const appDir = isMac ? macArtifacts.appPath : findUnpackedApp(args)
const baselineSize = totalSize(appDir)
injectPayload(args, appDir)                  // Linux post-inject (no-op for sealed targets)
if (!isMac) swapIcons(args, appDir)          // mac: icons sealed at source level (injectBrandAssets)
// Windows/macOS brand is source-level (D6 patch) — the official chain's asar is
// already AI Shell. Linux swaps asar brand post-build because --dir leaves it
// editable. (mac is excluded by the same linux- gate and could never run this:
// the .app inside the dmg is signed, and the unpacked asar swap would break it.)
if (args.target.startsWith('linux-')) swapAsarBrand(args, appDir)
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
    ['linux-x64', 'ai-shell-linux-x64.tar.gz'],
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
