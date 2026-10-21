#!/usr/bin/env node
/**
 * aishell first-party upgrade executor — Windows leg (A3, plan §6; design §4.1).
 *
 * The user-facing install chain for Windows. Runs in ELECTRON_RUN_AS_NODE mode
 * against the packaged Electron binary — same invocation form as
 * aishell-update.mjs and the preinstaller — so it uses only stdlib +
 * update-lib.mjs (offline law: zero registry dependencies).
 *
 * Nine steps, aligned with the Linux `aishell upgrade` chain (builder/launcher/
 * aishell:153-577) one-for-one. Where Linux uses shell primitives (pgrep/pkill,
 * curl, tar, zenity), Windows uses Node + PowerShell (tasklist/taskkill, fetch,
 * NSIS /S, WinForms). The SEMANTICS match — same user-decision law, same
 * "check before download", same downgrade protection, same channel-pin.
 *
 * Phase 0 (task protection) is NOT here — it is the D14 hunk's job. When the
 * app menu spawns this chain (AISHELL_UPGRADE_ACK=1), the D14 hunk has already
 * called host.updateTasks('inspect'/'lock') + backend.stop() to gracefully
 * shut down the Host BEFORE spawning. This module only handles the residual
 * Electron shell (step 5) and the install proper (steps 6-9). When run from
 * the CLI (`aishell upgrade`), the app may or may not be running — if it is,
 * step 5 asks interactively.
 *
 * Exit codes:
 *   0 = done (upgraded, up-to-date, or user-declined — all non-failures)
 *   1 = check failed, download failed, install failed, or verify failed
 */
import { spawnSync, spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, statfsSync, readdirSync } from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { parseFeed, isUpdateNewer, resolveTargetUrl } from './update-lib.mjs'

const DEFAULT_BUCKET_BASE = 'https://aishell.obs.cn-north-4.myhuaweicloud.com/pkg'
const CHECK_TIMEOUT_MS = 5000
const DISK_NEEDED = 600 * 1024 * 1024

// ---------- layout helpers (mirror aishell-update.mjs) ----------

/** @returns {string} this module's resources/ directory (self-locating). */
function resourcesDir() { return dirname(dirname(fileURLToPath(import.meta.url))) }

/**
 * The INSTALL root. Same per-layout walk as aishell-update.mjs: three dirname
 * levels above this module. Windows NSIS: <root>/resources/aishell-update/…,
 * so the third dirname is the install root. Linux tarball: an extra
 * linux-unpacked/ level (not used by this module, but the walk stays safe).
 */
function installRoot() {
  let dir = dirname(fileURLToPath(import.meta.url)) // …/resources/aishell-update
  dir = dirname(dir)                                 // …/resources
  dir = dirname(dir)                                 // install root (win) / linux-unpacked (linux)
  return basename(dir) === 'linux-unpacked' ? dirname(dir) : dir
}

/** Externalized state dir (decision three): NSIS /S cleans the install dir. */
function stateDir() { return join(process.env.USERPROFILE, '.aishell', 'update-state') }
function channelFile() { return join(stateDir(), '.release-channel') }
function stagingDir() { return join(stateDir(), 'download') }

/** @returns {string} the running exe's name — self-resolved, never hardcoded (decision four). */
function exeName() { return basename(process.execPath) }

/** @returns {string} authoritative dist version from resources/aishell-version. */
function localVersion() {
  const file = join(resourcesDir(), 'aishell-version')
  if (!existsSync(file)) throw new Error(`aishell-upgrade: no aishell-version at ${file} — not an installed layout?`)
  const v = readFileSync(file, 'utf8').trim()
  if (v === '') throw new Error('aishell-upgrade: aishell-version is empty')
  return v
}

/** @returns {string} update target — this module is Windows-only. */
function localTarget() {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
  return `win-${arch}`
}

function readChannel() {
  return existsSync(channelFile()) ? readFileSync(channelFile(), 'utf8').trim() || 'latest' : 'latest'
}

// ---------- exported pure functions (unit-tested) ----------

