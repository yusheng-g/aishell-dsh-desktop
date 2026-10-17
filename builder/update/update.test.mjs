/**
 * Unit tests for the pure update library (A3 design §10: feed parser,
 * version compare, downgrade guard, cache expiry). node:test only —
 * no network, no $HOME writes.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseFeed, isUpdateNewer, compareSemver, resolveTargetUrl, isCacheFresh, CACHE_TTL_NO_UPDATE_HOURS, CACHE_TTL_UPDATE_AVAILABLE_HOURS, FEED_FORMAT } from './update-lib.mjs'

const goodFeed = JSON.stringify({
  format: 1, channel: 'latest', version: '0.0.1-alpha.14', releasedAt: '2026-10-16T00:00:00Z',
  targets: {
    'linux-x64': { url: 'ai-shell-linux-x64.tar.gz', sha256: 'a'.repeat(64) },
    'linux-arm64': { url: 'ai-shell-linux-arm64.tar.gz', sha256: 'b'.repeat(64) },
    'win-x64': { url: 'ai-shell-win-x64-setup.exe', sha256: 'c'.repeat(64) },
  },
})

test('parseFeed accepts a well-formed feed', () => {
  const r = parseFeed(goodFeed)
  assert.equal(r.available, true)
  assert.equal(r.feed.version, '0.0.1-alpha.14')
  assert.equal(Object.keys(r.feed.targets).length, 3)
})

test('parseFeed refuses malformed input without throwing', () => {
  for (const bad of [
    '', 'not json', '[]', 'null', '"string"',
    JSON.stringify({ format: 2, version: '1.0.0', targets: {} }),
    JSON.stringify({ format: 1, version: 'not-semver', targets: {} }),
    JSON.stringify({ format: 1, version: '1.0.0', targets: [] }),
    JSON.stringify({ format: 1, version: '1.0.0', targets: { 'linux-x64': { url: 'x' } } }),
    JSON.stringify({ format: 1, version: '1.0.0', targets: { 'linux-x64': { url: 'x', sha256: 'zz' } } }),
    JSON.stringify({ format: 1, version: '1.0.0', targets: { 'linux-x64': 'string' } }),
  ]) {
    const r = parseFeed(bad)
    assert.equal(r.available, false, `expected refusal for: ${bad}`)
    assert.equal(typeof r.reason, 'string')
  }
})

test('parseFeed tolerates an absolute target URL (same-origin publishing)', () => {
  const feed = JSON.stringify({ format: 1, version: '1.0.0',
    targets: { 'linux-x64': { url: 'https://example.com/aishell/1.0.0/ai-shell-linux-x64.tar.gz', sha256: 'd'.repeat(64) } } })
  const r = parseFeed(feed)
  assert.equal(r.available, true)
})

test('isUpdateNewer enforces downgrade protection', () => {
  assert.equal(isUpdateNewer('0.0.1-alpha.14', '0.0.1-alpha.13'), true)
  assert.equal(isUpdateNewer('0.0.1-alpha.13', '0.0.1-alpha.13'), false) // equal → no
  assert.equal(isUpdateNewer('0.0.1-alpha.12', '0.0.1-alpha.13'), false) // older → no
  assert.equal(isUpdateNewer('0.0.2', '0.0.1-alpha.99'), true)           // release beats prerelease of same release line
})

test('compareSemver follows semver precedence rules', () => {
  assert.equal(compareSemver('1.0.0', '1.0.0'), 0)
  assert.equal(compareSemver('1.0.0', '0.9.9'), 1)
  assert.equal(compareSemver('0.0.1-alpha.13', '0.0.1-alpha.9'), 1)      // numeric identifiers compare numerically
  assert.equal(compareSemver('0.0.1-alpha.2', '0.0.1-alpha.2'), 0)
  assert.equal(compareSemver('0.0.1-alpha', '0.0.1-alpha.1'), -1)        // shorter prerelease is smaller
  assert.equal(compareSemver('0.0.1', '0.0.1-alpha'), 1)                 // release > prerelease
  assert.equal(compareSemver('0.0.1-alpha', '0.0.1-beta'), -1)            // lexical
  assert.equal(compareSemver('0.0.1-1', '0.0.1-alpha'), -1)              // numeric < alphanumeric
  assert.equal(compareSemver('garbage', '1.0.0'), 0)                     // unparseable → treat equal (no update)
})

test('resolveTargetUrl resolves relative URLs against the feed location', () => {
  assert.equal(
    resolveTargetUrl('https://obs.example.com/aishell/latest/update.json', 'ai-shell-linux-x64.tar.gz'),
    'https://obs.example.com/aishell/latest/ai-shell-linux-x64.tar.gz')
  assert.equal(
    resolveTargetUrl('http://127.0.0.1:8765/aishell/0.0.1-alpha.14/update.json', 'ai-shell-linux-x64.tar.gz'),
    'http://127.0.0.1:8765/aishell/0.0.1-alpha.14/ai-shell-linux-x64.tar.gz')
})

test('isCacheFresh honors the verdict-split TTLs', () => {
  const now = Date.now()
  // "no update" cached verdict: the SHORT window (1h) — a published release
  // must not be masked for hours (field-diagnosed 2026-10-17).
  const shortMs = CACHE_TTL_NO_UPDATE_HOURS * 3600_000
  assert.equal(isCacheFresh(now - shortMs + 60_000, now, undefined, '0.0.1-alpha.18', '0.0.1-alpha.18'), true)
  assert.equal(isCacheFresh(now - shortMs - 60_000, now, undefined, '0.0.1-alpha.18', '0.0.1-alpha.18'), false)
  // "update available" cached verdict: the LONG window (12h) — a published
  // version does not un-publish.
  const longMs = CACHE_TTL_UPDATE_AVAILABLE_HOURS * 3600_000
  assert.equal(isCacheFresh(now - longMs + 60_000, now, undefined, '0.0.1-alpha.19', '0.0.1-alpha.18'), true)
  assert.equal(isCacheFresh(now - longMs - 60_000, now, undefined, '0.0.1-alpha.19', '0.0.1-alpha.18'), false)
  // explicit ttlHours still wins (escape hatch)
  assert.equal(isCacheFresh(now - 7200_000, now, 3), true)
  assert.equal(isCacheFresh(NaN, now), false)
  assert.equal(isCacheFresh(now, NaN), false)
})

test('FEED_FORMAT stays pinned at 1', () => {
  assert.equal(FEED_FORMAT, 1)
})
