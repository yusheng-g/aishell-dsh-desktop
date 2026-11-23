#!/usr/bin/env node
/**
 * Unit tests for the market-bundle default-on writer, v2 (2026-11-23, the
 * 0.0.8 legacy-row misjudgment fix): marketSelection (the versioned
 * state machine) and ensureMarketDefault (the every-launch writer that
 * selects the official plugin-market bundle in the desktop profile and
 * seeds the public index row).
 *
 * Run: node builder/preinstall/test-market-default.mjs
 * Self-asserting: prints one line per case, exits non-zero on any failure.
 *
 * The v2 laws under test (design-v2.md):
 *   - Rows are NEVER opt-out evidence (the 0.0.8 field defect): official
 *     settings persistence (configEditor.edit) writes plugin-market rows
 *     the writer never saw, and such rows predate the writer (the 0.0.7
 *     era). The manifest marker alone is the opt-out memory.
 *   - `dsh.profile.pluginMarketState === 2` gates the state machine: a
 *     profile without it is legacy and migrates by defaulting ON once,
 *     regardless of any legacy marker EXCEPT the repair signature (a
 *     legacy user-off whose effective row holds an EMPTY indexes list —
 *     the 0.0.8 bug's exact shape, repaired once).
 *   - URL seeding touches only a MISSING row (append seed) or an EMPTY
 *     effective indexes list, only during legacy migration or first
 *     default-on; a non-empty list is user data, never touched; after
 *     state=2 a user-cleared list stays empty.
 *   - Write order W1→W2→W1b: the state stamp is deferred while a row write
 *     is pending — a failed row write must leave the profile legacy so the
 *     next launch retries.
 *   - The writer keeps the tamper-guard family law: fail-open, zero-write
 *     fast path on a converged profile, line surgery (never a YAML parse),
 *     one log line per changed run, zero lines when converged.
 *
 * Row shapes are copied from the REAL sources (the parser-fixture law):
 * the 0.0.7 settings row is the official configEditor.edit persistence
 * form (`document.add({id, name, config})` — the VM field evidence), and
 * the canonical row mirrors the official entry id and config key from the
 * bundle's own cordis.patch.yml insert row (id `plugin-market`, volatile
 * config key `indexes`).
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, statSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ensureMarketDefault, marketSelection } from './aishell-preinstall.mjs'

/** The state-version constant the writer stamps; mirror of the source's. */
const MARKET_STATE_VERSION = 2

const MARKET_BUNDLE = '@deepseek-ai/dsh-experimental-plugin-market-bundle'
const MARKET_INDEX_URL = 'https://public.aishell.openbuildlab.com/dsh/plugins/index.json'
const MARKET_ROW = '- id: plugin-market\n'
  + '  config:\n'
  + '    indexes:\n'
  + `      - ${MARKET_INDEX_URL}\n`
// The 0.0.7-era settings row: the official configEditor.edit persistence
// form (document.add({id, name, config})) — the VM evidence's exact bytes.
const SETTINGS_ROW = '- id: plugin-market\n'
  + "  name: '@deepseek-ai/dsh-plugin-market'\n"
  + '  config:\n'
  + '    indexes: []\n'
// A user-edited row: the same id, a non-empty indexes list (the Discover
// tab's save path writes this shape). Clobber-guard: never rewritten, never
// deleted — even as an orphan beside a deselected bundle.
const USER_ROW = '- id: plugin-market\n'
  + '  config:\n'
  + '    indexes:\n'
  + '      - https://example.com/other-index.json\n'