/**
 * Parse tasklist /FO CSV /NH output into a PID list, excluding the own pid.
 * @param {string} csv - tasklist stdout.
 * @param {number} ownPid - this process's pid (the upgrade chain's).
 * @param {string} [exe] - image name to match (defaults to the running exe's
 *   name via exeName(); tests pass it explicitly since process.execPath in a
 *   test run is node, not the packaged Electron binary).
 * @returns {number[]} PIDs of other instances, excluding own.
 */
export function parseTasklistCsv(csv, ownPid, exe = exeName()) {
  const pids = []
  const want = (exe || '').toLowerCase()
  for (const line of (csv || '').split(/\r?\n/)) {
    if (!line.trim()) continue
    // CSV: "AI Shell.exe","1234","Console","1","123,456 K"
    const m = line.match(/^"([^"]+)","(\d+)"/)
    if (m && m[1].toLowerCase() === want) {
      const pid = parseInt(m[2], 10)
      if (pid !== ownPid && !pids.includes(pid)) pids.push(pid)
    }
  }
  return pids
}

/**
 * Extract locale.preference from a cordis.patch.yml document (entry-aware).
 * Ports the Linux launcher's awk logic verbatim: after a `- id: locale` list
 * entry, the next indented `preference:` under it; also accepts a top-level
 * `locale:` mapping. First match wins.
 * @param {string} text - cordis.patch.yml body.
 * @returns {string | null} e.g. 'zh', 'en', or null if not found.
 */
