#!/usr/bin/env node
/**
 * aishell-builder CLI (A1 Phase 3).
 *
 *   node builder/cli.mjs --base <tag> --dist <version> [--target linux-x64] [--keep-worktree <path>]
 *
 * One command from a clean official tag to a distributable AI Shell artifact:
 *   1. dset apply   — pristine base tag + the five D-set patches (builder/dset/apply.sh)
 *   2. payload      — regenerate the plugin closure unless already present
 *   3. dotenv       — write apps/desktop/.env.linux (release settings; the official
 *                     chain reads ONLY dotenv files, ambient env is regex-dropped)
 *   4. official chain — pnpm run package:linux:x64:dir -- --unsigned, as-is
 *   5. post-build   — payload → extraResources, brand asset swap inside the asar,
 *                     dual-version rename, tarball + sha256
 *
 * The official chain is driven, never forked: every step above runs the stock
 * scripts in the prepared worktree. All injection happens after electron-builder
 * finishes, at the two points the plan proved safe (shell-layer asar files and
 * extraResources — never the digest-protected dsh tree).
 */
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = resolve(dirname(fileURLToPath(import.meta.url)))
function dirname(p) { const i = p.lastIndexOf('/'); return i === -1 ? '.' : p.slice(0, i) }
const DIST_REPO = resolve(HERE, '..')

// ---------- args ----------
function parseArgs(argv) {
  const out = { base: 'dsh-v0.2.1-alpha.1', dist: undefined, target: 'linux-x64', baseRepo: undefined, keep: '/tmp/aishell-base-worktree', skipPayload: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--base') out.base = argv[++i]
    else if (a === '--dist') out.dist = argv[++i]
    else if (a === '--target') out.target = argv[++i]
    else if (a === '--base-repo') out.baseRepo = resolve(argv[++i])
    else if (a === '--keep-worktree') out.keep = resolve(argv[++i])
    else if (a === '--skip-payload') out.skipPayload = true
    else throw new Error(`unknown argument ${a}`)
  }
  if (out.dist === undefined) throw new Error('--dist <version> is required (e.g. 0.1.0)')
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(out.dist)) throw new Error(`--dist must be semver, got ${out.dist}`)
  if (out.target !== 'linux-x64') throw new Error('A1 supports linux-x64 only')
  out.baseRepo ??= resolve(DIST_REPO, '..', 'deepseek-harness')
  return out
}

/** Build log lines collected for the audit trail (AC6 evidence lives here). */
const log = []
function record(line) { log.push(line); console.log(line) }

// ---------- step 1: prepared base worktree ----------
function prepareBase(args) {
  record(`[1/5] dset apply: base ${args.base} -> ${args.keep}`)
  const output = execFileSync('bash', [join(HERE, 'dset', 'apply.sh'), args.baseRepo, '--keep', args.keep], { encoding: 'utf8' })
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
  const stale = existsSync(manifest) && (!existsSync(preinstallOut)
    || readFileSync(preinstallSrc, 'utf8') !== readFileSync(preinstallOut, 'utf8'))
  if (args.skipPayload || (existsSync(manifest) && !stale)) {
    record('[2/5] payload: reusing existing builder/payload/out')
    return
  }
  if (stale) record('[2/5] payload: preinstaller source changed — regenerating closure')
  record('[2/5] payload: generating closure')
  const output = execFileSync('node', [join(HERE, 'payload', 'closure.mjs'), '--target', args.target], { encoding: 'utf8', cwd: DIST_REPO })
  process.stdout.write(output)
}

