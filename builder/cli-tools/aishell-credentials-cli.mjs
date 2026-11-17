#!/usr/bin/env node
/**
 * aishell credentials CLI — `aishell credentials set|status|clear`.
 *
 * The formless-profile entry to the Huawei Cloud credential store. The
 * credential form is browser code (it renders in `conversation.composer`),
 * so where no browser page exists — `aishell acp`, `aishell --profile sdk`,
 * a headless CI box — there is structurally no way IN to the shared store.
 * This CLI is that way in: it reuses, never re-implements, the exact store
 * and verification implementation the form path runs
 * (`@huaweidevtools/aishell-dsh-credentials-store` subpaths `accounts` +
 * `verify`, resolved from the guarded web profile's node_modules — the
 * profile the launcher's preinstall guard guarantees exists even on a
 * machine that never opened the desktop app).
 *
 * Invocation (launcher contract): the launcher spawns this file with
 * `ELECTRON_RUN_AS_NODE=1 <binary> <this script> <subcommand>` AFTER the
 * preinstall guard, so `$DSH_HOME/profiles/web/node_modules` is installed.
 * Plain `node` also works for development — nothing here needs Electron.
 *
 * Secret discipline (non-negotiable):
 *   - Secrets NEVER appear in argv (ps and /proc command lines read them for
 *     the process lifetime). `set` accepts secrets ONLY from stdin: prompts
 *     on a TTY, three lines (AK, SK, optional STS token) on a pipe.
 *   - Secrets never appear in any output line: error paths quote IAM's own
 *     refusal text only, and `status` prints the account name, never the
 *     AK, SK, or token.
 *   - Verify BEFORE write: the pair is written only after IAM accepts it,
 *     so a refused pair never disturbs a previously stored one.
 *
 * Exit codes (distinct for scripts; the usage block prints them):
 *   0  done (set verified+stored / status answered / clear applied)
 *   2  usage error (unknown subcommand, empty AK/SK line)
 *   3  IAM refused the credential itself (401/403) — nothing was written
 *   4  IAM unreachable (network/transport) — nothing was written, and the
 *      credentials are NOT claimed invalid
 *   5  the profile's plugin set is missing (the guard normally prevents
 *      this; run any aishell command once, or the install is broken)
 *   6  the credential store refused the write (keyring/file backend error)
 */

import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createInterface } from 'node:readline'

/**
 * The person pressed Ctrl-C at a prompt. A distinct type (not a plain Error)
 * so the entry point can exit like a shell does — silently, code 130 —
 * instead of printing a stack for a decision the user made on purpose.
 */
class CANCELLED extends Error {
  constructor() { super('cancelled') }
}

// ---------- constants (mirroring the form route's own choices) ----------

/**
 * Region used to route the verification call. IAM is a global service: the
 * region only picks a replica and never scopes the result. Fixed at the same
 * constant the form route uses, deliberately not configurable — a wrong
 * region would report "invalid credentials" for what is really a typo'd
 * region setting elsewhere.
 */
const VERIFY_REGION = 'cn-north-4'

const USAGE = `usage: aishell credentials <set|status|clear>

  set      store Huawei Cloud credentials (AK/SK, optional SecurityToken).
           Prompts interactively on a terminal; on a pipe reads three lines:
           Access Key, Secret Key, optional SecurityToken (empty = none).
           Verifies against Huawei Cloud IAM first; stores only on success.
           Secrets are accepted ONLY via stdin — never as command arguments.
  status   report whether credentials are configured, and which account
           they verify as. Never prints secret material.
  clear    remove the stored Huawei Cloud credentials (an e2b key, if any,
           is kept).

help text (stderr); the command's answer prints to stdout.
exit codes: 0 done, 2 usage (this help), 3 IAM refused the credential,
4 IAM unreachable, 5 plugin set missing, 6 store write failed`

// ---------- pure helpers (exported for the unit test) ----------

/**
 * Parse argv into the subcommand verdict. Secrets are structurally absent:
 * the function looks at the first positional only and treats every extra
 * argument as a usage error — there is no code path that reads a
 * secret-valued flag.
 *
 * @param {readonly string[]} argv - process.argv shape (node, script, ...).
 * @returns {{ kind: 'set' } | { kind: 'status' } | { kind: 'clear' } | { kind: 'usage' }}
 */
