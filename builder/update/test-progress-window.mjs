// Incident smoke test for the progress-window protocol (v3: cmd-start breakaway).
// Renders the REAL ps1 from aishell-upgrade.mjs source, launches it via the
// SAME cmd-start Job-breakaway the chain uses, and replays the field scenarios.
// Window liveness is probed by counting powershell processes running the
// rendered script (the cmd launcher exits immediately — exitCode is useless).
import { writeFileSync, readFileSync, rmSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import os from 'node:os'

const dir = join(os.tmpdir(), 'aishell-prog-incident-test')
rmSync(dir, { recursive: true, force: true })
mkdirSync(dir, { recursive: true })
const progressFile = join(dir, 'progress.txt')
const doneFile = join(dir, 'install-done')
const failedFile = join(dir, 'install-failed')
const logFile = join(dir, 'win-debug.log')
const pidMarker = join(dir, 'window.pid')

// Extract the ps1 array from the module source (the same text the chain writes)
const src = readFileSync(new URL('./aishell-upgrade.mjs', import.meta.url), 'utf8')
const i = src.indexOf('function spawnProgressWindow')
const j = src.indexOf('function writeRelayScript')
const seg = src.slice(i, j)
const a = seg.indexOf('const ps1 = [')
const b = seg.indexOf("].join('\n')")
const lines = seg.slice(a + 'const ps1 = ['.length, b)
  .split('\n').map(l => l.trim()).filter(l => l.startsWith("'"))
const ps1 = lines.map(l => l.replace(/,$/, '').slice(1, -1)).join('\n')

// Optional loop instrumentation (AISHELL_PROG_DEBUG=1)
let script = ps1
// Pid marker for liveness probing (always on — the test's countWindows reads it)
script = script.replace(/\$f = New-Object System\.Windows\.Forms\.Form/,
  `$f = New-Object System.Windows.Forms.Form; Set-Content -Path '${pidMarker.replaceAll('\\', '\\\\')}' -Value $PID`)
script = script.replace(/Remove-Item -LiteralPath \$PSCommandPath -Force -ErrorAction SilentlyContinue/,
  `Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue; Remove-Item -Path '${pidMarker.replaceAll('\\', '\\\\')}' -Force -ErrorAction SilentlyContinue`)
if (process.env.AISHELL_PROG_DEBUG === '1') {
  script = script.replace(/\[System\.Windows\.Forms\.Application\]::DoEvents\(\); Start-Sleep -Milliseconds 300/,
    `Add-Content -Path '${logFile.replaceAll('\\', '\\\\')}' -Value ("v=$v sawReal=$sawReal inst=$installing"); [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 300`)
}
const tmpScript = join(dir, 'window.ps1')
writeFileSync(tmpScript, script)

// Liveness probe: the window script writes a pid marker at entry and removes
// it at exit (instrumented above); we check the marker's pid is alive. No
// process-name matching at all — immune to self-match (the query process is
// not in the marker) and to unrelated powershell sessions.
async function countWindows() {
  try {
    const pid = Number(readFileSync(pidMarker, 'utf8').trim())
    if (!Number.isInteger(pid) || pid <= 0) return 0
    process.kill(pid, 0)
    return 1
  } catch { return 0 }
}
const alive = async () => (await countWindows()) > 0

// Launch a window through the chain's v3 spawn form.
function launchWindow(env) {
  const child = spawn('cmd.exe', ['/d', '/c', 'start', '""', '/min', 'powershell', '-NoProfile', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', tmpScript], {
    detached: true, stdio: 'ignore', windowsVerbatimArguments: true,
    env: { ...process.env, ...env },
  })
  child.unref()
}

// A stand-in "chain" process whose pid the window watches
const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })

launchWindow({
  AISHELL_PROG_TITLE: 'AI Shell Upgrade TEST',
  AISHELL_PROG_TEXT: 'TEST downloading…',
  AISHELL_PROG_INSTALL_TEXT: 'TEST installing…',
  AISHELL_PROG_FAIL_TEXT: 'TEST upgrade failed',
  AISHELL_PROG_FILE: progressFile,
  AISHELL_PROG_DONE: doneFile,
  AISHELL_PROG_FAILED: failedFile,
  AISHELL_PROG_CHAIN_PID: String(sleeper.pid),
})

// THE incident state: previous chain's leftovers, then the FIXED chain deletes them
writeFileSync(progressFile, '100\n')
writeFileSync(doneFile, 'STALE\n')
writeFileSync(failedFile, 'STALE\n')
rmSync(progressFile, { force: true })
rmSync(doneFile, { force: true })
rmSync(failedFile, { force: true })