// A realistic converged layer (the compliance rows the other writers own),
// proving foreign-row byte-preservation through this writer's surgery.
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
  const dir = mkdtempSync(join(tmpdir(), 'market-default-test-'))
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
// 1. L: fresh profile (legacy, no marker, no row) → ON + seed + marker +
//    state=2, one log, idempotent on the second run.
{
  const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES), layer: TELEMETRY_ROWS })
  try {
    const s = sink()
    ensureMarketDefault(f.profileDir, s.log)
    const pkg = readManifest(f.profileDir)
    check('L fresh: market bundle appended to bundles',
      pkg.dsh.profile.bundles.includes(MARKET_BUNDLE), JSON.stringify(pkg.dsh.profile.bundles))
    check('L fresh: marker defaulted', pkg.dsh.profile.pluginMarket === 'defaulted', JSON.stringify(pkg.dsh.profile))
    check('L fresh: state written as number 2', pkg.dsh.profile.pluginMarketState === 2, JSON.stringify(pkg.dsh.profile.pluginMarketState))
    check('L fresh: canonical row appended',
      readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === TELEMETRY_ROWS + MARKET_ROW,
      JSON.stringify(readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')))
    check('L fresh: one log line',
      s.lines.length === 1 && s.lines[0] === 'aishell preinstall: market default on (plugin-market bundle selected, index seeded)',
      JSON.stringify(s.lines))
    // Idempotence: second run writes nothing, logs nothing (mtime law).
    const manifestAfter = readFileSync(join(f.profileDir, 'package.json'), 'utf8')
    const layerAfter = readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')
    const pinned = new Date(Date.now() - 60_000)
    utimesSync(join(f.profileDir, 'package.json'), pinned, pinned)
    utimesSync(join(f.profileDir, 'cordis.patch.yml'), pinned, pinned)
    const manifestMtime = statSync(join(f.profileDir, 'package.json')).mtimeMs
    const layerMtime = statSync(join(f.profileDir, 'cordis.patch.yml')).mtimeMs
    const s2 = sink()
    ensureMarketDefault(f.profileDir, s2.log)
    check('L fresh idempotence: second run byte-identical, mtime untouched',
      readFileSync(join(f.profileDir, 'package.json'), 'utf8') === manifestAfter
        && readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === layerAfter
        && statSync(join(f.profileDir, 'package.json')).mtimeMs === manifestMtime
        && statSync(join(f.profileDir, 'cordis.patch.yml')).mtimeMs === layerMtime)
    check('L fresh idempotence: second run logs nothing', s2.lines.length === 0, JSON.stringify(s2.lines))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// 2. L: legacy no-marker + the 0.0.7 settings row (name kept, EMPTY list)
//    → ON + FILL (row shape preserved: the name line and other bytes stay),
//    state=2 — the fill touches only the empty list.
{
  const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES), layer: SETTINGS_ROW })
  try {
    const s = sink()
    ensureMarketDefault(f.profileDir, s.log)
    const pkg = readManifest(f.profileDir)
    check('L settings row: bundle selected', pkg.dsh.profile.bundles.includes(MARKET_BUNDLE))
    check('L settings row: state 2', pkg.dsh.profile.pluginMarketState === 2)
    const expected = '- id: plugin-market\n'
      + "  name: '@deepseek-ai/dsh-plugin-market'\n"
      + '  config:\n'
      + `    indexes:\n      - ${MARKET_INDEX_URL}\n`
    check('L settings row: empty list filled, name preserved byte-for-byte',
      readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === expected,
      JSON.stringify(readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')))
    check('L settings row: one log line',
      s.lines.length === 1 && s.lines[0] === 'aishell preinstall: market default on (plugin-market bundle selected, index seeded)',
      JSON.stringify(s.lines))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// 3. L: legacy no-marker + NON-EMPTY user list → ON, list untouched (the
//    clobber-guard: user URLs are data, the default only appends a row or
//    fills an empty list, never rewrites a populated one).
{
  const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES), layer: USER_ROW })
  try {
    const s = sink()
    ensureMarketDefault(f.profileDir, s.log)
    const pkg = readManifest(f.profileDir)
    check('L non-empty list: bundle selected', pkg.dsh.profile.bundles.includes(MARKET_BUNDLE))
    check('L non-empty list: user row untouched byte-for-byte',
      readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === USER_ROW,
      JSON.stringify(readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')))
    check('L non-empty list: log does not claim a seed',
      s.lines.length === 1 && s.lines[0] === 'aishell preinstall: market default on (plugin-market bundle selected)',
      JSON.stringify(s.lines))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// 4. Lr: THE VM SHAPE (legacy user-off + empty-list settings row) →
//    repaired ON: bundle selected, URL filled into the empty list, marker
//    → defaulted, state 2, ONE log line, and idempotent afterwards.
{
  const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES, 'user-off'), layer: SETTINGS_ROW })
  try {
    const s = sink()
    ensureMarketDefault(f.profileDir, s.log)
    const pkg = readManifest(f.profileDir)
    check('Lr VM shape: repaired — bundle re-selected',
      pkg.dsh.profile.bundles.includes(MARKET_BUNDLE), JSON.stringify(pkg.dsh.profile.bundles))
    check('Lr VM shape: marker back to defaulted',
      pkg.dsh.profile.pluginMarket === 'defaulted', JSON.stringify(pkg.dsh.profile))
    check('Lr VM shape: state 2', pkg.dsh.profile.pluginMarketState === 2)
    check('Lr VM shape: URL seeded into the empty list',
      readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8').includes(MARKET_INDEX_URL))
    check('Lr VM shape: one repaired log line',
      s.lines.length === 1 && s.lines[0] === 'aishell preinstall: market default restored (legacy user-off marker repaired)',
      JSON.stringify(s.lines))
    const s2 = sink()
    ensureMarketDefault(f.profileDir, s2.log)
    check('Lr VM shape: second run converged (zero lines)', s2.lines.length === 0, JSON.stringify(s2.lines))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// 5. Legacy user-off, the REAL opt-out shapes (no row / non-empty row /
//    our exact seed row): respected OFF, state upgraded in place, no
//    re-select — the repair signature is ONLY the empty-list row.
{
  // 5a. no row.
  {
    const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES, 'user-off'), layer: TELEMETRY_ROWS })
    try {
      const s = sink()
      ensureMarketDefault(f.profileDir, s.log)
      const pkg = readManifest(f.profileDir)
      check('legacy user-off (no row): stays off',
        !pkg.dsh.profile.bundles.includes(MARKET_BUNDLE), JSON.stringify(pkg.dsh.profile.bundles))
      check('legacy user-off (no row): state upgraded silently to 2',
        pkg.dsh.profile.pluginMarketState === 2, JSON.stringify(pkg.dsh.profile))
      check('legacy user-off (no row): layer untouched',
        readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === TELEMETRY_ROWS)
      check('legacy user-off (no row): one log line naming the respect',
        s.lines.length === 1 && s.lines[0] === 'aishell preinstall: market bundle stays off (legacy user-off respected; state upgraded)',
        JSON.stringify(s.lines))
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  }
  // 5b. non-empty user list.
  {
    const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES, 'user-off'), layer: USER_ROW })
    try {
      const s = sink()
      ensureMarketDefault(f.profileDir, s.log)
      const pkg = readManifest(f.profileDir)
      check('legacy user-off (non-empty row): stays off',
        !pkg.dsh.profile.bundles.includes(MARKET_BUNDLE))
      check('legacy user-off (non-empty row): state 2',
        pkg.dsh.profile.pluginMarketState === 2)
      check('legacy user-off (non-empty row): user row KEPT byte-identical',
        readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === USER_ROW,
        JSON.stringify(readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')))
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  }
  // 5c. our exact seed row (the v1 removed-then-crashed edge): respected
  //     OFF, ours-orphan removed, state 2.
  {
    const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES, 'user-off'), layer: TELEMETRY_ROWS + MARKET_ROW })
    try {
      const s = sink()
      ensureMarketDefault(f.profileDir, s.log)
      const pkg = readManifest(f.profileDir)
      check('legacy user-off (ours-orphan): stays off',
        !pkg.dsh.profile.bundles.includes(MARKET_BUNDLE))
      check('legacy user-off (ours-orphan): state 2', pkg.dsh.profile.pluginMarketState === 2)
      check('legacy user-off (ours-orphan): ours row removed, foreign rows kept',
        readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === TELEMETRY_ROWS,
        JSON.stringify(readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')))
      check('legacy user-off (ours-orphan): log names the orphan cleanup',
        s.lines.length === 1 && s.lines[0] === 'aishell preinstall: market bundle stays off — ours-orphan row removed (user-off already recorded)',
        JSON.stringify(s.lines))
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  }
}

// 6. A converged (state=2, on, ours row): zero writes, zero logs.
{
  const f = fixture({ manifest: manifestText([...OFFICIAL_BUNDLES, MARKET_BUNDLE], 'defaulted', 2), layer: TELEMETRY_ROWS + MARKET_ROW })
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
    check('A converged: no throw', !threw)
    check('A converged: manifest byte-identical, zero writes (mtime untouched)',
      readFileSync(join(f.profileDir, 'package.json'), 'utf8') === manifestBefore
        && statSync(join(f.profileDir, 'package.json')).mtimeMs === manifestMtime)
    check('A converged: layer byte-identical, zero writes (mtime untouched)',
      readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === layerBefore
        && statSync(join(f.profileDir, 'cordis.patch.yml')).mtimeMs === layerMtime)
    check('A converged: zero log lines', s.lines.length === 0, JSON.stringify(s.lines))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// 7. A, row missing (state=2, on): heal-missing re-appends the seed row,
//    manifest untouched.
{
  const f = fixture({ manifest: manifestText([...OFFICIAL_BUNDLES, MARKET_BUNDLE], 'defaulted', 2), layer: TELEMETRY_ROWS })
  try {
    const manifestBefore = readFileSync(join(f.profileDir, 'package.json'), 'utf8')
    const s = sink()
    ensureMarketDefault(f.profileDir, s.log)
    check('A heal-missing: canonical row re-appended',
      readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === TELEMETRY_ROWS + MARKET_ROW,
      JSON.stringify(readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')))
    check('A heal-missing: manifest untouched',
      readFileSync(join(f.profileDir, 'package.json'), 'utf8') === manifestBefore)
    check('A heal-missing: one log line naming the re-seed',
      s.lines.length === 1 && s.lines[0] === 'aishell preinstall: market seed row re-appended (plugin-market bundle stays selected)',
      JSON.stringify(s.lines))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// 8. A: user CLEARED the list after state=2 → NEVER refilled (their edit).
//    Also: user EDITED the list (non-empty) → never touched.
{
  // 8a. cleared to an empty list.
  {
    const clearedRow = '- id: plugin-market\n  config:\n    indexes: []\n'
    const f = fixture({ manifest: manifestText([...OFFICIAL_BUNDLES, MARKET_BUNDLE], 'defaulted', 2), layer: TELEMETRY_ROWS + clearedRow })
    try {
      const s = sink()
      ensureMarketDefault(f.profileDir, s.log)
      check('A post-v2 cleared list: never refilled, zero writes',
        readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === TELEMETRY_ROWS + clearedRow
          && s.lines.length === 0,
        JSON.stringify({ lines: s.lines, layer: readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') }))
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  }
  // 8b. edited to a non-empty list.
  {
    const f = fixture({ manifest: manifestText([...OFFICIAL_BUNDLES, MARKET_BUNDLE], 'defaulted', 2), layer: TELEMETRY_ROWS + USER_ROW })
    try {
      const s = sink()
      ensureMarketDefault(f.profileDir, s.log)
      check('A post-v2 edited list: never touched, zero writes',
        readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === TELEMETRY_ROWS + USER_ROW
          && s.lines.length === 0,
        JSON.stringify(s.lines))
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  }
}

// 9. C: post-v2 opt-out (state=2, marker defaulted, bundle absent, NO row
//    needed) → user-off recorded rowless, stays off across relaunch AND
//    across a recovered=true launch (State B wins before D).
{
  const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES, 'defaulted', 2), layer: TELEMETRY_ROWS })
  try {
    const s = sink()
    ensureMarketDefault(f.profileDir, s.log)
    const pkg = readManifest(f.profileDir)
    check('C opt-out: user-off recorded WITHOUT any row',
      pkg.dsh.profile.pluginMarket === 'user-off', JSON.stringify(pkg.dsh.profile))
    check('C opt-out: not re-selected',
      !pkg.dsh.profile.bundles.includes(MARKET_BUNDLE))
    check('C opt-out: layer untouched',
      readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === TELEMETRY_ROWS)
    check('C opt-out: one log line',
      s.lines.length === 1 && s.lines[0] === 'aishell preinstall: market bundle user-off recorded (default not re-applied)',
      JSON.stringify(s.lines))
    // relaunch: settled B, nothing, ever.
    const manifestAfter = readFileSync(join(f.profileDir, 'package.json'), 'utf8')
    const s2 = sink()
    ensureMarketDefault(f.profileDir, s2.log)
    check('C opt-out relaunch: settled, zero writes zero lines',
      readFileSync(join(f.profileDir, 'package.json'), 'utf8') === manifestAfter && s2.lines.length === 0,
      JSON.stringify(s2.lines))
    // relaunch under recovery conditions: versioned user-off STILL wins.
    const s3 = sink()
    ensureMarketDefault(f.profileDir, s3.log, { recovered: true })
    const pkg3 = readManifest(f.profileDir)
    check('C opt-out survives recovery: still off, no re-select',
      !pkg3.dsh.profile.bundles.includes(MARKET_BUNDLE) && s3.lines.length === 0,
      JSON.stringify({ lines: s3.lines, profile: pkg3.dsh.profile }))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// 10. D: recovery (structural flag, layer absent, versioned defaulted) →
//     re-selected + seed row written.
{
  const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES, 'defaulted', 2), layer: undefined })
  try {
    const s = sink()
    ensureMarketDefault(f.profileDir, s.log, { recovered: true })
    const pkg = readManifest(f.profileDir)
    check('D recovery: bundle re-selected',
      pkg.dsh.profile.bundles.includes(MARKET_BUNDLE), JSON.stringify(pkg.dsh.profile.bundles))
    check('D recovery: marker defaulted kept', pkg.dsh.profile.pluginMarket === 'defaulted')
    check('D recovery: seed row re-written with the fresh layer',
      existsSync(join(f.profileDir, 'cordis.patch.yml'))
        && readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === MARKET_ROW,
      JSON.stringify(readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')))
    check('D recovery: one log line naming the recovery restore',
      s.lines.length === 1 && s.lines[0] === 'aishell preinstall: market default restored after recovery (plugin-market bundle selected)',
      JSON.stringify(s.lines))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// 11. Row semantics: duplicate rows → last effective wins; a foreign-name
//     row is ignored and untouched; insert-group rows never count.
{
  // 11a. ours row then a user settings row: the LAST (user) row is the
  //     effective one — the fill (legacy migration) goes into IT, ours
  //     stays byte-identical ahead of it.
  {
    const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES), layer: MARKET_ROW + SETTINGS_ROW })
    try {
      const s = sink()
      ensureMarketDefault(f.profileDir, s.log)
      const after = readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')
      const expectedSettingsFilled = '- id: plugin-market\n'
        + "  name: '@deepseek-ai/dsh-plugin-market'\n"
        + '  config:\n'
        + `    indexes:\n      - ${MARKET_INDEX_URL}\n`
      check('duplicate rows: effective = last row, fill targets it (ours untouched ahead)',
        after === MARKET_ROW + expectedSettingsFilled,
        JSON.stringify(after))
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  }
  // 11b. a foreign-name same-id row (names another plugin): ignored by the
  //     decision, never touched, seed row appended beside it.
  {
    const foreign = '- id: plugin-market\n  name: \'@deepseek-ai/dsh-something-else\'\n  config:\n    indexes: []\n'
    const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES), layer: foreign })
    try {
      const s = sink()
      ensureMarketDefault(f.profileDir, s.log)
      const after = readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')
      check('foreign-name row: ignored, untouched, seed appended beside it',
        after === foreign + MARKET_ROW, JSON.stringify(after))
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  }
  // 11c. an insert-group row carrying a nested plugin-market id never
  //     counts as an override row (the loader treats insert lists as a
  //     different patch kind).
  {
    const group = '- insert:\n    - id: plugin-market\n      name: \'@deepseek-ai/dsh-plugin-market\'\n'
    const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES), layer: group })
    try {
      const s = sink()
      ensureMarketDefault(f.profileDir, s.log)
      const after = readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')
      check('insert-group row: skipped, seed appended after it',
        after === group + MARKET_ROW, JSON.stringify(after))
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  }
  // 11d. a `name` key nested inside config is NOT the row name (the row
  //      stays a nameless effective row).
  {
    const nestedName = '- id: plugin-market\n  config:\n    name: not-the-row-name\n    indexes: []\n'
    const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES), layer: nestedName })
    try {
      const s = sink()
      ensureMarketDefault(f.profileDir, s.log)
      const after = readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')
      check('nested config name key: not mistaken for the row name; fill proceeds',
        after.includes('indexes:\n      - https://public.aishell.openbuildlab.com/dsh/plugins/index.json')
          && after.includes('name: not-the-row-name'),
        JSON.stringify(after))
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  }
}

// 12. Format robustness.
{
  // 12a. CRLF layer: the seed row uses CRLF; a CRLF ours-row is recognized
  //      and removed on opt-out; comments and other rows preserved.
  {
    const crlfLayer = '- id: locale\r\n  config:\r\n    preference: zh\r\n'
    const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES), layer: crlfLayer })
    try {
      const s = sink()
      ensureMarketDefault(f.profileDir, s.log)
      const after = readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')
      check('CRLF: seed row appended in the file\'s own EOL',
        after === crlfLayer + MARKET_ROW.replace(/\n/g, '\r\n'), JSON.stringify(after))
      // opt-out: the CRLF ours row is recognized and removed
      const f2 = fixture({ manifest: manifestText(OFFICIAL_BUNDLES, 'defaulted', 2), layer: after })
      try {
        const s2 = sink()
        ensureMarketDefault(f2.profileDir, s2.log)
        const after2 = readFileSync(join(f2.profileDir, 'cordis.patch.yml'), 'utf8')
        check('CRLF: ours row recognized (CRLF-tolerant) and removed on opt-out',
          after2 === crlfLayer, JSON.stringify(after2))
      } finally {
        rmSync(f2.dir, { recursive: true, force: true })
      }
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  }
  // 12b. trailing blank lines after the ours row are tolerated by rowIsOurs.
  {
    const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES, 'defaulted', 2), layer: MARKET_ROW + '\n\n' })
    try {
      const s = sink()
      ensureMarketDefault(f.profileDir, s.log)
      check('blank-tail ours row: recognized and removed on opt-out (empty layer folds to the placeholder)',
        readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === '[]\n',
        JSON.stringify(readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')))
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  }
  // 12c. the template's bare column-0 `[]` is stripped before a seed; an
  //      INDENTED `[]` inside a scalar is user text, never touched.
  {
    const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES), layer: '# header comment\n[]\n' })
    try {
      const s = sink()
      ensureMarketDefault(f.profileDir, s.log)
      const after = readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')
      check('bare [] stripped before the seed (valid YAML out)',
        after === '# header comment\n\n' + MARKET_ROW, JSON.stringify(after))
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  }
  // 12d. array-root manifest → fail-open, layer untouched.
  {
    const f = fixture({ manifest: '[1, 2, 3]\n', layer: TELEMETRY_ROWS })
    try {
      const s = sink()
      let threw = false
      try {
        ensureMarketDefault(f.profileDir, s.log)
      } catch {
        threw = true
      }
      check('array-root manifest: no throw (fail-open)', !threw)
      check('array-root manifest: one fail-open line',
        s.lines.length === 1 && s.lines[0].startsWith('aishell preinstall: market default failed (launch continues)'),
        JSON.stringify(s.lines))
      check('array-root manifest: layer untouched',
        readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === TELEMETRY_ROWS)
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  }
  // 12e. string dsh/profile containers repaired, not spread into char keys.
  {
    const broken = `${JSON.stringify({ name: 'dsh-profile-desktop', private: true, dsh: 'oops', }, undefined, 2)}\n`
    const f = fixture({ manifest: broken, layer: TELEMETRY_ROWS })
    try {
      const s = sink()
      ensureMarketDefault(f.profileDir, s.log)
      const after = JSON.parse(readFileSync(join(f.profileDir, 'package.json'), 'utf8'))
      check('string dsh container: repaired to an object, no char keys',
        typeof after.dsh === 'object' && after.dsh !== null && !Array.isArray(after.dsh)
          && after.dsh.profile.bundles.includes(MARKET_BUNDLE)
          && !Object.keys(after.dsh).some(k => k.length === 1),
        JSON.stringify(after.dsh))
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  }
  // 12f. non-array bundles → replaced (never exploded into char entries).
  {
    const broken = JSON.stringify({
      name: 'dsh-profile-desktop', private: true,
      dsh: { profile: { bundles: 'oops-not-an-array' } },
    }, undefined, 2) + '\n'
    const f = fixture({ manifest: broken, layer: '' })
    try {
      const s = sink()
      ensureMarketDefault(f.profileDir, s.log)
      const after = JSON.parse(readFileSync(join(f.profileDir, 'package.json'), 'utf8'))
      check('string bundles: replaced, not exploded into per-character entries',
        Array.isArray(after.dsh.profile.bundles) && after.dsh.profile.bundles.length === 1
          && after.dsh.profile.bundles[0] === MARKET_BUNDLE,
        `bundles after: ${JSON.stringify(after.dsh.profile.bundles)}`)
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  }
  // 12g. string state "2" is legacy: rewritten as the number 2.
  {
    const broken = JSON.stringify({
      name: 'dsh-profile-desktop', private: true,
      dsh: { profile: { bundles: [...OFFICIAL_BUNDLES, MARKET_BUNDLE], pluginMarket: 'defaulted', pluginMarketState: '2' } },
    }, undefined, 2) + '\n'
    const f = fixture({ manifest: broken, layer: MARKET_ROW })
    try {
      const s = sink()
      ensureMarketDefault(f.profileDir, s.log)
      const after = readManifest(f.profileDir)
      check('string state "2" is legacy: normalized to number 2',
        after.dsh.profile.pluginMarketState === 2, JSON.stringify(after.dsh.profile.pluginMarketState))
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  }
  // 12h. a non-empty top-level flow-sequence layer → fail-open, no block
  //      row appended (invalid YAML), the skip is logged.
  {
    const flow = '# hand-written\n[{ id: locale, config: { preference: zh } }]\n'
    const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES), layer: flow })
    try {
      const s = sink()
      ensureMarketDefault(f.profileDir, s.log)
      check('flow-sequence layer: byte-untouched',
        readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === flow)
      check('flow-sequence layer: skip logged',
        s.lines.includes('aishell preinstall: market seed skipped (top-level flow-sequence patch layer)'),
        JSON.stringify(s.lines))
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  }
}

// 13. Half-converged (the W1b law): a launch whose row write CANNOT
//     converge must leave the state unstamped. The product's own row-write
//     failure path is the flow-sequence guard (a hand-written non-empty
//     `[ ... ]` layer the writer must refuse to append into): the seed is
//     skipped, so W1b never stamps — the next launch still sees legacy and
//     retries. (chmod-based read-only simulation cannot drive this on a
//     root test process — root writes through 0444 — and an EISDIR plant
//     kills the READ inside marketSelection, a different failure class.)
{
  const flow = '# hand-written\n[{ id: locale, config: { preference: zh } }]\n'
  const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES), layer: flow })
  try {
    const s = sink()
    let threw = false
    try {
      ensureMarketDefault(f.profileDir, s.log)
    } catch {
      threw = true
    }
    const pkg = readManifest(f.profileDir)
    check('half-converged: no throw (fail-open)', !threw)
    check('half-converged: bundle + marker written in W1',
      pkg.dsh.profile.bundles.includes(MARKET_BUNDLE) && pkg.dsh.profile.pluginMarket === 'defaulted',
      JSON.stringify(pkg.dsh.profile))
    check('half-converged: state NOT written (still legacy for the retry)',
      pkg.dsh.profile.pluginMarketState === undefined, JSON.stringify(pkg.dsh.profile.pluginMarketState))
    check('half-converged: the row-write skip is logged',
      s.lines.includes('aishell preinstall: market seed skipped (top-level flow-sequence patch layer)'),
      JSON.stringify(s.lines))
    check('half-converged: layer byte-untouched',
      readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === flow)
    // Next launch on a healed (writable block) layer: the still-legacy
    // profile retries the row write, then stamps the state.
    writeFileSync(join(f.profileDir, 'cordis.patch.yml'), TELEMETRY_ROWS)
    const s2 = sink()
    ensureMarketDefault(f.profileDir, s2.log)
    const pkg2 = readManifest(f.profileDir)
    check('half-converged retry: row healed + state 2 stamped',
      readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === TELEMETRY_ROWS + MARKET_ROW
        && pkg2.dsh.profile.pluginMarketState === 2,
      JSON.stringify({ state: pkg2.dsh.profile.pluginMarketState }))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}

// 14. Web-form gate: the web CLI profile (the other web-form target)
//     takes the SAME default as desktop — bundle selected, seed row,
//     marker, state — while the stdio-protocol profiles (acp, sdk)
//     stay untouched entirely (zero writes, zero logs).
{
  const f = fixture({ profileName: 'web', manifest: manifestText(OFFICIAL_BUNDLES), layer: TELEMETRY_ROWS })
  try {
    const s = sink()
    ensureMarketDefault(f.profileDir, s.log)
    const pkg = JSON.parse(readFileSync(join(f.profileDir, 'package.json'), 'utf8'))
    const after = readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')
    check('web profile: bundle selected (web-form default identical to desktop)',
      pkg.dsh.profile.bundles.includes(MARKET_BUNDLE), JSON.stringify(pkg.dsh.profile.bundles))
    check('web profile: marker and state written',
      pkg.dsh.profile.pluginMarket === 'defaulted' && pkg.dsh.profile.pluginMarketState === MARKET_STATE_VERSION,
      JSON.stringify({ marker: pkg.dsh.profile.pluginMarket, state: pkg.dsh.profile.pluginMarketState }))
    check('web profile: seed row appended',
      after.includes(MARKET_ROW), JSON.stringify(after))
    check('web profile: exactly one log line', s.lines.length === 1, JSON.stringify(s.lines))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}
{
  for (const name of ['acp', 'sdk']) {
    const f = fixture({ profileName: name, manifest: manifestText(OFFICIAL_BUNDLES), layer: TELEMETRY_ROWS })
    try {
      const manifestBefore = readFileSync(join(f.profileDir, 'package.json'), 'utf8')
      const layerBefore = readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')
      const s = sink()
      ensureMarketDefault(f.profileDir, s.log)
      check(`${name} profile: manifest untouched (stdio-protocol form excluded)`,
        readFileSync(join(f.profileDir, 'package.json'), 'utf8') === manifestBefore)
      check(`${name} profile: layer untouched`,
        readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === layerBefore)
      check(`${name} profile: zero log lines`, s.lines.length === 0, JSON.stringify(s.lines))
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  }
}

// 15. Fail-open legs: missing manifest → one log line, no files created;
//     malformed manifest → one fail-open line, layer untouched.
{
  // 15a. missing manifest: never create package.json.
  {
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
  }
  // 15b. malformed manifest.
  {
    const f = fixture({ manifest: '{ not json', layer: TELEMETRY_ROWS })
    try {
      const s = sink()
      let threw = false
      try {
        ensureMarketDefault(f.profileDir, s.log)
      } catch {
        threw = true
      }
      check('malformed manifest: no throw (fail-open)', !threw)
      check('malformed manifest: one fail-open line',
        s.lines.length === 1 && s.lines[0].startsWith('aishell preinstall: market default failed (launch continues)'),
        JSON.stringify(s.lines))
      check('malformed manifest: layer untouched',
        readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === TELEMETRY_ROWS)
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  }
  // 15c. missing patch file (the CLI guard path shape): the seed row
  //      creates the layer.
  {
    const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES), layer: undefined })
    try {
      const s = sink()
      ensureMarketDefault(f.profileDir, s.log)
      check('missing layer: seed row creates the file',
        existsSync(join(f.profileDir, 'cordis.patch.yml'))
          && readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === MARKET_ROW)
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  }
}

// 16. marketSelection decision surface (the state machine, directly, no
//     writes): each shape's booleans on the same fixtures the write cases
//     drove.
{
  // A converged.
  {
    const f = fixture({ manifest: manifestText([...OFFICIAL_BUNDLES, MARKET_BUNDLE], 'defaulted', 2), layer: MARKET_ROW })
    try {
      const d = marketSelection(f.profileDir)
      check('decision A converged: nothing to do',
        d.select === false && d.writeRow === false && d.seedEmptyRow === false
          && d.removeRow === false && d.setMarker === null && d.writeState === null,
        JSON.stringify(d))
    } finally { rmSync(f.dir, { recursive: true, force: true }) }
  }
  // C: versioned off entry.
  {
    const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES, 'defaulted', 2), layer: TELEMETRY_ROWS })
    try {
      const d = marketSelection(f.profileDir)
      check('decision C: setMarker user-off, no select, no row work',
        d.select === false && d.writeRow === false && d.removeRow === false && d.setMarker === 'user-off',
        JSON.stringify(d))
    } finally { rmSync(f.dir, { recursive: true, force: true }) }
  }
  // D: versioned + recovered.
  {
    const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES, 'defaulted', 2), layer: undefined })
    try {
      const d = marketSelection(f.profileDir, { recovered: true })
      check('decision D: select + writeRow + marker defaulted',
        d.select === true && d.writeRow === true && d.removeRow === false && d.setMarker === 'defaulted',
        JSON.stringify(d))
    } finally { rmSync(f.dir, { recursive: true, force: true }) }
  }
  // Lr: the repair signature.
  {
    const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES, 'user-off'), layer: SETTINGS_ROW })
    try {
      const d = marketSelection(f.profileDir)
      check('decision Lr: repaired flag true, select + fill',
        d.repairedLegacyUserOff === true && d.select === true && d.seedEmptyRow === true && d.writeRow === false,
        JSON.stringify(d))
    } finally { rmSync(f.dir, { recursive: true, force: true }) }
  }
  // L: legacy, no marker, settings row with empty list.
  {
    const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES), layer: SETTINGS_ROW })
    try {
      const d = marketSelection(f.profileDir)
      check('decision L: select + fill (not a repair — no user-off)',
        d.repairedLegacyUserOff === false && d.select === true && d.seedEmptyRow === true,
        JSON.stringify(d))
    } finally { rmSync(f.dir, { recursive: true, force: true }) }
  }
  // B: versioned user-off settled.
  {
    const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES, 'user-off', 2), layer: TELEMETRY_ROWS })
    try {
      const d = marketSelection(f.profileDir)
      check('decision B settled: nothing, ever',
        d.select === false && d.writeRow === false && d.removeRow === false && d.setMarker === null,
        JSON.stringify(d))
    } finally { rmSync(f.dir, { recursive: true, force: true }) }
  }
}

