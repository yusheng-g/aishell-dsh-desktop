#!/usr/bin/env node
/**
 * aishell first-party updater runtime (A3, plan §6 row A3; design §4-§5).
 *
 * Shipped in extraResources as resources/aishell-update/ — zero registry
 * dependencies (offline law), invoked three ways (one implementation):
 *
 *   1. builder/launcher/aishell — background `check` before the preinstall
 *      guard: one-line notice, never blocks, any failure = silence;
 *   2. builder/install/aishell-desktop wrapper — `check`/`download` for the
 *      apply-on-quit desktop semantics;
 *   3. humans/verify — `status`.
 *
 * Invocation form follows the preinstall module: the Electron binary in
 * Node mode (ELECTRON_RUN_AS_NODE) or any node — this file uses only
 * stdlib + update-lib.mjs, so plain `node` works for development.
 *
 * Exit codes (launcher treats non-zero as silence):
 *   0 = done (update available, no update, or clean status)
 *   1 = forced check failed to reach/parse the feed (never used by the
 *       background path; `aishell upgrade` surfaces it to the user)
 */

import { existsSync, mkdirSync, readFileSync, rmSync, statfsSync, writeFileSync, writeSync } from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseFeed, isUpdateNewer, resolveTargetUrl, isCacheFresh } from './update-lib.mjs'

const DEFAULT_BUCKET_BASE = 'https://aishell.obs.cn-north-4.myhuaweicloud.com/pkg'
const CHECK_TIMEOUT_MS = 5000

/** @returns {string} this module's resources/ directory (self-locating like the launcher). */
function resourcesDir() {
  return dirname(dirname(fileURLToPath(import.meta.url)))
}

/**
 * The INSTALL root — ~/.aishell-app, the directory install.sh owns.
 * Layout: <installRoot>/linux-unpacked/resources/aishell-update/… — so the
 * root is THREE dirname levels above this module (module → aishell-update →
 * resources → linux-unpacked → root). Found live in the battery: deriving it
 * as resources/'s parent returned linux-unpacked instead, which (a) put the
 * cache/staging INSIDE the directory every upgrade wholesale-replaces (a
 * staged apply-on-quit package would be wiped by the very upgrade that was
 * about to install it), (b) missed .release-channel (one level higher), so
 * every pinned-channel install silently fell back to tracking latest, and
 * (c) Windows NSIS layout differs (resources/ sits directly under the
 * install dir), which the launcher-equivalent per-layout walk below mirrors
 * — same approach as the launcher's own self-resolution.
 */
function installRoot() {
  let dir = dirname(fileURLToPath(import.meta.url)) // …/resources/aishell-update
  dir = dirname(dir)                                 // …/resources
  dir = dirname(dir)                                 // …/linux-unpacked (linux tarball layout)
  const parent = dirname(dir)                         // …/install-root candidate
  // Linux tarball: resources under <root>/linux-unpacked/resources → root is
  // one more level. Windows NSIS: <root>/resources directly → root is `dir`.
  return basename(dir) === 'linux-unpacked' ? parent : dir
}

/** @returns {string} authoritative dist version written by cli.mjs at build time. */
function localVersion() {
  const file = join(resourcesDir(), 'aishell-version')
  if (!existsSync(file)) {
    // Non-installed layouts (running straight from a build worktree) have no
    // version file — report it distinctly instead of a raw ENOENT stack (a
    // dev-CDP session surfaced "exit 1" with no context).
    throw new Error(`aishell-update: no aishell-version at ${file} — not an installed layout?`)
  }
  const v = readFileSync(file, 'utf8').trim()
  if (v === '') throw new Error('aishell-update: aishell-version is empty')
  return v
}

/**
 * Externalized state directory (Windows, 2026-10-20): NSIS /S reinstall
 * triggers the old uninstaller's install-dir cleanup, which would wipe a
 * cache/staging/.release-channel left inside the install dir — exactly the
 * Linux same-incident class documented at installRoot() above (a staged
 * apply-on-quit package wiped by the very upgrade about to install it).
 * Windows has no installed-user-base yet (publish not live), so one-shot
 * relocation to %USERPROFILE%\.aishell\update-state\ carries no migration
 * burden. Linux keeps its installRoot()-anchored layout unchanged — the
 * tarball-replace upgrade model never cleans the install dir.
 */
function stateDir() {
  return process.platform === 'win32'
    ? join(process.env.USERPROFILE, '.aishell', 'update-state')
    : join(installRoot(), '.aishell-update')
}

