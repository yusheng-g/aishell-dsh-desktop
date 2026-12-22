#!/usr/bin/env node
/**
 * Unit tests for the market-bundle retirement writer (2026-12-22): the
 * public plugin index domain (public.aishell.openbuildlab.com) went
 * offline, so the every-launch writer that had selected the
 * plugin-market bundle by default now converges every web-form profile
 * to the retired state — bundle deselected, our seed row removed, the
 * marker recorded as a versioned user-off so an older build's
 * default-on writer never re-selects the bundle on a downgrade.
 *
 * Run: node builder/preinstall/test-market-default.mjs
 * Self-asserting: prints one line per case, exits non-zero on any failure.
 *
 * Laws under test:
 *   - Deselection preserves every other bundle and every unrelated
 *     manifest key (line surgery on the JSON object, never a rebuild).
 *   - Our seed row (and only our exact seed row) is removed; foreign
 *     plugin-market rows — the official settings-persistence form, a
 *     user-configured row with a custom index — pass through
 *     byte-for-byte (the clobber-guard law the v2 writer held).
 *   - The versioned user-off marker means an older default-on writer
 *     (the 0.0.8-era v1 that ignored state, and the v2 that respects
 *     versioned markers) sees a real opt-out and never re-selects.
 *   - A profile the default-on writer never touched (no bundle, no
 *     marker, no row) is already retired — zero writes, zero log lines.
 *   - Fail-open: a broken manifest logs one line and throws nothing.
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { retireMarketDefault } from './aishell-preinstall.mjs'

const MARKET_STATE_VERSION = 2

const MARKET_BUNDLE = '@deepseek-ai/dsh-experimental-plugin-market-bundle'
const MARKET_INDEX_URL = 'https://public.aishell.openbuildlab.com/dsh/plugins/index.json'
// The canonical seed row the retired v2 writer appended.
const MARKET_ROW = '- id: plugin-market\n'
  + '  config:\n'
  + '    indexes:\n'
  + `      - ${MARKET_INDEX_URL}\n`
// The 0.0.7-era settings row: the official configEditor.edit persistence
// form (document.add({id, name, config})) — foreign data, never touched.
const SETTINGS_ROW = '- id: plugin-market\n'
  + "  name: '@deepseek-ai/dsh-plugin-market'\n"
  + '  config:\n'
  + '    indexes: []\n'
// A user-edited row with a custom index — foreign data, never touched.
const USER_ROW = '- id: plugin-market\n'
  + '  config:\n'
  + '    indexes:\n'
  + '      - https://example.com/other-index.json\n'
// Rows other writers own — byte-preservation through this writer's surgery.
const TELEMETRY_ROWS = '- id: desktop-product-telemetry\n  disabled: true\n'
  + '- id: product-analytics\n  disabled: true\n'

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
 * patch layer. Manifest/layer bytes are written verbatim.
 */
function fixture({ profileName = 'desktop', manifest, layer }) {
  const dir = mkdtempSync(join(tmpdir(), 'market-retire-test-'))
  const profileDir = join(dir, profileName)
  mkdirSync(profileDir, { recursive: true })
  if (manifest !== undefined) writeFileSync(join(profileDir, 'package.json'), manifest)
  if (layer !== undefined) writeFileSync(join(profileDir, 'cordis.patch.yml'), layer)
  return { dir, profileDir }
}

/** The manifest shape writeProfileManifest produces (2-space JSON + \n). */
function manifestText(bundles, marker, state) {
  const profile = { bundles: [...bundles] }
  if (marker !== undefined) profile.pluginMarket = marker
  if (state !== undefined) profile.pluginMarketState = state
  return `${JSON.stringify({
    name: 'dsh-profile-desktop',
    private: true,
    dependencies: {},
    devDependencies: { '@huaweidevtools/aishell-dsh-base': 'file:./aishell-payload/aishell-dsh-base-0.0.1.tgz' },
    dsh: { profile },
  }, undefined, 2)}\n`
}

function readManifest(profileDir) {
  return JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'))
}

const OFFICIAL_BUNDLES = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', '@huaweidevtools/aishell-dsh-base']

