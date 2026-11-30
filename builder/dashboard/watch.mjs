#!/usr/bin/env node
/**
 * Log-watching fallback for build-status telemetry.
 *
 *   node builder/dashboard/watch.mjs --dist <V> --target <T> --log <file>
 *         [--mode full|fast] [--from-start|--from-end] [--once]
 *
 * Tails a build log file (an OpenCode background-shell .out capture, or any
 * redirect of release.sh / cli.mjs output) and feeds the dashboard by parsing
 * the SAME markers cli.mjs's record() emits (phaseFromRecordLine) plus the raw
 * child lines cli.mjs passes through unrecorded (electron-builder bullets,
 * release-pack counts — detailFromRawLine).
 *
 * Replay mode (--once without --from-end: walk a finished log once) carries
 * replay=true so emitStatus rebuilds the disposable status card WITHOUT
 * appending history.jsonl — a replayed done: line is not a real run and must
 * not mint a fake history row.
 *
 * Use cases:
 *  1. LIVE: a build started before the instrumentation existed, or a lane the
 *     emitter cannot see (a manual cli.mjs run with output redirected).
 *     --from-end attaches to a file a background process is appending to.
 *  2. REPLAY: --from-start walks a finished log to rebuild a status card after
 *     the fact (the dashboard state is disposable by design — replay the log
 *     and the card returns).
 *
 * Failure heuristic: a raw `error:`/`Command failed`/`✖` line or the watcher
 * seeing the file go quiet for >120s in a non-terminal phase emits 'failed'
 * (stalled). Deliberately conservative — the instrumented path in cli.mjs is
 * the authority; this only makes the fallback lane honest.
 */
import { existsSync, openSync, readSync, statSync, closeSync } from 'node:fs'
import { emitStatus, phaseFromRecordLine, detailFromRawLine } from './status.mjs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

const argv = process.argv.slice(2)
const get = flag => {
  const i = argv.indexOf(flag)
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : undefined
}
const has = flag => argv.includes(flag)

const dist = get('--dist')
const target = get('--target')
const logFile = get('--log')
if (!dist || !target || !logFile) {
  console.error('usage: node builder/dashboard/watch.mjs --dist <V> --target <T> --log <file> [--mode full|fast] [--from-start|--from-end] [--once]')
  process.exit(2)
}
const mode = get('--mode') ?? 'full'
const fromEnd = has('--from-end')
const once = has('--once')
// --once from the start = replaying a (finished) log, not observing a live run.
const replay = once && !fromEnd

let fd = -1
let offset = 0
let lastGrew = Date.now()
let emittedDone = false

function feedLine(line) {
  const rec = phaseFromRecordLine(line)
  if (rec !== null) {
    emitStatus({ dist, target, mode, replay, ...rec })
    if (rec.phase === 'done') emittedDone = true
    return
  }
  if (line.startsWith('aishell-builder:')) return // start already handled above
  const raw = detailFromRawLine(line)
  if (raw !== null) emitStatus({ dist, target, mode, replay, ...raw })
  if (/^(error: |✘|Command failed|builder\/cli\.mjs failed|EISDIR|ENOENT.*aishell)/.test(line.trim())
    && !emittedDone) {
    emitStatus({ dist, target, mode, replay, phase: 'failed', error: line.trim().slice(0, 200) })
    emittedDone = true
  }
}

function drain() {
  for (;;) {
    const size = statSync(logFile).size
    if (size === offset) break
    if (size < offset) { offset = 0; emittedDone = false } // truncated → new run
    const len = size - offset
    const buf = Buffer.alloc(len)
    readSync(fd, buf, 0, len, offset)
    offset += len
    lastGrew = Date.now()
    for (const line of buf.toString('utf8').split('\n')) if (line !== '') feedLine(line)
  }
}

// Wait for the file to appear (live mode may start before the shell creates it).
for (let waited = 0; !existsSync(logFile); waited++) {
  if (once || waited > 300) { console.error(`watch: ${logFile} never appeared`); process.exit(1) }
  await sleep(1000)
}
fd = openSync(logFile, 'r')
if (fromEnd) offset = statSync(logFile).size
drain()
if (once) { closeSync(fd); process.exit(0) }

console.log(`watch: tailing ${logFile} → status ${dist}-${target} (Ctrl-C to stop)`)
for (;;) {
  await sleep(1000)
  try { drain() } catch (e) { console.error(`watch: ${e.message}`); break }
  // Stall gate: a build that stops writing for 2 minutes without reaching a
  // terminal phase is dead (killed shell, crashed child) — say so.
  if (!emittedDone && Date.now() - lastGrew > 120_000) {
    emitStatus({ dist, target, mode, phase: 'failed', error: `日志静默 120s（构建中断？最后相位行见 build-log 卡片）` })
    emittedDone = true
  }
}
