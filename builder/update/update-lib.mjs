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
 *     so the same file serves pkg/<ver>/, pkg/latest/, and a local
 *     verify stand-in unchanged;
 *   - every parse failure surfaces as { available: false, reason } — the
 *     launcher treats any failure as silence (no user-visible error).
 */

/** Feed format this build understands. Bump on breaking schema change. */
export const FEED_FORMAT = 1

/**
 * Changelog authoring limits (enforced at BUILD time by cli.mjs against
 * builder/release/changelog/<version>.md, not at parse time): the startup
 * wrapper extracts the field with sed from single-line JSON and renders it
 * through zenity's Pango markup, so the value domain must exclude quote,
 * backslash, brace, and markup metacharacters by construction — a stray one
 * breaks extraction or rendering, which is why the gate is structural, not
 * style. Line/length budgets keep the 420px dialog readable.
 */
export const CHANGELOG_MAX_LINES = 12
export const CHANGELOG_MAX_LINE_CHARS = 120

/** Characters a changelog line must never carry (the sed/Pango gate). */
// '}' is forbidden with the others (found in check, 2026-10-22): the startup
// wrapper's sed extraction scans `[^}]*` across the changelog OBJECT to be
// key-order-independent, so a '}' inside the OTHER language's value truncates
// the scan before the target key and silently suppresses this language's
// block (reproduced: en carrying "{var}" emptied the zh extraction). The
// gate and the extractor stay in lockstep — one allowed '}' is one silent
// missing block.
const CHANGELOG_FORBIDDEN = new Set(['"', '\\', '<', '>', '&', '}'])

/**
 * One allowed-character class: printable ASCII (minus the forbidden set),
 * CJK blocks (unified, punctuation, fullwidth forms), and the general
 * punctuation dashes/ellipsis the release copy habitually uses (em/en
 * dash, horizontal bar, ellipsis — all inert for sed and Pango).
 * @param {string} text
 * @returns {string | undefined} The first offending character, if any.
 */
function changelogOffendingChar(text) {
  for (const ch of text) {
    const cp = ch.codePointAt(0)
    if (CHANGELOG_FORBIDDEN.has(ch)) return ch
    if (cp >= 0x20 && cp <= 0x7e) continue
    if (cp >= 0x4e00 && cp <= 0x9fff) continue
    if (cp >= 0x3000 && cp <= 0x303f) continue
    if (cp >= 0xff00 && cp <= 0xffef) continue
    if (cp === 0x2013 || cp === 0x2014 || cp === 0x2015 || cp === 0x2026) continue
    return ch
  }
  return undefined
}

/**
 * Parse + validate a release-changelog markdown file (the authoring
 * source cli.mjs embeds into the feed). Two sections (`## en`, `## zh`),
 * each a `- ` bullet list; either section may be omitted, a file with
 * neither is an error. Blank lines between bullets are tolerated and
 * dropped. Every rule violation is an ERROR naming the file and line —
 * the build fails red so the author fixes the copy at authoring time
 * (an emergency hotfix simply omits the file; nothing here gates the
 * release itself).
 *
 * Bullet ORDER (convention, 0.0.1-alpha.39; the renderer shows the file
 * order verbatim — no sorting exists anywhere): Added first (new things
 * catch the eye), then Improved, then Changed, then Fixed, then Removed.
 * This is a human convention, not machine-enforced — but the en/zh pairs
 * must list the same items in the same order so the two languages read
 * as translations of one list.
 * @param {string} text - Raw file body.
 * @param {string} sourceName - Path/name for error messages.
 * @returns {{ changelog: { en?: string, zh?: string } } | { error: string }}
 */
export function parseReleaseChangelog(text, sourceName) {
  if (typeof text !== 'string' || text === '') return { error: `${sourceName}: empty changelog file` }
  const changelog = {}
  let section
  let lineNumber = 0
  const lines = text.split(/\r?\n/)
  for (const raw of lines) {
    lineNumber++
    const line = raw.trimEnd()
    if (line.startsWith('## ')) {
      const name = line.slice(3).trim().toLowerCase()
      if (name !== 'en' && name !== 'zh') return { error: `${sourceName}:${lineNumber}: unknown section "## ${name}" (only "## en" / "## zh")` }
      if (changelog[name] !== undefined) return { error: `${sourceName}:${lineNumber}: duplicate section "## ${name}"` }
      section = name
      changelog[name] = []
      continue
    }
    if (line === '') continue
    if (section === undefined) {
      return { error: `${sourceName}:${lineNumber}: content before any "## en" / "## zh" section` }
    }
    if (line === '-' || line === '- ') {
      // trimEnd turns "- " into "-": catch the empty bullet BEFORE the
      // prefix check below classifies it as a non-bullet line.
      return { error: `${sourceName}:${lineNumber}: empty bullet` }
    }
    if (!line.startsWith('- ')) return { error: `${sourceName}:${lineNumber}: not a bullet (expected "- "): ${line.slice(0, 40)}` }
    const bullet = line.slice(2)
    const bad = changelogOffendingChar(bullet)
    if (bad !== undefined) return { error: `${sourceName}:${lineNumber}: forbidden character ${JSON.stringify(bad)} (quote/backslash/brace/markup chars break the startup dialog)` }
    // Code-point length (not UTF-16 units): a CJK bullet reads ~2 columns.
    if (Array.from(bullet).length > CHANGELOG_MAX_LINE_CHARS) return { error: `${sourceName}:${lineNumber}: line over ${CHANGELOG_MAX_LINE_CHARS} chars` }
    changelog[section].push(line)
  }
  for (const name of ['en', 'zh']) {
    if (changelog[name] === undefined) continue
    if (changelog[name].length === 0) return { error: `${sourceName}: section "## ${name}" is empty` }
    if (changelog[name].length > CHANGELOG_MAX_LINES) return { error: `${sourceName}: section "## ${name}" has ${changelog[name].length} lines (max ${CHANGELOG_MAX_LINES})` }
    changelog[name] = changelog[name].join('\n')
  }
  if (changelog.en === undefined && changelog.zh === undefined) return { error: `${sourceName}: no "## en" / "## zh" section` }
  return { changelog }
}

