#!/usr/bin/env node
/**
 * aishell payload closure generator (A1 Phase 2).
 *
 * Reads the pinned plugin tgz set (builder/payload/in), resolves the external
 * dependency closure against the plugins repo's pnpm store, packs every closure
 * package as a tgz, and emits the payload manifest the preinstaller consumes.
 *
 * Output contract (aishell-payload-manifest.json):
 *   plugins   — the six Huawei Cloud plugin entries (name, version, file, sha256)
 *   closure   — external packages shipped as tgz (name, version, file, sha256)
 *   peers     — packages intentionally NOT shipped: they resolve against the
 *               official installation tree (@deepseek-ai/* domain) via the
 *               profile's pnpm resolution, so the payload never forks versions
 *   overrides — exact `file:` specs for the profile's pnpm-workspace.yaml
 *   digest    — sha256 over the canonical manifest (without the digest field)
 *
 * Offline law (plan §2.2): pnpm 11.7 --offline reads no registry and no cache,
 * so every registry range dep (^/~) must be pinned to a shipped tgz via
 * workspace overrides. Anything not shippable must be a peer.
 *
 * Usage:
 *   node builder/payload/closure.mjs [--in <dir>] [--out <dir>] [--repo <plugins-repo>] [--target linux-x64]
 */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { tmpdir, homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

// ---------- cross-platform exec ----------
/**
 * execFileSync wrapper that works on Windows AND Linux.
 *
 * Node.js execFileSync uses CreateProcess on Windows, which does NOT resolve
 * .cmd/.bat extensions — so `execFileSync('npm', ...)` fails with ENOENT even
 * though npm.cmd is in PATH. `shell: true` makes spawn go through cmd.exe
 * (Windows) / /bin/sh (Linux), which resolves extensions and PATH correctly.
 */
function execSync(cmd, args, opts = {}) {
  // Windows + shell:true resolves through cmd.exe, where PATH's first `tar`
  // is Git's msys GNU tar: it reads `E:\...` as the remote-host `host:file`
  // syntax ("Cannot connect to E"). Guard at the wrapper so every tar call
  // site inherits it: on win32, force System32's bsdtar (no host:file
  // parsing, no msys path translation) with forward-slash arguments.
  if (process.platform === 'win32' && cmd === 'tar') {
    cmd = 'C:\\Windows\\System32\\tar.exe'
    args = args.map(a => (typeof a === 'string' ? a.split('\\').join('/') : a))
  }
  const r = spawnSync(cmd, args, { ...opts, shell: true, encoding: opts.encoding ?? 'utf8' })
  if (r.error) throw r.error
  if (r.status !== 0) {
    const msg = `Command failed: ${cmd} ${args.join(' ')} (exit ${r.status})\n${r.stderr ?? '(no stderr)'}`
    const err = new Error(msg)
    err.status = r.status
    err.stderr = r.stderr
    throw err
  }
  return r.stdout
}

// ---------- args ----------
const args = process.argv.slice(2)
function arg(name, fallback) {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] ? resolve(args[i + 1]) : fallback
}
const IN_DIR = arg('in', join(HERE, 'in'))
const OUT_DIR = arg('out', join(HERE, 'out'))
const REPO = arg('repo', resolve(HERE, '..', '..', '..', 'aishell-dsh-plugins'))
const TARGET = args.includes('--target') ? args[args.indexOf('--target') + 1] : 'linux-x64'

/** Package domain resolved against the official install tree, never shipped. */
const PEER_DOMAIN = /^@deepseek-ai\//

/**
 * @deepseek-ai/* packages the OFFICIAL TREE DOES NOT CARRY but a product
 * plugin declares as a runtime dependency (the 0.0.23 line: credentials'
 * Page half requires dsh-client-store for its snapshot stores; the official
 * 0.2.2-rc.1 tree ships no such package, so materializeOfficialTree cannot
 * link it and the offline profile install died ERR_PNPM_NO_OFFLINE_META).
 * The peer law exists to keep plugin and Host on ONE shared instance; it is
 * meaningless for a package the Host itself never loads — no competing
 * instance can exist. These ship through the normal closure lane: tgz in
 * the payload, file: override in the profile manifest, NOT a peer.
 * Trimmed to exactly the packages with a verified consumer that read them
 * as plain dependencies; every other @deepseek-ai name keeps the peer path.
 */
