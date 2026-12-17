#!/usr/bin/env node
// asar-brand-audit.mjs — the open-set brand fence (2026-10-30). Sweeps
// EVERY lib/*.js file inside a packed (or extracted) app.asar for
// user-visible dsh/DeepSeek brand leaks, minus a classified allowlist of
// functional identifiers that must survive.
//
// This is the backstop half of the brand contract:
//   - builder/cli.mjs brandRules + brandInserts = the EDIT half (exact
//     strings with hard counts; a base edit to a known string turns the
//     BUILD red).
//   - THIS script = the DISCOVERY half (whole-archive sweep; a NEW surface
//     a future base introduces — a new UI string file, a new profile's
//     help, a new error prefix — turns the BATTERY red here, even though
//     no rule ever heard of it).
// The allowlist below is the second half's data: every entry keeps its
// spelling ON PURPOSE and carries the reason.
//
// Usage:
//   node asar-brand-audit.mjs <path/to/app.asar>          (packed form)
//   node asar-brand-audit.mjs --stage <extracted-dir>     (pre-extracted
//     asar tree, e.g. verify.sh's $STAGE — one tree, no re-extract)
// Optional: --asar-lib <dir> — the @electron/asar package dir (its lib/
// is require'd for the packed form). Default: glob the pnpm store under
// the two known keep-worktree roots (version-agnostic).
// Exit 0 clean (after printing the scanned-file count); exit 1 with one
// file-suffix:line: text per hit.

import { existsSync, readFileSync, readdirSync, statSync, globSync } from 'node:fs'
import { join, normalize, resolve } from 'node:path'
import { createRequire } from 'node:module'