const sleep = ms => new Promise(r => setTimeout(r, ms))
let pass = true, fail = 0
const check = (name, ok) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`); if (!ok) { pass = false; fail++ } }
const respawn = () => writeFileSync(tmpScript, script) // window self-cleans its script on exit

// PowerShell cold-start under cmd-start takes a moment — grace before probing.
await sleep(5000)
check('window alive at t+5s despite the (deleted) legacy-100 file', await alive())

writeFileSync(progressFile, '37\n')
await sleep(1000)
writeFileSync(progressFile, '60\n')
await sleep(1000)
check('window alive and tracking real progress (37→60)', await alive())

// v2 core: terminal 100 must HOLD (installing state), not close — the chain
// exits at dispatch but the window stays for the relay's done marker.
writeFileSync(progressFile, '100\n')
// Kill the stand-in chain: in the DOWNLOAD phase this would close the window,
// but we are now INSTALLING — the chain-death close is suppressed by design.
sleeper.kill()
await sleep(2500)
check('window HOLDS at 100 through install phase (chain dead is expected)', await alive())

// Stale-done immunity leg: no marker written yet — window must still hold.
await sleep(1500)
check('window still holding (no done marker written yet)', await alive())

// Relay-done close: write the marker NOW → window closes within ~1s.
writeFileSync(doneFile, String(Date.now()))
await sleep(2500)
check('window closed on relay-done marker (fresh timestamp)', !(await alive()))

// Chain-death close in DOWNLOAD phase (the pre-v2 law still applies there).
const sleeper2 = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
respawn()
writeFileSync(progressFile, '42\n')
launchWindow({ AISHELL_PROG_FILE: progressFile, AISHELL_PROG_DONE: doneFile, AISHELL_PROG_FAILED: failedFile,
  AISHELL_PROG_FAIL_TEXT: 'T2 fail', AISHELL_PROG_TITLE: 'T2',
  AISHELL_PROG_TEXT: 'T2', AISHELL_PROG_INSTALL_TEXT: 'T2', AISHELL_PROG_CHAIN_PID: String(sleeper2.pid) })
await sleep(5000)
writeFileSync(progressFile, '42\n') // refresh LastWriteTime so stall-close stays out of the way
check('window2 alive while chain2 alive (frozen 42, download phase)', await alive())
sleeper2.kill()
await sleep(3500)
check('window2 closed after chain2 death in DOWNLOAD phase (pid-watch law)', !(await alive()))

// Legacy-100 immunity WITHOUT the delete (defense-in-depth leg)
const sleeper3 = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
respawn() // re-render (window2 self-cleaned on exit)
writeFileSync(progressFile, '100\n') // legacy poison present at spawn time
launchWindow({ AISHELL_PROG_FILE: progressFile, AISHELL_PROG_DONE: doneFile, AISHELL_PROG_FAILED: failedFile,
  AISHELL_PROG_FAIL_TEXT: 'T3 fail', AISHELL_PROG_TITLE: 'T3',
  AISHELL_PROG_TEXT: 'T3', AISHELL_PROG_INSTALL_TEXT: 'T3', AISHELL_PROG_CHAIN_PID: String(sleeper3.pid) })
await sleep(5000)
check('window3 alive at t+5s despite a PRESENT legacy-100 (immunity law)', await alive())
sleeper3.kill()
await sleep(3000)
check('window3 closed after chain3 death (still download phase — never saw real)', !(await alive()))

// Fail-state leg (2026-10-23, the silent-exit field report): a late failure
// (relay install-fail, checksum fail, dispatch fail) writes install-failed
// instead of install-done. The window must switch to the fail state — bar
// stops (Continuous, not Marquee), label turns to the fail text — and HOLD
// (not close) so the user sees the failure. The 60s self-close is too long
// to wait in a test, so we only assert the HOLD within a few seconds.
const sleeper4 = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
respawn() // re-render (window3 self-cleaned on exit)
rmSync(failedFile, { force: true })
writeFileSync(progressFile, '37\n')
launchWindow({ AISHELL_PROG_FILE: progressFile, AISHELL_PROG_DONE: doneFile, AISHELL_PROG_FAILED: failedFile,
  AISHELL_PROG_FAIL_TEXT: 'T4 FAIL TEXT', AISHELL_PROG_TITLE: 'T4',
  AISHELL_PROG_TEXT: 'T4', AISHELL_PROG_INSTALL_TEXT: 'T4 installing', AISHELL_PROG_CHAIN_PID: String(sleeper4.pid) })
await sleep(5000)
// Drive into the installing state (terminal 100), then write the fail marker.
writeFileSync(progressFile, '100\n')
await sleep(1500)
check('window4 reached installing state (alive after 100)', await alive())
rmSync(doneFile, { force: true }) // ensure no done marker interferes
writeFileSync(failedFile, String(Date.now()))
await sleep(2500)
// The window must STILL BE ALIVE in the fail state (held, not closed), and
// the done marker must NOT have closed it (fail suppresses done-close).
check('window4 HELD in fail state (not closed by fail marker)', await alive())
// Kill the stand-in chain: in the fail state the chain-death close is
// suppressed too (fail state owns the window until the 60s timeout).
sleeper4.kill()
await sleep(2500)
check('window4 still held after chain4 death (fail state suppresses chain-death)', await alive())

if (process.env.AISHELL_PROG_DEBUG === '1') {
  try { console.log('--- window debug log ---\n' + readFileSync(logFile, 'utf8')) } catch { console.log('(no debug log)') }
}

// Cleanup: T4's window is held in the fail state (waiting on its 60s timeout).
// Kill it so the test process does not leave a stray window behind.
try {
  const failPid = Number(readFileSync(pidMarker, 'utf8').trim())
  if (Number.isInteger(failPid) && failPid > 0) process.kill(failPid)
} catch { /* already gone */ }

console.log(pass ? 'ALL PASS' : `${fail} FAILURES`)
process.exit(pass ? 0 : 1)
