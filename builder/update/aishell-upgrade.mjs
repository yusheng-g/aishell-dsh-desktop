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
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync, statfsSync, readdirSync, appendFileSync } from 'node:fs'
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

/**
 * DIAGNOSTIC rev (2026-10-21): the ACK=1 menu path spawns this chain with
 * stdio:'ignore' and the app has already quit — so a failure mid-chain
 * produces zero observable output and the user sees nothing. This appends a
 * timestamped line to update-state/upgrade.log so the root cause of a halted
 * chain (e.g. NSIS /S cannot replace a locked AI Shell.exe) is provable from
 * disk alone. Lives in stateDir() (NSIS-cleaned dir = untouched, survives).
 * Best-effort: never throws. Not a user-facing channel yet.
 */
function appendLog(line) {
  const stamp = new Date().toISOString()
  try {
    mkdirSync(stateDir(), { recursive: true })
    appendFileSync(join(stateDir(), 'upgrade.log'), `${stamp} ${line}\n`)
  } catch { /* best effort — diagnostics must never break the chain */ }
}

/**
 * Write the install-failed marker the progress window polls. For a LATE chain
 * failure (checksum fail, dispatch fail) the window is still on screen —
 * writing this file flips it to the fail state (holds + shows the failure)
 * instead of a separate MessageBox. The window is spawned at step 6 and rides
 * a cmd-start breakaway, so it survives the chain's exit and reads this marker
 * on its next poll (≤300ms). Best-effort: the chain still returns 1 / exits.
 */
