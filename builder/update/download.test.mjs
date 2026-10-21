/**
 * Integration tests for the streaming download pipeline (aishell-update.mjs
 * cmdDownload, 2026-10-21 button work). Unlike update.test.mjs (pure lib,
 * no I/O), these run the REAL module against a LOCAL http server and a
 * throwaway install layout — the parser-fixture law: real module, real
 * sockets, real files, no hand-written "what the format should look like".
 *
 * Cleanup law: every test's layout lives under one mkdtemp dir removed in
 * the finally path; nothing touches the real ~/.aishell-app.
 *
 * Run: node --test builder/update/download.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const MODULE = fileURLToPath(new URL('./aishell-update.mjs', import.meta.url))
const NODE = process.execPath

/**
 * One disposable install layout: <root>/linux-unpacked/resources/aishell-update/
 * (the module's self-locating walk resolves staging from its own file path).
 * The module file is COPIED in (not imported) so its import.meta.url walk
 * sees the layout under test.
 */
function makeLayout() {
  const root = mkdtempSync(join(tmpdir(), 'aishell-dl-test-'))
  const updateDir = join(root, 'linux-unpacked', 'resources', 'aishell-update')
  mkdirSync(updateDir, { recursive: true })
  writeFileSync(join(updateDir, 'aishell-update.mjs'), readFileSync(MODULE))
  writeFileSync(join(updateDir, 'update-lib.mjs'), readFileSync(new URL('./update-lib.mjs', import.meta.url)))
  writeFileSync(join(root, 'linux-unpacked', 'resources', 'aishell-version'), '0.0.1-alpha.1\n')
  writeFileSync(join(root, '.release-channel'), 'test-channel\n')
  return { root, updateDir, staging: join(root, '.aishell-update', 'download') }
}

/** Local feed+artifact server. Serves chunked bodies (no content-length)
 * when chunked=true — the progress-fallback path. */
function makeServer({ artifact, chunked = false, dropConnection = false }) {
  const sha256 = createHash('sha256').update(artifact).digest('hex')
  const feed = JSON.stringify({
    format: 1, channel: 'test-channel', version: '0.0.1-alpha.2', releasedAt: '2026-10-21T00:00:00Z',
    targets: { 'linux-x64': { url: 'artifact.bin', sha256 } },
  })
  const server = createServer((req, res) => {
    if (req.url === '/test-channel/update.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(feed)
      return
    }
    if (req.url === '/test-channel/artifact.bin') {
      if (dropConnection) { res.destroy(); return }
      if (chunked) {
        res.writeHead(200, { 'transfer-encoding': 'chunked' })
        const half = Math.floor(artifact.length / 2)
        res.write(artifact.subarray(0, half))
        setTimeout(() => { res.end(artifact.subarray(half)) }, 30)
        return
      }
      res.writeHead(200, { 'content-length': String(artifact.length) })
      res.end(artifact)
    }
  })
  return { server, sha256, url: () => `http://127.0.0.1:${server.address().port}` }
}

/**
 * Run the module's download subcommand in the layout via spawn (NOT
 * execFileSync: under this host's Node 24 an execFile-spawned child
 * deadlocks on its SECOND fetch — undici keep-alive pool + undrained feed
 * body; spawn with explicit pipe listeners does not. The product's real
 * callers all spawn. Field note recorded in the task journal 2026-10-21).
 * @returns {{ code: number, stdout: string, stderr: string }} exit + output.
 */