const SHIPPED_DOMAIN_PACKAGES = new Set(['@deepseek-ai/dsh-client-store'])
const isShippedDomainPackage = (name) => SHIPPED_DOMAIN_PACKAGES.has(name)

/** Optional platform binaries trimmed to the build target (plan §2.2: 冷门平台子包可裁剪). */
const PLATFORM_PACKAGES = /^@napi-rs\/keyring-(.+)$/
const PLATFORM_FOR_TARGET = {
  'linux-x64': ['linux-x64-gnu'],
  'linux-arm64': ['linux-arm64-gnu', 'linux-arm64-musl'],
  'mac-x64': ['darwin-x64'],
  'mac-arm64': ['darwin-arm64'],
  'win-x64': ['win32-x64-msvc'],
}

// ---------- pnpm store index ----------
/**
 * Find the real package directory inside a pnpm virtual-store entry whose
 * directory name cannot be parsed back to a name. pnpm shortens over-budget
 * names to `<name-prefix>_<hash>` (live 2026-11-16: this checkout's path left
 * ~60 chars, so `@deepseek-ai+dsh-client-sto_1bd692…` stood in for
 * `@deepseek-ai/dsh-client-store` and the 0.0.27 closure walk reported the
 * package missing from the store). The entry's own node_modules still carries
 * the package under its true name; match it by the entry's name prefix.
 */
function discoverTruncatedEntry(nmDir, entry, parsedName) {
  if (!existsSync(nmDir)) return undefined
  const candidates = []
  for (const child of readdirSync(nmDir)) {
    const childPath = join(nmDir, child)
    if (!statSync(childPath).isDirectory()) continue
    if (child.startsWith('@')) {
      if (parsedName !== undefined && !parsedName.startsWith(`${child}/`)) continue
      for (const pkg of readdirSync(childPath)) {
        const dir = join(nmDir, child, pkg)
        if (existsSync(join(dir, 'package.json'))) candidates.push(dir)
      }
    } else if (existsSync(join(childPath, 'package.json'))) {
      candidates.push(childPath)
    }
  }
  const prefix = parsedName !== undefined
    ? parsedName.slice(parsedName.lastIndexOf('/') + 1)
    : entry.replace(/^@[^+]*\+/, '')
  // The hash suffix (and any peer suffix) starts at the first '_'; the
  // segment before it is always a prefix of the real package name.
  const stem = prefix.replace(/_.*$/, '')
  const match = candidates.find((dir) => {
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    return manifest.name.slice(manifest.name.lastIndexOf('/') + 1).startsWith(stem)
  })
  if (match !== undefined) return match
  return candidates.length === 1 ? candidates[0] : undefined
}