export function parseArgv(argv) {
  // Two legal invocation shapes, both first-positional only:
  //   launcher: node <script> credentials <sub>   (argv[2] is the literal
  //             'credentials' — the launcher passes the whole argv through)
  //   direct:   node <script> <sub>               (argv[2] is the subcommand)
  // The subcommand argument count is checked AFTER the prefix strip, and
  // extra arguments remain a usage error — no flag shape exists.
  let args = argv.slice(2)
  if (args[0] === 'credentials') args = args.slice(1)
  const subcommand = args[0]
  if (args.length > 1) return { kind: 'usage' } // extra arguments: no flag shape exists
  if (subcommand === 'set') return { kind: 'set' }
  if (subcommand === 'status') return { kind: 'status' }
  if (subcommand === 'clear') return { kind: 'clear' }
  return { kind: 'usage' }
}

/**
 * Normalize and validate one secret line. Trim (a pasted key carries no
 * meaningful edge whitespace); reject empty (an empty AK or SK is not a
 * credential, it is a missing one). The optional STS token uses the same
 * trim rule but empty means "absent", so it returns undefined, not a
 * rejection.
 *
 * @param {string} line - one stdin line.
 * @param {'required' | 'optional'} requirement - whether an empty value is
 *   a refusal (AK, SK) or an absence (SecurityToken).
 * @returns {{ ok: true, value: string } | { ok: true, value: undefined } | { ok: false }}
 */
export function parseSecretLine(line, requirement) {
  const value = line.trim()
  if (value !== '') return { ok: true, value }
  if (requirement === 'optional') return { ok: true, value: undefined }
  return { ok: false }
}

/**
 * Classify a verification result for the set path: refusal (the credential
 * itself is unusable — report IAM's reason, do not write), unreachable (a
 * transport-side failure — never claim the credentials are wrong), or ok.
 * Same narrow law the form route's `isRejection` documents: only 401/403
 * say the credential was refused; status 0 and 5xx say the call failed.
 *
 * @param {{ ok: true } | { ok: false, status: number, message: string }} result
 * @returns {'ok' | 'refused' | 'unreachable'}
 */
export function classifyVerifyResult(result) {
  if (result.ok) return 'ok'
  if (result.status === 401 || result.status === 403) return 'refused'
  return 'unreachable'
}

/**
 * The one-line status text for a stored pair. Prints the account name IAM
 * verified (the same value the browser chips record as their
 * `accessKeyIdHint` — the account name, not the AK), plus the account id.
 * Never includes the AK, SK, or SecurityToken.
 *
 * @param {{ accountId: string, name: string }} account - the verified account.
 * @returns {string} the status line.
 */
export function describeStored(account) {
  return `configured — Huawei Cloud account: ${account.name} (account id ${account.accountId})`
}

// ---------- profile-anchored module loading ----------

/**
 * Resolve the credential store's modules from the guarded web profile's
 * node_modules. pnpm lays node_modules out through symlinks, and a
 * resolution anchored outside the profile can escape the profile's domain;
 * anchoring `createRequire` at the profile's package.json (the pattern the
 * preinstaller and aishell-upgrade.mjs already use) keeps every walk inside
 * it. The ESM subpath imports go through `require.resolve` (which honors
 * the package's `exports` map — extensionless keys only; a `.js` suffix
 * fails ERR_PACKAGE_PATH_NOT_EXPORTED) and a file-URL dynamic import.
 *
 * @param {string} profileDir - the guarded profile directory.
 * @returns {Promise<{
 *   store: typeof import('@huaweidevtools/aishell-dsh-credentials-store'),
 *   accounts: typeof import('@huaweidevtools/aishell-dsh-credentials-store/accounts'),
 *   verify: typeof import('@huaweidevtools/aishell-dsh-credentials-store/verify'),
 * }>} the three live modules.
 * @throws {Error} with the run-any-command-once guidance when the profile
 *   has no plugin set installed.
 */