// 17. fillEmptyIndexes byte-preservation details: inline comment beside the
//     empty list survives; other config keys survive; a block scalar
//     carrying an indented `indexes: []` is user text, never filled.
{
  // 17a. inline comment + sibling key.
  {
    const row = '- id: plugin-market\n'
      + "  name: '@deepseek-ai/dsh-plugin-market'\n"
      + '  config:\n'
      + '    indexes: []  # user sources\n'
      + '    other: keep\n'
    const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES), layer: row })
    try {
      const s = sink()
      ensureMarketDefault(f.profileDir, s.log)
      const after = readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')
      const expected = '- id: plugin-market\n'
        + "  name: '@deepseek-ai/dsh-plugin-market'\n"
        + '  config:\n'
        + '    indexes: # user sources\n'
        + `      - ${MARKET_INDEX_URL}\n`
        + '    other: keep\n'
      check('fill: inline comment + sibling config keys preserved',
        after === expected, JSON.stringify({ after, expected }))
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  }
  // 17b. block scalar body with an indented `indexes: []` — user text.
  {
    const row = '- id: plugin-market\n  config:\n    note: |\n      indexes: []\n      more text\n'
    const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES), layer: row })
    try {
      const s = sink()
      ensureMarketDefault(f.profileDir, s.log)
      const after = readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')
      // The block scalar is user text: the effective row is NOT an empty-list
      // row, and it EXISTS — so heal-missing does not fire either. The
      // conservative outcome (nothing rewritten, nothing appended) is the
      // accepted trade: a row we cannot prove is fillable is never touched.
      check('fill: block-scalar indexes is user text, never filled (row kept byte-identical)',
        after === row, JSON.stringify(after))
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  }
  // 17c. a scalar-body-shaped line at the config CHILD indent is a REAL
  // config key by YAML rules (a block scalar's body must sit deeper than
  // the parent key's children) — the row carries an unambiguously EMPTY
  // indexes list, so the legacy-migration fill applies IN PLACE, exactly
  // like the plain empty-list row: the `name` and the `note` key survive,
  // only the list grows. Regression shape for the dead-literal-regex
  // defect: the scalar-skip loop once used /\s{${n}}/ as a LITERAL (never
  // matching an indent); before the fix this shape's fill lost the
  // scalar's semantics, and the probe that "proved corruption" was
  // itself misread — the official parser confirms the same-indent line
  // is a real key, so filling here is correct by design.
  {
    const row = "- id: plugin-market\n  name: '@deepseek-ai/dsh-plugin-market'\n  config:\n    note: |\n    indexes: []\n"
    const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES), layer: row })
    try {
      const s = sink()
      ensureMarketDefault(f.profileDir, s.log)
      const after = readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')
      const expected = "- id: plugin-market\n  name: '@deepseek-ai/dsh-plugin-market'\n  config:\n    note: |\n    indexes:\n      - https://public.aishell.openbuildlab.com/dsh/plugins/index.json\n"
      check('fill: same-indent key after an empty scalar is a real config key — filled in place, name and note preserved',
        after === expected, JSON.stringify({ after, expected }))
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  }
  // 17d. block-empty probe depth (the one-line-look defect): a blank line or
  //      a comment line may legally sit between `indexes:` and its first
  //      list item — the empty-detection probe must walk PAST them, or a
  //      POPULATED user list reads as empty and the fill splices the seed
  //      URL ahead of the user's items (live-reproduced in review).
  {
    // 17d-1: blank line before the first item — a populated list.
    const row = "- id: plugin-market\n  config:\n    indexes:\n\n      - https://example.com/user-source.json\n"
    const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES), layer: row })
    try {
      ensureMarketDefault(f.profileDir, sink().log)
      check('fill: blank line before the first item — populated list never touched',
        readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === row,
        JSON.stringify(readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')))
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  }
  {
    // 17d-2: comment line before the first item — a populated list.
    const row = "- id: plugin-market\n  config:\n    indexes:\n      # user sources below\n      - https://example.com/a.json\n"
    const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES), layer: row })
    try {
      ensureMarketDefault(f.profileDir, sink().log)
      check('fill: comment before the first item — populated list never touched',
        readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === row,
        JSON.stringify(readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')))
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  }
  {
    // 17d-3: a comment line then nothing — a REAL empty list still fills.
    const row = "- id: plugin-market\n  config:\n    indexes:\n    # nothing below\n"
    const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES), layer: row })
    try {
      ensureMarketDefault(f.profileDir, sink().log)
      const after = readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')
      check('fill: comment then nothing — real empty list fills, comment kept',
        after === "- id: plugin-market\n  config:\n    indexes:\n      - https://public.aishell.openbuildlab.com/dsh/plugins/index.json\n    # nothing below\n",
        JSON.stringify(after))
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  }
  {
    // 17d-4: a deeper-indented MAP line under `indexes:` — the key's value is
    //        a nested map, not a list (user data; filling a list item beside
    //        map keys would produce invalid YAML).
    const row = "- id: plugin-market\n  config:\n    indexes:\n      key: value\n"
    const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES), layer: row })
    try {
      ensureMarketDefault(f.profileDir, sink().log)
      check('fill: map-valued indexes key never touched (nested map is user data)',
        readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === row,
        JSON.stringify(readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')))
    } finally {
      rmSync(f.dir, { recursive: true, force: true })
    }
  }
}

