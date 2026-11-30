/**
 * Build-status telemetry core (local dashboard, fire-and-forget by contract).
 *
 * Every phase transition in release.sh / cli.mjs / watch.mjs calls emitStatus,
 * which rewrites one small JSON per <dist>-<target> under builder/dashboard/status/
 * and appends a summary line to history.jsonl when a run reaches done/failed.
 *
 * LAW: telemetry must NEVER be able to redden a build — emitStatus swallows
 * every error it can hit (missing dir, unwritable disk, corrupt prior JSON)
 * and callers wrap it again. A dead dashboard is a cosmetic loss; a build
 * aborted by its own progress reporter is a release incident.
 *
 * Phase model (pct = dashboard progress weight, calibrated on the 2026-11-02
 * 0.0.1 FULL chain: dset ~2m, payload ~2m, official chain ~35m of the ~45m
 * total — the chain owns the middle 70%):
 *   start → check → prepare → payload → prechain → chain → postbuild → feed
 *   → verify (release.sh spot checks) → done → publish
 * 'failed' keeps the pct it died at; 'fast' (resume-post) runs skip straight
 * to postbuild and the dashboard swaps the 45m baseline for 3m.
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
export const STATUS_DIR = join(HERE, 'status')
const HISTORY = join(STATUS_DIR, 'history.jsonl')

export const PHASES = {
  start: { pct: 0, label: '启动' },
  check: { pct: 3, label: 'check 门' },
  prepare: { pct: 6, label: 'D-set 工作树' },
  payload: { pct: 10, label: 'payload 闭包' },
  prechain: { pct: 14, label: '预链注入' },
  chain: { pct: 15, label: '官方链（最长段）' },
  postbuild: { pct: 86, label: '后处理' },
  feed: { pct: 94, label: 'feed 生成' },
  verify: { pct: 97, label: 'spot checks' },
  done: { pct: 100, label: '完成' },
  publish: { pct: 100, label: '发布上传' },
  failed: { pct: null, label: '失败' },
}

/** Terminal phases — reaching one closes the run and appends history. */
const TERMINAL = new Set(['done', 'failed'])

/**
 * Parse one cli.mjs `record()` log line into an emit payload.
 * This is the single source of truth for phase markers — cli.mjs's record()
 * hook and watch.mjs's log replayer both feed through here, so the dashboard
 * never disagrees with the build log about where a run is.
 * Returns null for non-phase lines (the overwhelming majority).
 */
export function phaseFromRecordLine(line) {
  let m
  if ((m = /^aishell-builder: dist (\S+),/.exec(line))) return { phase: 'start', detail: `dist ${m[1]}` }
  if ((m = /^\[1\/5\] dset apply: (.*)/.exec(line))) return { phase: 'prepare', detail: m[1] }
  if ((m = /^\[2\/5\] payload: (.*)/.exec(line))) return { phase: 'payload', detail: m[1] }
  if (/^\[3\/5\] dotenv: /.test(line)) return { phase: 'prechain', detail: 'release dotenv' }
  if ((m = /^\[4\/5\] official chain: (.*)/.exec(line))) return { phase: 'chain', detail: m[1] }
  if ((m = /^\[5\/5\] post-build: (.*)/.exec(line))) return { phase: 'postbuild', detail: m[1] }
  if ((m = /^  feed: (.*)/.exec(line))) return { phase: 'feed', detail: m[1] }
  if ((m = /^done: (.*)/.exec(line))) return { phase: 'done', artifact: m[1] }
  // Detail-only lines (no phase change): keep the current phase, enrich it.
  if ((m = /^  artifact: (.*)/.exec(line))) return { detail: m[1] }
  if ((m = /^  sha256: ([a-f0-9]{64})/.exec(line))) return { sha: m[1] }
  return null
}

/**
 * Parse a RAW child-output line (electron-builder bullets, pnpm progress) into
 * a detail-only emit payload — used by watch.mjs, which sees the child's raw
 * stdout that cli.mjs passes through with stdio:'inherit' (never record()ed).
 */
