/**
 * Integration tests for the check/status/ready.json changelog projection
 * (aishell-update.mjs, 2026-10-22 changelog-update task). Same harness law
 * as download.test.mjs: real module copied into a disposable install
 * layout, local feed server, nothing touches the real ~/.aishell-app.
 *
 * Run: node --test builder/update/checkchangelog.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const MODULE = fileURLToPath(new URL('./aishell-update.mjs', import.meta.url))
const NODE = process.execPath

/** One disposable install layout (see download.test.mjs makeLayout). */
function makeLayout() {
  const root = mkdtempSync(join(tmpdir(), 'aishell-cl-test-'))
  const updateDir = join(root, 'linux-unpacked', 'resources', 'aishell-update')
  mkdirSync(updateDir, { recursive: true })
  writeFileSync(join(updateDir, 'aishell-update.mjs'), readFileSync(MODULE))
  writeFileSync(join(updateDir, 'update-lib.mjs'), readFileSync(new URL('./update-lib.mjs', import.meta.url)))
  writeFileSync(join(root, 'linux-unpacked', 'resources', 'aishell-version'), '0.0.1-alpha.1\n')
  writeFileSync(join(root, '.release-channel'), 'test-channel\n')
  return { root, updateDir, staging: join(root, '.aishell-update', 'download') }
}

/** Feed server with an optional changelog (verbatim strings, real module output law). */
function makeServer({ changelog }) {
  const feed = JSON.stringify({
    format: 1, channel: 'test-channel', version: '0.0.1-alpha.2', releasedAt: '2026-10-22T00:00:00Z',
    targets: { 'linux-x64': { url: 'artifact.bin', sha256: 'a'.repeat(64) } },
    ...(changelog === undefined ? {} : { changelog }),
  })
  const server = createServer((req, res) => {
    if (req.url === '/test-channel/update.json') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(feed)
      return
    }
    res.writeHead(404)
    res.end()
  })
  return { server, url: () => `http://127.0.0.1:${server.address().port}` }
}

/** Spawn the module's subcommand in the layout (spawn law, see download.test.mjs). */
function run(layout, port, args) {
  const child = spawn(NODE, [join(layout.updateDir, 'aishell-update.mjs'), ...args], {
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

const CHANGELOG = { en: '- New: see what changed before upgrading', zh: '- 新增:升级前可看到更新内容' }

test('check --json carries a feed changelog verbatim', async () => {
  const layout = makeLayout()
  const { server, url } = makeServer({ changelog: CHANGELOG })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const r = await run(layout, server.address().port, ['check', '--json', '--force'])
    assert.equal(r.code, 0)
    const out = JSON.parse(r.stdout)
    assert.equal(out.update.version, '0.0.1-alpha.2')
    assert.deepEqual(out.update.changelog, CHANGELOG)
    assert.equal(typeof out.update.artifactUrl, 'string')
  } finally {
    server.close(); rmSync(layout.root, { recursive: true, force: true })
  }
})

test('check --json on a changelog-free feed omits the key (not null)', async () => {
  const layout = makeLayout()
  const { server } = makeServer({ changelog: undefined })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const r = await run(layout, server.address().port, ['check', '--json', '--force'])
    assert.equal(r.code, 0)
    const out = JSON.parse(r.stdout)
    assert.notEqual(out.update, null)
    assert.equal('changelog' in out.update, false)
  } finally {
    server.close(); rmSync(layout.root, { recursive: true, force: true })
  }
})

test('check --json strips a malformed feed changelog (tolerance law, end to end)', async () => {
  const layout = makeLayout()
  // Feed hand-edited on OBS with a bogus shape: the update must still be
  // offered, changelog silently absent.
  const { server } = makeServer({ changelog: { en: 42 } })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const r = await run(layout, server.address().port, ['check', '--json', '--force'])
    assert.equal(r.code, 0)
    const out = JSON.parse(r.stdout)
    assert.equal(out.update.version, '0.0.1-alpha.2')
    assert.equal('changelog' in out.update, false)
  } finally {
    server.close(); rmSync(layout.root, { recursive: true, force: true })
  }
})

test('cached check still carries the changelog (offline dialog gets it too)', async () => {
  const layout = makeLayout()
  const { server } = makeServer({ changelog: CHANGELOG })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const first = await run(layout, server.address().port, ['check', '--json', '--force'])
    assert.equal(first.code, 0)
    const port = server.address().port
    server.close()
    await new Promise(resolve => setTimeout(resolve, 100))
    // No server anymore: the cache (written by the first check) answers.
    // AISHELL_BUCKET_BASE still points at the dead port so the feed URL
    // matches the cached one (the cache key).
    const second = await run(layout, port, ['check', '--json'])
    assert.equal(second.code, 0)
    const out = JSON.parse(second.stdout)
    assert.equal(out.update.version, '0.0.1-alpha.2')
    assert.deepEqual(out.update.changelog, CHANGELOG)
    assert.equal(out.fromCache, true)
  } finally {
    rmSync(layout.root, { recursive: true, force: true })
  }
})

test('status prints the changelog line both ways', async () => {
  const withLog = makeLayout()
  const { server } = makeServer({ changelog: CHANGELOG })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const yes = await run(withLog, server.address().port, ['status'])
    assert.equal(yes.code, 0)
    assert.ok(yes.stdout.includes('changelog: yes'), `status yes line: ${yes.stdout}`)
  } finally {
    server.close(); rmSync(withLog.root, { recursive: true, force: true })
  }
  const withoutLog = makeLayout()
  const s2 = makeServer({ changelog: undefined })
  await new Promise(resolve => s2.server.listen(0, '127.0.0.1', resolve))
  try {
    const no = await run(withoutLog, s2.server.address().port, ['status'])
    assert.equal(no.code, 0)
    assert.ok(no.stdout.includes('changelog: no'), `status no line: ${no.stdout}`)
  } finally {
    s2.server.close(); rmSync(withoutLog.root, { recursive: true, force: true })
  }
})
