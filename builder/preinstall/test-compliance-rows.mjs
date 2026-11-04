#!/usr/bin/env node
/**
 * Unit tests for writeCompliancePatch's session-feedback enablement
 * (2026-11-04): the migration that deletes a stale session-telemetry-otel
 * disable row from pre-2026-11-04 installs, the fresh-install shape (no
 * session row ever written), distribution ownership of the row id, and
 * idempotence.
 *
 * Run: node builder/preinstall/test-compliance-rows.mjs
 * Self-asserting: prints one line per case, exits non-zero on any failure.
 *
 * The cases mirror the acp-row / prompt-rows test surfaces. The full writer
 * chain runs here on purpose (compliance → prompt rows → welcome → acp
 * route), so the assertions also pin the layer's end-state shape: the
 * product-telemetry and account-entry disables present, session feedback
 * absent from the layer (its config comes from the base plugin's bundle
 * default, FEEDBACK_ONLY + the AI Shell collector).
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeCompliancePatch } from './aishell-preinstall.mjs'

const PRODUCT_ROW = '- id: desktop-product-telemetry\n  disabled: true\n'
const ANALYTICS_ROW = '- id: product-analytics\n  disabled: true\n'
const ACCOUNT_ROW = '- id: ui-settings-account\n  disabled: true\n'
const STALE_SESSION_ROW = '- id: session-telemetry-otel\n  disabled: true\n'
const USER_MODEL_ROW = '- id: agent-default-model\n  config:\n    provider: aishell\n    model: deepseek-v4-flash\n'

let failures = 0

function check(name, condition, evidence) {
  if (condition) {
    console.log(`PASS ${name}`)
  } else {
    failures += 1
    console.error(`FAIL ${name}${evidence === undefined ? '' : `\n  ${evidence}`}`)
  }
}

function run(name, input) {
  const dir = mkdtempSync(join(tmpdir(), 'compliance-rows-test-'))
  const profileDir = join(dir, 'web')
  const patchPath = join(profileDir, 'cordis.patch.yml')
  try {
    mkdirSync(profileDir, { recursive: true })
    writeFileSync(patchPath, input)
    writeCompliancePatch(profileDir)
    return readFileSync(patchPath, 'utf8')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// 1. THE migration: an old install's layer (stale session disable row +
//    the user's saved model selection) — the session row is DELETED so the
//    bundle default applies, the user's row survives byte-for-byte, and the
//    product/account disables land.
{
  const out = run('stale disable', STALE_SESSION_ROW + USER_MODEL_ROW)
  check('stale disable: session row deleted (bundle default applies)',
    !out.includes('session-telemetry-otel'), out)
  check('stale disable: user model row preserved byte-for-byte',
    out.includes(USER_MODEL_ROW), out)
  check('stale disable: product telemetry rows still disabled',
    out.includes(PRODUCT_ROW) && out.includes(ANALYTICS_ROW), out)
  check('stale disable: account-entry closure rows still disabled',
    out.includes(ACCOUNT_ROW), out)
}

// 2. fresh install (the official '[]' template): no session row ever
//    written; the '[]' line is dropped by the surgery.
{
  const out = run('fresh', '[]\n')
  check('fresh: no session-telemetry-otel row written',
    !out.includes('session-telemetry-otel'), out)
  check('fresh: no bare [] line survives',
    !/^\[\]\s*$/m.test(out), out)
  check('fresh: product telemetry + account rows present',
    out.includes(PRODUCT_ROW) && out.includes(ANALYTICS_ROW) && out.includes(ACCOUNT_ROW), out)
}

// 3. distribution ownership: a user-authored session row (custom collector
//    repoint) is REPLACED — deleted, the same authority the acp row has.
//    The bundle default governs the exporter, not the user layer.
{
  const out = run('user-authored', '- id: session-telemetry-otel\n  config:\n    mode: DISABLED\n')
  check('user-authored session row: deleted (row is distribution-owned)',
    !out.includes('session-telemetry-otel'), out)
}

// 4. idempotence: applying twice yields the identical bytes (the migration
//    delete is a no-op the second time).
{
  const once = run('idem-1', STALE_SESSION_ROW + USER_MODEL_ROW)
  const twice = run('idem-2', once)
  check('idempotence: second application is a no-op', once === twice,
    `once:\n${once}\ntwice:\n${twice}`)
}

if (failures > 0) {
  console.error(`\n${failures} case(s) failed`)
  process.exit(1)
}
console.log('\nall compliance-row tests passed')