// ---------- step 3: release dotenv ----------
function writeDotenv(args) {
  const envPath = join(args.keep, 'apps/desktop', '.env.linux')
  // The official chain refuses to run without the platform dotenv, and the
  // key whitelist rejects unknown names. Unsigned internal builds carry the
  // minimum: appId + mirror registry. The version triple-check means the
  // dist version lives only in artifact naming, never in the base manifests.
  const appId = 'com.huaweicloud.aishell'
  writeFileSync(envPath, [
    '# aishell-builder generated (unsigned internal build).',
    `DSH_DESKTOP_APP_ID=${appId}`,
    'DSH_DESKTOP_NPM_REGISTRY=https://registry.npmmirror.com',
    // Policy metadata: "production" deployment (anonymous auth) fits AI Shell — the
    // official "test" deployment assumes the DeepSeek feishu auth origins. A1 wires no
    // update feed; the origin points at the OBS bucket that will host it (A3), inert
    // until electron-updater is configured.
    'DSH_DESKTOP_AUTO_UPDATE_ENV=production',
    'DSH_DESKTOP_MANDATORY_UPDATE_PROD_ORIGIN=https://t-web.obs.cn-north-4.myhuaweicloud.com',
    '',
  ].join('\n'))
  record(`[3/5] dotenv: ${envPath} (appId ${appId}, npmmirror registry, production policy)`)
}

// ---------- step 4: official chain ----------
function runOfficialChain(args) {
  record('[4/5] official chain: pnpm run package:linux:x64:dir -- --unsigned')
  const desktop = join(args.keep, 'apps/desktop')
  const env = {
    ...process.env,
    // China-network mirrors, same conventions as scripts/build.sh.
    ELECTRON_MIRROR: process.env.ELECTRON_MIRROR ?? 'https://npmmirror.com/mirrors/electron/',
    COREPACK_NPM_REGISTRY: process.env.COREPACK_NPM_REGISTRY ?? 'https://registry.npmmirror.com',
    DSH_DESKTOP_NPM_REGISTRY: process.env.DSH_DESKTOP_NPM_REGISTRY ?? 'https://registry.npmmirror.com',
  }
  const result = spawnSync('pnpm', ['run', 'package:linux:x64:dir', '--', '--unsigned'], { cwd: desktop, env, stdio: 'inherit' })
  if (result.status !== 0) throw new Error(`official chain failed with exit ${result.status}`)
}

/** Locate the unpacked application directory the official chain just produced. */
function findUnpackedApp(args) {
  const targets = join(args.keep, 'apps/desktop', '.desktop-build', 'targets', 'linux-x64')
  const unsigned = join(targets, 'unsigned-artifacts')
  for (const root of [unsigned, join(targets, 'artifacts')]) {
    const candidates = existsSync(root) ? readdirSync(root).filter(f => f.startsWith('linux-unpacked')) : []
    for (const c of candidates) {
      const dir = join(root, c)
      if (statSync(dir).isDirectory() && existsSync(join(dir, 'resources'))) return dir
    }
  }
  throw new Error(`no unpacked app under ${targets} — check the official chain output`)
}

// ---------- step 5: post-build ----------
function injectPayload(args, appDir) {
  record('[5/5] post-build: payload injection + brand swap + rename')
  const payloadSrc = join(HERE, 'payload', 'out')
  const payloadDst = join(appDir, 'resources', 'aishell-payload')
  rmSync(payloadDst, { recursive: true, force: true })
  cpSync(payloadSrc, payloadDst, { recursive: true })
  record(`  payload: ${readdirSync(payloadDst).length} files -> resources/aishell-payload/`)
}

