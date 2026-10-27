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
 *   3. the desktop app's update menu (D15) — `check --json` on every
 *      platform, and on macOS `darwin-install` as the post-quit install
 *      half of the menu upgrade (the app hands off the verified dmg);
 *   4. humans/verify — `status`.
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

import { accessSync, appendFileSync, constants, existsSync, mkdirSync, readFileSync, rmSync, statfsSync, writeFileSync, writeSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseFeed, isUpdateNewer, resolveTargetUrl, isCacheFresh, scrubRelaunchEnv, lsappinfoReportsPid } from './update-lib.mjs'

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
 *
 * macOS: meaningless — the .app bundle IS the install (no owned root around
 * it), and the bundle is sealed (ad-hoc signature) and wholesale-replaced by
 * every upgrade, so NOTHING here may resolve into it. darwin callers use
 * stateDir() instead (the user domain), and channel() pins 'latest'.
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

/**
 * Installer-owned state (cache, staging, upgrade logs). Linux: the install
 * root's .aishell-update (install.sh's domain, survives upgrades because the
 * root is not the replaced directory). Windows (2026-10-20): externalized to
 * %USERPROFILE%\.aishell\update-state — NSIS /S reinstall triggers the old
 * uninstaller's install-dir cleanup, which would wipe a cache/staging left
 * inside the install dir (the same-incident class documented at
 * installRoot()); Windows has no installed-user-base yet (publish not live),
 * so the one-shot relocation carries no migration burden. macOS: the app
 * bundle is sealed and wholesale-replaced — state written inside it both
 * breaks the ad-hoc signature AND dies with every upgrade, so it lives in
 * the user domain instead (AI Shell data stays in ~/.aishell; this is
 * INSTALLER state, not user data). AISHELL_STATE_DIR overrides for verify
 * scenarios.
 */