/**
 * The channel file location. Linux: .release-channel sits at the install
 * root (install.sh's contract, unchanged). Windows: externalized to stateDir
 * (NSIS cleans the install dir on upgrade).
 */
function channelFile() {
  return process.platform === 'win32'
    ? join(stateDir(), '.release-channel')
    : join(installRoot(), '.release-channel')
}

/** @returns {string} channel this install tracks (install.sh's .release-channel). */
function channel() {
  const f = channelFile()
  return existsSync(f) ? readFileSync(f, 'utf8').trim() || 'latest' : 'latest'
}

/** @returns {'linux-x64' | 'linux-arm64' | 'win-x64'} update target for this host. */
function localTarget() {
  const os = process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux'
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
  return `${os}-${arch}`
}

function cacheDir() { return stateDir() }
function cacheFile() { return join(cacheDir(), 'cache.json') }
function stagingDir() { return join(stateDir(), 'download') }

/**
 * Read the last successful check state, if any.
 * @returns {{ fetchedAtWallMs: number, feedUrl: string, feed: object } | undefined}
 */
function readCache() {
  try {
    const c = JSON.parse(readFileSync(cacheFile(), 'utf8'))
    if (typeof c.fetchedAtWallMs === 'number' && typeof c.feedUrl === 'string' && typeof c.feed === 'object') return c
  } catch { /* absent or corrupt — treat as no cache */ }
  return undefined
}

function writeCache(feedUrl, feed) {
  try {
    mkdirSync(cacheDir(), { recursive: true })
    writeFileSync(cacheFile(), JSON.stringify({ fetchedAtWallMs: Date.now(), feedUrl, feed }))
  } catch { /* cache write is best-effort; the check still succeeds */ }
}

/**
 * Fetch the channel feed with a timeout; returns {ok, text, feedUrl} or {ok:false, error}.
 * Global fetch (node >= 18 / ELECTRON_RUN_AS_NODE) — no extra dependencies.
 */
async function fetchFeed(feedUrl) {
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS)
    const response = await fetch(feedUrl, { signal: controller.signal, redirect: 'error' })
    clearTimeout(timer)
    if (!response.ok) return { ok: false, error: `feed HTTP ${response.status}` }
    return { ok: true, text: await response.text(), feedUrl }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * The check core: local version + channel + cache → feed → availability.
 * @param {boolean} forceNetwork - Skip the cache fast path (upgrade command:
 *   the decision to reinstall must reflect the live feed, and a fetch
 *   failure must surface as an error instead of hiding behind "up to date").
 * @returns {Promise<{ update: object | undefined, notice: string | undefined, error: string | undefined, target: string, fromCache: boolean }>}
 */
async function runCheck(forceNetwork = false) {
  const bucketBase = process.env.AISHELL_BUCKET_BASE?.replace(/\/+$/, '') || DEFAULT_BUCKET_BASE
  const ch = channel()
  const feedUrl = `${bucketBase}/${ch}/update.json`
  const version = localVersion()
  const target = localTarget()

  if (!forceNetwork) {
    const cached = readCache()
    if (cached !== undefined && cached.feedUrl === feedUrl
      && isCacheFresh(cached.fetchedAtWallMs, Date.now(), undefined, cached.feed?.version, version)) {
      const parsed = parseFeed(JSON.stringify(cached.feed))
      if (parsed.available && isUpdateNewer(parsed.feed.version, version)) {
        return { update: { ...parsed.feed, targetEntry: parsed.feed.targets[target] }, notice: noticeLine(parsed.feed.version), target, fromCache: true }
      }
      return { update: undefined, notice: undefined, error: undefined, target, fromCache: true }
    }
  }

  const fetched = await fetchFeed(feedUrl)
  if (!fetched.ok) return { update: undefined, notice: undefined, error: fetched.error, target, fromCache: false }
  const parsed = parseFeed(fetched.text)
  if (!parsed.available) return { update: undefined, notice: undefined, error: parsed.reason, target, fromCache: false }
  writeCache(feedUrl, parsed.feed)

  if (!isUpdateNewer(parsed.feed.version, version)) {
    return { update: undefined, notice: undefined, error: undefined, target, fromCache: false }
  }
  const entry = parsed.feed.targets[target]
  if (entry === undefined) {
    return { update: undefined, notice: undefined, error: `feed has no target ${target}`, target, fromCache: false }
  }
  return { update: { ...parsed.feed, targetEntry: entry }, notice: noticeLine(parsed.feed.version), target, fromCache: false }
}

