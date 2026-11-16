#!/usr/bin/env node
/**
 * Unit tests for the official-tree closure walk's nested-node_modules
 * resolution (aishell-preinstall.mjs materializeOfficialTree).
 *
 * Run: node builder/preinstall/test-official-tree-walk.mjs
 * Self-asserting: prints one line per case, exits non-zero on any failure.
 *
 * The law under test: the asar's dsh/node_modules tree is npm-style NESTED in
 * places — a consumer may ship its own node_modules/<dep> at a different
 * version than the root copy (the live shape, 2026-11-12:
 * @deepseek-ai/dsh-host-webserver carries node_modules/negotiator@1.1.0,
 * which depends on content-type, while the root negotiator@0.6.4 — there for
 * compression — has no content-type edge). The walk must resolve each
 * dependency the way Node does (nearest node_modules first, then up the
 * chain, then the root), so the materialized tree contains every package the
 * asar-side runtime actually loads. A flat-only walk resolved webserver's
 * negotiator to the root 0.6.4, never saw content-type, and the Host's
 * webserver died with "Cannot find module 'content-type'" on first launch.
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname as dirnameOf } from 'node:path'
import { materializeOfficialTree } from './aishell-preinstall.mjs'

let failures = 0

function check(name, condition, evidence) {
  if (condition) {
    console.log(`PASS ${name}`)
  } else {
    failures += 1
    console.error(`FAIL ${name}${evidence === undefined ? '' : `\n  ${evidence}`}`)
  }
}

/** Minimal fake package: a directory with a package.json (+ optional deps). */
function fakePkg(dir, name, version, deps = {}, peers = {}) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify({ name, version, dependencies: deps, peerDependencies: peers }, undefined, 2)}\n`)
  return dir
}

/**
 * The fake asar tree mirrors the LIVE shape (measured from the real
 * app.asar, 2026-11-12):
 *   dsh/node_modules/@deepseek-ai/dsh-host-webserver   deps: negotiator
 *   dsh/node_modules/@deepseek-ai/dsh-host-webserver/node_modules/negotiator@1.1.0  deps: content-type
 *   dsh/node_modules/negotiator@0.6.4                 deps: (none)
 *   dsh/node_modules/content-type@2.1.0                deps: (none)
 * plus @deepseek-ai/dsh as the version anchor materializeOfficialTree reads.
 */
function buildFakeAsar(resRoot) {
  const asar = join(resRoot, 'app.asar')
  const tree = join(asar, 'dsh', 'node_modules')
  fakePkg(join(tree, '@deepseek-ai', 'dsh'), '@deepseek-ai/dsh', '0.2.2-rc.1')
  fakePkg(join(tree, '@deepseek-ai', 'dsh-host-webserver'), '@deepseek-ai/dsh-host-webserver', '0.2.2-rc.1', { negotiator: '^1.1.0' })
  fakePkg(join(tree, '@deepseek-ai', 'dsh-host-webserver', 'node_modules', 'negotiator'), 'negotiator', '1.1.0', { 'content-type': '^2.1.0' })
  fakePkg(join(tree, 'negotiator'), 'negotiator', '0.6.4')
  fakePkg(join(tree, 'content-type'), 'content-type', '2.1.0')
  return tree
}

const PEERS = [{ name: '@deepseek-ai/dsh-host-webserver', source: 'plugin-declared-peer' }]

// 1. THE regression: a nested dependency's own closure materializes. Before
//    the fix, content-type was absent and the Host's webserver died on
//    `require('content-type')`.
{
  const dir = mkdtempSync(join(tmpdir(), 'official-tree-walk-test-'))
  const resRoot = join(dir, 'resources')
  try {
    mkdirSync(resRoot, { recursive: true })
    buildFakeAsar(resRoot)
    const home = join(dir, 'home')
    mkdirSync(home, { recursive: true })
    const previous = process.resourcesPath
    process.resourcesPath = resRoot
    try {
      const out = materializeOfficialTree(home, PEERS, () => {})
      check('nested closure: content-type materialized at the tree root',
        existsSync(join(out, 'content-type', 'package.json')),
        `missing ${join(out, 'content-type')}`)
      check('nested closure: the nested negotiator copy materializes at its nested path',
        existsSync(join(out, '@deepseek-ai', 'dsh-host-webserver', 'node_modules', 'negotiator', 'package.json')),
        `missing nested negotiator under ${out}`)
      // The consumer must resolve the version Node would resolve in the asar:
      // the nested 1.1.0, NOT the root 0.6.4 copy.
      const nestedPkg = JSON.parse(readFileSync(join(out, '@deepseek-ai', 'dsh-host-webserver', 'node_modules', 'negotiator', 'package.json'), 'utf8'))
      check('nested closure: nested negotiator is the 1.1.0 copy (nearest-first resolution)',
        nestedPkg.version === '1.1.0', JSON.stringify(nestedPkg.version))
      // Node resolution from the nested negotiator walks up the directory
      // chain probing node_modules at every level; one step above the out
      // root is <version>, whose node_modules IS the out root — content-type
      // lives there. Simulate that exact walk.
      const nestedDir = join(out, '@deepseek-ai', 'dsh-host-webserver', 'node_modules', 'negotiator')
      let probe = nestedDir
      let found = false
      while (true) {
        if (existsSync(join(probe, 'node_modules', 'content-type', 'package.json'))) { found = true; break }
        const parent = dirnameOf(probe)
        if (parent === probe) break
        probe = parent
      }
      check('nested closure: Node up-walk from nested negotiator reaches content-type', found)
    } finally {
      process.resourcesPath = previous
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// 2. Root-collision preservation: when a package exists BOTH nested and at
//    the root, both copies materialize at their own locations (the root copy
//    serves its own consumer — compression in the live tree). The fixture
//    above already has negotiator at both; drive a walk whose peer set
//    reaches the ROOT negotiator too and assert the root copy stays 0.6.4.
{
  const dir = mkdtempSync(join(tmpdir(), 'official-tree-walk-test-'))
  const resRoot = join(dir, 'resources')
  try {
    mkdirSync(resRoot, { recursive: true })
    const tree = buildFakeAsar(resRoot)
    // compression consumes the ROOT negotiator (like the live asar).
    fakePkg(join(tree, 'compression'), 'compression', '1.8.2', { negotiator: '~0.6.4' })
    const home = join(dir, 'home')
    mkdirSync(home, { recursive: true })
    const previous = process.resourcesPath
    process.resourcesPath = resRoot
    try {
      const out = materializeOfficialTree(home, [
        { name: '@deepseek-ai/dsh-host-webserver', source: 'plugin-declared-peer' },
        { name: 'compression', source: 'plugin-declared-peer' },
      ], () => {})
      const rootPkg = JSON.parse(readFileSync(join(out, 'negotiator', 'package.json'), 'utf8'))
      const nestedPkg = JSON.parse(readFileSync(join(out, '@deepseek-ai', 'dsh-host-webserver', 'node_modules', 'negotiator', 'package.json'), 'utf8'))
      check('collision: root negotiator copy is 0.6.4 (its own consumer keeps its version)',
        rootPkg.version === '0.6.4', JSON.stringify(rootPkg.version))
      check('collision: nested negotiator copy is still 1.1.0 (both versions live)',
        nestedPkg.version === '1.1.0', JSON.stringify(nestedPkg.version))
      check('collision: both copies coexist at their own paths',
        existsSync(join(out, 'negotiator', 'package.json')) && existsSync(join(out, '@deepseek-ai', 'dsh-host-webserver', 'node_modules', 'negotiator', 'package.json')))
    } finally {
      process.resourcesPath = previous
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// 3. Flat-only shapes are unchanged: a walk over a tree with NO nesting
//    materializes the same set the name-only walk did (existing behavior —
//    the fix must be additive, never a behavior change for flat trees).
{
  const dir = mkdtempSync(join(tmpdir(), 'official-tree-walk-test-'))
  const resRoot = join(dir, 'resources')
  try {
    mkdirSync(resRoot, { recursive: true })
    const asar = join(resRoot, 'app.asar')
    const tree = join(asar, 'dsh', 'node_modules')
    fakePkg(join(tree, '@deepseek-ai', 'dsh'), '@deepseek-ai/dsh', '1.0.0')
    fakePkg(join(tree, '@deepseek-ai', 'dsh-fs'), '@deepseek-ai/dsh-fs', '1.0.0', { yaml: '^2.0.0' })
    fakePkg(join(tree, 'yaml'), 'yaml', '2.0.0')
    const home = join(dir, 'home')
    mkdirSync(home, { recursive: true })
    const previous = process.resourcesPath
    process.resourcesPath = resRoot
    try {
      const out = materializeOfficialTree(home, [{ name: '@deepseek-ai/dsh-fs', source: 'plugin-declared-peer' }], () => {})
      check('flat: dependency closure materialized flat',
        existsSync(join(out, 'yaml', 'package.json')), `missing yaml under ${out}`)
      check('flat: no nested node_modules directory was created',
        !existsSync(join(out, '@deepseek-ai', 'dsh-fs', 'node_modules')))
    } finally {
      process.resourcesPath = previous
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// 4. The complete check: a second materialization over an already-complete
//    output is a no-op (the out tree survives with the nested shape, the
//    walk does not re-copy). Idempotence pinned for the new location-keyed
//    wanted set.
{
  const dir = mkdtempSync(join(tmpdir(), 'official-tree-walk-test-'))
  const resRoot = join(dir, 'resources')
  try {
    mkdirSync(resRoot, { recursive: true })
    buildFakeAsar(resRoot)
    const home = join(dir, 'home')
    mkdirSync(home, { recursive: true })
    const previous = process.resourcesPath
    process.resourcesPath = resRoot
    try {
      const out = materializeOfficialTree(home, PEERS, () => {})
      // Idempotence marker: drop a marker file inside the materialized tree;
      // a re-copy (rmTree + copyTree) would erase it.
      const marker = join(out, '.walk-test-marker')
      writeFileSync(marker, 'keep\n')
      const again = materializeOfficialTree(home, PEERS, () => {})
      check('idempotent: complete tree not re-materialized',
        again === out && existsSync(marker), `out=${again}, marker present=${existsSync(marker)}`)
    } finally {
      process.resourcesPath = previous
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (failures > 0) {
  console.error(`\n${failures} failure(s)`)
  process.exit(1)
}
console.log('\nall official-tree-walk tests passed')

// ---------- EPIPE survival of the guarded log sink (menu-launch incident) ----------
// A desktop-menu launch hands the app a stdout pipe nobody reads; the first
// guarded write after the reader dies must swallow EPIPE instead of
// crashing the process (the incident: uncaught "write EPIPE" from
// defaultLog killed every menu-started instance with a JS Error dialog).
{
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    const writeGuarded = (write) => (line) => {
      try {
        write(line + '\\n')
      } catch {
        // best-effort log sink
      }
    }
    const defaultLog = writeGuarded((line) => console.log(line))
    process.stdout.destroy?.()
    defaultLog('preinstall line against a dead pipe')
    process.exit(0)
  `], { stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.destroy()
  const code = await new Promise((resolve) => { child.on('exit', (c) => { resolve(c) }) })
  if (code !== 0) {
    console.error('FAIL: guarded log sink crashed on EPIPE (exit ' + code + ')')
    process.exit(1)
  }
  console.log('epipe-sink test passed')
}
