/**
 * asar-brand-swap.mjs — the dist's asar-level brand surgery, as a standalone
 * module (single invocation point for every lane):
 *
 *   - the electron-builder afterPack hook (base patch brand-afterpack-swap)
 *     calls this for every target right after the app is packed and before
 *     any signature covers the archive — the mac/win lanes' ONLY brand pass
 *     (mac post-sign edits would break the .app signature; win seals into
 *     the .exe the same way);
 *   - the linux post-build lane calls it again as an idempotent pass
 *     (--dir leaves the unpacked dir editable), which also re-stamps the
 *     {{dist}} version fields on a --fast (resume-post) version bump — the
 *     chain hooks do not fire on resume.
 *
 * Rules are EXACT-STRING replacements with per-rule expected counts — the
 * contract and history live in the rule-table comments below. Deliberately
 * NOT replaced: lowercase "deepseek" identifiers (package names, protocol,
 * domains), env-domain identifiers (DSH_HOME, DSH_WEB_URL), manifest keys
 * (`dsh: {`) — those are functional, not brand.
 *
 * Implementation: IN-PLACE binary patch, never extract+repack. The asar CLI's
 * commander 5.1.0 keeps only the LAST --unpack flag (verified: repeated flags
 * overwrite each other), so a repack cannot reproduce electron-builder's
 * official unpack split — the beforePack hook unpacks the whole office-package
 * dependency tree, which no static glob reproduces; a wrong glob either bloats
 * the archive (~135→378MB measured) or drifts the desktop-runtime digest
 * layout. Instead we rewrite only the archive header (sizes + offsets of the
 * files after each patched one) and splice the new file contents in at their
 * original offsets — the unpack split is preserved byte-for-byte.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, normalize, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

// The module file lives in the dist repo (builder/brand/); the welcome
// wordmark it splices resolves relative to this file, so any importer —
// the dist's cli.mjs or the base build's afterPack hook — reads the same
// asset.
const WELCOME_BRAND_SVG = fileURLToPath(new URL('../../assets/welcome-brand.svg', import.meta.url))

export const brandRules = [
  // dsh-web-app/lib/startup.js — `aishell web -h` surface.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-web-app/lib/startup.js', find: 'dsh --profile web', replace: 'aishell web', expect: 8, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-web-app/lib/startup.js', find: 'Serve the DeepSeek Harness browser UI.', replace: 'Serve the AI Shell browser UI.', expect: 1, hard: true },
  // Wildcard-host rejection guidance (plan B, 2026-10-20): '0.0.0.0' is the
  // first thing a headless user tries; the official error says what NOT to
  // do but not how to find the address it demands. Append the one-liner
  // that answers it (same guidance the README pair and the installer's
  // usage block carry). Append-once: the find-string targets the UNGUIDED
  // form and the replace adds the guidance, so a re-run over an already
  // guided file finds 0 and skips (the generic soft-rule skip) — never
  // appending twice.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-web-app/lib/startup.js', find: 'bind one concrete IPv4 or IPv6 address instead`)', replace: 'bind one concrete IPv4 or IPv6 address instead (find this machine\'s: hostname -I, or ip addr)`)', expect: 1, soft: true },
  // dsh-web-app/lib/index.js — runtime URL line, browser-handoff notice,
  // plain-HTTP warning, shell-env description, startup-audit label ("dsh web"
  // is a diagnostics prefix, not a storage key — verified in dsh-app-boot).
  { path: 'dsh/node_modules/@deepseek-ai/dsh-web-app/lib/index.js', find: 'dsh web: ', replace: 'aishell web: ', expect: 2, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-web-app/lib/index.js', find: 'use the dsh web URL printed at startup', replace: 'use the aishell web URL printed at startup', expect: 1, soft: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-web-app/lib/index.js', find: 'Advertised URL of the DeepSeek Harness Web GUI serving this session.', replace: 'Advertised URL of the AI Shell Web GUI serving this session.', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-web-app/lib/index.js', find: 'auditStartupEntries(ctx[Context.root], "dsh web"', replace: 'auditStartupEntries(ctx[Context.root], "aishell web"', expect: 1, soft: true },
  // The 0.3.0 web-server URL line composes its prefix from this entry label
  // (the web-app's own hard-coded URL line is gone upstream); the label is
  // user-visible in every `label: url` startup print.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-host-authentication-token/lib/index.js', find: 'label: "dsh web"', replace: 'label: "aishell web"', expect: 1, hard: true },
  // dsh-headless/lib/startup.js — `aishell headless -h` surface (the outer
  // help example documents the command, so it is reachable in this dist).
  { path: 'dsh/node_modules/@deepseek-ai/dsh-headless/lib/startup.js', find: 'dsh --profile headless', replace: 'aishell headless', expect: 8, hard: true },
  // dsh/lib/bin-*.js (the compiled CLI chunk; rc.3 split bin.js into a
  // loader shim + content-addressed chunk) — outer `aishell --help` + Usage
  // + error prefixes. Glob-anchored: the chunk hash changes per official
  // release, the single-file requirement stays enforced by resolveRulePath.
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: 'program.name("dsh")', replace: 'program.name("aishell")', expect: 1, hard: true },
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: 'dsh plugin --profile <name> <pnpm-args...', replace: 'aishell plugin --profile <name> <pnpm-args...', expect: 1, hard: true },
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: 'description("dsh: boot a DeepSeek Harness profile', replace: 'description("aishell: boot an AI Shell profile', expect: 1, hard: true },
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: '(see: dsh --profile <name> --help)', replace: '(see: aishell --profile <name> --help)', expect: 1, soft: true },
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: 'throw new Error("dsh: no invocation resolved")', replace: 'throw new Error("aishell: no invocation resolved")', expect: 1, soft: true },
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: '\\ndsh: warning: could not write startup diagnostics', replace: '\\naishell: warning: could not write startup diagnostics', expect: 1, soft: true },
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: 'throw new Error(`dsh: unhandled invocation mode', replace: 'throw new Error(`aishell: unhandled invocation mode', expect: 1, soft: true },
  // HELP_EXAMPLES command prefixes (help "after" text, user-visible).
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: 'dsh web ', replace: 'aishell web ', expect: 2, hard: true },
  // L41's parenthetical second reference: 'boot the web profile (same as:
  // dsh --profile web)' — the chain above consumed the leading command.
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: '(same as: dsh --profile web)', replace: '(same as: aishell web)', expect: 1, hard: true },
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: 'dsh rescue ', replace: 'aishell rescue ', expect: 1, soft: true },
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: 'dsh headless ', replace: 'aishell headless ', expect: 1, soft: true },
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: 'dsh tui ', replace: 'aishell tui ', expect: 2, soft: true },
  // Count 1, not 2: the Usage template's 'dsh plugin --profile <name>…' is
  // consumed by the earlier longer rule, so by chain position only the
  // HELP_EXAMPLES line matches here.
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: 'dsh plugin ', replace: 'aishell plugin ', expect: 1, soft: true },
  // bin.js doc comments that quote the command line (kept in step with the
  // strings they describe so future edits don't copy dsh back into user copy).
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: '`dsh --profile tui --resume abc`', replace: '`aishell --profile tui --resume abc`', expect: 1, soft: true },
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: '`dsh --profile web -h`', replace: '`aishell --profile web -h`', expect: 1, soft: true },
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js', find: '`dsh <name>` abbreviates `dsh --profile <name>`', replace: '`aishell <name>` abbreviates `aishell --profile <name>`', expect: 1, soft: true },
  // ---- brand-sweep extension (2026-10-29): the full-sweep surfaces ----
  // Every count below was measured against the rc.2 compiled asar
  // (the 2026-10-29 pre-surgery artifact; re-derive with
  // `node builder/verify/asar-brand-audit.mjs <asar>` on a fresh
  // extraction); a drift in EITHER direction on a hard rule fails the
  // build.
  // dsh-acp-app/lib/index.js — `aishell acp -h` surface. The .name feeds
  // the Usage line; the Example line is help "after" text. Both print on
  // --profile acp --help (live-verified against alpha.42).
  { path: 'dsh/node_modules/@deepseek-ai/dsh-acp-app/lib/index.js', find: '.name("dsh --profile acp")', replace: '.name("aishell acp")', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-acp-app/lib/index.js', find: 'dsh --profile acp     serve ACP until the client disconnects', replace: 'aishell acp             serve ACP until the client disconnects', expect: 1, hard: true },
  // dsh-sdk-app/lib/index.js — `aishell --profile sdk -h` surface
  // (reachable: any profile name boots, the template auto-seeds —
  // live-verified). The ${profile} hole stays intact: find/replace are
  // the compiled template-literal text, the interpolation survives.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-sdk-app/lib/index.js', find: '.name(`dsh --profile ${profile}`)', replace: '.name(`aishell --profile ${profile}`)', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-sdk-app/lib/index.js', find: 'dsh --profile ${profile}     serve one SDK runtime until its client disconnects', replace: 'aishell --profile ${profile}     serve one SDK runtime until its client disconnects', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-sdk-app/lib/index.js', find: 'Serve DeepSeek Harness SDK clients over stdio JSON-RPC.', replace: 'Serve AI Shell SDK clients over stdio JSON-RPC.', expect: 1, hard: true },
  // dsh-acp/lib/index.js — ACP protocol identity. One rule spans
  // name+version (adjacent in the compiled agentInfo literal) so `title`
  // is injected between them in a single splice; field order name/title/
  // version matches the SDK 1.4.0 Implementation schema. {{dist}} carries
  // the DIST version (the 0.0.1 placeholder is upstream's, the base tag
  // belongs to the official product — neither is this channel's number).
  // The second occurrence (agent({ name }) connection diagnostic) is
  // presentation-only in the SDK (builder.name sets a connection label).
  { path: 'dsh/node_modules/@deepseek-ai/dsh-acp/lib/index.js', find: 'name: "deepseek-harness-acp",\n\t\t\t\t\tversion: "0.0.1"', replace: 'name: "aishell-acp",\n\t\t\t\t\ttitle: "AI Shell",\n\t\t\t\t\tversion: "{{dist}}"', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-acp/lib/index.js', find: 'agent({ name: "deepseek-harness-acp" })', replace: 'agent({ name: "aishell-acp" })', expect: 1, hard: true },
  // dsh-headless/lib/index.js — stderr error prefixes. startup.js's 7
  // occurrences are branded by the rule above; these four are index.js's
  // (reasoning header, direct-driver failure, empty-task guidance, error
  // outcome line).
  { path: 'dsh/node_modules/@deepseek-ai/dsh-headless/lib/index.js', find: '"dsh: reasoning:\\n"', replace: '"aishell: reasoning:\\n"', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-headless/lib/index.js', find: '`dsh: ${message}\\n`', replace: '`aishell: ${message}\\n`', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-headless/lib/index.js', find: 'for example: dsh --profile headless \\"run the tests\\"', replace: 'for example: aishell headless \\"run the tests\\"', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-headless/lib/index.js', find: '`dsh: ${outcome.reason.error.code}: ${outcome.reason.error.message}\\n`', replace: '`aishell: ${outcome.reason.error.code}: ${outcome.reason.error.message}\\n`', expect: 1, hard: true },
  // dsh-plugin-manager/lib/index.js — pnpm-operation stderr prefixes.
  // The find-strings stop where inner FUNCTIONAL dsh tokens begin
  // (`dsh.bundle` is a manifest key and keeps its spelling). The
  // installation-rejected pair appears twice (two call sites).
  { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: 'dsh: warning: ${name} declares no dsh.bundle', replace: 'aishell: warning: ${name} declares no dsh.bundle', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: 'dsh: ${path} does not name a package run', replace: 'aishell: ${path} does not name a package run', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: 'dsh: process ${String(tree.pid)}', replace: 'aishell: process ${String(tree.pid)}', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: 'dsh: installation rejected:', replace: 'aishell: installation rejected:', expect: 2, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: 'dsh: ${restoration}.', replace: 'aishell: ${restoration}.', expect: 2, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: 'dsh: pnpm output was cut short', replace: 'aishell: pnpm output was cut short', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: 'dsh: pnpm printed nothing for', replace: 'aishell: pnpm printed nothing for', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: 'dsh: warning: ${found.join', replace: 'aishell: warning: ${found.join', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: 'dsh: it stays installed but profile startup denies', replace: 'aishell: it stays installed but profile startup denies', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: 'dsh: connection to ${spec.host} timed out', replace: 'aishell: connection to ${spec.host} timed out', expect: 1, hard: true },
  // dsh/lib/plugin-*.js — the `aishell plugin` subcommand helper. The
  // bundler content-addresses this chunk (plugin-BiveYA7h.js on the rc.2
  // line, plugin-CII1YVYV.js on rc.5), so the rule path carries a
  // { glob } marker resolved against the asar header before the rule
  // loop (see the resolution block below): exactly one lib/plugin-*.js
  // chunk must match, or the build fails loudly.
  // `for DSH ${...}` is the runtime-version label (DSH = the engine
  // compatibility domain) and stays. The two `run: dsh plugin …` /
  // `before running dsh plugin …` tails are user-copyable commands.
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/plugin-*.js', find: 'Open DeepSeek Harness Desktop once to initialize its profile, then fully quit it before running dsh plugin --profile desktop.', replace: 'Open AI Shell Desktop once to initialize its profile, then fully quit it before running aishell plugin --profile desktop.', expect: 1, hard: true },
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/plugin-*.js', find: 'dsh: warning: allowing incompatible plugin versions', replace: 'aishell: warning: allowing incompatible plugin versions', expect: 1, hard: true },
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/plugin-*.js', find: 'dsh: warning: ${warning}', replace: 'aishell: warning: ${warning}', expect: 2, hard: true },
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/plugin-*.js', find: 'dsh: ${command === "allow-version"', replace: 'aishell: ${command === "allow-version"', expect: 1, hard: true },
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/plugin-*.js', find: 'dsh: ${String(error)}', replace: 'aishell: ${String(error)}', expect: 2, hard: true },
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/plugin-*.js', find: 'dsh: pnpm was not found', replace: 'aishell: pnpm was not found', expect: 1, hard: true },
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/plugin-*.js', find: 'dsh: to accept the risk, run: dsh plugin --profile', replace: 'aishell: to accept the risk, run: aishell plugin --profile', expect: 1, hard: true },
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/plugin-*.js', find: 'dsh: plugin command failed', replace: 'aishell: plugin command failed', expect: 1, hard: true },
  // The 'dsh: ${refusal}' plugin-refusal shape: deleted during the 0.2.2
  // re-cut (the official base had removed it), then REBORN in the D7 CLI
  // guard rebuild — refuseProtectedPluginCommand's output line. The battery
  // backstop caught the regression on the first build that carried the
  // rebuilt guard (0.0.4-test.1). expect:1 — one refusal echo in the chunk.
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/plugin-*.js', find: 'dsh: ${refusal}', replace: 'aishell: ${refusal}', expect: 1, hard: true },
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/plugin-*.js', find: 'dsh: git-hosted plugins', replace: 'aishell: git-hosted plugins', expect: 1, hard: true },
  // dsh/lib/profile-boot-C14i-8IN.js — the CLI's profile boot. NAME is
  // the diagnostic prefix feeding every ${NAME}: boot error at once.
  // PROFILE_ROOT_CONFIG is written into the user's profile dir as
  // cordis.yml (user-visible file header); its body's
  // dsh.profile.bundles is the manifest JSON key and keeps its spelling.
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/profile-boot-*.js', find: 'const NAME = "dsh"', replace: 'const NAME = "aishell"', expect: 1, hard: true },
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/profile-boot-*.js', find: 'dsh: profile cleanup failed', replace: 'aishell: profile cleanup failed', expect: 1, hard: true },
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/profile-boot-*.js', find: 'dsh: profile startup and cleanup failed', replace: 'aishell: profile startup and cleanup failed', expect: 1, hard: true },
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/profile-boot-*.js', find: '# dsh profile root — an empty entry list.', replace: '# AI Shell profile root — an empty entry list.', expect: 1, hard: true },
  // dsh-app-boot/lib/index.js — profile-name validation error, the
  // cannot-resolve guidance tail (binName is runtime-provided; the
  // user-copyable command form is ours), and the profile patch template
  // header written into the user's cordis.patch.yml on first seed.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js', find: 'dsh: invalid profile name', replace: 'aishell: invalid profile name', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js', find: "run 'dsh plugin --profile", replace: "run 'aishell plugin --profile", expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js', find: '# Your patch layer for this dsh profile, applied after every bundle layer:', replace: '# Your patch layer for this AI Shell profile, applied after every bundle layer:', expect: 1, hard: true },
  // app-boot doc comments quoting the command family (kept in step with
  // the strings they describe; the battery's file-level grep reads raw
  // lines, comments included).
  { path: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js', find: '`dsh --profile` launcher family', replace: '`aishell --profile` launcher family', expect: 1, soft: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js', find: '(`dsh --profile <name>`)', replace: '(`aishell --profile <name>`)', expect: 1, soft: true },
  // Browser UI locale/identity strings. Scoped whole-phrase rules per
  // file: every occurrence in these files is locale table prose (no
  // functional identifier shares the spelling — verified per file).
  // 0.2.2 dropped the productTitle constant (the layout composes from
  // productTitle params now). Rule deleted per the same retirement law.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/lib/client.js', find: 'can damage DeepSeek Harness or leak your data', replace: 'can damage AI Shell or leak your data', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/lib/client.js', find: '可能损坏 DeepSeek Harness，或读取和泄露你的数据', replace: '可能损坏 AI Shell，或读取和泄露你的数据', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-settings-models/lib/client.js', find: 'DeepSeek Harness', replace: 'AI Shell', expect: 24, hard: true },
  // The 0.3.0 remote-connection panel (new package) carries the
  // sign-in-description locale family — user-visible product copy.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-remote-connection/lib/client.js', find: 'DeepSeek Harness', replace: 'AI Shell', expect: 8, hard: true },
  // settings-account (2026-10-30, found by the whole-archive backstop
  // audit's first real run): the onboarding/account/quota locale
  // strings — 18 occurrences across the zh+en tables. It had escaped
  // the earlier sweep because the file is 3.3MB and that sweep
  // early-exited at 3MB; the in-repo audit (which has no size gate)
  // caught it. The plugin IS mounted in the shipped web profile (no
  // disabled row in web-app's patch yml), so the strings render.
  // Scoped whole-phrase rule like settings-models: every occurrence in
  // this file is locale-table prose (verified — no functional
  // identifier shares the spelling).
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-settings-account/lib/client.js', find: 'DeepSeek Harness', replace: 'AI Shell', expect: 72, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-sidebar-documentpreview/lib/client.js', find: 'running DeepSeek Harness', replace: 'running AI Shell', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-sidebar-documentpreview/lib/client.js', find: '运行 DeepSeek Harness', replace: '运行 AI Shell', expect: 1, hard: true },
  // 0.2.2 widened the UI locale set (ja/es/fr/de/ru/pt rows joined the
  // en/zh pair the scoped rules above cover) - whole-file count rules
  // like settings-account's, one per new 8-locale file. The two scoped
  // rows above run FIRST (each embeds the brand name), so this count is
  // the remainder after them.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/lib/client.js', find: 'DeepSeek Harness', replace: 'AI Shell', expect: 6, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-sidebar-documentpreview/lib/client.js', find: 'DeepSeek Harness', replace: 'AI Shell', expect: 6, hard: true },
  // Model-facing identity prose: the system-prompt harness-identity
  // section and the dev-context prompt/legacy-prefix paragraphs (mounted
  // in the web template — dump-config row harness-dev-context). Old
  // sessions admitted under the previous wording keep their logged
  // prompt (the frozen-prefix match simply never fires again), the same
  // effect an upstream reword has.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-system-prompt/lib/index.js', find: 'You are an AI agent powered by DeepSeek Harness.', replace: 'You are an AI agent powered by AI Shell.', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-harness-dev-context/lib/index.js', find: 'DeepSeek Harness', replace: 'AI Shell', expect: 7, hard: true },
  // SDK/error surfaces naming the product.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-sdk-jsonrpc-server/lib/index.js', find: 'unknown DeepSeek Harness SDK runtime method', replace: 'unknown AI Shell SDK runtime method', expect: 1, hard: true },
  // rc.5 moved the refusal-string family from llm-deepseek-account to
  // llm-deepseek (listed-catalog.ts now throws the upgrade-required error).
  { path: 'dsh/node_modules/@deepseek-ai/dsh-llm-deepseek/lib/index.js', find: 'requires DeepSeek Harness ${refusal.requiredVersion}', replace: 'requires AI Shell ${refusal.requiredVersion}', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-llm-deepseek/lib/index.js', find: 'is not supported by DeepSeek Harness', replace: 'is not supported by AI Shell', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-llm-deepseek/lib/index.js', find: 'declares no input modality DeepSeek Harness supports', replace: 'declares no input modality AI Shell supports', expect: 1, hard: true },
  // ---- bare command forms + the running-DSH family (2026-10-30,
  // external review). The first sweep's markers covered 'dsh: ' and
  // 'dsh --profile' but NOT the bare 'dsh web' / 'dsh plugin' shapes or
  // the uppercase DSH-as-product-name prose; the review caught 5, the
  // same-class sweep below found the whole family (53 lines). All counts
  // measured against the rc.2 compiled asar.
  // dsh-client-connection: the auth-required HTML body — user-visible in
  // a browser tab.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-host-authentication-token/lib/index.js', find: 'dsh web authentication required; reopen the URL printed by dsh web.', replace: 'aishell web authentication required; reopen the URL printed by aishell web.', expect: 1, hard: true },
  // UI locale tables, sessionInUse error (zh+en), 2 lines per file.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-model-selection/lib/client.js', find: '当前会话已被占用，可能是其他正在运行的 DSH 导致的（如其他 dsh web、桌面端），请退出其他正在运行的 DSH 后重试。', replace: '当前会话已被占用，可能是其他正在运行的 AI Shell 导致的（如其他 aishell web、桌面端），请退出其他正在运行的 AI Shell 后重试。', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-model-selection/lib/client.js', find: 'This session is already in use, possibly by another running DSH instance (such as dsh web or the desktop app). Quit other running DSH instances and try again.', replace: 'This session is already in use, possibly by another running AI Shell instance (such as aishell web or the desktop app). Quit other running AI Shell instances and try again.', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js', find: '当前会话已被占用，可能是其他正在运行的 DSH 导致的（如其他 dsh web、桌面端），请退出其他正在运行的 DSH 后重试。', replace: '当前会话已被占用，可能是其他正在运行的 AI Shell 导致的（如其他 aishell web、桌面端），请退出其他正在运行的 AI Shell 后重试。', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js', find: 'This session is already in use, possibly by another running DSH instance (such as dsh web or the desktop app). Quit other running DSH instances and try again.', replace: 'This session is already in use, possibly by another running AI Shell instance (such as aishell web or the desktop app). Quit other running AI Shell instances and try again.', expect: 1, hard: true },
  // 0.2.2 widened sessionInUse to eight locales (the scoped en/zh rules
  // above carry their two); the ja/pt rows' 'dsh web' mentions are what
  // the battery's brand grep flags. Whole-file count rules per file.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-model-selection/lib/client.js', find: 'dsh web', replace: 'aishell web', expect: 2, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js', find: 'dsh web', replace: 'aishell web', expect: 2, hard: true },
  // Incompatible-plugin notices that EMBED 'running DSH' / 'dsh plugin add'
  // as substrings — they must run BEFORE the generic rows below, each
  // consuming its own occurrence so the generic count is the remainder.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/lib/client.js', find: 'This plugin is incompatible with the running DSH version; running it may cause crashes or data loss.', replace: 'This plugin is incompatible with the running AI Shell version; running it may cause crashes or data loss.', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/lib/client.js', find: '中 dsh plugin add 或 pnpm add 之后的部分', replace: '中 aishell plugin add 或 pnpm add 之后的部分', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/lib/client.js', find: 'the part after dsh plugin add or pnpm add', replace: 'the part after aishell plugin add or pnpm add', expect: 1, hard: true },
  // 0.2.2 plugin-manager UI locale rows mention 'dsh plugin add' and
  // 'running DSH' beyond the scoped rules - whole-file counts. Rule order
  // is load-bearing: the two whole-sentence rows that EMBED 'dsh plugin
  // add' as a substring run BEFORE this generic one (each consumes its
  // own occurrence), so the generic count is the remainder after them —
  // the file's whole-sentence rows carry the same text on their own.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/lib/client.js', find: 'dsh plugin add', replace: 'aishell plugin add', expect: 4, hard: true },
  // The ja locale row's stop-profile advice says 'dsh plugin' (no add):
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/lib/client.js', find: 'dsh plugin でパッケージ', replace: 'aishell plugin でパッケージ', expect: 1, hard: true },
  // 0.2.2 liveshare surface: the share-service name in UI dialogs.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-experimental-liveshare/lib/client.js', find: 'DSH Liveshare', replace: 'AI Shell Liveshare', expect: 7, hard: true },
  // The 0.3.0 identity-dialog locale family names the product in every
  // login-return sentence.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-experimental-liveshare/lib/client.js', find: 'DeepSeek Harness', replace: 'AI Shell', expect: 8, hard: true },
  // The chat-import settings prose carries the same locale family (its
  // banner line is audit-exempt as a module id; the sentences below it
  // are user copy).
  { path: 'dsh/node_modules/@deepseek-ai/dsh-deepseek-chat-import/lib/client.js', find: 'DeepSeek Harness', replace: 'AI Shell', expect: 8, hard: true },
  // 0.2.2's --unsigned lane compiles the client with profile 'local', which
  // injects no DSH_CLIENT_TITLE — the product title falls back to the
  // locale key brand.localBuild on every surface (sidebar brand row, the
  // GTK window title via document.title), and the web dist index.html
  // carries the build-time 'DSH Local Build' literal. The dist builds
  // unsigned (no signing identity) but IS the product, so the fallback
  // text names the product: one rule per locale row (8 languages), plus
  // the index.html title. Without these, the shipped app calls itself
  // "DSH 本地构建 / DSH Local Build" in the user's face (the 0.0.3 VM
  // field report).
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-locale/lib/client.js', find: '"brand.localBuild":`DSH 本地构建`', replace: '"brand.localBuild":`AI Shell`', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-locale/lib/client.js', find: '"brand.localBuild":`DSH Local Build`', replace: '"brand.localBuild":`AI Shell`', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-locale/lib/client.js', find: '"brand.localBuild":`DSHローカルビルド`', replace: '"brand.localBuild":`AI Shell`', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-locale/lib/client.js', find: '"brand.localBuild":`Compilación local de DSH`', replace: '"brand.localBuild":`AI Shell`', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-locale/lib/client.js', find: '"brand.localBuild":`Version locale de DSH`', replace: '"brand.localBuild":`AI Shell`', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-locale/lib/client.js', find: '"brand.localBuild":`Lokaler DSH-Build`', replace: '"brand.localBuild":`AI Shell`', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-locale/lib/client.js', find: '"brand.localBuild":`Локальная сборка DSH`', replace: '"brand.localBuild":`AI Shell`', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-locale/lib/client.js', find: '"brand.localBuild":`Versão local do DSH`', replace: '"brand.localBuild":`AI Shell`', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-web-frontend/dist/index.html', find: '<title>DSH Local Build</title>', replace: '<title>AI Shell</title>', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-web-frontend/dist/manifest.webmanifest', find: '"name": "DeepSeek Harness"', replace: '"name": "AI Shell"', expect: 1, hard: true },
  // 0.2.2 creation-recommendations: the schema key is a wire protocol
  // namespace - keep the key, but the backstop counts it; verify it is
  // genuinely a key (dsh: z.object) and retire the mention via an
  // allowlist instead (see verify.sh) - no rule here.
  // dev-context prompt prose: the two 'only dsh web injects' mentions
  // ride inside the WEB_SURFACE template + its frozen legacy suffix
  // (whole-file DeepSeek Harness rule above covers the brand tokens;
  // these two rules close the bare-command tokens in the same lines).
  { path: 'dsh/node_modules/@deepseek-ai/dsh-harness-dev-context/lib/index.js', find: 'only dsh web injects', replace: 'only aishell web injects', expect: 2, hard: true },
  // Plugin-market / plugin-manager / agent-preset locale rows — DSH as
  // the product name ("running DSH {runtime}", "your DSH plugin").
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-market/lib/client.js', find: '此版本与当前的 DSH {runtime} 不兼容，它要求 DSH {range}', replace: '此版本与当前的 AI Shell {runtime} 不兼容，它要求 AI Shell {range}', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-market/lib/client.js', find: 'This version is not compatible with the running DSH {runtime}; it requires DSH {range}.', replace: 'This version is not compatible with the running AI Shell {runtime}; it requires AI Shell {range}.', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-market/lib/client.js', find: 'This version is not compatible with the running DSH, but you set a compatibility exemption for it.', replace: 'This version is not compatible with the running AI Shell, but you set a compatibility exemption for it.', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/lib/client.js', find: 'the change replaces a package the DSH installation provides', replace: 'the change replaces a package the AI Shell installation provides', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-agent-preset/lib/client.js', find: '制作属于你的 DSH 插件', replace: '制作属于你的 AI Shell 插件', expect: 1, hard: true },
  // rc.5 navigation-entry customization (#6247): the createPrompt rows name
  // the product inside the sidebar/rightbar creation copy.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-entry-customization/lib/client.js', find: 'Create a DSH plugin with a left sidebar entry.', replace: 'Create an AI Shell plugin with a left sidebar entry.', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-entry-customization/lib/client.js', find: 'Create a DSH conversation view plugin.', replace: 'Create an AI Shell conversation view plugin.', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-entry-customization/lib/client.js', find: 'Create a DSH plugin with a right sidebar entry.', replace: 'Create an AI Shell plugin with a right sidebar entry.', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-entry-customization/lib/client.js', find: '创建一个带左侧栏入口的 DSH 插件。', replace: '创建一个带左侧栏入口的 AI Shell 插件。', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-entry-customization/lib/client.js', find: '创建一个 DSH 会话视图插件。', replace: '创建一个 AI Shell 会话视图插件。', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-entry-customization/lib/client.js', find: '创建一个带右侧栏入口的 DSH 插件。', replace: '创建一个带右侧栏入口的 AI Shell 插件。', expect: 1, hard: true },
  // Embedded-browser origin errors (zh+en locale rows).
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-sidebar-browser/lib/client.js', find: '不能在嵌入浏览器中打开 DSH 应用自身。', replace: '不能在嵌入浏览器中打开 AI Shell 应用自身。', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-sidebar-browser/lib/client.js', find: 'The embedded browser cannot open the DSH application itself.', replace: 'The embedded browser cannot open the AI Shell application itself.', expect: 1, hard: true },
  // voice-input locale: "the machine running DSH" ×8 — scoped
  // whole-phrase rule (every occurrence is locale prose; no functional
  // identifier shares the spelling).
  { path: 'dsh/node_modules/@deepseek-ai/dsh-experimental-client-ui-voice-input/lib/client.js', find: 'the machine running DSH', replace: 'the machine running AI Shell', expect: 9, hard: true },
  // MCP/typert tool-schema descriptions (model-visible: describe()
  // strings travel to LLM tool consumers) — 13 identical rows per file.
  // 0.2.2 KEEPS the 17x 'packages the running DSH version rejects' family
  // (the earlier 'removed' verdict was measured on a partially-branded
  // asar - the battery23 backstop on the true fresh artifact caught the
  // mistake). Restored, plus the new API-description shapes:
  { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/typert.host.js', find: 'the packages the running DSH version rejects', replace: 'the packages the running AI Shell version rejects', expect: 17, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/typert.remote-client.js', find: 'the packages the running DSH version rejects', replace: 'the packages the running AI Shell version rejects', expect: 17, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js', find: 'the packages the running DSH version rejects', replace: 'the packages the running AI Shell version rejects', expect: 17, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/typert.host.js', find: 'DSH peers reject the running DSH version', replace: 'AI Shell peers reject the running AI Shell version', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/typert.host.js', find: 'follow the DSH version', replace: 'follow the AI Shell version', expect: 2, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/typert.remote-client.js', find: 'DSH peers reject the running DSH version', replace: 'AI Shell peers reject the running AI Shell version', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/typert.remote-client.js', find: 'follow the DSH version', replace: 'follow the AI Shell version', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js', find: 'DSH peers reject the running DSH version', replace: 'AI Shell peers reject the running AI Shell version', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js', find: 'follow the DSH version', replace: 'follow the AI Shell version', expect: 1, hard: true },
  // 0.2.2 installBundle description: 'accept the running DSH version'
  { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/typert.host.js', find: 'accept the running DSH version', replace: 'accept the running AI Shell version', expect: 2, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/typert.remote-client.js', find: 'accept the running DSH version', replace: 'accept the running AI Shell version', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js', find: 'accept the running DSH version', replace: 'accept the running AI Shell version', expect: 1, hard: true },
  // 0.2.2 plugin-manager diagnostics and app-boot platform error:
  { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: 'dsh: bundle activation rejected', replace: 'aishell: bundle activation rejected', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: 'dsh: installed dependencies remain', replace: 'aishell: installed dependencies remain', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: "dsh plugin remove", replace: "aishell plugin remove", expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: 'dsh plugin-manager: operation diagnostic delivery failed', replace: 'aishell plugin-manager: operation diagnostic delivery failed', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js', find: 'the DSH Host is running', replace: 'the AI Shell Host is running', expect: 1, hard: true },
  // Sandbox-policy tool-result prose (model-visible: returned to the
  // agent on every policy query). Six DSH tokens across three return
  // strings — two whole-phrase rules cover them exactly.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-sandbox-policy/lib/index.js', find: 'Current DSH file policy', replace: 'Current AI Shell file policy', expect: 3, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-sandbox-policy/lib/index.js', find: 'DSH file sandbox', replace: 'AI Shell file sandbox', expect: 3, hard: true },
  // Plugin-subcommand helper: the two USER-VISIBLE DSH tokens — the
  // warning's "package and DSH versions" and the confirmation's
  // "for DSH ${runtimeVersion}". The `for DSH` form is the engine
  // runtime-version label on FIRST read, but the confirmation line is
  // copy a user reads and acts on; keeping the product name consistent
  // there wins over the engine-label reading. Doc comments (DSH-owned,
  // DSH exemption) stay — not runtime output.
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/plugin-*.js', find: 'the exact package and DSH versions', replace: 'the exact package and AI Shell versions', expect: 1, hard: true },
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/plugin-*.js', find: 'for DSH ${request.runtimeVersion}', replace: 'for AI Shell ${request.runtimeVersion}', expect: 1, hard: true },
  // The helper's usage strings (user-copyable commands).
  { glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/plugin-*.js', find: 'usage: dsh plugin', replace: 'usage: aishell plugin', expect: 2, hard: true },
  // Plugin-manager runtime: the one user-copyable restoration hint (the
  // other 'dsh plugin' mentions in this file are doc comments —
  // excluded from user visibility and from the audit by its comment
  // filter).
  { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js', find: "run 'dsh plugin install'", replace: "run 'aishell plugin install'", expect: 1, hard: true },
  // MCP/typert tool-schema descriptions referencing the command family
  // (model-visible; the jsDoc JSON blobs embed the same sentences).
  // Scoped whole-phrase per file: every non-comment occurrence names
  // the command a user/agent would type.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/typert.host.js', find: 'dsh plugin', replace: 'aishell plugin', expect: 6, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/typert.remote-client.js', find: 'dsh plugin', replace: 'aishell plugin', expect: 2, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js', find: 'dsh plugin', replace: 'aishell plugin', expect: 2, hard: true },
  // Plugin-manager UI locale rows that teach the uninstall/add commands.
  // 'dsh-xxx' stays: a generic npm package-name example, not a command.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/lib/client.js', find: '要停止后用 dsh plugin 卸载', replace: '要停止后用 aishell plugin 卸载', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-client-ui-plugin-manager/lib/client.js', find: 'uninstall the package with dsh plugin.', replace: 'uninstall the package with aishell plugin.', expect: 1, hard: true },
  // app-boot compatibility diagnostic (user-visible on plugin refusal).
  // One long sentence carrying four brand tokens — the first covered
  // above, these three close the rest of it.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js', find: 'is incompatible with dsh ${issue.runtimeVersion}', replace: 'is incompatible with AI Shell ${issue.runtimeVersion}', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js', find: 'compatible with this dsh runtime', replace: 'compatible with this AI Shell runtime', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js', find: 'on dsh ${issue.runtimeVersion}', replace: 'on AI Shell ${issue.runtimeVersion}', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js', find: 'dsh plugin allow-version', replace: 'aishell plugin allow-version', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js', find: 'then retry the installation or restart dsh.', replace: 'then retry the installation or restart AI Shell.', expect: 1, hard: true },
  // app-boot create-profile guidance (user-copyable command).
  { path: 'dsh/node_modules/@deepseek-ai/dsh-app-boot/lib/index.js', find: "create it with 'dsh plugin --profile", replace: "create it with 'aishell plugin --profile", expect: 1, hard: true },
  // ---- product-self-reference inventory (2026-11-04, from the 0.0.2
  // artifact sweep): the deepseek-harness spelling family and the bare
  // 'harness' self-reference sentences. Every count measured on the
  // 0.0.2 asar; the per-occurrence decision table lives in the task's
  // research/inventory-002.md.
  // D1 workspace directory segment: the on-disk first-use Workspace the
  // user sees (~/Documents/<segment>/default-workspace). Spelling aligns
  // with the ~/.aishell data domain (dist convention: single-word
  // aishell* for domain-internal identifiers; ai-shell-* is the
  // artifact-FILENAME layer only). Existing users keep their old
  // directory: the registry reuses the recorded defaultWorkspaceId and
  // never re-resolves the path (workspace initializeDefault source law)
  // — only NEW first-use creation gets the new segment. The compiled
  // pair lives in index.js + types/default-directory.js (same string,
  // two sites: the bundler emits the module both as a top-level export
  // and in the types/ dir).
  { path: 'dsh/node_modules/@deepseek-ai/dsh-api-workspace-controller/lib/index.js', find: 'join(directory, "deepseek-harness", DEFAULT_WORKSPACE_DIRECTORY)', replace: 'join(directory, "aishell", DEFAULT_WORKSPACE_DIRECTORY)', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-api-workspace-controller/lib/types/default-directory.js', find: "join(directory, 'deepseek-harness', DEFAULT_WORKSPACE_DIRECTORY)", replace: "join(directory, 'aishell', DEFAULT_WORKSPACE_DIRECTORY)", expect: 1, hard: true },
  // D2 SDK runtime identity: the name SDK clients display for the
  // runtime server — same class as the ACP agentInfo identity, same
  // aishell- spelling.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-sdk-jsonrpc-server/lib/index.js', find: 'name: "deepseek-harness-sdk-runtime"', replace: 'name: "aishell-sdk-runtime"', expect: 1, hard: true },
  // D3 LLM attribution identity (the User-Agent every base-adapter LLM
  // request carries; the upstream explicitly designs it as the
  // white-label seam). Three coordinated fields, two files:
  // - product token: deepseek-harness -> aishell (domain-identifier
  //   spelling, aligned with D1/D2).
  // - version: upstream reads the BASE package version at runtime
  //   (createRequire('../package.json')); the dist's identity is the
  //   CHANNEL version (the aishell-version artifact-side law: the
  //   number the gateway should use to correlate a user's report is
  //   the one they can name). Injection: the compiled expression is
  //   replaced with the {{dist}} literal — this drops the
  //   package.json linkage (acceptable: the base version is recorded
  //   beside the artifact in the feed and the spot checks; the UA
  //   carries the number a user knows). Idempotence: the sentinel
  //   (isDistRule) matches the aishell product + any stamped version.
  // - url: the upstream repo pointer -> the dist's public channel
  //   (OBS), the address that actually answers 200 for "what is this
  //   client" (the GitHub repos are private; a 404 self-reference is
  //   worse than none). Same literal the installer's BUCKET_BASE uses.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js', find: 'product: "deepseek-harness",', replace: 'product: "aishell",', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js', find: 'url: "https://github.com/deepseek-ai/deepseek-harness"', replace: 'url: "https://aishell.obs.cn-north-4.myhuaweicloud.com/pkg"', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-llm/lib/index.js', find: 'const { version } = createRequire(import.meta.url)("../package.json");', replace: 'const version = "{{dist}}";', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-llm/lib/types/attribution.js', find: "product: 'deepseek-harness',", replace: "product: 'aishell',", expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-llm/lib/types/attribution.js', find: "url: 'https://github.com/deepseek-ai/deepseek-harness'", replace: "url: 'https://aishell.obs.cn-north-4.myhuaweicloud.com/pkg'", expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-llm/lib/types/attribution.js', find: "const { version } = createRequire(import.meta.url)('../package.json');", replace: "const version = '{{dist}}';", expect: 1, hard: true },
  // D4 web User-Agents (search/fetch/api): product token swap only; the
  // literal 0.0.1 version stays (its semantics — an upstream-compiled
  // constant, not the dist channel — change nothing user-facing; a
  // token-swap rule keeps the blast radius minimal). 'explicit product
  // agent, never a browser disguise' is the upstream design stance; we
  // change the product name, not the stance. Watch point (recorded in
  // the task doc): any future 'site X started blocking fetches' report
  // names these three rules first.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-web-search-deepseek/lib/index.js', find: 'deepseek-harness/0.0.1', replace: 'aishell/0.0.1', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-web-deepseek-api/lib/index.js', find: 'deepseek-harness/0.0.1', replace: 'aishell/0.0.1', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-web-fetch-http/lib/index.js', find: 'deepseek-harness/0.0.1', replace: 'aishell/0.0.1', expect: 1, hard: true },
  // D5 bare-'harness' self-reference sentences, judged per CONTEXT (the
  // word refers to different things in different sentences — a blanket
  // swap would corrupt semantics). Decision table: inventory-002.md.
  // Context A: the interrogation-credential promise in the MCP tool
  // schema (model-facing). typert.host/remote-client + api-remotes
  // carry the same sentence (4+4+4 occurrences).
  { path: 'dsh/node_modules/@deepseek-ai/dsh-llm/lib/typert.host.js', find: 'the harness never stores it.', replace: 'AI Shell never stores it.', expect: 4, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-llm/lib/typert.remote-client.js', find: 'the harness never stores it.', replace: 'AI Shell never stores it.', expect: 4, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js', find: 'the harness never stores it.', replace: 'AI Shell never stores it.', expect: 4, hard: true },
  // Context B: session-format-mismatch error (user-facing). 'harness'
  // twice means THIS BUILD's capability (the product is not
  // 'reads-only-v2'), once means the product to upgrade — reworded
  // per-sense, not blanket-swapped. The line 184 sibling carries
  // 'unknown to this harness' (same build-capability sense).
  { path: 'dsh/node_modules/@deepseek-ai/dsh-session-persistence/lib/index.js', find: 'but this harness reads only v', replace: 'but this build reads only v', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-session-persistence/lib/index.js', find: 'the log was written by a newer harness — upgrade the harness to open it', replace: 'the log was written by a newer build — upgrade AI Shell to open it', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-session-persistence/lib/index.js', find: 'unknown to this harness', replace: 'unknown to this build', expect: 1, hard: true },
  // Context B's fourth variant (found by the battery's backstop sweep,
  // 0.0.2 re-cut on the 0.0.15 line): the ignorable-event refusal message
  // carries the same 'written by a newer harness' build-capability sense —
  // the party that wrote the log is the product.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-session-persistence/lib/index.js', find: 'it was likely written by a newer harness', replace: 'it was likely written by a newer AI Shell', expect: 1, hard: true },
  // Context C: image-normalization error (user-facing): the party that
  // normalized the bytes is the product.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-llm-deepseek/lib/index.js', find: 'already normalized by the harness;', replace: 'already normalized by AI Shell;', expect: 2, hard: true },
  // Context D: tool-cordis API catalog descriptions (model-facing):
  // 'the harness host' = this product's host process.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-cordis-host-runner/lib/types/api-catalog.js', find: 'the harness host filesystem.', replace: 'the AI Shell host filesystem.', expect: 3, hard: true },
  // The same compiled api-catalog text ships a second time inside the
  // runner's index.js (the 0.3.0 publisher-workspace reorg ships both a
  // types/ build and a rolled-up index) — same strings, same counts.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-cordis-host-runner/lib/index.js', find: 'the harness host filesystem.', replace: 'the AI Shell host filesystem.', expect: 3, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-cordis-host-runner/lib/index.js', find: 'the harness host into this filesystem', replace: 'the AI Shell host into this filesystem', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-cordis-host-runner/lib/index.js', find: 'the harness listeners that raise their events.', replace: 'the AI Shell listeners that raise their events.', expect: 2, hard: true },
  // The runner's typert catalog documents its package tools with 'dsh
  // plugin' command references — model-visible tool descriptions.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-cordis-host-runner/lib/index.js', find: 'dsh plugin', replace: 'aishell plugin', expect: 2, hard: true },
  // The same catalog's version-acceptance descriptions — anchored longer
  // than the bare phrases so each row consumes exactly its own text (the
  // 'running DSH version' forms embed shorter phrases; order is long
  // before short).
  { path: 'dsh/node_modules/@deepseek-ai/dsh-cordis-host-runner/lib/index.js', find: 'accept the running DSH version', replace: 'accept the running AI Shell version', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-cordis-host-runner/lib/index.js', find: 'the exact running DSH version', replace: 'the exact running AI Shell version', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-cordis-host-runner/lib/index.js', find: 'follow the DSH version', replace: 'follow the AI Shell version', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-cordis-host-runner/lib/types/api-catalog.js', find: 'the harness listeners that raise their events.', replace: 'the AI Shell listeners that raise their events.', expect: 2, hard: true },
  // Context E ('test harnesses', the generic CS term) is DELIBERATELY
  // untouched: rebranding a common noun would corrupt the sentence.
  // Terminal prompt (2026-11-04, found while answering the bare-dsh
  // audit question): the bash PS1 / pwsh prompt literal "dsh> " — the
  // string a user sees before EVERY command in the terminal panel.
  // Escaped every earlier sweep because no marker shape matches a
  // non-letter suffix (dsh needed ': ' or a following word). Three
  // sites in one file, changed IN SYNC: the CONTROLLED_PROMPT constant,
  // the prompt-tail echo comparison at the graceful-exit check, and the
  // pwsh prompt function's literal — the detection logic compares the
  // shell's echoed tail against the same constant, so a partial swap
  // breaks the "command finished" boundary detection (a mismatched
  // tail reads as mid-command output forever). Replacement
  // "aishell> ": same self-reference class as the launcher diagnostic
  // prefix, same domain spelling.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-terminal-bash/lib/index.js', find: 'const CONTROLLED_PROMPT = "dsh> ";', replace: 'const CONTROLLED_PROMPT = "aishell> ";', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-terminal-bash/lib/index.js', find: '"dsh> ".startsWith(this.promptTail)', replace: '"aishell> ".startsWith(this.promptTail)', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-terminal-bash/lib/index.js', find: "]133;D;' + [int]$LASTEXITCODE + [char]7); 'dsh> ' }", replace: "]133;D;' + [int]$LASTEXITCODE + [char]7); 'aishell> ' }", expect: 1, hard: true },
  // Session-log export filename (2026-11-04, found by an END USER and
  // relayed by the owner): the browser download lands on the user's
  // disk as dsh-session-<id>.zip — a brand leak in the user's own
  // filesystem, harder visibility than UI copy. Same non-letter-suffix
  // family as the terminal prompt: no earlier marker matched a
  // filename-template shape. Verified SAFE to change: the export is
  // download-only (no upload/restore path filters by filename prefix —
  // restore reads the persistence directory, not user zip files), so
  // the template is pure presentation. Existing old-named zips on
  // user disks keep working forever (nothing parses their name).
  { path: 'dsh/node_modules/@deepseek-ai/dsh-session-log-export/lib/client.js', find: 'dsh-session-${String(sessionId).replace(/[^A-Za-z0-9_-]/g,`_`)}.zip', replace: 'aishell-session-${String(sessionId).replace(/[^A-Za-z0-9_-]/g,`_`)}.zip', expect: 1, hard: true },
  // Host-side twin of the same download template (the bundle compiles
  // the filename helper into both client.js and index.js — the
  // filename-marker's first run surfaced this second site).
  { path: 'dsh/node_modules/@deepseek-ai/dsh-session-log-export/lib/index.js', find: 'dsh-session-${safeSessionIdSegment(sessionId)}.zip', replace: 'aishell-session-${safeSessionIdSegment(sessionId)}.zip', expect: 1, hard: true },
  // rc.3 new surface: the computer-use authorization dialog (dsh-cua,
  // 0.2.2-rc.3's new package) names the product in its risk notice on
  // every locale row — user-visible, swap to the distribution's name.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-cua/lib/client.js', find: 'DeepSeek Harness', replace: 'AI Shell', expect: 45, hard: true },
  // cua's host-side index.js carries its own permission prose (a separate
  // compiled copy from client.js — the 0.3.0 multilingual permission
  // notices), same brand family.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-cua/lib/index.js', find: 'DeepSeek Harness', replace: 'AI Shell', expect: 8, hard: true },
  // cua-mcp: the MCP server's tool instructions and the profile command
  // name — both travel to MCP clients as user-visible text.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-cua-mcp/lib/index.js', find: 'DeepSeek Harness Computer Use', replace: 'AI Shell Computer Use', expect: 2, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-cua-mcp/lib/index.js', find: 'dsh: MCP startup failed', replace: 'aishell: MCP startup failed', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-cua-mcp/lib/index.js', find: 'dsh --profile ${profile.name}', replace: 'aishell --profile ${profile.name}', expect: 1, hard: true },
  // mcp-account / mcp-client: authorization prose and the OAuth
  // client_name the MCP server reports — both user/peer-visible.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-mcp-account/lib/index.js', find: 'running DSH', replace: 'running AI Shell', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-mcp-client/lib/index.js', find: 'client_name: "DeepSeek Harness"', replace: 'client_name: "AI Shell"', expect: 1, hard: true },
  // cua-windows: the helper's log filename lands on the user's disk. The
  // package declares os [win32, linux], so its files are absent from the
  // darwin app.asar; platforms marks the rule as package-conditional so the
  // swap skips it where the package does not ship.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-cua-windows/lib/index.js', find: 'dsh-cua-windows.log', replace: 'aishell-cua-windows.log', expect: 3, hard: true, platforms: ['win32', 'linux'] },
  // rc.3 new surface: the plugin market's update-eligibility describe
  // text names the running product (typert schema description — shown
  // in agent tool listings). The bundle compiles it into both typert
  // halves, one occurrence each.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-market/lib/typert.host.js', find: 'the running DSH accepts it', replace: 'the running AI Shell accepts it', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-plugin-market/lib/typert.remote-client.js', find: 'the running DSH accepts it', replace: 'the running AI Shell accepts it', expect: 1, hard: true },
  // rc.3's api-remotes bundles the same update-eligibility describe into
  // its minified single-line client (the commit-pin compatibility text).
  { path: 'dsh/node_modules/@deepseek-ai/dsh-api-remotes/lib/client.js', find: 'the running DSH accepts it', replace: 'the running AI Shell accepts it', expect: 1, hard: true },
  // Built-in plugin page: HIDE the account-closure modules (2026-11-30,
  // end-user report: "Settings → built-in plugins" lists the disabled
  // rows as '已停用' — the page enumerates EVERY registered loader entry,
  // and patch-layer disable only skips startup, it never removes the
  // entry; the loader registry has no delete semantics). The closure's
  // rows therefore stay visible as dead entries. This surgery injects a
  // module-name filter into the page's enumeration (both compiled
  // copies of readPluginInventory): the hidden list mirrors the
  // preinstaller's DISABLE_IDS_ACCOUNT closure set plus the two
  // official adapters the aggregate layer disables — module NAMES, not
  // row ids (entry.options.name carries the yml `name:` value).
  // Keep the two lists in sync when the closure changes.
  { path: 'dsh/node_modules/@deepseek-ai/dsh-host-plugin-inventory/lib/index.js', find: 'async function readPluginInventory(ctx, metaOf) {\n\tconst entries = [];\n\tfor (const entry of ctx.loader.entries()) {\n\t\tif (entry.options.group) continue;', replace: 'async function readPluginInventory(ctx, metaOf) {\n\tconst entries = [];\n\tconst AISHELL_HIDDEN = new Set(["@deepseek-ai/dsh-client-ui-settings-account", "@deepseek-ai/dsh-deepseek-account", "@deepseek-ai/dsh-client-ui-account-notifications", "@deepseek-ai/dsh-client-ui-settings-session-log", "@deepseek-ai/dsh-session-log-deepseek", "@deepseek-ai/dsh-deepseek-llm-api-extensions", "@deepseek-ai/dsh-llm-deepseek-api-key", "@deepseek-ai/dsh-llm-deepseek-account", "@deepseek-ai/dsh-plugin-package-inventory-deepseek"]);\n\tfor (const entry of ctx.loader.entries()) {\n\t\tif (entry.options.group) continue;\n\t\tif (AISHELL_HIDDEN.has(entry.options.name)) continue;', expect: 1, hard: true },
  { path: 'dsh/node_modules/@deepseek-ai/dsh-host-plugin-inventory/lib/types/index.js', find: 'export async function readPluginInventory(ctx, metaOf) {\n    const entries = [];\n    for (const entry of ctx.loader.entries()) {\n        if (entry.options.group)\n            continue;', replace: 'export async function readPluginInventory(ctx, metaOf) {\n    const entries = [];\n    const AISHELL_HIDDEN = new Set(["@deepseek-ai/dsh-client-ui-settings-account", "@deepseek-ai/dsh-deepseek-account", "@deepseek-ai/dsh-client-ui-account-notifications", "@deepseek-ai/dsh-client-ui-settings-session-log", "@deepseek-ai/dsh-session-log-deepseek", "@deepseek-ai/dsh-deepseek-llm-api-extensions", "@deepseek-ai/dsh-llm-deepseek-api-key", "@deepseek-ai/dsh-llm-deepseek-account", "@deepseek-ai/dsh-plugin-package-inventory-deepseek"]);\n    for (const entry of ctx.loader.entries()) {\n        if (entry.options.group)\n            continue;\n        if (AISHELL_HIDDEN.has(entry.options.name))\n            continue;', expect: 1, hard: true },
]
  // Anchor-INSERT rules (brand-sweep task, 2026-10-29): content ADDITION,
  // not replacement — the launcher help's Examples block has no acp row and
  // upstream will never add one worded for this dist. Semantics: the anchor
  // must appear exactly once in the working text (which chains after the
  // replace rules — anchor on the POST-replace form); the insert line is
  // spliced after the anchor's line; if the insert is already present the
  // rule skips (idempotent); anchor drift (0 or >1, or insert present while
  // anchor absent) throws. insert may carry {{dist}}.
export const brandInserts = [
  {
    // Placed after the headless example (the closest kin: a one-shot
    // serve-then-exit form; acp serves until the client disconnects).
    // Column alignment matches the neighboring example rows' command
    // column (aishell + verb phrases pad to the same 45-char column as
    // the compiled HELP_EXAMPLES block).
    glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js',
    anchor: 'aishell headless "run the tests"              answer one task, print the result, and exit\n',
    insert: '  aishell acp                                   serve automation clients over ACP stdio until the client disconnects\n',
  },
  {
    // sdk row (2026-10-30, same-class sweep): the Examples block named
    // acp but not sdk, one of the five official profile templates
    // (user-reachable: `--profile sdk -h`). Anchored on the acp row's
    // POST-INSERT form (the chain above already spliced it), so the two
    // dist-added rows stay adjacent and ordered.
    // `--profile sdk` spelling matches the sdk-app's own branded help
    // name (`Usage: aishell --profile sdk`), keeping the launcher and
    // the app help in agreement.
    glob: 'dsh/node_modules/@deepseek-ai/dsh/lib/bin-*.js',
    anchor: 'aishell acp                                   serve automation clients over ACP stdio until the client disconnects\n',
    insert: '  aishell --profile sdk                         serve one SDK runtime until its client disconnects\n',
  },
]

/**
 * Run the brand surgery over one packed app.asar.
 *
 * @param {object} input
 * @param {string} input.asarPath absolute path to the packed app.asar
 * @param {string} input.asarLibDir the @electron/asar package dir (its lib/ is
 *   required'd; the base worktree pnpm store path — the module is imported
 *   from contexts whose own node_modules do not carry the package)
 * @param {string} input.dist the DIST version; {{dist}} rules stamp it
 * @param {(line: string) => void} input.record log sink (one line per call)
 */
