#!/usr/bin/env node
/**
 * aishell payload preinstaller (A1 Phase 4).
 *
 * Shipped in extraResources next to the payload manifest; called from the D5
 * seam inside the profile-init lock (applyRelease), before the Host starts.
 *
 * Stamp law (plan §2.2, non-negotiable):
 *   <profileDir>/.aishell-preinstall-stamp
 *     absent  → run preinstall, whatever else the profile contains;
 *     present → compare digest; differs → reinstall (update path);
 *               equals → skip the install (the patch-layer tamper guard
 *               still heals cordis.patch.yml on this path — 2026-11-18;
 *               byte-silent on a clean layer).
 * Never read package.json existence — official initProfile creates it inside
 * the same lock before this call, so existence proves nothing.
 *
 * Offline law (plan §2.2): the payload is fully self-contained. Every registry
 * range is pinned to a payload tgz by workspace overrides, and the
 * @deepseek-ai/* domain links into the packaged official tree so plugins and
 * the Host share one version. The bundled pnpm is 11.28.5 from base rc.2
 * (the "11.7" the original offline-law note cited was the alpha.1-era base;
 * 11.28.5's supply-chain policy check widened the resolution surface — see
 * the supportedArchitectures note in writeProfileWorkspace).
 *
 * Manifest layout law (market-proof product plugins, 2026-11-09): the pinned
 * payload rows are written to the profile manifest's `devDependencies`, not
 * `dependencies`. Dependency-enumerating surfaces must not see the product
 * set — the dshmarket community plugin's Installed tab reads only
 * `dependencies`, and a row there is what made its toggle/uninstall/update
 * routes able to disable or remove product plugins (live-verified on the
 * test VM). The loader reads neither field for bundle loading, so the layout
 * change is invisible to the Host. writeProfileManifest owns the write;
 * specDrift owns the check and migrates the 0.0.3-and-older layout on the
 * first launch.
 */

import { execFile } from 'node:child_process'
import { closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, dirname, basename } from 'node:path'

const STAMP_FILENAME = '.aishell-preinstall-stamp'

/** Profile-local lock: serializes concurrent preinstalls of one profile. */
const LOCK_FILENAME = '.aishell-preinstall-lock'

/**
 * Official profile template bundles (PROFILE_TEMPLATES in the base), keyed by
 * the profile name the guard targets. The CLI guard dispatches by subcommand
 * (`aishell acp` guards the acp profile; everything else guards web), so the
 * fresh-profile seed must write the template that matches the target — an acp
 * seed with the web bundles would boot a Host with no ACP server. Unknown
 * names keep the web template (the pre-acp behavior; the only guard targets
 * today are web, acp, and sdk).
 */
const PROFILE_TEMPLATE_BUNDLES = {
  acp: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-acp-app'],
  sdk: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-sdk-app'],
  web: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'],
}
const DEFAULT_TEMPLATE_BUNDLES = PROFILE_TEMPLATE_BUNDLES.web

/**
 * The bundle that carries the aishell aggregate patch — the profile's selection
 * of it is the product-intact signal. Shared by the stamp check (read path)
 * and writeProfileManifest's bundle-list construction (write path) so the two
 * cannot drift; the write path is the authority for which bundle is the
 * aggregate.
 */
const SELECTED_BUNDLE = '@huaweidevtools/aishell-dsh-base'

/** @returns {string} Payload directory; extraResources is stable in the packaged app. */
function payloadDir() {
  if (process.resourcesPath === undefined) {
    throw new Error('aishell preinstall: no resourcesPath — not running inside the packaged app')
  }
  return join(process.resourcesPath, 'aishell-payload')
}

/**
 * Entry from the D5 seam (default or named export), and from the CLI
 * launcher's guard (direct invocation with a profile directory — the same
 * module, never a second implementation: the desktop seam and the CLI
 * guard must run identical logic or the two forms drift apart).
 * A1 progress feedback (plan §2.2): every line goes to stdout — the official
 * startup surfaces main-process console output, so the first-launch install
 * is observable instead of a silent wait. The full loading-page progress UI
 * is deferred to the product track (asar renderer layer).
 * @param {{ profileDir: string, node?: string, pnpm?: string, log?: (line: string) => void }} options
 */
/**
 * Whether a profile directory is the ACP server profile. Single source for
 * every acp-aware behavior in this module (log sink, template seed guard,
 * model-route row writer) — previously three independent `basename`
 * derivations that could drift apart (external-review finding 2026-10-29).
 * @param {string} profileDir - the profile directory the guard targets.
 * @returns {boolean} true when the directory is the acp profile.
 */
function isAcpProfile(profileDir) {
  return basename(profileDir) === 'acp'
}

/**
 * Whether a profile owns its stdout for a wire protocol (JSON-RPC over
 * stdio). acp and sdk both do — the guard's progress lines go to stderr
 * for them, while the web/desktop surfaces observe stdout. Same-class
 * generalization as the sdk guard dispatch (external-review follow-up,
 * 2026-10-30): the sdk-app's stdout belongs to its JSON-RPC server
 * exactly like the acp server's.
 * @param {string} profileDir - the profile directory the guard targets.
 * @returns {boolean} true when the profile's stdout is protocol-only.
 */
function isStdioProtocolProfile(profileDir) {
  return basename(profileDir) === 'acp' || basename(profileDir) === 'sdk'
}

export async function preinstall(options) {
  const { profileDir } = options
  // ACP and SDK own stdout (the protocol's only transport is JSON-RPC
  // stdio), so the guard's progress lines go to stderr when guarding those
  // profiles; every other target keeps stdout (the web/desktop surfaces
  // observe it).
  // EPIPE-proofing (the menu-launch incident, 2026-11-16): a desktop-menu
  // launch hands the app a stdout pipe nobody reads; the first console.log
  // after the reader is gone rejects with EPIPE and — as an uncaught
  // exception in the Electron main process — kills the app with a JS Error
  // dialog (no window, "write EPIPE" at defaultLog). The launcher's
  // redirect paths never see this (their stdout is a file), which is why
  // ssh/terminal launches always worked and menu launches died
  // intermittently (a race between the preinstall write and whatever held
  // the pipe end). Writing through a guarded sink makes progress logging
  // fire-and-forget: a dead pipe drops the line instead of killing the app.
  const writeGuarded = (write) => (line) => {
    try {
      write(`${line}\n`)
    } catch {
      // EPIPE and friends: the log sink is best-effort by contract —
      // a dropped progress line never kills the app.
    }
  }
  const defaultLog = isStdioProtocolProfile(profileDir)
    ? writeGuarded((line) => console.error(line))
    : writeGuarded((line) => console.log(line))
  const { log = defaultLog } = options
  const dir = payloadDir()
  const manifestPath = join(dir, 'aishell-payload-manifest.json')
  if (!existsSync(manifestPath)) throw new Error('aishell preinstall: payload manifest missing')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const digest = manifest.digest

  // The install path writes the profile; the skip path only reads. The lock
  // serializes concurrent first-runs (two terminals racing `aishell web`,
  // or the CLI guard overlapping a desktop-seam run on the same profile):
  // taken around the whole decision+install so exactly one writer at a time
  // reads the stamp and reinstalls. Desktop vs CLI never overlap in
  // practice (different profile dirs), but the lock makes that a fact
  // rather than an assumption. The D5 seam already holds the official
  // profile-init lock when it calls withLock'd preinstall — reentrancy is
  // handled by release() being idempotent (unlink of an already-removed
  // path is tolerated).
  return await withProfileLock(profileDir, log, async () => {
    await preinstallLocked(options, dir, manifest, digest, log)
  })
}

