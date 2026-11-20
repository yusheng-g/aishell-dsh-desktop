#!/usr/bin/env node
/**
 * Unit tests for writeDeployPostureRow (the launch-declared posture row,
 * 2026-11-20; security-revised the same day: the posture travels as a
 * LITERAL from the launcher, never through an env-reading expression —
 * an agent that can reach process.env must not be able to steer the
 * cloud permission posture).
 *
 * Run: node builder/preinstall/test-deploy-posture-row.mjs
 * Self-asserting: prints one line per case, exits non-zero on any failure.
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeDeployPostureRow } from './aishell-preinstall.mjs'

let failures = 0

function check(name, condition, evidence) {
  if (condition) {
    console.log(`PASS ${name}`)
  } else {
    failures += 1
    console.error(`FAIL ${name}${evidence === undefined ? '' : `\n  ${evidence}`}`)
  }
}

function run(input, declared) {
  const dir = mkdtempSync(join(tmpdir(), 'deploy-posture-test-'))
  const patchPath = join(dir, 'cordis.patch.yml')
  try {
    writeFileSync(patchPath, input)
    writeDeployPostureRow(patchPath, declared)
    return readFileSync(patchPath, 'utf8')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const rowOf = (mode) => '- id: aishell-deploy\n'
  + '  # Distribution-owned: the launch (aishell --huaweicloud-permission\n'
  + '  # <read-only|read-write>) declared this posture; written before the\n'
  + '  # Host booted. Replaces any earlier declaration.\n'
  + `  config:\n    startupPosture: ${mode}\n`

// 1. null declaration = no-op: the launch declared nothing; the plugin's
//    own default must apply untouched.
{
  const before = '- id: other\n  disabled: true\n'
  const after = run(before, null)
  check('null declaration: file untouched', after === before, after)
}

// 2. invalid declaration = no-op (never write a string we do not recognize).
{
  const before = '- id: other\n  disabled: true\n'
  const after = run(before, 'read-write!!')
  check('invalid declaration: file untouched', after === before, after)
}

// 3. read_write declaration lands exactly once with the literal value.
{
  const out = run('[]\n', 'read_write')
  check('read_write: row appended exactly once', out.includes(rowOf('read_write')) && out.indexOf(rowOf('read_write')) === out.lastIndexOf(rowOf('read_write')), out)
  check('read_write: literal value, no env expression', out.includes('startupPosture: read_write') && !out.includes('!!js') && !out.includes('HW_DEFAULT_PERMISSION'), out)
}

// 4. read_only declaration (explicit safe direction) lands too.
{
  const out = run('[]\n', 'read_only')
  check('read_only: row lands', out.includes('startupPosture: read_only'), out)
}

// 5. other rows preserved byte-for-byte.
{
  const other = '- id: session-telemetry-otel\n  disabled: true\n- id: ui-settings-general\n  config:\n    welcomeNoticeVersion: "2026-09-28.1"\n'
  const out = run(other, 'read_write')
  check('other rows preserved', out.includes(other), out)
}

// 6. idempotence: a second run with the same declaration is byte-silent.
{
  const dir = mkdtempSync(join(tmpdir(), 'deploy-posture-test-'))
  const patchPath = join(dir, 'cordis.patch.yml')
  try {
    writeFileSync(patchPath, '- id: session-telemetry-otel\n  disabled: true\n')
    writeDeployPostureRow(patchPath, 'read_write')
    const before = readFileSync(patchPath, 'utf8')
    writeDeployPostureRow(patchPath, 'read_write')
    const after = readFileSync(patchPath, 'utf8')
    check('idempotent: canonical layer costs zero writes', before === after)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// 7. an earlier declaration is REPLACED by the new one (the launch is the
//    posture authority for the profile it boots).
{
  const drifted = rowOf('read_only')
  const out = run(drifted, 'read_write')
  check('earlier declaration replaced whole', out.includes(rowOf('read_write')) && !out.includes('startupPosture: read_only'), out)
}

// 8. a drifted extra-key row (user-authored config) is replaced whole.
{
  const extra = '- id: aishell-deploy\n  config:\n    startupPosture: read_write\n    defaultRegion: cn-north-4\n'
  const out = run(extra, 'read_only')
  check('extra-key row replaced whole', out.includes('startupPosture: read_only') && !out.includes('defaultRegion'), out)
}

process.exit(failures === 0 ? 0 : 1)
