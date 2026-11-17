/**
 * Unit tests for aishell-credentials-cli.mjs (the credentials CLI).
 * node:test only — no network, no store, no $HOME writes. The pure
 * functions are the contract the impure shell (stdin collection, store
 * writes, IAM calls) sits on top of; they are driven here so the shell
 * stays a thin translation.
 *
 * Run: node --test builder/cli-tools/aishell-credentials-cli.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseArgv, parseSecretLine, classifyVerifyResult, describeStored } from './aishell-credentials-cli.mjs'

// ---------- parseArgv: the subcommand verdict, and the no-secrets law ----------

test('parseArgv maps the three subcommands', () => {
  assert.deepEqual(parseArgv(['node', 'cli.mjs', 'set']), { kind: 'set' })
  assert.deepEqual(parseArgv(['node', 'cli.mjs', 'status']), { kind: 'status' })
  assert.deepEqual(parseArgv(['node', 'cli.mjs', 'clear']), { kind: 'clear' })
})

test('parseArgv refuses a missing or unknown subcommand (usage + exit 2 path)', () => {
  assert.deepEqual(parseArgv(['node', 'cli.mjs']), { kind: 'usage' })
  assert.deepEqual(parseArgv(['node', 'cli.mjs', 'bogus']), { kind: 'usage' })
})

test('parseArgv has no flag-shaped entry that could carry a secret', () => {
  // The secrets-in-argv law is structural: every extra argument is a usage
  // error, so a `--ak=...` attempt never reaches any secret consumer.
  assert.deepEqual(parseArgv(['node', 'cli.mjs', 'set', '--ak=AK', 'extra']), { kind: 'usage' })
  assert.deepEqual(parseArgv(['node', 'cli.mjs', 'status', '--verbose']), { kind: 'usage' })
})

test('parseArgv accepts the launcher argv shape (credentials prefix)', () => {
  assert.deepEqual(parseArgv(['node', 'cli.mjs', 'credentials', 'set']), { kind: 'set' })
  assert.deepEqual(parseArgv(['node', 'cli.mjs', 'credentials', 'status']), { kind: 'status' })
  assert.deepEqual(parseArgv(['node', 'cli.mjs', 'credentials', 'clear']), { kind: 'clear' })
})

test('parseArgv refuses the credentials prefix with no subcommand', () => {
  assert.deepEqual(parseArgv(['node', 'cli.mjs', 'credentials']), { kind: 'usage' })
})

test('parseArgv still refuses extra args in both shapes', () => {
  assert.deepEqual(parseArgv(['node', 'cli.mjs', 'set', '--ak=AK']), { kind: 'usage' })
  assert.deepEqual(parseArgv(['node', 'cli.mjs', 'credentials', 'set', '--ak=AK']), { kind: 'usage' })
})


// ---------- parseSecretLine: trim + the required/optional split ----------

test('parseSecretLine trims surrounding whitespace', () => {
  assert.deepEqual(parseSecretLine('  AKIDEXAMPLE  \n', 'required'), { ok: true, value: 'AKIDEXAMPLE' })
})

test('parseSecretLine rejects empty required lines', () => {
  assert.deepEqual(parseSecretLine('', 'required'), { ok: false })
  assert.deepEqual(parseSecretLine('   ', 'required'), { ok: false })
})

test('parseSecretLine treats empty optional lines as absent, not refused', () => {
  assert.deepEqual(parseSecretLine('', 'optional'), { ok: true, value: undefined })
  assert.deepEqual(parseSecretLine('\t', 'optional'), { ok: true, value: undefined })
  assert.deepEqual(parseSecretLine('tok', 'optional'), { ok: true, value: 'tok' })
})

// ---------- classifyVerifyResult: the refused/unreachable split ----------

test('classifyVerifyResult passes ok through', () => {
  assert.equal(classifyVerifyResult({ ok: true }), 'ok')
})

test('classifyVerifyResult marks 401/403 as the credential being refused', () => {
  assert.equal(classifyVerifyResult({ ok: false, status: 401, message: 'x' }), 'refused')
  assert.equal(classifyVerifyResult({ ok: false, status: 403, message: 'x' }), 'refused')
})

test('classifyVerifyResult marks transport failures (status 0) and 5xx as unreachable — never "invalid"', () => {
  assert.equal(classifyVerifyResult({ ok: false, status: 0, message: 'fetch failed' }), 'unreachable')
  assert.equal(classifyVerifyResult({ ok: false, status: 502, message: 'bad gateway' }), 'unreachable')
  assert.equal(classifyVerifyResult({ ok: false, status: 504, message: 'gateway timeout' }), 'unreachable')
})

// ---------- describeStored: the status line never carries secrets ----------

test('describeStored prints the account name and id only', () => {
  const line = describeStored({ accountId: '0a1b2c', name: 'demo-account' })
  assert.equal(line, 'configured — Huawei Cloud account: demo-account (account id 0a1b2c)')
})

test('describeStored output contains no credential-shaped fields', () => {
  const line = describeStored({ accountId: '0a1b2c', name: 'demo-account' })
  assert.ok(!line.includes('ak'), 'no ak field')
  assert.ok(!line.includes('sk'), 'no sk field')
  assert.ok(!line.includes('secret'), 'no secret text')
  assert.ok(!line.includes('token'), 'no token text')
})