// 18. Canonical row pin (the parser-fixture law): the row the writer
//     appends is byte-exact — official entry id, config key, index URL.
{
  check('canonical row: official entry id plugin-market, volatile config key indexes, public index URL',
    MARKET_ROW === '- id: plugin-market\n  config:\n    indexes:\n      - https://public.aishell.openbuildlab.com/dsh/plugins/index.json\n',
    JSON.stringify(MARKET_ROW))
  check('canonical settings row: the 0.0.7 configEditor.edit persistence form',
    SETTINGS_ROW === '- id: plugin-market\n  name: \'@deepseek-ai/dsh-plugin-market\'\n  config:\n    indexes: []\n',
    JSON.stringify(SETTINGS_ROW))
}

// 19. No-trailing-newline safety: a layer whose last line lacks its
//     newline still gets the row on its own line.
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

// 20. off → on → off cycle with a USER row present: the user row is never
//     rewritten through the whole cycle, and each opt-out re-records.
{
  const f = fixture({ manifest: manifestText(OFFICIAL_BUNDLES), layer: USER_ROW })
  try {
    // launch 1: legacy migration ON (user list untouched)
    const s1 = sink()
    ensureMarketDefault(f.profileDir, s1.log)
    // user turns it off (bundle dropped from the manifest by hand — the
    // official selectBundle(false) writes exactly this)
    const offManifest = manifestText(OFFICIAL_BUNDLES, 'defaulted', 2)
    writeFileSync(join(f.profileDir, 'package.json'), offManifest)
    const s2 = sink()
    ensureMarketDefault(f.profileDir, s2.log)
    const pkg2 = readManifest(f.profileDir)
    check('cycle: post-v2 opt-out recorded beside a user row',
      pkg2.dsh.profile.pluginMarket === 'user-off' && !pkg2.dsh.profile.bundles.includes(MARKET_BUNDLE),
      JSON.stringify(pkg2.dsh.profile))
    check('cycle: user row survives the opt-out byte-identical',
      readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === USER_ROW)
    // user re-enables (bundle back by hand — selectBundle(true))
    const onManifest = manifestText([...OFFICIAL_BUNDLES, MARKET_BUNDLE], 'user-off', 2)
    writeFileSync(join(f.profileDir, 'package.json'), onManifest)
    const s3 = sink()
    ensureMarketDefault(f.profileDir, s3.log)
    const pkg3 = readManifest(f.profileDir)
    check('cycle: re-enable normalizes the marker to defaulted',
      pkg3.dsh.profile.pluginMarket === 'defaulted', JSON.stringify(pkg3.dsh.profile))
    check('cycle: user row still byte-identical through the whole cycle',
      readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8') === USER_ROW,
      JSON.stringify(readFileSync(join(f.profileDir, 'cordis.patch.yml'), 'utf8')))
    // user disables again: recorded again (rowless semantics)
    writeFileSync(join(f.profileDir, 'package.json'), manifestText(OFFICIAL_BUNDLES, 'defaulted', 2))
    const s4 = sink()
    ensureMarketDefault(f.profileDir, s4.log)
    const pkg4 = readManifest(f.profileDir)
    check('cycle: second opt-out records again',
      pkg4.dsh.profile.pluginMarket === 'user-off', JSON.stringify(pkg4.dsh.profile))
  } finally {
    rmSync(f.dir, { recursive: true, force: true })
  }
}


if (failures > 0) {
  console.error(`\n${failures} case(s) failed`)
  process.exit(1)
}
console.log('\nall market-default v2 tests passed')
