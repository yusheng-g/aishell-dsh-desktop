/**
 * aishell update library — pure feed/version logic, no I/O side effects
 * beyond the cache helpers (A3, plan §6 row A3; design.md §3-§4).
 *
 * Consumers:
 *   - aishell-update.mjs (extraResources runtime module) — check/download/status
 *   - builder/cli.mjs feed generation — reuses FEED_FORMAT + the validators
 *   - update.test.mjs — unit tests
 *
 * Contract laws:
 *   - feed format gate: unknown `format` → no-update, never a crash;
 *   - downgrade protection: feed.version <= local → no-update
 *     (electron-updater's allowDowngrade=false semantics);
 *   - relative target URLs resolve against the feed's own directory URL,
 *     so the same file serves aishell/<ver>/, aishell/latest/, and a local
 *     verify stand-in unchanged;
 *   - every parse failure surfaces as { available: false, reason } — the
 *     launcher treats any failure as silence (no user-visible error).
 */

/** Feed format this build understands. Bump on breaking schema change. */
export const FEED_FORMAT = 1

/**
 * Cache TTLs, split by VERDICT (2026-10-17, field-diagnosed): a cached
 * "no update" answer goes stale fast — releases ship hourly in alpha, and a
 * 12h no-update cache masked a published version from a real user for
 * hours (the launcher's background check served the stale verdict silently;
 * only the forced menu check could see past it). A cached "update
 * available" answer ages slowly — a published version does not un-publish,
 * so the longer window is safe there and keeps offline machines answering
 * instantly.
 */
export const CACHE_TTL_NO_UPDATE_HOURS = 1
export const CACHE_TTL_UPDATE_AVAILABLE_HOURS = 12

/**
 * Parse and validate a channel feed document.
 * @param {string} text - Raw update.json body.
 * @param {object} [options] - Validation context.
 * @param {number} [options.format=FEED_FORMAT] - Format this client accepts.
 * @returns {{ available: true, feed: object } | { available: false, reason: string }} Parsed feed or a refusal reason.
 */
export function parseFeed(text, { format = FEED_FORMAT } = {}) {
  let parsed
  try { parsed = JSON.parse(text) } catch { return { available: false, reason: 'feed is not valid JSON' } }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { available: false, reason: 'feed is not an object' }
  }
  if (parsed.format !== format) {
    return { available: false, reason: `feed format ${String(parsed.format)} != ${format}` }
  }
  if (typeof parsed.version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(parsed.version)) {
    return { available: false, reason: 'feed version is not semver-shaped' }
  }
  if (typeof parsed.targets !== 'object' || parsed.targets === null || Array.isArray(parsed.targets)) {
    return { available: false, reason: 'feed has no targets object' }
  }
  for (const [name, target] of Object.entries(parsed.targets)) {
    if (typeof target !== 'object' || target === null) {
      return { available: false, reason: `target ${name} is not an object` }
    }
    if (typeof target.url !== 'string' || target.url === '' || /^[a-z][a-z0-9+.-]*:\/\//i.test(target.url) === false && target.url.startsWith('/') === false) {
      // relative "ai-shell-linux-x64.tar.gz" (resolved against the feed URL) is the contract;
      // an absolute URL is tolerated (same-origin publishing mistake that still works).
      if (typeof target.url !== 'string' || target.url === '') {
        return { available: false, reason: `target ${name} has no url` }
      }
    }
    if (typeof target.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(target.sha256)) {
      return { available: false, reason: `target ${name} sha256 is not a 64-hex digest` }
    }
  }
  return { available: true, feed: parsed }
}

/**
 * Compare feed version against the local version (downgrade protection).
 * @param {string} feedVersion - Version the feed advertises.
 * @param {string} localVersion - Version this install reports (aishell-version).
 * @returns {boolean} True when the feed is strictly newer.
 */
export function isUpdateNewer(feedVersion, localVersion) {
  const cmp = compareSemver(feedVersion, localVersion)
  return cmp > 0
}

/**
 * Semver precedence compare of two version strings (subset: no build
 * metadata, prerelease identifiers compared per the semver spec's
 * dotted-rule). Local implementation because the artifact must not depend
 * on registry packages (offline law).
 * @param {string} a - Left version.
 * @param {string} b - Right version.
 * @returns {number} -1 / 0 / 1 like String.prototype.localeCompare.
 */
export function compareSemver(a, b) {
  const pa = parseSemver(a), pb = parseSemver(b)
  if (pa === null || pb === null) return 0
  for (let i = 0; i < 3; i++) {
    if (pa.release[i] !== pb.release[i]) return pa.release[i] < pb.release[i] ? -1 : 1
  }
  const aa = pa.prerelease, bb = pb.prerelease
  if (aa.length === 0 && bb.length === 0) return 0
  if (aa.length === 0) return 1   // release > prerelease
  if (bb.length === 0) return -1
  for (let i = 0; i < Math.max(aa.length, bb.length); i++) {
    const x = aa[i], y = bb[i]
    if (x === undefined) return -1 // shorter prerelease < longer (1.0.0-a < 1.0.0-a.1)
    if (y === undefined) return 1
    if (x === y) continue
    if (typeof x === 'number' && typeof y === 'number') return x < y ? -1 : 1
    if (typeof x === 'number') return -1 // numeric < alphanumeric
    if (typeof y === 'number') return 1
    return x < y ? -1 : 1
  }
  return 0
}

/** @returns {{ release: number[], prerelease: (string|number)[] } | null} */
function parseSemver(version) {
  if (typeof version !== 'string') return null
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(version)
  if (m === null) return null
  const prerelease = m[4] === undefined ? [] : m[4].split('.').map(part => /^\d+$/.test(part) ? Number(part) : part)
  return { release: [Number(m[1]), Number(m[2]), Number(m[3])], prerelease }
}

/**
 * Resolve a target's download URL against the feed location.
 * @param {string} feedUrl - The URL update.json was fetched from.
 * @param {string} targetUrl - The target's url field (relative contract).
 * @returns {string} Absolute download URL.
 */
export function resolveTargetUrl(feedUrl, targetUrl) {
  return new URL(targetUrl, feedUrl).toString()
}

/**
 * Decide whether a cached fetch is fresh enough to skip the network.
 * @param {number} fetchedAtWallMs - Wall-clock ms of the fetch (Date.now()).
 * @param {number} nowWallMs - Current wall-clock ms.
 * @param {number} [ttlHours] - Freshness window; when omitted, the cached
 *   feed's own verdict picks it (update available → the long window, no
 *   update → the short one).
 * @returns {boolean} True when the cache is still authoritative.
 */
export function isCacheFresh(fetchedAtWallMs, nowWallMs, ttlHours, cachedFeedVersion, localVersion) {
  if (!Number.isFinite(fetchedAtWallMs) || !Number.isFinite(nowWallMs)) return false
  if (ttlHours === undefined) {
    const updateAvailable = cachedFeedVersion !== undefined && localVersion !== undefined
      && isUpdateNewer(cachedFeedVersion, localVersion)
    ttlHours = updateAvailable ? CACHE_TTL_UPDATE_AVAILABLE_HOURS : CACHE_TTL_NO_UPDATE_HOURS
  }
  return nowWallMs - fetchedAtWallMs < ttlHours * 3600_000
}
