#!/usr/bin/env bash
# Closure generator clean-slate test (the alpha.11 stale-pin lesson).
#
# Usage:
#   bash builder/payload/test-cleanup.sh
#
# Drives closure.mjs against a synthetic repo (one plugin tgz, one external
# dep in a fake pnpm store) with an OUT_DIR pre-seeded with stale files:
#   - a superseded-version tgz from an "earlier pin"
#   - a stale manifest and a foreign file
# A successful run must leave OUT_DIR holding ONLY the files the current
# generation produces — a stale survivor rides into the artifact as dead
# weight (the builder's post-build copies out/ wholesale), which shipped in
# the first alpha.11 cut: 7 superseded 0.0.2 tgz under a manifest naming
# only 0.0.3.
#
# The synthetic fixtures keep this self-contained: no plugins repo, no real
# store, no network. The full-fidelity path (real pins, real store, offline
# install) stays with test-offline.sh on a generated payload.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
CLOSURE="$HERE/closure.mjs"

SCRATCH="$(mktemp -d /tmp/aishell-closure-test-XXXXXX)"
trap 'rm -rf "$SCRATCH"' EXIT
IN_DIR="$SCRATCH/in"
OUT_DIR="$SCRATCH/out"
REPO="$SCRATCH/repo"
mkdir -p "$IN_DIR" "$OUT_DIR" "$REPO"

# ---- synthetic plugin tgz (the only IN pin) ----
PLUGIN_SRC="$SCRATCH/plugin-src"
mkdir -p "$PLUGIN_SRC/package"
cat > "$PLUGIN_SRC/package/package.json" <<'EOF'
{
  "name": "@huaweidevtools/aishell-dsh-brand",
  "version": "0.0.3",
  "dependencies": { "zod": "^3.0.0" }
}
EOF
tar -czf "$IN_DIR/huaweidevtools-aishell-dsh-brand-0.0.3.tgz" -C "$PLUGIN_SRC" package

# ---- synthetic pnpm store: zod@3.3.0 as the closure dep ----
ZOD_DIR="$REPO/node_modules/.pnpm/zod@3.3.0/node_modules/zod"
mkdir -p "$ZOD_DIR"
cat > "$ZOD_DIR/package.json" <<'EOF'
{ "name": "zod", "version": "3.3.0" }
EOF

# ---- seed OUT_DIR with the stale past ----
STALE_TGZ="huaweidevtools-aishell-dsh-brand-0.0.2.tgz"
printf 'superseded pin' > "$OUT_DIR/$STALE_TGZ"
printf 'stale manifest' > "$OUT_DIR/aishell-payload-manifest.json"
printf 'stray file' > "$OUT_DIR/leftover-note.txt"

# ---- run the generator ----
node "$CLOSURE" --in "$IN_DIR" --out "$OUT_DIR" --repo "$REPO" --target linux-x64 2>/dev/null

# ---- assertions ----
fail() { echo "FAIL: $1" >&2; exit 1; }

[ ! -e "$OUT_DIR/$STALE_TGZ" ] \
  || fail "superseded-version tgz survived the regeneration ($STALE_TGZ)"
[ ! -e "$OUT_DIR/leftover-note.txt" ] \
  || fail "foreign file survived the regeneration (leftover-note.txt)"

python3 - "$OUT_DIR" <<'EOF' || exit 1
import json, sys
out = sys.argv[1]
m = json.load(open(f'{out}/aishell-payload-manifest.json'))
names = {e['name']: e for e in m['plugins'] + m['closure']}
assert names['@huaweidevtools/aishell-dsh-brand']['version'] == '0.0.3', 'plugin entry wrong'
assert names['zod']['version'] == '3.3.0', 'closure entry wrong'
assert m['digest'], 'digest missing'
# The manifest must name every file that remains: a file on disk that the
# manifest does not name is exactly the dead-weight shape this test guards.
import os
on_disk = {f for f in os.listdir(out) if f.endswith('.tgz')}
named = {e['file'] for e in m['plugins'] + m['closure']}
assert on_disk == named, f'tgz on disk but not in manifest: {on_disk - named}'
print(f'manifest OK: {len(m["plugins"])} plugin + {len(m["closure"])} closure, disk==manifest')
EOF

# The preinstall module rides along by copy-back, not by name in the manifest.
[ -f "$OUT_DIR/aishell-preinstall.mjs" ] \
  || fail "preinstall module not copied back into OUT_DIR"

echo "PASS: clean-slate regeneration (stale pin, stale manifest, foreign file all purged)"