export function detailFromRawLine(line) {
  let m
  if ((m = /^  • (?:building|packaging|signing|executing|rebuilding|file signature) (.*)/.exec(line))) {
    return { detail: m[1].slice(0, 160) }
  }
  if ((m = /^release pack: family (\S+).* (\d+) tarball/.exec(line))) {
    return { detail: `release pack: family ${m[1]} (${m[2]} tarballs)` }
  }
  if ((m = /^(?:  )?\$ (tsx|tsc|node|bash|pnpm) (.*)/.exec(line))) {
    return { detail: `${m[1]} ${m[2]}`.slice(0, 160) }
  }
  return null
}

/**
 * Emit one status event. Fire-and-forget: never throws.
 *
 * Reset semantics: phase 'start' opens a new run — UNLESS the current file is
 * already in 'check' (release.sh emits start→check, then cli.mjs's header
 * re-emits 'start'; the check minutes must not be lost from the run clock).
 *
 * History dedupe: one run may legitimately reach a terminal phase twice with
 * the same startedAt (cli.mjs's `done:` then release.sh's spot-checks-green
 * done) — append history only on the first terminal write of that run.
 *
 * replay=true (watch.mjs --from-start --once replaying a finished log) rewrites
 * the disposable status card but MUST NOT append history — replaying 0.0.1's
 * logs after the fact is how fake durationSec:0 history lines were born.
 */
export function emitStatus({ dist, target, phase, detail, error, mode, artifact, sha, replay = false }) {
  try {
    if (dist === undefined || target === undefined) return
    mkdirSync(STATUS_DIR, { recursive: true })
    const file = join(STATUS_DIR, `${dist}-${target}.json`)
    const now = new Date().toISOString()
    let cur = {}
    try {
      if (existsSync(file)) cur = JSON.parse(readFileSync(file, 'utf8'))
    } catch { /* corrupt prior status → treat as fresh */ }

    const isNewRun = phase === 'start' && cur.phase !== 'check'
    const status = {
      dist,
      target,
      phase: phase ?? cur.phase ?? 'start',
      detail: detail
        ?? (phase === 'done' && artifact ? artifact.split('/').pop() : undefined)
        ?? (isNewRun ? undefined : cur.detail),
      error: error ?? (isNewRun ? undefined : cur.error),
      mode: mode ?? (isNewRun ? undefined : cur.mode),
      artifact: artifact ?? (isNewRun ? undefined : cur.artifact),
      sha: sha ?? (isNewRun ? undefined : cur.sha),
      startedAt: isNewRun ? now : cur.startedAt ?? now,
      phaseAt: phase !== undefined ? now : cur.phaseAt ?? now,
      updatedAt: now,
    }
    const pctKnown = PHASES[status.phase]?.pct
    status.pct = pctKnown !== null && pctKnown !== undefined ? pctKnown : cur.pct ?? 0

    writeFileSync(file, `${JSON.stringify(status, null, 2)}\n`)

    if (TERMINAL.has(status.phase) && !replay) {
      const alreadyLogged = TERMINAL.has(cur.phase) && cur.phase === status.phase
        && cur.startedAt === status.startedAt
      if (!alreadyLogged) {
        const startedAt = Date.parse(status.startedAt)
        appendFileSync(HISTORY, `${JSON.stringify({
          dist,
          target,
          phase: status.phase,
          mode: status.mode,
          detail: status.detail ?? null,
          error: status.error ?? null,
          artifact: status.artifact ? status.artifact.split('/').pop() : null,
          sha: status.sha ?? null,
          startedAt: status.startedAt,
          endedAt: now,
          durationSec: Number.isFinite(startedAt) ? Math.max(0, Math.round((Date.parse(now) - startedAt) / 1000)) : null,
        })}\n`)
      }
    }
  } catch { /* telemetry law: never propagate */ }
}

/** Read every status file (for serve.mjs / manual inspection). Never throws. */
export function readAllStatus() {
  try {
    if (!existsSync(STATUS_DIR)) return []
    return readdirSync(STATUS_DIR)
      .filter(f => f.endsWith('.json'))
      .map(f => {
        try { return JSON.parse(readFileSync(join(STATUS_DIR, f), 'utf8')) } catch { return null }
      })
      .filter(Boolean)
  } catch { return [] }
}