async function loadStoreModules(profileDir) {
  const marker = join(profileDir, 'node_modules', '@huaweidevtools', 'aishell-dsh-credentials-store')
  if (!existsSync(marker)) {
    throw new Error('MISSING_PLUGIN_SET')
  }
  const requireFromProfile = createRequire(join(profileDir, 'package.json'))
  const importFromProfile = (name) => import(pathToFileURL(requireFromProfile.resolve(name)).href)
  const store = await importFromProfile('@huaweidevtools/aishell-dsh-credentials-store')
  const accounts = await importFromProfile('@huaweidevtools/aishell-dsh-credentials-store/accounts')
  const verify = await importFromProfile('@huaweidevtools/aishell-dsh-credentials-store/verify')
  return { store, accounts, verify }
}

/**
 * The guarded profile directory. The launcher exports `DSH_HOME` pinned to
 * the AI Shell data domain and runs the preinstall guard against the web
 * profile (the always-guarded default target) before spawning this script,
 * so this is where the installed plugin set lives. `DSH_HOME` unset (a bare
 * `node` dev run) falls back to `~/.aishell` — the same resolution the store
 * package's own paths module applies to the credentials directory.
 *
 * @returns {string} profile directory path.
 */
function profileDir() {
  const home = process.env.DSH_HOME !== undefined && process.env.DSH_HOME !== ''
    ? process.env.DSH_HOME
    : join(homedir(), '.aishell')
  return join(home, 'profiles', 'web')
}

// ---------- stdin collection (the ONLY secrets entry) ----------

/**
 * Read the three credential lines from a pipe. Two required, one optional.
 * Returns after at most three lines; a pipe with fewer lines than that
 * still answers (a closed pipe means the required ones were refused below).
 *
 * @returns {Promise<{ lines: string[] }>} up to three trimmed-candidate lines.
 */
function readPipedLines() {
  return new Promise((resolve) => {
    const lines = []
    const rl = createInterface({ input: process.stdin })
    rl.on('line', (line) => {
      lines.push(line)
      if (lines.length >= 3) rl.close()
    })
    rl.on('close', () => resolve({ lines }))
    rl.on('error', () => resolve({ lines }))
  })
}

/**
 * Prompt for one line on a TTY with the echo suppressed for secrets.
 * Node's readline has no mute option that survives every terminal shape, so
 * secret lines are collected raw (char-by-char, backspace honored, nothing
 * echoed); the terminal is restored on Enter, EOF, or any error.
 *
 * @param {NodeJS.WriteStream} output - the prompt stream (stdout).
 * @param {string} prompt - the prompt text.
 * @param {boolean} secret - suppress the echo (SK, SecurityToken).
 * @returns {Promise<string>} the entered line, trimmed of the newline only.
 */
function promptLine(output, prompt, secret) {
  return new Promise((resolve, reject) => {
    output.write(prompt)
    if (!secret || !process.stdin.setRawMode) {
      const rl = createInterface({ input: process.stdin, output })
      rl.once('line', (line) => { rl.close(); resolve(line) })
      return
    }
    // Raw-mode collection: echo suppressed by us, not by the terminal.
    process.stdin.setRawMode(true)
    process.stdin.resume()
    const chars = []
    const restore = () => {
      process.stdin.removeListener('data', onData)
      try { process.stdin.setRawMode(false) } catch { /* already gone */ }
      process.stdin.pause()
    }
    const onData = (chunk) => {
      for (const byte of chunk) {
        // Enter (\r or \n) ends the line; Ctrl-C (\x03) aborts like a shell:
        // no stack, no "error" theatrics — the same silence a shell shows.
        if (byte === 0x0d || byte === 0x0a) {
          restore()
          output.write('\n')
          resolve(chars.join(''))
          return
        }
        if (byte === 0x03) {
          restore()
          output.write('\n')
          reject(new CANCELLED())
          return
        }
        // Backspace / DEL removes the last char; other control bytes ignored.
        if (byte === 0x7f || byte === 0x08) {
          if (chars.length > 0) chars.pop()
          continue
        }
        if (byte < 0x20) continue
        chars.push(String.fromCharCode(byte))
      }
    }
    process.stdin.on('data', onData)
    process.stdin.once('error', () => { restore(); reject(new Error('stdin closed')) })
  })
}

/**
 * Collect the pair (and optional token) from whichever stdin shape is live.
 *
 * @returns {Promise<
 *   { ok: false, code: 2 }
 *   | { ok: true, ak: string, sk: string, securityToken: undefined }
 *   | { ok: true, ak: string, sk: string, securityToken: string }
 * >}
 */
