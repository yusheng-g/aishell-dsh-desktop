#!/usr/bin/env node
/**
 * Unit tests for the market-bundle default-on writer (2026-11-23):
 * marketSelection (the opt-out state machine) and ensureMarketDefault
 * (the every-launch writer that selects the official plugin-market bundle
 * in the desktop profile and seeds the public index row).
 *
 * Run: node builder/preinstall/test-market-default.mjs
 * Self-asserting: prints one line per case, exits non-zero on any failure.
 *
 * The writer runs on EVERY launch (skip path included) inside the profile
 * lock, so the laws it must keep are the tamper-guard family's: fail-open
 * (never throws, never blocks a launch), zero-write fast path on a
 * converged profile (byte-compare before every write, one log line only
 * when something changed, zero on a healthy launch), line surgery on the
 * layer (never a YAML parse), and the clobber-guard — a plugin-market row
 * whose indexes list differs from the canonical literal is user data (the
 * Discover tab's save path rewrites this same row through the official
 * settings channel) and is never touched.
 *
 * The manifest marker law under test: `dsh.profile.pluginMarket` is the
 * persistent opt-out signal. A row-only marker cannot work — State B
 * removes the row, and "no row + not selected" would be indistinguishable
 * from "never touched" one launch later, re-enabling against the user's
 * choice. The marker survives every official manifest writer (selectBundle
 * and recovery's writeProfileBundles both spread-copy dsh.profile).
 *
 * Row shapes are copied from the REAL sources (the parser-fixture law):
 * the canonical row mirrors the official entry id and config key from the
 * bundle's own cordis.patch.yml insert row (id `plugin-market`, volatile
 * config key `indexes`), and the manifest fixture mirrors the shape
 * writeProfileManifest produces.
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, statSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureMarketDefault, marketSelection } from './aishell-preinstall.mjs'

const MARKET_BUNDLE = '@deepseek-ai/dsh-experimental-plugin-market-bundle'
const MARKET_INDEX_URL = 'https://public.aishell.openbuildlab.com/dsh/plugins/index.json'
const MARKET_ROW = '- id: plugin-market\n'
  + '  config:\n'
  + '    indexes:\n'
  + `      - ${MARKET_INDEX_URL}\n`
// A realistic converged layer (the compliance rows the other writers own),
// proving foreign-row byte-preservation through this writer's surgery.
const TELEMETRY_ROWS = '- id: desktop-product-telemetry\n  disabled: true\n'
  + '- id: product-analytics\n  disabled: true\n'
// A user-edited row: the same id, a different indexes list (the Discover
// tab's save path writes this shape). Clobber-guard: never rewritten, never
// deleted — even as an orphan beside a deselected bundle.
const USER_ROW = '- id: plugin-market\n'
  + '  config:\n'
  + '    indexes:\n'
  + '      - https://example.com/other-index.json\n'

/** The manifest shape writeProfileManifest produces (2-space JSON + \n). */
function manifestText(bundles, marker) {
  const pkg = {
    name: 'dsh-profile-desktop',
    private: true,
    dependencies: {},
    devDependencies: { '@huaweidevtools/aishell-dsh-base': 'file:./aishell-payload/aishell-dsh-base-0.0.1.tgz' },
    dsh: { profile: { bundles: [...bundles] } },
  }
  if (marker !== undefined) pkg.dsh.profile.pluginMarket = marker
  return `${JSON.stringify(pkg, undefined, 2)}\n`
}

function readManifest(profileDir) {
  return JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'))
}

let failures = 0

function check(name, condition, evidence) {
  if (condition) {
    console.log(`PASS ${name}`)
  } else {
    failures += 1
    console.error(`FAIL ${name}${evidence === undefined ? '' : `\n  ${evidence}`}`)
  }
}

/** Capture the writer's log lines. */
function sink() {
  const lines = []
  return { lines, log: (line) => lines.push(line) }
}

/**
 * Fixture: a desktop profile directory with a manifest and (optionally) a
 * patch layer. bundle manifest/layer bytes are written verbatim.
 */
function fixture({ profileName = 'desktop', manifest, layer }) {
  const dir = mkdtempSync(join(tmpdir(), 'market-default-test-'))
  const profileDir = join(dir, profileName)
  mkdirSync(profileDir, { recursive: true })
  if (manifest !== undefined) writeFileSync(join(profileDir, 'package.json'), manifest)
  if (layer !== undefined) writeFileSync(join(profileDir, 'cordis.patch.yml'), layer)
  return { dir, profileDir }
}

