#!/usr/bin/env node
/**
 * AI Shell deep-link handler (deeplink host delivery, design §10.1):
 * runs in Node mode as the child of aishell-deeplink-helper. argv[2] (after
 * the helper's `--`) is the URL the OS dispatched.
 *
 * Routing (never blocks, never dialogs, never retries — the fallback IS the
 * retry):
 *   1. connect to $XDG_RUNTIME_DIR/aishell-deeplink.sock
 *      (fallback ~/.cache/aishell/, the WSL edge);
 *   2. on connect: write `URL\n`, wait for the write to flush, exit 0;
 *   3. on ENOENT/ECONNREFUSED (app not running, or the socket not yet
 *      bound — the cold-start race window): spawn the REAL app with the
 *      URL appended to its argv, detached, exit 0.
 *
 * The URL string is never parsed here (the deepLinks service provider owns
 * parsing; the host delivers).
 */
import { createConnection } from 'node:net'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, chmodSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SOCKET_FILENAME = 'aishell-deeplink.sock'

/** Resolve the socket path exactly like the main-process listener (realSocketPlatform). */
export function resolveSocketPath(env = process.env) {
  const runtimeDir = env.XDG_RUNTIME_DIR !== undefined && env.XDG_RUNTIME_DIR !== ''
    ? env.XDG_RUNTIME_DIR
    : join(homedir(), '.cache', 'aishell')
  return join(runtimeDir, SOCKET_FILENAME)
}

/**
 * Names of the session-graphics variables backfilled into a cold-start spawn.
 * The session user manager owns the authoritative values for a logged-in
 * graphical session; the helper's own inherited environment may lack them
 * (relays, strace, minimal contexts).
 */
const SESSION_GRAPHICS_VARS = ['DISPLAY', 'XAUTHORITY', 'DBUS_SESSION_BUS_ADDRESS']

/**
 * Backfill session-graphics variables from `systemctl --user show-environment`
 * for the variables missing from the spawn environment. Best-effort: any
 * failure (no systemctl, no session bus) leaves the inherited environment
 * untouched — the spawn then behaves exactly as before this backfill.
 * @param env - the spawn environment, mutated in place.
 */
function backfillSessionGraphics(env) {
  const missing = SESSION_GRAPHICS_VARS.filter(name => env[name] === undefined || env[name] === '')
  if (missing.length === 0) return
  let sessionEnv
  try {
    sessionEnv = new Map(
      execFileSync('systemctl', ['--user', 'show-environment'], { encoding: 'utf8', timeout: 2000 })
        .split('\n')
        .filter(line => line.includes('='))
        .map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
    )
  } catch {
    return
  }
  for (const name of missing) {
    const value = sessionEnv.get(name)
    if (value !== undefined && value !== '') env[name] = value
  }
}

/** Injection seam for tests: the process operations the handler needs. */
export const handlerPlatform = {
  connect: (path) => createConnection(path),
  // The spawn MUST strip ELECTRON_RUN_AS_NODE: this handler runs with it set
  // (the helper's Node mode), and a spawned app inheriting it would start as
  // a bare Node process — no window, no deep-link chain, a silent hang.
  //
  // GUI-environment backfill: the OS may invoke this helper from contexts that
  // carry an incomplete graphics environment (observed: a systemd-run relay
  // had DISPLAY but the spawned app's GPU process still died "GPU process
  // isn't usable" — the session-manager environment holds the full set). The
  // cold start is the ONE path where the helper itself launches the app, so
  // the three session-graphics variables are backfilled from
  // `systemctl --user show-environment` when (and only when) they are absent
  // from the inherited environment. Never overridden when already present.
  spawnApp: (binary, args) => {
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    // Display backend floor, BOTH halves (same law as the desktop
    // wrapper; VM-proven the env half alone was not enough):
    //   env — a desktop-session dispatch carries WAYLAND_DISPLAY, and
    //   Chromium 152's platform probe can select native Wayland even with
    //   the in-process --ozone-platform=x11 pin — a Wayland shell surface
    //   with no X window follows;
    //   argv — Electron 44 chooses its ozone backend BEFORE JS runs, so
    //   the appendSwitch('ozone-platform') in main.ts is advisory only
    //   (measured: getSwitchValue says x11 while the logs show
    //   wayland_surface.cc). The cold-start spawn threads the real
    //   --ozone-platform=x11 argument — the only form Electron 44
    //   honors.
    delete env.WAYLAND_DISPLAY
    backfillSessionGraphics(env)
    const ozoneArgs = process.platform === 'linux' ? ['--ozone-platform=x11'] : []
    return spawn(binary, [...ozoneArgs, ...args], { detached: true, stdio: 'ignore', env })
  },
  ensureDir: (path) => {
    mkdirSync(path, { recursive: true, mode: 0o700 })
    try { chmodSync(path, 0o700) } catch { /* best-effort */ }
  },
}

/** Connect-and-write path; resolves true when the URL was handed over. */
export function deliverOverSocket(path, url) {
  return new Promise((resolve) => {
    let socket
    try {
      socket = handlerPlatform.connect(path)
    } catch {
      resolve(false)
      return
    }
    const fail = () => { resolve(false) }
    socket.once('error', fail)
    socket.on('connect', () => {
      socket.removeListener('error', fail)
      socket.once('error', () => { /* a post-write drop is fine: the line already went out */ })
      socket.write(`${url}\n`, () => {
        socket.end()
        resolve(true)
      })
    })
  })
}

/** Extract the URL argument: the LAST aishell:// argument (the user's latest intent wins; helper passes `--` then the URL). */
export function findUrl(argv) {
  const afterDashDash = argv.indexOf('--')
  const candidates = afterDashDash === -1 ? argv : argv.slice(afterDashDash + 1)
  let found
  for (const argument of candidates) {
    if (typeof argument === 'string' && argument.startsWith('aishell://')) found = argument
  }
  return found
}

// ---- entry point (guarded so the module can be imported by tests) ----
// The argv[1]-vs-module-URL guard is the same form the update module uses
// (aishell-upgrade.mjs) — proven under the Electron binary's Node mode, and
// free of any import.meta.main engine-version dependency.
if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const url = findUrl(process.argv)
  if (url === undefined) {
    // The OS invoked the handler without a URL (e.g. a bare %U expansion):
    // nothing to deliver, exit 0 — never an error dialog.
    process.exit(0)
  }
  const socketPath = resolveSocketPath()
  // The cache fallback dir may not exist yet; create it so connect() gets
  // ECONNREFUSED instead of ENOENT-no-parent (both route to spawn anyway,
  // but a tidy path keeps the kernel diagnostics uniform).
  try { handlerPlatform.ensureDir(dirname(socketPath)) } catch { /* best-effort */ }
  const delivered = await deliverOverSocket(socketPath, url)
  if (delivered) process.exit(0)
  // Fallback: spawn the real app with the URL on its argv (cold start, or
  // the lock-taken-but-socket-not-yet-bound race — the second-instance
  // argv path in the main process picks it up from there).
  const binary = process.env.AISHELL_DEEPLINK_BINARY
  if (binary === undefined || !existsSync(binary)) {
    // Stripped/misinstalled artifact: the URL lapses (an invitation, not a
    // pending task — contract §10). Exit 0: a URL-handler must never raise
    // an error surface for a click.
    process.exit(0)
  }
  const child = handlerPlatform.spawnApp(binary, ['--no-sandbox', url])
  child.unref()
  process.exit(0)
}