async function collectPair() {
  if (process.stdin.isTTY === true) {
    const out = process.stdout
    const akAnswer = await promptLine(out, 'Access Key ID: ', false)
    const ak = parseSecretLine(akAnswer, 'required')
    if (!ak.ok) {
      console.error('aishell credentials set: the Access Key was empty — nothing was stored.')
      return { ok: false, code: 2 }
    }
    const skAnswer = await promptLine(out, 'Secret Access Key: ', true)
    const sk = parseSecretLine(skAnswer, 'required')
    if (!sk.ok) {
      console.error('aishell credentials set: the Secret Key was empty — nothing was stored.')
      return { ok: false, code: 2 }
    }
    const tokenAnswer = await promptLine(out, 'Security Token (optional, Enter to skip): ', true)
    const token = parseSecretLine(tokenAnswer, 'optional')
    return { ok: true, ak: ak.value, sk: sk.value, securityToken: token.value }
  }
  // Pipe mode: line 1 AK, line 2 SK, line 3 (optional) SecurityToken.
  const { lines } = await readPipedLines()
  const ak = parseSecretLine(lines[0] ?? '', 'required')
  const sk = parseSecretLine(lines[1] ?? '', 'required')
  if (!ak.ok || !sk.ok) {
    // Name WHICH line was empty: the usual cause is a shell variable that
    // did not expand (typo'd name, or single-quoted anywhere in the chain),
    // which printf then renders as an empty line — indistinguishable from a
    // missing pipe end until the empty line is named. The example also
    // restates why stdin is the only secret channel: a literal in the
    // command line would land in the shell history file.
    const which = !ak.ok && !sk.ok ? 'the first two stdin lines' : !ak.ok ? 'stdin line 1 (the Access Key)' : 'stdin line 2 (the Secret Key)'
    console.error(`aishell credentials set: ${which} ${!ak.ok && !sk.ok ? 'were' : 'was'} empty — nothing was stored.`)
    console.error('expected: Access Key on line 1, Secret Key on line 2, optional SecurityToken on line 3, e.g.')
    console.error("  printf '%s\\n%s' \"$ACCESS_KEY\" \"$SECRET_KEY\" | aishell credentials set")
    console.error('an empty line usually means the shell variable did not expand (check its name and quoting); a literal key in the command line would also be saved to shell history — use variables or a redirect from a protected file')
    return { ok: false, code: 2 }
  }
  const token = parseSecretLine(lines[2] ?? '', 'optional')
  return { ok: true, ak: ak.value, sk: sk.value, securityToken: token.value }
}

// ---------- subcommands ----------

/**
 * `set`: collect → verify against IAM → write only on success.
 *
 * The verify-before-write law matches the form's save route exactly: a pair
 * IAM refuses never reaches the store, so re-running with a typo cannot
 * log a machine out of the pair that was already working.
 */
async function cmdSet({ store, accounts, verify }) {
  const pair = await collectPair()
  if (!pair.ok) { printUsage(); process.exit(pair.code) }
  const credentials = { ak: pair.ak, sk: pair.sk, ...pair.securityToken === undefined ? {} : { securityToken: pair.securityToken } }
  const result = await verify.verifyCredentials(credentials, { region: VERIFY_REGION })
  const verdict = classifyVerifyResult(result)
  if (verdict === 'refused') {
    // IAM's own sentence, verbatim — it names the reason without our
    // re-interpretation, and it never echoes the pair.
    console.error(result.message)
    process.exit(3)
  }
  if (verdict === 'unreachable') {
    // Transport-side: report the reachability failure, never "invalid".
    console.error(`aishell credentials set: could not verify — ${result.message}`)
    process.exit(4)
  }
  // Verified: write. writeHuaweiCloud replaces the huaweicloud section as
  // one atomic store-level write and preserves every other section (the
  // e2b key) — the same single write the form's save route performs.
  try {
    accounts.writeHuaweiCloud(store.createCredentialsStore(), credentials)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`aishell credentials set: credentials verified, but storing them failed: ${message}`)
    process.exit(6)
  }
  console.log(describeStored(result.account) + ' — verified and stored.')
  process.exit(0)
}

