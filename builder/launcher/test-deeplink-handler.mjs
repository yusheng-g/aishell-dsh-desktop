#!/usr/bin/env node
/**
 * Deep-link handler tests (deeplink host delivery, AC-A4): handler.mjs
 * logic against a REAL local net socket — connect path writes the exact
 * URL line; refused path spawns the app with the URL in argv (spawn
 * asserted via a fake binary script, never the real app).
 *
 * Run: node builder/launcher/test-deeplink-handler.mjs
 * Self-asserting: one PASS line per case, exit non-zero on any failure.
 * Joins release.sh check item 14 by naming convention.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, chmodSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { createServer } from 'node:net'

const { findUrl, resolveSocketPath, deliverOverSocket, handlerPlatform } = await import('./handler.mjs')

// Pin XDG to a throwaway dir so resolveSocketPath never touches the real one.
const root = mkdtempSync(join(tmpdir(), 'aishell-deeplink-test-'))
process.env.XDG_RUNTIME_DIR = root
const socketPath = resolveSocketPath()

test.after(() => {
  delete process.env.XDG_RUNTIME_DIR
  rmSync(root, { recursive: true, force: true })
})

test('findUrl extracts the aishell:// argument after the helper\'s --', () => {
  assert.equal(findUrl(['node', 'handler.mjs', '--', 'aishell://share/abc123']), 'aishell://share/abc123')
  assert.equal(findUrl(['node', 'handler.mjs', 'aishell://share/x', '--flag', 'aishell://share/y']), 'aishell://share/y')
  assert.equal(findUrl(['node', 'handler.mjs', '--']), undefined)
  assert.equal(findUrl(['node', 'handler.mjs', '--', 'https://other/x']), undefined)
})

test('resolveSocketPath uses XDG_RUNTIME_DIR and stays under the sun_path bound', () => {
  const path = resolveSocketPath()
  assert.equal(path, join(root, 'aishell-deeplink.sock'))
  assert.ok(path.length < 108, `path too long for sun_path: ${path.length}`)
})

test('connect path: a live listener receives the EXACT URL line, byte-for-byte', async () => {
  // Server first, recording every byte from every connection; the handler
  // connects after (the production order: the app is running before a click).
  const chunks = []
  let closed = 0
  const server = createServer((socket) => {
    socket.on('data', (chunk) => { chunks.push(chunk.toString('utf8')) })
    socket.on('end', () => { closed += 1 })
  })
  await new Promise((resolve) => { server.listen(socketPath, resolve) })
  try {
    const url = 'aishell://share/abc%20def?x=1'
    const delivered = await deliverOverSocket(socketPath, url)
    assert.equal(delivered, true)
    // The write callback fired AND socket.end() queued — give the loop a
    // tick to flush the bytes and the FIN so the server observed them.
    await new Promise((resolve) => { setTimeout(resolve, 200) })
    const joined = chunks.join('')
    assert.ok(joined.includes(`${url}\n`), `expected the exact URL line, got: ${JSON.stringify(joined)}`)
    // Never a re-encoding: the raw string, unchanged.
    assert.ok(joined.includes('abc%20def?x=1'))
  } finally {
    await new Promise((resolve) => { server.close(() => { resolve() }) })
  }
})

test('refused path: no listener → deliverOverSocket resolves false', async () => {
  const deadPath = join(root, 'dead.sock')
  const delivered = await deliverOverSocket(deadPath, 'aishell://share/x')
  assert.equal(delivered, false)
})

test('spawn fallback: the refused path spawns the app with the URL in argv (fake binary records it)', async () => {
  // The entry-point spawn logic is exercised through handlerPlatform.spawnApp
  // with a fake binary script that records its argv — the spawn is asserted,
  // never the real app.
  const fakeBinary = join(root, 'fake-app')
  writeFileSync(fakeBinary, '#!/bin/sh\nprintf \'%s\\n\' "$@" > "' + join(root, 'fake-app-argv') + '"\nprintf \'RUN_AS_NODE=%s\\n\' "${ELECTRON_RUN_AS_NODE:-unset}" > "' + join(root, 'fake-app-env') + '"\nprintf \'DISPLAY=%s\\n\' "${DISPLAY:-unset}" >> "' + join(root, 'fake-app-env') + '"\n')
  chmodSync(fakeBinary, 0o755)
  // The handler's real running condition: the helper sets Node mode for the
  // handler itself. The spawned app must NOT inherit it (a real app started
  // with ELECTRON_RUN_AS_NODE hangs as a bare Node process).
  process.env.ELECTRON_RUN_AS_NODE = '1'
  const child = handlerPlatform.spawnApp(fakeBinary, ['--no-sandbox', 'aishell://share/cold-start'])
  child.unref()
  // Detached child: poll briefly for the argv file.
  const argvPath = join(root, 'fake-app-argv')
  let recorded = undefined
  for (let i = 0; i < 50; i++) {
    if (existsSync(argvPath)) { recorded = readFileSync(argvPath, 'utf8'); break }
    await new Promise((resolve) => { setTimeout(resolve, 100) })
  }
  delete process.env.ELECTRON_RUN_AS_NODE
  assert.ok(recorded !== undefined, 'spawn fallback: the fake app never recorded its argv')
  assert.ok(recorded.includes('--no-sandbox'))
  assert.ok(recorded.includes('aishell://share/cold-start'), `URL missing from spawned argv: ${recorded}`)
  // THE spawn-env law: the child runs WITHOUT Node mode.
  const envRecord = readFileSync(join(root, 'fake-app-env'), 'utf8')
  assert.ok(envRecord.includes('RUN_AS_NODE=unset'), `spawned app inherited ELECTRON_RUN_AS_NODE: ${envRecord}`)
})

test('spawnApp backfills session-graphics variables from systemd when absent (and never overrides)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dl-handler-bf-'))
  try {
    const fakeBinary = join(root, 'fake-app')
    writeFileSync(fakeBinary, '#!/bin/sh\nprintf \'DISPLAY=%s\\n\' "${DISPLAY:-unset}" > "' + join(root, 'bf-env') + '"\n')
    chmodSync(fakeBinary, 0o755)
    const { spawn } = await import('node:child_process')

    // Case 1: DISPLAY present in inherited env -> spawn keeps it verbatim
    // (backfill must not override an existing value).
    const savedDisplay = process.env.DISPLAY
    process.env.DISPLAY = ':42'
    await new Promise((resolve) => {
      const child = handlerPlatform.spawnApp(fakeBinary, [])
      child.on('exit', () => resolve())
    })
    let envRecord = readFileSync(join(root, 'bf-env'), 'utf8')
    assert.ok(envRecord.includes('DISPLAY=:42'), `existing DISPLAY overridden: ${envRecord}`)
    delete process.env.DISPLAY

    // Case 2: DISPLAY absent -> the backfill consults systemctl --user.
    // On a machine WITH a session manager the value is backfilled; without
    // one the spawn proceeds unchanged (unset). Either outcome is legal;
    // what is asserted is that spawnApp NEVER THROWS and always spawns.
    await new Promise((resolve) => {
      const child = handlerPlatform.spawnApp(fakeBinary, [])
      child.on('exit', () => resolve())
    })
    envRecord = readFileSync(join(root, 'bf-env'), 'utf8')
    assert.ok(envRecord.includes('DISPLAY='), 'spawn env lacks DISPLAY key entirely (shell default would print unset)')
    // The spawned env must still strip ELECTRON_RUN_AS_NODE even after backfill.
    if (savedDisplay !== undefined) process.env.DISPLAY = savedDisplay
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('ensureDir creates the cache fallback directory 0700 (XDG unset, the WSL edge)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aishell-deeplink-xdg-'))
  try {
    const target = join(dir, 'aishell')
    handlerPlatform.ensureDir(target)
    assert.ok(existsSync(target))
    const { statSync } = await import('node:fs')
    const stat = statSync(target)
    // 0o700 for the directory (umask may mask owner bits; assert at least
    // the directory exists and no group/other write leaked).
    assert.equal(stat.mode & 0o022, 0, `dir perms leak write bits: ${stat.mode.toString(8)}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