function signalProgressFailed() {
  try {
    mkdirSync(stagingDir(), { recursive: true })
    writeFileSync(join(stagingDir(), 'install-failed'), String(Date.now()))
  } catch { /* best effort — the log still records the failure */ }
}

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
 * Spawn a PowerShell progress window that polls progress.txt.
 * Windows has no fifo — Node writes the file, PowerShell reads it (decision five).
 * Returns cleanup helpers; failure to spawn is non-fatal (the chain continues
 * headlessly, progress.txt still written for diagnostics).
 *
 * NOT detached (2026-10-22, the no-progress-bar incident, root cause #1): a
 * `detached: true` child on Windows gets DETACHED_PROCESS semantics and its
 * WinForms message loop dies within ~1s of `$f.Show()` — matrix-proven
 * (detached×stdio, 4 cells: both detached cells closed at t+1s before any
 * progress; both attached cells tracked 50→100 and closed correctly). The
 * window ran detached since alpha.36 and never once rendered for the user.
 * A plain (attached) child survives its parent's exit fine (orphan-proven:
 * parent exits at t+1s, window keeps polling and closes on the later 100) —
 * Windows does not tie plain children to the parent's lifetime, and the
 * chain process (pure node, no Job Object) exits without touching it.
 *
 * Session-ownership protocol (same incident, root cause #2): the chain
 * DELETES progress.txt before spawning this window, so the file a fresh
 * window reads belongs to THIS chain alone. Three window laws close the
 * incident class:
 *   - legacy-100 immunity: a stale 100 from a PREVIOUS chain (never cleaned)
 *     must not kill the window on its first poll — the window ignores 100
 *     until it has seen a real (<100) value from this session (field state:
 *     update-state carried progress.txt=100 from the 10-21 chain; a fresh
 *     window reading it on poll #1 would break the loop before rendering).
 *   - chain-death close: the window watches the CHAIN's pid (passed via
 *     env), not just the file — a chain that dies mid-download (checksum
 *     fail, netcut) leaves progress.txt frozen below 100 and a file-only
 *     window would hang forever. Mirrors the Linux fifo-EOF law (the zenity
 *     window dies with its writer).
 *   - stall close: a 15-minute no-file-write timeout closes the window even
 *     when the pid probe lies (a suspended-but-alive chain must not pin a
 *     dialog on screen indefinitely).
 *
 * The window removes its own script file at exit: the chain's close()
 * helper only runs while the chain still lives, but the chain EXITS at the
 * install dispatch (the Windows error-32 fix) long before the window's
 * terminal-100 — an exit-time self-cleanup in the script is the only
 * cleanup that actually runs on the happy path.
 *
 * Install-phase hold (2026-10-23, the silent-gap field report): the terminal
 * 100 used to close the window while the NSIS installer still ran (~30s of
 * no-feedback dark time before the relaunch). The Linux chain's law — the
 * zenity window "must outlive the whole chain" and HOLDS at 100 through
 * verify+replace — now applies here: at 100 the window switches to an
 * installing state (marquee bar + "installing…" text) and stays until the
 * relay writes the done marker (relay script writes install-done for BOTH
 * verdicts — verified or failed — so the window never hangs past the
 * relay). The chain-death and 15-min stall closes remain as backstops.
 */
function spawnProgressWindow(messages, newVersion, progressFile) {
  // Kill the previous session's file BEFORE spawning: the window's first
  // poll must never read another chain's state. This is the primary fix;
  // the window-side legacy-100 immunity below is defense in depth for the
  // race where a write from a dying older chain lands after this unlink.
  try { rmSync(progressFile, { force: true }) } catch { /* absent — clean */ }
  // Same session-ownership law for the relay's done marker: a stale one from
  // a previous session would close the window the moment it reaches the
  // installing state (the window checks it only while installing).
  try { rmSync(join(dirname(progressFile), 'install-done'), { force: true }) } catch { /* absent — clean */ }
  // Same law for the fail marker: a stale install-failed from a previous
  // session would flip the window to the fail state on its first poll. The
  // window-side timestamp guard below is defense in depth for the race where
  // a write from a dying older chain lands after this unlink.
  try { rmSync(join(dirname(progressFile), 'install-failed'), { force: true }) } catch { /* absent — clean */ }
  // The install-done marker lives beside progress.txt; the relay writes it.
  const doneFile = join(dirname(progressFile), 'install-done')
  // The install-failed marker: a late failure (checksum fail, dispatch fail,
  // relay install-fail) writes this instead of install-done. The window reads
  // it in BOTH download and installing phases and switches to a fail state —
  // one continuous window: download → install → fail, no separate MessageBox.
  const failedFile = join(dirname(progressFile), 'install-failed')
  const ps1 = [
    // CWD ISOLATION (2026-10-26, the dominant error-32 root cause): handle64
    // captured THIS powershell (the progress window, aishell-prog-*.ps1,
    // pid 3448) holding a File handle to the install ROOT "C:\...\AI Shell"
    // for the FULL install window + 80s+ after failure (it polls progress.txt
    // in a loop and only closes on install-done/install-failed or the 15-min
    // stall backstop — so on a failed install it lingers far past the
    // installer's exit). The chain process is taskkilled at dispatch (releases
    // its own cwd lock) and the watcher exits when the installer exits (short
    // lifetime), but THIS window outlives both — it was the dominant holder.
    // Spawned from the chain process (cwd = install root, exe dir) via
    // cmd-start breakaway, the powershell inherited that cwd and held it for
    // its whole lifetime. Windows treats a process's cwd as an open handle
    // to that directory — so this window blocked every MoveFileExW.
    // Fix: Set-Location to stateDir here, BEFORE Add-Type/Form creation (any
    // earlier file op could re-pin). The watcher has the same Set-Location
    // for the same reason (shorter lifetime but same cwd-lock mechanism).
    '$workDir = Join-Path $env:USERPROFILE ".aishell\\update-state"',
    'if (-not (Test-Path $workDir)) { New-Item -ItemType Directory -Path $workDir -Force | Out-Null }',
    'Set-Location -LiteralPath $workDir',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$f = New-Object System.Windows.Forms.Form',
    '$f.Text = $env:AISHELL_PROG_TITLE; $f.Width = 420; $f.Height = 130',
    '$f.StartPosition = "CenterScreen"; $f.FormBorderStyle = "FixedDialog"; $f.MaximizeBox = $false',
    '$b = New-Object System.Windows.Forms.ProgressBar',
    '$b.Width = 380; $b.Height = 20; $b.Left = 20; $b.Top = 20; $b.Minimum = 0; $b.Maximum = 100',
    '$l = New-Object System.Windows.Forms.Label; $l.Width = 380; $l.Left = 20; $l.Top = 50; $l.Text = $env:AISHELL_PROG_TEXT',
    '$f.Controls.Add($b); $f.Controls.Add($l); $f.Show() | Out-Null',
    '$sawReal = $false',
    '$installing = $false',
    '$installStart = [DateTime]::MinValue',
    '$lastWrite = [DateTime]::UtcNow',
    // Fail-state (2026-10-23, the silent-exit field report): a late failure
    // (checksum fail, dispatch fail, relay install-fail) writes install-failed
    // instead of install-done. The window switches to a fail state — bar
    // stops, label turns to the fail text, title gains a [FAIL] tag — and
    // HOLDS so the user sees the failure (the relay/chain has stdio:ignore, no
    // other channel reaches the user). A 60s timeout after the fail display
    // closes the window so it never pins a dialog on a user who walked away.
    '$failShown = $false',
    '$failTime = [DateTime]::MinValue',
    // $bootTime anchors the fail marker's timestamp guard (same law as the
    // install-done guard): a stale install-failed from a PREVIOUS session
    // predates this window's spawn and must never flip us to the fail state.
    '$bootTime = [DateTime]::UtcNow',
    'while (-not $f.IsDisposed) {',
    '  try { $v = [int](Get-Content $env:AISHELL_PROG_FILE -ErrorAction SilentlyContinue) } catch { $v = -1 }',
    '  if ($v -ge 0 -and $v -lt 100 -and $v -gt $b.Value) { $b.Value = $v; $sawReal = $true; $lastWrite = [DateTime]::UtcNow }',
    // Terminal 100: DO NOT close — switch to the installing state (Linux
    // hold-at-100 law). Marquee animation + installing text; the window now
    // waits for the relay's done marker (or the backstops below).
    '  elseif ($v -ge 100 -and $sawReal -and -not $installing) {',
    '    $installing = $true',
    '    $installStart = [DateTime]::UtcNow',
    '    $b.Style = [System.Windows.Forms.ProgressBarStyle]::Marquee',
    '    if ($env:AISHELL_PROG_INSTALL_TEXT) { $l.Text = $env:AISHELL_PROG_INSTALL_TEXT }',
    '  }',
    // A 100 with no prior real value is a LEGACY file (this session's writes
    // all carry $v -lt 100 until the terminal 100): ignore it, keep polling.
    '  elseif ($v -ge 100 -and -not $sawReal) { $v = -1 }',
    // Fail detection (download AND installing phases): the chain or relay
    // writes install-failed on a late failure. Checked BEFORE the done/close
    // logic so a fail marker always wins over a concurrent done marker.
    // Timestamp guard: LastWriteTimeUtc >= $bootTime rejects stale markers.
    '  if (-not $failShown) {',
    '    $failed = Get-Item $env:AISHELL_PROG_FAILED -ErrorAction SilentlyContinue',
    '    if ($failed -and $failed.LastWriteTimeUtc -ge $bootTime) {',
    '      $failShown = $true',
    '      $failTime = [DateTime]::UtcNow',
    '      $b.Style = [System.Windows.Forms.ProgressBarStyle]::Continuous',
    '      if ($env:AISHELL_PROG_FAIL_TEXT) { $l.Text = $env:AISHELL_PROG_FAIL_TEXT }',
    // Title gains a [FAIL] tag (ASCII — a Unicode mark like ✗ broke the
    // PowerShell double-quoted string parser under the test's ps1 extraction,
    // so keep the title mutation ASCII-safe).
    '      $f.Text = "[FAIL] " + $env:AISHELL_PROG_TITLE',
    '    }',
    '  }',
    // Fail state: HOLD for 60s so the user reads the failure, then close.
    // Suppresses the done-close, chain-death-close, and stall-close below —
    // once the fail state is shown, none of those should yank the window.
    '  if ($failShown) {',
    '    if ((([DateTime]::UtcNow) - $failTime).TotalSeconds -ge 60) { $f.Close(); break }',
    '    [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 300; continue',
    '  }',
    // Relay-done close: the relay writes install-done after BOTH verdicts.
    // Timestamp guard: a stale marker from a PREVIOUS session predates this
    // session's install start and must not close the window.
    '  if ($installing) {',
    '    $done = Get-Item $env:AISHELL_PROG_DONE -ErrorAction SilentlyContinue',
    '    if ($done -and $done.LastWriteTimeUtc -ge $installStart) { Start-Sleep -Milliseconds 400; $f.Close(); break }',
    '  }',
    // Chain-death close (DOWNLOAD phase only): the window dies with its chain
    // — a chain that dies mid-download (checksum fail, netcut) leaves
    // progress.txt frozen below 100 and a file-only window would hang forever.
    // Mirrors the Linux fifo-EOF law. In the INSTALL phase this law is
    // SUPPRESSED: the chain exits at the install dispatch BY DESIGN (the
    // Windows error-32 fix), so chain death there is expected — the relay's
    // done marker and the stall close own the window from that point.
    '  $chainAlive = $true',
    '  if ($env:AISHELL_PROG_CHAIN_PID) { $chainAlive = [bool](Get-Process -Id $env:AISHELL_PROG_CHAIN_PID -ErrorAction SilentlyContinue) }',
    '  if (-not $chainAlive -and -not $installing) { Start-Sleep -Milliseconds 800; $f.Close(); break }',
    // Stall close: no file write for 15 minutes → give up on this chain.
    '  $item = Get-Item $env:AISHELL_PROG_FILE -ErrorAction SilentlyContinue',
    '  if ($item -and $item.LastWriteTimeUtc -gt $lastWrite) { $lastWrite = $item.LastWriteTimeUtc }',
    '  if ((([DateTime]::UtcNow) - $lastWrite).TotalMinutes -ge 15) { $f.Close(); break }',
    '  [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 300',
    '}',
    // Self-cleanup: the chain that spawned us exits at install dispatch and
    // its close() never runs on the happy path — remove our own script.
    'Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue',
  ].join('\n')
  const tmpFile = join(tmpdir(), `aishell-prog-${Date.now()}.ps1`)
  try { writeFileSync(tmpFile, ps1) } catch { return { close() {} } }
  // Job-breakaway spawn (2026-10-23, the missing-window round): this chain
  // runs as the packaged exe in node persona — a child of Electron's Job
  // Object. A plain (non-detached) spawn works while the chain lives, but
  // the chain EXITS at the install dispatch BY DESIGN (error-32 fix) and
  // the Job close kills the window with it — the v2 hold-through-install
  // law can never engage (field-proven: download+install bars both gone;
  // v2c repro: window alive while chain lives, dead within 0.5s of exit).
  // The window therefore rides the same cmd-start breakaway as the watcher
  // (stage-bisect-proven: the full v2 script runs to the hold loop under
  // cmd-start). -WindowStyle Hidden + start /min: the PowerShell session is
  // hidden and the brief cmd bequest window is minimized — no stray console
  // flash (the WinForms $f.Show() still renders: -WindowStyle governs the
  // console host, not forms we create).
  const child = spawn('cmd.exe', ['/d', '/c', 'start', '""', '/min', 'powershell', '-NoProfile', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', tmpFile], {
    detached: true, stdio: 'ignore', windowsVerbatimArguments: true,
    // CWD ISOLATION: spawn the progress-window cmd with cwd OUT of the
    // install dir (same law as the watcher spawn). Without this, the
    // cmd/powershell inherit the chain process's cwd (= install root) and
    // the in-script Set-Location above is the only backstop. Set both so
    // the window never anchors the install dir via inherited cwd even for
    // the brief window before Set-Location runs.
    cwd: stateDir(),
    env: { ...process.env,
      AISHELL_PROG_TITLE: messages.title,
      AISHELL_PROG_TEXT: `${messages.upgrading} ${newVersion}…`,
      AISHELL_PROG_INSTALL_TEXT: messages.installing ?? `${messages.upgrading} ${newVersion}…`,
      AISHELL_PROG_FAIL_TEXT: messages.failShort ?? `${messages.failed}`,
      AISHELL_PROG_FILE: progressFile,
      AISHELL_PROG_DONE: doneFile,
      AISHELL_PROG_FAILED: failedFile,
      AISHELL_PROG_CHAIN_PID: String(process.pid) },
  })
  child.unref()
  return { close() { try { rmSync(tmpFile, { force: true }) } catch { /* best effort */ } } }
}

// ---------- step 7: install (dispatch + hand off) ----------

/**
 * Write a tiny self-contained relay script beside the upgrade module. After
 * the chain process exits (releasing the install-dir handle), this script
 * re-runs in ELECTRON_RUN_AS_NODE mode to verify the install, clean up, and
 * relaunch — completing steps 8-9 without holding the install-dir file lock.
 *
 * The script is a string literal (no dependency on the upgrade module's
 * helpers at relay time): it reads pending.json, checks the version file, and
 * either relaunches + exits 0, or surfaces the failure + exits 1. Best-effort
 * logging mirrors the chain's appendLog so a relay failure leaves a trace.
 */
function writeRelayScript() {
  // The relay is a self-contained ESM string (no import from the upgrade
  // module — at relay time the install dir has been renamed/swapped, so
  // resolving the module's own helpers is unreliable). It reads pending.json,
  // checks the version file, restores the channel, cleans staging, and
  // relaunches — steps 8-9 in the hand-off. Launched by the PowerShell
  // watcher in ELECTRON_RUN_AS_NODE mode after the installer exits.
  //
  // PATH LAW: the script is written to stateDir() (~/.aishell/update-state/),
  // NOT resourcesDir() — the NSIS /S reinstall swaps the install directory
  // (dshPromoteDirectories: old dir → .old-{GUID}, .new-{GUID} → install dir),
  // which would delete a relay written inside resources/. stateDir is external
  // to the install dir and survives the swap. The relay locates resources via
  // pending.json's execPath (dirname → install root → resources), NOT via
  // import.meta.url (its own location is stateDir, not resources).
  const script = [
    "import { spawn } from 'node:child_process'",
    "import { existsSync, readFileSync, writeFileSync, rmSync, mkdirSync, appendFileSync } from 'node:fs'",
    "import { join, dirname, basename } from 'node:path'",
    "const STATE = join(process.env.USERPROFILE ?? '', '.aishell', 'update-state')",
    "const STAGING = join(STATE, 'download')",
    "const PENDING = join(STATE, 'pending.json')",
    "const LOG = join(STATE, 'upgrade.log')",
    "// PROG_DONE: the progress window (if any) polls this file to know the",
    "// install finished — written on BOTH verdicts so the window never waits",
    "// on a dead relay. Stale markers from prior sessions are cleared here",
    "// (same session-ownership law as progress.txt).",
    "const PROG_DONE = join(STAGING, 'install-done')",
    "// PROG_FAILED: on a relay install-fail the relay writes THIS instead of",
    "// PROG_DONE so the progress window switches to its fail state (holds and",
    "// shows the failure) rather than closing and hiding the failure. Cleared",
    "// here for the same session-ownership reason as PROG_DONE.",
    "const PROG_FAILED = join(STAGING, 'install-failed')",
    "try { rmSync(PROG_DONE, { force: true }) } catch {}",
    "try { rmSync(PROG_FAILED, { force: true }) } catch {}",
    "const signalDone = () => { try { writeFileSync(PROG_DONE, String(Date.now())) } catch {} }",
    "const signalFailed = () => { try { writeFileSync(PROG_FAILED, String(Date.now())) } catch {} }",
    "const log = (l) => { try { mkdirSync(STATE, { recursive: true }); appendFileSync(LOG, `${new Date().toISOString()} ${l}\\n`) } catch {} }",
    "const exeName = (exe) => basename(exe);",
    "// RELAUNCH_ENV: this relay runs under ELECTRON_RUN_AS_NODE=1 (the watcher",
    "// sets it so the exe boots as node to execute THIS script). The relaunch",
    "// spawn must NOT inherit that var — without it scrubbed, the relaunched exe",
    "// boots as node (no script arg → reads EOF stdin → exits 0 instantly),",
    "// never becoming the GUI app. process.kill(pid,0) then throws every retry,",
    "// relay exits 0 thinking it succeeded, but nothing launched. This is the",
    "// root cause of \"已升级但没有自动启动\". Scrub ONLY this var (the sole switch",
    "// that decides node-vs-GUI); keep the rest of the env (USERPROFILE etc.).",
    "const RELAUNCH_ENV = (() => { const e = { ...process.env }; delete e.ELECTRON_RUN_AS_NODE; return e })()",
    "// Entry: the watcher passes 'verify' as argv[2]. pending.json presence is",
    "// the signal that a dispatch happened. execPath locates the (new) install.",
    "// The leading ; on the IIFE is load-bearing: without it ASI merges this",
    "// line with the prior `const exeName = (exe) => basename(exe)` (no trailing",
    "// ;) into `basename(exe)(async () => {...})()`, which binds the IIFE body",
    "// into exeName's arrow fn — never executed, exit 0, zero side effects.",
    ";(async () => {",
    "  log(`relay entry: pid=${process.pid} argv=${process.argv.slice(2).join(' ')}`)",
    "  let p",
    "  try { p = JSON.parse(readFileSync(PENDING, 'utf8')) } catch { log('relay: no pending.json — nothing to verify'); process.exit(0) }",
    "  // RES = resources dir, derived from the recorded exe path (NOT import.meta):",
    "  // exe = <installRoot>/AI Shell.exe → dirname = installRoot → + resources.",
    "  const installRoot = dirname(p.execPath ?? process.execPath)",
    "  const RES = join(installRoot, 'resources')",
    "  const setupPath = join(STAGING, p.file ?? '')",
    "  const versionFile = join(RES, 'aishell-version')",
    "  const installed = existsSync(versionFile) && readFileSync(versionFile, 'utf8').trim() === p.version",
    "  if (!installed) {",
    "    // Install did not land the target version (installer exit 2, dir-rename",
    "    // blocked, or not yet finished). Clean up + report the failure.",
    "    // Write the FAILED marker (not done) so the progress window switches to",
    "    // its fail state and HOLDS — the relay runs detached + stdio:ignore, so",
    "    // this file marker is the ONLY channel that reaches the user. Writing",
    "    // signalDone() here would close the window and hide the failure (the",
    "    // 2026-10-23 silent-exit field report: user saw the bar vanish with no",
    "    // message). The window holds 60s on the fail state then self-closes.",
    "    try { if (p.file) rmSync(setupPath, { force: true }) } catch {}",
    "    try { rmSync(PENDING, { force: true }) } catch {}",
    "    signalFailed()",
    "    log(`relay: version mismatch or install failed (expected ${p.version})`)",
    "    process.exit(1)",
    "  }",
    "  // Verified: restore channel (E1 law), clean staging, relaunch.",
    "  if (p.origChannel) {",
    "    const cf = join(STATE, '.release-channel')",
    "    const cur = existsSync(cf) ? readFileSync(cf, 'utf8').trim() : ''",
    "    if (p.origChannel !== cur) { try { writeFileSync(cf, `${p.origChannel}\\n`) } catch {} }",
    "  }",
    "  try { if (p.file) rmSync(setupPath, { force: true }) } catch {}",
    "  try { rmSync(PENDING, { force: true }) } catch {}",
    "  log(`relay: verified ${p.version}, relaunching`)",
    "  if (process.env.AISHELL_FROM_WRAPPER === '1') { signalDone(); process.exit(0) }",
    "  const exe = join(installRoot, exeName(p.execPath ?? process.execPath))",
    "  if (!existsSync(exe)) { signalDone(); process.exit(0) }",
    "  // 3×2s+4s retry: Electron single-instance lock (D8) lingers after the old",
    "  // process died; a too-fast relaunch hits the lock and silently quits.",
    "  for (let i = 0; i < 3; i++) {",
    "    const c = spawn(exe, [], { detached: true, stdio: 'ignore', env: RELAUNCH_ENV })",
    "    c.unref()",
    "    await new Promise(r => setTimeout(r, 2000))",
    "    try { process.kill(c.pid, 0); signalDone(); process.exit(0) } catch {}",
    "    await new Promise(r => setTimeout(r, 4000))",
    "  }",
    "  signalDone()",
    "  process.exit(0)",
    "})()",
  ].join('\n')
  const scriptPath = join(stateDir(), 'aishell-upgrade-relay.mjs')
  try { mkdirSync(stateDir(), { recursive: true }); writeFileSync(scriptPath, script) } catch { /* best effort — fatal below */ }
  return scriptPath
}

/**
 * Step 7 (dispatch): spawn the NSIS /S installer detached and RETURN at
 * once — the chain process must exit to release the install-directory file
 * handle (Windows error 32 on the dir-rename in dshPromoteDirectories). A
 * `spawnSync` here would keep this process alive holding the handle, and the
 * installer's atomic directory swap would fail every time.
 *
 * Hand-off contract: pending.json carries {version, origChannel, file,
 * installerPid, relayScript}. The chain then writes a Run/RunOnce entry that
 * launches aishell-upgrade-relay.mjs in ELECTRON_RUN_AS_NODE mode once THIS
 * process has exited; the relay completes steps 8-9 (verify + cleanup +
 * relaunch). See the D20 lesson in docs/spec/dset-patch-law.md.
 *
 * @returns {number} 0 = dispatched (install in flight); 1 = spawn error.
 */
function dispatchInstaller(setupPath, newVersion, origChannel, fileName) {
  const logLine = (line) => { try { appendLog(`[install] ${line}`) } catch { /* best effort */ } }
  logLine(`dispatch start: setup=${setupPath}`)
  logLine(`dispatch own pid=${process.pid} exeName=${exeName()} execPath=${process.execPath}`)

  // Write the pending state BEFORE spawning — if the spawn itself fails the
  // relay can still run on next app start and clean up.
  const pendingPath = join(stateDir(), 'pending.json')
  try {
    writeFileSync(pendingPath, JSON.stringify({
      version: newVersion,
      origChannel: origChannel || undefined,
      file: fileName,
      execPath: process.execPath,
      relayScript: 'aishell-upgrade-relay.mjs',
      spawnedAt: new Date().toISOString(),
    }, null, 0))
  } catch (error) {
    logLine(`pending.json write failed: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }

  // The relay script completes steps 8-9 after this process exits.
  let relayScriptPath
  try { relayScriptPath = writeRelayScript() }
  catch (error) {
    logLine(`relay script write failed: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }

  // Spawn the installer detached: it is an independent setup.exe process and
  // does not depend on this parent staying alive. unref() lets this process
  // exit without waiting for the child.
  const child = spawn(setupPath, ['/S'], {
    detached: true, stdio: 'ignore',
    env: { ...process.env },
  })
  child.unref()
  child.on('error', (error) => {
    logLine(`installer spawn error: ${error instanceof Error ? error.message : String(error)}`)
  })
  // Record the installer pid for the relay (diagnostic; the relay keys off
  // the version file, not the pid, but the pid proves the spawn landed).
  try {
    const pending = JSON.parse(readFileSync(pendingPath, 'utf8'))
    pending.installerPid = child.pid
    writeFileSync(pendingPath, JSON.stringify(pending, null, 0))
  } catch { /* best effort */ }
  logLine(`dispatch: installer spawned detached pid=${child.pid}, relay=${relayScriptPath}`)
  logLine(`dispatch: chain exiting to release install-dir handle (Windows error 32 fix)`)
  return 0
}

/**
 * Spawn a PowerShell watcher that waits for the NSIS installer process to
 * exit, then launches the relay in ELECTRON_RUN_AS_NODE mode to complete
 * steps 8-9 (verify + cleanup + relaunch).
 *
 * Why a separate watcher (not "next app start"): the upgrade is an immediate
 * scene — the user clicked 下载更新 and expects the app to restart when done.
 * The watcher bridges the gap between "chain exited" and "relay runs" so the
 * hand-off is seamless. It is powershell.exe (never loads the install-dir
 * exe), so it holds no handle that would block the directory rename.
 *
 * Job-breakaway spawn (2026-10-23, the no-relaunch incident): this chain
 * process runs as the packaged exe in node persona — a child of Electron's
 * Job Object. A `spawn('powershell', …, { detached: true })` from here does
 * NOT escape that Job: when this chain exits, Windows closes the Job and
 * kills the watcher before its script ever runs (matrix-proven 2026-10-23:
 * node->node detached SURVIVES the parent's exit, node->powershell detached
 * dies with zero script output, cmd-start-wrapped powershell survives —
 * the same law D15's menu path discovered for the chain itself). The
 * watcher therefore rides `cmd.exe /d /c start "" powershell …` — `start`
 * creates a process outside the Job (the D15 quote law applies: the first
 * `""` is the mandatory empty window title; each spaced argument quoted).
 *
 * The watcher uses Wait-Process -Id <pid> (precise, not process-name matching
 * which can false-match on a generic setup.exe name). The pid is read from
 * pending.json. A 3s grace after exit lets the dir-rename settle before the
 * relay reads the version file.
 */
function spawnWatcher(locale) {
  const ps1 = [
    '$ErrorActionPreference = "SilentlyContinue"',
    // CWD ISOLATION (2026-10-26): the watcher powershell is spawned from the
    // chain process (cwd = install root, exe dir) via cmd-start breakaway and
    // inherits that cwd. Windows treats a process's cwd as an open handle to
    // that directory — so without Set-Location the watcher would lock the
    // install dir for its whole lifetime (Wait-Process blocks until the
    // installer exits). handle64 confirmed this lock on the progress-window
    // powershell (the longer-lived sibling); the watcher holds the same lock
    // for a shorter window. Set-Location to stateDir (outside the install
    // root, survives the dir swap) BEFORE any file op that could re-pin.
    '$workDir = Join-Path $env:USERPROFILE ".aishell\\update-state"',
    'if (-not (Test-Path $workDir)) { New-Item -ItemType Directory -Path $workDir -Force | Out-Null }',
    'Set-Location -LiteralPath $workDir',
    // pending.json carries the installer pid + execPath the dispatch step recorded.
    '$pending = Join-Path $env:USERPROFILE ".aishell\\update-state\\pending.json"',
    '$p = $null',
    'try { $p = Get-Content $pending -Raw | ConvertFrom-Json } catch { }',
    'if ($p -eq $null -or $p.installerPid -eq $null) { exit 0 }',
    '$installerPid = [int]$p.installerPid',
    // Wait for the installer to exit (Wait-Process blocks until the pid dies).
    // 300s timeout guards against a hung installer; the relay then checks the
    // version file and exits 1 if the install never landed.
    'try { Wait-Process -Id $installerPid -Timeout 300 } catch { }',
    // Grace period: the dir-rename (dshPromoteDirectories) completes as the
    // installer exits; give the filesystem a moment to settle before the relay
    // reads the version file.
    'Start-Sleep -Seconds 3',
    // Launch the relay in node mode from the recorded exe path. The relay
    // script lives in stateDir (~/.aishell/update-state/), OUTSIDE the install
    // dir so it survives the NSIS directory swap. Split-Path $exe = install
    // root (the new exe lives there after the swap — path string unchanged).
    '$exe = $p.execPath',
    'if ($exe -eq $null -or $exe -eq "") { exit 0 }',
    '$relay = Join-Path $env:USERPROFILE ".aishell\\update-state\\aishell-upgrade-relay.mjs"',
    '$env:ELECTRON_RUN_AS_NODE = "1"',
    '$env:AISHELL_UPGRADE_LOCALE = "' + locale + '"',
    'Start-Process -FilePath $exe -ArgumentList @("--expose-internals", $relay, "verify") -WindowStyle Hidden -WorkingDirectory $workDir',
  ].join('\n')
  const tmpFile = join(tmpdir(), `aishell-watcher-${Date.now()}.ps1`)
  try { writeFileSync(tmpFile, ps1) } catch { return }
  // Job-breakaway channel (see docblock): cmd start creates the watcher
  // outside this process's Job Object. windowsVerbatimArguments keeps cmd's
  // own quote handling intact (the D15 law — the same form the menu path
  // uses to spawn this very chain). -WindowStyle Hidden keeps the cmd-start
  // breakaway from flashing a blank console window at the user (field report
  // 2026-10-23: "a blank PowerShell window appeared and disappeared" — the
  // watcher working, but visible; start's own console still flashes briefly
  // because cmd /c begets it — accepted, milliseconds, not worth a wscript
  // shim; the PowerShell session itself stays hidden).
  // CWD ISOLATION (cont.): spawn the watcher cmd with cwd OUT of the
  // install dir too. Without this, cmd/powershell inherit the chain
  // process's cwd (= install root, exe dir) and hold that dir open via
  // the inherited cwd for the whole install window (Wait-Process blocks
  // until the installer exits). stateDir is outside the install root by
  // design (lives in ~/.aishell, survives the dir swap).
  const watcherCwd = stateDir()
  const child = spawn('cmd.exe', ['/d', '/c', 'start', '""', '/min', 'powershell', '-NoProfile', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', tmpFile], {
    detached: true, stdio: 'ignore', windowsVerbatimArguments: true,
    cwd: watcherCwd,
    env: { ...process.env, AISHELL_UPGRADE_LOCALE: locale },
  })
  child.unref()
  appendLog(`[watcher] spawned via cmd-start (Job breakaway) pid=${child.pid}, waiting for installer pid (from pending.json)`)
}

// ---------- step 8-9: now in the relay (aishell-upgrade-relay.mjs) ----------
// Steps 8 (verify + channel restore) and 9 (relaunch) previously ran inline in
// main() after a synchronous spawnSync. They moved to the relay script because
// the chain process must EXIT before the installer can rename the install
// directory (Windows error 32 fix). The relay — spawned by the PowerShell
// watcher after the installer exits — reads pending.json, verifies the version
// file, restores the channel, cleans staging, and relaunches the new app. See
// writeRelayScript() for the inlined logic.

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
    upToDate: zh ? '已是最新(该通道没有更新的版本)' : 'up to date (no newer release on this channel)',
    updateAvailable: zh ? '发现新版本' : 'update available',
    // Window two-phase copy (2026-10-23 user feedback): the progress-bar
    // phase is the DOWNLOAD, so the first line says so; the second line
    // lands when the bar hits 100 and the installer takes over.
    upgrading: zh ? '正在下载' : 'Downloading',
    installing: zh ? '下载完成，正在安装，完成后将自动重启…' : 'Download done — installing; the app restarts when finished…',
    downloadingVersion: zh ? '正在下载新版本' : 'downloading the new version',
    downloading: zh ? '下载并安装(安装器可能请求关闭应用)…' : 'downloading and installing (the installer may ask to close the app)…',
    closing: zh ? 'AI Shell 正在运行，按授权直接关闭并升级' : 'closing the running app (pre-authorized)…',
    askHead: zh ? 'AI Shell 正在运行，升级需要先关闭它。' : 'AI Shell is running; upgrading must close it first.',
    askQuestion: zh ? '是否关闭并继续安装？' : 'Close it and continue?',
    askNote: zh ? '正在运行的任务将被中断' : 'running tasks will be interrupted',
    cancelled: zh ? '已取消，当前版本保持不变' : 'Cancelled — the current install is unchanged',
    failed: zh ? '升级失败，当前版本保持不变' : 'Upgrade failed — the current install is unchanged',
    // One-line fail label for the progress window's fail state (replaces the
    // installing marquee text). The fuller failed/dispatch-fail messages stay
    // for the early-fail MessageBox paths where the window does not exist.
    failShort: zh ? '升级失败，当前版本保持不变' : 'Upgrade failed — current install unchanged',
    checksumFailed: zh ? '校验失败，下载已丢弃' : 'checksum mismatch — download discarded',
    done1: zh ? '已升级到' : 'Upgraded to',
    done2: zh ? '数据与凭据不受影响' : 'user data untouched',
    done3: zh ? '重新打开 AI Shell 即可使用新版' : 'reopen AI Shell to run the new version',
  }
}

