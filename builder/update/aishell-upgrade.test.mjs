/**
 * Unit tests for aishell-upgrade.mjs (A3 Windows upgrade chain).
 * node:test only — no network, no process spawn, no $HOME writes.
 *
 * Covers the three pure functions exported by the module:
 *   - parseTasklistCsv (PID parsing + self-exclusion — decision four)
 *   - parseLocalePreference (entry-aware YAML parsing — ports Linux awk)
 *   - verifyBufferHash (the no-half-install gate)
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseTasklistCsv, parseLocalePreference, verifyBufferHash } from './aishell-upgrade.mjs'

// parseTasklistCsv: tasklist /FO CSV /NH output is "AI Shell.exe","<pid>","Console","1","<mem> K"
// one row per process. The upgrade chain's OWN pid must be excluded or
// taskkill /IM would self-kill (decision four — the most dangerous trap).
// The exe name is passed explicitly in tests (process.execPath in a test run
// is node, not the packaged "AI Shell.exe").

test('parseTasklistCsv extracts PIDs and excludes the own pid', () => {
  const csv = '"AI Shell.exe","1234","Console","1","100,000 K"\r\n"AI Shell.exe","5678","Console","1","100,000 K"\r\n'
  assert.deepEqual(parseTasklistCsv(csv, 1234, 'AI Shell.exe'), [5678])
})

test('parseTasklistCsv excludes the own pid when it appears in the list', () => {
  const csv = '"AI Shell.exe","9999","Console","1","100,000 K"\r\n'
  assert.deepEqual(parseTasklistCsv(csv, 9999, 'AI Shell.exe'), [])
})

test('parseTasklistCsv returns all PIDs when own pid is absent', () => {
  const csv = '"AI Shell.exe","111","Console","1","1 K"\r\n"AI Shell.exe","222","Console","1","2 K"\r\n'
  assert.deepEqual(parseTasklistCsv(csv, 999, 'AI Shell.exe'), [111, 222])
})

test('parseTasklistCsv ignores non-matching image names', () => {
  const csv = '"cmd.exe","1234","Console","1","1 K"\r\n"AI Shell.exe","5678","Console","1","2 K"\r\n'
  assert.deepEqual(parseTasklistCsv(csv, 1, 'AI Shell.exe'), [5678])
})

test('parseTasklistCsv handles empty/malformed input without throwing', () => {
  assert.deepEqual(parseTasklistCsv('', 1, 'AI Shell.exe'), [])
  assert.deepEqual(parseTasklistCsv(null, 1, 'AI Shell.exe'), [])
  assert.deepEqual(parseTasklistCsv('garbage\nno quotes here', 1, 'AI Shell.exe'), [])
})

test('parseTasklistCsv dedupes the same pid appearing twice', () => {
  const csv = '"AI Shell.exe","1234","Console","1","1 K"\r\n"AI Shell.exe","1234","Console","1","1 K"\r\n'
  assert.deepEqual(parseTasklistCsv(csv, 1, 'AI Shell.exe'), [1234])
})

// parseLocalePreference: ports the Linux launcher's awk logic. The profile
// persists the preference as a loader patch LIST entry (not a top-level
// mapping), entry-aware: after "- id: locale", the next indented
// "preference:" under it. A top-level "locale:" mapping is also accepted
// (older/manual shapes) — first match wins.

test('parseLocalePreference reads the list-entry shape (the real persisted form)', () => {
  const yml = [
    '- id: locale',
    '  config:',
    '    preference: zh',
    '- id: something-else',
    '  config:',
    '    preference: en',
  ].join('\n')
  assert.equal(parseLocalePreference(yml), 'zh')
})

test('parseLocalePreference stops at the next list entry', () => {
  // After "- id: locale", a non-indented line ends the entry; a later
  // "preference:" under a different id must NOT be picked up.
  const yml = [
    '- id: locale',
    '  config:',
    '    preference: zh',
    '- id: other',
    '  preference: en',
  ].join('\n')
  assert.equal(parseLocalePreference(yml), 'zh')
})

test('parseLocalePreference accepts the top-level mapping shape (older/manual)', () => {
  const yml = [
    'locale:',
    '  preference: en',
  ].join('\n')
  assert.equal(parseLocalePreference(yml), 'en')
})

test('parseLocalePreference strips quotes around the value', () => {
  const yml = '- id: locale\n  config:\n    preference: "zh"'
  assert.equal(parseLocalePreference(yml), 'zh')
})

test('parseLocalePreference returns null when no preference is set', () => {
  const yml = '- id: locale\n  config:\n    other: value'
  assert.equal(parseLocalePreference(yml), null)
})

test('parseLocalePreference returns null for empty/garbage input', () => {
  assert.equal(parseLocalePreference(''), null)
  assert.equal(parseLocalePreference(null), null)
  assert.equal(parseLocalePreference('not yaml at all'), null)
})

// verifyBufferHash: the no-half-install gate. A mismatch must return false;
// the caller (downloadWithProgress) throws and the buffer never reaches disk.

test('verifyBufferHash returns true for a matching digest', () => {
  const buf = Buffer.from('hello world')
  const sha = 'b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9'
  assert.equal(verifyBufferHash(buf, sha), true)
})

test('verifyBufferHash returns false for a mismatched digest', () => {
  const buf = Buffer.from('hello world')
  const sha = 'a'.repeat(64)
  assert.equal(verifyBufferHash(buf, sha), false)
})

test('verifyBufferHash returns false for a short digest', () => {
  const buf = Buffer.from('hello world')
  assert.equal(verifyBufferHash(buf, 'b94d27b9'), false)
})

test('verifyBufferHash handles an empty buffer', () => {
  const emptySha = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
  assert.equal(verifyBufferHash(Buffer.alloc(0), emptySha), true)
})
