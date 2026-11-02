#!/usr/bin/env node
/**
 * Local build dashboard server — zero dependencies, single port.
 *
 *   node builder/dashboard/serve.mjs [--port 8765]
 *
 *   GET /              → index.html (the dashboard page, polls /api/*)
 *   GET /api/builds    → every live status card (builder/dashboard/status/*.json)
 *   GET /api/history   → last 30 finished runs (history.jsonl, newest last)
 *   GET /api/log       → tail of builder/out/build-log.txt (the record() audit
 *                        trail — the same phase lines the statuses parse from)
 *
 * Read-only over plain files: nothing here can touch a running build, and a
 * crashed server costs exactly the browser tab you had open.
 */
import { createServer } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readAllStatus, STATUS_DIR } from './status.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const DIST_REPO = resolve(HERE, '..', '..')
const BUILD_LOG = join(DIST_REPO, 'builder', 'out', 'build-log.txt')

const port = (() => {
  const i = process.argv.indexOf('--port')
  return i >= 0 && i + 1 < process.argv.length ? Number(process.argv[i + 1]) : 8765
})()

const json = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

const server = createServer((req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${port}`)
    if (req.method !== 'GET') return json(res, 405, { error: 'GET only' })

    if (url.pathname === '/' || url.pathname === '/index.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      return res.end(readFileSync(join(HERE, 'index.html')))
    }
    if (url.pathname === '/api/builds') {
      return json(res, 200, readAllStatus())
    }
    if (url.pathname === '/api/history') {
      const lines = []
      const historyFile = join(STATUS_DIR, 'history.jsonl')
      if (existsSync(historyFile)) {
        // Last 30 lines of a small append-only file — readAll + slice beats a
        // streaming tail at this size (history grows one line per finished run).
        lines.push(...readFileSync(historyFile, 'utf8').split('\n').filter(Boolean).slice(-30))
      }
      return json(res, 200, lines.map(l => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean))
    }
    if (url.pathname === '/api/log') {
      const n = Math.min(Number(url.searchParams.get('lines') ?? 40) || 40, 200)
      if (!existsSync(BUILD_LOG)) return json(res, 200, [])
      const text = readFileSync(BUILD_LOG, 'utf8')
      // Phase-shaped lines only ([k/5]…, record() bullets, done:) — a raw tail
      // would bury the signal under thousands of tarball-content listings.
      const shaped = text.split('\n').filter(l =>
        /^(\[\d\/5\]|aishell-builder: |done: |  (?:payload|launcher|update|brand|feed|artifact|sha256|size evidence|preinstall|check): )/.test(l))
      return json(res, 200, shaped.slice(-n))
    }
    return json(res, 404, { error: 'not found' })
  } catch (err) {
    return json(res, 500, { error: String(err?.message ?? err) })
  }
})

server.listen(port, '127.0.0.1', () => {
  console.log(`aishell build dashboard: http://localhost:${port}`)
  console.log(`  status dir: ${STATUS_DIR}`)
  console.log(`  build log:  ${BUILD_LOG}${existsSync(BUILD_LOG) ? '' : ' (no build yet)'}`)
})
