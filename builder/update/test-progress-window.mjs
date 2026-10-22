// Incident smoke test for the progress-window protocol fix (2026-10-22).
// Renders the REAL ps1 from aishell-upgrade.mjs source, then replays the
// exact field scenario: leftover progress.txt=100 from a previous chain,
// new chain deletes it, window must survive + track + close on terminal 100,
// and close when the chain pid dies.
import { writeFileSync, readFileSync, rmSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import os from 'node:os'

const dir = join(os.tmpdir(), 'aishell-prog-incident-test')
rmSync(dir, { recursive: true, force: true })
mkdirSync(dir, { recursive: true })
const progressFile = join(dir, 'progress.txt')
const logFile = join(dir, 'win-debug.log')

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
if (process.env.AISHELL_PROG_DEBUG === '1') {
  script = script.replace(/\[System\.Windows\.Forms\.Application\]::DoEvents\(\); Start-Sleep -Milliseconds 300/,
    `Add-Content -Path '${logFile.replaceAll('\\', '\\\\')}' -Value ("v=$v sawReal=$sawReal alive=$chainAlive disp=$($f.IsDisposed)"); [System.Windows.Forms.Application]::DoEvents(); Start-Sleep -Milliseconds 300`)
}
const tmpScript = join(dir, 'window.ps1')
writeFileSync(tmpScript, script)

// A stand-in "chain" process whose pid the window watches
const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })

const win = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tmpScript], {
  stdio: 'ignore',
  env: { ...process.env,
    AISHELL_PROG_TITLE: 'AI Shell Upgrade TEST',
    AISHELL_PROG_TEXT: 'TEST upgrading…',
    AISHELL_PROG_FILE: progressFile,
    AISHELL_PROG_CHAIN_PID: String(sleeper.pid) },
})
const alive = () => win.exitCode === null && !win.killed

// THE incident state: previous chain's leftover 100, then the FIXED chain deletes it
writeFileSync(progressFile, '100\n')
rmSync(progressFile, { force: true })

const sleep = ms => new Promise(r => setTimeout(r, ms))
let pass = true, fail = 0
const check = (name, ok) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`); if (!ok) { pass = false; fail++ } }

await sleep(3000)
check('window alive at t+3s despite the (deleted) legacy-100 file', alive())

writeFileSync(progressFile, '37\n')
await sleep(1000)
writeFileSync(progressFile, '60\n')
await sleep(1000)
check('window alive and tracking real progress (37→60)', alive())

writeFileSync(progressFile, '100\n')
await sleep(2500)
check('window closed on terminal 100 (sawReal path)', !alive())

// Chain-death leg: frozen 42, chain pid killed → window must close.
// Re-render the script: window1's exit ran its self-cleanup law
// (Remove-Item $PSCommandPath), so the shared tmpScript is already gone —
// exactly how production behaves (each chain writes its own dated script).
const sleeper2 = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
writeFileSync(tmpScript, script)
writeFileSync(progressFile, '42\n')
const win2 = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tmpScript], {
  stdio: 'ignore',
  env: { ...process.env, AISHELL_PROG_FILE: progressFile, AISHELL_PROG_TITLE: 'T2',
    AISHELL_PROG_TEXT: 'T2', AISHELL_PROG_CHAIN_PID: String(sleeper2.pid) },
})
await sleep(2000)
writeFileSync(progressFile, '42\n') // refresh LastWriteTime so stall-close stays out of the way
check('window2 alive while chain2 alive (frozen 42)', win2.exitCode === null)
sleeper2.kill()
await sleep(3500)
check('window2 closed after chain2 death (pid-watch law)', win2.exitCode !== null)

// Legacy-100 immunity WITHOUT the delete (defense-in-depth leg: a write from a
// dying older chain lands after this session's unlink)
const sleeper3 = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
writeFileSync(tmpScript, script) // re-render (win2 self-cleaned on exit)
writeFileSync(progressFile, '100\n') // legacy poison present at spawn time
const win3 = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tmpScript], {
  stdio: 'ignore',
  env: { ...process.env, AISHELL_PROG_FILE: progressFile, AISHELL_PROG_TITLE: 'T3',
    AISHELL_PROG_TEXT: 'T3', AISHELL_PROG_CHAIN_PID: String(sleeper3.pid) },
})
await sleep(3000)
check('window3 alive at t+3s despite a PRESENT legacy-100 (immunity law)', win3.exitCode === null)
sleeper3.kill()
await sleep(2500)
check('window3 closed after chain3 death', win3.exitCode !== null)

if (process.env.AISHELL_PROG_DEBUG === '1') {
  try { console.log('--- window debug log ---\n' + readFileSync(logFile, 'utf8')) } catch { console.log('(no debug log)') }
}
sleeper.kill()
console.log(pass ? 'ALL PASS' : `${fail} FAILURES`)
process.exit(pass ? 0 : 1)
