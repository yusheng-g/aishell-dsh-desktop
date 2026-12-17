#!/usr/bin/env bash
# Unified release entry point for the aishell-dsh-desktop dist repo.
#
# One wrapper over the existing chain — it CALLS ONLY: builder/cli.mjs,
# builder/verify/verify.sh, builder/release/refresh-feeds.sh, hcloud obs,
# curl — and never modifies their internals (explicit non-goal of the task).
#
# Subcommands (all accept --target <linux-x64|linux-arm64|win-x64|mac-x64|mac-arm64>,
# default linux-x64; the five-platform dispatch shape exists from day one):
#   check              environment self-check (recorded field traps as gates).
#                      AISHELL_CHECK_SCOPE=build (set by the build gate) downgrades
#                      the release-side items (4/11 hcloud/bucket-root) to WARN —
#                      a build-only host must not be blocked from building.
#   build <V>          build version V (FULL chain ~45 min by default; --fast
#                      = --resume-post ~3 min, valid ONLY when asar-compiled
#                      content is unchanged — see the lane rationale inline).
#                      mac targets run NATIVELY on a darwin host (2026-10-26,
#                      v38/v39/v40 precedent — check gate -> tag gate -> cli.mjs
#                      -> dmg spot checks incl. sealed-payload sha pins); any
#                      other host keeps the manual-mode copy-back print.
#   battery <V>        full verify battery incl. --update vs a local OBS stand-in
#                      (Linux targets only — the mac leg has no battery yet)
#   (publish)         REMOVED 2026-11-11 — the formal release is the manual
#                      four steps in builder/release/RELEASE-ONE-LINER.md,
#                      run on the owner's "传latest" word alone.
#                      public pull-back three-way sha check, then refresh-feeds
#   all <V>            check -> build -> battery (--skip-battery) — ends at
#                      the battery; latest is the owner's word
#
# Idempotent by construction: fixed filenames everywhere, OBS objects
# overwrite in place, and every subcommand is runnable standalone (the
# manual dispatch path through cli.mjs / verify.sh stays fully usable).
set -euo pipefail

SCRIPT_PATH="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"
HERE="$(cd "$(dirname "$0")" && pwd)"
DIST_REPO="$(cd "$HERE/../.." && pwd)"

# Build-status telemetry (builder/dashboard/status.mjs, best-effort by law):
# phase events from release.sh + cli.mjs feed the local dashboard
# (node builder/dashboard/serve.mjs → http://localhost:8765). Fire-and-forget
# on both sides — emit.mjs always exits 0 and `|| true` guards the exec itself,
# so a broken or missing dashboard can never redden a build.
status_emit() { node "$DIST_REPO/builder/dashboard/emit.mjs" "$@" >/dev/null 2>&1 || true; }

# Fixed contracts (do not derive these at runtime — they ARE the release law).
PINNED_TAG="dsh-v0.3.0-rc.2"
OFFICIAL_BASE_VERSION="0.3.0-rc.2"  # packaged asar manifest version; the DIST version lives ONLY in resources/aishell-version
KEEP_WORKTREE="$DIST_REPO/../aishell-base-worktree"
BASE_REPO="$DIST_REPO/../deepseek-harness"
OBS_BUCKET="obs://aishell/pkg"
OBS_PUBLIC="https://aishell.obs.cn-north-4.myhuaweicloud.com/pkg"
BATTERY_ROOT="/tmp/aishell-release-battery"

CHECK_FAILS=0
pass() { echo "PASS: $*"; }
warn() { echo "WARN: $*"; }
fail() { echo "FAIL: $*"; CHECK_FAILS=$((CHECK_FAILS + 1)); }

usage() {
  cat <<'EOF'
Usage: release.sh <subcommand> [flags]

Subcommands:
  check                 Environment self-check: proxy case-sweep, ELECTRON_RUN_AS_NODE,
                        mirror reachability, hcloud credentials, base worktree state,
                        payload pins, target specifics, disk space. Runs every check,
                        reports all failures, exits 1 if any FAIL.
  build <V>             Build dist version V through builder/cli.mjs.
                        --fast   resume-post lane (~3 min) — ONLY when asar-compiled
                                 content is unchanged since the last full build
                                 (version-identity-only change). Operator's assertion.
                        --full   full chain (~45 min) — the default, the safe lane.
                        --force  wipe an existing builder/out/<V> before rebuilding.
                        --tag    create the release tag v<V> at HEAD (release-tag law:
                                 a build without its tag is refused; this satisfies it
                                 in the same command).
  battery <V>           Stand up the /tmp OBS-shaped stand-in, run verify.sh --update
                        PLUS the preserved-HOME upgrade leg (--previous auto-detected
                        from builder/out's prior version; base-upgrade-law §2).
                        --skip-upgrade-leg bypasses it ONLY for identity bumps
                        (base+payload unchanged). Red aborts; the stand-in is kept
                        for post-mortem on red.
  (no publish command — the formal release is MANUAL, by owner decision
                        2026-11-11: the subcommand was the "传latest" equivalent
                        and a green-battery session ran it as a staging step once
                        (latest flipped before the hand test). On the owner's
                        "传latest": the four manual steps in
                        builder/release/RELEASE-ONE-LINER.md — latest/ upload
                        (own-target only), feed merge, refresh-feeds sweep,
                        pull-back verify.)
  all <V>               check -> build -> battery. Any red step stops the line.
                        --skip-battery omits the battery step. The lane ends at
                        the battery on purpose: the version-dir staging is
                        manual hcloud cp and latest is the owner's word
                        (RELEASE-ONE-LINER.md).

Common flags:
  --target <linux-x64|linux-arm64|win-x64|mac-x64|mac-arm64>   (default linux-x64)
  -h / --help                                this help

Notes:
  build/battery for linux-arm64 are MANUAL MODE on non-arm64 hosts (no
  cross-compilation): build prints the exact commands to run on the arm machine
  and exits 0. See docs/release-runbook.md for the full flow.

  build/battery for mac-* are MANUAL MODE on non-mac hosts (same law:
  the official chain executes target binaries and enforces a macOS build host):
  build prints the on-machine commands (docs/mac-build-guide.md) and exits 0;
  battery has no mac lane yet (verify.sh is Linux-only) and exits 1; latest
  runs the standard OBS flow (dmg rides the same tar/sha/feed rules).
EOF
}

artifact_name() {
  case "$1" in
    linux-x64)  echo "ai-shell-linux-x64.AppImage" ;;
    linux-arm64) echo "ai-shell-linux-arm64.tar.gz" ;;
    win-x64)    echo "ai-shell-win-x64-setup.exe" ;;
    mac-x64)    echo "ai-shell-mac-x64.dmg" ;;
    mac-arm64)  echo "ai-shell-mac-arm64.dmg" ;;
    *) echo "unsupported target $1" >&2; return 1 ;;
  esac
}

# ---------- arg parsing ----------
CMD=""
V=""
TARGET="linux-x64"
FAST=0
FORCE=0
YES=0
SKIP_BATTERY=0
SKIP_UPGRADE_LEG=0
TAGOPT=0

# Version-shape helpers — defined ABOVE the parser because parse-time checks
# (the --tag contradiction below) call them.
semver_shaped() {
  printf '%s' "$1" | grep -qE '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$'
}

# Test-build channel (owner decision 2026-10-30): a version whose prerelease
# segment carries '-test' (9.9.9-test-acp, 0.0.1-alpha.42-test-repro) is a
# THROWAWAY build — the version string is the anchor because it travels with
# the artifact (out dir name, feed version, aishell-version file); a CLI flag
# would not. Test builds use the FRONT DOOR (release.sh, with the check gate)
# instead of bypassing release.sh for cli.mjs — the bypass skipped every gate,
# which was the incident that motivated this lane. Behavior: tag gate and
# changelog audit are SKIPPED (a test build is not a release; no tag, no
# changelog entry), release-side check items downgrade to WARN (they already
# do under AISHELL_CHECK_SCOPE=build), and latest staging REFUSES the version
# outright — a test artifact must never reach the public channel.
test_version() {
  # Multi-digit segments: the patch number grows past 9 (0.0.10+) — a
  # single-digit class silently refuses every later test version (found
  # when the first 0.0.10-form number reached this gate).
  printf '%s' "$1" | grep -qE '^[0-9]+\.[0-9]+\.[0-9]+-[0-9A-Za-z.-]*test([-.]|$)'
}

while [ $# -gt 0 ]; do
  case "$1" in
    check|build|battery|all)
      [ -z "$CMD" ] || { echo "error: multiple subcommands ($CMD, $1)" >&2; usage; exit 2; }
      CMD="$1"; shift ;;
    --target)
      [ $# -ge 2 ] || { echo "error: --target needs a value" >&2; usage; exit 2; }
      TARGET="$2"; shift 2 ;;
    --fast) FAST=1; shift ;;
    --full) FAST=0; shift ;;
    --force) FORCE=1; shift ;;
    --yes) YES=1; shift ;;
    --tag) TAGOPT=1; shift ;;
    --skip-battery) SKIP_BATTERY=1; shift ;;
    --skip-upgrade-leg) SKIP_UPGRADE_LEG=1; shift ;;
    -h|--help) usage; exit 2 ;;
    --*) echo "error: unknown flag $1" >&2; usage; exit 2 ;;
    *)
      if [ -z "$CMD" ]; then
        if [ "$1" = "publish" ]; then
          echo "error: publish was REMOVED (owner decision 2026-11-11) — the formal release is the manual four steps in builder/release/RELEASE-ONE-LINER.md, on the owner's 传latest word alone; the version-dir staging is plain hcloud cp" >&2
        else
          echo "error: unknown subcommand $1" >&2
        fi
        usage; exit 2
      elif [ -n "$V" ]; then echo "error: unexpected extra argument $1" >&2; usage; exit 2
      else V="$1"; shift; fi ;;
  esac
done

case "$TARGET" in
  linux-x64|linux-arm64|win-x64|mac-x64|mac-arm64) ;;
  *) echo "error: unsupported target '$TARGET' (expected linux-x64|linux-arm64|win-x64|mac-x64|mac-arm64)" >&2; usage; exit 2 ;;
esac

[ -n "$CMD" ] || { usage; exit 2; }
case "$CMD" in
  check) [ -z "$V" ] || { echo "error: check takes no version argument" >&2; usage; exit 2; } ;;
  *) [ -n "$V" ] || { echo "error: $CMD needs a version (e.g. 0.0.1-alpha.27)" >&2; usage; exit 2; } ;;
esac
if [ "$CMD" != build ] && [ "$CMD" != all ]; then
  [ "$FORCE" = 0 ] || { echo "error: --force only applies to build (and all, passed through)" >&2; usage; exit 2; }
  [ "$FAST" = 0 ] || { echo "error: --fast only applies to build (and all, passed through)" >&2; usage; exit 2; }
  [ "$TAGOPT" = 0 ] || { echo "error: --tag only applies to build (and all, passed through)" >&2; usage; exit 2; }
fi

# Contradictory intent (2026-10-30 test-build lane): --tag on a -test version
# asks to mint a release tag for a throwaway build — refuse at the door rather
# than silently dropping the flag in the tag gate's skip branch. (The helper
# sits ABOVE the argument parser on purpose: this check runs at parse time.)
if [ "$TAGOPT" = 1 ] && [ -n "$V" ] && test_version "$V"; then
  echo "error: --tag contradicts a -test version ('$V') — test builds skip the release tag by design; drop --tag or use a real version" >&2
  exit 2
fi