function runDownload(layout, port) {
  const moduleInLayout = join(layout.updateDir, 'aishell-update.mjs')
  const child = spawn(NODE, [moduleInLayout, 'download'], {
    env: { ...process.env, AISHELL_BUCKET_BASE: `http://127.0.0.1:${port}` }, cwd: layout.root,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return new Promise(resolve => {
    let stdout = '', stderr = ''
    child.stdout.on('data', c => { stdout += c })
    child.stderr.on('data', c => { stderr += c })
    child.on('close', code => resolve({ code: code ?? 1, stdout, stderr }))
  })
}

test('streaming download: happy path lands artifact + ready.json', async () => {
  const layout = makeLayout()
  const artifact = Buffer.alloc(300 * 1024, 7)
  const { server, sha256, url } = makeServer({ artifact })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const child = spawn(NODE, [join(layout.updateDir, 'aishell-update.mjs'), 'download', '--progress-fd', '3'], {
      env: { ...process.env, AISHELL_BUCKET_BASE: url() }, cwd: layout.root, stdio: ['ignore', 'pipe', 'pipe', 'ignore'],
    })
    let stdout = ''
    child.stdout.on('data', c => { stdout += c })
    const code = await new Promise(resolve => child.on('close', resolve))
    assert.equal(code, 0)
    assert.ok(existsSync(join(layout.staging, 'artifact.bin')), 'artifact landed')
    assert.ok(!existsSync(join(layout.staging, 'artifact.bin.part')), 'no .part leftover')
    const ready = JSON.parse(readFileSync(join(layout.staging, 'ready.json'), 'utf8'))
    assert.equal(ready.version, '0.0.1-alpha.2')
    assert.equal(ready.sha256, sha256)
    assert.equal(ready.file, 'artifact.bin')
    assert.match(stdout, /就绪 \/ ready/)
  } finally {
    rmSync(layout.root, { recursive: true, force: true })
    server.close()
  }
})

test('progress fd: NDJSON percent lines, monotonic, ends with done', async () => {
  const layout = makeLayout()
  const artifact = Buffer.alloc(256 * 1024, 3)
  const { server, url } = makeServer({ artifact })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const child = spawn(NODE, [join(layout.updateDir, 'aishell-update.mjs'), 'download', '--progress-fd', '3'], {
      env: { ...process.env, AISHELL_BUCKET_BASE: url() }, cwd: layout.root, stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
    })
    let progress = ''
    child.stdio[3].setEncoding('utf8')
    child.stdio[3].on('data', chunk => { progress += chunk })
    const code = await new Promise(resolve => child.on('close', resolve))
    assert.equal(code, 0)
    const lines = progress.trim().split('\n').map(line => JSON.parse(line))
    assert.ok(lines.length >= 2, 'got progress lines')
    const percents = lines.filter(line => line.percent !== undefined).map(line => line.percent)
    // Monotonic integers; first is 0 (or the first chunk's floor), and the
    // stream reaches 100 or an explicit done line.
    for (let i = 1; i < percents.length; i++) assert.ok(percents[i] > percents[i - 1], 'percent strictly increasing')
    assert.equal(percents[0], 0)
    assert.ok(percents.includes(100) || lines.some(line => line.done === true), 'reaches 100 or done')
    for (const line of lines) {
      if (line.received !== undefined) assert.ok(Number.isInteger(line.received) && line.received >= 0)
      if (line.total !== undefined) assert.equal(line.total, artifact.length)
    }
  } finally {
    rmSync(layout.root, { recursive: true, force: true })
    server.close()
  }
})

test('chunked response (no content-length): downloads fine, progress without percent', async () => {
  const layout = makeLayout()
  const artifact = Buffer.alloc(64 * 1024, 9)
  const { server, sha256, url } = makeServer({ artifact, chunked: true })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const child = spawn(NODE, [join(layout.updateDir, 'aishell-update.mjs'), 'download', '--progress-fd', '3'], {
      env: { ...process.env, AISHELL_BUCKET_BASE: url() }, cwd: layout.root, stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
    })
    let progress = ''
    child.stdio[3].setEncoding('utf8')
    child.stdio[3].on('data', chunk => { progress += chunk })
    const code = await new Promise(resolve => child.on('close', resolve))
    assert.equal(code, 0)
    assert.ok(existsSync(join(layout.staging, 'artifact.bin')))
    const ready = JSON.parse(readFileSync(join(layout.staging, 'ready.json'), 'utf8'))
    assert.equal(ready.sha256, sha256)
    const lines = progress.trim().split('\n').map(line => JSON.parse(line))
    // No percent on any line (no total known); received counts present.
    assert.ok(lines.every(line => line.percent === undefined), 'no percent without content-length')
    assert.ok(lines.some(line => line.received > 0), 'byte counts reported')
  } finally {
    rmSync(layout.root, { recursive: true, force: true })
    server.close()
  }
})

test('checksum mismatch: .part removed, no ready.json, exit 1', async () => {
  const layout = makeLayout()
  const artifact = Buffer.alloc(16 * 1024, 1)
  const corrupted = Buffer.alloc(16 * 1024, 2)
  // Feed hashes the ORIGINAL bytes; the server sends DIFFERENT bytes.
  const sha256 = createHash('sha256').update(artifact).digest('hex')
  const feed = JSON.stringify({ format: 1, channel: 'test-channel', version: '0.0.1-alpha.2', releasedAt: '2026-10-21T00:00:00Z', targets: { 'linux-x64': { url: 'artifact.bin', sha256 } } })
  const server = createServer((req, res) => {
    if (req.url === '/test-channel/update.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(feed)
      return
    }
    res.writeHead(200, { 'content-length': String(corrupted.length) })
    res.end(corrupted)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const { code } = await runDownload(layout, server.address().port)
    assert.equal(code, 1)
    assert.ok(!existsSync(join(layout.staging, 'artifact.bin')), 'no artifact landed')
    assert.ok(!existsSync(join(layout.staging, 'artifact.bin.part')), 'no .part leftover')
    assert.ok(!existsSync(join(layout.staging, 'ready.json')), 'no ready.json')
  } finally {
    rmSync(layout.root, { recursive: true, force: true })
    server.close()
  }
})

test('mid-body connection drop: .part cleaned, exit 1, retry-ready', async () => {
  const layout = makeLayout()
  const { server, url } = makeServer({ artifact: Buffer.alloc(1024), dropConnection: true })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const { code } = await runDownload(layout, server.address().port)
    assert.equal(code, 1)
    assert.ok(!existsSync(join(layout.staging, 'artifact.bin.part')), 'no .part leftover after drop')
    assert.ok(!existsSync(join(layout.staging, 'ready.json')))
  } finally {
    rmSync(layout.root, { recursive: true, force: true })
    server.close()
  }
})