function noticeLine(newVersion) {
  // User-decision semantics (2026-10-16): the notice informs, the user
  // decides. No "auto-install" phrasing — nothing installs itself.
  return `AI Shell ${newVersion} 可用 — 运行 aishell upgrade 升级 / update available: run aishell upgrade`
}

// ---------- subcommands ----------

/**
 * `check` subcommand. The background path (launcher, desktop wrapper) is
 * notice-or-silence, exit 0 always. The `--force` flag is the upgrade
 * command's pre-flight: skip the cache AND let a fetch/parse failure exit
 * non-zero, because "cannot reach the feed" must not masquerade as "up to
 * date" in a decision the user acts on (the module's exit-code contract).
 */
async function cmdCheck({ json = false, force = false } = {}) {
  const r = await runCheck(force)
  if (json) {
    console.log(JSON.stringify({ version: localVersion(), target: r.target,
      update: r.update === undefined ? null : { version: r.update.version, url: r.update.targetEntry?.url, sha256: r.update.targetEntry?.sha256 },
      fromCache: r.fromCache, error: r.error ?? null }))
    return force && r.error !== undefined ? 1 : 0
  }
  if (r.notice !== undefined) console.log(r.notice)
  return 0 // background law: notice or silence, never an error line
}

/**
 * Download the update's artifact for this target into the staging dir and
 * verify its sha256 (the install.sh contract, node-side: same sidecar
 * format, same abort-on-mismatch law). Partial downloads are removed.
 *
 * Streaming form (the desktop button's progress channel, 2026-10-21):
 * `--progress-fd <fd>` turns the download into a chunk-streaming pipeline
 * (streaming sha256 + streaming file write) and reports real percentages as
 * one NDJSON line per integer percent to the given fd. The fd is OPTIONAL
 * and OPTIONAL by design: every existing caller (launcher, wrapper, humans)
 * passes no fd and gets the exact stock behavior — zero extra output, same
 * exit codes. Progress writes are best-effort: a dead progress reader
 * (EPIPE — the desktop main process crashed before it could SIGTERM us)
 * must never kill the download itself, which may still complete and land
 * ready.json for the next session.
 * @param {{ progressFd?: number }} [options]
 */