# ---------- check ----------
cmd_check() {
  echo "== check: dist repo $DIST_REPO, target $TARGET =="
  local host_arch
  host_arch="$(uname -m)"

  # 1. Proxy six-variable sweep. The recorded trap (BUILD-LINUX.md): upper/lower
  #    case forms pointing at different endpoints make different tools hit
  #    different ports. Disagreement = FAIL. Consistently set = fine (the
  #    script may be invoked behind a deliberate proxy) — noted, not failed.
  local name upper lv uv
  for name in http_proxy https_proxy all_proxy; do
    upper="$(printf '%s' "$name" | tr '[:lower:]' '[:upper:]')"
    lv="${!name:-}"
    uv="${!upper:-}"
    if [ -z "$lv" ] && [ -z "$uv" ]; then
      pass "1. proxy: $name unset/empty in both cases"
    elif [ "$lv" != "$uv" ]; then
      fail "1. proxy: $name case disagreement — lowercase '${lv:-<unset>}' vs $upper '${uv:-<unset>}' (mixed-case proxies route different tools to different ports; align or clear all six)"
    else
      warn "1. proxy: $name='$lv' (consistent in both cases — fine if the proxy is intentional)"
    fi
  done
  # all_proxy deserves an alive test: it survives partial env cleanup and
  # silently redirects everything to a dead local endpoint (arm64 incident).
  local ap
  ap="${all_proxy:-${ALL_PROXY:-}}"
  if [ -n "$ap" ]; then
    if proxy_alive "$ap"; then
      pass "1. proxy: all_proxy endpoint reachable ($ap)"
    else
      fail "1. proxy: all_proxy points at a dead endpoint ($ap) — it outlives https_proxy/http_proxy cleanup and silently redirects the chain's downloads (clear all six forms)"
    fi
  fi

  # 2. ELECTRON_RUN_AS_NODE must be unset — it turns the packaged Electron
  #    into a plain Node and makes every app flag "bad option".
  if [ -n "${ELECTRON_RUN_AS_NODE:-}" ]; then
    fail "2. ELECTRON_RUN_AS_NODE='$ELECTRON_RUN_AS_NODE' is set — unset it in every launch/build shell (it kills the packaged Electron)"
  else
    pass "2. ELECTRON_RUN_AS_NODE unset"
  fi

  # 3. Mirror reachability — WARN, not FAIL: a warm content-addressed cache
  #    (builder/BUILD-LINUX.md prefetch recipe) may carry the whole build.
  #    Probe the ACTUAL electron mirror (ELECTRON_MIRROR overrides the
  #    default npmmirror) so a custom mirror is tested, not the default.
  local u code electron_mirror
  electron_mirror="${ELECTRON_MIRROR:-https://npmmirror.com/mirrors/electron/}"
  for u in "$electron_mirror" https://mirrors.huaweicloud.com/nodejs/; do
    code="$(curl -sI -o /dev/null -w '%{http_code}' --max-time 10 "$u" 2>/dev/null)" || code=000
    case "$code" in
      2*|3*) pass "3. mirror reachable: $u (HTTP $code)" ;;
      *) warn "3. mirror unreachable: $u (HTTP $code) — the build may still work from the warm cache; see builder/BUILD-LINUX.md for the prefetch recipe" ;;
    esac
  done

  # 4. hcloud credentials (release-critical for every target — the channel
  #    bucket is the only sanctioned upload path; obsutil and SDK are banned).
  #    Scope semantics (2026-10-26, the mac leg): a machine that only BUILDS
  #    (the mac build host with the root-700 hcloud and manual bucket owner)
  #    must not be blocked from building by release-side credentials — the
  #    build gate runs check as a precondition. AISHELL_CHECK_SCOPE=build
  #    (set by cmd_build's mandatory gate) downgrades items 4/11 to WARN;
  #    all keeps the default 'release' scope where they FAIL.
  #    Missing credentials still FAIL for a release — nothing uploads then.
  local check_scope="${AISHELL_CHECK_SCOPE:-release}"
  if hcloud obs ls obs://aishell/pkg/ >/dev/null 2>&1; then
    pass "4. hcloud credentials work (obs://aishell/pkg/ listable)"
  elif [ "$check_scope" = build ]; then
    warn "4. hcloud obs ls obs://aishell/pkg/ failed — no credentials/config; release cannot run from this host (build scope: not blocking)"
  else
    fail "4. hcloud obs ls obs://aishell/pkg/ failed — no credentials/config; release cannot run"
  fi
  # 4b. New-channel live gate (stale-repo guard, 2026-10-19 channel migration):
  #     a machine holding a STALE repo (constants still the old aicore channel)
  #     passes step 4 — that bucket still exists — and would release to the
  #     dead channel silently. The public channel must answer 200 here, so an
  #     unsynced machine fails BEFORE building, from repo constants alone; no
  #     prompt-borne reminder is ever needed on any build host (arm64 included,
  #     whose standing guide §6 sync brings this very check).
  local ch_code
  ch_code="$(curl -sSI -o /dev/null -w '%{http_code}' --max-time 30 "$OBS_PUBLIC/latest/update.json" 2>/dev/null)" || ch_code=000
  if [ "$ch_code" = 200 ]; then
    pass "4b. public channel live: $OBS_PUBLIC/latest/update.json (HTTP 200)"
  else
    fail "4b. public channel UNREACHABLE: $OBS_PUBLIC/latest/update.json (HTTP $ch_code) — stale repo? sync (guide §6); or the channel is down"
  fi

  # 5. Base worktree state. Uncommitted changes are EXPECTED (the D-set is
  #    uncommitted by design) — never fail on porcelain. Gates: worktree
  #    exists, HEAD == pinned tag, and the D-set diff vs the tag exists. A
  #    file-count mismatch vs MANIFEST.md's recorded audit line is a WARN
  #    (either the manifest audit line is stale or the worktree drifted —
  #    re-running apply.sh self-heals the latter).
  if [ -d "$KEEP_WORKTREE/apps/desktop" ]; then
    pass "5. base worktree present at $KEEP_WORKTREE"
  else
    fail "5. base worktree missing at $KEEP_WORKTREE — run: bash builder/dset/apply.sh $BASE_REPO --keep $KEEP_WORKTREE"
  fi
  if [ -d "$BASE_REPO/.git" ]; then
    local tag_sha head_sha
    tag_sha="$(git -C "$BASE_REPO" rev-parse -q --verify "$PINNED_TAG^{commit}" 2>/dev/null)" || tag_sha=""
    if [ -z "$tag_sha" ]; then
      fail "5. pinned tag $PINNED_TAG not found in $BASE_REPO — fetch upstream tags first"
    else
      head_sha="$(git -C "$KEEP_WORKTREE" rev-parse HEAD 2>/dev/null)" || head_sha=""
      # A base-upgrade session carries rebase commits on top of the pinned tag
      # (the patched worktree is the upgrade's working state). Accept HEAD ==
      # tag OR HEAD being a descendant of it; an unrelated or older HEAD still
      # fails (the stale-worktree class).
      if [ "$head_sha" = "$tag_sha" ]; then
        pass "5. base worktree HEAD == $PINNED_TAG ($tag_sha)"
      elif [ -n "$head_sha" ] && git -C "$BASE_REPO" merge-base --is-ancestor "$tag_sha" "$head_sha" 2>/dev/null; then
        pass "5. base worktree HEAD is a descendant of $PINNED_TAG (rebase-in-progress state, $head_sha)"
      else
        fail "5. base worktree HEAD '$head_sha' is not $PINNED_TAG nor its descendant — remove it or re-run apply.sh"
      fi
      local diff_stat diff_count png_count manifest_count
      diff_stat="$(git -C "$KEEP_WORKTREE" diff --stat "$PINNED_TAG" 2>/dev/null | tail -1)" || diff_stat=""
      # git's summary line may carry a leading space; tolerate it.
      diff_count="$(printf '%s\n' "$diff_stat" | sed 's/^[[:space:]]*//' | grep -oE '^[0-9]+ files? changed' | grep -oE '^[0-9]+')" || diff_count=""
      # The keep worktree's two icon PNG diffs are builder-injected brand
      # assets, deliberately OUTSIDE the manifest's audit file set (dset
      # patch law section 8) — exclude them before comparing counts.
      png_count="$(git -C "$KEEP_WORKTREE" diff --name-only "$PINNED_TAG" 2>/dev/null | grep -c '\.png$')" || png_count=0
      manifest_count="$(grep -oE '[0-9]+ files? changed' "$DIST_REPO/builder/dset/MANIFEST.md" 2>/dev/null | head -1 | grep -oE '^[0-9]+')" || manifest_count=""
      if [ -z "$diff_stat" ]; then
        fail "5. base worktree carries no D-set diff vs $PINNED_TAG — re-run: bash builder/dset/apply.sh $BASE_REPO --keep $KEEP_WORKTREE"
      elif [ -n "$manifest_count" ] && [ "$((diff_count - png_count))" != "$manifest_count" ]; then
        warn "5. worktree D-set diff touches $((diff_count - png_count)) patch files (+$png_count brand PNGs outside the audit set); MANIFEST.md audit line records $manifest_count — re-run apply.sh to self-heal drift, or update the manifest audit line"
      else
        pass "5. base worktree carries the D-set diff ($diff_stat)"
      fi
    fi
  else
    fail "5. base repo missing at $BASE_REPO — clone deepseek-harness and fetch the dsh-* tags (docs/arm64-build-guide.md section 4)"
  fi

  # 6. Payload pins — WARN only, the build regenerates the closure.
  if ls "$DIST_REPO"/builder/payload/in/*.tgz >/dev/null 2>&1 \
     && [ -f "$DIST_REPO/builder/payload/out/aishell-payload-manifest.json" ]; then
    pass "6. payload pins present (builder/payload/in/*.tgz + out manifest)"
  else
    warn "6. payload in/ tgz pins or out/ manifest missing — the build regenerates the closure (needs the plugins repo store, docs/arm64-build-guide.md section 4)"
  fi

  # 7. Target specifics.
  if [ "$TARGET" = linux-arm64 ]; then
    if [ -n "${AISHELL_ARM64_HOST:-}" ]; then
      if ssh -o ConnectTimeout=5 -o BatchMode=yes "$AISHELL_ARM64_HOST" true >/dev/null 2>&1; then
        pass "7. arm64 remote reachable: $AISHELL_ARM64_HOST"
      else
        fail "7. arm64 remote unreachable: AISHELL_ARM64_HOST=$AISHELL_ARM64_HOST (ssh failed)"
      fi
    else
      warn "7. arm64 remote: AISHELL_ARM64_HOST unset — manual mode; see docs/arm64-build-guide.md for the on-machine walkthrough"
    fi
  elif [ "$TARGET" = win-x64 ]; then
    warn "7. win-x64: the update battery lane now exists (verify-win.ps1 -Update nine legs) but no historical green run yet — run the Windows battery before the release (base-upgrade-law §2)"
  elif [ "$TARGET" = mac-x64 ] || [ "$TARGET" = mac-arm64 ]; then
    pass "7. $TARGET: no Linux battery on this target — verify.sh is Linux-only; first-release acceptance is the manual checklist in docs/mac-build-guide.md section 7 (v38/v39/v40 real-mac builds green)"
  fi
  if [ "$TARGET" = linux-x64 ] && [ "$host_arch" != x86_64 ] && [ "$host_arch" != i386 ]; then
    fail "7. linux-x64 build requested on $host_arch — cross-compilation is not supported; build on an x64 host"
  fi
  if [ "$TARGET" = linux-arm64 ] && [ "$host_arch" != aarch64 ]; then
    echo "note 7. linux-arm64 on $host_arch: build/battery run in MANUAL MODE (no cross-compilation)"
  fi

  # 7. Battery display surface — x64 INCLUDED since 2026-10-18 (4th WSL
  #    black-screen incident): the battery launches the desktop app dozens
  #    of times and every real window lands on the host's GPU
  #    paravirtualization via WSLg. On this class of machine that load alone
  #    can kill the host (twice in one day — once backgrounded, once
  #    foregrounded with the operator watching and the host idle; see
  #    memory wsl-gui-actions-can-black-screen-host). The recorded cure is
  #    the arm64 recipe (guide §7): draw every window on a virtual display
  #    (xvfb) so NOTHING reaches the host GPU. The V-close leg still works
  #    on xvfb — it delivers WM_DELETE_WINDOW via python-xlib directly to
  #    the content window, no window manager involved. NOTE: xvfb and
  #    verify.sh's --offline (netns) do not compose (X socket unreachable
  #    inside the namespace) — the battery never runs --offline, so this is
  #    safe here; a manual `verify.sh --offline` run stays bare (no xvfb).
  if [ "$TARGET" = linux-x64 ] || [ "$TARGET" = linux-arm64 ]; then
    if command -v xvfb-run >/dev/null 2>&1; then
      pass "7. battery display: xvfb-run available — battery windows go to a virtual display, not the host GPU"
    else
      fail "7. battery display: xvfb-run not found — the battery would draw dozens of real windows on the host's GPU (WSLg black-screen class); install xvfb (e.g. dnf install xorg-x11-server-Xvfb / apt install xvfb) or run the battery on a machine with a display server"
    fi
    # Same gate class, same item: python-xlib is the V-close leg's hard
    # dependency (BUILD-LINUX.md). Missing it surfaces only ~20 min into a
    # battery run — verify.sh fails the close leg AND exits 1 right there,
    # so the entire update scenario never runs. Gate it here instead (found
    # by a cold-session release drill, 2026-10-18: the doc said it, check
    # didn't).
    if python3 -c 'import Xlib' 2>/dev/null; then
      pass "7. battery close leg: python-xlib importable (V-close WM_DELETE_WINDOW delivery)"
    else
      fail "7. battery close leg: python3 cannot import Xlib — the V-close leg would die mid-battery and the update scenario would never run (verify.sh exits at its close section); install per builder/BUILD-LINUX.md (pip3 install --break-system-packages python-xlib)"
    fi
  fi

  # 8. Disk space — the chain + artifacts + battery stand-in need >= 10G.
  local avail_kb
  avail_kb="$(df -Pk "$DIST_REPO" 2>/dev/null | awk 'NR==2 {print $4}')" || avail_kb=0
  if [ "${avail_kb:-0}" -ge 10485760 ]; then
    pass "8. disk space: $(df -h "$DIST_REPO" | awk 'NR==2 {print $4}') available on $DIST_REPO"
  else
    warn "8. disk space low: ${avail_kb}KB available on $DIST_REPO (need >= 10G for chain + artifacts + battery stand-in)"
  fi

  # 9. Spec two-copy sync (the laws live in docs/spec/ — git copy of record —
  #    and .trellis/spec/ — working mirror the trellis-update-spec skill
  #    writes; AGENTS.md's sync law says both change in the same commit).
  #    This gate turns that "should" into a stop-the-line: any drift means a
  #    law was updated through one path only, and a fresh clone would carry a
  #    different defense than the working tree. Standalone:
  #    bash builder/release/spec-sync.sh
  if bash "$HERE/spec-sync.sh"; then
    pass "9. spec two-copy sync: docs/spec/ == .trellis/spec/ (laws, routing, AGENTS.md map)"
  else
    fail "9. spec two-copy sync DRIFTED — run builder/release/spec-sync.sh for the exact files; fix BOTH copies in one commit (AGENTS.md sync law)"
  fi

  # 9b. Changelog coverage audit (2026-10-26, the alpha.39 lesson: 62 commits
  #     shipped with a 3-line changelog because the draft was written hours
  #     before later fixes landed and nobody re-counted). WARN, not FAIL —
  #     the same philosophy as the missing-md path in writeFeed: copy gaps
  #     are an information problem, an emergency release must never be
  #     blocked by copywriting. The version comes from AISHELL_CHECK_VERSION
  #     (build/all set it for their gate calls; a bare `check` has no
  #     version and the leg is skipped). Counting rules (deliberately loose
  #     to avoid crying wolf): commits = fix/feat-prefixed since the LAST
  #     TAG (the release span), bullets = that version's md lines; the
  #     alarm fires only when commits exceed bullets by more than GAP (6).
  #     A bullet may legitimately merge several commits (the six-fix
  #     one-liner), and fix(dset)/fix(verify) commits are often
  #     chain-internal with no user surface — the warning says
  #     "user-visible-ish" and leaves the judgment to the operator, one
  #     decision before the release.
  # Test-build lane (2026-10-30): a -test version never carries a changelog
  # (it is not a release) — the audit would cry wolf on every test build.
  if [ -n "${AISHELL_CHECK_VERSION:-}" ] && test_version "$AISHELL_CHECK_VERSION"; then
    echo "SKIP: 9b. changelog coverage — test build ('$AISHELL_CHECK_VERSION'), no changelog by design"
  elif [ -n "${AISHELL_CHECK_VERSION:-}" ]; then
    CHANGELOG_MD="$DIST_REPO/builder/release/changelog/$AISHELL_CHECK_VERSION.md"
    last_tag="$(git -C "$DIST_REPO" tag --sort=-creatordate | head -1)"
    cl_commits=0; cl_bullets=0
    if [ -n "$last_tag" ]; then
      # {7,} not {8}: git abbreviates hashes per clone size (core.abbrev /
      # auto-sizing) — the Windows twin found 7-hex clones where the fixed
      # {8} counted ZERO of 11 real commits, silently killing the audit.
      # {7,} matches both and cannot over-match (next char is a space).
      cl_commits="$(git -C "$DIST_REPO" log --oneline "$last_tag..HEAD" 2>/dev/null | grep -cE '^[0-9a-f]{7,} (fix|feat)\(' || true)"
    fi
    if [ -f "$CHANGELOG_MD" ]; then
      cl_bullets="$(grep -c '^- ' "$CHANGELOG_MD" || true)"
    fi
    cl_gap=$(( cl_commits - cl_bullets ))
    if [ "$cl_commits" -gt 0 ] && [ "$cl_gap" -gt 6 ]; then
      warn "9b. changelog coverage: $cl_commits fix/feat commits since $last_tag but the $AISHELL_CHECK_VERSION changelog carries $cl_bullets bullets (gap $cl_gap) — review git log $last_tag..HEAD for user-visible changes the md misses (bullets may legitimately merge several commits; fix(dset)/fix(verify) are often chain-internal — operator judgment)"
    else
      pass "9b. changelog coverage: $cl_commits commits vs $cl_bullets bullets since $last_tag (within threshold or covered)"
    fi
    # 9c. Changelog process-vocabulary sweep (the 0.0.2 lesson, 2026-11-04:
    #     "the team-agreed identity text" shipped — the wording was carried
    #     verbatim from a git commit message, whose vocabulary is developer-
    #     process talk. Commit messages narrate HOW the change came to be;
    #     the changelog tells the user WHAT changed. The audience rule gates
    #     which BULLETS enter; this gates the WORDS inside them.) Blacklist
    #     = team/decision/review process words that have no user meaning;
    #     WARN not FAIL, same copywriting-emergency philosophy as 9b.
    if [ -f "$CHANGELOG_MD" ]; then
      cl_process_words="$(grep -inE 'team-agreed|team agreed|agreed by|owner decision|owner review|per the team|after review|was decided' "$CHANGELOG_MD" | head -3 || true)"
      if [ -n "$cl_process_words" ]; then
        warn "9c. changelog wording: process-narrative vocabulary found (rewrite as the user-visible result): $(printf '%s' "$cl_process_words" | head -c 200)"
      else
        pass "9c. changelog wording: no process-narrative vocabulary (reader = the user)"
      fi
    fi
  fi

  # 10. Plugins-repo team-line sync + pin freshness (the 0.0.6 incident,
  #     2026-10-20): the build machine's plugins checkout fetched only its
  #     origin (Web-Ton fork) while three commits — including the 0.0.6 bump
  #     — sat on team/main (yusheng-g), merged an hour before the build. The
  #     alpha.34 cut silently baked the stale 0.0.5 plugin set, was caught by
  #     the user, and forced a same-day re-cut. The law this gate enforces:
  #     BEFORE building, the plugins repo's local main must contain
  #     team/main's HEAD (fetch it right here — never trust the last fetch),
  #     and every plugin tgz pinned in builder/payload/in/ must match the
  #     version team/main declares for that package (a synced branch with a
  #     stale pin is the same incident one layer deeper).
  local plugins_repo="$DIST_REPO/../aishell-dsh-plugins"
  if [ ! -d "$plugins_repo/.git" ]; then
    fail "10. plugins repo missing at $plugins_repo — clone yusheng-g/aishell-dsh-plugins beside the dist repo (docs/arm64-build-guide.md layout)"
  elif ! git -C "$plugins_repo" remote | grep -qx team; then
    fail "10. plugins repo has no 'team' remote — add it: git remote add team https://github.com/yusheng-g/aishell-dsh-plugins.git (the merge authority is team/main, not the fork)"
  else
    local fetch_out
    if ! fetch_out="$(git -C "$plugins_repo" -c http.proxy= -c https.proxy= fetch team 2>&1)"; then
      fail "10. plugins repo: git fetch team failed — $fetch_out (network down? fix before building; NEVER build on a stale checkout)"
    else
      local team_head local_behind
      team_head="$(git -C "$plugins_repo" rev-parse --short team/main)"
      local_behind="$(git -C "$plugins_repo" rev-list --count main..team/main)"
      if [ "$local_behind" != 0 ]; then
        fail "10. plugins repo: local main is $local_behind commit(s) BEHIND team/main ($team_head) — run: cd $plugins_repo && git merge --ff-only team/main (then re-pack + re-pin per PAYLOAD-IN.md if versions changed); NEVER build on a stale checkout (the 0.0.6 incident baked 0.0.5 into alpha.34)"
      else
        pass "10. plugins repo: local main == team/main ($team_head)"
        # Pin freshness: every pinned plugin tgz's version must equal what
        # team/main declares for that package. The version lives in the tgz
        # filename (the dist convention) AND inside package/package.json;
        # read it from the archive (the bytes actually shipped).
        #
        # npm fallback (the 0.0.23 line): a release may exist on the
        # registry BEFORE its source lands on team/main — the author packs
        # locally and publishes straight to npm, and the tarball is the
        # authority anyway (tgz provenance law). When team/main has no
        # package dir (or the whole line skipped the repo), resolve the
        # declaration from `npm view <name> version` instead; the gate's
        # stale-pin property is unchanged, only the declaration source
        # moves. The registry is reached through the configured mirror.
        local pin_bad=0 pin pkg_dir pkg_name declared pinned npm_name
        for pin in "$DIST_REPO"/builder/payload/in/huaweidevtools-*.tgz; do
          [ -e "$pin" ] || continue
          pinned="$(basename "$pin" | grep -oE '[0-9]+\.[0-9]+\.[0-9]+[-a-z0-9.]*\.tgz' | sed 's/\.tgz$//')"
          # Map the dist tgz name back to the plugins repo's package dir.
          # (The MCP-server exemption is gone: the 0.0.12 line removed the
          # server from the plugin set entirely — in-process cloud tools
          # replaced it, plugins-main 4311c2d.)
          case "$(basename "$pin")" in
            *aishell-dsh-base-*)                     pkg_dir=aishell-base;      npm_name=aishell-dsh-base ;;
            *aishell-dsh-brand-*)                    pkg_dir=aishell-brand;     npm_name=aishell-dsh-brand ;;
            *aishell-dsh-client-credentials-*)       pkg_dir=aishell-credentials; npm_name=aishell-dsh-client-credentials ;;
            *aishell-dsh-credentials-store-*)        pkg_dir=credentials-store; npm_name=aishell-dsh-credentials-store ;;
            *aishell-dsh-llm-*)                      pkg_dir=aishell-llm;       npm_name=aishell-dsh-llm ;;
            *aishell-dsh-e2b-*)                      pkg_dir=aishell-e2b;       npm_name=aishell-dsh-e2b ;;
            *aishell-dsh-handbook-*)                 pkg_dir=aishell-handbook;  npm_name=aishell-dsh-handbook ;;
            *aishell-dsh-deeplink-*)                 pkg_dir=aishell-deeplink;  npm_name=aishell-dsh-deeplink ;;
            *aishell-dsh-share-*)                    pkg_dir=aishell-share;     npm_name=aishell-dsh-share ;;
            *aishell-dsh-audit-*)                    pkg_dir=aishell-audit;     npm_name=aishell-dsh-audit ;;
            *aishell-dsh-qr-*)                       pkg_dir=aishell-qr;       npm_name=aishell-dsh-qr ;;
            # The 0.0.43 line: the connector framework replaced the deploy
            # package and the huaweicloud integration absorbed the
            # documentation and skills-market packages.
            *aishell-dsh-connectors-*)               pkg_dir=aishell-connectors; npm_name=aishell-dsh-connectors ;;
            *aishell-dsh-huaweicloud-0.*)            pkg_dir=aishell-huaweicloud; npm_name=aishell-dsh-huaweicloud ;;
            *aishell-dsh-kubernetes-*)               pkg_dir=aishell-kubernetes; npm_name=aishell-dsh-kubernetes ;;
            *aishell-dsh-mysql-*)                    pkg_dir=aishell-mysql;     npm_name=aishell-dsh-mysql ;;
            *aishell-dsh-oidc-*)                     pkg_dir=aishell-oidc;      npm_name=aishell-dsh-oidc ;;
            *aishell-dsh-recents-*)                  pkg_dir=aishell-recents;   npm_name=aishell-dsh-recents ;;
            *aishell-dsh-redis-*)                    pkg_dir=aishell-redis;     npm_name=aishell-dsh-redis ;;
            *aishell-dsh-ssh-*)                      pkg_dir=aishell-ssh;       npm_name=aishell-dsh-ssh ;;
            *) fail "10. plugins pin: $(basename "$pin") matches no name-map entry — update this gate's case list (a pin the map cannot check is a pin nothing checks)"; pin_bad=1; continue ;;
          esac
          # The two resolution commands below are deliberately wrapped in
          # "|| true": under set -o pipefail a failed git-show (repo path
          # renamed away, exit 128) or a failed npm view (registry miss,
          # offline) would kill the WHOLE check silently mid-item — the
          # empty-string branch is the gate's own designed handling for
          # "declaration not found", and it must be reachable, not fatal.
          declared="$(git -C "$plugins_repo" show "team/main:packages/$pkg_dir/package.json" 2>/dev/null | grep -m1 '"version"' | grep -oE '[0-9]+\.[0-9]+\.[0-9]+[-.a-z0-9]*' | tr -d '"' || true)"
          if [ -z "$declared" ]; then
            declared="$(npm view "@huaweidevtools/$npm_name" version 2>/dev/null | tail -1 || true)"
            if [ -z "$declared" ]; then
              fail "10. plugins pin: $(basename "$pin") — package packages/$pkg_dir not on team/main and @huaweidevtools/$npm_name not on the registry (repo layout changed? update this gate's name map)"
              pin_bad=1
              continue
            fi
            if [ "$pinned" != "$declared" ]; then
              fail "10. plugins pin STALE: $(basename "$pin") but npm latest is $declared for @huaweidevtools/$npm_name (source not on team/main yet; the registry is the declaration for this line) — re-pin per PAYLOAD-IN.md refresh procedure"
              pin_bad=1
            fi
          elif [ "$pinned" != "$declared" ]; then
            fail "10. plugins pin STALE: $(basename "$pin") but team/main declares $declared for packages/$pkg_dir — re-pack from the plugins repo and re-pin per PAYLOAD-IN.md refresh procedure"
            pin_bad=1
          fi
        done
        [ "$pin_bad" = 0 ] && pass "10. plugins pins: every in/ tgz version == team/main declaration (npm registry as fallback when the repo line has not landed; MCP server follows npm, not the repo line)"
      fi
    fi
  fi

  # 11. Installer-script placement + freshness (owner decision 2026-10-21,
  #     the alpha.34 headless-ECS incident): pkg/install.sh and
  #     pkg/uninstall.sh at the bucket ROOT are the world's one-click entry —
  #     they are NEVER versioned artifacts. A copy parked under a version
  #     directory is a placement violation (delete it); a ROOT copy that
  #     differs from the repo's builder/install/ script means the published
  #     entry is stale — the exact hole through which a latest-channel
  #     install shipped without runtime-library auto-provision while the
  #     fixed script sat in a version dir (root + apt present, 13 missing
  #     .so). Both conditions stop the line here.
  local root_inst obs_inst_bad=0 vdir
  for root_inst in install.sh uninstall.sh; do
    if hcloud obs ls "obs://aishell/pkg/" 2>/dev/null | grep -q "pkg/${root_inst} "; then :; else
      if [ "$check_scope" = build ]; then
        warn "11. installer placement: obs://aishell/pkg/${root_inst} MISSING at the bucket root — the one-click entry 404s; upload from builder/install/${root_inst} (build scope: not blocking)"
      else
        fail "11. installer placement: obs://aishell/pkg/${root_inst} MISSING at the bucket root — the one-click entry 404s; upload from builder/install/${root_inst}"
      fi
      obs_inst_bad=1
    fi
    # Byte-compare the root copy against the repo's script (download via the
    # public URL; hcloud lacks a hash command). mkdir first: BATTERY_ROOT is
    # a battery lifecycle dir — a GREEN battery REMOVES it, so a standalone
    # `check` after any green battery finds no dir and curl's -o write fails,
    # misreporting a byte-identical script as stale (found live, alpha.36:
    # both scripts cmp-identical yet check item 11 failed twice).
    if [ "$obs_inst_bad" = 0 ] || hcloud obs ls "obs://aishell/pkg/" 2>/dev/null | grep -q "pkg/${root_inst} "; then
      mkdir -p "$BATTERY_ROOT"
      if ! curl -fsSL --max-time 20 "$OBS_PUBLIC/${root_inst}" -o "$BATTERY_ROOT/${root_inst}.rootcopy" 2>/dev/null \
         || ! cmp -s "$BATTERY_ROOT/${root_inst}.rootcopy" "$DIST_REPO/builder/install/${root_inst}"; then
        if [ "$check_scope" = build ]; then
          warn "11. installer freshness: obs://aishell/pkg/${root_inst} (root) != builder/install/${root_inst} — the published one-click entry is stale; upload the repo version to the ROOT (never to a version dir) (build scope: not blocking)"
        else
          fail "11. installer freshness: obs://aishell/pkg/${root_inst} (root) != builder/install/${root_inst} — the published one-click entry is stale; upload the repo version to the ROOT (never to a version dir)"
        fi
      else
        pass "11. installer ${root_inst}: bucket-root copy == repo script"
      fi
    fi
  done
  # Any installer script inside a version dir is a placement violation.
  for vdir in $(hcloud obs ls obs://aishell/pkg/ 2>/dev/null | awk '{print $1}' | grep -oE 'pkg/[0-9][^/]+/$' | cut -d/ -f2); do
    if hcloud obs ls "obs://aishell/pkg/$vdir/" 2>/dev/null | grep -qE 'pkg/'"$vdir"'/(install|uninstall)\.sh'; then
      if [ "$check_scope" = build ]; then
        warn "11. installer placement: obs://aishell/pkg/$vdir/ carries an installer script — installer scripts live ONLY at the bucket root; delete the version-dir copy (placement law, release-pipeline.md) (build scope: not blocking)"
      else
        fail "11. installer placement: obs://aishell/pkg/$vdir/ carries an installer script — installer scripts live ONLY at the bucket root; delete the version-dir copy (placement law, release-pipeline.md)"
      fi
    fi
  done

  # 12. Dist-repo freshness (win twin: check item 12, the alpha.39 lesson):
  #     building from a branch behind origin/twb ships already-superseded
  #     bytes; building from unpushed local commits ships bytes the remote
  #     cannot reproduce. Behind and ahead are DIFFERENT failures with
  #     different cures (the first release-win twin misread both as
  #     "stale" — it read command OUTPUT instead of the exit code and threw
  #     always-false). The fetch happens right here — never trust the last
  #     fetch (same law as item 10's plugins fetch).
  local dist_ahead dist_behind
  if ! git -C "$DIST_REPO" fetch origin 2>/dev/null; then
    warn "12. dist repo: git fetch origin failed (network?) — freshness unverified; do not ship on an unverified branch"
  else
    dist_behind="$(git -C "$DIST_REPO" rev-list --count HEAD..origin/twb 2>/dev/null)" || dist_behind=0
    dist_ahead="$(git -C "$DIST_REPO" rev-list --count origin/twb..HEAD 2>/dev/null)" || dist_ahead=0
    if [ "$dist_behind" != 0 ] && [ "$dist_ahead" != 0 ]; then
      fail "12. dist repo: twb DIVERGED from origin/twb ($dist_behind behind, $dist_ahead ahead) — rebase onto origin/twb and resolve before building"
    elif [ "$dist_behind" != 0 ]; then
      fail "12. dist repo: twb is $dist_behind commit(s) BEHIND origin/twb — run: git fetch origin && git rebase origin/twb; NEVER build on a stale branch"
    elif [ "$dist_ahead" != 0 ]; then
      warn "12. dist repo: twb is $dist_ahead commit(s) AHEAD of origin/twb (unpushed local commits) — building local bytes is fine, but push them with the release so the tag is reproducible"
    else
      pass "12. dist repo: twb == origin/twb ($(git -C "$DIST_REPO" rev-parse --short HEAD))"
    fi
  fi

  # 13. Patch-set freshness (win twin: check item 13): apply.sh stamps the
  #     worktree with a sha256 fingerprint of every builder/dset/*.patch it
  #     applied (.aishell-patch-stamp). A stamp that disagrees with the
  #     CURRENT patch files means the patches changed after the worktree was
  #     prepared — and apply.sh's idempotent skip would keep the OLD hunks
  #     (the v39 class: a rev3 patch landing while the warm worktree still
  #     carried rev2, silently skipped as "already applied"). The cure is
  #     always the same: reset the worktree to the tag and re-run apply.sh.
  local stamp="$KEEP_WORKTREE/.aishell-patch-stamp"
  if [ ! -f "$stamp" ]; then
    warn "13. patch stamp: $stamp missing — worktree not prepared by apply.sh? run: bash builder/dset/apply.sh ../deepseek-harness --keep ../aishell-base-worktree"
  else
    local stamp_bad=0 stamp_line patch_name patch_sum cur_sum
    while IFS=' ' read -r patch_name patch_sum; do
      [ -n "$patch_name" ] || continue
      cur_sum="$(sha256sum "$DIST_REPO/builder/dset/${patch_name}.patch" 2>/dev/null | cut -d' ' -f1)"
      if [ "$cur_sum" != "$patch_sum" ]; then
        fail "13. patch stamp: builder/dset/${patch_name}.patch changed AFTER the worktree was prepared (worktree carries the old hunks; apply.sh would silently skip the new ones — the v39 false-skip class) — cure: git -C $KEEP_WORKTREE reset --hard $PINNED_TAG && git -C $KEEP_WORKTREE clean -fdq && bash builder/dset/apply.sh ../deepseek-harness --keep $KEEP_WORKTREE"
        stamp_bad=1
      fi
    done < "$stamp"
    [ "$stamp_bad" = 0 ] && pass "13. patch stamp: worktree .aishell-patch-stamp == current builder/dset/*.patch set ($(wc -l < "$stamp" | tr -d ' ') patches)"
  fi

  # 13b. Patch marks — the CONTENT-level chain gate (2026-11-11, born from the
  #     0.2.2 rebase: the patch list named D11 and the D7 CLI guard while the
  #     worktree carried neither — every existing gate stayed green because
  #     they check names and hashes, never content). MARKS.tsv holds one
  #     stable mark line per patch; this gate greps the keep worktree for
  #     each. A retired patch's row leaves with the patch (MANIFEST carries
  #     the retirement note). A mark that misses means the patch's hunks are
  #     not in the worktree — re-run apply.sh, or re-cut the patch.
  if [ -f "$DIST_REPO/builder/dset/MARKS.tsv" ]; then
    local marks_bad=0 marks_ok=0 marks_skip=0 mark_name mark_scope mark_file mark_str
    while IFS=$'\t' read -r mark_name mark_scope mark_file mark_str; do
      case "$mark_name" in ''|'#'*) continue ;; esac
      case "$mark_scope" in
        all) ;;
        mac)
          if [ "$TARGET" != "mac-x64" ] && [ "$TARGET" != "mac-arm64" ]; then marks_skip=$((marks_skip + 1)); continue; fi ;;
        win)
          if [ "$TARGET" != "win-x64" ]; then marks_skip=$((marks_skip + 1)); continue; fi ;;
        *)
          fail "13b. patch marks: $mark_name — unknown scope '$mark_scope' (all | mac | win)"
          marks_bad=$((marks_bad + 1)); continue ;;
      esac
      if [ ! -f "$KEEP_WORKTREE/$mark_file" ]; then
        fail "13b. patch marks: $mark_name — file $mark_file missing from the worktree (patch not applied? re-run apply.sh)"
        marks_bad=$((marks_bad + 1)); continue
      fi
      if grep -qF -- "$mark_str" "$KEEP_WORKTREE/$mark_file"; then
        marks_ok=$((marks_ok + 1))
      else
        fail "13b. patch marks: $mark_name — its mark is absent from $mark_file; the patch's hunks are not in the worktree (re-run apply.sh, or the patch was re-cut and MARKS.tsv needs the same-commit update)"
        marks_bad=$((marks_bad + 1))
      fi
    done < "$DIST_REPO/builder/dset/MARKS.tsv"
    # Reverse sweep: every patch on the chain must carry a MARKS row — a new
    # patch without a row would ride content-invisible through this gate.
    local chain_list marks_list unmarked
    chain_list="$(grep -m1 '^AISHELL_PATCHES=' "$DIST_REPO/builder/dset/apply.sh" | sed 's/^AISHELL_PATCHES="//; s/"$//' | tr ' ' '\n')"
    marks_list="$(grep -v '^#' "$DIST_REPO/builder/dset/MARKS.tsv" | cut -f1 | sort -u)"
    for unmarked in $chain_list; do
      if ! printf '%s\n' "$marks_list" | grep -qx "$unmarked"; then
        warn "13b. patch marks: $unmarked is on the chain but carries no MARKS.tsv row — the content gate cannot see it; add its mark in the same commit as the patch"
      fi
    done
    [ "$marks_bad" = 0 ] && pass "13b. patch marks: every in-lane patch's mark found in the worktree ($marks_ok checked, $marks_skip skipped off-lane)"
  else
    warn "13b. patch marks: builder/dset/MARKS.tsv missing — the content-level chain gate is off"
  fi

  # 14. Dist-repo unit tests (external-review finding 2026-10-29: the ACP
  # row-surgery test shipped with no gate that ever runs it — the dist repo
  # has no root package.json/vitest, so a .mjs test name nothing picks up
  # would rot silently). Every self-asserting node test under
  # builder/*/test-*.mjs runs here; a new test file joins the gate by
  # naming convention alone. Platform-bound tests are skipped off-platform
  # with a visible note (test-progress-window renders PowerShell and counts
  # powershell processes — a Linux run is structurally red, not a signal).
  local ut_fail=0
  local ut_count=0
  local ut_skip=0
  for ut in "$DIST_REPO"/builder/*/test-*.mjs; do
    [ -f "$ut" ] || continue
    case "$(basename "$ut")" in
      test-progress-window.mjs)
        if [ "$(uname -s)" != "MINGW"* ] && [ "$(uname -s)" != "MSYS"* ] && [ "$(uname -s)" != "CYGWIN"* ]; then
          ut_skip=$((ut_skip+1))
          continue
        fi
        ;;
    esac
    ut_count=$((ut_count+1))
    if ! env -u ELECTRON_RUN_AS_NODE node "$ut" >/dev/null 2>&1; then
      fail "14. unit tests: $(basename "$ut") FAILED (run: node $ut)"
      ut_fail=1
    fi
  done
  [ "$ut_fail" = 0 ] && pass "14. unit tests: $ut_count test file(s) green, $ut_skip skipped (platform-bound)"

  # 15. Worktree intermediates from a PREVIOUS base are a mixed-build risk:
  #     .desktop-build sits in .gitignore, so the pin-move cure (reset +
  #     clean -fdq) does NOT remove it — a stale targets/ tree could feed
  #     the official chain's fast paths with old bytes (base-upgrade-law
  #     upgrade-surface item, 2026-11-05). The build regenerates targets/
  #     itself, but an explicit wipe removes the stale-bytes class; state
  #     the freshness relative to the patch stamp.
  if [ -d "$KEEP_WORKTREE/apps/desktop/.desktop-build/targets" ] && [ -n "${stamp:-}" ] && [ -f "$stamp" ]; then
    newest_target="$(find "$KEEP_WORKTREE/apps/desktop/.desktop-build/targets" -maxdepth 2 -type d -newer "$stamp" 2>/dev/null | head -1)"
    if [ -n "$newest_target" ]; then
      pass "15. worktree intermediates: .desktop-build/targets newer than the patch stamp (regenerated on this base)"
    else
      warn "15. worktree intermediates: .desktop-build/targets OLDER than the patch stamp — stale bytes from a previous base; wipe before building: rm -rf $KEEP_WORKTREE/apps/desktop/.desktop-build"
    fi
  else
    pass "15. worktree intermediates: no stale .desktop-build/targets"
  fi

  echo "== check summary: $CHECK_FAILS failed =="
  [ "$CHECK_FAILS" = 0 ] || return 1
  return 0
}

proxy_alive() {
  # TCP-connect probe of an http(s)/socks proxy URL; unparseable => assume
  # alive (never FAIL on a parsing limitation).
  local stripped host port
  stripped="${1#http://}"; stripped="${stripped#https://}"
  stripped="${stripped#socks5://}"; stripped="${stripped#socks://}"
  stripped="${stripped%/}"
  case "$stripped" in
    *:*) host="${stripped%:*}"; port="${stripped##*:}" ;;
    *) return 0 ;;
  esac
  case "$port" in ''|*[!0-9]*) return 0 ;; esac
  [ -n "$host" ] || return 0
  python3 -c 'import socket,sys
s = socket.socket(); s.settimeout(3)
sys.exit(0 if s.connect_ex((sys.argv[1], int(sys.argv[2]))) == 0 else 1)' \
    "$host" "$port" 2>/dev/null
}

# ---------- build ----------
cmd_build() {
  semver_shaped "$V" || { echo "error: version '$V' is not semver-shaped (e.g. 0.0.1-alpha.27)" >&2; return 1; }
  local host_arch
  host_arch="$(uname -m)"

  # Manual modes — no cross-compilation, ever (the official chain EXECUTES
  # target-arch binaries during packaging; see docs/arm64-build-guide.md §0).
  if [ "$TARGET" = linux-arm64 ] && [ "$host_arch" != aarch64 ]; then
    print_arm64_manual
    return 0
  fi
  if [ "$TARGET" = linux-x64 ] && [ "$host_arch" != x86_64 ] && [ "$host_arch" != i386 ]; then
    echo "error: linux-x64 build requested on $host_arch — cross-compilation is not supported; build on an x64 host" >&2
    return 1
  fi
  if [ "$TARGET" = win-x64 ]; then
    print_win_manual
    return 0
  fi
  if [ "$TARGET" = mac-x64 ] || [ "$TARGET" = mac-arm64 ]; then
    # The mac chain runs natively on a darwin host (v38/v39/v40 precedent,
    # docs/mac-build-guide.md); any other host keeps the copy-back manual
    # mode. mac-arm64 from an Intel mac would cross-compile via D18's
    # AISHELL_CROSS_MAC_ARM64 gate — allowed by cli.mjs but the artifact
    # leaves WITHOUT executing: Apple Silicon acceptance is a release
    # precondition, so the manual print still routes there.
    if [ "$(uname -s)" != Darwin ]; then
      print_mac_manual
      return 0
    fi
    if [ "$TARGET" = mac-arm64 ] && [ "$(uname -m)" != arm64 ]; then
      print_mac_manual
      return 0
    fi
  fi

  # Mandatory pre-build check (owner decision 2026-10-21, same day as the
  # installer-placement incident): the check gate is only as good as its
  # invocation rate — a guard nobody runs guarded nothing. The 'all' path
  # always ran it first, but a bare 'build' (or the habit of driving
  # cli.mjs directly) skipped every gate: item 10's stale-plugins check,
  # item 11's installer placement/freshness, the env sweeps. Build now
  # refuses to start until check is green. Manual-mode prints above stay
  # check-free on purpose: they build nothing here (the chain runs on the
  # target-arch machine, which runs its own build -> its own check).
  # AISHELL_CHECK_SCOPE=build (2026-10-26, mac leg): release-side gates
  # (items 4/11 — hcloud credentials, bucket-root installers) downgrade to
  # WARN — a build-only host (root-700 hcloud, manual bucket owner) must
  # not be blocked from building. Everything else stays FAIL.
  echo "== build: mandatory check gate =="
  status_emit --dist "$V" --target "$TARGET" --phase start --detail "release.sh build lane (FULL)"
  status_emit --dist "$V" --target "$TARGET" --phase check --detail "mandatory check gate"
  if ! AISHELL_CHECK_VERSION="$V" AISHELL_CHECK_SCOPE=build bash "$SCRIPT_PATH" check --target "$TARGET"; then
    echo "STOPPED AT check (build precondition)" >&2
    status_emit --dist "$V" --target "$TARGET" --phase failed --error "check gate red — build refused"
    return 1
  fi

  local tar_name out_dir
  tar_name="$(artifact_name "$TARGET")"
  out_dir="$DIST_REPO/builder/out/$V"

  # Release tag gate (owner decision 2026-10-21): every built version MUST
  # carry a dist tag on the repo HEAD that built it — the tag is the only
  # durable record of WHICH commit produced the bytes on the channel
  # (asked after the alpha.34 marathon: "which commit shipped?"). The gate
  # runs at build entry, BEFORE any work: no tag, no build. Tag shape:
  # v<V> (e.g. v0.0.1-alpha.34), annotated, on the CURRENT HEAD, and it
  # must not point at some other commit (a stale tag from an aborted
  # attempt). Pushing to the remotes stays the operator's explicit act —
  # the gate only demands the local tag exists and is honest.
  # Test-build lane (2026-10-30): a -test version skips the tag gate — a
  # throwaway build is not a release and must not mint release tags. The
  # check gate above still ran in full (release-side items WARNed), so the
  # front door is used, only the release record is not.
  local dist_tag="v$V"
  if test_version "$V"; then
    echo "build: test build ('$V') — tag gate skipped (throwaway, never release this version)"
  elif [ "$TAGOPT" = 1 ]; then
    if git -C "$DIST_REPO" rev-parse -q --verify "refs/tags/$dist_tag" >/dev/null 2>&1 \
       && [ "$(git -C "$DIST_REPO" rev-parse "$dist_tag^{commit}")" != "$(git -C "$DIST_REPO" rev-parse HEAD)" ]; then
      echo "error: tag $dist_tag exists but points at a different commit — inspect before re-tagging (git tag -d $dist_tag && git tag -a $dist_tag)" >&2
      return 1
    fi
    if ! git -C "$DIST_REPO" rev-parse -q --verify "refs/tags/$dist_tag" >/dev/null 2>&1; then
      git -C "$DIST_REPO" tag -a "$dist_tag" -m "dist release $V (${TARGET})" \
        || { echo "error: git tag -a $dist_tag failed" >&2; return 1; }
      echo "build: tagged $dist_tag at HEAD $(git -C "$DIST_REPO" rev-parse --short HEAD)"
    fi
  fi
  if ! test_version "$V"; then
    if ! git -C "$DIST_REPO" rev-parse -q --verify "refs/tags/$dist_tag" >/dev/null 2>&1; then
      echo "error: release tag $dist_tag does not exist — tag the commit you are building from FIRST:" >&2
      echo "  git tag -a $dist_tag -m 'dist release $V'   # then: git push origin $dist_tag && git push upstream $dist_tag" >&2
      echo "  (or pass --tag to create it at HEAD in this run)" >&2
      return 1
    fi
    if [ "$(git -C "$DIST_REPO" rev-parse "$dist_tag^{commit}")" != "$(git -C "$DIST_REPO" rev-parse HEAD)" ]; then
      echo "error: release tag $dist_tag points at $(git -C "$DIST_REPO" rev-parse --short "$dist_tag^{commit}") but HEAD is $(git -C "$DIST_REPO" rev-parse --short HEAD)" >&2
      echo "  build from the tagged commit (checkout $dist_tag) or re-tag the current HEAD (git tag -d $dist_tag && git tag -a $dist_tag)" >&2
      return 1
    fi
    echo "build: release tag $dist_tag @ $(git -C "$DIST_REPO" rev-parse --short HEAD) ✓"
  fi

  # Re-building the same version requires an explicit wipe.
  if [ -f "$out_dir/$tar_name" ]; then
    if [ "$FORCE" = 1 ]; then
      echo "build: --force — wiping $out_dir"
      rm -rf "$out_dir"
    else
      echo "error: $out_dir already carries $tar_name — a same-version rebuild must wipe it first; pass --force" >&2
      return 1
    fi
  fi

  # Lane choice. The fast lane (--resume-post, ~3 min) reuses the worktree's
  # official-chain product and re-runs ONLY the injection layer; it is valid
  # ONLY when asar-compiled content is unchanged (a version-identity-only
  # change: aishell-version / feed / dir name). The script CANNOT safely
  # auto-detect that (source or D-set changes are not observable from here
  # without a full content diff), so FULL (~45 min) is the safe default and
  # --fast is the operator's assertion that nothing but the version moved.
  # AppImage lane (2026-12-17): the x64 image seals the asar inside
  # squashfs — no tool can re-stamp the {{dist}} version fields the resume
  # path exists to refresh, so the fast lane cannot produce a correct
  # version-bumped AppImage and refuses outright. arm64 keeps it (--dir
  # leaves the asar editable).
  if [ "$FAST" = 1 ] && [ "$TARGET" = "linux-x64" ]; then
    echo "error: --fast is not available for linux-x64 — the AppImage seals the asar in squashfs; a version bump needs the FULL chain" >&2
    return 1
  fi
  if [ "$FAST" = 1 ]; then
    echo "build: FAST lane (--resume-post, ~3 min) — operator asserts asar-compiled content is UNCHANGED since the last full build"
  else
    echo "build: FULL chain (~45 min) — pristine tag -> D-set -> official chain -> injections"
    [ "$TARGET" = "linux-arm64" ] && echo "build: hint — if ONLY the version identity changed since the last full build, --fast runs the ~3 min resume-post lane"
  fi

  if [ "$FAST" = 1 ]; then
    (cd "$DIST_REPO" && node builder/cli.mjs --dist "$V" --target "$TARGET" --resume-post) \
      || { echo "error: builder/cli.mjs (resume-post) failed — see $DIST_REPO/builder/out/build-log.txt" >&2; return 1; }
  else
    (cd "$DIST_REPO" && node builder/cli.mjs --dist "$V" --target "$TARGET") \
      || { echo "error: builder/cli.mjs failed — see $DIST_REPO/builder/out/build-log.txt" >&2; return 1; }
  fi

  status_emit --dist "$V" --target "$TARGET" --phase verify --detail "dmg spot checks"
  if ! build_spot_checks "$V" "$TARGET" "$tar_name"; then
    status_emit --dist "$V" --target "$TARGET" --phase failed --error "spot checks red — build product refused"
    return 1
  fi
  echo "build: OK — $out_dir/$tar_name"
  status_emit --dist "$V" --target "$TARGET" --phase done --detail "build: OK + spot checks green ($tar_name)"
  return 0
}

print_arm64_manual() {
  cat <<EOF
build: linux-arm64 MANUAL MODE — run on the arm machine (no cross-compilation;
the official chain executes target-arch binaries during packaging).

On the arm64 host (full walkthrough: docs/arm64-build-guide.md):
  # one-time environment (guide sections 1-3): dnf deps, Node 24 from the
  # huaweicloud tarball (sha256 vs scripts/primary-runtime/lock.json), pnpm
  cd <dist-repo>                                   # aishell-dsh-desktop, branch twb
  git fetch origin && git merge --ff-only          # x64-side sync check (guide section 6)
  cd ../aishell-dsh-plugins && pnpm install        # arm64 native subpackages (guide section 4)
  cd ../aishell-dsh-desktop
  bash builder/dset/apply.sh ../deepseek-harness --keep ../aishell-base-worktree
  node builder/cli.mjs --dist $V --target linux-arm64

Then copy builder/out/$V/ (tar + .sha256 + update.json) back to THIS machine
and stage from here (battery runs ON the arm machine — verify.sh executes
the artifact binary; and WITHOUT the update scenario, which is x64-only):
  ssh <arm-host> 'cd <dist-repo> && bash builder/release/release.sh battery $V --target linux-arm64'
  bash builder/release/release.sh build $V --target linux-arm64 --tag --force  # then battery on the arm machine; latest = owner's word

Nothing was built on this host.
EOF
}

print_win_manual() {
  cat <<EOF
build: win-x64 MANUAL MODE — the Windows chain has no historical green run yet
(M1.5 evidence-build pending; docs/windows-build-design.md section 11, W1).

On the Windows machine (PowerShell, from the dist repo):
  node builder/cli.mjs --dist $V --target win-x64

Spot checks a/b/c are SKIP for win-x64 by design (sealed .exe, no tar to
inspect) — the evidence build owns Windows verification. Nothing was built here.
EOF
}

print_win_battery_manual() {
  cat <<EOF
battery: win-x64 MANUAL MODE — verify-win.ps1 installs and executes the artifact
exe on a Windows host (no cross-execution). This Linux host is the release driver;
copy the materials below to a Windows machine and run the verify suite there.

1. Copy from this host to the Windows verify machine:
   - builder/out/$V/ai-shell-win-x64-setup.exe (+ .sha256 + update.json)
   - the dist repo's builder/verify/verify-win.ps1

2. (Optional, for the -Update scenario) Build a stand-in OBS material set on
   THIS host and copy it across — mirrors the Linux battery's /tmp stand-in:
   STANDIN=/tmp/aishell-win-standin
   mkdir -p \$STANDIN/pkg/$V \$STANDIN/pkg/latest
   cp builder/out/\$V/{ai-shell-win-x64-setup.exe,*.sha256,update.json} \$STANDIN/pkg/$V/
   cp builder/out/\$V/{ai-shell-win-x64-setup.exe,*.sha256,update.json} \$STANDIN/pkg/latest/
   # for the U2 downgrade leg, stage a lower semver dir under pkg/
   -Previous auto-detected from builder/out/'s prior version if present.

3. On the Windows machine (PowerShell, as the verify user):
   powershell -ExecutionPolicy Bypass -File builder\\verify\\verify-win.ps1 \`
     -Installer <setup.exe> \`
     -Update <standin-root> \`
     [-Previous <prior-version-setup.exe>]
   # -Update starts a local HTTP server (python -m http.server or HttpListener)
   # and sets AISHELL_BUCKET_BASE=http://127.0.0.1:<port>/pkg for the upgrade legs.

The nine update legs (U0 preserved-profile upgrade, U1 same-version, U2 downgrade,
U3 idempotent, U4 ask-reject, U5 task-protection+ACK, U6 netcut, U7 sha-tamper,
U8 declined) are documented in docs/windows-update-implementation-plan.md T7.
EOF
}

print_mac_manual() {
  cat <<EOF
build: $TARGET MANUAL MODE — run on the Mac (the official chain enforces a
macOS build host and executes darwin binaries during packaging).

On the Mac (full walkthrough: docs/mac-build-guide.md — environment sections
2-5 first: Node 24 from the huaweicloud mirror, plugins repo install, and the
sha-addressed downloads prefetch), the release lane is ONE command since
2026-10-26 (check gate with build scope -> tag gate -> cli.mjs -> dmg spot
checks, incl. the sealed-payload sha comparison of the alpha.40 lesson):

  bash builder/release/release.sh build $V --target $TARGET --tag

The manual path it replaced (still fully usable as a fallback):

  cd <dist-repo>                                   # aishell-dsh-desktop, branch twb
  git fetch origin && git merge --ff-only          # x64-side sync check (guide section 6)
  cd ../aishell-dsh-plugins && pnpm install        # darwin native subpackages (guide section 4)
  cd ../aishell-dsh-desktop
  bash builder/dset/apply.sh ../deepseek-harness --keep ../aishell-base-worktree
  node builder/cli.mjs --dist $V --target $TARGET

Then copy builder/out/$V/ (dmg + .sha256 + update.json) back to THIS machine
and stage from here (no mac battery exists yet — verify.sh is Linux-only;
first-release acceptance is the manual checklist in guide section 7):
  bash builder/release/release.sh build $V --target $TARGET --tag --force  # then the manual checklist; latest = owner's word

Nothing was built on this host.
EOF
}

# Post-build spot checks — independent of the builder's own success output
# ("log success != artifact correct"; verify against the artifact bytes).
build_spot_checks() {
  local v="$1" target="$2" tar_name="$3"
  local out_dir="$DIST_REPO/builder/out/$v"
  local tar="$out_dir/$tar_name"
  local sidecar="$tar.sha256"

  # macOS dmg branch (2026-10-26, the v40 lesson): mount the dmg read-only
  # and check the bytes the channel would actually serve. The payload tgz
  # sha comparison is the direct encoding of the alpha.40 incident — the
  # first 0.0.7 cut shipped stale build output (the compiled lib/ still
  # pointed at the retired gateway host) and NOTHING compared the sealed
  # payload against the pinned inputs; the version table looked right and
  # the bytes were wrong. sha == builder/payload/in/ catches that class
  # whole: stale re-cut, wrong-version pin, partial closure regeneration.
  case "$target" in
    mac-x64|mac-arm64)
      local mnt dev app
      mnt="$(mktemp -d /tmp/aishell-mac-spot-XXXXXX)"
      if ! dev="$(hdiutil attach -nobrowse -readonly -mountpoint "$mnt" "$tar" 2>/dev/null | tail -1)"; then
        echo "FAIL: spot a: hdiutil attach failed for $tar" >&2
        rm -rf "$mnt"
        return 1
      fi
      app="$mnt/AI Shell.app"
      # a. dist version identity inside the dmg.
      local stamped
      stamped="$(cat "$app/Contents/Resources/aishell-version" 2>/dev/null | tr -d '\n')" || stamped=""
      if [ "$stamped" = "$v" ]; then
        echo "  spot a: aishell-version == $v"
      else
        echo "FAIL: spot a: dmg aishell-version is '${stamped:-<missing>}', expected $v" >&2
        hdiutil detach "$mnt" >/dev/null 2>&1 || true
        rm -rf "$mnt"
        return 1
      fi
      # b. payload seal: every sealed tgz byte-identical to its pinned input
      #    (the alpha.40 stale-build-output class; covers the llm endpoint
      #    migration without hardcoding any host).
      local payload_dir="$app/Contents/Resources/aishell-payload"
      local pin pin_base sealed_h pinned_h pin_bad=0
      for pin in "$DIST_REPO"/builder/payload/in/huaweidevtools-*.tgz; do
        [ -e "$pin" ] || continue
        pin_base="$(basename "$pin")"
        sealed_h="$(shasum -a 256 "$payload_dir/$pin_base" 2>/dev/null | cut -d' ' -f1)"
        pinned_h="$(shasum -a 256 "$pin" | cut -d' ' -f1)"
        if [ "$sealed_h" != "$pinned_h" ]; then
          echo "FAIL: spot b: dmg payload $pin_base sha256 $sealed_h != pinned input $pinned_h — the sealed payload drifted from builder/payload/in (stale re-cut or partial regeneration; the alpha.40 empty-model-catalog class)" >&2
          pin_bad=1
        fi
      done
      if [ "$pin_bad" = 1 ]; then
        hdiutil detach "$mnt" >/dev/null 2>&1 || true
        rm -rf "$mnt"
        return 1
      fi
      echo "  spot b: all sealed payload tgzs == builder/payload/in pins (sha256)"
      # c. dist CLI launcher present (D12 rev3 mac leg — install.sh
      #    symlinks the aishell command at it).
      if [ -f "$app/Contents/Resources/aishell-launcher/aishell" ]; then
        echo "  spot c: aishell-launcher/aishell present"
      else
        echo "FAIL: spot c: $app/Contents/Resources/aishell-launcher/aishell missing (D12 rev3 mac leg — the aishell command target)" >&2
        hdiutil detach "$mnt" >/dev/null 2>&1 || true
        rm -rf "$mnt"
        return 1
      fi
      hdiutil detach "$mnt" >/dev/null 2>&1 || true
      rm -rf "$mnt"
      # d. sidecar sha256 matches the recomputed artifact bytes (shared
      #    with the Linux branch below — shasum -a 256 covers both hosts).
      local h_local h_side
      h_local="$(shasum -a 256 "$tar" | cut -d' ' -f1)"
      h_side="$(cut -d' ' -f1 "$sidecar")"
      if [ "$h_local" = "$h_side" ]; then
        echo "  spot d: sidecar sha256 matches recomputed artifact hash"
      else
        echo "FAIL: spot d: sidecar sha256 '$h_side' != recomputed '$h_local'" >&2
        return 1
      fi
      return 0
      ;;
  esac

  # Linux x64 AppImage branch (2026-12-17): the product is a squashed
  # image — the AppImage's own runtime extraction (--appimage-extract,
  # supported by the static runtime) lays the tree out under squashfs-root
  # (the image's root IS the former linux-unpacked content plus the
  # AppRun scaffolding), and the same four spot families read the
  # extracted bytes. The arm64 tar keeps the tar block below.
  if [ "$target" = "linux-x64" ]; then
    local appimg spot
    appimg="$out_dir/$tar_name"
    spot="$(mktemp -d /tmp/aishell-build-spot-XXXXXX)"
    if ! (cd "$spot" && "$appimg" --appimage-extract >/dev/null 2>&1); then
      echo "FAIL: spot a: --appimage-extract failed for $appimg" >&2
      rm -rf "$spot"; return 1
    fi
    # a. dist version identity inside the image.
    local stamped
    stamped="$(cat "$spot/squashfs-root/resources/aishell-version" 2>/dev/null | tr -d '\n')" || stamped=""
    if [ "$stamped" = "$v" ]; then
      echo "  spot a: aishell-version == $v"
    else
      echo "FAIL: spot a: image aishell-version is '${stamped:-<missing>}', expected $v" >&2
      rm -rf "$spot"; return 1
    fi
    # b/c. asar manifest identity (official base version, NO
    #      dshMandatoryUpdatePolicy — the D14 baseline) and the update-module
    #      marker, read from the extracted tree.
    local asar_bin
    asar_bin="$(ls "$KEEP_WORKTREE"/node_modules/.pnpm/@electron+asar@*/node_modules/@electron/asar/bin/asar.js 2>/dev/null | head -1 || true)"
    if [ -z "$asar_bin" ]; then
      warn "  spot b/c: SKIP (no @electron/asar under $KEEP_WORKTREE — rebuild the worktree to enable the asar checks)"
    else
      (cd "$spot" && node "$asar_bin" extract-file "$spot/squashfs-root/resources/app.asar" package.json >/dev/null 2>&1) \
        || { echo "FAIL: spot b: asar package.json extraction failed" >&2; rm -rf "$spot"; return 1; }
      (cd "$spot" && node "$asar_bin" extract-file "$spot/squashfs-root/resources/app.asar" lib/main.js >/dev/null 2>&1) \
        || { echo "FAIL: spot c: asar lib/main.js extraction failed" >&2; rm -rf "$spot"; return 1; }
      local asar_ver policy
      asar_ver="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$spot/package.json")"
      if [ "$asar_ver" = "$OFFICIAL_BASE_VERSION" ]; then
        echo "  spot b: asar manifest version == $OFFICIAL_BASE_VERSION (dist version lives only in aishell-version)"
      else
        echo "FAIL: spot b: asar manifest version is '$asar_ver', expected the official base $OFFICIAL_BASE_VERSION" >&2
        rm -rf "$spot"; return 1
      fi
      policy="$(python3 -c 'import json,sys; print("present" if "dshMandatoryUpdatePolicy" in json.load(open(sys.argv[1])) else "absent")' "$spot/package.json")"
      if [ "$policy" = absent ]; then
        echo "  spot b: dshMandatoryUpdatePolicy absent (D14 baseline)"
      else
        echo "FAIL: spot b: dshMandatoryUpdatePolicy present in the packaged manifest (D14 regression — dead-origin supply-chain surface)" >&2
        rm -rf "$spot"; return 1
      fi
      if grep -aqF 'aishell-update' "$spot/main.js" \
         && [ -f "$spot/squashfs-root/resources/aishell-update/aishell-update.mjs" ]; then
        echo "  spot c: first-party update module present (asar main.js marker + resources/aishell-update/aishell-update.mjs in image)"
      else
        echo "FAIL: spot c: first-party update module missing (no aishell-update marker in asar main.js or extracted image)" >&2
        rm -rf "$spot"; return 1
      fi
    fi
    rm -rf "$spot"
    # d. sidecar sha256 matches the recomputed artifact bytes.
    local h_local h_side
    h_local="$(sha256sum "$appimg" | cut -d' ' -f1)"
    h_side="$(cut -d' ' -f1 "$sidecar")"
    if [ "$h_local" = "$h_side" ]; then
      echo "  spot d: sidecar sha256 matches recomputed artifact hash"
    else
      echo "FAIL: spot d: sidecar sha256 '$h_side' != recomputed '$h_local'" >&2
      return 1
    fi
    return 0
  fi

  # a. dist version identity inside the tarball.
  local stamped
  stamped="$(tar -xzOf "$tar" linux-unpacked/resources/aishell-version 2>/dev/null | tr -d '\n')" || stamped=""
  if [ "$stamped" = "$v" ]; then
    echo "  spot a: aishell-version == $v"
  else
    echo "FAIL: spot a: tarball aishell-version is '${stamped:-<missing>}', expected $v" >&2
    return 1
  fi

  # b/c. asar manifest identity (official base version, NO dshMandatoryUpdatePolicy
  #      — the D13 baseline) and the D14/D15 update-module marker. extract-file
  #      (not full extract) avoids needing the app.asar.unpacked sibling tree.
  local spot asar_bin
  spot=""
  asar_bin="$(ls "$KEEP_WORKTREE"/node_modules/.pnpm/@electron+asar@*/node_modules/@electron/asar/bin/asar.js 2>/dev/null | head -1 || true)"
  if [ -z "$asar_bin" ]; then
    warn "  spot b/c: SKIP (no @electron/asar under $KEEP_WORKTREE — rebuild the worktree to enable the asar checks)"
  else
    spot="$(mktemp -d /tmp/aishell-build-spot-XXXXXX)"
    tar -xzf "$tar" -C "$spot" linux-unpacked/resources/app.asar
    (cd "$spot" && node "$asar_bin" extract-file "$spot/linux-unpacked/resources/app.asar" package.json >/dev/null 2>&1) \
      || { echo "FAIL: spot b: asar package.json extraction failed" >&2; rm -rf "$spot"; return 1; }
    (cd "$spot" && node "$asar_bin" extract-file "$spot/linux-unpacked/resources/app.asar" lib/main.js >/dev/null 2>&1) \
      || { echo "FAIL: spot c: asar lib/main.js extraction failed" >&2; rm -rf "$spot"; return 1; }
    local asar_ver policy
    asar_ver="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$spot/package.json")"
    if [ "$asar_ver" = "$OFFICIAL_BASE_VERSION" ]; then
      echo "  spot b: asar manifest version == $OFFICIAL_BASE_VERSION (dist version lives only in aishell-version)"
    else
      echo "FAIL: spot b: asar manifest version is '$asar_ver', expected the official base $OFFICIAL_BASE_VERSION" >&2
      rm -rf "$spot"; return 1
    fi
    policy="$(python3 -c 'import json,sys; print("present" if "dshMandatoryUpdatePolicy" in json.load(open(sys.argv[1])) else "absent")' "$spot/package.json")"
    if [ "$policy" = absent ]; then
      echo "  spot b: dshMandatoryUpdatePolicy absent (D13 baseline)"
    else
      echo "FAIL: spot b: dshMandatoryUpdatePolicy present in the packaged manifest (D13 regression — dead-origin supply-chain surface)" >&2
      rm -rf "$spot"; return 1
    fi
    # pipefail note: `tar -tzf | grep -q` dies on SIGPIPE when grep exits
    # first (the artifact's file list overruns the pipe buffer) — list to a
    # file, then grep the file.
    tar -tzf "$tar" > "$spot/tarlist" 2>/dev/null
    if grep -aqF 'aishell-update' "$spot/main.js" \
       && grep -q 'linux-unpacked/resources/aishell-update/aishell-update.mjs' "$spot/tarlist"; then
      echo "  spot c: first-party update module present (asar main.js marker + aishell-update/aishell-update.mjs in tar)"
    else
      echo "FAIL: spot c: first-party update module missing (no aishell-update marker in asar main.js or tar list)" >&2
      rm -rf "$spot"; return 1
    fi
    rm -rf "$spot"
  fi

  # d. sidecar sha256 matches the recomputed artifact bytes.
  local h_local h_side
  h_local="$(sha256sum "$tar" | cut -d' ' -f1)"
  h_side="$(cut -d' ' -f1 "$sidecar")"
  if [ "$h_local" = "$h_side" ]; then
    echo "  spot d: sidecar sha256 matches recomputed artifact hash"
  else
    echo "FAIL: spot d: sidecar sha256 '$h_side' != recomputed '$h_local'" >&2
    return 1
  fi
  return 0
}