function buildStoreIndex(repo) {
  const storeDir = join(repo, 'node_modules', '.pnpm')
  if (!existsSync(storeDir)) throw new Error(`no pnpm store at ${storeDir} — run pnpm install in the plugins repo`)
  const index = new Map()
  for (const entry of readdirSync(storeDir)) {
    const entryPath = join(storeDir, entry)
    if (entry === 'node_modules' || !statSync(entryPath).isDirectory()) continue
    let name, version
    // Scoped or not is decided by the LEADING '@' of the entry name, never by
    // '+' anywhere in the string: peer-suffixed unscoped entries carry '+' too
    // (`zustand@4.5.7_@types+react@18.3.31_immer@10.1.3_react@18.3.1` — the
    // peer suffix embeds `@scope+pkg` shapes), and testing includes('+') sent
    // such entries down the scoped parser, which produced a garbage name and
    // silently dropped the package from the index (the 0.0.23 share closure
    // walk hit this on zustand: "closure package not in store").
    if (entry.startsWith('@')) {
      // Scoped entry `@scope+name@version[_peer@ver...]`: the version block is
      // the segment between the first '@' (after the scope) and the '_'
      // peer-suffix, so `lastIndexOf('@')` is wrong the moment pnpm appends a
      // peer suffix (`@jsep-plugin+regex@1.0.4_jsep@1.4.0` would parse as
      // name `regex@1.0.4_jsep`, version `1.4.0` — found via the MCP server's
      // jsonpath-plus edge; the six-plugin closure never hit a peer-suffixed
      // scoped package). No '@' after the scope means the name was shortened
      // (`@scope+name-prefix_hash`) — leave it to the entry scan below.
      const [scope, rest] = entry.split('+')
      const at = rest.indexOf('@')
      if (at !== -1) {
        const first = at + 1
        const suffix = rest.indexOf('_', first)
        name = `${scope}/${rest.slice(0, first - 1)}`
        version = suffix === -1 ? rest.slice(first) : rest.slice(first, suffix)
      }
    } else if (entry.includes('@')) {
      // Unscoped `name@version[_peer@ver...]`: same first-@ rule.
      const first = entry.indexOf('@') + 1
      const suffix = entry.indexOf('_', first)
      name = entry.slice(0, first - 1)
      version = suffix === -1 ? entry.slice(first) : entry.slice(first, suffix)
    }
    const nmDir = join(entryPath, 'node_modules')
    let packageDir = name === undefined ? undefined : join(nmDir, name)
    if (packageDir === undefined || !existsSync(join(packageDir, 'package.json'))) {
      packageDir = discoverTruncatedEntry(nmDir, entry, name)
      if (packageDir === undefined) continue
      name = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')).name
    }
    // The directory-name version is NOT authoritative. pnpm strips a trailing
    // `.0` from the version in the .pnpm dir name (2.2.0 -> 2.2, 1.0.0 -> 1.0),
    // and peer-pinned instances carry no inline version at all (the segment
    // after '@' is a peer hash, e.g. `@modelcontextprotocol+node@_52297d4…` ->
    // empty string). packTgz builds the expected archive name from this version
    // while npm pack names the archive from the manifest's `version` field, so a
    // directory version of 2.2 vs a manifest 2.2.0 makes packTgz expect
    // `...-2.2.tgz` while npm produces `...-2.2.0.tgz` and the produced-archive
    // check fails (@connectrpc/connect-web 2.2.0, @valibot/to-json-schema 1.0.0
    // both hit this). Always read the manifest's version — it is the source of
    // truth npm pack also uses for its archive name, and the dir check above
    // guarantees package.json exists here.
    version = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')).version
    const versions = index.get(name) ?? []
    versions.push({ version, dir: packageDir })
    index.set(name, versions)
  }
  return index
}

function resolveInStore(index, name, spec) {
  const versions = index.get(name)
  if (versions === undefined) return undefined
  if (versions.length === 1) return versions[0]
  // Multi-version stores are normal (different consumers pin different ranges).
  // Resolve by the spec this closure edge actually declares; exact-version specs
  // match directly, range specs prefer the highest satisfying version.
  const satisfying = versions.filter(v => spec !== undefined && satisfiesSpec(spec, v.version))
  if (satisfying.length > 0) return satisfying.sort((a, b) => a.version.localeCompare(b.version)).at(-1)
  const list = versions.map(v => v.version).join(', ')
  throw new Error(`no store version of ${name} satisfies ${spec ?? '(no spec)'} (have ${list}) — run pnpm install in the plugins repo`)
}

