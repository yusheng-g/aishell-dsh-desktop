#!/usr/bin/env node
/**
 * Bash-side shim for build-status telemetry (release.sh and friends).
 *
 *   node builder/dashboard/emit.mjs --dist <V> --target <T> --phase <phase>
 *         [--detail "..."] [--error "..."] [--mode full|fast] [--artifact p] [--sha h]
 *
 * Every flag is optional except phase semantics live in status.mjs. Exit code
 * is ALWAYS 0 — release.sh calls this under `|| true` too, but a telemetry
 * shim that can fail loudly would eventually be "fixed" by someone removing
 * the calls. Fail silent, stay installed.
 */
import { emitStatus } from './status.mjs'

const argv = process.argv.slice(2)
const get = flag => {
  const i = argv.indexOf(flag)
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : undefined
}

emitStatus({
  dist: get('--dist'),
  target: get('--target'),
  phase: get('--phase'),
  detail: get('--detail'),
  error: get('--error'),
  mode: get('--mode'),
  artifact: get('--artifact'),
  sha: get('--sha'),
})
process.exit(0)