/** Replace icon files (extraResources level — no asar work needed for these). */
function swapIcons(args, appDir) {
  for (const [src, dst] of [
    ['icon.png', join(appDir, 'resources', 'icon.png')],
  ]) {
    const from = join(DIST_REPO, 'assets', src)
    if (!existsSync(from)) throw new Error(`brand asset missing: ${from}`)
    cpSync(from, dst)
  }
  record('  brand: icon.png swapped (extraResources level)')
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
 */
function swapAsarBrand(args, appDir) {
  const asarPath = join(appDir, 'resources', 'app.asar')
  if (!existsSync(asarPath)) throw new Error(`no app.asar at ${asarPath}`)
  const asarBin = resolve(args.keep, 'node_modules', '.pnpm', '@electron+asar@3.4.1', 'node_modules', '@electron', 'asar', 'bin', 'asar.js')
  if (!existsSync(asarBin)) throw new Error('no @electron/asar in the worktree pnpm store')
  const stage = join(appDir, '..', 'asar-brand-stage')
  rmSync(stage, { recursive: true, force: true })
  execFileSync('node', [asarBin, 'extract', asarPath, stage])

  // 1. Locale brand strings (22 UI occurrences, en + zh) plus code comments.
  const mainJs = join(stage, 'lib', 'main.js')
  const before = readFileSync(mainJs, 'utf8')
  const after = before.replaceAll('DeepSeek Harness', 'AI Shell')
  if (after === before) throw new Error('brand swap: no DeepSeek Harness strings found in lib/main.js')
  writeFileSync(mainJs, after)

  // 2. Welcome wordmark.
  const brandSvg = join(stage, 'renderer', 'assets', 'welcome-brand.svg')
  cpSync(join(DIST_REPO, 'assets', 'welcome-brand.svg'), brandSvg)

  const beforeSize = statSync(asarPath).size
  // Repack with the official unpack split (electron-builder's asarUnpack rules):
  // native binaries and the libreoffice-kit platform dir stay OUTSIDE the
  // archive, or the repack double-stores them (135→355MB measured) and the
  // desktop-runtime digest layout drifts from the official shape.
  execFileSync('node', [asarBin, 'pack',
    '--unpack', '**/*.{node,dylib,dll,so,exe}',
    '--unpack', '**/*.so.*',
    '--unpack', '**/spawn-helper',
    '--unpack', '**/@vscode/ripgrep-*/bin/rg',
    '--unpack', '**/node_modules/@deepseek-ai/libreoffice-kit-linux-x64/**/*',
    stage, asarPath])
  const afterSize = statSync(asarPath).size
  rmSync(stage, { recursive: true, force: true })
  record(`  brand: asar swapped (${(beforeSize / 1048576).toFixed(1)} → ${(afterSize / 1048576).toFixed(1)} MB, ${countOccurrences(after, 'AI Shell')} AI Shell strings)`)
}

function countOccurrences(haystack, needle) {
  return haystack.split(needle).length - 1
}

function renameArtifact(args, appDir) {
  const outRoot = join(DIST_REPO, 'builder', 'out')
  mkdirSync(outRoot, { recursive: true })
  // Artifact layout (user decision 2026-10-10): the directory IS the version
  // and the tarball filename is fixed per platform, mirroring the OBS shape
  // (aishell/<version>/ai-shell-<platform>.tar.gz) so publishing is a
  // directory copy. The base tag stays traceable through the payload
  // manifest and the build log.
  const versionDir = join(outRoot, args.dist)
  mkdirSync(versionDir, { recursive: true })
  const name = `ai-shell-${args.target}`
  const tarPath = join(versionDir, `${name}.tar.gz`)
  rmSync(tarPath, { force: true })
  const parent = dirname(appDir)
  const appDirName = appDir.slice(appDir.lastIndexOf('/') + 1)
  // tar from the parent so the archive unpacks to linux-unpacked/... like the
  // existing install-aishell.sh contract expects.
  execFileSync('tar', ['-czf', tarPath, appDirName], { cwd: parent })
  const sha = createHash('sha256').update(readFileSync(tarPath)).digest('hex')
  writeFileSync(`${tarPath}.sha256`, `${sha}  ${name}.tar.gz\n`)
  const sizeMb = (statSync(tarPath).size / 1024 / 1024).toFixed(1)
  record(`  artifact: ${tarPath} (${sizeMb} MB)`)
  record(`  sha256: ${sha}`)
  return tarPath
}

// ---------- main ----------
const args = parseArgs(process.argv.slice(2))
record(`aishell-builder: dist ${args.dist}, base ${args.base}, target ${args.target}`)
prepareBase(args)
ensurePayload(args)
writeDotenv(args)
runOfficialChain(args)
const appDir = findUnpackedApp(args)
const baselineSize = totalSize(appDir)
injectPayload(args, appDir)
swapIcons(args, appDir)
swapAsarBrand(args, appDir)
const finalSize = totalSize(appDir)
const payloadSize = totalSize(join(appDir, 'resources', 'aishell-payload'))
record(`  size evidence: official chain ${mb(baselineSize)} MB + payload ${mb(payloadSize)} MB = final ${mb(finalSize)} MB`)
const artifact = renameArtifact(args, appDir)
writeFileSync(join(DIST_REPO, 'builder', 'out', 'build-log.txt'), `${log.join('\n')}\n`)
record(`done: ${artifact}`)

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
