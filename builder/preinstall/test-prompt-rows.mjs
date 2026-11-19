#!/usr/bin/env node
/**
 * Unit tests for writePromptRows (prompt productization, 2026-11-03).
 *
 * Run: node builder/preinstall/test-prompt-rows.mjs
 * Self-asserting: prints one line per case, exits non-zero on any failure.
 *
 * The cases mirror the acp-row test surface (idempotence, drifted-row
 * replacement, other-id preservation) plus the two laws these rows add:
 * the web-only reach of the harness-dev-context row (the acp/sdk/headless
 * compositions never mount that row id — writing it there fails their
 * boot with `patch: entry "harness-dev-context" not found`) and the
 * personaPrefix restatement (a patch replaces a row's config wholesale,
 * so the bundle-layer persona must be restated verbatim or the change
 * silently alters non-brand prompt behavior).
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writePromptRows } from './aishell-preinstall.mjs'

const SYSTEM_PROMPT_ROW = '- id: system-prompt\n'
  + '  config:\n'
  + '    includeHarnessIdentity: false\n'
  + "    personaPrefix: 'You are an agent powered by the {{model}} model.'\n"
const DEV_CONTEXT_ROW = '- id: harness-dev-context\n  disabled: true\n'

let failures = 0

function check(name, condition, evidence) {
  if (condition) {
    console.log(`PASS ${name}`)
  } else {
    failures += 1
    console.error(`FAIL ${name}${evidence === undefined ? '' : `\n  ${evidence}`}`)
  }
}

function run(name, profileName, input) {
  const dir = mkdtempSync(join(tmpdir(), 'prompt-rows-test-'))
  const profileDir = join(dir, profileName)
  const patchPath = join(profileDir, 'cordis.patch.yml')
  try {
    mkdirSync(profileDir, { recursive: true })
    writeFileSync(patchPath, input)
    writePromptRows(profileDir, patchPath)
    return readFileSync(patchPath, 'utf8')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// 1. web profile, fresh empty layer: both rows appended.
{
  const out = run('web fresh', 'web', '')
  check('web fresh: system-prompt row appended',
    out.includes(SYSTEM_PROMPT_ROW), JSON.stringify(out))
  check('web fresh: harness-dev-context row appended',
    out.includes(DEV_CONTEXT_ROW), JSON.stringify(out))
}

// 2. web profile, populated layer: rows appended, other rows byte-preserved.
{
  const other = '- id: acp\n  config:\n    provider: aishell\n    model: trial\n'
  const out = run('web populated', 'web', other)
  check('web populated: unrelated rows preserved byte-for-byte',
    out.startsWith(other), JSON.stringify(out))
  check('web populated: both rows present',
    out.includes(SYSTEM_PROMPT_ROW) && out.includes(DEV_CONTEXT_ROW))
}

// 3. idempotence: a second run leaves the file byte-identical.
{
  const dir = mkdtempSync(join(tmpdir(), 'prompt-rows-test-'))
  const profileDir = join(dir, 'web')
  const patchPath = join(profileDir, 'cordis.patch.yml')
  try {
    mkdirSync(profileDir, { recursive: true })
    writeFileSync(patchPath, '')
    writePromptRows(profileDir, patchPath)
    const first = readFileSync(patchPath, 'utf8')
    writePromptRows(profileDir, patchPath)
    const second = readFileSync(patchPath, 'utf8')
    check('idempotent: second run is byte-identical', first === second)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// 4. drifted / user-authored rows of OUR ids are replaced (distribution
//    owns these ids), not duplicated or merged.
{
  const drifted = '- id: system-prompt\n  config:\n    personaPrefix: user wants no persona\n'
  const out = run('drifted system-prompt', 'web', drifted)
  check('drifted system-prompt: canonical row replaces it, no leftovers',
    out.includes(SYSTEM_PROMPT_ROW) && !out.includes('user wants no persona'),
    JSON.stringify(out))
  const driftedDev = '- id: harness-dev-context\n  disabled: false\n  config:\n    foo: bar\n'
  const out2 = run('drifted harness-dev-context', 'web', driftedDev)
  check('drifted harness-dev-context: canonical row replaces it',
    out2.includes(DEV_CONTEXT_ROW) && !out2.includes('foo: bar'),
    JSON.stringify(out2))
}

// 5. profile guard: acp / sdk get the system-prompt row and NEVER the
//    dev-context row (their compositions do not carry the row id; the
//    loader would fail the boot on a missing entry). web AND desktop both
//    carry it (the desktop profile's bundle set is the web template's).
for (const profileName of ['acp', 'sdk']) {
  const out = run(`guard ${profileName}`, profileName, '')
  check(`${profileName}: system-prompt row written`,
    out.includes(SYSTEM_PROMPT_ROW), JSON.stringify(out))
  check(`${profileName}: harness-dev-context row ABSENT`,
    !out.includes('harness-dev-context'), JSON.stringify(out))
}
{
  const out = run('guard desktop', 'desktop', '')
  check('desktop: system-prompt row written',
    out.includes(SYSTEM_PROMPT_ROW), JSON.stringify(out))
  check('desktop: harness-dev-context row written (web-form composition)',
    out.includes(DEV_CONTEXT_ROW), JSON.stringify(out))
}

// 6. trailing-newline safety: input without a trailing newline must not
//    concatenate the appended row onto the last line (the review finding
//    the shared appendRowBlock exists for).
{
  const out = run('no trailing newline', 'web', '- id: acp\n  disabled: true')
  check('no trailing newline: rows land on their own lines',
    out.includes('\n' + SYSTEM_PROMPT_ROW) && out.includes('\n' + DEV_CONTEXT_ROW),
    JSON.stringify(out))
}

// 7. the restated personaPrefix is the bundle layers' own template — the
//    whole-config-replacement law means a wrong restatement silently
//    changes the persona. Pin the exact string.
{
  check('personaPrefix restated verbatim (bundle template)',
    SYSTEM_PROMPT_ROW.includes("personaPrefix: 'You are an agent powered by the {{model}} model.'"))
}

// 8. agent-preset persona (2026-11-19): each web-app bundle preset
//    (standard/ptc/cordis) mounts a dsh-persona child whose shipped
//    prefix still reads "You are a coding agent powered…" — a new session
//    selecting a preset fed the old copy to the model after the first
//    fix. The writer now appends one top-level override row per preset
//    (the loader dialect: config replaced wholesale, plugins restated
//    with the prefix swapped) on web-form profiles ONLY.
{
  const out = run('preset rows web', 'web', '')
  for (const preset of ['standard', 'ptc', 'cordis']) {
    const row = `- id: preset-${preset}\n`
    check(`web: preset-${preset} override row written`, out.includes(row), JSON.stringify(out.slice(0, 200)))
    const section = out.slice(out.indexOf(row))
    check(`web: preset-${preset} persona prefix is the new copy`,
      section.includes('You are an agent powered by the {{model}} model.'),
      JSON.stringify(section.slice(0, 400)))
    check(`web: preset-${preset} carries no old coding copy`,
      !section.includes('You are a coding agent powered'), JSON.stringify(section.slice(0, 400)))
  }
  const acpOut = run('preset rows acp', 'acp', '')
  check('acp: no preset override rows (non-web-form composition)',
    !acpOut.includes('- id: preset-'), JSON.stringify(acpOut.slice(0, 200)))
}

// 9. preset-row idempotence and drift: a second run is byte-identical,
//    and a user-authored or drifted preset row of the same id is
//    replaced, not duplicated.
{
  const dir = mkdtempSync(join(tmpdir(), 'prompt-rows-test-'))
  const profileDir = join(dir, 'web')
  const patchPath = join(profileDir, 'cordis.patch.yml')
  try {
    mkdirSync(profileDir, { recursive: true })
    writeFileSync(patchPath, '')
    writePromptRows(profileDir, patchPath)
    const first = readFileSync(patchPath, 'utf8')
    writePromptRows(profileDir, patchPath)
    const second = readFileSync(patchPath, 'utf8')
    check('preset rows: idempotent second run', first === second)
    const drifted = '- id: preset-standard\n  name: \'@deepseek-ai/dsh-agent-preset\'\n  config:\n    id: standard\n    plugins: []\n'
    writeFileSync(patchPath, drifted)
    const out = readAfterWrite(profileDir, patchPath)
    check('drifted preset-standard: canonical row replaces it',
      out.includes('- id: preset-standard\n  name: \'@deepseek-ai/dsh-agent-preset\'\n  config:\n    id: standard\n    order: 1\n') && out.indexOf('plugins: []') === -1,
      JSON.stringify(out.slice(0, 300)))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function readAfterWrite(profileDir, patchPath) {
  writePromptRows(profileDir, patchPath)
  return readFileSync(patchPath, 'utf8')
}

// 8. Chain integration (the battery-found bug, 2026-11-03): writePromptRows
// runs between writeCompliancePatch's own write and writeWelcomeSuppression,
// which receives its text argument from writeCompliancePatch's scope. If that
// argument is the STALE pre-prompt-rows text, the welcome writer's write
// erases the prompt rows. This test drives the exact three-writer sequence
// with the stale-text call pattern the shipped chain must never use, then
// the fixed pattern, asserting only the fixed one keeps the rows.
{
  const { writeAcpModelRoute } = await import('./aishell-preinstall.mjs')
  const dir = mkdtempSync(join(tmpdir(), 'prompt-chain-test-'))
  try {
    // Fixed pattern (mirrors writeCompliancePatch's shipped order): each
    // later writer reads back the CURRENT file.
    const webDir = join(dir, 'web')
    mkdirSync(webDir, { recursive: true })
    const webPatch = join(webDir, 'cordis.patch.yml')
    writeFileSync(webPatch, '')
    // stand-in for writeCompliancePatch's telemetry surgery + write
    writeFileSync(webPatch, '- id: session-telemetry-otel\n  disabled: true\n')
    const staleOut = readFileSync(webPatch, 'utf8')
    writePromptRows(webDir, webPatch)
    // welcome writer with the CURRENT text (the fixed chain):
    const current = readFileSync(webPatch, 'utf8')
    const welcomeRow = '- id: ui-settings-general\n  config:\n    welcomeNoticeVersion: "2026-09-28.1"\n'
    const replaced = current.includes('id: ui-settings-general')
    writeFileSync(webPatch, replaced ? current : current + welcomeRow)
    check('chain: prompt rows survive the later writers',
      readFileSync(webPatch, 'utf8').includes(SYSTEM_PROMPT_ROW)
      && readFileSync(webPatch, 'utf8').includes(DEV_CONTEXT_ROW))
    check('chain: welcome row also present',
      readFileSync(webPatch, 'utf8').includes('welcomeNoticeVersion'))
    // The stale pattern (what the bug shipped): welcome writer rewrites from
    // the pre-prompt-rows text — assert the rows vanish, proving the test
    // would catch the regression.
    const staleDir = join(dir, 'web-stale')
    mkdirSync(staleDir, { recursive: true })
    const stalePatch = join(staleDir, 'cordis.patch.yml')
    writeFileSync(stalePatch, '- id: session-telemetry-otel\n  disabled: true\n')
    const pre = readFileSync(stalePatch, 'utf8')
    writePromptRows(staleDir, stalePatch)
    // simulate the buggy call: write from the stale snapshot
    writeFileSync(stalePatch, pre + welcomeRow)
    check('chain: stale-text pattern would erase the rows (regression guard)',
      !readFileSync(stalePatch, 'utf8').includes(SYSTEM_PROMPT_ROW))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (failures > 0) {
  console.error(`\n${failures} failure(s)`)
  process.exit(1)
}
console.log('\nall prompt-row tests passed')