/**
 * Validate the feed's optional changelog field. Tolerance law (the top
 * law): a malformed changelog NEVER invalidates the feed — the field is
 * stripped and the update stays available; a hand-edited OBS feed with
 * a typo'd changelog must not turn every client's check into "no update".
 * @param {object} parsed - The parsed feed object (already format/version/targets valid).
 * @returns {boolean} True when the field is well-formed and kept.
 */
function feedChangelogValid(parsed) {
  const c = parsed.changelog
  if (typeof c !== 'object' || c === null || Array.isArray(c)) return false
  for (const [key, value] of Object.entries(c)) {
    if (key !== 'en' && key !== 'zh') return false
    if (typeof value !== 'string' || value === '') return false
  }
  return Object.keys(c).length > 0
}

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
      // relative "ai-shell-linux-x64.AppImage" (resolved against the feed URL) is the contract;
      // an absolute URL is tolerated (same-origin publishing mistake that still works).
      if (typeof target.url !== 'string' || target.url === '') {
        return { available: false, reason: `target ${name} has no url` }
      }
    }
    if (typeof target.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(target.sha256)) {
      return { available: false, reason: `target ${name} sha256 is not a 64-hex digest` }
    }
  }
  // Optional changelog field (2026-10-22): tolerance law — malformed shape
  // is STRIPPED, never a refusal; the feed stays available either way.
  if (parsed.changelog !== undefined && !feedChangelogValid(parsed)) {
    delete parsed.changelog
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

// ---------- macOS relaunch helpers (darwin-install) ----------

/**
 * Environment keys that must NEVER reach the relaunched app. The updater
 * runs under ELECTRON_RUN_AS_NODE=1 (the app's D15 spawn sets it so the
 * Electron binary boots as node to execute this module), and macOS `open`
 * passes its caller's environment through LaunchServices into the launched
 * app — field-proven 2026-10-27 (alpha.39→40): the relaunched "AI Shell"
 * booted as a bare node process (no Electron init, instant exit, no window,
 * no crash report) and the app never came back. Same law as the Windows
 * relay (aishell-upgrade.mjs RELAUNCH_ENV): the relaunch must not inherit
 * the node-mode switch. The AISHELL_* pins ride the same scrub: they steer
 * THIS module (state dir, dest dir, relaunch off, dialog locale) and would
 * misdirect a real app's own update state if leaked into it.
 */
// WAYLAND_DISPLAY joins the strip list (display backend floor): Chromium
// 152's ozone probe can select native Wayland from the relaunch env even
// with the in-process x11 pin — no X window, GPU crash loop (the same law
// as the launcher and the deep-link helper).
const RELAUNCH_ENV_STRIP = ['ELECTRON_RUN_AS_NODE', 'AISHELL_UPGRADE_LOCALE',
  'AISHELL_MAC_RELAUNCH', 'AISHELL_MAC_DEST_DIR', 'AISHELL_STATE_DIR', 'WAYLAND_DISPLAY']

/**
 * Copy `env` without the updater-injected keys (see RELAUNCH_ENV_STRIP).
 * Pure: the input object is never mutated.
 * @param {object} env - A process.env-shaped object.
 * @returns {object} A scrubbed copy.
 */
export function scrubRelaunchEnv(env) {
  const copy = { ...env }
  for (const key of RELAUNCH_ENV_STRIP) delete copy[key]
  return copy
}

/**
 * Does `lsappinfo info -only PID <name>` output report a live pid? The
 * output shape is `"pid"=57350` on macOS 15 (lowercase — field-observed
 * 2026-10-27) and `"PID"=…` / `PID=…` on older releases: match any case
 * with optional quotes. The pre-fix code tested /PID=\d+/ case-sensitively
 * and matched NONE of these shapes, so every relaunch verdict read "not
 * confirmed" even on success — a broken gauge masking the real env leak.
 * @param {string} output - lsappinfo stdout.
 * @returns {boolean} True when a pid is reported.
 */
export function lsappinfoReportsPid(output) {
  return /"?pid"?\s*=\s*\d+/i.test(output)
}