// ---------- UI helpers ----------

function showMessage(messages, type, text) {
  // ACK=1 (menu path, detached + stdio:ignore). Two sub-cases:
  //  - EARLY failure (check fail, disk-full) hits here BEFORE the progress
  //    window is spawned (step 6) — there is no visible UI at all, and the
  //    chain is about to return 1 / exit, so a synchronous MessageBox is safe
  //    (it blocks until the user clicks OK, then the process ends — exactly
  //    the "tell the user" behavior we want). This is the only ACK=1 path that
  //    reaches showMessage('error',…) now: late failures (checksum/dispatch/
  //    relay) write the install-failed marker and let the progress window show
  //    the failure instead.
  //  - INFO messages (checking, downloading…): the progress window is the
  //    visible UI for these, so console (stdio:ignore, invisible) is fine and
  //    non-blocking — never block the chain on an info MessageBox.
  if (process.env.AISHELL_UPGRADE_ACK === '1') {
    if (type === 'error') {
      try {
        spawnSync('powershell', ['-NoProfile', '-Command',
          'Add-Type -AssemblyName System.Windows.Forms;' +
          '[void][System.Windows.Forms.MessageBox]::Show($env:AISHELL_MSG_TEXT, $env:AISHELL_MSG_TITLE, 0, 16)',
        ], { env: { ...process.env, AISHELL_MSG_TEXT: text, AISHELL_MSG_TITLE: messages.title } })
      } catch { /* best effort — the chain still returns 1 */ }
      return
    }
    console.log(text)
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
  // DIAGNOSTIC rev: record chain entry so a halted chain leaves a trace even
  // under stdio:'ignore' (the ACK=1 menu path). ACK flag + stdio mode tell
  // exactly which user path ran; pid + exeName identify the file-lock holder.
  appendLog(`chain entry: pid=${process.pid} ack=${process.env.AISHELL_UPGRADE_ACK ?? '0'} ` +
    `tty=${hasTerminal} locale=${locale} execPath=${process.execPath} argv=${process.argv.slice(2).join(' ')}`)

  // Step 1: check --force (no cache; a fetch failure must NOT masquerade as "up to date")
  showMessage(messages, 'info', messages.checking)
  const check = await checkForUpdate()
  if (check.error) {
    appendLog(`check failed: ${check.error}`)
    showMessage(messages, 'error', `${locale === 'zh' ? '检查更新失败' : 'update check failed'}: ${check.error}`)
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
    appendLog(`step5: killing ${pids.length} running instance(s), then 1500ms lock wait`)
    await new Promise(r => setTimeout(r, 1500))
    appendLog(`step5: lock wait done, own pid still alive=${exeName()} (${process.pid})`)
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
    // Late failure with a progress window on screen: flip the window to its
    // fail state (it holds + shows the failure) rather than closing it and
    // surfacing a separate MessageBox. The window survives the chain's exit
    // via its cmd-start breakaway and reads this marker on its next poll.
    if (progressWindow) { signalProgressFailed(); appendLog(`step6: download/verify failed — ${err instanceof Error ? err.message : String(err)}`) }
    else showMessage(messages, 'error', `${messages.checksumFailed}: ${err instanceof Error ? err.message : String(err)}`)
    return 1
  }
  if (progressWindow) progressWindow.close()
  appendLog(`step6: download + verify done, setup written=${setupPath}`)

  // Step 7: dispatch the NSIS /S installer detached + spawn a watcher, then
  // EXIT. The chain process (AI Shell.exe in ELECTRON_RUN_AS_NODE mode) holds
  // the install-directory file handle; a synchronous spawnSync would keep it
  // alive and block the installer's directory rename (Windows error 32).
  // Dispatching detached + exiting releases the handle so dshPromoteDirectories
  // can rename the dir. The watcher (powershell.exe, no install-dir handle)
  // waits for the installer to finish, then launches the relay subcommand to
  // complete steps 8-9 (verify + cleanup + relaunch). See the D20 lesson.
  const dispatchRc = dispatchInstaller(setupPath, newVersion, origChannel, fileName)
  appendLog(`step7: dispatch exit=${dispatchRc}`)
  if (dispatchRc !== 0) {
    // Late failure: the progress window is on screen (installing state). Flip
    // it to the fail state rather than a separate MessageBox; same channel as
    // the checksum-fail and relay install-fail paths — one continuous window.
    if (progressWindow) signalProgressFailed()
    else showMessage(messages, 'error', `${messages.failed} (dispatch error)`)
    return 1
  }
  // The watcher launches the relay once the installer exits. The chain's job
  // ends here — exit 0 so the process dies and the install-dir handle releases.
  // Steps 8-9 run in the relay (aishell-upgrade-relay.mjs verify), spawned by
  // the watcher after the installer process is gone.
  spawnWatcher(locale)
  showMessage(messages, 'info', `${messages.upgrading} ${newVersion}…`)
  // Force-kill this chain process at the OS level before returning. The chain
  // runs as AI Shell.exe (in ELECTRON_RUN_AS_NODE mode) with cwd = the install
  // root (exe dir); Windows treats a process's cwd as an open handle to that
  // directory, so as long as this process is alive it locks the install dir
  // and MoveFileExW will fail (error 32). The installer is spawned detached +
  // unref'd above, so it runs independently of this process's lifetime; the
  // watcher (cmd-start breakaway) also survives. taskkill /F guarantees this
  // process is dead before the installer's dshFinishDirectories runs — a plain
  // return/process.exit(0) can defer actual process death long enough (Electron
  // libuv/Chromium shutdown is asynchronous) to overlap the install window.
  // NOTE: this kill releases the CHAIN's cwd lock only. The progress-window
  // powershell spawned earlier has its own cwd lock — released by the
  // Set-Location at the top of aishell-prog-*.ps1 (the actual root-cause fix,
  // 2026-10-26: that powershell lived 80s+ and was the dominant holder).
  appendLog(`chain: force-killing pid=${process.pid} (taskkill /F) to release cwd lock on install dir`)
  try { spawnSync('taskkill', ['/F', '/PID', String(process.pid)], { stdio: 'ignore' }) } catch { /* unreachable */ }
  // Fallback if taskkill somehow didn't kill us:
  process.exit(0)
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
