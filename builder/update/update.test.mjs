/**
 * Unit tests for the pure update library (A3 design §10: feed parser,
 * version compare, downgrade guard, cache expiry). node:test only —
 * no network, no $HOME writes.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseFeed, isUpdateNewer, compareSemver, resolveTargetUrl, isCacheFresh, scrubRelaunchEnv, lsappinfoReportsPid, CACHE_TTL_NO_UPDATE_HOURS, CACHE_TTL_UPDATE_AVAILABLE_HOURS, FEED_FORMAT } from './update-lib.mjs'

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

// ---------- release changelog (2026-10-22, changelog-update task) ----------

import { parseReleaseChangelog, CHANGELOG_MAX_LINES, CHANGELOG_MAX_LINE_CHARS } from './update-lib.mjs'

test('parseReleaseChangelog accepts a well-formed bilingual file', () => {
  const r = parseReleaseChangelog('## en\n- New: see what changed\n- Fix: startup dialog\n\n## zh\n- 新增:升级前可看到更新内容\n', 'f.md')
  assert.equal(r.error, undefined)
  assert.deepEqual(r.changelog, {
    en: '- New: see what changed\n- Fix: startup dialog',
    zh: '- 新增:升级前可看到更新内容',
  })
})

test('parseReleaseChangelog tolerates either section alone and CR line endings', () => {
  const en = parseReleaseChangelog('## en\r\n- only english\r\n', 'f.md')
  assert.equal(en.error, undefined)
  assert.equal(en.changelog.en, '- only english')
  assert.equal(en.changelog.zh, undefined)
  const zh = parseReleaseChangelog('## zh\n- 仅中文\n', 'f.md')
  assert.equal(zh.error, undefined)
  assert.equal(zh.changelog.zh, '- 仅中文')
})

test('parseReleaseChangelog rejects each authoring violation naming file and line', () => {
  const cases = [
    ['', 'empty changelog file'],
    ['no sections at all\n', 'content before any'],
    ['## fr\n- bonjour\n', 'unknown section'],
    ['## en\n- a\n## en\n- b\n', 'duplicate section'],
    ['## en\nplain line, not a bullet\n', 'not a bullet'],
    ['## en\n- \n', 'empty bullet'],
    ['## en\n- has "quotes"\n', 'forbidden character'],
    ['## en\n- back\\slash\n', 'forbidden character'],
    ['## en\n- <b>markup</b>\n', 'forbidden character'],
    ['## en\n- amp & sand\n', 'forbidden character'],
    // '}' in the OTHER language's value truncates the wrapper's key-order
    // scan ([^}]* crosses the sibling value) — gate and extractor lockstep.
    ['## en\n- templates support {var} placeholders\n', 'forbidden character'],
    ['## zh\n- 中文}花括号\n', 'forbidden character'],
    ['## en\n- emoji 🎉 here\n', 'forbidden character'],
    [`## en\n- ${'x'.repeat(CHANGELOG_MAX_LINE_CHARS + 1)}\n`, 'line over'],
    [`## en\n${Array.from({ length: CHANGELOG_MAX_LINES + 1 }, (_, i) => `- line ${i}`).join('\n')}\n`, 'has 13 lines'],
    ['## en\n\n## zh\n- 中文\n', 'section "## en" is empty'],
  ]
  for (const [text, needle] of cases) {
    const r = parseReleaseChangelog(text, 'f.md')
    assert.notEqual(r.error, undefined, `expected error for: ${JSON.stringify(text.slice(0, 50))}`)
    assert.ok(r.error.startsWith('f.md'), `error names the file: ${r.error}`)
    assert.ok(r.error.includes(needle), `error mentions "${needle}": ${r.error}`)
  }
})

test('parseReleaseChangelog accepts CJK punctuation and fullwidth forms', () => {
  const r = parseReleaseChangelog('## zh\n- 新增:「设置」页新增新版本按钮,支持一键更新。\n', 'f.md')
  assert.equal(r.error, undefined)
  assert.equal(r.changelog.zh, '- 新增:「设置」页新增新版本按钮,支持一键更新。')
})

test('parseFeed carries a well-formed changelog through untouched', () => {
  const feed = JSON.parse(goodFeed)
  feed.changelog = { en: '- New: one', zh: '- 新:一' }
  const r = parseFeed(JSON.stringify(feed))
  assert.equal(r.available, true)
  assert.deepEqual(r.feed.changelog, { en: '- New: one', zh: '- 新:一' })
})

test('parseFeed strips a malformed changelog and stays available (tolerance law)', () => {
  for (const bad of [
    { changelog: 'a string' },
    { changelog: [] },
    { changelog: {} },
    { changelog: { fr: '- bonjour' } },
    { changelog: { en: '' } },
    { changelog: { en: 42 } },
    { changelog: { en: '- ok', extra: true } },
  ]) {
    const feed = JSON.parse(goodFeed)
    Object.assign(feed, bad)
    const r = parseFeed(JSON.stringify(feed))
    assert.equal(r.available, true, `must stay available: ${JSON.stringify(bad)}`)
    assert.equal(r.feed.changelog, undefined, `field must be stripped: ${JSON.stringify(bad)}`)
  }
})

test('parseFeed on a changelog-free feed is byte-equivalent to pre-change behavior', () => {
  // A/B: the goodFeed (no changelog) parses available with no changelog key.
  const r = parseFeed(goodFeed)
  assert.equal(r.available, true)
  assert.equal('changelog' in r.feed, false)
  assert.equal(r.feed.version, '0.0.1-alpha.14')
})

// ---------- macOS relaunch helpers (2026-10-27 no-relaunch incident) ----------

test('scrubRelaunchEnv strips updater-injected vars, keeps the rest, never mutates input', () => {
  const env = {
    HOME: '/Users/x', PATH: '/usr/bin:/bin', USER: 'x',
    DSH_TELEMETRY_DISABLED: '1', AISHELL_BUCKET_BASE: 'https://example.net/pkg',
    ELECTRON_RUN_AS_NODE: '1', AISHELL_UPGRADE_LOCALE: 'zh',
    AISHELL_MAC_RELAUNCH: '0', AISHELL_MAC_DEST_DIR: '/tmp/dest', AISHELL_STATE_DIR: '/tmp/state',
  }
  const scrubbed = scrubRelaunchEnv(env)
  for (const key of ['ELECTRON_RUN_AS_NODE', 'AISHELL_UPGRADE_LOCALE', 'AISHELL_MAC_RELAUNCH', 'AISHELL_MAC_DEST_DIR', 'AISHELL_STATE_DIR']) {
    assert.equal(scrubbed[key], undefined, `${key} must be stripped`)
  }
  // Everything else survives: product vars and user-set overrides are the
  // relaunched app's legitimate environment.
  assert.equal(scrubbed.HOME, '/Users/x')
  assert.equal(scrubbed.DSH_TELEMETRY_DISABLED, '1')
  assert.equal(scrubbed.AISHELL_BUCKET_BASE, 'https://example.net/pkg')
  // Pure: the input is never mutated.
  assert.equal(env.ELECTRON_RUN_AS_NODE, '1')
})

test('lsappinfoReportsPid matches every observed output shape (the old case-sensitive regex matched none)', () => {
  // Regression: the pre-fix check /PID=\d+/ never matched any real output —
  // every relaunch verdict read "not confirmed" even on success.
  assert.equal(lsappinfoReportsPid('"pid"=57350'), true) // macOS 15, field-observed 2026-10-27
  assert.equal(lsappinfoReportsPid('"PID"=123'), true)   // older releases
  assert.equal(lsappinfoReportsPid('PID=123'), true)     // quote-less variant
  assert.equal(lsappinfoReportsPid(''), false)           // app not running
  assert.equal(lsappinfoReportsPid('lsappinfo: app not found'), false)
})