export function runAsarBrandSwap({ asarPath, asarLibDir, dist, record }) {
  if (!existsSync(asarPath)) throw new Error(`no app.asar at ${asarPath}`)
  const asarDir = resolve(asarLibDir)
  if (!existsSync(join(asarDir, 'package.json'))) throw new Error(`no @electron/asar at ${asarDir}`)
  // Load the asar library internals directly (CommonJS): disk.js reads the
  // archive header, pickle.js writes it back in Chromium pickle format.
  const requireFromModule = createRequire(import.meta.url)
  const { readFilesystemSync } = requireFromModule(join(asarDir, 'lib', 'disk.js'))
  const { Pickle } = requireFromModule(join(asarDir, 'lib', 'pickle.js'))

  const filesystem = readFilesystemSync(asarPath)
  // @electron/asar's getFile splits the path on path.sep: on win32 the header
  // walk needs native separators, while the rule table stays '/'-canonical.
  const getEntry = relPath => filesystem.getFile(normalize(relPath))
  // CAREFUL: @electron/asar's filesystem.headerSize is the headerPickle length
  // ONLY — the physical content section starts 8 bytes later (the sizePickle
  // prefix). disk.readFileSync uses `8 + headerSize + offset` (verified in
  // @electron/asar@3.4.1 lib/disk.js); all reads and splices here must use the
  // same base or every file lands 8 bytes off (found via a minimal repro).
  const headerSize = filesystem.headerSize
  const base = 8 + headerSize
  const buf = readFileSync(asarPath)
  const headerObj = filesystem.header // live parsed header: { files: {...} }
  // Membership check against the parsed header: @electron/asar's getFile
  // throws on an absent path, so rules whose package ships on a subset of
  // platforms need this non-throwing lookup to distinguish "absent here" from
  // "present but drifted".
  const hasAsarFile = relPath => {
    let node = headerObj
    for (const part of relPath.split('/')) {
      node = node.files?.[part]
      if (node === undefined) return false
    }
    return node.files === undefined && !node.unpacked
  }

  // Planned patches, spliced in later at their original offsets.
  const patches = []

  // Rule-driven brand surgery (plan: web CLI branding, 2026-10-20). The
  // dsh-runtime tree's own CLI surfaces leak the official brand — the web
  // app's help (`aishell web -h` printed "Usage: dsh --profile web" and
  // "Serve the DeepSeek Harness browser UI."), the headless app's help, the
  // outer launcher help (`aishell --help`), and the runtime URL line
  // (`dsh web: http://…`). The runtime copy IS the asar copy (verified:
  // `-h` output shows the D13-only --proxy-auth flag; profiles/official-tree
  // carry no second dsh-web-app). Rules are EXACT-STRING replacements with
  // per-rule expected counts — never word-boundary regexes: `dsh` inside
  // package names (@deepseek-ai/dsh-cmdline), import paths, and env-domain
  // identifiers (DSH_HOME, DSH_WEB_URL — the shell variable the web app
  // registers into agent bash sessions and the tool catalog documents) is a
  // functional contract, not brand, and must survive untouched.
  // `hard: true` rules THROW on 0 occurrences (the leak's main surface —
  // a silently skipped hard rule is a regression); soft rules log a skip so
  // --resume-post re-runs over a patched asar stay idempotent, matching the
  // lib/main.js branch below.
  const readAsarText = relPath => {
    const entry = getEntry(relPath)
    if (entry === null || entry.unpacked) throw new Error(`brand swap: ${relPath} missing or unpacked`)
    const offset = parseInt(entry.offset, 10) + base
    return buf.subarray(offset, offset + entry.size).toString('utf8')
  }
  // Build-time value injection (brand-sweep task, 2026-10-29): a rule's
  // replace/insert text may carry `{{dist}}`, resolved from --dist before
  // the rule loop — single resolution point so the idempotent re-run's
  // "already branded" comparison sees the same resolved string this run
  // would write. The ACP agentInfo version is the one consumer today (the
  // protocol identity must report the DIST version, not the base's 0.0.1
  // placeholder and not the base tag).
  const resolveTemplate = text => text.replaceAll('{{dist}}', dist)
  const appliedCounts = new Map()
  // Working text per file: every rule for a file applies to the output of the
  // previous one (the loop reads the ORIGINAL buffer each time via
  // readAsarText, so rules must chain on this map, not re-read).
  const workText = new Map()
  let brandedAnything = false
  // Glob-rule resolution (rc.5 build, 2026-11-09): the CLI's plugin-command
  // helper chunk is content-addressed by the base's bundler
  // (plugin-BiveYA7h.js on the rc.2 line, plugin-CII1YVYV.js on rc.5) — a
  // pinned hash breaks the build on every base bump. Rules carry
  // { glob } instead of { path }; each resolves against the LIVE asar
  // header to exactly one file, else the build fails loudly (a silent
  // zero-match would strand the plugin-command surfaces unbranded).
  const globCache = new Map()
  const resolveRulePath = rule => {
    if (rule.path !== undefined || rule.glob === undefined) return rule.path
    if (globCache.has(rule.glob)) return globCache.get(rule.glob)
    const prefix = rule.glob.slice(0, rule.glob.indexOf('*'))
    const suffix = rule.glob.slice(rule.glob.indexOf('*') + 1)
    const matches = []
    // Walk the header object generically (the header tree nests one files
    // level per path segment): collect every path whose segments match
    // the glob's single-* form.
    const collect = (node, segs) => {
      for (const [name, child] of Object.entries(node.files ?? {})) {
        const next = [...segs, name]
        if (child.files !== undefined) collect(child, next)
        else {
          const joined = next.join('/')
          if (joined.startsWith(prefix) && joined.endsWith(suffix)
            && joined.length >= prefix.length + suffix.length) matches.push(joined)
        }
      }
    }
    collect(headerObj, [])
    if (matches.length !== 1) {
      throw new Error(`brand swap: glob ${rule.glob} resolved to ${matches.length} files (${matches.slice(0, 3).join(', ')}); the rule table needs exactly one`)
    }
    const [resolved] = matches
    globCache.set(rule.glob, resolved)
    return resolved
  }
  for (const rule of brandRules) {
    rule.path = resolveRulePath(rule)
    if (rule.platforms !== undefined && !rule.platforms.includes(process.platform) && !hasAsarFile(rule.path)) {
      record(`  brand: ${rule.path.split('/').pop()} skip (package absent on ${process.platform})`)
      continue
    }
    const replace = resolveTemplate(rule.replace)
    const before = workText.get(rule.path) ?? readAsarText(rule.path)
    const occurrences = countOccurrences(before, rule.find)
    if (occurrences === 0) {
      // Idempotent re-run (--resume-post over an asar this function already
      // branded): the find-string is gone. A hard rule at 0 is a SKIP only
      // when the replacement is present (proof the surgery ran); with the
      // replacement ALSO absent the base changed the string — that drift
      // must fail the build, not pass silently.
      // {{dist}} rules (external review, 2026-10-30): a re-run with a
      // DIFFERENT --dist (the --fast lane's whole job: version-identity-
      // only change) finds 0 (the literal 0.0.1 placeholder is gone) AND
      // 0 of this run's resolved replace (the asar carries the OLD channel
      // number). The version-shaped sentinel closes that false "drift" —
      // AND the re-stamp below keeps the lane honest: skipping would leave
      // the handshake reporting the old channel number (the battery's
      // identity asserts would fail later and worse, a shipped artifact
      // would lie). So for {{dist}} rules the "skip" is actually a
      // RE-STAMP: replace any prior dist-version at the replacement's
      // position with this run's resolved string.
      // versionStamped is gated on isDistRule at its only CONSUMPTION
      // point (the re-stamp below) but leaks into the generic `branded`
      // check, where it could mask a REAL drift on a non-{{dist}} rule in
      // the same file (the title+version shape proving one rule ran must
      // not vouch for another). Two-step form: `branded` stays generic,
      // the dist-aware acceptance is only consulted by the {{dist}} rule.
      const versionStamped = countOccurrences(before, 'title: "AI Shell",') > 0
        && /version: "\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?"/.test(before)
      const isDistRule = rule.replace.includes('{{dist}}')
      const branded = countOccurrences(before, replace) > 0
        || countOccurrences(before, 'aishell web') > 0 || countOccurrences(before, 'program.name("aishell")')
        || (isDistRule && versionStamped)
      if (!rule.hard || !branded) {
        if (!rule.hard) {
          record(`  brand: ${rule.path.split('/').pop()} skip (already clean): ${rule.find.slice(0, 50)}`)
          continue
        }
        throw new Error(`brand swap: ${rule.path}: expected ${rule.expect} x ${JSON.stringify(rule.find.slice(0, 60))}, found 0, and the replacement is absent — base string drift, inspect and update the rule table`)
      }
      if (isDistRule && versionStamped) {
        // Re-stamp: swap the previously-baked dist version for this run's.
        // Anchored on the title line so the splice cannot wander into
        // unrelated version literals; only the version VALUE changes.
        const restamped = before.replace(
          /(name: "aishell-acp",\n\t\t\t\t\ttitle: "AI Shell",\n\t\t\t\t\tversion: ")[^"]*(")/,
          `$1${dist}$2`,
        )
        if (restamped !== before) {
          workText.set(rule.path, restamped)
          appliedCounts.set(rule.path, (appliedCounts.get(rule.path) ?? 0) + 1)
          brandedAnything = true
          record(`  brand: ${rule.path.split('/').pop()} re-stamp dist version → ${dist}`)
          continue
        }
      }
      record(`  brand: ${rule.path.split('/').pop()} skip (already branded): ${rule.find.slice(0, 50)}`)
      continue
    }
    if (occurrences !== rule.expect) {
      // Exact-count contract: a drift in EITHER direction means the base
      // changed the string — fail the build rather than half-branding.
      throw new Error(`brand swap: ${rule.path}: expected ${rule.expect} x ${JSON.stringify(rule.find.slice(0, 60))}, found ${occurrences}`)
    }
    const after = before.split(rule.find).join(replace)
    workText.set(rule.path, after)
    appliedCounts.set(rule.path, (appliedCounts.get(rule.path) ?? 0) + occurrences)
    brandedAnything = true
  }
  for (const rule of brandInserts) {
    rule.path = resolveRulePath(rule)
    const insert = resolveTemplate(rule.insert)
    const before = workText.get(rule.path) ?? readAsarText(rule.path)
    if (countOccurrences(before, insert) > 0) {
      record(`  brand: ${rule.path.split('/').pop()} insert skip (already present)`)
      continue
    }
    const anchors = countOccurrences(before, rule.anchor)
    if (anchors !== 1) {
      throw new Error(`brand swap: ${rule.path}: insert anchor expected 1 x ${JSON.stringify(rule.anchor.slice(0, 60))}, found ${anchors} — base string drift, inspect and update the insert table`)
    }
    const after = before.replace(rule.anchor, `${rule.anchor}${insert}`)
    workText.set(rule.path, after)
    appliedCounts.set(rule.path, (appliedCounts.get(rule.path) ?? 0) + 1)
    brandedAnything = true
    record(`  brand: ${rule.path.split('/').pop()} — inserted example row`)
  }
  // One patch entry per file, built from the fully-chained working text.
  for (const [path, text] of workText) {
    const entry = getEntry(path)
    patches.push({ path, origOffset: parseInt(entry.offset, 10), origSize: entry.size, content: Buffer.from(text, 'utf8') })
  }
  for (const [path, count] of appliedCounts) {
    record(`  brand: ${path.split('/').pop()} — ${count} strings`)
  }

  // desktop-runtime.json (design §2.2b): the runtime descriptor records
  // sha256+bytes of EVERY file in the dsh tree. Production main.js only
  // reads its structure (no hash verification — verified in the shipped
  // bundle), but the patched files must stay self-consistent so a future
  // base that turns verification on, or an upgrade-qualification script,
  // never sees a stale hash. Refresh each patched dsh-tree entry, then
  // patch the descriptor itself through the same splice chain.
  const runtimeDescPath = 'dsh/desktop-runtime.json'
  const runtimeDescEntry = getEntry(runtimeDescPath)
  if (runtimeDescEntry !== null && !runtimeDescEntry.unpacked && appliedCounts.size > 0) {
    const descriptor = JSON.parse(readAsarText(runtimeDescPath))
    let refreshed = 0
    for (const file of descriptor.files ?? []) {
      const patch = patches.find(p => p.path === `dsh/${file.path}`)
      if (patch === undefined) continue
      file.sha256 = createHash('sha256').update(patch.content).digest('hex')
      file.bytes = patch.content.length
      refreshed++
    }
    const descContent = Buffer.from(`${JSON.stringify(descriptor, undefined, 2)}\n`, 'utf8')
    // The original descriptor ends with a newline (writeDesktopRuntime uses
    // the same template); preserve byte shape by matching the original's
    // trailing-newline convention.
    const origDesc = readAsarText(runtimeDescPath)
    const normalized = origDesc.endsWith('\n') ? descContent : Buffer.from(JSON.stringify(descriptor, undefined, 2), 'utf8')
    patches.push({ path: runtimeDescPath, origOffset: parseInt(runtimeDescEntry.offset, 10), origSize: runtimeDescEntry.size, content: normalized })
    record(`  brand: desktop-runtime.json — ${refreshed} file hashes refreshed`)
  }

  // 1. Locale brand strings (en + zh tables plus code comments) in lib/main.js.
  // Idempotent: --resume-post can run over an asar this function already
  // patched (0 occurrences left) — skip instead of erroring, so the post-build
  // phase is safely re-runnable.
  const mainEntry = getEntry('lib/main.js')
  if (mainEntry === null || mainEntry.unpacked) throw new Error('brand swap: lib/main.js missing or unpacked')
  const mainOffset = parseInt(mainEntry.offset, 10) + base
  const before = buf.subarray(mainOffset, mainOffset + mainEntry.size).toString('utf8')
  const after = before.replaceAll('DeepSeek Harness', 'AI Shell')
  if (after !== before) {
    patches.push({ path: 'lib/main.js', origOffset: parseInt(mainEntry.offset, 10), origSize: mainEntry.size, content: Buffer.from(after, 'utf8') })
  } else {
    record('  brand: lib/main.js already clean (0 DeepSeek Harness strings) — skip')
  }

  // 2. Welcome wordmark (byte copy; a size change shifts later offsets).
  const svgEntry = getEntry('renderer/assets/welcome-brand.svg')
  if (svgEntry === null || svgEntry.unpacked) throw new Error('brand swap: welcome-brand.svg missing or unpacked')
  patches.push({ path: 'renderer/assets/welcome-brand.svg', origOffset: parseInt(svgEntry.offset, 10), origSize: svgEntry.size, content: readFileSync(WELCOME_BRAND_SVG) })

  // Update header entry sizes and shift the offsets of every LATER file.
  // Comparisons use original offsets throughout, so the per-patch deltas
  // accumulate correctly regardless of patch order or size changes.
  patches.sort((a, b) => a.origOffset - b.origOffset)
  const entryFor = path => {
    const parts = path.split('/')
    let node = headerObj
    for (let i = 0; i < parts.length - 1; i++) node = node.files[parts[i]]
    return node.files[parts[parts.length - 1]]
  }
  const setEntrySize = (path, size) => { entryFor(path).size = size }
  // electron-builder stamps every packed file with a SHA256 integrity record
  // (whole-file hash + per-4MiB block hashes). Patched content must refresh
  // it or the archive is self-inconsistent (Electron's embedded-integrity
  // fuse would reject the file where enabled).
  const refreshIntegrity = (path, content) => {
    const entry = entryFor(path)
    if (entry.integrity === undefined) return
    const BLOCK = entry.integrity.blockSize ?? 4194304
    const blocks = []
    for (let off = 0; off < content.length || off === 0; off += BLOCK) {
      blocks.push(createHash('sha256').update(content.subarray(off, off + BLOCK)).digest('hex'))
      if (off + BLOCK >= content.length) break
    }
    entry.integrity.hash = blocks.length === 1 && content.length <= BLOCK ? blocks[0] : createHash('sha256').update(content).digest('hex')
    entry.integrity.blocks = blocks
  }
  // Snapshot every entry's ORIGINAL offset BEFORE the first patch is applied.
  // The shift loop must compare the snapshotted original — not the entry's
  // live offset, which earlier iterations of this very loop have already
  // moved (0.0.1-alpha.34 full build: patches at mixed +/- deltas left
  // lib/main.js recorded 40 bytes early — its live offset had drifted past a
  // later patch's origOffset and got shifted twice; the main process died
  // with a SyntaxError mid-regex at a truncated file head. Proven by
  // /tmp/asar-splice-repro.mjs: live-offset comparison corrupts a synthetic
  // 5-file archive, snapshotted comparison reads back clean).
  const origOffsetOf = new Map()
  const snapshotOffsets = n => {
    if (!n.files) return
    for (const child of Object.values(n.files)) {
      if (child.offset !== undefined) origOffsetOf.set(child, parseInt(child.offset, 10))
      snapshotOffsets(child)
    }
  }
  snapshotOffsets(headerObj)
  for (const p of patches) {
    const delta = p.content.length - p.origSize
    setEntrySize(p.path, p.content.length)
    refreshIntegrity(p.path, p.content)
    const walk = n => {
      if (!n.files) return
      for (const child of Object.values(n.files)) {
        if (child.offset !== undefined && origOffsetOf.get(child) > p.origOffset) {
          child.offset = String(parseInt(child.offset, 10) + delta)
        }
        walk(child)
      }
    }
    walk(headerObj)
  }

  // Rebuild: [sizePickle][headerPickle][original content with patches spliced in].
  const headerPickle = Pickle.createEmpty()
  headerPickle.writeString(JSON.stringify(headerObj))
  const headerBuf = headerPickle.toBuffer()
  const sizePickle = Pickle.createEmpty()
  sizePickle.writeUInt32(headerBuf.length)
  const sizeBuf = sizePickle.toBuffer()

  const beforeSize = buf.length
  const chunks = [sizeBuf, headerBuf]
  let lastEnd = base
  for (const p of patches) {
    const start = p.origOffset + base
    chunks.push(buf.subarray(lastEnd, start), p.content)
    lastEnd = start + p.origSize
  }
  chunks.push(buf.subarray(lastEnd))
  writeFileSync(asarPath, Buffer.concat(chunks))
  const afterSize = statSync(asarPath).size

  // Post-splice read-back gate (the alpha.34 lesson): counting replacement
  // hits can NEVER catch an offset bookkeeping error — the brand rule counts
  // matched, the file sizes matched, yet the directory pointed 40 bytes into
  // the wrong file. Re-read the patched archive with @electron/asar's own
  // reader and verify EVERY integrity-carrying entry's bytes at its RECORDED
  // offset. Files the surgery intentionally rewrote (desktop-runtime.json
  // keeps a stale integrity by design — its content is refreshed but the
  // entry's integrity record dates from electron-builder's original stamp)
  // are exempted; their content correctness is covered by the JSON parse +
  // hash refresh above.
  {
    const reread = readFilesystemSync(asarPath)
    const rereadBase = 8 + reread.headerSize
    const rereadBuf = readFileSync(asarPath)
    const exempt = new Set([runtimeDescPath])
    const mismatches = []
    const verifyWalk = (n, prefix) => {
      if (!n.files) return
      for (const [name, child] of Object.entries(n.files)) {
        const path = prefix === '' ? name : `${prefix}/${name}`
        if (child.offset !== undefined && !child.unpacked && child.integrity !== undefined && !exempt.has(path)) {
          const off = parseInt(child.offset, 10) + rereadBase
          const got = createHash('sha256').update(rereadBuf.subarray(off, off + child.size)).digest('hex')
          if (got !== child.integrity.hash) mismatches.push(path)
        }
        verifyWalk(child, path)
      }
    }
    verifyWalk(reread.header, '')
    if (mismatches.length > 0) {
      throw new Error(`brand swap: asar read-back gate FAILED — ${mismatches.length} entry(ies) fail their integrity hash at the RECORDED offset (${mismatches.slice(0, 5).join(', ')}${mismatches.length > 5 ? ', …' : ''}); the archive on disk is corrupt, do NOT ship — this is a splice bookkeeping defect, not a packaging flake`)
    }
    record(`  brand: asar read-back gate — every integrity-carrying entry verified at its recorded offset (${filesWithIntegrity(reread.header)} entries)`)
  }
  record(`  brand: asar patched in place (${(beforeSize / 1048576).toFixed(1)} → ${(afterSize / 1048576).toFixed(1)} MB, ${[...appliedCounts.values()].reduce((a, b) => a + b, 0) + countOccurrences(after, 'AI Shell')} AI Shell strings)`)
}

/** Count integrity-carrying, non-unpacked entries (read-back gate log line). */
function filesWithIntegrity(headerNode) {
  let count = 0
  const walk = n => {
    if (!n.files) return
    for (const child of Object.values(n.files)) {
      if (child.offset !== undefined && !child.unpacked && child.integrity !== undefined) count++
      walk(child)
    }
  }
  walk(headerNode)
  return count
}

function countOccurrences(haystack, needle) {
  return haystack.split(needle).length - 1
}

/**
 * Read one packed file's text out of a packed app.asar (gate helper — the
 * brand gate checks the {{dist}} stamps inside the two files the surgery
 * stamps, without extracting anything).
 */
export function readPackedFile({ asarPath, asarLibDir, relPath }) {
  const requireFromModule = createRequire(import.meta.url)
  const { readFilesystemSync } = requireFromModule(join(resolve(asarLibDir), 'lib', 'disk.js'))
  const filesystem = readFilesystemSync(asarPath)
  const entry = filesystem.getFile(normalize(relPath))
  if (entry === null || entry.unpacked) throw new Error(`readPackedFile: ${relPath} missing or unpacked in ${asarPath}`)
  const base = 8 + filesystem.headerSize
  const buf = readFileSync(asarPath)
  const offset = parseInt(entry.offset, 10) + base
  return buf.subarray(offset, offset + entry.size).toString('utf8')
}