# ---------- battery ----------
cmd_battery() {
  if [ "$TARGET" = win-x64 ]; then
    # Windows battery runs ON the Windows machine (verify-win.ps1 installs and
    # executes the artifact exe — no cross-execution). This host is the Linux
    # release driver; print the manual-mode instructions and exit 0, mirroring
    # the arm64 manual-mode pattern. The operator copies builder/out/<V>/ +
    # the stand-in materials to the Windows machine and runs verify-win.ps1
    # -Update there.
    print_win_battery_manual
    return 0
  fi
  if [ "$TARGET" = mac-x64 ] || [ "$TARGET" = mac-arm64 ]; then
    echo "error: no battery for macOS yet (verify.sh is Linux-only; first-release acceptance is the manual checklist in docs/mac-build-guide.md section 7)" >&2
    return 1
  fi
  local host_arch
  host_arch="$(uname -m)"
  if [ "$TARGET" = linux-arm64 ] && [ "$host_arch" != aarch64 ]; then
    echo "error: battery for linux-arm64 must run ON the arm machine (verify.sh executes the artifact binary; no cross-execution)" >&2
    return 1
  fi

  local tar_name out_dir
  tar_name="$(artifact_name "$TARGET")"
  out_dir="$DIST_REPO/builder/out/$V"
  local missing=0 f
  for f in "$tar_name" "$tar_name.sha256" update.json; do
    [ -f "$out_dir/$f" ] || { echo "error: $out_dir/$f missing — build first (arm64 manual mode: copy builder/out/$V/ back from the arm machine)" >&2; missing=1; }
  done
  [ "$missing" = 0 ] || return 1

  # OBS-shaped stand-in at a FIXED path: <root>/pkg/<V>/ + pkg/latest/,
  # each carrying artifact + sidecar + update.json — exactly the shape verify.sh's
  # --update expects (it checks <root>/pkg/latest/update.json).
  rm -rf "$BATTERY_ROOT"
  mkdir -p "$BATTERY_ROOT/pkg/$V" "$BATTERY_ROOT/pkg/latest" "$BATTERY_ROOT/unpacked"
  for f in "$tar_name" "$tar_name.sha256" update.json; do
    cp "$out_dir/$f" "$BATTERY_ROOT/pkg/$V/$f"
    cp "$out_dir/$f" "$BATTERY_ROOT/pkg/latest/$f"
  done
  # Battery consumption differs by product form (2026-12-17): the x64
  # AppImage's own runtime extraction (--appimage-extract, supported by
  # the static runtime) lays the tree out under the unpacked dir (the
  # image root IS the old linux-unpacked content, plus the AppRun/.DirIcon
  # scaffolding — verify.sh boots the binary directly, exactly as the tar
  # lane did); arm64 stays a tar.gz. The update-scenario + upgrade legs
  # run in FULL for both forms since the S5 migration: the launcher's
  # upgrade chains speak the image form (x64) or the tar form (arm64),
  # and the x64 stand-in carries the tar-form companion beside the image
  # so the scenario's fake-old install path (which installs through the
  # feed-advertised name) and the re-stamp machinery have their inputs.
  if [ "$TARGET" = "linux-x64" ]; then
    mkdir -p "$BATTERY_ROOT/unpacked/linux-unpacked"
    if ! (cd "$BATTERY_ROOT/unpacked/linux-unpacked" && "$out_dir/$tar_name" --appimage-extract >/dev/null 2>&1) \
       || ! mv "$BATTERY_ROOT/unpacked/linux-unpacked/squashfs-root/"* "$BATTERY_ROOT/unpacked/linux-unpacked/" 2>/dev/null; then
      echo "error: --appimage-extract failed for $out_dir/$tar_name (battery)" >&2
      return 1
    fi
    rmdir "$BATTERY_ROOT/unpacked/linux-unpacked/squashfs-root" 2>/dev/null || true
    # Tar companion into the stand-in's version dirs (S5): the update
    # scenario's old-version install rides the feed-advertised AppImage,
    # but the scenario ALSO re-stamps a fake-old tar for its launcher-leg
    # inputs; and a battery that serves only the image starves any
    # old-chain-style consumer the scenario synthesizes. Present when the
    # build produced one; absent (older builds) the scenario's AppImage
    # legs still run and the tar-based re-stamp legs fall back to the
    # image-derived tree the scenario extracts itself.
    if [ -f "$out_dir/ai-shell-linux-x64.tar.gz" ]; then
      cp "$out_dir/ai-shell-linux-x64.tar.gz" "$BATTERY_ROOT/pkg/$V/ai-shell-linux-x64.tar.gz"
      cp "$out_dir/ai-shell-linux-x64.tar.gz.sha256" "$BATTERY_ROOT/pkg/$V/ai-shell-linux-x64.tar.gz.sha256"
      cp "$out_dir/ai-shell-linux-x64.tar.gz" "$BATTERY_ROOT/pkg/latest/ai-shell-linux-x64.tar.gz"
      cp "$out_dir/ai-shell-linux-x64.tar.gz.sha256" "$BATTERY_ROOT/pkg/latest/ai-shell-linux-x64.tar.gz.sha256"
    fi
    echo "battery: AppImage lane — unpacked via --appimage-extract; update scenario + upgrade legs run in full (S5 migration landed)"
  else
    tar -xzf "$out_dir/$tar_name" -C "$BATTERY_ROOT/unpacked"
  fi

  # Preserved-HOME upgrade leg (base-upgrade-law §2, added after the
  # alpha.31 field failure): find the previous released version's unpacked
  # build — builder/out/<prev>/ if local, else pull it from the public
  # channel — and hand it to verify.sh --previous, which boots it first to
  # seed the profile and then boots THIS artifact on the same HOME. A
  # fresh-HOME-only battery greened a build whose upgrade path deadlocked
  # (stale @deepseek-ai symlinks into the old base's official tree), so
  # this leg is a gate, not a nicety. Bypass ONLY via --skip-upgrade-leg
  # with the same discipline as --skip-battery (version-identity bump with
  # base AND payload unchanged — the law's D lane). Per-form prev
  # consumption (S5): a previous-version AppImage extracts via its own
  # runtime; a previous-version tar unpacks directly — both converge on
  # the linux-unpacked/ tree verify.sh boots.
  local prev_dir="" prev_v
  if [ "$SKIP_UPGRADE_LEG" = 1 ]; then
    echo "battery: upgrade leg SKIPPED by flag (operator asserts base+payload unchanged — base-upgrade-law lane D)"
  else
    # Previous = the highest builder/out version strictly below the current
    # one. The pattern admits BOTH shapes this dist has shipped:
    # three-segment formal numbers (0.0.2, 0.0.3) and suffixed prereleases
    # (0.0.1-alpha.40). The old dash-only pattern silently picked
    # 0.0.1-alpha.40 while 0.0.3 sat right beside it (found re-running the
    # battery for 0.0.4-test.1; the 0.0.3 battery had noticed the wrong pick
    # and papered over it with a manual upgrade verification). sort -V puts
    # every version in ascending order, so "strictly below V" is exactly the
    # lines BEFORE V's own position; the last of those is the previous.
    prev_v="$(ls -1 "$DIST_REPO/builder/out" 2>/dev/null | grep -E '^0\.[0-9]+\.[0-9]+(-|$)' | sort -V | awk -v cur="$V" '$0 == cur { exit } { prev = $0 } END { print prev }')"
    if [ -n "$prev_v" ] && { [ -f "$DIST_REPO/builder/out/$prev_v/$tar_name" ] || [ -f "$DIST_REPO/builder/out/$prev_v/ai-shell-linux-x64.tar.gz" ]; }; then
      rm -rf "$BATTERY_ROOT/prev-unpacked"
      mkdir -p "$BATTERY_ROOT/prev-unpacked"
      # Previous-version consumption follows the FORM THE PREVIOUS BUILD
      # SHIPPED, not this build's form (an AppImage-era battery upgrading
      # over a tar-era previous version unpacks THAT tar): prefer the
      # previous dir's tar when present (both forms of that era shipped one
      # — the tar IS the layout the old chain unpacks), else extract the
      # previous AppImage through its own runtime.
      if [ -f "$DIST_REPO/builder/out/$prev_v/ai-shell-linux-x64.tar.gz" ]; then
        tar -xzf "$DIST_REPO/builder/out/$prev_v/ai-shell-linux-x64.tar.gz" -C "$BATTERY_ROOT/prev-unpacked"
        prev_dir="$BATTERY_ROOT/prev-unpacked/linux-unpacked"
      elif [ -f "$DIST_REPO/builder/out/$prev_v/$tar_name" ]; then
        case "$tar_name" in
          *.AppImage)
            if ! (cd "$BATTERY_ROOT/prev-unpacked" && "$DIST_REPO/builder/out/$prev_v/$tar_name" --appimage-extract >/dev/null 2>&1) \
               || ! mv "$BATTERY_ROOT/prev-unpacked/squashfs-root/"* "$BATTERY_ROOT/prev-unpacked/" 2>/dev/null; then
              echo "battery: WARN previous-version AppImage extraction failed ($prev_v) — upgrade leg cannot run; treat as lane-D only if base+payload unchanged, otherwise STOP (base-upgrade-law §2)" >&2
            else
              rmdir "$BATTERY_ROOT/prev-unpacked/squashfs-root" 2>/dev/null || true
              prev_dir="$BATTERY_ROOT/prev-unpacked"
            fi
            ;;
          *)
            tar -xzf "$DIST_REPO/builder/out/$prev_v/$tar_name" -C "$BATTERY_ROOT/prev-unpacked"
            prev_dir="$BATTERY_ROOT/prev-unpacked/linux-unpacked"
            ;;
        esac
      fi
      [ -n "$prev_dir" ] && echo "battery: upgrade leg — previous version $prev_v (local builder/out)"
    else
      echo "battery: WARN no previous version found in builder/out — upgrade leg cannot run; treat as lane-D only if base+payload unchanged, otherwise STOP (base-upgrade-law §2)" >&2
    fi
  fi

  local rc=0
  # xvfb-run swaps ONLY DISPLAY — WAYLAND_DISPLAY and the WSLg socket
  # survive it, and GTK programs try Wayland BEFORE X11 (GDK backend
  # order). Two escape channels, both live on a WSLg host (2026-10-18,
  # live-proven: the update leg's zenity dialog flashed on the REAL host
  # screen mid-battery while every Electron window stayed virtual —
  # Electron rides X11/DISPLAY, zenity is GTK):
  #   a) WAYLAND_DISPLAY set — a direct pointer at the host compositor;
  #   b) WAYLAND_DISPLAY unset — libwayland falls back to the DEFAULT
  #      socket name "wayland-0" under XDG_RUNTIME_DIR, which WSLg always
  #      provides. Unsetting the variable alone does NOT close the class.
  # The fix is env -u WAYLAND_DISPLAY GDK_BACKEND=x11: GDK_BACKEND=x11
  # makes GTK skip the Wayland backend entirely (no socket probing at
  # all), the unset is belt-and-braces for any non-GTK libwayland
  # consumer. zenity then renders on the Xvfb display like every other
  # battery window. Verification note: an X11 window-tree snapshot of the
  # real display CANNOT see Wayland windows — "no new X window" is not
  # "no new window"; ask the human at the screen.
  # The x64 AppImage lane runs the full update scenario (S5): the upgrade
  # chains and the scenario's feed consumers all speak the image form.
  local update_args=(--update "$BATTERY_ROOT")
  if [ "$TARGET" = "linux-x64" ]; then
    echo "battery: running verify.sh (AppImage lane, full update scenario) under xvfb (virtual display, WAYLAND_DISPLAY scrubbed + GDK_BACKEND=x11)"
  else
    echo "battery: running verify.sh --update under xvfb (virtual display, WAYLAND_DISPLAY scrubbed + GDK_BACKEND=x11)"
  fi
  local leg_args=()
  [ -n "$prev_dir" ] && leg_args=(--previous "$prev_dir")
  env -u WAYLAND_DISPLAY GDK_BACKEND=x11 xvfb-run -a bash "$DIST_REPO/builder/verify/verify.sh" \
    "$BATTERY_ROOT/unpacked/linux-unpacked" "${update_args[@]}" "${leg_args[@]}" || rc=$?
  if [ "$rc" = 0 ]; then
    echo "battery: GREEN — stand-in removed"
    rm -rf "$BATTERY_ROOT"
  else
    echo "battery: RED (exit $rc) — stand-in LEFT IN PLACE for post-mortem: $BATTERY_ROOT" >&2
  fi
  return "$rc"
}