function stateDir() {
  if (process.env.AISHELL_STATE_DIR !== undefined && process.env.AISHELL_STATE_DIR !== '') return process.env.AISHELL_STATE_DIR
  if (process.platform === 'darwin') {
    const home = process.env.HOME ?? userInfo().homedir()
    return join(home, 'Library', 'Application Support', 'AI Shell')
  }
  if (process.platform === 'win32') return join(process.env.USERPROFILE, '.aishell', 'update-state')
  return join(installRoot(), '.aishell-update')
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
 * The channel file location. Linux: .release-channel sits at the install
 * root (install.sh's contract, unchanged). Windows: externalized to stateDir
 * (NSIS cleans the install dir on upgrade). macOS never reaches here —
 * channel() pins 'latest' before the file question can arise.
 */
function channelFile() {
  return process.platform === 'win32'
    ? join(stateDir(), '.release-channel')
    : join(installRoot(), '.release-channel')
}

/**
 * @returns {string} channel this install tracks (install.sh's .release-channel).
 * macOS pins 'latest': the dmg contract writes no channel file (the bundle is
 * sealed and replaced whole), so there is nothing to read — and reading at
 * the bundle's Contents/ level must never become a thing.
 */
function channel() {
  if (process.platform === 'darwin') return 'latest'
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
  // English only (2026-10-21, user decision): a bilingual half-and-half
  // line reads as neither language; the CLI surface is all-English.
  return `new version ${newVersion} available, run: aishell upgrade`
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
    // artifactUrl: the ABSOLUTE download URL (feed-relative url resolved
    // against the feed location) — the desktop's macOS download step
    // (D15 rev13) curls exactly this; the raw relative url stays for
    // backwards-compatible readers.
    const feedBase = `${process.env.AISHELL_BUCKET_BASE?.replace(/\/+$/, '') || DEFAULT_BUCKET_BASE}/${channel()}/update.json`
    console.log(JSON.stringify({ version: localVersion(), target: r.target,
      update: r.update === undefined ? null : { version: r.update.version, url: r.update.targetEntry?.url,
        artifactUrl: resolveTargetUrl(feedBase, r.update.targetEntry?.url ?? ''), sha256: r.update.targetEntry?.sha256,
        // Optional changelog (2026-10-22): present → carried verbatim;
        // absent → key absent (never null — consumers treat absent as
        // "no display"). parseFeed already stripped a malformed field.
        ...(r.update.changelog === undefined ? {} : { changelog: r.update.changelog }) },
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
  if (r.update === undefined) { console.log('up to date'); return 0 }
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
      console.error('insufficient disk space ' + `(need ~600MB, have ${(free / 1048576).toFixed(0)}MB)`)
      console.error('run aishell upgrade manually')
      return 1
    }
  } catch { /* statfs unavailable — proceed; the download itself will fail loudly */ }

  /** Best-effort NDJSON progress line; a dead consumer never kills the body. */
  const report = (payload) => {
    if (progressFd === undefined) return
    try { writeSync(progressFd, `${JSON.stringify(payload)}\n`) } catch { /* EPIPE etc: progress is advisory */ }
  }

  console.log(`downloading ${entry.url} …`)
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
    writeFileSync(join(stagingDir(), 'ready.json'), JSON.stringify({ version: r.update.version, url: entry.url, sha256: entry.sha256, file: fileName, at: new Date().toISOString(),
      // Optional changelog (2026-10-22): rides the staging record so a
      // future ready-dialog consumer (D19 surface, out of scope now) has
      // the copy without a re-fetch. Zero consumers today.
      ...(r.update.changelog === undefined ? {} : { changelog: r.update.changelog }) }))
    console.log(`ready: ${fileName} (sha256 OK) — the desktop will offer to install it on quit, or run aishell upgrade`)
    return 0
  } catch (error) {
    cleanupPart()
    console.error(`aishell-update: download failed — ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}

// ---------- macOS install (menu upgrade handoff, D15 rev13) ----------

/** AppleScript string literal escape (dialog/notification texts). */
function escapeAppleScript(text) {
  return text.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
}

/**
 * `darwin-install` — the post-quit half of the macOS menu upgrade. The app's
 * main process downloads and verifies the pinned dmg itself (the 下载更新
 * click is the consent), then spawns this module detached with the artifact
 * path and its own PID, quits, and this subcommand finishes the job:
 * wait for exit → mount → replace → relaunch. The mount/copy/relaunch core
 * mirrors install.sh's field-tested darwin branch — keep the two in step.
 *
 * Stdout goes to a log under stateDir(); failures surface as an osascript
 * dialog naming that log (the app that spawned us is gone by then).
 * AISHELL_UPGRADE_LOCALE (zh|anything) picks the dialog language; the app
 * sets it from its own persisted locale preference. AISHELL_MAC_DEST_DIR
 * and AISHELL_MAC_RELAUNCH=0 pin the destination / skip the relaunch for
 * verify scenarios.
 */
async function cmdDarwinInstall(dmgPath, version, appPid) {
  const { spawnSync } = await import('node:child_process')
  const zh = process.env.AISHELL_UPGRADE_LOCALE === 'zh'
  mkdirSync(stateDir(), { recursive: true })
  const logPath = join(stateDir(), `upgrade-${new Date().toISOString().replace(/[:.]/g, '')}.log`)
  const log = (line) => {
    const stamped = `${new Date().toISOString()} ${line}`
    console.log(stamped)
    try { appendFileSync(logPath, `${stamped}\n`) } catch { /* the log is best-effort */ }
  }
  const fail = (message) => {
    const text = `${zh ? '升级失败，当前版本保持不变' : 'Upgrade failed — the current install is unchanged'} — ${message} (${zh ? '日志' : 'log'}: ${logPath})`
    spawnSync('osascript', ['-e', `display dialog "${escapeAppleScript(text)}" with title "AI Shell" buttons {"OK"} default button "OK"`], { stdio: 'ignore' })
    process.exit(1)
  }
  const run = (file, args, options) => spawnSync(file, args, { encoding: 'utf8', ...options })
  const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

  // 1. wait for the app to quit itself (clean quit: backend teardown takes
  //    seconds). We never kill it: our own command line runs under the same
  //    bundle binary, so a pkill pattern would match us too.
  const pid = Number(appPid)
  const alive = (p) => { try { process.kill(p, 0); return true } catch { return false } }
  if (!Number.isInteger(pid) || pid <= 0) fail(`bad app pid: ${appPid}`)
  const deadline = Date.now() + 30_000
  while (alive(pid) && Date.now() < deadline) await sleep(500)
  if (alive(pid)) fail(`the running app (pid ${pid}) did not exit within 30s — close it and check for updates again`)

  // 2. mount read-only, no Finder noise; the mount point is the LAST
  //    non-empty tab field of the last output line (volume names carry
  //    spaces and versions).
  const attach = run('hdiutil', ['attach', '-nobrowse', '-readonly', dmgPath])
  if (attach.status !== 0) fail(`hdiutil attach exited ${attach.status ?? 'signal'}`)
  let mountPoint = ''
  for (const field of ((attach.stdout ?? '').trimEnd().split('\n').pop() ?? '').split('\t')) {
    if (field.trim() !== '') mountPoint = field.trim()
  }
  if (mountPoint === '' || !existsSync(mountPoint)) fail('failed to parse the dmg mount point')
  const bundle = join(mountPoint, 'AI Shell.app')
  if (!existsSync(bundle)) {
    run('hdiutil', ['detach', mountPoint])
    fail(`dmg does not contain AI Shell.app (dmg kept at ${dmgPath})`)
  }

  // 3. replace the installed bundle: /Applications when writable, otherwise
  //    ~/Applications (install.sh's contract). A failed copy leaves the dmg
  //    in place for manual recovery — name it in the failure text.
  let destDir = process.env.AISHELL_MAC_DEST_DIR ?? ''
  if (destDir === '') {
    destDir = '/Applications'
    try { accessSync(destDir, constants.W_OK) } catch {
      destDir = join(process.env.HOME ?? userInfo().homedir(), 'Applications')
      mkdirSync(destDir, { recursive: true })
    }
  } else {
    mkdirSync(destDir, { recursive: true })
  }
  log(`replacing ${join(destDir, 'AI Shell.app')}`)
  rmSync(join(destDir, 'AI Shell.app'), { recursive: true, force: true })
  const copy = run('cp', ['-R', bundle, `${destDir}/`])
  if (copy.status !== 0) {
    run('hdiutil', ['detach', mountPoint])
    fail(`cp -R exited ${copy.status ?? 'signal'} — the old app was removed; the dmg is kept at ${dmgPath} for manual install`)
  }
  run('xattr', ['-dr', 'com.apple.quarantine', join(destDir, 'AI Shell.app')])
  run('hdiutil', ['detach', mountPoint])
  rmSync(dmgPath, { force: true })

  // 4. relaunch: `open` hands off to LaunchServices but PASSES THE CALLER'S
  //    ENVIRONMENT to the launched app (field-proven 2026-10-27: the job
  //    description carried ELECTRON_RUN_AS_NODE) — this updater runs in
  //    node mode, so an unscrubbed env boots the new app as a bare node
  //    process that exits instantly: the alpha.39→40 no-relaunch incident.
  //    The dying instance's single-instance lock can also silently eat the
  //    launch (the Linux chain's retry law) — verify via lsappinfo (GUI
  //    apps register there; this RUN_AS_NODE module never does) and retry,
  //    logging each miss (open status + raw probe output) so a failed
  //    relaunch leaves a diagnosis, not silence.
  let relaunched = true // only the retry loop below can falsify it
  if (process.env.AISHELL_MAC_RELAUNCH !== '0') {
    const openEnv = scrubRelaunchEnv(process.env)
    for (let attempt = 1; attempt <= 3; attempt++) {
      const opened = run('open', [join(destDir, 'AI Shell.app')], { env: openEnv })
      await sleep(3000)
      const probe = run('lsappinfo', ['info', '-only', 'PID', 'AI Shell'])
      if (lsappinfoReportsPid(probe.stdout ?? '')) { log('relaunch confirmed'); break }
      log(`relaunch attempt ${attempt} not confirmed (open status ${opened.status ?? 'signal'}, lsappinfo ${JSON.stringify(probe.stdout ?? '')})`)
      if (attempt < 3) await sleep(2000)
      else {
        relaunched = false
        log('relaunch not confirmed — the user can open the app manually')
      }
    }
  }
  log(`installed: ${version}`)
  const doneText = relaunched
    ? (zh ? `已升级到 ${version}，正在重新打开` : `Upgraded to ${version} — reopening`)
    : (zh ? `已升级到 ${version}，请手动打开应用` : `Upgraded to ${version} — please open the app manually`)
  spawnSync('osascript', ['-e',
    `display notification "${escapeAppleScript(doneText)}" with title "AI Shell"`], { stdio: 'ignore' })
  return 0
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
  console.log(`changelog: ${r.update === undefined || r.update.changelog === undefined ? 'no' : 'yes'}`)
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
  case 'darwin-install': {
    const [dmgPath, version, appPid] = rest
    if (process.platform !== 'darwin') { console.error('aishell-update: darwin-install is macOS-only'); process.exit(2) }
    if (dmgPath === undefined || version === undefined || appPid === undefined || !existsSync(dmgPath)) {
      console.error('usage: aishell-update.mjs darwin-install <dmg> <version> <app-pid>')
      process.exit(2)
    }
    try {
      process.exit(await cmdDarwinInstall(dmgPath, version, appPid))
    } catch (error) {
      // The app that spawned us is gone and stdio is ignored — an unhandled
      // throw here would be total silence. One generic dialog, best-effort.
      const message = error instanceof Error ? error.message : String(error)
      const { spawnSync } = await import('node:child_process')
      spawnSync('osascript', ['-e',
        `display dialog "${message.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}" with title "AI Shell" buttons {"OK"} default button "OK"`], { stdio: 'ignore' })
      process.exit(1)
    }
  }
  case 'status':
    process.exit(await cmdStatus())
  default:
    console.error('usage: aishell-update.mjs check [--json] [--force] | download [--progress-fd <fd>] | darwin-install <dmg> <version> <app-pid> | status')
    process.exit(2)
}
