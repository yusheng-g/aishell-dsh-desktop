#!/usr/bin/env node
/**
 * Unit tests for builder/brand/asar-brand-swap.mjs (2026-11-23, the mac/win
 * brand-parity round): the rule-table contract (the data the afterPack hook
 * executes on every platform) and readPackedFile (the brand gate's stamp
 * reader).
 *
 * Run: node builder/brand/test-asar-brand-swap.mjs
 * Self-asserting: prints one line per case, exits non-zero on any failure.
 *
 * The full swap itself is validated at build time by design, not here: every
 * hard rule carries an exact expected count and a drift in EITHER direction
 * throws inside the hook, and the post-build brand gate re-audits the packed
 * archive with asar-brand-audit.mjs (mac/win have no verify.sh battery — the
 * gate IS their battery). What CAN rot silently between builds is the table's
 * own shape — a rule losing its expect, an insert losing its anchor, a
 * {{dist}} rule losing its template — which is what this file pins.
 *
 * readPackedFile runs against a real synthetic asar when the @electron/asar
 * package is discoverable (the keep worktree's pnpm store — the same
 * resolution the audit script uses); without it the asar leg skips with a
 * visible note (a fresh checkout without a prepared worktree must not go
 * red on an environment fact).
 */
import { existsSync, globSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { brandRules, brandInserts, readPackedFile } from './asar-brand-swap.mjs'

let failed = 0
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok' : 'FAIL'} - ${name}${ok || !detail ? '' : ` (${detail})`}`)
  if (!ok) failed++
}

// ---------- 1. rule-table contract ----------
check('brandRules is a non-empty array', Array.isArray(brandRules) && brandRules.length > 0)
check('brandInserts is an array', Array.isArray(brandInserts))
let shapeBad = []
for (const [i, r] of brandRules.entries()) {
  if (typeof r.find !== 'string' || r.find === '') shapeBad.push(`rule ${i}: empty find`)
  if (typeof r.replace !== 'string' || r.replace === '') shapeBad.push(`rule ${i}: empty replace`)
  if (!Number.isInteger(r.expect) || r.expect < 1) shapeBad.push(`rule ${i}: bad expect ${r.expect}`)
  if ((r.hard === true) === (r.soft === true)) shapeBad.push(`rule ${i}: exactly one of hard/soft required`)
  if (typeof r.path !== 'string' && typeof r.glob !== 'string') shapeBad.push(`rule ${i}: no path/glob`)
  if (typeof r.path === 'string' && !r.path.startsWith('dsh/node_modules/@deepseek-ai/')) shapeBad.push(`rule ${i}: path outside the dsh tree: ${r.path}`)
  if (r.platforms !== undefined && (!Array.isArray(r.platforms) || r.platforms.length === 0 || !r.platforms.every(p => typeof p === 'string' && p.length > 0))) shapeBad.push(`rule ${i}: platforms must be a non-empty string array`)
}
check(`all ${brandRules.length} rules well-formed`, shapeBad.length === 0, shapeBad.slice(0, 3).join('; '))
let insertBad = []
for (const [i, ins] of brandInserts.entries()) {
  if (typeof ins.anchor !== 'string' || ins.anchor === '') insertBad.push(`insert ${i}: empty anchor`)
  if (typeof ins.insert !== 'string' || ins.insert === '') insertBad.push(`insert ${i}: empty insert`)
  if (typeof ins.glob !== 'string' && typeof ins.path !== 'string') insertBad.push(`insert ${i}: no path/glob`)
}
check(`all ${brandInserts.length} inserts well-formed`, insertBad.length === 0, insertBad.slice(0, 3).join('; '))

const cuaWindows = brandRules.find(r => typeof r.path === 'string' && r.path.includes('@deepseek-ai/dsh-cua-windows/'))
check('the cua-windows rule declares its package platforms (win32, linux)', cuaWindows !== undefined && JSON.stringify(cuaWindows.platforms) === JSON.stringify(['win32', 'linux']))

// The {{dist}} stamp rules: the brand gate pins BOTH stamped files (dsh-acp
// agentInfo, dsh-llm attribution) to the running --dist; a third rule
// (agent({ name }) connection label) carries the template too. Losing any of
// them strands the gate's stamp leg — the gate would RED on a healthy build.
const distRules = brandRules.filter(r => (r.replace ?? '').includes('{{dist}}'))
check('exactly 3 {{dist}} stamp rules present (acp agentInfo, llm attribution, llm connection label)', distRules.length === 3, `got ${distRules.length}`)

// The gate reads the acp agentInfo literal in exactly this field order —
// the find-string of the stamp rule must keep name/title/version adjacent.
const acpStampRule = distRules.find(r => r.replace.includes('title: "AI Shell"'))
check('the acp {{dist}} rule keeps the name→title→version field order the brand gate reads', acpStampRule !== undefined && acpStampRule.find.includes('name: "deepseek-harness-acp",') && acpStampRule.find.includes('version: "0.0.1"'))

// ---------- 2. readPackedFile against a synthetic asar ----------
const distRepo = fileURLToPath(new URL('../..', import.meta.url))
const candidates = [
  process.env.AISHELL_TEST_ASAR_LIB,
  join(distRepo, '..', 'aishell-base-worktree', 'node_modules', '.pnpm'),
]
  .filter(Boolean)
const asarLibDir = (() => {
  for (const base of candidates) {
    // pnpm store: find @electron+asar@*/node_modules/@electron/asar (version-agnostic)
    const hit = globSync('@electron+asar@*/node_modules/@electron/asar', { cwd: base })[0]
    if (hit !== undefined) return join(base, hit)
  }
  return undefined
})()
if (asarLibDir === undefined) {
  console.log('skip - readPackedFile asar leg (no @electron/asar under the keep worktree pnpm store; prepare the base worktree or set AISHELL_TEST_ASAR_LIB)')
} else {
  const requireAsar = createRequire(pathToFileURL(join(asarLibDir, 'package.json')))
  const asar = requireAsar('./lib/asar.js')
  const root = mkdtempSync(join(tmpdir(), 'aishell-brand-test-'))
  try {
    const fixture = join(root, 'fixture')
    mkdirSync(join(fixture, 'dsh'), { recursive: true })
    writeFileSync(join(fixture, 'dsh', 'x.txt'), 'hello asar')
    const asarPath = join(root, 'test.asar')
    await asar.createPackage(fixture, asarPath)
    const text = readPackedFile({ asarPath, asarLibDir, relPath: 'dsh/x.txt' })
    check('readPackedFile reads a packed entry at its recorded offset', text === 'hello asar', JSON.stringify(text))
    let missingThrew = false
    try { readPackedFile({ asarPath, asarLibDir, relPath: 'dsh/missing.txt' }) } catch { missingThrew = true }
    check('readPackedFile throws on a missing entry', missingThrew)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

if (failed > 0) {
  console.error(`\n${failed} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
