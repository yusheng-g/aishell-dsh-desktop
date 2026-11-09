#!/usr/bin/env node
/**
 * Unit tests for the devDependencies manifest layout (market-proof product
 * plugins, 2026-11-09).
 *
 * Run: node builder/preinstall/test-devdeps-layout.mjs
 * Self-asserting: prints one line per case, exits non-zero on any failure.
 *
 * The law under test: the pinned payload rows land in the profile manifest's
 * `devDependencies`, not `dependencies` — the dshmarket community plugin's
 * Installed tab reads only `dependencies`, so rows outside it are invisible
 * to that surface and its toggle/uninstall routes refuse the names by their
 * own code. pnpm keeps devDependencies in the install graph, so the packages
 * still install offline. specDrift reads the new location as authoritative,
 * counts an old-layout row in `dependencies` as drift (one-time migration on
 * the first launch), and leaves every non-aishell row alone.
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeProfileManifest, specDrift, payloadSpec } from './aishell-preinstall.mjs'

const AGGREGATE = '@huaweidevtools/aishell-dsh-base'
const BRAND = '@huaweidevtools/aishell-dsh-brand'
const PEERS = { '@deepseek-ai/dsh-llm': '*' }

let failures = 0

function check(name, condition, evidence) {
  if (condition) {
    console.log(`PASS ${name}`)
  } else {
    failures += 1
    console.error(`FAIL ${name}${evidence === undefined ? '' : `\n  ${evidence}`}`)
  }
}

/** Fresh profile dir with an optional pre-existing package.json object. */
function run(name, existingPkg, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'devdeps-layout-test-'))
  const profileDir = join(dir, 'desktop')
  const manifestPath = join(profileDir, 'package.json')
  try {
    mkdirSync(profileDir, { recursive: true })
    if (existingPkg !== undefined) writeFileSync(manifestPath, `${JSON.stringify(existingPkg, undefined, 2)}\n`)
    const pluginDeps = {
      [AGGREGATE]: payloadSpec('aishell-dsh-base-0.0.4.tgz'),
      [BRAND]: payloadSpec('aishell-dsh-brand-0.0.4.tgz'),
    }
    fn(profileDir, manifestPath, pluginDeps)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const PAYLOAD_MANIFEST = { plugins: [
  { name: AGGREGATE, file: 'aishell-dsh-base-0.0.4.tgz' },
  { name: BRAND, file: 'aishell-dsh-brand-0.0.4.tgz' },
] }

// 1. Fresh profile: aishell rows land in devDependencies, dependencies stays
//    empty, JSON shape intact (2-space indent, trailing newline).
run('fresh devdeps write', undefined, (profileDir, manifestPath, pluginDeps) => {
  writeProfileManifest(profileDir, pluginDeps, PEERS, { plugins: [] })
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'))
  check('fresh: aggregate row in devDependencies',
    pkg.devDependencies?.[AGGREGATE] === pluginDeps[AGGREGATE], JSON.stringify(pkg.devDependencies))
  check('fresh: brand row in devDependencies',
    pkg.devDependencies?.[BRAND] === pluginDeps[BRAND], JSON.stringify(pkg.devDependencies))
  check('fresh: dependencies carries no aishell rows',
    Object.keys(pkg.dependencies ?? {}).filter(n => n.startsWith('@huaweidevtools/')).length === 0,
    JSON.stringify(pkg.dependencies))
  const raw = readFileSync(manifestPath, 'utf8')
  check('fresh: manifest shape unchanged (2-space indent + trailing newline)',
    raw.endsWith('}\n') && raw.includes('\n  "devDependencies"'), raw.slice(-40))
  check('fresh: peerDependencies written as before',
    pkg.peerDependencies?.['@deepseek-ai/dsh-llm'] === '*', JSON.stringify(pkg.peerDependencies))
})

// 2. Old-layout migration: a 0.0.3-style manifest with aishell rows in
//    dependencies gets them stripped from there and re-declared under
//    devDependencies; the user's own dependency row survives untouched.
run('old-layout migration', {
  name: 'dsh-profile-desktop',
  private: true,
  dependencies: {
    [AGGREGATE]: payloadSpec('aishell-dsh-base-0.0.3.tgz'),
    dshmarket: '^1.73.15',
  },
  dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', AGGREGATE] } },
}, (profileDir, manifestPath, pluginDeps) => {
  writeProfileManifest(profileDir, pluginDeps, PEERS, { plugins: [] })
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'))
  check('migration: aishell row stripped from dependencies',
    pkg.dependencies?.[AGGREGATE] === undefined, JSON.stringify(pkg.dependencies))
  check('migration: user row (dshmarket) kept in dependencies',
    pkg.dependencies?.dshmarket === '^1.73.15', JSON.stringify(pkg.dependencies))
  check('migration: aishell rows now in devDependencies with the current payload spec',
    pkg.devDependencies?.[AGGREGATE] === pluginDeps[AGGREGATE], JSON.stringify(pkg.devDependencies))
  check('migration: bundle list still carries the aggregate',
    pkg.dsh?.profile?.bundles?.includes(AGGREGATE) === true, JSON.stringify(pkg.dsh?.profile?.bundles))
})

// 3. Non-aishell rows in both fields survive untouched (a user devDep is not
//    ours to manage) and replace-not-merge holds for drifted aishell rows in
//    devDependencies (an old payload tgz spec must not survive next to the
//    new one).
run('foreign rows + drifted devdeps', {
  name: 'dsh-profile-desktop',
  private: true,
  dependencies: { dshmarket: '^1.73.15' },
  devDependencies: { 'user-dev-tool': '^2.0.0', [AGGREGATE]: payloadSpec('aishell-dsh-base-0.0.3.tgz') },
}, (profileDir, manifestPath, pluginDeps) => {
  writeProfileManifest(profileDir, pluginDeps, PEERS, { plugins: [] })
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'))
  check('foreign: user dependency row untouched',
    pkg.dependencies?.dshmarket === '^1.73.15', JSON.stringify(pkg.dependencies))
  check('foreign: user devDependency row untouched',
    pkg.devDependencies?.['user-dev-tool'] === '^2.0.0', JSON.stringify(pkg.devDependencies))
  check('foreign: drifted aishell devDep replaced with the current payload spec',
    pkg.devDependencies?.[AGGREGATE] === pluginDeps[AGGREGATE], JSON.stringify(pkg.devDependencies))
})

// 4. Idempotence: a second write over the first output is byte-identical.
{
  const dir = mkdtempSync(join(tmpdir(), 'devdeps-layout-test-'))
  const profileDir = join(dir, 'desktop')
  const manifestPath = join(profileDir, 'package.json')
  const pluginDeps = {
    [AGGREGATE]: payloadSpec('aishell-dsh-base-0.0.4.tgz'),
    [BRAND]: payloadSpec('aishell-dsh-brand-0.0.4.tgz'),
  }
  try {
    mkdirSync(profileDir, { recursive: true })
    writeFileSync(manifestPath, `${JSON.stringify({ name: 'dsh-profile-desktop', private: true, dependencies: {} }, undefined, 2)}\n`)
    writeProfileManifest(profileDir, pluginDeps, PEERS, { plugins: [] })
    const first = readFileSync(manifestPath, 'utf8')
    writeProfileManifest(profileDir, pluginDeps, PEERS, { plugins: [] })
    const second = readFileSync(manifestPath, 'utf8')
    check('idempotent: second write is byte-identical', first === second)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// 5. Bundle list: SELECTED_BUNDLE appended once, official bundles kept, prior
//    aishell entries not duplicated (unchanged behavior — pinned here so the
//    layout change cannot quietly alter it).
run('bundle list unchanged', {
  name: 'dsh-profile-desktop',
  private: true,
  dependencies: {},
  dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', AGGREGATE] } },
}, (profileDir, manifestPath, pluginDeps) => {
  writeProfileManifest(profileDir, pluginDeps, PEERS, { plugins: [] })
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const bundles = pkg.dsh?.profile?.bundles ?? []
  check('bundles: official bundle kept', bundles.includes('@deepseek-ai/dsh-base'), JSON.stringify(bundles))
  check('bundles: aggregate listed exactly once',
    bundles.filter(b => b === AGGREGATE).length === 1, JSON.stringify(bundles))
})

// 6. Retired-directory sweep still runs (the write path's disk cleanup): a
//    package directory left by a retired plugin hint is removed when the
//    payload no longer declares it.
{
  const dir = mkdtempSync(join(tmpdir(), 'devdeps-layout-test-'))
  const profileDir = join(dir, 'desktop')
  const retired = join(profileDir, 'node_modules', '@huaweidevtools', 'aishell-dsh-tokenhub')
  try {
    mkdirSync(retired, { recursive: true })
    writeFileSync(join(retired, 'package.json'), '{}\n')
    writeProfileManifest(profileDir, {
      [AGGREGATE]: payloadSpec('aishell-dsh-base-0.0.4.tgz'),
    }, {}, { plugins: [] })
    check('retired sweep: undeclared retired package directory removed', !existsSync(retired))
    // The sweep keeps every directory the payload set still declares — create
    // the declared one by hand (the write path itself never installs; pnpm
    // does) and assert it survives.
    const kept = join(profileDir, 'node_modules', '@huaweidevtools', 'aishell-dsh-base')
    mkdirSync(kept, { recursive: true })
    writeProfileManifest(profileDir, {
      [AGGREGATE]: payloadSpec('aishell-dsh-base-0.0.4.tgz'),
    }, {}, { plugins: [] })
    check('retired sweep: declared scope directory kept', existsSync(kept))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// 7. specDrift: the four verdicts the health check must produce. The
//    declared specs are derived from the SAME plugin manifest the check
//    reads (never hand-written twins — a hand-written fixture with a
//    different filename silently flips the verdict).
{
  // The expectation derives from the SAME helper the production write and
  // check paths call (payloadSpec) — never a hand-written literal twin.
  const declared = payloadSpec
  const [baseFile, brandFile] = PAYLOAD_MANIFEST.plugins.map(p => p.file)
  const match = {
    dependencies: { dshmarket: '^1.73.15' },
    devDependencies: { [AGGREGATE]: declared(baseFile), [BRAND]: declared(brandFile) },
  }
  check('drift: exact match in devDependencies → no drift',
    specDrift(match, PAYLOAD_MANIFEST).length === 0,
    JSON.stringify(specDrift(match, PAYLOAD_MANIFEST)))

  const wrongSpec = {
    dependencies: {},
    devDependencies: { [AGGREGATE]: '^0.0.1', [BRAND]: declared(brandFile) },
  }
  check('drift: registry range in devDependencies → drift',
    JSON.stringify(specDrift(wrongSpec, PAYLOAD_MANIFEST)) === JSON.stringify([AGGREGATE]),
    JSON.stringify(specDrift(wrongSpec, PAYLOAD_MANIFEST)))

  const absent = { dependencies: { dshmarket: '^1.73.15' }, devDependencies: {} }
  check('drift: rows absent everywhere → drift (full set rewrite)',
    JSON.stringify(specDrift(absent, PAYLOAD_MANIFEST)) === JSON.stringify([AGGREGATE, BRAND]),
    JSON.stringify(specDrift(absent, PAYLOAD_MANIFEST)))

  const oldLayout = {
    dependencies: { [AGGREGATE]: declared(baseFile), [BRAND]: declared(brandFile) },
    devDependencies: {},
  }
  check('drift: 0.0.3-style rows in dependencies → drift (migration trigger)',
    JSON.stringify(specDrift(oldLayout, PAYLOAD_MANIFEST)) === JSON.stringify([AGGREGATE, BRAND]),
    JSON.stringify(specDrift(oldLayout, PAYLOAD_MANIFEST)))

  const bothLocations = {
    dependencies: { [AGGREGATE]: declared(baseFile) },
    devDependencies: { [AGGREGATE]: declared(baseFile), [BRAND]: declared(brandFile) },
  }
  check('drift: row present in BOTH fields → drift (stray old row must go)',
    JSON.stringify(specDrift(bothLocations, PAYLOAD_MANIFEST)) === JSON.stringify([AGGREGATE]),
    JSON.stringify(specDrift(bothLocations, PAYLOAD_MANIFEST)))
}

if (failures > 0) {
  console.error(`\n${failures} failure(s)`)
  process.exit(1)
}
console.log('\nall devdeps-layout tests passed')