async function cmdDownload({ progressFd } = {}) {
  const r = await runCheck(true)
  if (r.error !== undefined) { console.error(`aishell-update: ${r.error}`); return 1 }
  if (r.update === undefined) { console.log('已是最新 / up to date'); return 0 }
  const entry = r.update.targetEntry
  const url = resolveTargetUrl(`${process.env.AISHELL_BUCKET_BASE?.replace(/\/+$/, '') || DEFAULT_BUCKET_BASE}/${channel()}/update.json`, entry.url)
  mkdirSync(stagingDir(), { recursive: true })
  const fileName = entry.url.split('/').pop()
  const artifactPath = join(stagingDir(), fileName)
  // Streaming staging file: .part during the body, renamed only after the
  // sha256 verdict — a ready.json landing beside a half-written artifact is
  // impossible by construction (same law as the buffered form).
  const partPath = `${artifactPath}.part`

  // Order law (2026-10-21): clear any leftover .part BEFORE the free-space
  // pre-check — a leftover from a killed session occupies the very space the
  // check measures, and a 400MB zombie could flunk a legitimate download.
  rmSync(partPath, { force: true })
  // SIGTERM cleanup (the desktop bridge kills an in-flight download when the
  // user quits the app): removing the .part here, in the signal handler, is
  // half of the double guarantee; the pre-unlink above is the other half.
  const cleanupPart = () => { try { rmSync(partPath, { force: true }) } catch { /* already gone */ } }
  process.on('SIGTERM', () => { cleanupPart(); process.exit(1) })

  // Free-space pre-check (E4): the tarball plus headroom for the unpack.
  try {
    const fs = statfsSync(stagingDir())
    const free = Number(fs.bavail) * Number(fs.bsize)
    const needed = 600 * 1024 * 1024
    if (free < needed) {
      console.error(`aishell-update: 磁盘空间不足 / insufficient disk space (need ~600MB, have ${(free / 1048576).toFixed(0)}MB)`)
      console.error('可运行 aishell upgrade 手动升级 / run aishell upgrade manually')
      return 1
    }
  } catch { /* statfs unavailable — proceed; the download itself will fail loudly */ }

  /** Best-effort NDJSON progress line; a dead consumer never kills the body. */
  const report = (payload) => {
    if (progressFd === undefined) return
    try { writeSync(progressFd, `${JSON.stringify(payload)}\n`) } catch { /* EPIPE etc: progress is advisory */ }
  }

  console.log(`下载 / downloading ${entry.url} …`)
  // No overall timeout ON PURPOSE for the body: a ~450MB artifact over a
  // slow intranet link legitimately takes minutes, and the desktop wrapper
  // runs this in the background. A HUNG server, though, must not pin a
  // connection forever — undici's default headers timeout (300s) closes a
  // dead server; a stalled-but-open connection is the remaining window and
  // is accepted (the next check cycle re-runs download; staging leftovers
  // from a partial body never carry ready.json, so nothing half-applies).
  try {
    const response = await fetch(url, { redirect: 'error' })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    if (response.body === null) throw new Error('response has no body')
    const { createHash } = await import('node:crypto')
    const { openSync, closeSync, renameSync } = await import('node:fs')
    const hash = createHash('sha256')
    const total = Number(response.headers.get('content-length')) || 0
    // content-length absent or zero (chunked transfer): keep downloading,
    // report bytes without a percentage — the consumer renders the busy
    // state on a missing percent (official component contract).
    let received = 0
    let lastPercent = -1
    // Baseline line: real sockets deliver the first data event already
    // carrying bytes, so percent 0 would otherwise never emit — and the
    // consumer (the desktop bridge) needs an explicit "download started"
    // transition before any progress.
    if (total > 0) { lastPercent = 0; report({ received: 0, total, percent: 0 }) }
    const out = openSync(partPath, 'w')
    try {
      for await (const chunk of response.body) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        hash.update(buf)
        let offset = 0
        while (offset < buf.length) offset += writeSync(out, buf, offset)
        received += buf.length
        if (total > 0) {
          const percent = Math.floor((received / total) * 100)
          if (percent > lastPercent) { lastPercent = percent; report({ received, total, percent }) }
        } else {
          report({ received })
        }
      }
      report({ done: true })
    } finally {
      closeSync(out)
    }
    const actual = hash.digest('hex')
    if (actual !== entry.sha256) {
      // The .part never graduated: "discard" removes it here, keeping the
      // staging dir free of unverifiable bytes. ready.json only ever lands
      // after the rename below — partial state cannot half-apply.
      cleanupPart()
      console.error(`aishell-update: checksum mismatch — download discarded (expected ${entry.sha256.slice(0, 12)}…, got ${actual.slice(0, 12)}…)`)
      return 1
    }
    renameSync(partPath, artifactPath)
    writeFileSync(join(stagingDir(), 'ready.json'), JSON.stringify({ version: r.update.version, url: entry.url, sha256: entry.sha256, file: fileName, at: new Date().toISOString() }))
    console.log(`就绪 / ready: ${fileName} (sha256 OK) — 退出桌面版时自动安装,或运行 aishell upgrade`)
    return 0
  } catch (error) {
    cleanupPart()
    console.error(`aishell-update: download failed — ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}

async function cmdStatus() {
  const r = await runCheck()
  const staged = join(stagingDir(), 'ready.json')
  // A corrupt ready.json must not crash the diagnostic (a stack trace here
  // would hide the very state the human is asking about); report it as such.
  let stagedVersion = 'none'
  if (existsSync(staged)) {
    try { stagedVersion = JSON.parse(readFileSync(staged, 'utf8')).version ?? 'corrupt' } catch { stagedVersion = 'corrupt' }
  }
  console.log(`version:   ${localVersion()}`)
  console.log(`channel:   ${channel()}`)
  console.log(`target:    ${r.target}`)
  console.log(`latest:    ${r.update === undefined ? '(no update)' : r.update.version}${r.fromCache ? ' (cached)' : ''}`)
  console.log(`staged:    ${stagedVersion}`)
  if (r.error !== undefined) console.log(`check:     ${r.error} (silent in background use)`)
  return 0
}

// ---------- entry ----------

const [sub, ...rest] = process.argv.slice(2)
switch (sub) {
  case 'check': {
    const json = rest.includes('--json')
    const force = rest.includes('--force')
    process.exit(await cmdCheck({ json, force }))
  }
  case 'download': {
    // --progress-fd <fd>: optional NDJSON progress channel for the desktop
    // button bridge (see cmdDownload's docblock). Absent → stock behavior.
    const i = rest.indexOf('--progress-fd')
    const progressFd = i >= 0 && /^\d+$/.test(rest[i + 1] ?? '') ? Number(rest[i + 1]) : undefined
    process.exit(await cmdDownload({ progressFd }))
  }
  case 'status':
    process.exit(await cmdStatus())
  default:
    console.error('usage: aishell-update.mjs check [--json] [--force] | download [--progress-fd <fd>] | status')
    process.exit(2)
}