export function parseLocalePreference(text) {
  const lines = (text || '').split(/\r?\n/)
  let inEntry = false, inTop = false
  for (const line of lines) {
    if (/^- id:\s*locale\s*$/.test(line)) { inEntry = true; inTop = false; continue }
    if (inEntry && /^[^ \t#-]/.test(line)) inEntry = false
    if (inEntry) {
      const m = line.match(/^[ \t]+preference:[ \t]*(.*)$/)
      if (m) return m[1].replace(/^["']|["']$/g, '').trim()
    }
    if (/^locale:\s*$/.test(line)) { inTop = true; continue }
    if (inTop && /^[^ \t#-]/.test(line)) inTop = false
    if (inTop) {
      const m = line.match(/^[ \t]+preference:[ \t]*(.*)$/)
      if (m) return m[1].replace(/^["']|["']$/g, '').trim()
    }
  }
  return null
}

/**
 * Verify a buffer's sha256 against an expected digest (the no-half-install gate).
 * @returns {boolean} true if the hash matches.
 */
export function verifyBufferHash(buf, expectedSha256) {
  return createHash('sha256').update(buf).digest('hex') === expectedSha256
}

// ---------- step 1: check ----------

async function fetchFeed(feedUrl) {
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS)
    const response = await fetch(feedUrl, { signal: controller.signal, redirect: 'error' })
    clearTimeout(timer)
    if (!response.ok) return { ok: false, error: `feed HTTP ${response.status}` }
    return { ok: true, text: await response.text() }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Forced check (no cache — the decision to reinstall must reflect the live feed).
 * @returns {Promise<{newVersion?: string, downloadUrl?: string, sha256?: string, upToDate?: boolean, error?: string}>}
 */
async function checkForUpdate() {
  const bucketBase = (process.env.AISHELL_BUCKET_BASE || DEFAULT_BUCKET_BASE).replace(/\/+$/, '')
  const ch = readChannel()
  const feedUrl = `${bucketBase}/${ch}/update.json`
  const version = localVersion()
  const target = localTarget()

  const fetched = await fetchFeed(feedUrl)
  if (!fetched.ok) return { error: fetched.error }
  const parsed = parseFeed(fetched.text)
  if (!parsed.available) return { error: parsed.reason }
  if (!isUpdateNewer(parsed.feed.version, version)) return { upToDate: true, version }

  const entry = parsed.feed.targets[target]
  if (entry === undefined) return { error: `feed has no target ${target}` }

  // Pin the download URL to the VERSION directory (never latest — anti-race:
  // check and install bytes must match; a latest race between check and
  // download would break the sha256 contract). Same law as the Linux chain.
  const pinnedFeedUrl = `${bucketBase}/${parsed.feed.version}/update.json`
  const downloadUrl = resolveTargetUrl(pinnedFeedUrl, entry.url)
  return { newVersion: parsed.feed.version, downloadUrl, sha256: entry.sha256, fileName: entry.url.split('/').pop() }
}

// ---------- step 5: process detection / ask / kill ----------

function runningInstances() {
  const r = spawnSync('tasklist', ['/FI', `IMAGENAME eq ${exeName()}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8' })
  if (r.status !== 0 || !r.stdout) return []
  return parseTasklistCsv(r.stdout, process.pid)
}

function killTree(pid) {
  try { spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }) } catch { /* best effort */ }
}

async function askCloseTerminal(messages) {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  try {
    return await new Promise(resolve => {
      rl.question(`${messages.askHead}\n${messages.askQuestion} [y/N] `, answer => {
        resolve(/^(y|yes)/i.test((answer || '').trim()))
      })
    })
  } finally { rl.close() }
}

function askCloseHeadless(messages) {
  // PowerShell MessageBox.Show: buttons=4 (YesNo), icon=32 (Warning).
  // Returns DialogResult: Yes=6, No=7. Text passed via env to avoid escaping.
  const body = `${messages.askHead}\n${messages.askQuestion}\n(${messages.askNote})`
  const r = spawnSync('powershell', ['-NoProfile', '-Command',
    'Add-Type -AssemblyName System.Windows.Forms;' +
    '$r = [System.Windows.Forms.MessageBox]::Show($env:AISHELL_ASK_BODY, $env:AISHELL_ASK_TITLE, 4, 32);' +
    'exit [int]$r',
  ], { encoding: 'utf8', env: { ...process.env, AISHELL_ASK_BODY: body, AISHELL_ASK_TITLE: messages.title } })
  return r.status === 6
}

// ---------- step 6: download + verify ----------

/**
 * Stream-download with incremental sha256 + progress. The buffer stays in
 * memory until verification passes — a mismatch NEVER reaches disk (no
 * half-install, same law as aishell-update.mjs cmdDownload).
 */
async function downloadWithProgress(url, expectedSha256, onProgress) {
  const response = await fetch(url, { redirect: 'error' })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const total = parseInt(response.headers.get('content-length') || '0', 10)
  const hash = createHash('sha256')
  const chunks = []
  let received = 0
  for await (const chunk of response.body) {
    const buf = Buffer.from(chunk)
    chunks.push(buf)
    hash.update(buf)
    received += buf.length
    if (total > 0) onProgress(Math.min(100, Math.floor(received / total * 100)))
  }
  const buf = Buffer.concat(chunks)
  if (!verifyBufferHash(buf, expectedSha256)) {
    // Buffer never reached disk — "discard" is informational (same law as
    // aishell-update.mjs: writeFileSync below is the only write).
    throw new Error(`checksum mismatch — download discarded (expected ${expectedSha256.slice(0, 12)}…, got ${createHash('sha256').update(buf).digest('hex').slice(0, 12)}…)`)
  }
  return buf
}

/**
 * Spawn a detached PowerShell progress window that polls progress.txt.
 * Windows has no fifo — Node writes the file, PowerShell reads it (decision five).
 * Returns cleanup helpers; failure to spawn is non-fatal (the chain continues
 * headlessly, progress.txt still written for diagnostics).
 */
function spawnProgressWindow(messages, newVersion, progressFile) {
  const ps1 = [
    'Add-Type -AssemblyName System.Windows.Forms',
    '$f = New-Object System.Windows.Forms.Form',
    '$f.Text = $env:AISHELL_PROG_TITLE; $f.Width = 420; $f.Height = 130',
    '$f.StartPosition = "CenterScreen"; $f.FormBorderStyle = "FixedDialog"; $f.MaximizeBox = $false',
    '$b = New-Object System.Windows.Forms.ProgressBar',
    '$b.Width = 380; $b.Height = 20; $b.Left = 20; $b.Top = 20; $b.Minimum = 0; $b.Maximum = 100',
    '$l = New-Object System.Windows.Forms.Label; $l.Width = 380; $l.Left = 20; $l.Top = 50; $l.Text = $env:AISHELL_PROG_TEXT',
    '$f.Controls.Add($b); $f.Controls.Add($l); $f.Show() | Out-Null',
    'while (-not $f.IsDisposed) {',
    '  try { $v = [int](Get-Content $env:AISHELL_PROG_FILE -ErrorAction SilentlyContinue) } catch { $v = -1 }',
    '  if ($v -ge 0 -and $v -gt $b.Value) { $b.Value = [Math]::Min($v, 100) }',
    '  if ($v -ge 100) { Start-Sleep -Milliseconds 500; $f.Close(); break }',
    '  [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 300',
    '}',
  ].join('; ')
  const tmpFile = join(tmpdir(), `aishell-prog-${Date.now()}.ps1`)
  try { writeFileSync(tmpFile, ps1) } catch { return { close() {} } }
  const child = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tmpFile], {
    detached: true, stdio: 'ignore',
    env: { ...process.env,
      AISHELL_PROG_TITLE: messages.title,
      AISHELL_PROG_TEXT: `${messages.upgrading} ${newVersion}…`,
      AISHELL_PROG_FILE: progressFile },
  })
  child.unref()
  return { close() { try { rmSync(tmpFile, { force: true }) } catch { /* best effort */ } } }
}

// ---------- step 7: install ----------

function runInstaller(exePath) {
  // NSIS /S silent reinstall to the same InstallLocation (registry-recorded).
  // per-user (perMachine: false): no UAC, no UI. D12's customInstall macro is
  // idempotent — same $INSTDIR → PATH write skips.
  const r = spawnSync(exePath, ['/S'], { stdio: 'ignore' })
  return r.status ?? 1
}

// ---------- step 8: verify + restore ----------

function verifyInstalled(expectedVersion) {
  const file = join(resourcesDir(), 'aishell-version')
  if (!existsSync(file)) return false
  return readFileSync(file, 'utf8').trim() === expectedVersion
}

function restoreChannel(origChannel) {
  if (!origChannel) return
  const f = channelFile()
  const current = existsSync(f) ? readFileSync(f, 'utf8').trim() : ''
  if (origChannel !== current) {
    try { writeFileSync(f, `${origChannel}\n`) } catch { /* belt-and-braces, best effort */ }
  }
}

// ---------- step 9: relaunch ----------

async function relaunch() {
  // AISHELL_FROM_WRAPPER=1 → the wrapper's own startup-dialog path is flowing
  // into its app start; spawning a second instance would collide. (Windows P1
  // app-internal path does not set this — only the future wrapper would.)
  if (process.env.AISHELL_FROM_WRAPPER === '1') return
  const exe = join(installRoot(), exeName())
  if (!existsSync(exe)) return
  // 3×4s retry: the chain killed the old app moments ago; Electron teardown
  // holds the single-instance lock (D8) for seconds. A relaunch in that window
  // hits the lock and SILENTLY QUITS (D8's second-instance behavior). Stop as
  // soon as an instance survives 2s (same law as the Linux chain).
  for (let attempt = 0; attempt < 3; attempt++) {
    const child = spawn(exe, [], { detached: true, stdio: 'ignore' })
    child.unref()
    await new Promise(r => setTimeout(r, 2000))
    try { process.kill(child.pid, 0); return } catch { /* died — lock held; retry */ }
    await new Promise(r => setTimeout(r, 4000))
  }
}

// ---------- messages (bilingual, aligned with Linux T_* table) ----------

function resolveLocale() {
  const profilesDir = join(process.env.USERPROFILE, '.aishell', 'profiles')
  if (existsSync(profilesDir)) {
    for (const entry of readdirSync(profilesDir)) {
      const patchFile = join(profilesDir, entry, 'cordis.patch.yml')
      if (!existsSync(patchFile)) continue
      const pref = parseLocalePreference(readFileSync(patchFile, 'utf8'))
      if (pref) return pref.startsWith('zh') ? 'zh' : 'en'
    }
  }
  // Fallback: Intl locale (zh-CN → zh; everything else → en)
  const intl = Intl.DateTimeFormat().resolvedOptions().locale
  return intl.startsWith('zh') ? 'zh' : 'en'
}

function buildMessages(locale) {
  const zh = locale === 'zh'
  return {
    title: zh ? 'AI Shell 升级' : 'AI Shell Upgrade',
    checking: zh ? '正在检查更新…' : 'Checking for updates…',
    upToDate: zh ? '已是最新 / up to date (no newer release on this channel)' : 'up to date (no newer release on this channel)',
    updateAvailable: zh ? '发现新版本 / update available' : 'update available',
    upgrading: zh ? '正在升级到' : 'Upgrading to',
    downloading: zh ? '下载并安装 / downloading and installing (the installer may ask to close the app)…' : 'downloading and installing (the installer may ask to close the app)…',
    closing: zh ? 'AI Shell 正在运行，按授权直接关闭并升级 / closing the running app (pre-authorized)…' : 'closing the running app (pre-authorized)…',
    askHead: zh ? 'AI Shell 正在运行，升级需要先关闭它。' : 'AI Shell is running; upgrading must close it first.',
    askQuestion: zh ? '是否关闭并继续安装？' : 'Close it and continue?',
    askNote: zh ? '正在运行的任务将被中断' : 'running tasks will be interrupted',
    cancelled: zh ? '已取消，当前版本保持不变' : 'Cancelled — the current install is unchanged',
    failed: zh ? '升级失败，当前版本保持不变' : 'Upgrade failed — the current install is unchanged',
    checksumFailed: zh ? '校验失败，下载已丢弃' : 'checksum mismatch — download discarded',
    done1: zh ? '已升级到' : 'Upgraded to',
    done2: zh ? '数据与凭据不受影响' : 'user data untouched',
    done3: zh ? '重新打开 AI Shell 即可使用新版' : 'reopen AI Shell to run the new version',
  }
}

// ---------- UI helpers ----------

function showMessage(messages, type, text) {
  // ACK=1 (menu path, detached + stdio:ignore): NEVER block on a MessageBox —
  // the detached child has no visible window, so a synchronous MessageBox.Show
  // waits forever for an OK click that never comes, freezing the chain at the
  // "closing running app" step (field-diagnosed: app showed "重新连接中",
  // upgrade chain never reached download). Console output is non-blocking;
  // it goes to stdio:ignore (invisible) but the chain keeps moving. The
  // progress window (spawnProgressWindow) is the visible UI for ACK=1 paths.
  if (process.env.AISHELL_UPGRADE_ACK === '1') {
    if (type === 'error') console.error(text)
    else console.log(text)
    return
  }
  if (process.stdout.isTTY) {
    if (type === 'error') console.error(text)
    else console.log(text)
  } else {
    // Headless CLI path (no ACK): PowerShell MessageBox (0=OK, 64=info, 16=error)
    const icon = type === 'error' ? 16 : 64
    try {
      spawnSync('powershell', ['-NoProfile', '-Command',
        `Add-Type -AssemblyName System.Windows.Forms; [void][System.Windows.Forms.MessageBox]::Show($env:AISHELL_MSG_TEXT, $env:AISHELL_MSG_TITLE, 0, ${icon})`,
      ], { env: { ...process.env, AISHELL_MSG_TEXT: text, AISHELL_MSG_TITLE: messages.title } })
    } catch { /* best effort */ }
  }
}

// ---------- main (nine-step chain) ----------

class UserDeclined extends Error {
  constructor(msg) { super(msg); this.name = 'UserDeclined' }
}

async function main() {
  const locale = resolveLocale()
  const messages = buildMessages(locale)
  const hasTerminal = !!process.stdout.isTTY

  // Step 1: check --force (no cache; a fetch failure must NOT masquerade as "up to date")
  showMessage(messages, 'info', messages.checking)
  const check = await checkForUpdate()
  if (check.error) {
    showMessage(messages, 'error', `${locale === 'zh' ? '检查更新失败 / update check failed' : 'update check failed'}: ${check.error}`)
    return 1
  }
  if (check.upToDate) {
    showMessage(messages, 'info', messages.upToDate)
    return 0
  }
  const { newVersion, downloadUrl, sha256, fileName } = check
  showMessage(messages, 'info', `${messages.updateAvailable}: ${newVersion}`)

  // Step 2: save original channel (E1 law: a latest-tracking user keeps tracking latest)
  const origChannel = readChannel()

  // Step 4: pinned download URL already resolved in checkForUpdate (anti-latest-race)

  // Step 5: process detection / ask / kill
  // (Task protection phase 0 is the D14 hunk's job when ACK=1; this handles
  //  the residual Electron shell, or the interactive CLI path.)
  const pids = runningInstances()
  if (pids.length > 0) {
    if (process.env.AISHELL_UPGRADE_ACK === '1') {
      // Pre-authorized: the menu click already got consent via D14 task protection.
      showMessage(messages, 'info', messages.closing)
      for (const pid of pids) killTree(pid)
    } else {
      const consent = hasTerminal ? await askCloseTerminal(messages) : askCloseHeadless(messages)
      if (!consent) throw new UserDeclined(messages.cancelled)
      for (const pid of pids) killTree(pid)
    }
    // Let the OS release the exe file lock before the installer tries to replace it
    await new Promise(r => setTimeout(r, 1500))
  }

  // Step 6: download + sha256 verify
  showMessage(messages, 'info', messages.downloading)
  mkdirSync(stagingDir(), { recursive: true })

  // Disk-space pre-check (statfsSync throws on Windows — wmic fallback, else proceed)
  try {
    const fs = statfsSync(stagingDir())
    const free = Number(fs.bavail) * Number(fs.bsize)
    if (free < DISK_NEEDED) {
      showMessage(messages, 'error', `${locale === 'zh' ? '磁盘空间不足' : 'insufficient disk space'} (need ~600MB, have ${(free / 1048576).toFixed(0)}MB)`)
      return 1
    }
  } catch { /* statfsSync unavailable on Windows — proceed; download fails loudly */ }

  const progressFile = join(stagingDir(), 'progress.txt')
  const progressWindow = hasTerminal ? null : spawnProgressWindow(messages, newVersion, progressFile)
  const onProgress = pct => {
    if (hasTerminal) process.stdout.write(`\r${pct}% `)
    else try { writeFileSync(progressFile, `${pct}\n`) } catch { /* best effort */ }
  }

  let setupPath
  try {
    const buf = await downloadWithProgress(downloadUrl, sha256, onProgress)
    if (hasTerminal) process.stdout.write('\n')
    else try { writeFileSync(progressFile, '100\n') } catch { /* best effort */ }
    setupPath = join(stagingDir(), fileName)
    writeFileSync(setupPath, buf)
    writeFileSync(join(stagingDir(), 'ready.json'), JSON.stringify({ version: newVersion, url: downloadUrl, sha256, file: fileName, at: new Date().toISOString() }))
  } catch (err) {
    if (hasTerminal) process.stdout.write('\n')
    if (progressWindow) progressWindow.close()
    showMessage(messages, 'error', `${messages.checksumFailed}: ${err instanceof Error ? err.message : String(err)}`)
    return 1
  }
  if (progressWindow) progressWindow.close()

  // Step 7: NSIS /S silent reinstall
  const installRc = runInstaller(setupPath)
  if (installRc !== 0) {
    showMessage(messages, 'error', `${messages.failed} (installer exit ${installRc})`)
    return 1
  }

  // Step 8: verify + channel restore
  if (!verifyInstalled(newVersion)) {
    showMessage(messages, 'error', `${messages.failed} (aishell-version mismatch after install)`)
    return 1
  }
  restoreChannel(origChannel)

  // Cleanup staging (the setup.exe is no longer needed after a verified install)
  try { rmSync(setupPath, { force: true }) } catch { /* best effort */ }

  // Step 9: relaunch + success message
  showMessage(messages, 'info', `${messages.done1} ${newVersion} — ${messages.done2} (~/.aishell)`)
  showMessage(messages, 'info', messages.done3)
  await relaunch()
  return 0
}

// ---------- entry ----------

// Guarded: importing the module for tests must NOT run the chain. Node has no
// direct "is this the main module" for ESM the way CommonJS does, so we check
// argv — the upgrade subcommand is only present when invoked as a script.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [sub] = process.argv.slice(2)
  if (sub === 'upgrade') {
    main()
      .then(code => process.exit(code))
      .catch(err => {
        if (err instanceof UserDeclined) {
          // User choice, not a failure — exit 0 (mirrors Linux rc 90 → exit 0)
          const messages = buildMessages(resolveLocale())
          showMessage(messages, 'info', err.message)
          process.exit(0)
        }
        const messages = buildMessages(resolveLocale())
        showMessage(messages, 'error', `${messages.failed}: ${err instanceof Error ? err.message : String(err)}`)
        process.exit(1)
      })
  } else {
    console.error('usage: aishell-upgrade.mjs upgrade')
    process.exit(2)
  }
}