/** Minimal semver satisfaction for the shapes our manifests use: exact, ^range, ~range, and `||` alternations of those. */
function satisfiesSpec(spec, version) {
  if (spec === undefined) return false
  // Alternation (the dsh peer enumeration shape: "0.2.0-rc.1 || 0.2.1-rc.1 || …").
  // Each alternative must carry a full x.y.z; prerelease tails compare
  // literally within the exact alternative (0.2.2-rc.1 satisfies the
  // alternative "0.2.2-rc.1", never "0.2.2-rc.2" — exactness is the point).
  if (spec.includes('||')) {
    return spec.split('||').map(s => s.trim()).some(alt => satisfiesSpec(alt, version))
  }
  // Any-version and latest-star forms (a shipped package declaring
  // "@types/node": "*" — the store's installed version is the resolution).
  if (spec === '*' || spec === '' || spec === 'latest') return true
  if (spec === version) return true
  const caret = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(spec)
  if (caret !== null) {
    const [_, major, minor] = caret
    const v = /^(\d+)\.(\d+)\.(\d+)/.exec(version)
    if (v === null) return false
    return v[1] === major && (Number(major) > 0 || v[2] === minor) && cmp(version, spec) >= 0
  }
  const tilde = /^~(\d+\.\d+\.\d+)$/.exec(spec)
  if (tilde !== null) {
    const base = tilde[1]
    const v = /^(\d+\.\d+)\./.exec(version)
    return v !== null && v[1] === base.slice(0, base.lastIndexOf('.')) && cmp(version, spec) >= 0
  }
  return false
}

function cmp(a, b) {
  const pa = /^(\d+)\.(\d+)\.(\d+)/.exec(a), pb = /^(\d+)\.(\d+)\.(\d+)/.exec(b)
  if (pa === null || pb === null) return 0
  for (let i = 1; i <= 3; i++) {
    if (Number(pa[i]) !== Number(pb[i])) return Number(pa[i]) - Number(pb[i])
  }
  return 0
}

function readManifest(dir) {
  return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
}

