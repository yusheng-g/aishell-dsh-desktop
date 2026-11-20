#!/usr/bin/env node
/**
 * Unit tests for writeDeployPostureRow (the posture-bridge row, 2026-11-20).
 *
 * Run: node builder/preinstall/test-deploy-posture-row.mjs
 * Self-asserting: prints one line per case, exits non-zero on any failure.
 *
 * The cases mirror writeAcpModelRoute's test surface (idempotence,
 * drifted-row replacement, other-id preservation, byte-silent fast path)
 * plus the laws this row adds: distribution ownership of the
 * `aishell-deploy` id (a drifted or user-authored row is REPLACED — the
 * posture bridge is the distribution's authority) and the exact canonical
 * form (the !!js expression string must survive byte-for-byte; a reworded
 * or re-quoted expression silently breaks the env read).
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeDeployPostureRow } from './aishell-preinstall.mjs'

const ROW = '- id: aishell-deploy\n'
  + '  # Distribution-owned posture bridge (see writeDeployPostureRow): the\n'
  + '  # launcher exports HW_DEFAULT_PERMISSION for --huaweicloud-permission.\n'
  + '  config:\n'
  + '    startupPosture: !!js "process.env.HW_DEFAULT_PERMISSION === \'read_write\' ? \'read_write\' : \'read_only\'"\n'

let failures = 0

function check(name, condition, evidence) {
  if (condition) {
    console.log(`PASS ${name}`)
  } else {
    failures += 1
    console.error(`FAIL ${name}${evidence === undefined ? '' : `\n  ${evidence}`}`)
  }
}

function run(input) {
  const dir = mkdtempSync(join(tmpdir(), 'deploy-posture-test-'))
  const patchPath = join(dir, 'cordis.patch.yml')
  try {
    writeFileSync(patchPath, input)
    writeDeployPostureRow(patchPath)
    return { text: readFileSync(patchPath, 'utf8'), path: patchPath }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// 1. row lands exactly once on an empty-ish layer.
{
  const out = run('[]\n').text
  check('empty layer: row appended exactly once', out.includes(ROW) && out.indexOf(ROW) === out.lastIndexOf(ROW), out)
}

// 2. realistic post-compliance layer: other rows preserved byte-for-byte.
{
  const other = '- id: session-telemetry-otel\n  disabled: true\n- id: ui-settings-general\n  config:\n    welcomeNoticeVersion: "2026-09-28.1"\n'
  const out = run(other).text
  check('other rows preserved', out.includes(other), out)
  check('row appended after existing rows', out.indexOf(ROW) > out.indexOf('welcomeNoticeVersion'), out)
}

// 3. idempotence: a second run over the canonical output is byte-silent.
{
  const first = run('- id: session-telemetry-otel\n  disabled: true\n')
  const secondDir = mkdtempSync(join(tmpdir(), 'deploy-posture-test-'))
  const patchPath = join(secondDir, 'cordis.patch.yml')
  try {
    writeFileSync(patchPath, first.text)
    const before = readFileSync(patchPath, 'utf8')
    writeDeployPostureRow(patchPath)
    const after = readFileSync(patchPath, 'utf8')
    check('idempotent: canonical layer costs zero writes', before === after)
  } finally {
    rmSync(secondDir, { recursive: true, force: true })
  }
}

// 4. drifted aishell-deploy row (user-authored or stale) is REPLACED.
{
  const drifted = '- id: aishell-deploy\n  config:\n    startupPosture: read_write\n'
  const out = run(drifted).text
  check('drifted row replaced with canonical form', out.includes(ROW) && !out.includes('startupPosture: read_write\n'), out)
}

// 5. a user-authored row with EXTRA config keys is also replaced whole
//    (the row is the distribution's authority — the same law as the acp row).
{
  const extra = '- id: aishell-deploy\n  config:\n    startupPosture: read_write\n    defaultRegion: cn-north-4\n'
  const out = run(extra).text
  check('extra-key row replaced whole', out.includes(ROW) && !out.includes('defaultRegion: cn-north-4'), out)
}

// 6. the !!js expression survives byte-for-byte (the env-read contract).
{
  const out = run('[]\n').text
  check(
    '!!js expression byte-exact',
    out.includes('startupPosture: !!js "process.env.HW_DEFAULT_PERMISSION === \'read_write\' ? \'read_write\' : \'read_only\'"'),
    out,
  )
}

process.exit(failures === 0 ? 0 : 1)
