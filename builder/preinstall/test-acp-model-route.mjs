#!/usr/bin/env node
/**
 * Unit tests for writeAcpModelRoute (ACP pathway task, 2026-10-29).
 *
 * Run: node builder/preinstall/test-acp-model-route.mjs
 * Self-asserting: prints one line per case, exits non-zero on any failure.
 *
 * The cases mirror the compliance-writer's test surface (idempotence,
 * drifted-row replacement, other-id preservation) plus the two laws this
 * row adds: distribution ownership of the `acp` id (a user-authored acp
 * row is REPLACED — the route is the distribution's authority) and the
 * profile guard (the row is written for the acp profile only, so the web
 * profile never sees it).
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeAcpModelRoute } from './aishell-preinstall.mjs'

const ROW = '- id: acp\n  config:\n    provider: aishell\n    model: trial\n'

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
  const dir = mkdtempSync(join(tmpdir(), 'acp-route-test-'))
  const profileDir = join(dir, 'acp')
  const patchPath = join(profileDir, 'cordis.patch.yml')
  try {
    mkdirSync(profileDir, { recursive: true })
    writeFileSync(patchPath, input)
    writeAcpModelRoute(profileDir, patchPath)
    return readFileSync(patchPath, 'utf8')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// 1. empty layer ('[]') → row appended after the '[]' is dropped by the
//    caller? No — writeAcpModelRoute does NOT drop '[]' (the compliance
//    writer does, and it runs first in the same pipeline). An '[]'-only
//    layer therefore gains the row after the bare '[]' line: still invalid
//    YAML, which is why the caller order matters. What we assert here is
//    the raw surgery contract: the row lands exactly once.
{
  const out = run('empty', '[]\n')
  check('empty layer: row appended exactly once', out.includes(ROW) && out.indexOf(ROW) === out.lastIndexOf(ROW), out)
}

// 2. realistic post-compliance layer (no '[]', other rows present).
{
  const input = '- id: session-telemetry-otel\n  disabled: true\n- id: ui-settings-general\n  config:\n    welcomeNoticeVersion: "2026-09-28.1"\n'
  const out = run('realistic', input)
  check('realistic: row appended, other rows byte-preserved',
    out === input + ROW, out)
}

// 3. drifted acp row (wrong provider/model) → replaced with canonical.
{
  const input = '- id: session-telemetry-otel\n  disabled: true\n- id: acp\n  config:\n    provider: deepseek-official\n    model: deepseek-v4-flash\n- id: ui-settings-general\n  config:\n    welcomeNoticeVersion: "2026-09-28.1"\n'
  const expected = '- id: session-telemetry-otel\n  disabled: true\n' + ROW + '- id: ui-settings-general\n  config:\n    welcomeNoticeVersion: "2026-09-28.1"\n'
  const out = run('drifted', input)
  check('drifted acp row: replaced with canonical route', out === expected, out)
}

// 4. user-authored acp row → REPLACED (distribution owns the route).
{
  const input = '- id: acp\n  config:\n    provider: aishell\n    model: my-custom-model\n'
  const out = run('user-authored', input)
  check('user-authored acp row: replaced (route is distribution-owned)', out === ROW, out)
}

// 5. idempotence: applying twice yields the identical bytes.
{
  const input = '- id: session-telemetry-otel\n  disabled: true\n'
  const once = run('idem-1', input)
  const twice = run('idem-2', once)
  check('idempotence: second application is a no-op', once === twice, `once:\n${once}\ntwice:\n${twice}`)
}

// 7. no trailing newline (review finding 2026-10-29): the appended row must
// land on its OWN line, never concatenated onto the last row ('true- id:'),
// which would silently invalidate the whole user patch layer.
{
  const input = '- id: session-telemetry-otel\n  disabled: true'
  const out = run('no-trailing-newline', input)
  check('no-trailing-newline: row starts on a fresh line',
    out === input + '\n' + ROW, `got:\n${out}`)
}

// 6. non-acp profile → the function no-ops (the row must not leak into
//    web/desktop patch layers).
{
  const dir = mkdtempSync(join(tmpdir(), 'acp-route-test-'))
  try {
    const input = '- id: session-telemetry-otel\n  disabled: true\n'
    const patchPath = join(dir, 'web', 'cordis.patch.yml')
    mkdirSync(join(dir, 'web'), { recursive: true })
    writeFileSync(patchPath, input)
    writeAcpModelRoute(join(dir, 'web'), patchPath)
    const out = readFileSync(patchPath, 'utf8')
    check('non-acp profile: no row written', out === input, out)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (failures > 0) {
  console.error(`\n${failures} case(s) failed`)
  process.exit(1)
}
console.log('\nall cases passed')