test('leftover .part from a killed session: pre-unlinked before the next download', async () => {
  const layout = makeLayout()
  mkdirSync(layout.staging, { recursive: true })
  // A 1MB zombie .part from a previous SIGKILLed session (no signal handler ran).
  writeFileSync(join(layout.staging, 'artifact.bin.part'), Buffer.alloc(1024 * 1024, 5))
  const artifact = Buffer.alloc(32 * 1024, 8)
  const { server, url } = makeServer({ artifact })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const { code } = await runDownload(layout, server.address().port)
    assert.equal(code, 0)
    assert.ok(existsSync(join(layout.staging, 'artifact.bin')))
    assert.ok(!existsSync(join(layout.staging, 'artifact.bin.part')), 'zombie .part gone')
  } finally {
    rmSync(layout.root, { recursive: true, force: true })
    server.close()
  }
})

test('SIGTERM mid-download: .part removed by the signal handler', async () => {
  const layout = makeLayout()
  // Big artifact + slow trickle so the download is still running at kill time.
  const artifact = Buffer.alloc(4 * 1024 * 1024, 4)
  const server = createServer((req, res) => {
    if (req.url === '/test-channel/update.json') {
      const sha256 = createHash('sha256').update(artifact).digest('hex')
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ format: 1, channel: 'test-channel', version: '0.0.1-alpha.2', releasedAt: '2026-10-21T00:00:00Z', targets: { 'linux-x64': { url: 'artifact.bin', sha256 } } }))
      return
    }
    res.writeHead(200, { 'content-length': String(artifact.length) })
    let offset = 0
    const trickle = () => {
      if (offset >= artifact.length) { res.end(); return }
      const next = Math.min(offset + 64 * 1024, artifact.length)
      res.write(artifact.subarray(offset, next))
      offset = next
      setTimeout(trickle, 20)
    }
    trickle()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const child = spawn(NODE, [join(layout.updateDir, 'aishell-update.mjs'), 'download'], {
      env: { ...process.env, AISHELL_BUCKET_BASE: `http://127.0.0.1:${server.address().port}` }, cwd: layout.root, stdio: 'ignore',
    })
    // Wait until the .part exists (download started), then SIGTERM.
    const deadline = Date.now() + 5000
    while (!existsSync(join(layout.staging, 'artifact.bin.part')) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    assert.ok(existsSync(join(layout.staging, 'artifact.bin.part')), 'download started before kill')
    child.kill('SIGTERM')
    await new Promise(resolve => child.on('close', resolve))
    assert.ok(!existsSync(join(layout.staging, 'artifact.bin.part')), 'signal handler removed the .part')
    assert.ok(!existsSync(join(layout.staging, 'ready.json')))
  } finally {
    rmSync(layout.root, { recursive: true, force: true })
    server.close()
  }
})

test('no --progress-fd: stock behavior, zero extra output, same exit codes', async () => {
  const layout = makeLayout()
  const artifact = Buffer.alloc(16 * 1024, 6)
  const { server, url } = makeServer({ artifact })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    // The module must not touch fd 3 when the flag is absent: hand the child
    // an fd 3 opened on a sink file and assert the file stays EMPTY.
    const fd3Sink = join(layout.root, 'fd3-sink')
    const { openSync, closeSync } = await import('node:fs')
    const sinkFd = openSync(fd3Sink, 'w')
    const child = spawn(NODE, [join(layout.updateDir, 'aishell-update.mjs'), 'download'], {
      env: { ...process.env, AISHELL_BUCKET_BASE: url() }, cwd: layout.root,
      stdio: ['ignore', 'pipe', 'pipe', sinkFd],
    })
    let stdout = ''
    child.stdout.on('data', c => { stdout += c })
    const code = await new Promise(resolve => child.on('close', resolve))
    closeSync(sinkFd)
    assert.equal(code, 0)
    assert.match(stdout, /就绪 \/ ready/)
    assert.equal(readFileSync(fd3Sink, 'utf8'), '', 'fd3 untouched without the flag')
  } finally {
    rmSync(layout.root, { recursive: true, force: true })
    server.close()
  }
})
