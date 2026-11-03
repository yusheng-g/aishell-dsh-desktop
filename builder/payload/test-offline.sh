#!/usr/bin/env bash
# Offline dry-run for the generated payload (A1 Phase 2 validation).
#
# Usage:
#   bash builder/payload/test-offline.sh [--keep <dir>]
#
# Simulates the preinstaller's install path without packaging the app:
# a scratch profile is created, the payload's tgz are referenced via file:
# overrides (exactly what the preinstaller will write), and pnpm install
# --offline must succeed and place all six plugins.
#
# The dry-run validates the payload contract, not the preinstaller trigger
# (that is the AC7 integration test on the real artifact — plan §2.2).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
PAYLOAD="$HERE/out"
KEEP=""
while [ $# -gt 0 ]; do
  case "$1" in
    --keep) KEEP="${2:?--keep requires a path}"; shift 2 ;;
    *) shift ;;
  esac
done

[ -f "$PAYLOAD/aishell-payload-manifest.json" ] \
  || { echo "payload not generated — run node builder/payload/closure.mjs first" >&2; exit 1; }

# Match the officially bundled pnpm (root packageManager: pnpm@11.7.0) when the
# stand-alone copy is available; fall back to the system pnpm with a warning.
PNPM_BIN="$(command -v pnpm)"
PNPM_VER="$(pnpm --version 2>/dev/null || echo unknown)"
if [ -f /tmp/aishell-pnpm-11/package/bin/pnpm.mjs ]; then
  PNPM_RUN=(node /tmp/aishell-pnpm-11/package/bin/pnpm.mjs)
else
  PNPM_RUN=("$PNPM_BIN")
fi
echo "pnpm: $PNPM_VER ${PNPM_RUN[*]}"

PROFILE="${KEEP:-$(mktemp -d /tmp/aishell-offline-XXXXXX)}"
mkdir -p "$PROFILE"
CLEANUP=0
[ -n "$KEEP" ] || CLEANUP=1
trap '[ "$CLEANUP" = 1 ] && rm -rf "$PROFILE" || true' EXIT

# The payload directory is referenced from the profile as a sibling named
# aishell-payload, matching the extraResources layout the app will ship.
rm -rf "$PROFILE/aishell-payload"
cp -r "$PAYLOAD" "$PROFILE/aishell-payload"

python3 - "$PROFILE" <<'PY'
import json, os, sys
profile = sys.argv[1]
manifest = json.load(open(f'{profile}/aishell-payload/aishell-payload-manifest.json'))
# Profile manifest: plugin tgz as file: deps, @deepseek-ai/* as peers.
# In the real app the Host's install-anchor BFS resolves those peers against
# the packaged official tree; pnpm itself never fetches them. To keep this
# dry-run faithful, the workspace overrides link the peer domain to an
# official-tree stand-in (experiment host runtime), mirroring the packaged
# layout the preinstaller will see.
deps = {}
for entry in manifest['plugins']:
    deps[entry['name']] = f"file:./aishell-payload/{entry['file']}"
peers = {p['name']: '*' for p in manifest['peers'] if p['source'] == 'official-tree'}
pkg = {
    'name': 'aishell-offline-dryrun',
    'private': True,
    'dependencies': deps,
    'peerDependencies': peers,
    'dsh': {'profile': {'bundles': ['@huaweidevtools/aishell-dsh-base']}},
}
# NOTE: no packageManager field, on purpose. Pinning it makes pnpm 12 resolve
# itself as a config dependency through its package mirror (fresh HOME →
# empty mirror → offline failure); leaving it unset lets the corepack shim
# resolve its last-known-good version straight from COREPACK_HOME's cache,
# which the install below pins to the invoking user's real cache.
open(f'{profile}/package.json', 'w').write(json.dumps(pkg, indent=2) + '\n')
# The official-tree stand-in for @deepseek-ai/* peers comes from the
# preinstaller's materialized copy (~/.aishell/.official-tree/<version>/ from
# any verified artifact); override with AISHELL_OFFICIAL_TREE.
import os
HOST_STANDIN = os.environ.get('AISHELL_OFFICIAL_TREE')
if not HOST_STANDIN:
    import glob as _g
    cands = sorted(_g.glob(os.path.expanduser('~/.aishell/.official-tree/*/node_modules/@deepseek-ai')))
    HOST_STANDIN = cands[-1] if cands else ''
if not HOST_STANDIN:
    raise SystemExit('no official-tree stand-in: run any verified artifact once (preinstall materializes ~/.aishell/.official-tree), or set AISHELL_OFFICIAL_TREE')
workspace = ['packages:', '  - .', '', 'nodeLinker: hoisted', 'autoInstallPeers: false', '', 'overrides:']
for name, spec in sorted(manifest['overrides'].items()):
    workspace.append(f"  {json.dumps(name)}: {json.dumps(spec)}")
for name in sorted(peers):
    workspace.append(f"  {json.dumps(name)}: {json.dumps('link:' + os.path.join(HOST_STANDIN, name))}")
open(f'{profile}/pnpm-workspace.yaml', 'w').write('\n'.join(workspace) + '\n')
print(f'profile manifest written: {len(deps)} deps, {len(peers)} peers, {len(manifest["overrides"]) + len(peers)} overrides')
PY

# corepack shim network pin (2026-11-03 flake fix): the shim resolves pnpm
# per project; with no packageManager pin in the generated manifest it asks
# the registry for "pnpm/latest" — on an unreliable network that fetch
# intermittently times out and crashes the dry-run, and the `tail -5` below
# truncates the crash to its last line, hiding the cause. The generated
# manifest pins the pnpm the environment already cached, and COREPACK_HOME
# points back at the invoking user's cache even under the fresh HOME below,
# so the OFFLINE dry-run never touches the network while the pnpm store
# still lives in the fresh HOME (the isolation the dry-run exists for).
USER_COREPACK_HOME="${COREPACK_HOME:-$HOME/.cache/node/corepack}"

cd "$PROFILE"
echo "== pnpm install --offline (fresh HOME, no cache) =="
FRESH_HOME="$(mktemp -d /tmp/aishell-offline-home-XXXXXX)"
HOME="$FRESH_HOME" COREPACK_HOME="$USER_COREPACK_HOME" "${PNPM_RUN[@]}" install --offline --ignore-scripts 2>&1 | tail -5
rm -rf "$FRESH_HOME"

echo
echo "== plugin presence =="
ls node_modules/@huaweidevtools/ | sort
N=$(ls node_modules/@huaweidevtools/ | wc -l)
# Eight plugin packages since the 0.0.12 payload line (PAYLOAD-IN.md): the
# MCP server tgz left the payload when ops-deploy split into aishell-deploy +
# aishell-e2b (the deploy plugin runs its tools in-process). The
# mcp-huaweicloud-ops-deploy assertion below was removed with it.
[ "$N" -eq 8 ] || { echo "expected 8 plugin packages, found $N" >&2; exit 1; }
echo "offline dry-run OK ($N plugin packages present)"