# ---------- all ----------
cmd_all() {
  semver_shaped "$V" || { echo "error: version '$V' is not semver-shaped" >&2; return 1; }
  # Test-build lane (2026-10-30): 'all' ends at the battery — a -test version
  # cannot ride it. Run
  # 'build <V> --target <T>' + 'battery' for a test build instead.
  if test_version "$V"; then
    echo "error: 'all' runs check → build → battery and '$V' is a -test version — test builds never release. Use: bash builder/release/release.sh build $V --target $TARGET && bash builder/release/release.sh battery <unpacked-dir>" >&2
    return 1
  fi
  local steps=3
  [ "$SKIP_BATTERY" = 1 ] && steps=2
  echo "== release all: version $V, target $TARGET, $steps steps (ends at battery — the release itself is the owner's word, see RELEASE-ONE-LINER.md) =="

  local build_args=(build "$V" --target "$TARGET")
  [ "$FORCE" = 1 ] && build_args+=(--force)
  [ "$FAST" = 1 ] && build_args+=(--fast)
  [ "$TAGOPT" = 1 ] && build_args+=(--tag)

  echo
  echo "[1/$steps] check"
  if bash "$SCRIPT_PATH" check --target "$TARGET"; then
    echo "[1/$steps] check: OK"
  else
    echo "STOPPED AT check (step 1/$steps)" >&2; return 1
  fi

  echo
  echo "[2/$steps] build"
  if bash "$SCRIPT_PATH" "${build_args[@]}"; then
    echo "[2/$steps] build: OK"
  else
    echo "STOPPED AT build (step 2/$steps)" >&2; return 1
  fi

  if [ "$SKIP_BATTERY" != 1 ]; then
    echo
    echo "[3/$steps] battery"
    if bash "$SCRIPT_PATH" battery "$V" --target "$TARGET"; then
      echo "[3/$steps] battery: OK"
    else
      echo "STOPPED AT battery (step 3/$steps)" >&2; return 1
    fi
  else
    echo
    echo "battery: SKIPPED (--skip-battery — allowed only for a pure version bump with zero content diff; see docs/release-runbook.md)"
  fi

  echo
  echo "== release all: DONE — $V green through the battery ($TARGET) =="
  echo "== next: stage the version dir manually (hcloud cp), then latest waits for the owner's 传latest word (RELEASE-ONE-LINER.md) =="
  return 0
}

# ---------- dispatch ----------
# The subcommand's own exit status is the script's exit status (an explicit
# `exit $?` — a bare `exit 0` here would swallow every FAIL above).
case "$CMD" in
  check)   cmd_check ;;
  build)   cmd_build ;;
  battery) cmd_battery ;;
  all)     cmd_all ;;
esac
exit $?