/**
 * `status`: is a pair stored, and what account does it verify as?
 *
 * The stored pair is verified live — the account name IAM returns is the
 * same hint the browser chips show (the form route records it as
 * `accessKeyIdHint`). A stored pair that no longer verifies is reported as
 * exactly that: "stored but IAM refused it", never silently "unconfigured"
 * and never "invalid" when the network was the problem.
 */
async function cmdStatus({ store, accounts, verify }) {
  const credentialStore = store.createCredentialsStore()
  let pair
  try {
    pair = accounts.readStoredPair(credentialStore)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.log('unconfigured (the stored credentials file exists but could not be read — it was moved aside; re-enter the pair with `aishell credentials set`)')
    console.error(`aishell credentials status: ${message}`)
    process.exit(0)
  }
  if (pair === undefined) {
    console.log('unconfigured — run `aishell credentials set` to store Huawei Cloud credentials.')
    process.exit(0)
  }
  const result = await verify.verifyCredentials(pair, { region: VERIFY_REGION })
  const verdict = classifyVerifyResult(result)
  if (verdict === 'ok') {
    console.log(describeStored(result.account) + (result.sts ? ' (temporary STS credentials)' : ''))
    process.exit(0)
  }
  if (verdict === 'refused') {
    console.log('configured, but the stored credentials were refused by Huawei Cloud — re-enter them with `aishell credentials set`:')
    console.error(result.message)
    process.exit(0)
  }
  console.log('configured, but Huawei Cloud IAM could not be reached to verify the stored credentials (the credentials are not claimed invalid):')
  console.error(result.message)
  process.exit(0)
}

/**
 * `clear`: remove the Huawei Cloud section, keep everything else.
 *
 * Symmetric with the form's logout route. Idempotent: clearing a machine
 * with nothing stored is a success that says so.
 */
async function cmdClear({ store, accounts }) {
  const credentialStore = store.createCredentialsStore()
  let stored = false
  try {
    stored = accounts.hasStoredPair(credentialStore)
  } catch {
    // An unreadable store reads as unconfigured (the backend's own law);
    // the delete below will surface any real backend failure.
  }
  try {
    // updateCredentials with the huaweicloud section dropped: the bundle's
    // other sections (the e2b key) survive, the shared record stays one
    // entry. clearCredentials would take the e2b key with it.
    accounts.updateCredentials(credentialStore, (current) => {
      if (current.huaweicloud === undefined) return undefined // nothing to clear — abort the write
      const next = { ...current }
      delete next.huaweicloud
      return next
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    console.error(`aishell credentials clear: could not clear the stored credentials: ${message}`)
    process.exit(6)
  }
  console.log(stored ? 'Huawei Cloud credentials cleared.' : 'nothing to clear — no Huawei Cloud credentials were stored.')
  process.exit(0)
}

// ---------- entry ----------

function printUsage() {
  console.error(USAGE)
}

async function main() {
  const command = parseArgv(process.argv)
  if (command.kind === 'usage') {
    printUsage()
    process.exit(2)
  }
  let modules
  try {
    modules = await loadStoreModules(profileDir())
  } catch (error) {
    if (error instanceof Error && error.message === 'MISSING_PLUGIN_SET') {
      console.error('aishell credentials: the AI Shell plugin set is not installed yet — run any aishell command once to finish installing (or this install is broken).')
      process.exit(5)
    }
    throw error
  }
  if (command.kind === 'set') return cmdSet(modules)
  if (command.kind === 'status') return cmdStatus(modules)
  return cmdClear(modules)
}

// Direct invocation guard, same shape as the preinstaller's: argv[1] ends
// with this file's basename when run as a script (the launcher spawns it
// exactly that way); the library import (unit tests) skips main.
if (process.argv[1] !== undefined && process.argv[1].endsWith('aishell-credentials-cli.mjs')) {
  void main().catch((error) => {
    // Ctrl-C at a prompt is a choice, not a failure: exit 130 (128+SIGINT,
    // the shell convention) with nothing printed — the newline the prompt
    // already emitted is the whole goodbye.
    if (error instanceof CANCELLED) process.exit(130)
    console.error(error instanceof Error ? (error.stack ?? error.message) : String(error))
    process.exit(1)
  })
}