// ---------- the allowlist (the data half of the brand contract) ----------
// Every entry: WHAT it exempts, and WHY it must keep its spelling.
// Group A — internal metadata files: never rendered at runtime.
const INTERNAL_FILE_SUFFIXES = [
  /\/(README[^/]*|LICENSE|package\.json|README\.i18n\.yaml)$/,
  /\/dsh-skill-badge\//, // base patch yml ships it `disabled: true` — unreachable
  /\/dsh-experimental-inspector\//, // not mounted in web/acp profiles (dump-config verified)
  // npm packages under dsh/ ship their TypeScript sources (`src/**`) as
  // published material alongside the compiled lib/ (0.2.2-rc.3 started
  // this for dsh-client-locale). The runtime loads ONLY lib/ + locale/
  // JSON; no lib file imports src/ (verified: grep over the rc.3 asar's
  // dsh tree). User-visible copy lives in lib — these are developer-facing
  // sources, explicitly out of the brand contract.
  /\/(@deepseek-ai\/[^/]+)\/src\//,
]
// Group B — line-level functional identifiers (runtime contracts; renaming
// any of these breaks module resolution, data domains, or manifests).
// NOTE: the object-literal key shape `dsh: {` is NOT here — an exempt
// pattern in this list exempts the WHOLE line, and a line like
// `x = { dsh: { a: 1 }, msg: "run dsh plugin" }` would carry its user copy
// past every marker (external review, 2026-10-30). Keys are handled by the
// span-strip in the sweep loop instead: only the key's own braces are
// removed, the remainder is marker-tested.
const INTERNAL_LINE_PATTERNS = [
  [/engines\.dsh/, 'npm manifest key'],
  // dsh-cua's native schema mints URNs under the deepseek-harness: scheme
  // (0.2.2-rc.3) — a wire-contract identifier (same class as the ACP
  // protocol name), not user copy.
  [/urn:deepseek-harness:/, 'cua request URN scheme, wire contract'],
  [/manifest\.dsh/, 'manifest key'],
  [/dsh\.bundle/, 'manifest field'],
  [/dsh\.profile\.bundles/, 'manifest key'],
  [/\.dsh-module-fallback/, 'directory name'],
  [/~\/\.dsh/, 'official data-domain display'],
  [/\$DSH_HOME|DSH_HOME_ENV/, 'env var domain'],
  // Private HTTP header family sent ONLY to the DeepSeek official API —
  // a server-side protocol contract, not user-visible (the dist's aishell
  // route never sends them).
  [/x-deepseek-harness-(user-id|session-id|compact)/, 'DeepSeek API private header contract'],
  // The 0.3.0 base rounds (2026-12-17), all verified against the packed
  // asar before entry:
  // The remote-connection error marker is a JS class field read back by
  // the other side of the same wire protocol (isDSHRemoteError) — the
  // remote twin of the desktop's own DSH_* env domain.
  [/isDSHRemoteError/, 'remote-connection wire-contract field'],
  // Icon-font ligature glyph tables name their keycaps ldsh/rdsh (the
  // left/right arrow glyphs "↲"/"↳" in the read-aloud and liveshare
  // locale keymaps) — dictionary keys, never rendered as words.
  [/[lr]dsh: "/, 'icon glyph dictionary key'],
  // The x-deepseek-harness-* family above covers the private header
  // CONTRACT, but the 0.3.0 registration sites (llm-api-extensions
  // validator, session-log-deepseek registerHeader calls) name further
  // header suffixes (session-type, subagent-parent-session-id) — same
  // server-side protocol class; widen the family instead of listing each.
  // The star quantifier also covers the typert DESCRIPTION form that
  // names the prefix inside backticks without a suffix (a schema doc
  // string, not a live header).
  [/x-deepseek-harness-[0-9a-z`-]*/, 'DeepSeek API private header contract'],
  // The deepseek-chat-import / liveshare client.js module-loader banner
  // line names the module id (the npm package path itself).
  [/window\.__ModuleLoader__\.load\(\{id:`@deepseek-ai\//, 'module loader banner, package id'],
  // settings-models' modelsGuideUrl points at the official docs site
  // (0.3.0 added it in every UI language). The link TEXT is translated
  // product copy; the URL is a content pointer that stays valid for this
  // distribution's users (the dist has no docs site of its own) — same
  // class as a package-id: an external address, not brand copy. The
  // whole-URL form: the host AND the path segment both carry the name.
  [/deepseek-harness\.github\.io\/deepseek-harness/, 'official docs-site URL, content link'],
]
// Group C — the leak markers themselves (what a hit looks like). Covers
// the bare command forms too ('dsh web', 'dsh plugin' without a 'dsh: '
// prefix or '--profile' suffix — the shapes an external review found
// sailing past the first sweep's narrower marker set) and the uppercase
// DSH-as-product-name prose ('running DSH', 'DSH instance'). No engine
// label exemption survives here: the one 'for DSH ${version}' consumer
// is covered by a brandRules replacement, so a marker hit on that shape
// is now a true regression signal.
// The deepseek-harness spelling family (2026-11-04 inventory): every
// RULED consumer is covered by brandRules (dir segment, sdk identity, UA
// tokens) — a marker hit is a true regression or a NEW surface the
// rules never heard of; package.json/README metadata stays file-exempt
// (Group A) and the x-deepseek-harness-* header family is
// INTERNAL_LINE-exempt above. The bare-'harness' self-reference phrases
// are enumerated by concrete word shapes (NOT a blanket \bharness\b —
// 'test harnesses' is a generic CS term and must not hit).
const MARKERS = [
  /Usage: dsh\b/,
  /dsh: /,
  /dsh --profile/,
  /\bdsh web\b/,
  /\bdsh plugin\b/,
  /DeepSeek Harness/,
  /deepseek-harness-acp/,
  /deepseek-harness(?!-user-id|-session-id|-compact|-acp)/,
  /running DSH/,
  /DSH instance/,
  /的 DSH\b/,
  /the DSH\b/,
  /你的 DSH\b/,
  /\bDSH file (policy|sandbox)/,
  /the harness never stores/,
  /\bthis harness (reads|never)/,
  /newer harness/,
  /the harness host\b/,
  /the harness listeners/,
  /by the harness\b/,
  /unknown to this harness/,
  // Non-letter-suffix dsh: the terminal prompt shape (found live in the
  // 0.0.2 post-surgery artifact — no other marker matched 'dsh> ').
  // The functional-suffix forms (dsh://, dsh-app://, dsh-resource://,
  // dsh.typert.*, dsh-inspector-*) are identifiers, excluded by shape.
  /"dsh> /,
  // USER-DISK filename templates: string/template literals building a
  // dsh- prefixed FILE name that lands on the user's disk (the
  // session-log download, found by an end user 2026-11-04 — the most
  // user-visible class there is: the file sits in their Downloads
  // folder). TWO shapes, both verified against live occurrences: the
  // template form `dsh-session-${...}.zip` (prefix + interpolation +
  // extension) and the plain form "dsh-xxx.ext". The internal URI
  // schemes (dsh://, dsh-resource://, dsh-app://) carry no file
  // extension and stay unmatched; mkdtemp scratch dirs (/tmp,
  // system-layer) are exempt by the trailing-dash shape — extend
  // INTERNAL_LINE if one ever needs a documented keep.
  /["'`]dsh-[A-Za-z0-9_-]+\$\{[^}]*\}[A-Za-z0-9_-]*\.(zip|json|log|txt|md|tar|gz|csv|yaml|yml)["'`]/,
  /["'`]dsh-[A-Za-z0-9_-]+\.(zip|json|log|txt|md|tar|gz|csv|yaml|yml)["'`]/,
]

// ---------- argv ----------
const argv = process.argv.slice(2)
let asarPath = ''
let stageDir = ''
let asarLib = ''
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--stage') stageDir = resolve(argv[++i])
  else if (argv[i] === '--asar-lib') asarLib = resolve(argv[++i])
  else if (argv[i] === '--help' || argv[i] === '-h') { usage(); process.exit(0) }
  else asarPath = resolve(argv[i])
}
if (!asarPath && !stageDir) { usage(); process.exit(2) }
function usage() {
  console.error('usage: node asar-brand-audit.mjs <app.asar> | --stage <extracted-dir> [--asar-lib <@electron/asar dir>]')
}

// ---------- load the archive (packed or extracted) ----------
/** @returns {{ files: string[], read: (p: string) => string }} */
function loadPacked(asarPath) {
  if (!existsSync(asarPath)) { console.error(`no asar at ${asarPath}`); process.exit(2) }
  // Discovery: glob the pnpm store under the known keep-worktree roots,
  // version-agnostic — a store upgrade must not break the audit.
  // --asar-lib overrides entirely.
  const candidates = asarLib
    ? [join(asarLib, 'lib', 'disk.js')]
    : ['/root/project/aishell-base-worktree', '/tmp/aishell-base-worktree']
      .flatMap(wt => {
        try { return globSync('node_modules/.pnpm/@electron+asar@*/node_modules/@electron/asar/lib/disk.js', { cwd: wt }).map(rel => join(wt, rel)) }
        catch { return [] }
      })
  let disk
  for (const c of candidates) {
    if (!existsSync(c)) continue
    disk = createRequire(import.meta.url)(c)
    break
  }
  if (!disk) { console.error('no @electron/asar found (pass --asar-lib or rebuild the base worktree)'); process.exit(2) }
  const filesystem = disk.readFilesystemSync(asarPath)
  const base = 8 + filesystem.headerSize
  const buf = readFileSync(asarPath)
  const files = []
  ;(function walk(node, prefix) {
    if (!node.files) return
    for (const [name, entry] of Object.entries(node.files)) {
      const p = prefix ? `${prefix}/${name}` : name
      if (entry.files) walk(entry, p)
      else if (!entry.unpacked) files.push(p)
    }
  })(filesystem.header, '')
  return { files, read: p => {
    // @electron/asar's getFile splits on path.sep: win32 needs native
    // separators while this walker's paths stay '/'-canonical.
    const e = filesystem.getFile(normalize(p))
    const off = parseInt(e.offset, 10) + base
    return buf.subarray(off, off + e.size).toString('utf8')
  } }
}

function loadStage(stageDir) {
  if (!existsSync(stageDir)) { console.error(`no stage dir at ${stageDir}`); process.exit(2) }
  // Walk the extracted tree; paths mirror the archive's internal paths.
  const files = []
  ;(function walk(dir, prefix) {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name)
      const rel = prefix ? `${prefix}/${name}` : name
      if (statSync(full).isDirectory()) walk(full, rel)
      else files.push(rel)
    }
  })(stageDir, '')
  return { files, read: p => readFileSync(join(stageDir, p), 'utf8') }
}

const { files, read } = stageDir ? loadStage(stageDir) : loadPacked(asarPath)

// ---------- sweep ----------
const internalFile = p => INTERNAL_FILE_SUFFIXES.some(re => re.test(p))
// internalLine is now SHAPE-AWARE (external review, 2026-10-30): a narrow
// key-exemption must not exempt the whole line when user copy rides the
// same line. The object-key patterns strip ONLY their own span; the
// remaining text is re-tested by the caller's markers.
// Two shapes (both verified in compiled output): same-line keys
// (`dsh: { … }`) and line-trailing keys opening a MULTI-LINE object
// (`dsh: {` at end of line, closing brace lines later — the strip leaves
// nothing else on that line, so removing the trailing token is safe).
const OBJECT_KEY_STRIP = [/dsh: \{[^}]*\}/g, /dsh: \([^)]*\)/g, /dsh: \{$/, /dsh: z\.object\(\{$/,
  // Single-VALUE object key (`dsh: <expr>` up to the , or } that closes
  // it) — the multi-line twin of the engines/manifest key: a spread line
  // like `... { engines: { dsh: version.engines.dsh } }` carries the key
  // with a scalar value; the block patterns above only match dsh
  // followed by an object literal, so without this strip the span-aware
  // re-test flags the key's own value as marker copy.
  /\bdsh: [^,{}]+(?=[,}])/g]
// The 0.2.2 creation-recommendations schema keys its Zod object as
// `dsh: z.object({` — a protocol namespace key (wire contract, not user
// copy), same class as `dsh: {` but through the Zod builder call.
// internalLine is SPAN-AWARE (the api-remotes lesson, 2026-11-15): a
// minified single-line bundle can carry an exempt key (engines.dsh,
// dsh.bundle) AND user copy on the SAME physical line — an OR-ing whole-
// line exemption swallowed the file's marker copy whole. Instead of
// skipping the line, strip each matched key's own span and re-test the
// residue, exactly the shape-aware contract OBJECT_KEY_STRIP already
// implements. The env/header patterns match narrow tokens; their spans
// leave the rest of the line in play.
const internalLineSpans = l => INTERNAL_LINE_PATTERNS.map(([re]) => re)
const stripInternalSpans = l => INTERNAL_LINE_PATTERNS.reduce((acc, [re]) => acc.replace(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g'), ' '), l)
// Kept for callers that need the OR answer (none after this change; the
// sweep loop consults the span strip only).
const internalLine = l => INTERNAL_LINE_PATTERNS.some(([re]) => re.test(l))
const stripObjectKeys = l => OBJECT_KEY_STRIP.reduce((acc, re) => acc.replace(re, ' '), l)
const isLibJs = p => /\/lib\/[^/]+\.js$/.test(p)

const hits = []
let scanned = 0
for (const p of files) {
  if (internalFile(p) || !isLibJs(p)) continue
  let text
  try { text = read(p) } catch { continue } // binary/unreadable → not a text surface
  scanned++
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const t = line.trim()
    if (t.startsWith('*') || t.startsWith('//') || t.startsWith('/*') || t.startsWith('#')) continue
    // Re-test the key-stripped remainder: a line whose ONLY dsh tokens are
    // object keys stays clean; a line mixing keys with marker copy hits.
    // Internal-line spans strip the same way (engines.dsh, dsh.bundle, the
    // env/header token families) so a single-line minified file cannot
    // exempt its whole self by mentioning one manifest key.
    const residue = stripObjectKeys(stripInternalSpans(line))
    for (const m of MARKERS) {
      if (m.test(residue)) {
        hits.push(`${p}:${i + 1}: ${t.slice(0, 140)}`)
        break
      }
    }
  }
}

if (hits.length > 0) {
  // Group by file, at most 2 sample lines each, EVERY file listed: a
  // display cap on LINES must never hide a whole FILE — the point of
  // this fence is discovering surfaces the rule table never heard of,
  // and "…and N more" did exactly that on its first poison test.
  const byFile = new Map()
  for (const h of hits) {
    const file = h.slice(0, h.indexOf(':', h.lastIndexOf('/')))
    if (!byFile.has(file)) byFile.set(file, [])
    if (byFile.get(file).length < 2) byFile.get(file).push(h)
  }
  console.error(`brand backstop: ${hits.length} user-visible leak line(s) across ${byFile.size} file(s) in ${scanned} scanned lib/*.js files —`)
  for (const [file, lines] of byFile) {
    for (const l of lines) console.error(`  ${l}`)
    const total = hits.filter(h => h.startsWith(file + ':')).length
    if (total > lines.length) console.error(`  ${file}: … ${total - lines.length} more line(s) in this file`)
  }
  console.error('triage each: user-visible → new hard rule in builder/cli.mjs brandRules; internal → new allowlist entry HERE with a reason.')
  process.exit(1)
}
console.log(`brand backstop: clean — 0 user-visible leak lines across ${scanned} scanned lib/*.js files`)
process.exit(0)