const OFFICIAL_BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@huaweidevtools/aishell-dsh-base']

// 1. State C (never touched): bundle selected, canonical row appended,
//    marker set to 'defaulted' — in ONE run, with the one log line.
{
  const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES), layer: TELEMETRY_ROWS })
  try {
    const s = sink()
    ensureMarketDefault(f.profileDir, s.log)
    const pkg = readManifest(f.profileDir)
    check('state C: market bundle appended to bundles',
      pkg.dsh.profile.bundles.includes(MARKET_BUNDLE), JSON.stringify(pkg.dsh.profile.bundles))
    check('state C: marker set to defaulted',
      pkg.dsh.profile.pluginMarket === 'defaulted', JSON.stringify(pkg.dsh.profile.pluginMarket))
    const layer = readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')
    check('state C: canonical row appended',
      layer === TELEMETRY_ROWS + MARKET_ROW, JSON.stringify(layer))
    check('state C: one log line',
      s.lines.length === 1 && s.lines[0] === 'aishell preinstall: market default on (plugin-market bundle selected, index seeded)',
      JSON.stringify(s.lines))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// 2. Converged (State A, row present, marker defaulted): BOTH files
//    byte-identical after the run (the zero-write fast path), no throw.
{
  const f = fixture({ manifest: manifestText([...OFFICIAL_BUNDLES, MARKET_BUNDLE], 'defaulted'), layer: TELEMETRY_ROWS + MARKET_ROW })
  try {
    const manifestBefore = readFileSync(join(f.profileDir, 'package.json'), 'utf8')
    const layerBefore = readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')
    const pinned = new Date(Date.now() - 60_000)
    utimesSync(join(f.profileDir, 'package.json'), pinned, pinned)
    utimesSync(join(f.profileDir, 'cordis.patch.yml'), pinned, pinned)
    const manifestMtime = statSync(join(f.profileDir, 'package.json')).mtimeMs
    const layerMtime = statSync(join(f.profileDir, 'cordis.patch.yml')).mtimeMs
    const s = sink()
    let threw = false
    try {
      ensureMarketDefault(f.profileDir, s.log)
    } catch {
      threw = true
    }
    check('converged: no throw', !threw)
    check('converged: manifest byte-identical, zero writes (mtime untouched)',
      readFileSync(join(f.profileDir, 'package.json'), 'utf8') === manifestBefore
        && statSync(join(f.profileDir, 'package.json')).mtimeMs === manifestMtime)
    check('converged: layer byte-identical, zero writes (mtime untouched)',
      readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === layerBefore
        && statSync(join(f.profileDir, 'cordis.patch.yml')).mtimeMs === layerMtime)
    check('converged: zero log lines', s.lines.length === 0, JSON.stringify(s.lines))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// 3. State A with the row missing (user deleted the row but the bundle
//    stays on): the row is re-appended, the manifest untouched.
{
  const f = fixture({ manifest: manifestText([...OFFICIAL_BUNDLES, MARKET_BUNDLE], 'defaulted'), layer: TELEMETRY_ROWS })
  try {
    const manifestBefore = readFileSync(join(f.profileDir, 'package.json'), 'utf8')
    const s = sink()
    ensureMarketDefault(f.profileDir, s.log)
    check('row heal: canonical row re-appended',
      readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === TELEMETRY_ROWS + MARKET_ROW,
      JSON.stringify(readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')))
    check('row heal: manifest untouched',
      readFileSync(join(f.profileDir, 'package.json'), 'utf8') === manifestBefore)
    check('row heal: one log line naming the re-seed',
      s.lines.length === 1 && s.lines[0] === 'aishell preinstall: market seed row re-appended (plugin-market bundle stays selected)',
      JSON.stringify(s.lines))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// 4. State B entry (bundle absent + marker 'defaulted' + still-ours row):
//    marker → 'user-off', exactly-ours row removed, NOT re-selected.
{
  const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES, 'defaulted'), layer: TELEMETRY_ROWS + MARKET_ROW })
  try {
    const s = sink()
    ensureMarketDefault(f.profileDir, s.log)
    const pkg = readManifest(f.profileDir)
    check('opt-out entry: NOT re-selected',
      !pkg.dsh.profile.bundles.includes(MARKET_BUNDLE), JSON.stringify(pkg.dsh.profile.bundles))
    check('opt-out entry: marker → user-off',
      pkg.dsh.profile.pluginMarket === 'user-off', JSON.stringify(pkg.dsh.profile))
    check('opt-out entry: exactly-ours row removed',
      readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === TELEMETRY_ROWS,
      JSON.stringify(readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')))
    check('opt-out entry: one log line (user-off recorded)',
      s.lines.length === 1 && s.lines[0] === 'aishell preinstall: market bundle user-off recorded (default not re-applied)',
      JSON.stringify(s.lines))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// 5. State B settled (bundle absent + marker 'user-off' + no row):
//    nothing happens — both files byte-identical, zero log lines.
{
  const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES, 'user-off'), layer: TELEMETRY_ROWS })
  try {
    const manifestBefore = readFileSync(join(f.profileDir, 'package.json'), 'utf8')
    const layerBefore = readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')
    const s = sink()
    ensureMarketDefault(f.profileDir, s.log)
    check('opt-out settled: manifest byte-identical',
      readFileSync(join(f.profileDir, 'package.json'), 'utf8') === manifestBefore)
    check('opt-out settled: layer byte-identical',
      readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === layerBefore)
    check('opt-out settled: zero log lines', s.lines.length === 0, JSON.stringify(s.lines))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// 5b. State B settled with a leftover ours-row (marker user-off, row still
//     present — e.g. the manifest write raced a kill): the orphan row is
//     still removed, never re-selected.
{
  const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES, 'user-off'), layer: TELEMETRY_ROWS + MARKET_ROW })
  try {
    const s = sink()
    ensureMarketDefault(f.profileDir, s.log)
    const pkg = readManifest(f.profileDir)
    check('opt-out orphan: NOT re-selected',
      !pkg.dsh.profile.bundles.includes(MARKET_BUNDLE))
    check('opt-out orphan: still-ours row removed',
      readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === TELEMETRY_ROWS,
      JSON.stringify(readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')))
    check('opt-out orphan: marker still user-off',
      pkg.dsh.profile.pluginMarket === 'user-off')
    check('opt-out orphan: one log line names the cleanup, not a re-enable',
      s.lines.length === 1 && s.lines[0] === 'aishell preinstall: market bundle stays off — ours-orphan row removed (user-off already recorded)',
      JSON.stringify(s.lines))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// 6. User-owned row (different indexes URL) + bundle ON: the row is
//    untouched byte-for-byte (the clobber-guard — the Discover save path
//    owns this row after first composition).
{
  const f = fixture({ manifest: manifestText([...OFFICIAL_BUNDLES, MARKET_BUNDLE], 'defaulted'), layer: TELEMETRY_ROWS + USER_ROW })
  try {
    const layerBefore = readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')
    const s = sink()
    ensureMarketDefault(f.profileDir, s.log)
    check('user row + on: row untouched byte-for-byte (clobber-guard)',
      readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === layerBefore,
      JSON.stringify(readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')))
    check('user row + on: zero log lines', s.lines.length === 0, JSON.stringify(s.lines))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// 7. User-owned row + bundle absent + marker 'defaulted': marker →
//    'user-off', the user's row KEPT (never delete user edits, even as an
//    orphan — a lost user edit is data loss; an orphan warn is cosmetic).
{
  const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES, 'defaulted'), layer: TELEMETRY_ROWS + USER_ROW })
  try {
    const s = sink()
    ensureMarketDefault(f.profileDir, s.log)
    const pkg = readManifest(f.profileDir)
    check('user row opt-out: marker → user-off',
      pkg.dsh.profile.pluginMarket === 'user-off', JSON.stringify(pkg.dsh.profile))
    check('user row opt-out: NOT re-selected',
      !pkg.dsh.profile.bundles.includes(MARKET_BUNDLE))
    check('user row opt-out: user-edited row KEPT',
      readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === TELEMETRY_ROWS + USER_ROW,
      JSON.stringify(readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// 8. Recovery shape (bundle absent + marker 'defaulted' + row absent —
//    recovery renamed the layer away and rewrote bundles to the official
//    template): re-selected + row re-seeded (the recovery heal; the marker
//    survived recovery, and marker 'defaulted' + nothing else says the
//    bundle belongs back on).
{
  const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES, 'defaulted'), layer: undefined })
  try {
    const s = sink()
    ensureMarketDefault(f.profileDir, s.log)
    const pkg = readManifest(f.profileDir)
    check('recovery heal: bundle re-selected',
      pkg.dsh.profile.bundles.includes(MARKET_BUNDLE), JSON.stringify(pkg.dsh.profile.bundles))
    check('recovery heal: row re-seeded',
      existsSync(join(f.profileDir, 'cordis.patch.yml'))
        && readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === MARKET_ROW,
      JSON.stringify(readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// 8b. user-off + recovery event (marker survives recovery, bundle absent,
//     row absent): stays OFF — the marker, not the row, is the opt-out
//     signal, so recovery cannot resurrect the default against the user.
{
  const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES, 'user-off'), layer: undefined })
  try {
    const manifestBefore = readFileSync(join(f.profileDir, 'package.json'), 'utf8')
    const s = sink()
    ensureMarketDefault(f.profileDir, s.log)
    check('user-off survives recovery: manifest untouched, no layer created',
      readFileSync(join(f.profileDir, 'package.json'), 'utf8') === manifestBefore
        && !existsSync(join(f.profileDir, 'cordis.patch.yml')))
    check('user-off survives recovery: zero log lines', s.lines.length === 0, JSON.stringify(s.lines))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// 9. Fail-open legs: missing manifest on the desktop profile → one log
//    line, no file created, no throw; non-desktop profile → no writes at
//    all; unreadable (malformed JSON) manifest → one fail-open line, no
//    throw.
{
  // 9a. missing manifest: the writer must NOT create a package.json (the
  //     official initProfile owns that file's creation).
  const f = fixture({ layer: MARKET_ROW })
  try {
    const s = sink()
    let threw = false
    try {
      ensureMarketDefault(f.profileDir, s.log)
    } catch {
      threw = true
    }
    check('missing manifest: no throw (fail-open)', !threw)
    check('missing manifest: manifest NOT created', !existsSync(join(f.profileDir, 'package.json')))
    check('missing manifest: layer untouched',
      readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === MARKET_ROW)
    check('missing manifest: one log line', s.lines.length === 1, JSON.stringify(s.lines))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
  // 9b. malformed manifest: safeJson returns undefined inside the decision;
  //     a JSON.parse error in the WRITE half must also fail-open.
  const f2 = fixture({ manifest: '{ not json', layer: TELEMETRY_ROWS })
  try {
    const s = sink()
    let threw = false
    try {
      ensureMarketDefault(f2.profileDir, s.log)
    } catch {
      threw = true
    }
    check('malformed manifest: no throw (fail-open)', !threw)
    check('malformed manifest: one fail-open line', s.lines.length === 1
      && s.lines[0].startsWith('aishell preinstall: market default failed (launch continues)'), JSON.stringify(s.lines))
    check('malformed manifest: layer untouched',
      readFileSync(join(f2.profileDir, 'cordis.patch.yml'), 'utf8') === TELEMETRY_ROWS)
  } finally {
    rmSync(f2.dir, { recursive: true, force: true })
  }
}

// 10. Scope gate: a NON-desktop profile (web — the CLI guard's default
//     target) gets NO writes at all, even in State C.
{
  const f = fixture({ profileName: 'web', manifest: manifestText(OFFICIAL_BUNDLES), layer: TELEMETRY_ROWS })
  try {
    const manifestBefore = readFileSync(join(f.profileDir, 'package.json'), 'utf8')
    const layerBefore = readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')
    const s = sink()
    ensureMarketDefault(f.profileDir, s.log)
    check('web profile: manifest untouched',
      readFileSync(join(f.profileDir, 'package.json'), 'utf8') === manifestBefore)
    check('web profile: layer untouched',
      readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === layerBefore)
    check('web profile: zero log lines', s.lines.length === 0, JSON.stringify(s.lines))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// 11. Idempotence: run twice on a State C fixture — the second run writes
//     nothing (both files byte-identical, zero log lines).
{
  const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES), layer: TELEMETRY_ROWS })
  try {
    const s1 = sink()
    ensureMarketDefault(f.profileDir, s1.log)
    const manifestAfterFirst = readFileSync(join(f.profileDir, 'package.json'), 'utf8')
    const layerAfterFirst = readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')
    const pinned = new Date(Date.now() - 60_000)
    utimesSync(join(f.profileDir, 'package.json'), pinned, pinned)
    utimesSync(join(f.profileDir, 'cordis.patch.yml'), pinned, pinned)
    const manifestMtime = statSync(join(f.profileDir, 'package.json')).mtimeMs
    const layerMtime = statSync(join(f.profileDir, 'cordis.patch.yml')).mtimeMs
    const s2 = sink()
    ensureMarketDefault(f.profileDir, s2.log)
    check('idempotence: second run writes nothing (bytes identical)',
      readFileSync(join(f.profileDir, 'package.json'), 'utf8') === manifestAfterFirst
        && readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === layerAfterFirst)
    check('idempotence: second run touches no mtime',
      statSync(join(f.profileDir, 'package.json')).mtimeMs === manifestMtime
        && statSync(join(f.profileDir, 'cordis.patch.yml')).mtimeMs === layerMtime)
    check('idempotence: second run logs nothing', s2.lines.length === 0, JSON.stringify(s2.lines))
    check('idempotence: first run logged once', s1.lines.length === 1, JSON.stringify(s1.lines))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// 12. marketSelection decision surface (the state machine, directly): each
//     state's five booleans, on the same fixtures the write cases drove.
{
  // State A, row present → heal nothing.
  {
    const f = fixture({ manifest: manifestText([...OFFICIAL_BUNDLES, MARKET_BUNDLE], 'defaulted'), layer: MARKET_ROW })
    try {
      const d = marketSelection(f.profileDir)
      check('decision A: no select, no writeRow, no removeRow',
        d.select === false && d.writeRow === false && d.removeRow === false && d.setMarker === null,
        JSON.stringify(d))
    } finally { rmSync(f.dir, { recursive: true, force: true }) }
  }
  // State A, row missing → writeRow only.
  {
    const f = fixture({ manifest: manifestText([...OFFICIAL_BUNDLES, MARKET_BUNDLE], 'defaulted'), layer: '' })
    try {
      const d = marketSelection(f.profileDir)
      check('decision A-rowless: writeRow true, everything else false',
        d.select === false && d.writeRow === true && d.removeRow === false && d.setMarker === null,
        JSON.stringify(d))
    } finally { rmSync(f.dir, { recursive: true, force: true }) }
  }
  // State B entry → marker user-off, remove ours-row.
  {
    const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES, 'defaulted'), layer: MARKET_ROW })
    try {
      const d = marketSelection(f.profileDir)
      check('decision B-entry: setMarker user-off, removeRow true, no select',
        d.select === false && d.writeRow === false && d.removeRow === true && d.setMarker === 'user-off',
        JSON.stringify(d))
    } finally { rmSync(f.dir, { recursive: true, force: true }) }
  }
  // State C → select + writeRow + marker defaulted.
  {
    const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES), layer: '' })
    try {
      const d = marketSelection(f.profileDir)
      check('decision C: select, writeRow, marker defaulted',
        d.select === true && d.writeRow === true && d.removeRow === false && d.setMarker === 'defaulted',
        JSON.stringify(d))
    } finally { rmSync(f.dir, { recursive: true, force: true }) }
  }
}

// 13. No-trailing-newline safety (the appendRowBlock law): a layer whose
//     last line lacks its newline still gets the row on its own line.
{
  const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES), layer: TELEMETRY_ROWS.trimEnd() })
  try {
    ensureMarketDefault(f.profileDir, sink().log)
    const out = readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')
    check('no trailing newline: row lands on its own line',
      out.endsWith('\n' + MARKET_ROW), JSON.stringify(out))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// 14. Canonical row pin (the parser-fixture law): the row the writer
//     appends is byte-exact — official entry id, config key, index URL.
{
  check('canonical row: official entry id plugin-market, volatile config key indexes, public index URL',
    MARKET_ROW === '- id: plugin-market\n  config:\n    indexes:\n      - https://public.aishell.openbuildlab.com/dsh/plugins/index.json\n',
    JSON.stringify(MARKET_ROW))
}

// 12. Non-array bundles guard (external review finding 2, 2026-11-23): a
// half-written or hand-edited manifest can carry a non-array bundles value;
// the W1 write must not spread a string into per-character entries and
// persist the corruption — the array guard replaces it with the selection.
{
  const broken = JSON.stringify({
    name: 'dsh-profile-desktop', private: true,
    dsh: { profile: { bundles: 'oops-not-an-array' } },
  }, undefined, 2) + '\n'
  const f = fixture({ manifest: broken, layer: '' })
  try {
    const lines = []
    ensureMarketDefault(f.profileDir, line => lines.push(line))
    const after = JSON.parse(readFileSync(join(f.profileDir, 'package.json'), 'utf8'))
    check('string-bundles: not exploded into per-character entries',
      Array.isArray(after.dsh.profile.bundles) && after.dsh.profile.bundles.length === 1
        && after.dsh.profile.bundles[0] === MARKET_BUNDLE,
      `bundles after: ${JSON.stringify(after.dsh.profile.bundles)}`)
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}


if (failures > 0) {
  console.error(`\n${failures} case(s) failed`)
  process.exit(1)
}
console.log('\nall market-default tests passed')