// ---------------------------------------------------------------------------
// 1. A converged v2 default-on profile (bundle + marker + state + seed row):
//    the retire writer deselects, removes the row, stamps the versioned
//    user-off — and the second run is byte-silent.
{
  const f = fixture({
    manifest: manifestText([...OFFICIAL_BUNDLES, MARKET_BUNDLE], 'defaulted', MARKET_STATE_VERSION),
    layer: TELEMETRY_ROWS + MARKET_ROW,
  })
  try {
    const s = sink()
    retireMarketDefault(f.profileDir, s.log)
    const pkg = readManifest(f.profileDir)
    check('retire: bundle deselected, others kept',
      !pkg.dsh.profile.bundles.includes(MARKET_BUNDLE) && pkg.dsh.profile.bundles.length === OFFICIAL_BUNDLES.length,
      JSON.stringify(pkg.dsh.profile.bundles))
    check('retire: versioned user-off marker recorded',
      pkg.dsh.profile.pluginMarket === 'user-off' && pkg.dsh.profile.pluginMarketState === MARKET_STATE_VERSION,
      JSON.stringify(pkg.dsh.profile))
    check('retire: seed row removed, foreign rows kept',
      readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === TELEMETRY_ROWS,
      readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8'))
    check('retire: one log line', s.lines.length === 1 && s.lines[0].includes('market bundle retired'), JSON.stringify(s.lines))
    // second run: byte-silent
    const m1 = readFileSync(join(f.profileDir, 'package.json'), 'utf8')
    const l1 = readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')
    const s2 = sink()
    retireMarketDefault(f.profileDir, s2.log)
    check('retire: second run byte-silent',
      readFileSync(join(f.profileDir, 'package.json'), 'utf8') === m1
      && readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === l1
      && s2.lines.length === 0,
      JSON.stringify(s2.lines))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// 2. A legacy never-touched-by-v2 profile that nonetheless has the bundle
//    selected by an older writer: same convergence, marker upgraded.
{
  const f = fixture({
    manifest: manifestText([...OFFICIAL_BUNDLES, MARKET_BUNDLE]),
    layer: TELEMETRY_ROWS,
  })
  try {
    const s = sink()
    retireMarketDefault(f.profileDir, s.log)
    const pkg = readManifest(f.profileDir)
    check('retire: legacy bundle-on profile converged',
      !pkg.dsh.profile.bundles.includes(MARKET_BUNDLE) && pkg.dsh.profile.pluginMarket === 'user-off',
      JSON.stringify(pkg.dsh.profile))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// 3. A profile the default-on writer never touched (no bundle, no marker,
//    no state, no row): already retired — zero writes, zero log lines.
{
  const f = fixture({
    manifest: manifestText(OFFICIAL_BUNDLES),
    layer: TELEMETRY_ROWS,
  })
  try {
    const m1 = readFileSync(join(f.profileDir, 'package.json'), 'utf8')
    const l1 = readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')
    const s = sink()
    retireMarketDefault(f.profileDir, s.log)
    check('retire: never-touched profile byte-silent',
      readFileSync(join(f.profileDir, 'package.json'), 'utf8') === m1
      && readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === l1
      && s.lines.length === 0,
      JSON.stringify(s.lines))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// 4. Foreign plugin-market rows (settings-persistence form; user-configured
//    custom index) pass through byte-for-byte while our exact seed row is
//    removed beside them.
{
  const f = fixture({
    manifest: manifestText([...OFFICIAL_BUNDLES, MARKET_BUNDLE], 'defaulted', MARKET_STATE_VERSION),
    layer: TELEMETRY_ROWS + MARKET_ROW + SETTINGS_ROW + USER_ROW,
  })
  try {
    const s = sink()
    retireMarketDefault(f.profileDir, s.log)
    const layer = readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')
    check('retire: foreign rows preserved, seed row removed',
      layer === TELEMETRY_ROWS + SETTINGS_ROW + USER_ROW,
      layer)
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// 5. Deselected profile with the marker already at versioned user-off and
//    our orphan row still present (a State B shape): only the row is
//    removed; the manifest stays byte-identical.
{
  const f = fixture({
    manifest: manifestText(OFFICIAL_BUNDLES, 'user-off', MARKET_STATE_VERSION),
    layer: TELEMETRY_ROWS + MARKET_ROW,
  })
  try {
    const m1 = readFileSync(join(f.profileDir, 'package.json'), 'utf8')
    const s = sink()
    retireMarketDefault(f.profileDir, s.log)
    check('retire: versioned user-off manifest untouched',
      readFileSync(join(f.profileDir, 'package.json'), 'utf8') === m1)
    check('retire: orphan seed row removed from the layer',
      readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === TELEMETRY_ROWS)
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// 6. A non-web-form profile (acp) is untouched entirely.
{
  const f = fixture({
    profileName: 'acp',
    manifest: manifestText([...OFFICIAL_BUNDLES, MARKET_BUNDLE], 'defaulted', MARKET_STATE_VERSION),
    layer: TELEMETRY_ROWS + MARKET_ROW,
  })
  try {
    const m1 = readFileSync(join(f.profileDir, 'package.json'), 'utf8')
    const l1 = readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')
    const s = sink()
    retireMarketDefault(f.profileDir, s.log)
    check('retire: acp profile untouched',
      readFileSync(join(f.profileDir, 'package.json'), 'utf8') === m1
      && readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === l1
      && s.lines.length === 0,
      JSON.stringify(s.lines))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// 7. Fail-open: a broken manifest logs one line, throws nothing.
{
  const f = fixture({
    manifest: '{broken json',
    layer: TELEMETRY_ROWS,
  })
  try {
    const s = sink()
    retireMarketDefault(f.profileDir, s.log)
    check('retire: broken manifest fails open (one log line, no throw)',
      s.lines.length === 1 && s.lines[0].includes('market retirement failed'),
      JSON.stringify(s.lines))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// 8. No profile manifest at all: skipped with one line.
{
  const f = fixture({ layer: TELEMETRY_ROWS })
  try {
    const s = sink()
    retireMarketDefault(f.profileDir, s.log)
    check('retire: missing manifest skipped',
      s.lines.length === 1 && s.lines[0].includes('skipped'),
      JSON.stringify(s.lines))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// 9. Non-web-form guard: no profile directory at all (missing dir) — the
//    isWebFormProfile guard reads only; no throw.
{
  const dir = mkdtempSync(join(tmpdir(), 'market-retire-empty-'))
  try {
    const s = sink()
    retireMarketDefault(join(dir, 'desktop'), s.log)
    check('retire: missing profile directory fails open silently',
      s.lines.length === 1 && (s.lines[0].includes('skipped') || s.lines[0].includes('failed')),
      JSON.stringify(s.lines))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

console.log(failures === 0 ? '\nall market retirement tests passed' : `\n${failures} market retirement test(s) FAILED`)
process.exit(failures === 0 ? 0 : 1)