/** Lock-protected core; assumes the profile lock is held. */
async function preinstallLocked(options, dir, manifest, digest, log) {
  const { profileDir } = options

  // Market writer input (2026-11-23, the v2 field defect): structural
  // recovery detection, computed at entry BEFORE any writer runs. Official
  // crash recovery ("disable third-party plugins and restart") rewrites
  // dsh.profile.bundles to the web template AND renames the patch layer
  // away, while the stamp digest can ALSO change on the same relaunch
  // (recovery + update) — so the skip path's stamp-matching branch alone
  // misses the shape. "The profile exists but no longer selects the
  // product aggregate" is the structural fact every recovery variant
  // shares (and a manual aggregate removal the product-integrity guard
  // treats as reinstall-worthy anyway). A missing/corrupt manifest counts
  // as NOT recovered: the fresh-profile seed below owns that shape.
  const initialProfile = safeJson(join(profileDir, 'package.json'))
  const recovered = initialProfile !== undefined
    && !(Array.isArray(initialProfile?.dsh?.profile?.bundles)
      && initialProfile.dsh.profile.bundles.includes(SELECTED_BUNDLE))

  const stampPath = join(profileDir, STAMP_FILENAME)
  if (existsSync(stampPath)) {
    const stamp = safeJson(stampPath)
    if (stamp !== undefined && stamp.digest === digest) {
      // Stamp law (plan §2.2 / R3): a matching digest alone no longer proves the
      // product is intact. Official crash recovery ("disable third-party
      // plugins and restart") rewrites dsh.profile.bundles to the web template,
      // deselecting our set while the stamp keeps its digest — the skip below
      // would then lock in a silent vanilla regression. With Host-side writes
      // locked (D6), a deselected bundle can only be the recovery path's
      // doing, so selection is the one trace worth verifying. Reads only the
      // profile package.json — no Loader, no Host, safe inside the lock the D5
      // seam already holds; a missing or corrupt manifest counts as not
      // selected (the install path handles absent manifests).
      const profile = safeJson(join(profileDir, 'package.json')) ?? {}
      const selected = profile?.dsh?.profile?.bundles ?? []
      if (selected.includes(SELECTED_BUNDLE)) {
        // Health check (plan §2.2 "一致性是健康量而非状态量"): the dependency
        // specs must still be the payload's file: declarations. A manual
        // `dsh plugin add @huaweidevtools/…` rewrites them to registry ranges;
        // the distribution pulls them back to the verified combination on the
        // next launch (版本归发行通道). The rows live in the manifest's
        // `devDependencies` (market-proof layout, 2026-11-09 — see
        // writeProfileManifest); a row found back in `dependencies` is the
        // 0.0.3-and-older layout and drifts too, so the first launch on this
        // build migrates the manifest. Same read envelope as the selection
        // check: package.json only, no lock needed beyond the one held.
        const drifted = specDrift(profile, manifest)
        // Official-tree version consistency (found live on the VMware host,
        // 0.0.2 -> 0.0.3): the digest covers the payload tgz only, and a
        // base bump with an unchanged payload (exactly what a dist-version
        // bump is) skips here - while the profile's @deepseek-ai/* rows
        // still symlink into .aishell/.official-tree/<OLD base>/ and the
        // Host boot deadlocks on the stale systemPrompt. The digest cannot
        // see the base; the links can. Any @deepseek-ai row whose target
        // is not the tree this app materialized counts as drift and forces
        // the reinstall path, whose @deepseek-ai wipe (8f09bd03) relinks
        // everything to the current tree.
        const rowsDir = join(profileDir, 'node_modules', '@deepseek-ai')
        const rows = existsSync(rowsDir) ? readdirSync(rowsDir) : []
        const asarDshVersion = JSON.parse(readFileSync(join(process.resourcesPath, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'), 'utf8')).version
        // lstat, not unconditional readlink (mac-arm64 field crash, 2026-11-13):
        // a user's local plugin (an @local/* install) can materialize REAL
        // directories inside this scope — a shared vendored package placed as a
        // plain directory, not a symlink. readlink on a real directory throws
        // EINVAL and killed the whole boot behind the error dialog. A real
        // directory carries no link target, so it has no stale-tree semantics:
        // the check's question ("does this row's link point into the current
        // official tree?") does not apply to it. Skip non-link rows — Node
        // resolves plain node_modules rows natively, which is how the user's
        // plugin was working before this launch.
        const staleRows = rows.filter(name => {
          const rowPath = join(rowsDir, name)
          if (!lstatSync(rowPath).isSymbolicLink()) return false
          return !readlinkSync(rowPath).includes(join('.official-tree', asarDshVersion))
        })
        if (drifted.length === 0 && staleRows.length === 0) {
          // Patch-layer tamper guard (2026-11-18): the skip path is the
          // every-launch path, and it never read cordis.patch.yml — a
          // user-authored `- id: aishell-llm / disabled: true` row sat
          // here through every launch and every reinstall (the row
          // surgery only rewrites the compliance ids), silently disabling
          // the model gateway adapter; deleting the two telemetry rows
          // re-enabled official telemetry the distribution turned off.
          // Both writers are idempotent and byte-silent on a clean layer
          // (fast-path guards inside them), so a healthy launch still
          // prints exactly the one skipping line below. Fail-open by
          // design: both heal tampering, neither may ever block a launch
          // (the layer surgery is line-regex, never a YAML parse; an
          // unwritable layer is logged, not thrown).
          try {
            writeCompliancePatch(profileDir)
            defendProductRows(profileDir, log)
            ensureMarketDefault(profileDir, log, { recovered })
          } catch (error) {
            log(`aishell preinstall: patch-layer heal failed (launch continues) — ${String(error.message).split('\n')[0]}`)
          }
          log(`aishell preinstall: stamp matches (${digest.slice(0, 12)}…), set intact, skipping`)
          return
        }
        if (staleRows.length > 0) {
          log(`aishell preinstall: ${staleRows.length} @deepseek-ai row(s) link a previous official tree - reinstalling (base moved)`)
        } else {
          log(`aishell preinstall: spec drift on ${drifted.join(', ')} - reinstalling (health check)`)
        }
      } else {
        log(`aishell preinstall: stamp matches (${digest.slice(0, 12)}…) but bundle deselected (recovery path?) — reinstalling`)
      }
    } else if (stamp !== undefined) {
      log(`aishell preinstall: digest changed (${stamp.digest.slice(0, 12)}… → ${digest.slice(0, 12)}…), reinstalling`)
    }
  }

  // Fresh-profile template seeding (CLI guard path): the desktop seam runs
  // after the official createPluginProfile, which writes the official
  // template's bundle list; the CLI guard path may run on a profile the
  // official initProfile has not created yet, and a manifest without the
  // official bundles would boot a Host with no app at all. Seed the official
  // template that matches the GUARDED profile (acp → acp-app, web → web-app)
  // before the overlay below — official initProfile is then a no-op
  // (package.json exists).
  const profileName = basename(profileDir)
  const templateBundles = PROFILE_TEMPLATE_BUNDLES[profileName] ?? DEFAULT_TEMPLATE_BUNDLES
  if (!existsSync(join(profileDir, 'package.json'))) {
    mkdirSync(profileDir, { recursive: true })
    writeFileSync(join(profileDir, 'package.json'), `${JSON.stringify({
      name: `dsh-profile-${profileName}`,
      private: true,
      dependencies: {},
      dsh: { profile: { bundles: [...templateBundles] } },
    }, undefined, 2)}\n`)
    log(`aishell preinstall: seeded fresh ${profileName} profile template (${templateBundles.join(', ')})`)
  }

  // Profile manifest: official web bundles stay (they are the official profile's
  // own template), plus plugin file: deps and @deepseek-ai/* peers. The payload
  // tgz are linked into the profile so the relative file: specs resolve.
  const profilePayloadDir = join(profileDir, 'aishell-payload')
  rmSync(profilePayloadDir, { recursive: true, force: true })
  mkdirSync(profilePayloadDir, { recursive: true })

  // Same-version repin hygiene (found on the alpha.9 re-release): the payload's
  // tgz can change content while the version string does not (a hotfix inside
  // 0.0.2). pnpm keys a file: tarball's store entry by name+version+path — all
  // three unchanged — so `pnpm install --offline` happily reuses the OLD store
  // objects and the reinstalled profile carries the previous release's code,
  // digest and stamps notwithstanding. The lockfile is equally stale-proofed:
  // it records the old integrity hash, and --offline resolves it against the
  // store rather than re-hashing the tgz. Removing both the plugin rows in
  // node_modules AND the lockfile before the install forces a full re-resolve
  // from the linked tgz — the only state that turns a same-version repin into
  // the bytes this payload actually ships. Scoped narrow (only our two scopes,
  // only inside this profile): the official web bundles' rows and the shared
  // pnpm store stay untouched, so a repin never re-downloads or re-links
  // anything official.
  // Base-upgrade widening (alpha.30→.31, found live on a VMware host): the
  // @deepseek-ai/* rows are profile symlinks into .aishell/.official-tree/
  // <base-version>/, and a base bump materializes a NEW version directory —
  // pnpm's offline install sees the existing links "satisfy" the same '*'
  // specs and skips re-linking them, leaving the profile half-old
  // (dsh-system-prompt -> old tree) and half-new (dsh-fs -> new tree). The
  // stale dsh-system-prompt then fails to provide systemPrompt and the whole
  // Host boot deadlocks on 18 waiting plugins. Removing the @deepseek-ai
  // scope's rows too forces the re-link against the freshly materialized
  // tree; the copy cost is trivial (symlinks) and the pnpm store is untouched.
  for (const scope of [...AISHELL_SCOPES, '@deepseek-ai/']) {
    // rmTree, not rmSync: the @deepseek-ai rows are junctions into the
    // official tree (and mixed real/junction rows are the alpha-legacy norm);
    // a recursive rmSync over them half-removes on Electron's Node — see
    // rmTree's doc comment (the 0.0.1 field deadlock).
    rmTree(join(profileDir, 'node_modules', scope))
  }
  // The module-dir state (found live on the 0.0.2→0.0.3 field upgrade): a
  // profile that ever carried a registry dependency (a market-plugin install
  // by pnpm add) keeps pnpm's internal lock at node_modules/.pnpm/lock.yaml,
  // and pnpm add resolves a registry package's optionalDependencies for EVERY
  // platform — so that internal lock carries rows like
  // @napi-rs/keyring-darwin-arm64 that this build's payload never ships. The
  // supply-chain verification reads that internal lock even when the profile
  // lockfile is gone (deleted above), and offline it dies
  // ERR_PNPM_NO_OFFLINE_META on the first registry row — the app dead-ends
  // on an upgrade whose real lockfile no longer mentions the package.
  // Remove the whole .pnpm state directory on the reinstall path: it is
  // pnpm's private cache of THIS profile's node_modules shape, rebuilt from
  // the fresh offline resolution, exactly like the lockfile above.
  rmTree(join(profileDir, 'node_modules', '.pnpm'))
  // The profile lockfile: delete it so the offline install re-resolves the
  // plugin file: specs against the NEW tgz (its integrity hashes are from the
  // previous repin). The official template bundles are re-resolved identically
  // from the asar tree, so a lost lockfile costs one resolution pass, not a
  // different tree.
  rmSync(join(profileDir, 'pnpm-lock.yaml'), { force: true })
  // Third-party dependency rows (found live on a 0.0.2→0.0.3 field upgrade):
  // a profile the user installed market plugins into carries exact registry
  // rows the product payload does not ship. An offline install cannot resolve
  // or even verify a registry row — pnpm's supply-chain check reads the
  // metadata mirror for every registry row in the lockfile, fresh resolution
  // reads it too — so their presence in the manifest killed the whole
  // reinstall behind a bare 'Command failed' with empty stderr (pnpm 11
  // writes its fatal text to stdout, where the progress filter dropped it).
  // Quarantine: read the rows BEFORE the manifest rewrite below, exclude
  // them from the offline install, then restore them and re-install online
  // (best-effort, bounded — see the post-install block).
  // Third-party rows read BEFORE the manifest rewrite: the offline install
  // cannot carry registry rows (see the quarantine comment at the install
  // below), so they are read here, excluded from the install manifest, and
  // restored after the product install succeeds. See readForeignRows.
  const foreignRows = readForeignRows(profileDir)
  for (const entry of [...manifest.plugins, ...manifest.closure]) {
    const target = join(dir, entry.file)
    const linkPath = join(profilePayloadDir, entry.file)
    // On Windows, symlinks require elevated privileges (SeCreateSymbolicLinkPrivilege).
    // The Electron main process runs at user level, so symlinkSync would throw EPERM.
    // Copy the tgz files instead — they are small package archives, and the profile
    // is a fresh directory created seconds ago so there is no stale state to worry about.
    // On macOS/Linux, symlinks work at user level and are preferred (zero-copy).
    if (process.platform === 'win32') {
      mkdirSync(dirname(linkPath), { recursive: true })
      copyFileSync(target, linkPath)
    } else {
      symlinkSync(target, linkPath)
    }
  }
  const pluginDeps = {}
  for (const entry of manifest.plugins) {
    pluginDeps[entry.name] = payloadSpec(entry.file)
  }
  const peers = {}
  for (const p of manifest.peers) {
    if (p.source === 'official-tree') peers[p.name] = '*'
  }
  // excludeForeign=true drops the third-party rows from the manifest for the
  // offline install; the restore below adds them back.
  writeProfileManifest(profileDir, pluginDeps, peers, manifest, { excludeForeign: Object.keys(foreignRows).length > 0 })
  const officialTree = materializeOfficialTree(homeOf(profileDir), manifest.peers, log)
  writeProfileWorkspace(profileDir, manifest, officialTree)
  writeCompliancePatch(profileDir)

  // Bundled pnpm + node from the packaged runtime (the same ones main.ts
  // resolves for the Host). The runtime layout follows the base: alpha.1-era
  // bases shipped runtime/pnpm/bin/pnpm.mjs; the rc.2 base (prepare-dsh.ts)
  // moved it under runtime/primary-runtime/dependencies/pnpm/bin/. Probe the
  // new layout first and fall back to the old one, so one payload serves
  // either base generation.
  // On Windows, runtime/bin/ contains node.cmd (a wrapper that execs the
  // Electron binary with ELECTRON_RUN_AS_NODE=1), not node.exe. execFile
  // cannot spawn .cmd files, so use process.execPath directly — the run()
  // helper sets ELECTRON_RUN_AS_NODE=1, which turns the Electron binary
  // into a plain Node process (no app window, no second instance).
  const pnpmCandidates = [
    join(process.resourcesPath, 'runtime', 'primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.mjs'),
    join(process.resourcesPath, 'runtime', 'pnpm', 'bin', 'pnpm.mjs'),
  ]
  const pnpm = options.pnpm ?? pnpmCandidates.find(candidate => existsSync(candidate)) ?? pnpmCandidates[0]
  const node = options.node ?? process.execPath
  // Third-party quarantine (the 0.0.2→0.0.3 field-upgrade fix). The offline
  // install below runs with a manifest that excludes every third-party row:
  // registry specs cannot resolve or verify without the network (pnpm's
  // supply-chain check reads the metadata mirror for every registry row), so
  // their presence would kill the reinstall and the whole app with it. The
  // product set is all file: specs — fully offline-resolvable — so the
  // quarantine install succeeds where the full manifest died. foreignRows was
  // read from the profile BEFORE this point (readForeignRows), because
  // writeProfileManifest has already rewritten the manifest by then.
  log(`aishell preinstall: pnpm --offline into ${profileDir}`)
  await run(node, [pnpm, 'install', '--offline', '--ignore-scripts', '--dir', profileDir], log)
  linkManifestPeers(profileDir, manifest, officialTree)
  // After install: the profile's external packages exist, so the tree's own
  // imports can now bridge to them (before the install they were absent and
  // the bridge would no-op).
  bridgeTreeExternalDeps(profileDir, officialTree, manifest)
  // Patch-layer tamper guard (2026-11-18), install leg: the bundle is on
  // disk now, so the product-row id set is readable — the defense runs
  // AFTER the install (not beside writeCompliancePatch above, which runs
  // before pnpm has materialized node_modules and would always see an empty
  // id set). Expected no-op: the layer was just written clean by
  // writeCompliancePatch. The call exists for the same-launch window
  // between the compliance write and the Host boot, and for the odd case
  // of a preexisting layer the fresh install inherited rows from.
  defendProductRows(profileDir, log)
  // Market default (2026-11-23), install leg: runs after the last other
  // writer of both files (writeProfileManifest wrote the manifest above;
  // writeCompliancePatch/defendProductRows wrote the layer above), so this
  // writer's own disk reads see the final state — the chain law. A fresh
  // install is the never-touched shape (legacy, no marker): the bundle is
  // selected and the row appended here, not inside writeProfileManifest,
  // keeping this feature's writes isolated and idempotent through the same
  // helper the skip path uses. The recovered flag threads the entry-time
  // structural fact through (a reinstall heals a recovery-deselected
  // profile the same launch — State D shapes the marker, not the row).
  ensureMarketDefault(profileDir, log, { recovered })

  // Quarantine release: the product set is installed and the stamp is about
  // to bless this state, so put the user's third-party rows back into the
  // manifest and give them one bounded ONLINE install. The upgrade itself
  // usually just came over the network — the machine is online — so the
  // common case restores the user's plugins fully within the same launch. A
  // genuinely offline machine fails this install harmlessly (it resolves
  // nothing; the manifest keeps the rows, the plugin market still lists
  // them, and any later online operation — a market add/update or the next
  // preinstall pass — resolves them) and the app is no worse than a profile
  // without those plugins. Best-effort by design: a failure here must never
  // block the boot the quarantine just saved.
  // The 45s bound sits below the profile lock's 60s stale-takeover limit
  // (withProfileLock): a concurrent guard must never take the lock over from
  // a live holder still inside its restore window.
  if (Object.keys(foreignRows).length > 0) {
    try {
      restoreForeignRows(profileDir, foreignRows)
      log(`aishell preinstall: restoring ${Object.keys(foreignRows).length} third-party row(s) — one online install, bounded`)
      await run(node, [pnpm, 'install', '--ignore-scripts', '--no-frozen-lockfile', '--dir', profileDir], log, { timeoutMs: 45_000, quiet: true })
      log('aishell preinstall: third-party rows restored')
    } catch (error) {
      log(`aishell preinstall: third-party rows left in the manifest but not installed offline (offline machine?) — they resolve on the next online operation: ${error.message.split('\n')[0]}`)
    }
  }

  writeStamp(stampPath, digest)
  log(`aishell preinstall: installed ${manifest.plugins.length} plugins (${digest.slice(0, 12)}…)`)
}

/**
 * Materialize the @deepseek-ai/* peers from the packaged official tree into
 * ~/.aishell/.official-tree/<version>/ so pnpm can link real directories.
 *
 * The full official tree lives inside app.asar (the Host's install anchor).
 * This Electron process reads asar fine, but symlinks pointing INTO an asar
 * do not resolve for the pnpm child (ENOTDIR when the path crosses the
 * archive file), so the peer packages are copied out once per base version
 * and linked from there. The Host itself keeps resolving through its own
 * install-anchor BFS — the copies only serve pnpm's offline resolution.
 *
 * @param {string} home - aishell home (~/.aishell).
 * @param {ReadonlyArray<{name: string, source: string}>} peers - manifest peers.
 * @param {(line: string) => void} log - preinstall logger (sweep lines).
 * @returns {string} Directory whose children are the copied packages.
 */
export function materializeOfficialTree(home, peers, log) {
  if (process.resourcesPath === undefined) {
    throw new Error('aishell preinstall: no resourcesPath — not running inside the packaged app')
  }
  const asarTree = join(process.resourcesPath, 'app.asar', 'dsh', 'node_modules')
  const version = JSON.parse(readFileSync(join(process.resourcesPath, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'), 'utf8')).version
  // Layout: .official-tree/<version>/node_modules/<scope>/<pkg> — a proper
  // node_modules root, because Node resolves a symlinked package's own imports
  // relative to its real path: the tree's internal @deepseek-ai/* siblings
  // must be discoverable by walking up from the package, exactly like the
  // asar tree they were copied from.
  const out = join(home, '.official-tree', version, 'node_modules')
  // Materialize the peers AND their full dependency closure: a profile copy
  // of dsh-mcp-client resolves its own imports (schemastery, ...) inside this
  // tree — copying only the six peer packages left every transitive dep
  // unresolvable and the plugins that import them failed to activate
  // ("aishell-ops-deploy: failed to import", found on a real desktop).
  // Closure walk: read each asar-side package.json's dependencies AND
  // peerDependencies, recurse to a fixed point.
  // The walk resolves each dependency to a LOCATION, not just a name: the
  // asar tree is npm-style nested in places (dsh-host-webserver ships its own
  // node_modules/negotiator@1.1.0 while the root carries negotiator@0.6.4 for
  // compression — different versions at different depths, the normal npm
  // layout). A name-only walk that assumed every package sits flat at the
  // root resolved webserver's negotiator to the ROOT 0.6.4 copy, whose
  // manifest has no content-type dependency — so content-type never entered
  // the closure, while the copied webserver still resolved the nested 1.1.0
  // at runtime and its `require('content-type')` died ("Cannot find module",
  // live-reproduced 2026-11-12). Resolution order mirrors Node's own
  // algorithm (nearest node_modules first, then up the ancestor chain, then
  // the root) so every child lands exactly where the asar-side consumer of
  // it resolves it.
  // wanted holds asar-relative package paths (flat names for root packages,
  // <parent>/node_modules/<name> for nested ones); one entry per LOCATION —
  // the same package name legitimately materializes twice when two consumers
  // resolve it at different depths.
  const wanted = new Set()
  const queue = peers.filter(p => p.source === 'official-tree' || p.source === 'plugin-declared-peer').map(p => p.name)
  // The peer list comes from the payload manifest, which the closure generator
  // seeds from plugin tgz peerDependencies. Anything a plugin imports from the
  // @deepseek-ai domain at runtime but failed to declare anywhere (the
  // dsh-client-connection case: declared as a devDependency, invisible to
  // dependencies and peers alike) would be missing here AND from the profile,
  // and its loader entry dies with "failed to import". The defense: walk BOTH
  // dependencies and peerDependencies of every asar-side package, so any
  // official-tree package the peers reach through either edge materializes.
  // NO scope filter: a materialized package resolves its own imports relative
  // to its real path in THIS tree, so every transitive dep must materialize
  // too, whatever its scope. The 2026-11-02 filter to vendored scopes
  // (@deepseek-ai/, @earendil-works/, @koromix/) left dsh-settings without
  // 'yaml' and cordis without '@standard-schema/spec'; the boot loader then
  // resolved dsh-settings through the profile link, the import failed, the
  // settings namespace died, and every desktop launch crashed with
  // "desktop welcome: Web RPC failed" (0.0.1 field incident, mac-x64). The
  // honest closure of a peer set that includes dsh-base is the whole official
  // tree (~400MB on disk) — a one-time copy per base version, skipped by the
  // complete check below and swept when no profile links the version any
  // more. Windows and Linux run this same code path: the fix is additive
  // materialization, not a behavior change for complete trees.
  /**
   * Asar-relative locations a package at `from` resolves a dependency named
   * `child` through, in Node's own order: the consumer's own nested
   * node_modules first, then each ancestor's, then the tree root. The walk
   * picks the first that exists in the asar.
   * @param {string} from - asar-relative path of the consuming package.
   * @param {string} child - dependency package name.
   * @returns {string[]} candidate asar-relative package locations.
   */
  const candidateLocations = (from, child) => {
    const candidates = []
    // Node walks every ancestor directory of `from` and probes its
    // node_modules; `from` itself is the first ancestor. A scope dir
    // (@deepseek-ai) is a plain directory level, so it participates like any
    // other — probing @deepseek-ai/node_modules is exactly what Node does
    // from inside a scoped package.
    let ancestor = from
    while (true) {
      candidates.push(join(ancestor, 'node_modules', child))
      const parent = dirname(ancestor)
      if (parent === ancestor) break // reached the tree root
      ancestor = parent
    }
    candidates.push(child) // the tree root's flat copy
    return candidates
  }
  while (queue.length > 0) {
    const from = queue.pop()
    if (wanted.has(from)) continue
    if (!existsSync(join(asarTree, from, 'package.json'))) continue
    wanted.add(from)
    const manifest = safeJson(join(asarTree, from, 'package.json')) ?? {}
    const children = [...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.peerDependencies ?? {})]
    for (const child of children) {
      for (const candidate of candidateLocations(from, child)) {
        if (existsSync(join(asarTree, candidate, 'package.json'))) {
          if (!wanted.has(candidate)) queue.push(candidate)
          break
        }
      }
    }
  }
  let complete = false
  try {
    complete = [...wanted].every(from => existsSync(join(out, from, 'package.json')))
  } catch { complete = false }
  if (!complete) {
    // rmTree, not rmSync: a prior half-removal leaves broken junctions in
    // this tree; rmSync skips them silently on Electron's Node and the
    // mkdirSync/copyTree below then dies ENOENT through the dead reparse
    // point — the permanent every-launch deadlock (0.0.1 field incident).
    rmTree(out)
    mkdirSync(out, { recursive: true })
    for (const from of wanted) {
      const source = join(asarTree, from)
      const to = join(out, from)
      mkdirSync(dirnameOf(to), { recursive: true })
      // Nested locations copy to their NESTED output path (the tree shape is
      // preserved): flattening a nested copy to the output root would
      // overwrite the root copy of the same name (both versions are live —
      // each consumer resolves its own), and the output tree's Node
      // resolution from the nested package walks up to the root exactly like
      // the asar tree it was copied from. Root names keep their flat output
      // path, byte-identical to the pre-fix behavior.
      // fs.cpSync cannot recurse from inside an asar (its directory walk
      // crosses the archive boundary); a manual walk reads and writes file
      // by file, which the Electron fs layer handles fine.
      copyTree(source, to)
    }
  }
  sweepStaleOfficialTrees(home, version, log)
  return out
}

/**
 * Remove `.official-tree/<version>` directories no profile still links to.
 *
 * A materialization for base v2 leaves v1's tree on disk forever; the
 * 2026-11-02 VM still carried 0.2.1-alpha.1 beside rc.2. A stale tree is
 * the reservoir for link-staleness incidents (the .30→.31 upgrade deadlock
 * family: a profile link pointing into an old tree while the host runs the
 * new base — half-old-half-new service set, startup starvation). Sweep
 * AFTER materialization, keeping the just-written version and every version
 * any profile's node_modules/@deepseek-ai link still targets. Deleting is
 * safe-by-construction: only unreferenced directories go, and a racing
 * older-binary relink would re-materialize its own tree on next preinstall.
 * @param {string} home - aishell home (~/.aishell).
 * @param {string} keepVersion - the version this materialization just wrote.
 * @param {(line: string) => void} log - preinstall logger (profile-owned sink).
 */
function sweepStaleOfficialTrees(home, keepVersion, log) {
  const root = join(home, '.official-tree')
  if (!existsSync(root)) return
  const referenced = new Set([keepVersion])
  const profilesDir = join(home, 'profiles')
  if (existsSync(profilesDir)) {
    for (const profile of readdirSync(profilesDir)) {
      const scoped = join(profilesDir, profile, 'node_modules', '@deepseek-ai')
      if (!existsSync(scoped)) continue
      for (const entry of readdirSync(scoped)) {
        const link = join(scoped, entry)
        try {
          if (!existsSync(link)) continue // broken link: targets nothing keepable
          const real = realpathSync(link)
          // shape: <root>/<version>/node_modules/@deepseek-ai/<pkg>
          const marker = `${root}/`
          if (real.startsWith(marker)) {
            referenced.add(real.slice(marker.length).split('/')[0])
          }
        } catch { /* unreadable link: never a reason to skip the sweep */ }
      }
    }
  }
  for (const entry of readdirSync(root)) {
    if (!referenced.has(entry)) {
      // rmTree: a stale tree carries the alpha-era bridges into the profile
      // (junctions, some broken once the profile dropped their rows) —
      // rmSync half-removes those on Electron's Node and leaves the corpse.
      rmTree(join(root, entry))
      log(`aishell preinstall: swept stale official-tree ${entry} (unreferenced by any profile)`)
    }
  }
}

/**
 * Recursive directory removal that never traverses a reparse point.
 *
 * fs.rmSync(recursive) under Electron's Node (24.21, Electron 44.7) silently
 * SKIPS a broken junction on Windows: the call resolves OK, the junction
 * survives, and the parent directory stays because it is no longer empty
 * (probed live: `rm=OK` then `after=["link"]`). Node's own 24.20 removes the
 * same shape clean, so the divergence hides from system-node testing. A
 * half-removed official-tree was the 0.0.1 field deadlock (2026-11-03): the
 * surviving bridge pointed at a deleted profile row, the next preinstall's
 * mkdirSync crossed the broken reparse point and died ENOENT, and every
 * launch looped on that — plus the deletion of a junction forest that points
 * back at the deletion root surfaced as Win32 448 (untrusted mount point).
 *
 * The walk is lstat-first: entries that are links are unlinked directly
 * (unlinkSync on a junction removes the reparse point itself), real
 * directories recurse, real files unlink. Broken links cost one unlink.
 * @param {string} path - directory (or file/link) to remove, idempotent.
 */
function rmTree(path) {
  let stat
  try {
    stat = lstatSync(path)
  } catch {
    return // absent: force:true semantics
  }
  if (!stat.isDirectory()) {
    unlinkSync(path)
    return
  }
  for (const entry of readdirSync(path)) {
    rmTree(join(path, entry))
  }
  rmdirSync(path)
}

/** Recursive copy that works from asar sources: readdir + copyFileSync. */
function copyTree(from, to) {
  mkdirSync(to, { recursive: true })
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    if (entry.isDirectory()) copyTree(join(from, entry.name), join(to, entry.name))
    else copyFileSync(join(from, entry.name), join(to, entry.name))
  }
}

function dirnameOf(p) { return dirname(p) }

/**
 * Link a directory into node_modules without requiring elevated privileges.
 *
 * Windows directory symlinks need SeCreateSymbolicLinkPrivilege (Developer
 * Mode or admin); the Electron main process runs at user level, so a plain
 * symlinkSync(..., 'dir') throws EPERM. A junction (reparse point) needs no
 * privilege and Node treats it as a symlink for resolution — realpathSync
 * follows it to the tree root, so a linked peer's own @deepseek-ai/* siblings
 * stay discoverable by walking up from its real path, exactly like the
 * materialized-tree layout requires. pnpm itself links node_modules this way
 * on Windows. macOS/Linux keep the plain dir symlink.
 */
function linkDir(target, link) {
  symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir')
}

/**
 * Compliance (plan §2.3, re-scoped 2026-11-04): keep the PRODUCT telemetry
 * rows off (the web-app bundle's `desktop-product-telemetry` and
 * `product-analytics` rows — their own `disabled` expressions key off the
 * profile name, so the profile's user patch layer carries the row-level
 * disables) and the account-entry closure rows off (see DISABLE_IDS_ACCOUNT
 * below). Session feedback (`session-telemetry-otel`, the Like/Dislike pair
 * and `/feedback`) is now ON by product decision: the row's config comes
 * from the base plugin's aggregate (FEEDBACK_ONLY mode, OTLP export to the
 * AI Shell collector), and the official feedback dialog discloses what a
 * submission carries before the user submits. D4 — the master switch that
 * force-disabled it before any Host spawn — was retired from the D-set the
 * same day (see MANIFEST's RETIRED row).
 *
 * Migration (upgrade path): installs from the pre-2026-11-04 builds carry
 * `- id: session-telemetry-otel` / `disabled: true` in this layer, written
 * by the old compliance surgery — a fresh preinstall that merely stopped
 * writing it would leave every upgraded machine with feedback still off.
 * The row is distribution-owned (the acp-row law): any existing block —
 * ours, drifted, or user-authored — is DELETED, letting the bundle default
 * apply. Rows a future official base no longer carries are ignored by the
 * loader (id-targeted).
 *
 * Every-launch reach (2026-11-18 patch-layer tamper guard): the skip path
 * runs this writer on every launch as well, healing the reverse attack —
 * deleting the two telemetry rows from the layer re-enables official
 * product telemetry the distribution deliberately turned off
 * (live-reproduced: both rows booted `enabled: true` with the telemetry
 * fiber active, verdict via the Host's pluginManager/listPlugins API).
 * The write is guarded accordingly — a layer already carrying the
 * post-surgery bytes costs zero writes (the fast-path note at the write).
 * @param {string} profileDir - Desktop plugin profile directory.
 */
export function writeCompliancePatch(profileDir) {
  const patchPath = join(profileDir, 'cordis.patch.yml')
  // Disable exactly the two product-telemetry rows; preserve every other
  // line of the file byte-for-byte. The official saveSelection writes user
  // choices (agent-default-model's provider/model config, and any other row
  // with content) into this same layer — a parse-and-rebuild that only
  // understood id/disabled rows erased those on every preinstall re-run,
  // resetting the user's saved model selection back to the bundle default.
  // Line-level surgery keeps that from ever happening.
  const DISABLE_IDS = new Set(['desktop-product-telemetry', 'product-analytics'])
  // Account-entry closure (2026-11-04, product decision in the brand-sweep
  // 3 inventory): the official account flow (Settings → account page →
  // DeepSeek web sign-in → official-API models) ships mounted but serves
  // no route this distribution offers — the aishell gateway is the model
  // path. Closing the ENTRY, not the plumbing: the rows below are the
  // user-facing surfaces (account settings page, its API controller,
  // the sign-in platform binding). ui-account-notifications (new in the
  // 0.2.2-rc.3 base) is the account page's notification satellite: its
  // client half waits on the accountUi service ui-settings-account
  // provides, so with the entry closed it stays PENDING forever and the
  // built-in plugin page reports "waiting for activation" — dead code,
  // disabled with the rest.
  // ui-settings-session-log (2026-11-29, same closure's missed companion,
  // found by an end user in the 0.0.8 settings page): the general-settings
  // row "Upload Session Log when using the official model API / help
  // improve DeepSeek models and products" (8 locales). Its upload fires
  // ONLY on official-model-API requests — with the account entry closed
  // the function is dead, but the consent row still renders. The row goes
  // with the closure. session-log-deepseek (the executor) is disabled TOO
  // (product decision 2026-11-29: the built-in plugin list must carry no
  // DeepSeek-named entry either): verified before flipping — every other
  // reference to it in the tree is a typert schema TYPE-declaration string
  // and the session-format migrators' defensive branches (event absent →
  // no-op), so the row's absence breaks nothing at runtime.
  // deepseek-llm-api-extensions (2026-11-30, closes the last official-route
  // row the plugin list still shows): the request-extension registry for
  // the official adapter. Its only consumer path was the official
  // adapter — the aggregate layer already disables llm-deepseek and
  // llm-deepseek-account, and a full-tree search finds ZERO importers of
  // the package (the llm main chain and the aishell route never touch it;
  // the official adapter reaches it by service injection, not import, and
  // that adapter no longer mounts). The old "plumbing, keep" precedent
  // predates the aggregate disabling the adapters themselves — with the
  // consumers gone the row is a dead entry in the built-in plugin list,
  // and the precedent's premise no longer holds. Disabling is
  // side-effect-free: the registry service simply never registers, and
  // nothing injects it.
  // plugin-package-inventory-deepseek (2026-11-30, product decision): the
  // plugin-list report to DeepSeek — it registers the user's installed
  // plugin inventory into deepseekLlmApiExtensions, which the official API
  // request carries as the dsh_plugin_packages field (tells DeepSeek's
  // servers what the user has installed). Same privacy class as the
  // session-log upload; and with the registry disabled above it injects a
  // service that never exists, so it sits PENDING forever in the built-in
  // plugin list. Disabled with the closure and hidden (see the
  // AISHELL_HIDDEN mirror in builder/brand/asar-brand-swap.mjs — keep both
  // lists in sync).
  const DISABLE_IDS_ACCOUNT = new Set(['ui-settings-account', 'account-controller', 'deepseek-account', 'ui-account-notifications', 'ui-settings-session-log', 'session-log-deepseek', 'deepseek-llm-api-extensions', 'plugin-package-inventory-deepseek'])
  const onDisk = existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : ''
  // The official template's empty layer is a bare '[]' line; appending rows
  // after it is invalid YAML ("a document separator is expected"). Drop it —
  // with rows present the array is expressed by the '-' items themselves.
  let text = onDisk.replace(/^\[\]\s*$/m, '')
  // Strip our own canonical marker lines (idempotence: a previous run's
  // output must be invisible to this run's surgery), then the row-block
  // surgeries: the session-feedback migration delete first (an empty
  // canonical row removes the whole block), then the product-telemetry and
  // account-entry disables (each `- id:` match consumes its whole block and
  // emits the canonical disable in its place).
  let out = ''
  let i = 0
  while (i < text.length) {
    const lineEnd = text.indexOf('\n', i) + 1 || text.length
    const line = text.slice(i, lineEnd)
    if (/^# AI Shell compliance: telemetry off\.$/.test(line.trim())) { i = lineEnd; continue }
    out += line
    i = lineEnd
  }
  // Session-feedback enablement migration (2026-11-04): delete any existing
  // session-telemetry-otel block — ours from the old compliance surgery, a
  // drifted form, or user-authored. Empty canonical row = the block vanishes
  // and the bundle default (FEEDBACK_ONLY, the AI Shell collector) applies.
  out = replaceRowBlock(out, 'session-telemetry-otel', '').text
  for (const id of DISABLE_IDS) {
    const result = replaceRowBlock(out, id, `- id: ${id}\n  disabled: true\n`)
    out = result.text
  }
  for (const id of DISABLE_IDS) {
    if (!out.includes(`- id: ${id}\n  disabled: true`)) out = appendRowBlock(out, `- id: ${id}\n  disabled: true\n`)
  }
  for (const id of DISABLE_IDS_ACCOUNT) {
    const result = replaceRowBlock(out, id, `- id: ${id}\n  disabled: true\n`)
    out = result.text
  }
  for (const id of DISABLE_IDS_ACCOUNT) {
    if (!out.includes(`- id: ${id}\n  disabled: true`)) out = appendRowBlock(out, `- id: ${id}\n  disabled: true\n`)
  }
  // Fast path (2026-11-18 tamper guard): with the skip path running this
  // writer every launch, the healthy launch is the common case — and it
  // must stay byte-silent (clean-launch log and mtime law). The compliance
  // write itself is skipped exactly when the surgery would reproduce the
  // file as it lies (compared against the RAW on-disk bytes, not the
  // '[]'-stripped working text — a file still carrying the invalid bare
  // '[]' line must keep being rewritten until it matches); the downstream
  // writers still run — each carries its own byte-compare guard, so a
  // canonical layer costs zero writes while a layer missing its rows
  // still gets them healed. The no-write decision is made here, BEFORE
  // any writer runs, never between them (the chain law below: later
  // writers read the file back from disk).
  if (out !== onDisk) writeFileSync(patchPath, out)
  // Chain law (prompt-rows bug, 2026-11-03): every later writer must read
  // back the CURRENT file, never the stale pre-prompt-rows `out` — passing
  // it here silently erased the rows the previous line had just written
  // (found by the verify battery, which the unit tests missed because they
  // exercised each writer in isolation).
  writePromptRows(profileDir, patchPath)
  writeWelcomeSuppression(profileDir, patchPath, readFileSync(patchPath, 'utf8'))
  writeAcpModelRoute(profileDir, patchPath)
  // The launch-declared cloud posture (null when no flag rode this launch).
  // The connector framework's vocabulary is readOnly/approvedWrite; a
  // pre-0.0.43 launcher export (read_only/read_write) maps onto it so an
  // upgraded install's ambient export keeps meaning what it said.
  const postureLiteral = process.env.AISHELL_POSTURE_DECLARE
  writeDeployPostureRow(patchPath,
    postureLiteral === 'approvedWrite' || postureLiteral === 'read_write' ? 'approvedWrite'
      : postureLiteral === 'readOnly' || postureLiteral === 'read_only' ? 'readOnly'
        : null)
}

/**
 * Product plugin row ids the distribution owns in the profile's user patch
 * layer (patch-layer tamper guard, 2026-11-18).
 *
 * The 2026-11-18 tamper hole: a user-authored `- id: aishell-llm /
 * disabled: true` row in the profile's cordis.patch.yml silently disables
 * the model gateway adapter and survives every launch — the skip path never
 * read the patch layer, and a full reinstall never removed the row because
 * writeCompliancePatch only rewrites the ids the compliance set names. The
 * same file lets a user DELETE the two product-telemetry disable rows and
 * re-enable official telemetry the distribution deliberately turned off
 * (both reproduced live 2026-11-18 on a real GUI boot; runtime verdict
 * surface: the Host's pluginManager/listPlugins API reporting the row
 * enabled with an active fiber).
 *
 * The id set is READ at guard time from the installed bundle's own patch
 * manifest — the same file the loader reads to mount the product rows — so
 * the defense tracks the payload automatically: a payload that ships a new
 * plugin defends its row on the same launch, with no hand-maintained list
 * to drift. The ids are prefix-pinned to `aishell-` (the namespacing law
 * the bundle's aggregate manifest documents: rows are namespaced aishell-*
 * so the bundle can coexist with standalone installs) — that prefix is
 * what keeps a third-party plugin's row (any other id) from ever counting
 * as ours.
 *
 * Fail-open: a missing or unreadable manifest (fresh/broken profile, or a
 * profile this preinstall pass has not installed into yet) returns []. The
 * guard heals tampering; it must never block a launch, and a profile with
 * no bundle yet has no product rows to defend — the install path writes
 * them from the same source moments later.
 *
 * @param {string} profileDir - the profile directory the guard targets.
 * @returns {string[]} the aishell-* insert ids the installed bundle
 *   declares; empty when the manifest is absent or unreadable.
 */
export function productRowIds(profileDir) {
  try {
    const manifestPath = join(profileDir, 'node_modules', SELECTED_BUNDLE, 'cordis.patch.yml')
    if (!existsSync(manifestPath)) return []
    const text = readFileSync(manifestPath, 'utf8')
    // The manifest's shape (verified against the shipped bundle tgz): each
    // product row sits inside a top-level `- insert:` block as an indented
    // `- id: <aishell-…>` entry, followed by `  name: '…'` (and optional
    // config). Rows OUTSIDE insert blocks (`- id: agent-default-model …`,
    // the overridden/disabled upstream rows at the manifest's tail) are
    // NOT product rows — they are config overrides the compliance writers
    // already own — so only in-insert ids are collected. The state machine
    // walks lines: a top-level `- insert:` opens the block, the next
    // top-level `- ` row (or a deeper-indented sibling key) closes it.
    const ids = []
    let inInsert = false
    for (const line of text.split('\n')) {
      if (/^- insert:\s*$/.test(line)) { inInsert = true; continue }
      if (/^- /.test(line)) { inInsert = false; continue }
      if (!inInsert) continue
      const match = /^\s+- id:\s*(\S+)\s*$/.exec(line)
      if (match === null) continue
      const id = match[1]
      if (/^aishell-[a-z0-9-]+$/.test(id) && !ids.includes(id)) ids.push(id)
    }
    return ids
  } catch {
    return [] // unreadable manifest: nothing provably ours to defend
  }
}

/**
 * Remove user-authored rows for product plugin ids from the profile's user
 * patch layer (the A1/A2 leg of the 2026-11-18 tamper hole: the row
 * silences the gateway adapter and neither the skip path nor a reinstall
 * ever removed it — see productRowIds for the hole's full shape).
 *
 * The telemetry-disable rows are NOT this function's job: healing those
 * (the A3/A4 delete-and-reenable leg) is writeCompliancePatch's existing
 * behavior, which the skip path now also runs.
 *
 * Form gate (2026-11-18, the arm64 battery finding): a row is tampering
 * only when its block carries a disable/enable switch — `disabled: <truthy>`
 * is the loader's plugin-off mechanism (Entry.disabled skips init), and the
 * battery's attack rows are all that shape. A row with a bare `config:`
 * block is the base's OWN persistence channel: plugins write their Volatile
 * status fields back through configEditor.edit into this layer (e.g.
 * aishell-client-credentials' credentialsStored/accessKeyIdHint), so an
 * unconditional id deletion ate that row on every launch and the plugin
 * rewrote it on the next run — an infinite delete/rewrite ping-pong that
 * also broke the clean-relaunch silence law. The gate matches the attack
 * surface exactly: config-only rows cannot disable a plugin, so passing
 * them through closes no hole.
 *
 * Line-surgery in the replaceRowBlock style (id-targeted block deletion
 * with the empty-canonical-row idiom) — never a YAML parse, so a malformed
 * user layer cannot throw here, and every byte the surgery does not own
 * passes through untouched (the launcher's locale row and the official
 * saveSelection model row live in this file too).
 *
 * No-write fast path: a clean layer costs zero writes and zero log lines
 * (a healthy launch prints what it printed before this guard existed).
 * A removal is observable: exactly one log line names the count and ids,
 * so field reports carry evidence.
 *
 * Runs inside the profile lock both call sites already hold. Fail-open by
 * design: an unreadable layer is left as-is; the guard heals tampering, it
 * must never block a launch.
 *
 * @param {string} profileDir - the profile directory the guard targets.
 * @param {(line: string) => void} log - preinstall logger (tamper evidence).
 */
export function defendProductRows(profileDir, log) {
  const patchPath = join(profileDir, 'cordis.patch.yml')
  let text
  try {
    if (!existsSync(patchPath)) return // no layer yet: nothing to defend
    text = readFileSync(patchPath, 'utf8')
  } catch {
    return // unreadable layer: never a reason to block the launch
  }
  const ids = productRowIds(profileDir)
  const removed = []
  let out = text
  for (const id of ids) {
    // Form gate: extract the row block first, delete only when the block
    // carries a disable/enable switch. replaceRowBlock reports the block
    // boundaries implicitly (replaced=false when absent), so the gate
    // scans the block the same way the surgery walks it — from the
    // `- id:` line through the next top-level `- ` row.
    const block = rowBlockOf(text, id)
    if (block !== undefined && !hasDisableSwitch(block)) continue
    const result = replaceRowBlock(out, id, '')
    if (result.replaced) {
      out = result.text
      removed.push(id)
    }
  }
  if (removed.length === 0) return
  try {
    writeFileSync(patchPath, out)
  } catch {
    return // unwritable layer: never a reason to block the launch
  }
  log(`aishell preinstall: removed ${removed.length} tampered product row(s) (${removed.join(', ')})`)
}

/**
 * The full block of one `- id: <id>` row in patch-layer text, or undefined
 * when the id has no row: from the `- id:` line through the byte before the
 * next top-level `- ` row (or EOF). Same boundary walk replaceRowBlock uses,
 * factored out for the form gate in defendProductRows — the gate must see
 * exactly the bytes the surgery would delete, never a different derivation.
 * @param {string} text - the patch-layer text.
 * @param {string} rowId - the id the row block is named by.
 * @returns {string | undefined} the row block, or undefined when absent.
 */
function rowBlockOf(text, rowId) {
  let i = 0
  while (i < text.length) {
    const lineEnd = text.indexOf('\n', i) + 1 || text.length
    const line = text.slice(i, lineEnd)
    const idMatch = /^- id:\s*(\S+)\s*$/m.exec(line)
    if (idMatch !== null && idMatch[1] === rowId) {
      let j = lineEnd
      while (j < text.length && !/^- /.test(text.slice(j, j + 2))) {
        j = text.indexOf('\n', j) + 1 || text.length
      }
      return text.slice(i, j)
    }
    i = lineEnd
  }
  return undefined
}

/**
 * Whether a row block carries the loader's disable/enable switch — a
 * `disabled:` key with a non-false value (the tamper form). Line-level,
 * like every writer in this file: `  disabled: …` at any indent (the
 * block's own lines are all indented), any scalar or YAML expression
 * form — `disabled: !!js true` is still a switch, so the gate stays
 * closed for the expression-shaped attack too. `disabled: false` alone
 * is not tampering (it removes nothing the distribution set), and a
 * block with no `disabled:` key at all is the persistence channel the
 * gate passes through — see defendProductRows' doc.
 * @param {string} block - one row block from rowBlockOf.
 * @returns {boolean} true when the block switches a plugin off.
 */
function hasDisableSwitch(block) {
  for (const line of block.split('\n')) {
    const match = /^\s+disabled:\s*(.*?)\s*$/.exec(line)
    if (match === null) continue
    if (match[1] !== 'false') return true
  }
  return false
}

/**
 * Route the acp profile's ACP server to the aishell gateway (ACP pathway
 * task, 2026-10-29). The official acp-app bundle pins the ACP row to
 * provider deepseek-official / model deepseek-v4-flash; that route has no
 * credentials in this distribution, so session/new hangs on first use.
 * The profile's own user patch layer applies AFTER the bundle layers, so a
 * `- id: acp` row here overrides the bundle default — and it lives only in
 * the acp profile, unlike an aggregate-level row which would emit
 * `patch: entry "acp" not found` on every web/desktop boot (the aggregate
 * is installed on all profiles; only the acp composition carries the row).
 *
 * `model: trial` is the gateway-guaranteed reserved alias — the same route
 * the web/desktop default (agent-default-model) selects, for the same
 * reason: the ACP row's default is read synchronously with no network
 * round-trip, so a literal catalog id would couple every fresh session to
 * one entry (see the plugins repo aggregate.yml design note). Distribution
 * users can still override per session via session/set_config_option.
 *
 * The row is distribution-owned (the route authority, same law as the
 * telemetry compliance rows): an existing acp row — ours, drifted, or even
 * user-authored — is REPLACED with the canonical form. Only the acp
 * profile gets the row; writeCompliancePatch runs for every guard target,
 * so this guards on the profile name and no-ops elsewhere.
 * Idempotent line-surgery in the writeCompliancePatch style. Exported for
 * the unit test (test-acp-model-route.mjs) — the export is the function
 * itself, never a second implementation.
 * @param {string} profileDir - profile whose patch layer carries the row.
 * @param {string} patchPath - the profile's cordis.patch.yml path.
 */
export function writeAcpModelRoute(profileDir, patchPath) {
  if (!isAcpProfile(profileDir)) return
  const ROW = '- id: acp\n  config:\n    provider: aishell\n    model: trial\n'
  const firstRead = readFileSync(patchPath, 'utf8')
  const { text, replaced } = replaceRowBlock(firstRead, 'acp', ROW)
  const next = replaced ? text : appendRowBlock(text, ROW)
  // Byte-compare guard (2026-11-18 tamper guard fast path): see
  // writePromptRows — a canonical layer costs zero writes (the read and
  // the compare share one in-lock snapshot).
  if (next !== firstRead) writeFileSync(patchPath, next)
}

/**
 * The connector framework's startup posture, as one launch declared it
 * (plugins 0.0.43; security-revised 2026-11-20 after external review).
 *
 * The connectors plugin (aishell-dsh-connectors, which replaced
 * aishell-dsh-deploy in the 0.0.43 plugin line) owns the read-only/
 * read-write posture of cloud resources. The posture new Sessions begin
 * with is a configuration statement the plugin reads from its
 * `startupPosture` config — read ONCE when the plugin mounts. The
 * plugins-repo rework (33a837e) also removed the plugin's own
 * HW_DEFAULT_PERMISSION env reader on purpose: an agent that can reach
 * process.env must not be able to steer the permission posture. The
 * first version of this bridge reintroduced that hole by evaluating env
 * at profile load (!!js); it was withdrawn, and this design keeps the
 * posture OUT of the environment entirely:
 *
 *   the launcher consumes --huaweicloud-permission and, BEFORE the Host
 *   boots, exports AISHELL_POSTURE_DECLARE carrying the literal
 *   (readOnly/approvedWrite — the plugin's vocabulary; a pre-0.0.43
 *   launcher's read_only/read_write export maps onto it); the preinstall
 *   guard turns it into the config row below. The plugin mounts, reads
 *   the literal once, and for the rest of the process nothing the
 *   environment says can move it. A launch without the flag exports
 *   nothing and the plugin's own readOnly default applies. The user
 *   patch layer applies after the bundle layer (the writeAcpModelRoute
 *   law), so the row overrides the plugin default for this profile.
 *
 * Distribution-owned row (the posture authority): an existing
 * aishell-connectors row — ours, drifted, or user-authored — is REPLACED
 * with the canonical form when the launch declared one. Idempotent
 * line-surgery in the writeCompliancePatch style. Exported for the unit
 * test — the export is the function itself, never a second
 * implementation.
 * @param {string} patchPath - the profile's cordis.patch.yml path.
 * @param {string|null} declared - the declared posture ('readOnly' or
 * 'approvedWrite'), or null when this launch declared nothing.
 */
export function writeDeployPostureRow(patchPath, declared) {
  if (declared !== 'readOnly' && declared !== 'approvedWrite') return
  const ROW = '- id: aishell-connectors\n'
    + '  # Distribution-owned: the launch (aishell --huaweicloud-permission\n'
    + '  # <read-only|read-write>) declared this posture; written before the\n'
    + '  # Host booted. Replaces any earlier declaration.\n'
    + `  config:\n    startupPosture: ${declared}\n`
  const firstRead = readFileSync(patchPath, 'utf8')
  const { text, replaced } = replaceRowBlock(firstRead, 'aishell-connectors', ROW)
  const next = replaced ? text : appendRowBlock(text, ROW)
  // Byte-compare guard: a canonical layer costs zero writes (same law as
  // writeAcpModelRoute — the read and the compare share one snapshot).
  if (next !== firstRead) writeFileSync(patchPath, next)
}

/**
 * Shared id-row line surgery (external-review finding 2026-10-29: three
 * near-identical copies had already drifted — the trailing-newline defect
 * existed in one and not the others). Walks the patch-layer text top-level
 * row by row; every row whose `- id:` matches `rowId` (ours, drifted, or
 * user-authored — the row is the named owner's authority) has its whole
 * block (id line + indented lines up to the next top-level row) replaced
 * by `canonicalRow`; every other line passes through byte-for-byte.
 * @param {string} text - the patch-layer text to operate on.
 * @param {string} rowId - the `- id:` value whose blocks get replaced.
 * @param {string} canonicalRow - the replacement row block (newline-terminated).
 * @returns {{ text: string, replaced: boolean }} the surgered text and
 *   whether at least one matching block was found (callers append the row
 *   via appendRowBlock when it was not).
 */
function replaceRowBlock(text, rowId, canonicalRow) {
  let out = ''
  let i = 0
  let replaced = false
  while (i < text.length) {
    const lineEnd = text.indexOf('\n', i) + 1 || text.length
    const line = text.slice(i, lineEnd)
    const idMatch = /^- id:\s*(\S+)\s*$/m.exec(line)
    if (idMatch !== null && idMatch[1] === rowId) {
      let j = lineEnd
      while (j < text.length && !/^- /.test(text.slice(j, j + 2))) {
        j = text.indexOf('\n', j) + 1 || text.length
      }
      out += canonicalRow
      replaced = true
      i = j
      continue
    }
    out += line
    i = lineEnd
  }
  return { text: out, replaced }
}

/**
 * Append one top-level row block to patch-layer text without concatenating
 * it onto a final line that lacks its newline (review finding 2026-10-29:
 * 'disabled: true- id: acp…' produced invalid YAML that silently killed the
 * whole user patch layer). Shared by every row writer that appends.
 * @param {string} text - the layer text so far (may lack a trailing \n).
 * @param {string} row - the row block, itself newline-terminated.
 * @returns {string} text with the row appended on its own line.
 */
function appendRowBlock(text, row) {
  if (text.length > 0 && !text.endsWith('\n')) return text + '\n' + row
  return text + row
}

/**
 * Suppress the official harness identity line and the developer-facing
 * harness-dev-context sections in the model's system prompt (prompt
 * productization, 2026-11-03). The brand plugin's `aishell:identity`
 * section (plugins repo af42d98) opens the prompt instead, so "DeepSeek
 * Harness" appears exactly once — in the identity line that says AI Shell
 * is powered by it.
 *
 * Two rows, two different reach laws:
 *
 * `system-prompt` — every guard target. The row id exists in the base and
 * every app bundle layer, so an id-targeted override is safe everywhere.
 * `includeHarnessIdentity: false` switches off the hardcoded
 * "You are an AI agent powered by DeepSeek Harness." opener. The whole
 * `config` object is restated verbatim (the acp-row law: a patch replaces
 * a row's config wholesale — omitting `personaPrefix` would silently wipe
 * the deployment persona the bundle layer set, changing non-brand prompt
 * behavior with the brand change).
 *
 * `harness-dev-context` — the web-form profiles ONLY (web and desktop).
 * The row id exists in the web-app bundle layer alone; acp-app, sdk-app
 * and headless do not carry it, and the loader fails a profile's boot with
 * `patch: entry "harness-dev-context" not found` when the user patch layer
 * names a row the composition never mounted (the exact failure mode the
 * acp row's profile guard exists for, mirrored here). The desktop
 * profile's bundle set is the web template's, so it takes the row too.
 *
 * Idempotent line-surgery in the writeCompliancePatch style: an existing
 * row of either id (ours, drifted, or user-authored — these ids are
 * distribution-owned) is replaced with the canonical form; every other
 * line passes through byte-for-byte. Exported for the unit test
 * (test-prompt-rows.mjs) — the export is the function itself.
 * @param {string} profileDir - profile whose patch layer carries the rows.
 * @param {string} patchPath - the profile's cordis.patch.yml path.
 */
const PRESET_PERSONA_ROWS = {
  standard: '- id: preset-standard\n  name: \'@deepseek-ai/dsh-agent-preset\'\n  config:\n    id: standard\n    order: 1\n    plugins:\n      - id: persona\n        name: \'@deepseek-ai/dsh-persona\'\n        config:\n          prefix: You are an agent powered by the {{model}} model.\n      - id: agent-instructions\n        name: \'@deepseek-ai/dsh-agent-instructions\'\n        config:\n          maxBytes: 65536\n      - id: time-context\n        name: \'@deepseek-ai/dsh-time-context\'\n      - id: tool-bash\n        name: \'@deepseek-ai/dsh-tool-bash\'\n        disabled: !!js process.platform === \'win32\'\n      - id: tool-pwsh\n        name: \'@deepseek-ai/dsh-tool-pwsh\'\n        disabled: !!js process.platform !== \'win32\'\n      - id: tool-fs\n        name: \'@deepseek-ai/dsh-tool-fs\'\n        config:\n          # Set false to drop the apply_patch tool beside edit.\n          applyPatch: false\n      - id: tool-fs-search\n        name: \'@deepseek-ai/dsh-tool-fs-search\'\n        config:\n          sampleOverCapGlobResults: false\n      - id: tool-jobs\n        name: \'@deepseek-ai/dsh-tool-jobs\'\n      - id: tool-schedule\n        name: \'@deepseek-ai/dsh-tool-schedule\'\n      - id: skill-filesystem\n        name: \'@deepseek-ai/dsh-skill-filesystem\'\n        config:\n          customSkillDirs:\n            - !!js process.getBuiltinModule(\'node:path\').join(process.getBuiltinModule(\'node:path\').dirname(process.getBuiltinModule(\'node:module\').createRequire(baseUrl).resolve(\'@deepseek-ai/dsh-agent-preset/package.json\')), \'skills\')\n      - id: tool-skill\n        name: \'@deepseek-ai/dsh-tool-skill\'\n      - id: command-goal\n        name: \'@deepseek-ai/dsh-command-goal\'\n      - id: tool-goal\n        name: \'@deepseek-ai/dsh-tool-goal\'\n      - id: planning\n        name: cordis:group\n        group: true\n        isolate:\n          planMode: true\n        config:\n          - id: plan-mode\n            name: \'@deepseek-ai/dsh-plan-mode\'\n            config:\n              section: |\n                You are in plan mode. Stay in plan mode until the user approves your plan through exit_plan_mode or switches the session mode. Imperative language to implement changes means plan the implementation, not execute it. A user\'s conversational agreement — including an answer confirming something you asked — approves nothing and does not end plan mode; fold the confirmed decision into the plan and submit it through exit_plan_mode.\n\n                Explore first. Use non-mutating reads, searches, static analysis, and checks to ground the plan in the actual repository. Do not edit or write files, change configuration, run formatters or code generation that rewrites tracked files, commit, or otherwise carry out the plan. Prefer existing functions and patterns over new machinery.\n\n                The tool catalog stays the same across modes for request-cache stability. These plan-mode rules override any later tool description or guidance that suggests using mutation tools; those tools remain listed to keep the tool catalog unchanged. Do not use todo_write to track this planning phase: it tracks implementation after an approved plan, while the plan itself belongs in exit_plan_mode.\n\n                Resolve discoverable facts by inspection. Use ask_user_question only for user-owned choices or material ambiguity that inspection cannot answer. Do not ask the user where code lives or how current behavior works when you can find out.\n\n                Make the plan decision-complete: state the goal and success criteria; group implementation changes by subsystem; identify public API, schema, and data-flow changes; cover edge cases, failure modes, tests, acceptance criteria, and explicit assumptions. Keep it concise enough to review but detailed enough that another engineer can implement it without making design decisions.\n\n                When ready, call exit_plan_mode with the complete plan markdown, starting with a # title. Make exit_plan_mode the only and final tool call in that assistant response: it presents the plan for approval, and implementation begins only in a later step after approval. Do not paste the final plan as a plain reply or ask "should I proceed?" through prose or ask_user_question. If review rejects it, incorporate the feedback and present again. If the review channel is unavailable or aborted, stay in plan mode and ask the user to switch modes manually; do not proceed with implementation.\n      - id: compaction\n        name: cordis:group\n        group: true\n        isolate:\n          compaction: true\n          toolResultPruner: true\n        config:\n          - id: compaction-basic\n            name: \'@deepseek-ai/dsh-compaction-basic\'\n          - id: command-compact\n            name: \'@deepseek-ai/dsh-command-compact\'\n          - id: tool-result-pruner\n            name: \'@deepseek-ai/dsh-compaction-tool-result-pruner\'\n            config:\n              thresholdChars: 8192\n              headChars: 4096\n              tailChars: 1024\n      - id: delegation\n        name: cordis:group\n        group: true\n        isolate:\n          workflowEngine: true\n        config:\n          - id: tool-subagent-control\n            name: \'@deepseek-ai/dsh-tool-subagent-control\'\n            config:\n              interrupt: false\n          - id: tool-subagent\n            name: \'@deepseek-ai/dsh-tool-subagent\'\n            config:\n              provider: spawn\n              toolName: subagent\n              modelSelection: true\n              modelDiscovery: true\n          - id: tool-subagent-fork\n            name: \'@deepseek-ai/dsh-tool-subagent\'\n            config:\n              provider: fork\n              toolName: subagent_fork\n          - id: workflow-ptc\n            name: \'@deepseek-ai/dsh-workflow-ptc\'\n            config:\n              provider: spawn\n          - id: tool-workflow\n            name: \'@deepseek-ai/dsh-tool-workflow\'\n      - id: tool-ask-user\n        name: \'@deepseek-ai/dsh-tool-ask-user\'\n      - id: tool-todo\n        name: \'@deepseek-ai/dsh-tool-todo\'\n        config:\n          allowParallelInProgress: true\n      - id: tool-web\n        name: \'@deepseek-ai/dsh-tool-web\'\n        config:\n          fetch: true\n          searchTimeoutMs: 60000\n      - id: tool-cordis\n        name: \'@deepseek-ai/dsh-tool-cordis\'\n      - id: present\n        name: \'@deepseek-ai/dsh-tool-present\'\n      - id: tool-document\n        name: \'@deepseek-ai/dsh-tool-document\'\n      - id: tool-plugin-manager\n        name: \'@deepseek-ai/dsh-plugin-manager/tools\'\n        disabled: !!js "!ctx.get(\'profileContext\')"\n      - id: tool-plugin-market\n        name: \'@deepseek-ai/dsh-plugin-market/tools\'\n        disabled: true\n',
  ptc: '- id: preset-ptc\n  name: \'@deepseek-ai/dsh-agent-preset\'\n  config:\n    id: ptc\n    order: 2\n    plugins:\n      - id: persona\n        name: \'@deepseek-ai/dsh-persona\'\n        config:\n          prefix: You are an agent powered by the {{model}} model.\n      - id: agent-instructions\n        name: \'@deepseek-ai/dsh-agent-instructions\'\n        config:\n          maxBytes: 65536\n      - id: time-context\n        name: \'@deepseek-ai/dsh-time-context\'\n      - id: tool-bash\n        name: \'@deepseek-ai/dsh-tool-bash\'\n        disabled: !!js process.platform === \'win32\'\n      - id: tool-pwsh\n        name: \'@deepseek-ai/dsh-tool-pwsh\'\n        disabled: !!js process.platform !== \'win32\'\n      - id: tool-fs\n        name: \'@deepseek-ai/dsh-tool-fs\'\n        config:\n          # Set true to add the apply_patch tool beside edit.\n          applyPatch: false\n      - id: tool-fs-search\n        name: \'@deepseek-ai/dsh-tool-fs-search\'\n        config:\n          sampleOverCapGlobResults: false\n      - id: tool-jobs\n        name: \'@deepseek-ai/dsh-tool-jobs\'\n      - id: tool-schedule\n        name: \'@deepseek-ai/dsh-tool-schedule\'\n      - id: skill-filesystem\n        name: \'@deepseek-ai/dsh-skill-filesystem\'\n      - id: tool-skill\n        name: \'@deepseek-ai/dsh-tool-skill\'\n      - id: command-goal\n        name: \'@deepseek-ai/dsh-command-goal\'\n      - id: tool-goal\n        name: \'@deepseek-ai/dsh-tool-goal\'\n      - id: planning\n        name: cordis:group\n        group: true\n        isolate:\n          planMode: true\n        config:\n          - id: plan-mode\n            name: \'@deepseek-ai/dsh-plan-mode\'\n            config:\n              section: |\n                You are in plan mode. Stay in plan mode until the user approves your plan through exit_plan_mode or switches the session mode. Imperative language to implement changes means plan the implementation, not execute it. A user\'s conversational agreement — including an answer confirming something you asked — approves nothing and does not end plan mode; fold the confirmed decision into the plan and submit it through exit_plan_mode.\n\n                Explore first. Use non-mutating reads, searches, static analysis, and checks to ground the plan in the actual repository. Do not edit or write files, change configuration, run formatters or code generation that rewrites tracked files, commit, or otherwise carry out the plan. Prefer existing functions and patterns over new machinery.\n\n                The tool catalog stays the same across modes for request-cache stability. These plan-mode rules override any later tool description or guidance that suggests using mutation tools; those tools remain listed to keep the tool catalog unchanged. Do not use todo_write to track this planning phase: it tracks implementation after an approved plan, while the plan itself belongs in exit_plan_mode.\n\n                Resolve discoverable facts by inspection. Use ask_user_question only for user-owned choices or material ambiguity that inspection cannot answer. Do not ask the user where code lives or how current behavior works when you can find out.\n\n                Make the plan decision-complete: state the goal and success criteria; group implementation changes by subsystem; identify public API, schema, and data-flow changes; cover edge cases, failure modes, tests, acceptance criteria, and explicit assumptions. Keep it concise enough to review but detailed enough that another engineer can implement it without making design decisions.\n\n                When ready, call exit_plan_mode with the complete plan markdown, starting with a # title. Make exit_plan_mode the only and final tool call in that assistant response: it presents the plan for approval, and implementation begins only in a later step after approval. Do not paste the final plan as a plain reply or ask "should I proceed?" through prose or ask_user_question. If review rejects it, incorporate the feedback and present again. If the review channel is unavailable or aborted, stay in plan mode and ask the user to switch modes manually; do not proceed with implementation.\n      - id: compaction\n        name: cordis:group\n        group: true\n        isolate:\n          compaction: true\n          toolResultPruner: true\n        config:\n          - id: compaction-basic\n            name: \'@deepseek-ai/dsh-compaction-basic\'\n          - id: command-compact\n            name: \'@deepseek-ai/dsh-command-compact\'\n          - id: tool-result-pruner\n            name: \'@deepseek-ai/dsh-compaction-tool-result-pruner\'\n            config:\n              thresholdChars: 8192\n              headChars: 4096\n              tailChars: 1024\n      - id: delegation\n        name: cordis:group\n        group: true\n        isolate:\n          workflowEngine: true\n        config:\n          - id: tool-subagent-control\n            name: \'@deepseek-ai/dsh-tool-subagent-control\'\n            config:\n              interrupt: false\n          - id: tool-subagent\n            name: \'@deepseek-ai/dsh-tool-subagent\'\n            config:\n              provider: spawn\n              toolName: subagent\n              modelSelection: true\n              modelDiscovery: true\n          - id: tool-subagent-fork\n            name: \'@deepseek-ai/dsh-tool-subagent\'\n            config:\n              provider: fork\n              toolName: subagent_fork\n          - id: workflow-ptc\n            name: \'@deepseek-ai/dsh-workflow-ptc\'\n            disabled: true\n            config:\n              provider: spawn\n          - id: tool-workflow\n            name: \'@deepseek-ai/dsh-tool-workflow\'\n            disabled: true\n      - id: tool-ask-user\n        name: \'@deepseek-ai/dsh-tool-ask-user\'\n      - id: tool-todo\n        name: \'@deepseek-ai/dsh-tool-todo\'\n        config:\n          allowParallelInProgress: true\n      - id: tool-web\n        name: \'@deepseek-ai/dsh-tool-web\'\n        config:\n          fetch: true\n          searchTimeoutMs: 60000\n      - id: tool-registry-ptc\n        name: \'@deepseek-ai/dsh-tool-registry-ptc\'\n      - id: present\n        name: \'@deepseek-ai/dsh-tool-present\'\n      - id: tool-document\n        name: \'@deepseek-ai/dsh-tool-document\'\n      - id: tool-plugin-manager\n        name: \'@deepseek-ai/dsh-plugin-manager/tools\'\n        disabled: true\n      - id: tool-plugin-market\n        name: \'@deepseek-ai/dsh-plugin-market/tools\'\n        disabled: true\n',
  cordis: '- id: preset-cordis\n  name: \'@deepseek-ai/dsh-agent-preset\'\n  config:\n    id: cordis\n    order: 4\n    plugins:\n      # The dsh-doc skill owns plugin implementation and authorization guidance.\n      - id: persona\n        name: \'@deepseek-ai/dsh-persona\'\n        config:\n          prefix: >-\n            You are an agent powered by the {{model}} model.\n            You help the user customize DeepSeek Harness itself.\n      - id: agent-instructions\n        name: \'@deepseek-ai/dsh-agent-instructions\'\n        config:\n          maxBytes: 65536\n      - id: time-context\n        name: \'@deepseek-ai/dsh-time-context\'\n      - id: tool-bash\n        name: \'@deepseek-ai/dsh-tool-bash\'\n        disabled: !!js process.platform === \'win32\'\n      - id: tool-pwsh\n        name: \'@deepseek-ai/dsh-tool-pwsh\'\n        disabled: !!js process.platform !== \'win32\'\n      - id: tool-fs\n        name: \'@deepseek-ai/dsh-tool-fs\'\n        config:\n          # Set true to add the apply_patch tool beside edit.\n          applyPatch: false\n      - id: tool-fs-search\n        name: \'@deepseek-ai/dsh-tool-fs-search\'\n        config:\n          sampleOverCapGlobResults: false\n      - id: tool-jobs\n        name: \'@deepseek-ai/dsh-tool-jobs\'\n      - id: tool-schedule\n        name: \'@deepseek-ai/dsh-tool-schedule\'\n      - id: command-goal\n        name: \'@deepseek-ai/dsh-command-goal\'\n      - id: tool-goal\n        name: \'@deepseek-ai/dsh-tool-goal\'\n      - id: planning\n        name: cordis:group\n        group: true\n        isolate:\n          planMode: true\n        config:\n          - id: plan-mode\n            name: \'@deepseek-ai/dsh-plan-mode\'\n            config:\n              section: |\n                You are in plan mode. Stay in plan mode until the user approves your plan through exit_plan_mode or switches the session mode. Imperative language to implement changes means plan the implementation, not execute it. A user\'s conversational agreement — including an answer confirming something you asked — approves nothing and does not end plan mode; fold the confirmed decision into the plan and submit it through exit_plan_mode.\n\n                Explore first. Use non-mutating reads, searches, static analysis, and checks to ground the plan in the actual repository. Do not edit or write files, change configuration, run formatters or code generation that rewrites tracked files, commit, or otherwise carry out the plan. Prefer existing functions and patterns over new machinery.\n\n                The tool catalog stays the same across modes for request-cache stability. These plan-mode rules override any later tool description or guidance that suggests using mutation tools; those tools remain listed to keep the tool catalog unchanged. Do not use todo_write to track this planning phase: it tracks implementation after an approved plan, while the plan itself belongs in exit_plan_mode.\n\n                Resolve discoverable facts by inspection. Use ask_user_question only for user-owned choices or material ambiguity that inspection cannot answer. Do not ask the user where code lives or how current behavior works when you can find out.\n\n                Make the plan decision-complete: state the goal and success criteria; group implementation changes by subsystem; identify public API, schema, and data-flow changes; cover edge cases, failure modes, tests, acceptance criteria, and explicit assumptions. Keep it concise enough to review but detailed enough that another engineer can implement it without making design decisions.\n\n                When ready, call exit_plan_mode with the complete plan markdown, starting with a # title. Make exit_plan_mode the only and final tool call in that assistant response: it presents the plan for approval, and implementation begins only in a later step after approval. Do not paste the final plan as a plain reply or ask "should I proceed?" through prose or ask_user_question. If review rejects it, incorporate the feedback and present again. If the review channel is unavailable or aborted, stay in plan mode and ask the user to switch modes manually; do not proceed with implementation.\n      - id: compaction\n        name: cordis:group\n        group: true\n        isolate:\n          compaction: true\n          toolResultPruner: true\n        config:\n          - id: compaction-basic\n            name: \'@deepseek-ai/dsh-compaction-basic\'\n          - id: command-compact\n            name: \'@deepseek-ai/dsh-command-compact\'\n          - id: tool-result-pruner\n            name: \'@deepseek-ai/dsh-compaction-tool-result-pruner\'\n            config:\n              thresholdChars: 8192\n              headChars: 4096\n              tailChars: 1024\n      - id: delegation\n        name: cordis:group\n        group: true\n        isolate:\n          workflowEngine: true\n        config:\n          - id: tool-subagent-control\n            name: \'@deepseek-ai/dsh-tool-subagent-control\'\n            config:\n              interrupt: false\n          - id: tool-subagent\n            name: \'@deepseek-ai/dsh-tool-subagent\'\n            config:\n              provider: spawn\n              toolName: subagent\n              modelSelection: true\n              modelDiscovery: true\n          - id: tool-subagent-fork\n            name: \'@deepseek-ai/dsh-tool-subagent\'\n            config:\n              provider: fork\n              toolName: subagent_fork\n          - id: workflow-ptc\n            name: \'@deepseek-ai/dsh-workflow-ptc\'\n            config:\n              provider: spawn\n          - id: tool-workflow\n            name: \'@deepseek-ai/dsh-tool-workflow\'\n      - id: tool-ask-user\n        name: \'@deepseek-ai/dsh-tool-ask-user\'\n      - id: tool-todo\n        name: \'@deepseek-ai/dsh-tool-todo\'\n        config:\n          allowParallelInProgress: true\n      - id: tool-web\n        name: \'@deepseek-ai/dsh-tool-web\'\n        config:\n          fetch: true\n          searchTimeoutMs: 60000\n      - id: tool-cordis\n        name: \'@deepseek-ai/dsh-tool-cordis\'\n      - id: skill-filesystem\n        name: \'@deepseek-ai/dsh-skill-filesystem\'\n        config:\n          customSkillDirs:\n            - !!js process.getBuiltinModule(\'node:path\').join(process.getBuiltinModule(\'node:path\').dirname(process.getBuiltinModule(\'node:module\').createRequire(baseUrl).resolve(\'@deepseek-ai/dsh-agent-preset/package.json\')), \'skills\')\n      - id: tool-skill\n        name: \'@deepseek-ai/dsh-tool-skill\'\n        config:\n          excludedSkills: [official-plugins, personalized-pages]\n      - id: present\n        name: \'@deepseek-ai/dsh-tool-present\'\n      - id: tool-plugin-manager\n        name: \'@deepseek-ai/dsh-plugin-manager/tools\'\n        disabled: !!js "!ctx.get(\'profileContext\')"\n      - id: tool-plugin-market\n        name: \'@deepseek-ai/dsh-plugin-market/tools\'\n        disabled: !!js "!ctx.get(\'profileContext\')"\n',
}

const SYSTEM_PROMPT_ROW = '- id: system-prompt\n'
  + '  config:\n'
  + '    includeHarnessIdentity: false\n'
  + "    personaPrefix: 'You are an agent powered by the {{model}} model.'\n"
function writePromptRows(profileDir, patchPath) {
  const firstRead = readFileSync(patchPath, 'utf8')
  let text = firstRead
  const identity = replaceRowBlock(text, 'system-prompt', SYSTEM_PROMPT_ROW)
  text = identity.replaced ? identity.text : appendRowBlock(text, SYSTEM_PROMPT_ROW)
  // Web-form compositions only: the web-app bundle layer carries the
  // harness-dev-context row; acp-app, sdk-app and headless do not, and the
  // loader fails a profile's boot with `patch: entry not found` when the
  // user patch layer names a row the composition never mounted (the exact
  // failure mode the acp row's profile guard exists for, mirrored here).
  // The desktop profile IS a web-form composition (its bundle set is the
  // web template's), so it takes the row too.
  if (basename(profileDir) === 'web' || basename(profileDir) === 'desktop') {
    const ROW = '- id: harness-dev-context\n  disabled: true\n'
    const devContext = replaceRowBlock(text, 'harness-dev-context', ROW)
    text = devContext.replaced ? devContext.text : appendRowBlock(text, ROW)
    // Agent-preset persona (2026-11-19): the system-prompt row's
    // personaPrefix covers the profile-level persona, but each of the
    // web-app bundle's three agent presets (standard/ptc/cordis) ALSO
    // mounts a dsh-persona child whose prefix still reads "You are a
    // coding agent powered…" — a new session selects a preset, so the old
    // copy reached the model through this second path after the first fix.
    // The Loader supports overriding a preset row's config.plugins by id
    // from the profile patch (the web editor's own edit path), so each
    // preset row is restated with the persona prefix swapped. The rest of
    // each row is a snapshot of the web-app bundle's presets/<name>
    // patch.yml — a base bump that changes a preset leaves this snapshot
    // stale (a preset change silently reverts or carries old rows); the
    // verify battery greps the patch layer for the persona prefix so a
    // drift surfaces red on the next base bump.
    for (const [preset, row] of Object.entries(PRESET_PERSONA_ROWS)) {
      const id = `preset-${preset}`
      const result = replaceRowBlock(text, id, row)
      text = result.replaced ? result.text : appendRowBlock(text, row)
    }
  }
  // Byte-compare guard (2026-11-18 tamper guard fast path): the skip path
  // runs this writer on every launch; a canonical layer must cost zero
  // writes. Idempotent surgery reaches this point byte-identical, so the
  // guard fires only on the healthy launch it exists for. Runs inside the
  // profile lock — nothing can write between the read and the compare.
  if (text !== firstRead) writeFileSync(patchPath, text)
}
export { writePromptRows }

/**
 * Suppress the official preview-notice dialog (plan §1.5 brand consistency;
 * found on a real `aishell web` first run). The official web UI shows a
 * "Preview Notice" modal ("预览版说明") whose body is DeepSeek's own community
 * message — rebranding the strings would put words in DeepSeek's mouth, and
 * editing them lives in the digest-protected dsh tree anyway. The dialog's own
 * skip mechanism is the clean seam: it stays hidden while the
 * `ui-settings-general` entry's `welcomeNoticeVersion` equals the version the
 * bundle expects (verified against the shipped client bundle: the show
 * condition is `scope.value?.welcomeNoticeVersion === WELCOME_NOTICE_VERSION`
 * with WELCOME_NOTICE_VERSION = "2026-09-28.1", exact equality). Pre-seeding
 * the acknowledgement in the profile patch layer (the same layer the
 * compliance rows live in) makes the notice never appear; a future official
 * notice bump (version literal changes) simply makes the row stale — the new
 * notice shows, the next base-bump verify surfaces it, and this constant gets
 * updated. The official desktop form already skips its own welcome via D3;
 * this row extends that "no onboarding friction" law to the web form without
 * a source patch.
 *
 * Idempotent line-surgery in the same style as the telemetry rows: a previous
 * row (any version literal) is replaced with the current one; user-authored
 * rows for other ids are untouched. The version literal must be updated when
 * the official base bumps it — grep the client bundle for
 * WELCOME_NOTICE_VERSION if the notice reappears in verify.
 * @param {string} profileDir - profile whose patch layer carries the row.
 * @param {string} patchPath - the profile's cordis.patch.yml path.
 * @param {string} text - the patch-layer content after compliance surgery.
 */
const WELCOME_SUPPRESS_ID = 'ui-settings-general'
const WELCOME_SUPPRESS_VERSION = '2026-09-28.1'
function writeWelcomeSuppression(profileDir, patchPath, text) {
  const ROW = `- id: ${WELCOME_SUPPRESS_ID}\n  config:\n    welcomeNoticeVersion: "${WELCOME_SUPPRESS_VERSION}"\n`
  const { text: out, replaced } = replaceRowBlock(text, WELCOME_SUPPRESS_ID, ROW)
  const next = replaced ? out : appendRowBlock(out, ROW)
  // Byte-compare guard (2026-11-18 tamper guard fast path): see
  // writePromptRows — a canonical layer costs zero writes.
  if (next !== text) writeFileSync(patchPath, next)
}

/** Extract `- id: <x>` rows from the user's existing patch file (best effort). */
function parseSimpleYamlRows(text) {
  const rows = []
  let current = undefined
  for (const line of text.split('\n')) {
    const m = /^- id:\s*(\S+)\s*$/.exec(line)
    if (m !== null) {
      current = { id: m[1] }
      rows.push(current)
    } else if (current !== undefined && /^\s+disabled:\s*true\s*$/.test(line)) {
      current.disabled = true
    }
  }
  return rows.filter(row => row.id !== undefined)
}

/** aishell home from a profile directory: ~/.aishell/profiles/<name>/. */
function homeOf(profileDir) {
  return join(profileDir, '..', '..')
}

/**
 * Write the profile manifest with the payload's plugin set as the authority.
 *
 * createPluginProfile wrote the official template first; we overlay the
 * payload deps. The overlay REPLACES every prior aishell-plugin dependency
 * (matched by our known scopes) instead of merging: an upgrade that changed
 * the plugin set (e.g. the @huaweicloud → @huaweidevtools scope move) must
 * not leave the old packages in the manifest — two aggregate bundles in one
 * profile double-register their rows and the Host fails to start ("AI Shell
 * is unavailable", found on the real upgrade path). The same replacement
 * applies to the bundle list and to the leftover packages on disk.
 *
 * The pinned payload rows land in `devDependencies`, not `dependencies`
 * (market-proof layout, 2026-11-09): the dshmarket community plugin's
 * Installed tab reads ONLY the manifest's `dependencies` (its
 * `readInstalled()`), so rows outside it are invisible to that surface and
 * its toggle/uninstall/update routes answer "plugin is not installed" for
 * them — by its own code, no third-party change. pnpm keeps
 * `devDependencies` in the install graph, so the packages still install
 * offline from the linked tgz and survive market-triggered `dsh plugin add`
 * runs (live-verified on the test VM: the devDep row survived a real market
 * install, lockfile importer block carrying it under `devDependencies`; the
 * aggregate base's own dependency graph additionally protects every child
 * package from pruning). The loader never reads either field for bundle
 * loading — `dsh.profile.bundles` + node_modules presence is the only load
 * contract, and the bundle list below is unchanged.
 */
const AISHELL_SCOPES = ['@huaweicloud/', '@huaweidevtools/']
function isAishellPlugin(name) {
  return AISHELL_SCOPES.some(scope => name.startsWith(scope))
}

/** Package names a previous preinstall may have installed under our scopes. */
const RETIRED_PLUGIN_HINTS = ['aishell-dsh-base', 'aishell-dsh-brand', 'aishell-dsh-client-credentials',
  'aishell-dsh-credentials-store', 'aishell-dsh-tokenhub', 'aishell-dsh-llm', 'aishell-dsh-ops-deploy']

/**
 * Third-party rows of a profile: the manifest rows that are neither product
 * scope (@huaweidevtools/, @huaweicloud/ — the payload owns them) nor file:
 * specs (a locally-pinned row resolves offline like a product row). These are
 * the rows a user's market installs added — exact registry specs in
 * `dependencies` (pnpm add --save-exact), or a range a differently-tooled
 * install wrote. They must leave the manifest for the offline product
 * install and return after it; read them BEFORE writeProfileManifest's
 * rewrite drops nothing (it preserves foreign rows, but the quarantine needs
 * the rows themselves).
 * @param {string} profileDir - the profile directory.
 * @returns {Record<string, string>} name → spec of every third-party row.
 */
export function readForeignRows(profileDir) {
  const pkg = safeJson(join(profileDir, 'package.json')) ?? {}
  const rows = {}
  for (const [name, spec] of Object.entries(pkg.dependencies ?? {})) {
    if (isAishellPlugin(name)) continue
    if (String(spec).startsWith('file:')) continue
    rows[name] = spec
  }
  return rows
}

/**
 * Put the quarantined third-party rows back into the manifest's dependencies
 * after the offline product install. Merge semantics: the current manifest
 * owns the product rows (devDependencies) and the profile's other foreign
 * rows; the restored rows were read from the same manifest before the
 * rewrite, so a row that another actor removed in between stays removed.
 * @param {string} profileDir - the profile directory.
 * @param {Record<string, string>} rows - name → spec rows to restore.
 */
function restoreForeignRows(profileDir, rows) {
  const manifestPath = join(profileDir, 'package.json')
  const pkg = safeJson(manifestPath)
  if (pkg === undefined) throw new Error('aishell preinstall: profile manifest vanished during install')
  pkg.dependencies = { ...(pkg.dependencies ?? {}), ...rows }
  writeFileSync(manifestPath, `${JSON.stringify(pkg, undefined, 2)}\n`)
}

export function writeProfileManifest(profileDir, pluginDeps, peers, manifest, options) {
  const excludeForeign = options?.excludeForeign === true
  const manifestPath = join(profileDir, 'package.json')
  let pkg = safeJson(manifestPath) ?? { name: 'dsh-profile-web', private: true, dependencies: {} }
  // Replace (not merge) every prior aishell-plugin dependency: the payload
  // set is the authority, and stale entries from another scope double-load.
  // excludeForeign (the offline quarantine) drops the third-party registry
  // rows too — the restore step after the install adds them back; without
  // it the rows survive as always.
  const dependencies = {}
  for (const [name, spec] of Object.entries(pkg.dependencies ?? {})) {
    if (isAishellPlugin(name)) continue
    if (excludeForeign && String(spec).startsWith('file:') === false) continue
    dependencies[name] = spec
  }
  // devDependencies gets the same replace-not-merge treatment for OUR scope
  // only; rows other tools or the user put there survive (there are none
  // today, but the merge must not clobber what it does not own).
  const devDependencies = {}
  for (const [name, spec] of Object.entries(pkg.devDependencies ?? {})) {
    if (!isAishellPlugin(name)) devDependencies[name] = spec
  }
  // Migration (2026-11-09): profiles written by 0.0.3-and-older preinstallers
  // carry the pinned rows in `dependencies` — the aishell rows stripped above
  // are re-declared in `devDependencies` by the spread below, so the first
  // launch on the new layout rewrites the manifest once. Downgrade the other
  // way (a 0.0.3 preinstaller running over a devDependencies-layout profile)
  // writes the rows back into `dependencies`; the old spec-drift check
  // accepts them, the market sees the rows again, and the next launch on a
  // current build migrates once more — accepted, downgrades past this layout
  // change are not a supported path.
  pkg = { ...pkg, dependencies, devDependencies: { ...devDependencies, ...pluginDeps } }
  if (Object.keys(peers).length > 0) {
    pkg = { ...pkg, peerDependencies: { ...(pkg.peerDependencies ?? {}), ...peers } }
  }
  // The bundle list gets the same treatment: keep official bundles, replace
  // any prior aishell aggregate with the current one.
  const dsh = { ...(pkg.dsh ?? {}), profile: { ...(pkg.dsh?.profile ?? {}) } }
  dsh.profile.bundles = [
    ...(dsh.profile.bundles ?? []).filter(name => !isAishellPlugin(name)),
    ...pluginDeps[SELECTED_BUNDLE] !== undefined ? [SELECTED_BUNDLE] : [],
  ]
  pkg.dsh = dsh
  writeFileSync(manifestPath, `${JSON.stringify(pkg, undefined, 2)}\n`)

  // Remove leftover package directories from prior scopes: a hoisted
  // node_modules keeps them resolvable even after the manifest drops them,
  // and the loader's row names (package names) would still match.
  const nodeModules = join(profileDir, 'node_modules')
  for (const scope of AISHELL_SCOPES) {
    const scopeDir = join(nodeModules, scope)
    if (!existsSync(scopeDir)) continue
    const current = pluginDeps === undefined ? [] : Object.keys(pluginDeps).filter(n => n.startsWith(scope))
    for (const entry of readdirSync(scopeDir)) {
      const name = `${scope}${entry}`
      if (current.includes(name)) continue
      if (!RETIRED_PLUGIN_HINTS.some(hint => entry === hint)) continue
      // rmTree: a retired plugin row may be a junction (pnpm or a prior
      // bridge); keep the removal total on Electron's Node.
      rmTree(join(scopeDir, entry))
    }
  }
}

/**
 * Bridge the materialized tree's external dependencies into the profile.
 *
 * Packages in the tree (the copied official-tree peers) import external
 * packages (@modelcontextprotocol/client, schemastery is vendored but others
 * are not). Inside the product the asar tree resolves those through its own
 * node_modules; the materialized copy is a node_modules ROOT with only the
 * vendored closure, so from the tree the external imports fail (ESM resolves
 * against the real path of the symlink). Bridge: symlink every profile-level
 * package (the payload's installed set) into the tree's node_modules when the
 * tree does not already provide that name — the tree then resolves external
 * imports the way the asar tree would, and the profile stays authoritative.
 * @param {string} profileDir - Desktop plugin profile directory.
 * @param {string} officialTreeDir - materialized node_modules root.
 * @param {{ closure: ReadonlyArray<{name: string}> }} manifest - payload manifest.
 */
function bridgeTreeExternalDeps(profileDir, officialTreeDir, manifest) {
  const profileModules = join(profileDir, 'node_modules')
  if (!existsSync(officialTreeDir) || !existsSync(profileModules)) return
  for (const entry of manifest.closure ?? []) {
    const name = entry.name
    const inTree = join(officialTreeDir, name)
    if (existsSync(inTree)) continue
    const inProfile = join(profileModules, name)
    if (!existsSync(inProfile)) continue
    mkdirSync(dirnameOf(inTree), { recursive: true })
    // rmTree, not rmSync(force): a stale bridge here can be a broken
    // junction (its profile row was deleted); rmSync skips it silently on
    // Electron's Node and the linkDir below dies EEXIST. rmTree unlinks the
    // reparse point itself; the existsSync guard above keeps this a no-op
    // when nothing is there. A broken link does NOT satisfy existsSync, so
    // a dead bridge re-materializes here instead of being skipped.
    rmTree(inTree)
    linkDir(inProfile, inTree)
  }
}

/**
 * Symlink every manifest peer into the profile's node_modules.
 *
 * pnpm's override mechanism cannot carry pure-peer names (the peer-diamond
 * resolver crashes on them), so only true dependencies link through the
 * workspace. The plugin-declared peers (cordis, dsh-llm, dsh-settings, ...)
 * still need to be resolvable from the profile for plugin imports — the Host
 * resolves them from the shipped tree via its install anchor, and this gives
 * any profile-side resolution the same view: a plain node_modules entry
 * pointing into the materialized tree, exactly where pnpm puts a linked
 * dependency. Idempotent: an existing correct symlink is left alone.
 * @param {string} profileDir - Desktop plugin profile directory.
 * @param {{ peers: ReadonlyArray<{name: string, source: string}> }} manifest - payload manifest.
 * @param {string} officialTreeDir - materialized node_modules root.
 */
function linkManifestPeers(profileDir, manifest, officialTreeDir) {
  const modules = join(profileDir, 'node_modules')
  if (!existsSync(modules) || !existsSync(officialTreeDir)) return
  for (const p of manifest.peers ?? []) {
    const target = join(officialTreeDir, p.name)
    if (!existsSync(target)) continue
    const link = join(modules, p.name)
    if (existsSync(link)) continue
    mkdirSync(dirnameOf(link), { recursive: true })
    linkDir(target, link)
  }
}

/**
 * Build-target → pnpm supportedArchitectures mapping.
 *
 * Mirrors builder/payload/closure.mjs PLATFORM_FOR_TARGET (the trim list),
 * but expressed in the os/cpu pairs pnpm's `supportedArchitectures` reads —
 * the closure uses napi triplets (win32-x64-msvc) to match @napi-rs package
 * suffixes; pnpm narrows on the bare os/cpu a package's own `os`/`cpu` fields
 * declare (the shipped win32-x64-msvc subpackage carries os:["win32"],
 * cpu:["x64"]). The two views must agree on which platform survives or the
 * offline install resolves a subpackage the payload did not ship.
 */
const SUPPORTED_ARCHITECTURES = {
  'win-x64': { os: ['win32'], cpu: ['x64'] },
  'mac-x64': { os: ['darwin'], cpu: ['x64'] },
  'mac-arm64': { os: ['darwin'], cpu: ['x64', 'arm64'] },
  'linux-x64': { os: ['linux'], cpu: ['x64'] },
  'linux-arm64': { os: ['linux'], cpu: ['arm64'] },
}

/** pnpm settings in the official profile shape, plus offline pinning overrides. */
function writeProfileWorkspace(profileDir, manifest, officialTreeDir) {
  const workspacePath = join(profileDir, 'pnpm-workspace.yaml')
  const existing = existsSync(workspacePath) ? readFileSync(workspacePath, 'utf8') : ''
  const lines = ['packages:', '  - .', '', 'nodeLinker: hoisted', 'autoInstallPeers: false']
  // supportedArchitectures: narrow pnpm's resolution of platform-specific
  // optionalDependencies to the build target. The closure generator trims the
  // non-target platform subpackages of @napi-rs/keyring (and any future napi
  // binary) out of the payload — they carry no file: override — so pnpm must
  // be told NOT to resolve them at all. On the bundled pnpm 11.28.5 (base
  // rc.2 bumped it from 11.7, the version the offline-law comments cite), the
  // supply-chain policy check resolves EVERY optionalDependencies entry's
  // registry metadata regardless of the host os/cpu (verified live on an
  // alpha.9 install: a --dry-run fetched all 12 @napi-rs/keyring-* subpackages
  // from registry.npmjs.org, and --offline died ERR_PNPM_NO_OFFLINE_META on
  // the first non-shipped one — keyring-freebsd-x64 — with no stderr, so the
  // error surfaced only as the empty 'Command failed:' the user saw).
  // supportedArchitectures is pnpm's own switch for exactly this: with it set
  // to the target's os/cpu, pnpm skips the non-matching subpackages entirely
  // — no registry fetch, no metadata mirror needed, the offline install
  // resolves the same 43 packages a fresh HOME would (dry-run verified: 43
  // resolved, 0 downloaded, exit 0, supply-chain check PASS in 46ms).
  // macOS keeps both arches so a universal .app resolves on either host the
  // dmg is run on; Linux x64/arm64 and Windows x64 pin their single arch.
  const arch = SUPPORTED_ARCHITECTURES[manifest.target]
  if (arch !== undefined) {
    lines.push('', `supportedArchitectures:`, `  os:`, ...arch.os.map(o => `    - ${o}`), `  cpu:`, ...arch.cpu.map(c => `    - ${c}`))
  }
  lines.push('', 'overrides:')
  for (const [name, spec] of Object.entries(manifest.overrides ?? {})) {
    lines.push(`  ${JSON.stringify(name)}: ${JSON.stringify(spec)}`)
  }
  // The @deepseek-ai/* domain: link into the packaged official tree so the
  // Host's install-anchor BFS resolves them to the shipped version (no
  // dual-version split, plan §2.2 / R15).
  for (const p of manifest.peers ?? []) {
    // Only true dependencies may ride the override mechanism: pnpm's peer-diamond
    // resolver crashes ('Cannot convert undefined or null to object') when an
    // override targets a name that is a pure peer and never a dependency edge
    // (cordis, dsh-llm). Those resolve in the Host from the shipped tree; the
    // profile gets them as direct node_modules symlinks after install instead
    // (linkManifestPeers).
    if (p.source !== 'official-tree') continue
    const target = join(officialTreeDir, p.name)
    if (!existsSync(target)) continue
    lines.push(`  ${JSON.stringify(p.name)}: ${JSON.stringify('link:' + target)}`)
  }
  // Keep settings the official profile template carries that we must not lose
  // (allowBuilds etc. are re-added by official migrations when needed).
  const allowBuilds = /^allowBuilds:/m.exec(existing)
  if (allowBuilds !== null) {
    lines.push('', ...existing.slice(allowBuilds.index).trimEnd().split('\n'))
  }
  writeFileSync(workspacePath, `${lines.join('\n')}\n`)
}

function writeStamp(stampPath, digest) {
  const previous = safeJson(stampPath)
  writeFileSync(stampPath, `${JSON.stringify({
    digest,
    installedAt: new Date().toISOString(),
    ...(previous?.lastGoodDigest !== undefined ? { lastGoodDigest: previous.lastGoodDigest } : {}),
  }, undefined, 2)}\n`, { mode: 0o600 })
}

function safeJson(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return undefined }
}

/**
 * Profile-local preinstall lock — same mechanism class as the desktop seam's
 * profiles/desktop/lock (apps/desktop/src/project-manager.ts): exclusive
 * create, holder pid inside, stale holders taken over after a wait. Serializes
 * concurrent first-runs of the CLI guard (two terminals racing `aishell web`).
 * The D5 seam calls preinstall inside the official applyRelease lock, which
 * already excludes other desktop writers; this lock additionally excludes
 * guard-vs-guard and guard-vs-desktop on the same profile.
 *
 * Lock file location: the profiles/ parent directory, NOT inside the profile
 * itself — the profile directory may not exist yet (fresh-home guard run),
 * and official profile flows rewrite profile contents but never the parent.
 * @param {string} profileDir - profile about to be written.
 * @param {(line: string) => void} log - progress sink.
 * @param {() => Promise<T>} body - critical section.
 * @template T
 */
async function withProfileLock(profileDir, log, body) {
  const profilesDir = join(profileDir, '..')
  mkdirSync(profilesDir, { recursive: true })
  const lockPath = join(profilesDir, `.${basenameOf(profileDir)}${LOCK_FILENAME}`)
  let descriptor
  // Exclusive create; a collision means another preinstaller holds it.
  // The wait is bounded: a reused pid (stale lock whose number now belongs
  // to an unrelated long-lived process) must not hang every future
  // invocation — after LOCK_WAIT_LIMIT_MS the lock is treated as stale
  // (the stamp law makes a half-written profile self-healing, so a forced
  // takeover is safe; same trade the desktop's own lock makes).
  const LOCK_WAIT_LIMIT_MS = 60_000
  const waitStart = Date.now()
  while (true) {
    try {
      descriptor = openSync(lockPath, 'wx', 0o600)
      break
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      // Holder check: a pid that no longer exists means a crashed run —
      // take over (the stamp law makes a half-written profile
      // self-healing on the next pass, so takeover is safe). A live pid
      // means genuine concurrency — wait for it to finish.
      // process.kill(pid, 0) throws ESRCH for a dead pid (signal 0 is a
      // pure existence probe, but Node surfaces missing pids as an error),
      // so liveness = "did not throw". The read can also lose a race with
      // the holder releasing between our openSync(EEXIST) and the read:
      // ENOENT means the lock is gone — retry the create immediately.
      let holder = NaN
      try { holder = Number.parseInt(readFileSync(lockPath, 'utf8').trim(), 10) } catch { continue }
      let alive = false
      try { if (Number.isInteger(holder)) process.kill(holder, 0); alive = true } catch { alive = false }
      if (alive && Date.now() - waitStart < LOCK_WAIT_LIMIT_MS) {
        await sleep(500)
        continue
      }
      if (alive) log(`aishell preinstall: profile lock held (${holder}) past ${LOCK_WAIT_LIMIT_MS / 1000}s — taking over`)
      // Stale (crashed holder, unreadable content, or waited out):
      // unlink and retry once.
      try { unlinkSync(lockPath) } catch { /* raced another takeover — loop handles it */ }
    }
  }
  try {
    writeFileSync(descriptor, `${process.pid}\n`)
    return await body()
  } finally {
    // Idempotent release: an already-removed path (takeover by a later run
    // after our own crash) is tolerated.
    try { unlinkSync(lockPath) } catch { /* already gone */ }
    try { closeSync(descriptor) } catch { /* already closed */ }
  }
}

/** Basename helper (kept dependency-free; node:path's basename via dirname only was awkward). */
function basenameOf(p) { return p.split(/[\\/]/).filter(Boolean).pop() ?? p }

/** Promise sleep for lock waits. */
function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)) }

/**
 * The official optional bundle that carries the custom plugin indexes UI
 * (the Plugins page's Discover tab + the plugin-market Host service). The
 * distribution selects it by default on the desktop profile so the Discover
 * tab ships with the AI Shell public index preconfigured — the user can
 * still turn it off in the UI (the selection is a default, never a lock;
 * see ensureMarketDefault for the opt-out state machine).
 */
const MARKET_BUNDLE = '@deepseek-ai/dsh-experimental-plugin-market-bundle'

/** The AI Shell public plugin index the Discover tab ships preconfigured with. */
const MARKET_INDEX_URL = 'https://public.aishell.openbuildlab.com/dsh/plugins/index.json'

/**
 * The plugin-market Host entry's own package name. The loader checks a
 * patch row's `name` against the entry's name when the row carries one
 * (applyPatches: a mismatching name row is skipped with a warn), and the
 * official settings persistence (configEditor.edit) writes rows with
 * `{id, name, config}` — so a row with THIS name (or no name) is the
 * plugin-market entry's row; a same-id row naming another plugin is
 * foreign data this writer never reads and never touches.
 */
const MARKET_PLUGIN_NAME = '@deepseek-ai/dsh-plugin-market'

/**
 * The profile patch-layer row that seeds the plugin-market service's
 * `indexes` config (the official entry id from the bundle's own
 * cordis.patch.yml insert row; the config key is the plugin's volatile
 * `indexes` array — verified against packages/boot/plugin-market Config).
 */
const MARKET_ROW = '- id: plugin-market\n'
  + '  config:\n'
  + '    indexes:\n'
  + `      - ${MARKET_INDEX_URL}\n`

/**
 * The state-machine version this writer understands. A profile without
 * `dsh.profile.pluginMarketState === 2` is LEGACY (written by the 0.0.8 v1
 * writer or by a pre-feature release): its first launch on this code
 * migrates by defaulting the bundle ON once, regardless of any legacy
 * `user-off` marker EXCEPT the repair signature (see REPAIR_LEGACY_USER_OFF).
 * Versioning is what lets migration treat legacy markers as "no statement"
 * without ever re-fighting a versioned user choice.
 */
const MARKET_STATE_VERSION = 2

/**
 * Owner decision (2026-11-23): repair the 0.0.8 field bug's victims. The
 * v1 writer recorded `user-off` from a premise its own field evidence
 * falsified (a settings row can predate the writer — official
 * configEditor.edit persistence, not our seed), so a legacy `user-off`
 * whose effective row holds an EMPTY indexes list is the bug's signature
 * (v1 only ever wrote user-off when a row existed; the row it saw was
 * stale 0.0.7 settings data). Repair once: default ON, seed the URL into
 * the empty list. Every other legacy user-off shape (no row, non-empty
 * user list, our exact seed row) is a real opt-out — respected, state
 * upgraded in place. The accepted ambiguity: a user who genuinely emptied
 * the list and then turned the bundle off pre-v2 is indistinguishable —
 * repaired once, they can re-disable and the versioned state keeps it.
 */
const REPAIR_LEGACY_USER_OFF = true

/** Whether a profile directory is a web-form profile (the market-default
 * target): the compositions that mount the web-app client — the desktop
 * profile and the web CLI profile (the same web-form class the
 * harness-dev-context row gates on). acp/sdk are stdio-protocol forms
 * with no plugin-manager UI and stay out. */
function isWebFormProfile(profileDir) {
  const name = basename(profileDir)
  return name === 'desktop' || name === 'web'
}

/**
 * All top-level plugin-market row blocks in the patch layer, in file order
 * (the loader applies rows in array order, later rows overriding earlier
 * keys — last-wins; configEditor.edit uses findLastIndex the same way).
 * Insert-group rows (`- insert:` with a nested `- id: plugin-market`)
 * never count: their ids belong to the INSERT list's entries, not to a
 * top-level override row, and the loader treats them as a different patch
 * kind entirely.
 * @param {string} text - the patch-layer text.
 * @returns {{ text: string, name: string | undefined }[]} every matching
 *   top-level row block with its row-level `name`, in file order.
 */
function marketRowsOf(text) {
  const rows = []
  let i = 0
  while (i < text.length) {
    const lineEnd = text.indexOf('\n', i) + 1 || text.length
    const line = text.slice(i, lineEnd)
    const idMatch = /^- id:\s*(\S+)\s*$/.exec(line)
    if (idMatch !== null && idMatch[1] === 'plugin-market') {
      let j = lineEnd
      while (j < text.length && !/^- /.test(text.slice(j, j + 2))) {
        j = text.indexOf('\n', j) + 1 || text.length
      }
      rows.push({ text: text.slice(i, j), name: rowEntryName(text.slice(i, j)) })
      i = j
      continue
    }
    i = lineEnd
  }
  return rows
}

/**
 * The row-level `name` of one row block — a `name:` line at the block's own
 * child indent (the two spaces under `- id:`), never a `name` key nested
 * deeper inside config (a plugin's own config field named "name" is not the
 * row's entry name; the loader reads the name from the row level only).
 * Unparseable values (a block scalar, a flow continuation) read as
 * undefined and the caller treats the row as foreign-shaped — conservative:
 * a row we cannot prove is ours-marked is never touched.
 * @param {string} block - one row block from marketRowsOf.
 * @returns {string | undefined} the row's name, or undefined when absent.
 */
function rowEntryName(block) {
  for (const line of block.split('\n')) {
    const match = /^  name:\s*(.*?)\s*$/.exec(line)
    if (match === null) continue
    // A non-empty value must be a plain quoted or bare scalar on this line;
    // anything else (block scalar marker, expression) is not a readable name.
    if (match[1] === '' || match[1] === '|' || match[1] === '>') return undefined
    const value = match[1].replace(/^['"]|['"]$/g, '')
    return value
  }
  return undefined
}

/**
 * Whether a plugin-market row block is still exactly the one this writer
 * appends (MARKET_ROW modulo CRLF and trailing blank lines). A block whose
 * indexes list differs carries user data (a Discover edit rewrites this
 * same row through the official save path) — conservative clobber-guard:
 * never touch it, even when it is an orphan.
 * @param {string | undefined} row - the row block, or undefined when absent.
 * @returns {boolean} true when the block is our canonical row.
 */
function rowIsOurs(row) {
  if (row === undefined) return false
  const normalize = (text) => text.replace(/\r\n/g, '\n').replace(/\n+$/, '')
  return normalize(row) === normalize(MARKET_ROW)
}

/**
 * The market-bundle default decision for one launch — the v2 state machine
 * (2026-11-23, the 0.0.8 field defect fix). One function, two call sites
 * (skip path, install path), never a second implementation.
 *
 * The row-never-evidence law (the 0.0.8 field defect): a plugin-market ROW
 * is ordinary official settings data — configEditor.edit persists
 * `{id, name, config}` rows the writer never saw, and such rows predate the
 * writer entirely (the 0.0.7 era). A row therefore proves NOTHING about
 * user intent; the manifest marker alone is the opt-out memory, and the
 * state version gates which semantics own the profile:
 *
 *   A   bundle ON: heal-missing only (append the seed when NO effective row
 *       exists; an existing row belongs to the user after first
 *       composition). Legacy first-touch also FILLS an empty effective
 *       indexes list once (0.0.7-era settings row `{id, name, indexes: []}`
 *       — the row shape survives, only its empty list is expanded).
 *   B   off + versioned user-off: settled — stays off, ours-orphan rows
 *       removed, user rows kept, no re-select, ever.
 *   C   off + versioned defaulted + not recovered: the user just turned it
 *       off (selectBundle(false) is the only writer that drops the bundle)
 *       — record `user-off` with NO row requirement (the 0.0.8 v1 required
 *       a row and missed the rowless disable entirely), remove ours-orphans.
 *   D   off + any marker + recovered: the structural recovery shape —
 *       re-select (recovery heal; the marker defaulted means no user
 *       statement stands against it; a VERSIONED user-off wins before D
 *       and keeps the bundle out).
 *   L   off + legacy + not the repair signature: migration — default ON
 *       once (legacy markers are "no statement", the 0.0.8 v1's user-off
 *       was recorded on a falsified premise), seed/fill as needed.
 *   Lr  off + legacy user-off + EMPTY-list effective row (REPAIR_LEGACY_
 *       USER_OFF): the 0.0.8 bug's exact signature — repair ON, fill the
 *       empty list, marker → defaulted, once.
 *
 * Effective row (last-wins, matching the loader's application order): the
 * LAST top-level plugin-market row whose name is absent or equals
 * MARKET_PLUGIN_NAME. A same-id row naming another plugin is foreign — the
 * loader skips it with a name-mismatch warn, so it is never read and never
 * touched.
 *
 * The marker and state live in `<profile>/package.json` at
 * `dsh.profile.pluginMarket` / `dsh.profile.pluginMarketState`; every
 * official manifest writer spread-copies dsh.profile (verified:
 * selectBundle, writeProfileBundles, sanitizeProfile, configEditor), so
 * both survive every official write path including crash recovery.
 *
 * @param {string} profileDir - the profile directory the guard targets.
 * @param {{ recovered?: boolean }} options - the structural recovery flag
 *   computed at preinstallLocked entry (profile readable && the product
 *   aggregate deselected).
 * @returns {{ select: boolean, writeRow: boolean, seedEmptyRow: boolean,
 *   removeRow: boolean, setMarker: 'defaulted' | 'user-off' | null,
 *   writeState: number | null, bundles: string[], marker: string | undefined,
 *   row: string | undefined, rows: {text: string}[], legacy: boolean,
 *   recovered: boolean, repairedLegacyUserOff: boolean }}
 *   the launch's decision; setMarker/writeState name the manifest
 *   transitions to write (writeState deferred to W1b when a row write is
 *   pending — see ensureMarketDefault).
 */
export function marketSelection(profileDir, options = {}) {
  const recovered = options?.recovered === true
  const manifest = safeJson(join(profileDir, 'package.json')) ?? {}
  const profile = manifest?.dsh?.profile ?? {}
  const bundles = Array.isArray(profile?.bundles) ? [...profile.bundles] : []
  const marker = profile?.pluginMarket === 'user-off' || profile?.pluginMarket === 'defaulted'
    ? profile.pluginMarket
    : undefined
  const legacy = profile?.pluginMarketState !== MARKET_STATE_VERSION
  const layer = existsSync(join(profileDir, 'cordis.patch.yml'))
    ? readFileSync(join(profileDir, 'cordis.patch.yml'), 'utf8')
    : ''
  const rows = marketRowsOf(layer)
  const effectiveRows = rows.filter(entry => entry.name === undefined || entry.name === MARKET_PLUGIN_NAME)
  const row = effectiveRows.length > 0 ? effectiveRows[effectiveRows.length - 1] : undefined
  const rowHasEmptyIndexes = row !== undefined && emptyIndexesOf(row.text) !== undefined
  // The 0.0.8 bug signature: a legacy user-off the v1 writer recorded from
  // a row that was actually stale 0.0.7 settings data — its indexes list is
  // still empty (the user never configured sources; v1 only ever recorded
  // user-off when a row existed, and a real Discover user would carry a
  // non-empty list).
  const repairedLegacyUserOff = legacy && marker === 'user-off'
    && REPAIR_LEGACY_USER_OFF && rowHasEmptyIndexes
  const base = {
    bundles,
    marker,
    row: row?.text,
    rows: rows.map(entry => ({ text: entry.text })),
    legacy,
    recovered,
    repairedLegacyUserOff,
    writeState: legacy ? MARKET_STATE_VERSION : null,
  }
  // State A — bundle ON: keep, heal-missing, legacy first-touch fills empty.
  if (bundles.includes(MARKET_BUNDLE)) {
    return {
      ...base,
      select: false,
      writeRow: effectiveRows.length === 0,
      seedEmptyRow: legacy && rowHasEmptyIndexes,
      removeRow: false,
      setMarker: marker === 'defaulted' ? null : 'defaulted',
    }
  }
  // User-off, real (versioned) or legacy-and-not-repaired: stay off. A
  // legacy user-off outside the repair signature is a real opt-out —
  // respected, the state upgrade below marks the respect versioned.
  if (marker === 'user-off' && !repairedLegacyUserOff) {
    return {
      ...base,
      select: false,
      writeRow: false,
      seedEmptyRow: false,
      removeRow: rows.some(entry => rowIsOurs(entry.text)),
      setMarker: null,
      writeState: legacy ? MARKET_STATE_VERSION : null,
    }
  }
  // Lr — the repair shape and legacy-defaulting share the migration body:
  // legacy profiles (with or without a marker) migrate ON once.
  if (legacy) {
    return {
      ...base,
      select: true,
      writeRow: effectiveRows.length === 0,
      seedEmptyRow: rowHasEmptyIndexes,
      removeRow: false,
      setMarker: 'defaulted',
    }
  }
  // D — versioned + recovered: re-select (the recovery heal). Only marker
  // 'defaulted' reaches here — a versioned user-off returned above.
  if (recovered) {
    return {
      ...base,
      select: true,
      writeRow: effectiveRows.length === 0,
      seedEmptyRow: false,
      removeRow: false,
      setMarker: 'defaulted',
    }
  }
  // C — versioned, off, not recovered, marker defaulted: the user's UI
  // disable (no row requirement — the rowless disable is the 0.0.8 v1's
  // blind side). Record the choice permanently.
  return {
    ...base,
    select: false,
    writeRow: false,
    seedEmptyRow: false,
    removeRow: rows.some(entry => rowIsOurs(entry.text)),
    setMarker: 'user-off',
  }
}

/**
 * The `indexes:` key of a row block's own config map, when it holds an
 * EMPTY list — the config map's children are indented exactly two spaces
 * deeper than the config key itself (never a block-scalar or nested-map
 * occurrence, which is user text this writer never touches).
 * @param {string} block - one row block from marketRowsOf.
 * @returns {{ lineIndex: number, inline: boolean } | undefined} the split
 *   index of the empty `indexes:` line and whether the value sits inline
 *   (`indexes: []`), or undefined when the row does not carry an empty
 *   config-level indexes list.
 */
function emptyIndexesOf(block) {
  const lines = block.split('\n')
  // The config map's own indent: the first `  config:` line's children sit
  // at 4 spaces. Rows without a config map have no indexes to fill.
  let configIndent = -1
  for (let i = 0; i < lines.length; i += 1) {
    const match = /^(\s*)config:\s*$/.exec(lines[i])
    if (match !== null) { configIndent = match[1].length + 2; break }
  }
  if (configIndent < 0) return undefined
  const key = ` `.repeat(configIndent)
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    // Block scalars (`key: |`, `key: >`) swallow every deeper-indented
    // line as USER TEXT: an `indexes: []` that happens to sit at the
    // config child indent inside one is never a seed target. Skip the
    // whole scalar body — anything at a deeper indent until the file
    // returns to this level or shallower.
    const scalarStart = new RegExp(`^${key}\\S+\\s*[|>]`).exec(line.replace(/\r$/, ''))
    if (scalarStart !== null) {
      i += 1
      while (i < lines.length) {
        const body = lines[i].replace(/\r$/, '')
        // Template regex, never a literal: `/\s{${…}}/` as a literal is dead
        // text (never matches an indent) and the scalar body leaks out to
        // the indexes matchers below — a user note at the config-child
        // indent then gets REWRITTEN into a seed list (live-reproduced in
        // review). The body is swallowed while it sits deeper than the
        // config map's own indent.
        if (body !== '' && !new RegExp(`^\\s{${configIndent + 1}}`).test(body)) break
        i += 1
      }
      continue
    }
    // The indexes key at the config map's own indent only. `indexes: []`
    // (inline empty) or `indexes:` with nothing after it (block empty —
    // the next line is not a list item at this indent or deeper).
    const inline = new RegExp(`^${key}indexes:\\s*\\[\\s*\\]\\s*(#.*)?$`).exec(line.replace(/\r$/, ''))
    if (inline !== null) return { lineIndex: i, inline: true }
    const bare = new RegExp(`^${key}indexes:\\s*(#.*)?$`).exec(line.replace(/\r$/, ''))
    if (bare !== null) {
      // Block-empty: nothing list-like follows at a child indent before the
      // row block's next shallower line. Blank lines and comment lines may
      // legally sit between a block key and its first list item (YAML allows
      // both), so the probe walks PAST them to the next content line — a
      // one-line look would misread a commented, populated list as empty and
      // fill a user list (live-reproduced: `indexes:` + `# user comment` +
      // items got the seed URL spliced ahead of the user's items). The
      // FIRST content line then decides: a list item means the list is
      // populated (never touched); anything DEEPER-indented that is not a
      // list item means the key's value is a nested map/scalar, not a list
      // at all — user data, never touched (filling a list item beside a map
      // key would produce invalid YAML); only a line at the key's indent or
      // shallower proves the list truly empty.
      const childItemRe = new RegExp(`^\\s{${configIndent + 2}}-`)
      const deeperRe = new RegExp(`^\\s{${configIndent + 1}}`)
      let j = i + 1
      while (j < lines.length) {
        const probe = lines[j].replace(/\r$/, '')
        if (probe.trim() === '' || probe.trim().startsWith('#')) { j += 1; continue }
        if (childItemRe.test(probe)) return undefined   // the list continues: NOT empty
        if (deeperRe.test(probe)) return undefined      // a nested map/scalar value: NOT an empty list
        break                                            // back at/below the key's indent: the list is over
      }
      return { lineIndex: i, inline: false }
    }
    i += 1
  }
  return undefined
}

/**
 * Expand a row block's EMPTY config-level `indexes` list into the seeded
 * URL list (the fill rule: only an empty list, only during legacy migration
 * or first default-on). Every other byte is preserved: the row's own EOL
 * style, comments (inline ones beside the key included), other config
 * keys, the `name` field.
 * @param {string} block - the effective row block with an empty list.
 * @returns {string} the row block with the URL list expanded.
 */
function fillEmptyIndexes(block) {
  const target = emptyIndexesOf(block)
  if (target === undefined) return block
  const lines = block.split('\n')
  const crlf = /\r\n/.test(block)
  const keyLine = lines[target.lineIndex]
  // Preserve anything trailing on the key line after the empty value —
  // comments the user wrote beside their empty list.
  const trailingMatch = /^(.*?indexes:\s*(?:\[\s*\])?)\s*(#.*)?$/.exec(keyLine.replace(/\r$/, ''))
  const trailing = trailingMatch?.[2] ?? ''
  const itemIndent = ' '.repeat((/^(\s*)/.exec(keyLine)?.[1] ?? '').length + 2)
  const expanded = `${keyLine.replace(/\r$/, '').replace(/indexes:\s*(\[\s*\])?\s*(#.*)?$/, `indexes:${trailing === '' ? '' : ` ${trailing}`}`)}`
    + `${crlf ? '\r\n' : '\n'}${itemIndent}- ${MARKET_INDEX_URL}${crlf ? '\r' : ''}`
  lines.splice(target.lineIndex, 1, expanded)
  return lines.join('\n')
}

/**
 * Append the canonical seed row using the file's own EOL (the shared
 * appendRowBlock is LF-only by byte contract — the compliance and prompt
 * writers' idempotence compares LF against on-disk bytes, so widening the
 * shared helper would make them rewrite a CRLF layer every launch; this
 * writer owns its own append instead).
 * @param {string} text - the layer text so far (may lack a trailing EOL).
 * @param {string} row - the row block, LF-terminated.
 * @returns {string} text with the row appended on its own line, in the
 *   file's own EOL style.
 */
function appendMarketRow(text, row) {
  const eol = /\r\n/.test(text) ? '\r\n' : '\n'
  const rowText = row.replace(/\n/g, eol)
  const prefix = text.length === 0 ? '' : text.endsWith('\n') ? '' : eol
  return text + prefix + rowText
}

/**
 * Remove every ours-byte row from the layer (the orphan rule: an
 * id-targeted row whose entry is absent warns at boot — the layer stays
 * minimal and the log silent). Only rows byte-equal to MARKET_ROW
 * (CRLF-tolerant) are removed; user rows, named rows, commented rows all
 * stay. When nothing but comments remains, a column-0 `[]` keeps the file
 * a valid YAML sequence (the empty layer is what the official template
 * ships).
 * @param {string} text - the layer text.
 * @returns {string} the layer text without ours rows.
 */
function removeOursRows(text) {
  let out = ''
  let i = 0
  while (i < text.length) {
    const lineEnd = text.indexOf('\n', i) + 1 || text.length
    const line = text.slice(i, lineEnd)
    const idMatch = /^- id:\s*(\S+)\s*$/.exec(line)
    if (idMatch !== null && idMatch[1] === 'plugin-market') {
      let j = lineEnd
      while (j < text.length && !/^- /.test(text.slice(j, j + 2))) {
        j = text.indexOf('\n', j) + 1 || text.length
      }
      const block = text.slice(i, j)
      if (rowIsOurs(block)) {
        i = j
        continue
      }
      out += block
      i = j
      continue
    }
    out += line
    i = lineEnd
  }
  // The surgery may have emptied the sequence: a file left holding only
  // comments (and/or the template's bare column-0 `[]`, which never counts
  // as content) must stay a valid YAML array. Comments are PRESERVED (the
  // official template's header is user text) and a column-0 `[]` is
  // appended when the file carries none — never a wholesale replace.
  const contentLines = out.split('\n').filter(line => {
    const trimmed = line.replace(/\r$/, '').trim()
    return trimmed !== '' && trimmed !== '[]' && !trimmed.startsWith('#')
  })
  if (contentLines.length > 0) return out
  if (out === '') return '[]\n'
  if (/^\[\][ \t]*\r?$/m.test(out)) return out
  const crlf = /\r\n/.test(out)
  const eol = crlf ? '\r\n' : '\n'
  const tail = out.endsWith(eol) || (crlf === false && out.endsWith('\n')) ? '' : eol
  return `${out}${tail}[]${eol}`
}

/**
 * Whether the patch layer is a hand-written NON-EMPTY top-level flow
 * sequence (`[ ... ]` on column 0): a block row appended after one would
 * produce invalid YAML. Fail-open — never append into such a layer.
 * @param {string} text - the layer text.
 * @returns {boolean} true when the layer is a non-empty flow sequence.
 */
function isFlowSequenceLayer(text) {
  for (const line of text.split('\n')) {
    const trimmed = line.replace(/\r$/, '').trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    return /^\[.+\]\s*$/.test(trimmed)
  }
  return false
}

/**
 * Default the official plugin-market bundle ON in the desktop profile with
 * the public index source preconfigured (2026-11-23). Runs on EVERY launch —
 * skip path included — inside the existing patch-layer heal chain, so the
 * profile already in the field converges on the first launch after the
 * upgrade carries this writer (existing users, not only fresh installs).
 *
 * Write order (the half-converged-state law, v2): W1 manifest FIRST — a
 * manifest that cannot be parsed or written must leave the layer untouched
 * (writing the layer first would strand a seeded row beside an unwritten
 * selection). W1 carries bundle + marker; the state version is DEFERRED
 * (W1b) whenever W2 still owes a row write (seed or fill): if the row write
 * fails, the next launch must still see LEGACY and retry, not a versioned
 * profile with a missing or empty row that v2 semantics would then leave
 * forever unfilled. State=2 writes only after W2 succeeds.
 *
 * All three writes are content-compare guarded (a converged launch writes
 * nothing and logs nothing — the log-position law).
 *
 * Web-form profiles only (basename 'desktop' or 'web'): the plugin
 * manager UI is a web-app surface, so the desktop profile and the web
 * CLI profile both take the default. The acp/sdk CLI profiles are
 * stdio-protocol forms with no plugin-manager UI and stay untouched.
 *
 * Fail-open, belt-and-braces: the call sites already sit inside a try/catch
 * heal chain, but this body swallows its own errors too — a broken manifest
 * or unwritable layer logs one line and the launch continues. Never throws.
 *
 * @param {string} profileDir - the profile directory the guard targets.
 * @param {(line: string) => void} log - preinstall logger (tamper evidence).
 * @param {{ recovered?: boolean }} options - the structural recovery flag
 *   computed at preinstallLocked entry (see marketSelection, State D).
 */
export function ensureMarketDefault(profileDir, log, options = {}) {
  try {
    if (!isWebFormProfile(profileDir)) return
    const manifestPath = join(profileDir, 'package.json')
    const patchPath = join(profileDir, 'cordis.patch.yml')
    if (!existsSync(manifestPath)) {
      // A web-form profile with no package.json is broken (the install path
      // always has one by the time it calls here); never create one — the
      // official initProfile owns that file's creation.
      log('aishell preinstall: market default skipped (no profile manifest)')
      return
    }
    const decision = marketSelection(profileDir, options)
    let changed = false
    // Manifest container guards (the v2 hardening): a root that is not a
    // JSON object, or dsh/profile containers that are not objects, are
    // normalized — never spread into character keys, never written past.
    // A non-object root throws and lands in this function's fail-open
    // catch: the layer stays untouched (the W1-first law).
    const writeMarketManifest = (mutate, addBundle) => {
      const raw = readFileSync(manifestPath, 'utf8')
      const pkg = JSON.parse(raw)
      if (pkg === null || typeof pkg !== 'object' || Array.isArray(pkg)) {
        throw new Error('profile manifest must hold a JSON object')
      }
      const dsh = pkg.dsh !== null && typeof pkg.dsh === 'object' && !Array.isArray(pkg.dsh) ? pkg.dsh : {}
      const profile = dsh.profile !== null && typeof dsh.profile === 'object' && !Array.isArray(dsh.profile) ? dsh.profile : {}
      pkg.dsh = { ...dsh, profile: { ...profile } }
      if (addBundle && !(Array.isArray(pkg.dsh.profile.bundles) && pkg.dsh.profile.bundles.includes(MARKET_BUNDLE))) {
        // Array guard mirrors the decision side's read (a half-written or
        // hand-edited manifest can carry a non-array bundles value; spreading
        // a string would explode it into per-character entries and persist
        // the corruption instead of failing loud on the next read).
        pkg.dsh.profile.bundles = [...(Array.isArray(pkg.dsh.profile.bundles) ? pkg.dsh.profile.bundles : []), MARKET_BUNDLE]
      }
      mutate(pkg.dsh.profile)
      // Same serialization as writeProfileManifest (2-space JSON + trailing
      // newline) so a converged profile never flip-flops between formats.
      const next = `${JSON.stringify(pkg, undefined, 2)}\n`
      if (next === raw) return false
      writeFileSync(manifestPath, next)
      return true
    }
    // W1: bundle + marker (+ state only when no row write is pending).
    const rowWritePending = decision.writeRow || decision.seedEmptyRow
    const stateNow = rowWritePending ? null : decision.writeState
    if (decision.select || decision.setMarker !== null || stateNow !== null) {
      changed = writeMarketManifest(profile => {
        if (decision.setMarker !== null) profile.pluginMarket = decision.setMarker
        if (stateNow !== null) profile.pluginMarketState = stateNow
      }, decision.select) || changed
    }
    // W2: the layer write — seed append / empty-fill / ours-orphan removal.
    let rowWriteDone = false
    if (existsSync(patchPath) || decision.writeRow) {
      const onDisk = existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : ''
      let next = onDisk
      if (decision.removeRow) {
        next = removeOursRows(onDisk)
      } else if (decision.writeRow) {
        if (isFlowSequenceLayer(onDisk)) {
          // Fail-open: a block row appended after a flow sequence is
          // invalid YAML — skip the seed, log it, keep the user's layer.
          log('aishell preinstall: market seed skipped (top-level flow-sequence patch layer)')
        } else {
          // The official template's bare column-0 `[]` must not survive a
          // seed (rows after it are invalid YAML — the same strip
          // writeCompliancePatch performs; an indented `[]` inside a
          // scalar is user text and never matches column 0).
          next = appendMarketRow(onDisk.replace(/^\[\][ \t]*\r?$/m, ''), MARKET_ROW)
        }
      } else if (decision.seedEmptyRow) {
        // Fill the EFFECTIVE row only (the decision already proved it holds
        // an empty config-level list). Slice by the block's exact character
        // offsets — never String.replace, whose `$`-sequence semantics and
        // first-match-only behavior are both wrong for this surgery.
        const rows = marketRowsOf(onDisk)
          .filter(entry => entry.name === undefined || entry.name === MARKET_PLUGIN_NAME)
        const effective = rows.length > 0 ? rows[rows.length - 1] : undefined
        if (effective !== undefined) {
          const start = onDisk.indexOf(effective.text)
          const filled = fillEmptyIndexes(effective.text)
          if (start >= 0 && filled !== effective.text) {
            next = onDisk.slice(0, start) + filled + onDisk.slice(start + effective.text.length)
          }
        }
      }
      if (next !== onDisk) {
        writeFileSync(patchPath, next)
        changed = true
        rowWriteDone = true
      }
    }
    // W1b: the deferred state stamp — only after a pending row write
    // converged (the write-order law above).
    if (rowWritePending && rowWriteDone) {
      changed = writeMarketManifest(profile => {
        profile.pluginMarketState = MARKET_STATE_VERSION
      }, false) || changed
    }
    // Tamper-evidence law (log honesty): exactly one line when anything
    // changed, zero on a converged launch, and every line names the action
    // the run ACTUALLY took — one branch per decision shape (a State A
    // row re-seed selects nothing; a State B orphan cleanup runs while the
    // bundle is OFF; a repair migration restores what the 0.0.8 writer
    // wrongly recorded). Field triage reads these lines.
    if (changed) {
      if (decision.repairedLegacyUserOff) {
        log('aishell preinstall: market default restored (legacy user-off marker repaired)')
      } else if (decision.setMarker === 'user-off') {
        log('aishell preinstall: market bundle user-off recorded (default not re-applied)')
      } else if (decision.removeRow) {
        log('aishell preinstall: market bundle stays off — ours-orphan row removed (user-off already recorded)')
      } else if (decision.legacy && decision.marker === 'user-off') {
        // A legacy user-off outside the repair signature is a REAL opt-out:
        // respected (never re-selected), the state upgrade makes the
        // respect versioned from here on.
        log('aishell preinstall: market bundle stays off (legacy user-off respected; state upgraded)')
      } else if (decision.select && decision.recovered) {
        log('aishell preinstall: market default restored after recovery (plugin-market bundle selected)')
      } else if (decision.select && (decision.writeRow || decision.seedEmptyRow)) {
        log('aishell preinstall: market default on (plugin-market bundle selected, index seeded)')
      } else if (decision.select) {
        log('aishell preinstall: market default on (plugin-market bundle selected)')
      } else if (decision.seedEmptyRow) {
        log('aishell preinstall: market index seeded into the existing empty source list')
      } else if (decision.writeRow) {
        log('aishell preinstall: market seed row re-appended (plugin-market bundle stays selected)')
      } else {
        // The remaining write is the manifest normalize (the marker or the
        // state stamp) on a bundle that is already ON.
        log('aishell preinstall: market marker recorded (plugin-market bundle on)')
      }
    }
  } catch (error) {
    // Fail-open: the market default must never block a launch.
    log(`aishell preinstall: market default failed (launch continues) — ${String(error.message).split('\n')[0]}`)
  }
}

/**
 * The spec the profile manifest carries for a payload plugin — the single
 * source for both the write path (writeProfileManifest's input) and the
 * health check's expectation. Tests import this helper instead of
 * hand-writing the literal, so a format change flips the tests with it
 * instead of silently flipping the drift verdict (the hand-written-twin
 * lesson).
 * @param {string} file - payload tgz filename from the payload manifest.
 * @returns {string} the file: spec the manifest must carry.
 */
export function payloadSpec(file) {
  return `file:./aishell-payload/${file}`
}

/**
 * Health check (plan §2.2): names of aishell-scope dependencies whose spec
 * no longer matches the payload's file: declaration. The authoritative
 * location is the manifest's `devDependencies` (market-proof layout,
 * 2026-11-09 — see writeProfileManifest); a manual `dsh plugin add` leaves a
 * registry range (`^0.0.1`, `latest`, …) where the payload pinned
 * `file:./aishell-payload/<tgz>`, and the verified combination is the
 * release, so the next launch reinstalls. Absent entries count as drift too
 * (the plugin was removed — the reinstall path rewrites the full set). An
 * aishell row found in `dependencies` is the 0.0.3-and-older layout and
 * counts as drift as well: the reinstall migrates the row into
 * `devDependencies`, which is what keeps the market's dependency-enumerating
 * surface blind to the product set after an upgrade.
 * @param {Record<string, unknown>} profile - parsed profile package.json.
 * @param {{ plugins: ReadonlyArray<{name: string, file: string}> }} manifest - payload manifest.
 * @returns {string[]} drifted package names; empty when the profile matches.
 */
export function specDrift(profile, manifest) {
  const deps = profile?.devDependencies ?? {}
  const oldLayout = profile?.dependencies ?? {}
  const drifted = []
  for (const entry of manifest.plugins) {
    const declared = payloadSpec(entry.file)
    if (deps[entry.name] !== declared || oldLayout[entry.name] !== undefined) drifted.push(entry.name)
  }
  return drifted
}

/**
 * Last `limit` characters of a chunk list's joined text, trimmed. For
 * surfacing a failed child's output tail in the thrown message: the whole
 * buffer would bury the ERR_PNPM_* line under progress noise.
 * @param {string[]} chunks - stdout chunks captured by the data listener.
 * @param {number} limit - character budget from the end.
 * @returns {string} the trimmed tail; empty when nothing was captured.
 */
function tailText(chunks, limit) {
  const text = chunks.join('')
  if (text === '') return ''
  return text.slice(-limit).trim()
}

function run(node, args, log, options) {
  const quiet = options?.quiet === true
  return new Promise((resolvePromise, reject) => {
    // The bundled bin/node wrapper execs $DSH_DESKTOP_NODE_EXECUTABLE (the
    // Electron binary in Node mode) — the same environment contract the
    // official desktopNodeEnvironment() uses for Host children.
    // stdio pipe with live listeners: pnpm's package progress lines stream
    // to the log (first-launch observability) instead of landing in a
    // buffer the user never sees.
    // timeoutMs (the online best-effort restore install): bound the wait so
    // a dead network cannot hang the boot the quarantine just saved.
    const child = execFile(node, args, {
      maxBuffer: 64 << 20,
      timeout: options?.timeoutMs,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        DSH_DESKTOP_NODE_EXECUTABLE: process.execPath,
        // A declaration-form change (interval → enumeration in the payload
        // re-cut @ ff59dc0) makes pnpm treat the profile's dependency graph
        // as qualitatively different and demand a modules-dir purge; with no
        // TTY it aborts ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY and the
        // whole first boot dies. CI=true is pnpm's own no-interactive flag
        // for exactly this: headless installs purge without asking. The
        // preinstaller already wipes the aishell scopes + lockfile itself
        // (alpha.9 repin hygiene, widened in 8f09bd03), so the purge is
        // consistent with the reinstall semantics, not a surprise loss.
        CI: 'true',
      },
    }, (error, stdout, stderr) => {
      if (error !== null) {
        log(String(stderr))
        // Surface pnpm's own text (the ERR_PNPM_* line, the supply-chain
        // verdict, the unresolvable package) in the thrown message — not just
        // execFile's generic 'Command failed: <cmd>'. Both streams matter:
        // pnpm 11 writes its fatal ERR_PNPM_* text to STDOUT (verified live:
        // a forced ERR_PNPM_NO_OFFLINE_META run left stderr at 0 bytes and
        // the whole failure text on stdout, where the progress filter below
        // dropped it — the 0.0.3 field upgrade surfaced to the user as a bare
        // 'Command failed' with empty stderr and zero renderer-visible
        // evidence). The stdout tail is captured across chunks by the
        // listener below; error.message already carries stderr's text.
        const stdoutText = tailText(stdoutTail, 4_000)
        const detail = [String(stderr).trim(), stdoutText].filter(t => t !== '').join('\n')
        reject(new Error(`aishell preinstall: pnpm failed (${error.message})${detail !== '' ? `\n${detail}` : ''}`))
        return
      }
      resolvePromise()
    })
    // Rolling tail of pnpm's stdout for the failure path above. Kept small:
    // the success path streams progress lines to the log live (below) and
    // never touches this buffer.
    const stdoutTail = []
    child.stdout?.on('data', (chunk) => {
      const text = String(chunk)
      stdoutTail.push(text)
      if (stdoutTail.join('').length > 64_000) {
        while (stdoutTail.length > 1 && stdoutTail.join('').length > 32_000) stdoutTail.shift()
      }
      if (quiet) return
      for (const line of text.split('\n')) {
        // Progress lines only (Packages:, Progress:, Done, +/- additions);
        // full tarball listings would flood the log.
        if (/^(Packages:|Progress:|Done|[-+]+)/.test(line) && line.trim() !== '') {
          log(`  ${line.trim()}`)
        }
      }
    })
  })
}

// Called directly (node aishell-preinstall.mjs <profileDir>) for testing.
// The guard avoids import.meta/resolve: the Electron main process loads this
// module through a dynamic import whose URL is not argv[1]; argv ends with
// the executable name, which never matches this file's basename.
if (process.argv[1] !== undefined && process.argv[1].endsWith('aishell-preinstall.mjs')) {
  const [profileDir, mode] = [process.argv[2], process.argv[3]]
  if (profileDir === undefined) throw new Error('usage: aishell-preinstall.mjs <profileDir> [--rollback]')
  if (mode === '--rollback') {
    // A1 stub (plan §8): the stamp carries lastGoodDigest from verified-good
    // sessions; the actual payload rollback lands with the release-governance
    // track (C3), which owns versioned payload archives to roll back to.
    const stamp = safeJson(join(profileDir, STAMP_FILENAME))
    const last = stamp?.lastGoodDigest ?? '(none recorded yet)'
    console.error(`aishell preinstall --rollback: not implemented in A1 (lastGoodDigest on record: ${String(last).slice(0, 12)}…); see the C3 release-governance task`)
    process.exit(1)
  }
  // The log sink stays unset so preinstall's acp-aware defaultLog picks
  // stderr for the acp profile and stdout for every other target (ACP owns
  // stdout — its only transport is JSON-RPC stdio). An explicit
  // `log: line => console.log(line)` here would defeat that defense on the
  // CLI-guard path (the exact path Windows runs with no launcher-side
  // redirect) — found in review 2026-10-29.
  void preinstall({ profileDir }).catch(error => {
    console.error(error)
    process.exit(1)
  })
}