// ---------- closure walk ----------
/** External closure reachable from the plugin tgz set, resolved against the store. */
function computeClosure(index, pluginManifests) {
  const direct = new Map()
  for (const manifest of pluginManifests) {
    for (const [name, spec] of Object.entries(manifest.dependencies ?? {})) {
      if (name.startsWith('@huaweidevtools/')) continue
      // @deepseek-ai/* deps (e.g. dsh-mcp-client declared as a plain dependency)
      // still resolve against the official install tree — record them as peers
      // so the profile manifest never ships a competing version (plan §2.2).
      // SHIPPED_DOMAIN_PACKAGES are the exception: the official tree does not
      // carry them, so they take the closure lane instead (see the set's doc).
      if (PEER_DOMAIN.test(name) && !isShippedDomainPackage(name)) continue
      direct.set(name, spec)
    }
  }
  /** Pending edges: [childName, specTheParentDeclared]. */
  const queue = [...direct].map(([name, spec]) => [name, spec])
  const closure = new Map()
  const peers = new Map()
  const trimmed = []
  const keepPlatforms = PLATFORM_FOR_TARGET[TARGET] ?? PLATFORM_FOR_TARGET['linux-x64']
  /**
   * @deepseek-ai/* packages encountered anywhere in the walk. They are never
   * shipped: the profile resolves them against the official installation tree
   * so plugin and Host always share one version (plan §2.2 dual-version law).
   */
  const peerDomainNames = new Set()
  for (const manifest of pluginManifests) {
    for (const name of Object.keys(manifest.dependencies ?? {})) {
      if (PEER_DOMAIN.test(name) && !isShippedDomainPackage(name)) peerDomainNames.add(name)
    }
  }
  // Host-half import sweep (found live on the 0.0.23 line): a plugin's
  // compiled lib may import @deepseek-ai/* packages it never declares —
  // llm imports schemastery with no declaration at all, share imports
  // dsh-session/dsh-session-persistence that sit only in devDependencies
  // (compile-time typing), and 0.0.22's tsdown externalization turned the
  // previously-bundled schemastery into a bare import. Declarations are
  // how pnpm resolves; the import surface is what the RUNTIME resolves
  // against — trust the bytes, not the manifest. Scan each tgz's compiled
  // lib for domain imports and add them to the peer set (official-tree
  // source): materializeOfficialTree then copies them and linkManifestPeers
  // links them into the profile, exactly like a declared peer.
  // Page-half modules (lib/client.js) are EXCLUDED: they run in the
  // browser under ModuleLoader, whose require() is served by the web module
  // registry, never by the profile's node_modules — dsh-client-ui-primitives
  // (imported by share/client-credentials client halves, absent from the
  // official tree) resolves there and must NOT become a peer.
  for (const plugin of pluginEntries) {
    const libFiles = execSync('tar', ['-tzf', join(OUT_DIR, plugin.file)], { maxBuffer: 32 << 20 })
      .toString().split('\n')
      .filter(f => /^package\/lib\/[^/]+\.js$/.test(f) && !f.endsWith('client.js'))
    for (const lib of libFiles) {
      const src = execSync('tar', ['-xzf', join(OUT_DIR, plugin.file), '-O', lib], { maxBuffer: 32 << 20 }).toString()
      for (const m of src.matchAll(/(?:from|require\()\s*["'](@deepseek-ai\/[a-z-]+)["']/g)) {
        const name = m[1]
        if (isShippedDomainPackage(name)) continue
        peerDomainNames.add(name)
      }
    }
  }
  while (queue.length > 0) {
    const [name, spec] = queue.pop()
    if (closure.has(name) || peers.has(name)) continue
    if (PEER_DOMAIN.test(name) && !isShippedDomainPackage(name)) { peerDomainNames.add(name); continue }
    const platformMatch = PLATFORM_PACKAGES.exec(name)
    if (platformMatch !== null && !keepPlatforms.includes(platformMatch[1])) {
      trimmed.push(name)
      continue
    }
    const resolved = resolveInStore(index, name, spec)
    if (resolved === undefined) {
      throw new Error(`closure package not in store: ${name} — run pnpm install in the plugins repo`)
    }
    const manifest = readManifest(resolved.dir)
    closure.set(name, { version: resolved.version, dir: resolved.dir, spec: direct.get(name) })
    for (const [child, childSpec] of Object.entries(manifest.dependencies ?? {})) {
      // @types/* children of a SHIPPED package are runtime-install
      // requirements like any other dependency (pnpm materializes them
      // during the offline install; the connector framework's kubernetes
      // client declares six). Only the distribution's own namespace is
      // skipped — those ship as the plugin tgzs themselves.
      if (child.startsWith('@huaweidevtools/')) continue
      if (PEER_DOMAIN.test(child) && !isShippedDomainPackage(child)) { peerDomainNames.add(child); continue }
      queue.push([child, childSpec])
    }
    for (const [child, childSpec] of Object.entries(manifest.optionalDependencies ?? {})) {
      if (child.startsWith('@huaweidevtools/')) continue
      if (PEER_DOMAIN.test(child) && !isShippedDomainPackage(child)) { peerDomainNames.add(child); continue }
      queue.push([child, childSpec])
    }
  }
  for (const name of peerDomainNames) peers.set(name, 'official-tree')
  // Peers declared by the plugins themselves stay peers even when the store has them.
  for (const manifest of pluginManifests) {
    for (const name of Object.keys(manifest.peerDependencies ?? {})) {
      if (!closure.has(name)) peers.set(name, 'plugin-declared-peer')
    }
  }
  return { closure, peers, trimmed, directSpecs: direct }
}

// ---------- npm cli resolution ----------
/**
 * Locate the npm-cli.js entry point so we can call `npm pack` via `node npm-cli.js`
 * instead of `npm.cmd` — this avoids Windows CreateProcess not resolving .cmd
 * extensions AND cmd.exe quote/escaping issues with paths containing spaces.
 */
function findNpmCliJs() {
  // npm ships inside the Node.js install's node_modules/npm/bin/npm-cli.js
  const nodeDir = dirname(process.execPath)
  const candidates = [
    join(nodeDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    join(nodeDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'), // Linux/macOS global
  ]
  for (const p of candidates) {
    if (existsSync(p)) return p
  }
  throw new Error(`npm-cli.js not found near ${nodeDir} — install npm or add it to PATH`)
}
const NPM_CLI_JS = findNpmCliJs()

// ---------- tgz packing ----------
/**
 * Pack one store package as a tgz.
 *
 * Copy-then-pack: `npm pack --ignore-scripts` on a temp copy of the package.
 * Both steps are load-bearing, verified against the real store:
 * - `--ignore-scripts`: prepack hooks (eventsource's `npm run build`) must not
 *   run — we ship the installed artifact as-is, and the build machine lacks
 *   their toolchains.
 * - temp copy: npm 11.16 hits an internal "Exit handler never called" failure
 *   packing zod inside deep .pnpm store paths; the same package packs cleanly
 *   from a normal directory. pnpm pack avoids that bug but always runs
 *   lifecycle scripts, so the temp-copy + npm route is the one that satisfies
 *   both constraints.
 */
function packTgz(dir, name, version, outDir) {
  const file = `${name.replace('/', '-')}-${version}.tgz`
  const destination = join(outDir, file)
  if (existsSync(destination)) return file
  const staging = mkdtempSync(join(tmpdir(), 'aishell-pack-'))
  try {
    const pkgDir = join(staging, 'pkg')
    cpSync(dir, pkgDir, { recursive: true })
    // Strip lifecycle scripts that npm pack runs even with --ignore-scripts
    // (prepack on eventsource calls `npm run build` which fails without the
    // toolchain). We ship the installed artifact as-is.
    const pkgJsonPath = join(pkgDir, 'package.json')
    const pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8'))
    let stripped = false
    for (const hook of ['prepack', 'postpack', 'prepare', 'prepublish', 'postpublish', 'prepublishOnly']) {
      if (pkgJson.scripts?.[hook] !== undefined) {
        delete pkgJson.scripts[hook]
        stripped = true
      }
    }
    if (stripped) writeFileSync(pkgJsonPath, JSON.stringify(pkgJson, undefined, 2))
    // Call npm via node npm-cli.js directly — no cmd.exe, no .cmd resolution issues.
    const r = spawnSync(process.execPath, [NPM_CLI_JS, 'pack', '--ignore-scripts', '--pack-destination', resolve(outDir)],
      { cwd: pkgDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    if (r.status !== 0) {
      throw new Error(`npm pack failed for ${name} (exit ${r.status}):\n${r.stderr ?? '(no stderr)'}`)
    }
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
  // npm names scoped-package archives with the scope kept but '@' and '/'
  // stripped (@modelcontextprotocol/client -> modelcontextprotocol-client-2.0.0.tgz);
  // rename to our own predictable name, then record BOTH names as seen.
  const unscoped = `${name.replace(/^@/, '').replace(/\//g, '-')}-${version}.tgz`
  const produced = existsSync(join(outDir, file)) ? file
    : existsSync(join(outDir, unscoped)) ? unscoped : undefined
  if (produced === undefined) throw new Error(`npm pack produced no archive for ${name} (expected ${file})`)
  if (produced !== file) {
    cpSync(join(outDir, produced), destination)
    rmSync(join(outDir, produced))
  }
  return file
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

// ---------- main ----------
const inFiles = readdirSync(IN_DIR).filter(f => f.endsWith('.tgz'))
if (inFiles.length === 0) throw new Error(`no tgz in ${IN_DIR} — see builder/payload/in/PAYLOAD-IN.md`)
mkdirSync(OUT_DIR, { recursive: true })
// Clean slate: OUT_DIR is this script's exclusive output, and the builder's
// post-build copies it wholesale into the artifact — a superseded-version tgz
// left over from an earlier pin rides along as dead weight (shipped exactly
// that way in the first alpha.11 cut: 7 stale 0.0.2 tgz under a manifest that
// only names 0.0.3, functional but unverified drift). The preinstall module
// travels in here too and is copied back below, so wiping is safe — everything
// the dir needs is re-derived from IN_DIR and the store.
for (const stale of readdirSync(OUT_DIR)) rmSync(join(OUT_DIR, stale), { recursive: true, force: true })

const index = buildStoreIndex(REPO)
const pluginEntries = []
const pluginManifests = []
for (const file of inFiles) {
  // Copy the plugin tgz as-is: the plugins repo owns their production.
  cpSync(join(IN_DIR, file), join(OUT_DIR, file))
  const manifest = JSON.parse(execSync('tar', ['-xOf', join(IN_DIR, file), 'package/package.json'], { maxBuffer: 32 << 20 }))
  pluginManifests.push(manifest)
  pluginEntries.push({
    name: manifest.name, version: manifest.version, file,
    sha256: sha256(join(OUT_DIR, file)),
  })
}

const { closure, peers, trimmed, directSpecs } = computeClosure(index, pluginManifests)
const closureEntries = []
const tgzFiles = new Map()
for (const entry of pluginEntries) tgzFiles.set(entry.name, entry.file)
for (const [name, info] of [...closure].sort(([a], [b]) => a.localeCompare(b))) {
  const file = packTgz(info.dir, name, info.version, OUT_DIR)
  tgzFiles.set(name, file)
  closureEntries.push({ name, version: info.version, file, sha256: sha256(join(OUT_DIR, file)) })
}

/**
 * Offline pinning (plan §2.2): pnpm 11.7 --offline resolves nothing from the
 * registry, so EVERY registry spec reachable in the shipped tree — including
 * plugin-to-plugin ranges and the closure's internal ranges — must be pinned
 * to a payload tgz via workspace overrides. @deepseek-ai/* specs stay
 * unpinned: the profile's install anchor resolves them against the official
 * tree (the peer law), and unsatisfied peers do not block --offline.
 * SHIPPED_DOMAIN_PACKAGES excepted: their file: override is the ONLY thing
 * that makes them resolvable offline (no official-tree copy exists).
 */
const overrides = {}
for (const [name, file] of tgzFiles) {
  const manifest = JSON.parse(execSync('tar', ['-xOf', join(OUT_DIR, file), 'package/package.json'], { maxBuffer: 32 << 20 }))
  for (const section of ['dependencies', 'optionalDependencies']) {
    for (const [child, spec] of Object.entries(manifest[section] ?? {})) {
      if (PEER_DOMAIN.test(child) && !isShippedDomainPackage(child)) continue
      if (spec.startsWith('file:') || spec.startsWith('workspace:') || spec.startsWith('link:')) continue
      const target = tgzFiles.get(child)
      if (target === undefined) {
        // Exact-version platform subpackages trimmed for this target are the
        // only expected unshipped children; anything else is a closure gap.
        if (trimmed.includes(child)) continue
        throw new Error(`range dep ${child}@${spec} (from ${name}) is neither in the payload nor a peer — offline install would fail`)
      }
      overrides[child] = `file:./aishell-payload/${target}`
    }
  }
}

const manifest = {
  format: 1,
  target: TARGET,
  generatedAt: new Date().toISOString(),
  plugins: pluginEntries,
  closure: closureEntries,
  peers: [...peers.keys()].sort().map(name => ({ name, source: peers.get(name) })),
  trimmedPlatforms: trimmed.sort(),
  overrides,
}
// The runtime preinstaller ships beside the manifest: the D5 seam in
// project-manager.ts imports it from this directory.
cpSync(join(HERE, '..', 'preinstall', 'aishell-preinstall.mjs'), join(OUT_DIR, 'aishell-preinstall.mjs'))
const digestInput = JSON.stringify({ ...manifest, digest: undefined })
manifest.digest = createHash('sha256').update(digestInput).digest('hex')
writeFileSync(join(OUT_DIR, 'aishell-payload-manifest.json'), `${JSON.stringify(manifest, undefined, 2)}\n`)

console.error(`payload: ${pluginEntries.length} plugins + ${closureEntries.length} closure packages (${TARGET})`)
console.error(`peers (official-tree): ${[...peers.keys()].sort().join(', ') || 'none'}`)
console.error(`trimmed platforms: ${trimmed.sort().join(', ') || 'none'}`)
console.error(`digest: ${manifest.digest}`)
console.error(`out: ${OUT_DIR}`)
