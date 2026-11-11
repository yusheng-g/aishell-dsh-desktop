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
#                      the publish-side items (4/11 hcloud/bucket-root) to WARN —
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
#   publish <V>        upload tar + sha256 + update.json to <V>/ AND latest/,
#                      public pull-back three-way sha check, then refresh-feeds
#   all <V>            check -> build -> battery -> publish (--skip-battery)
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
PINNED_TAG="dsh-v0.2.2-rc.1"
OFFICIAL_BASE_VERSION="0.2.2-rc.1"  # packaged asar manifest version; the DIST version lives ONLY in resources/aishell-version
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
  publish <V>           Upload tar + .sha256 + update.json to the version dir AND
                        latest/ (hcloud obs cp, public-read), pull everything back
                        from the public network (three-way sha match), then run
                        refresh-feeds.sh <V>. Requires explicit approval: --yes or
                        an interactive version-typing confirmation.
  all <V>               check -> build -> battery -> publish. Any red step stops the
                        line. --skip-battery omits the battery step; --yes passes
                        through to publish.

Common flags:
  --target <linux-x64|linux-arm64|win-x64|mac-x64|mac-arm64>   (default linux-x64)
  -h / --help                                this help

Notes:
  build/battery/publish for linux-arm64 are MANUAL MODE on non-arm64 hosts (no
  cross-compilation): build prints the exact commands to run on the arm machine
  and exits 0. See docs/release-runbook.md for the full flow.

  build/battery/publish for mac-* are MANUAL MODE on non-mac hosts (same law:
  the official chain executes target binaries and enforces a macOS build host):
  build prints the on-machine commands (docs/mac-build-guide.md) and exits 0;
  battery has no mac lane yet (verify.sh is Linux-only) and exits 1; publish
  runs the standard OBS flow (dmg rides the same tar/sha/feed rules).
EOF
}

artifact_name() {
  case "$1" in
    linux-x64)  echo "ai-shell-linux-x64.tar.gz" ;;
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
# changelog entry), publish-side check items downgrade to WARN (they already
# do under AISHELL_CHECK_SCOPE=build), and publish REFUSES the version
# outright — a test artifact must never reach the public channel.
test_version() {
  printf '%s' "$1" | grep -qE '^[0-9]+\.[0-9]+\.[0-9]-[0-9A-Za-z.-]*test([-.]|$)'
}

while [ $# -gt 0 ]; do
  case "$1" in
    check|build|battery|publish|all)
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
      if [ -z "$CMD" ]; then echo "error: unknown subcommand $1" >&2; usage; exit 2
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

  # 4. hcloud credentials (publish-critical for every target — the channel
  #    bucket is the only sanctioned upload path; obsutil and SDK are banned).
  #    Scope semantics (2026-10-26, the mac leg): a machine that only BUILDS
  #    (the mac build host with the root-700 hcloud and manual bucket owner)
  #    must not be blocked from building by publish-side credentials — the
  #    build gate runs check as a precondition. AISHELL_CHECK_SCOPE=build
  #    (set by cmd_build's mandatory gate) downgrades items 4/11 to WARN;
  #    publish/all keep the default 'release' scope where they FAIL.
  #    Missing credentials still FAIL for a release — nothing uploads then.
  local check_scope="${AISHELL_CHECK_SCOPE:-release}"
  if hcloud obs ls obs://aishell/pkg/ >/dev/null 2>&1; then
    pass "4. hcloud credentials work (obs://aishell/pkg/ listable)"
  elif [ "$check_scope" = build ]; then
    warn "4. hcloud obs ls obs://aishell/pkg/ failed — no credentials/config; publish cannot run from this host (build scope: not blocking)"
  else
    fail "4. hcloud obs ls obs://aishell/pkg/ failed — no credentials/config; publish cannot run"
  fi
  # 4b. New-channel live gate (stale-repo guard, 2026-10-19 channel migration):
  #     a machine holding a STALE repo (constants still the old aicore channel)
  #     passes step 4 — that bucket still exists — and would publish to the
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
    warn "7. win-x64: update battery + publish paths now exist (verify-win.ps1 -Update nine legs, PE-magic publish_verify_dir) but no historical green run yet — run the Windows battery before publish (base-upgrade-law §2)"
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
  #     (build/publish set it for their gate calls; a bare `check` has no
  #     version and the leg is skipped). Counting rules (deliberately loose
  #     to avoid crying wolf): commits = fix/feat-prefixed since the LAST
  #     TAG (the release span), bullets = that version's md lines; the
  #     alarm fires only when commits exceed bullets by more than GAP (6).
  #     A bullet may legitimately merge several commits (the six-fix
  #     one-liner), and fix(dset)/fix(verify) commits are often
  #     chain-internal with no user surface — the warning says
  #     "user-visible-ish" and leaves the judgment to the operator, one
  #     decision before publish.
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
        local pin_bad=0 pin pkg_dir pkg_name declared pinned
        for pin in "$DIST_REPO"/builder/payload/in/huaweidevtools-*.tgz; do
          [ -e "$pin" ] || continue
          pinned="$(basename "$pin" | grep -oE '[0-9]+\.[0-9]+\.[0-9]+[-a-z0-9.]*\.tgz' | sed 's/\.tgz$//')"
          # Map the dist tgz name back to the plugins repo's package dir.
          # (The MCP-server exemption is gone: the 0.0.12 line removed the
          # server from the plugin set entirely — in-process cloud tools
          # replaced it, plugins-main 4311c2d.)
          case "$(basename "$pin")" in
            *aishell-dsh-base-*)                     pkg_dir=aishell-base ;;
            *aishell-dsh-brand-*)                    pkg_dir=aishell-brand ;;
            *aishell-dsh-client-credentials-*)       pkg_dir=aishell-credentials ;;
            *aishell-dsh-credentials-store-*)        pkg_dir=credentials-store ;;
            *aishell-dsh-huaweicloud-docs-*)         pkg_dir=aishell-huaweicloud-docs ;;
            *aishell-dsh-llm-*)                      pkg_dir=aishell-llm ;;
            *aishell-dsh-deploy-*)                   pkg_dir=aishell-deploy ;;
            *aishell-dsh-e2b-*)                      pkg_dir=aishell-e2b ;;
            *) continue ;;
          esac
          declared="$(git -C "$plugins_repo" show team/main:packages/$pkg_dir/package.json 2>/dev/null | grep -m1 '"version"' | grep -oE '[0-9]+\.[0-9]+\.[0-9]+[-.a-z0-9]*' | tr -d '"')"
          if [ -z "$declared" ]; then
            fail "10. plugins pin: $(basename "$pin") — package packages/$pkg_dir not found on team/main (repo layout changed? update this gate's name map)"
            pin_bad=1
          elif [ "$pinned" != "$declared" ]; then
            fail "10. plugins pin STALE: $(basename "$pin") but team/main declares $declared for packages/$pkg_dir — re-pack from the plugins repo and re-pin per PAYLOAD-IN.md refresh procedure"
            pin_bad=1
          fi
        done
        [ "$pin_bad" = 0 ] && pass "10. plugins pins: every in/ tgz version == team/main declaration (MCP server follows npm, not the repo line)"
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
  # AISHELL_CHECK_SCOPE=build (2026-10-26, mac leg): publish-side gates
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
    echo "build: test build ('$V') — tag gate skipped (throwaway, never publish this version)"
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
  if [ "$FAST" = 1 ]; then
    echo "build: FAST lane (--resume-post, ~3 min) — operator asserts asar-compiled content is UNCHANGED since the last full build"
  else
    echo "build: FULL chain (~45 min) — pristine tag -> D-set -> official chain -> injections"
    echo "build: hint — if ONLY the version identity changed since the last full build, --fast runs the ~3 min resume-post lane"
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
and publish from here (battery runs ON the arm machine — verify.sh executes
the artifact binary; and WITHOUT the update scenario, which is x64-only):
  ssh <arm-host> 'cd <dist-repo> && bash builder/release/release.sh battery $V --target linux-arm64'
  bash builder/release/release.sh publish $V --target linux-arm64 --yes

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
and publish from here (no mac battery exists yet — verify.sh is Linux-only;
first-release acceptance is the manual checklist in guide section 7):
  bash builder/release/release.sh publish $V --target $TARGET --yes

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
  # each carrying tar + sidecar + update.json — exactly the shape verify.sh's
  # --update expects (it checks <root>/pkg/latest/update.json).
  rm -rf "$BATTERY_ROOT"
  mkdir -p "$BATTERY_ROOT/pkg/$V" "$BATTERY_ROOT/pkg/latest" "$BATTERY_ROOT/unpacked"
  for f in "$tar_name" "$tar_name.sha256" update.json; do
    cp "$out_dir/$f" "$BATTERY_ROOT/pkg/$V/$f"
    cp "$out_dir/$f" "$BATTERY_ROOT/pkg/latest/$f"
  done
  tar -xzf "$out_dir/$tar_name" -C "$BATTERY_ROOT/unpacked"

  # Preserved-HOME upgrade leg (base-upgrade-law §2, added after the
  # alpha.31 field failure): find the previous released version's unpacked
  # build — builder/out/<prev>/ if local, else pull it from the public
  # channel — and hand it to verify.sh --previous, which boots it first to
  # seed the profile and then boots THIS artifact on the same HOME. A
  # fresh-HOME-only battery greened a build whose upgrade path deadlocked
  # (stale @deepseek-ai symlinks into the old base's official tree), so
  # this leg is a gate, not a nicety. Bypass ONLY via --skip-upgrade-leg
  # with the same discipline as --skip-battery (version-identity bump with
  # base AND payload unchanged — the law's D lane).
  local prev_dir="" prev_v
  if [ "$SKIP_UPGRADE_LEG" = 1 ]; then
    echo "battery: upgrade leg SKIPPED by flag (operator asserts base+payload unchanged — base-upgrade-law lane D)"
  else
    prev_v="$(ls -1 "$DIST_REPO/builder/out" 2>/dev/null | grep -E '^0\.[0-9]+\.[0-9]+-' | sort -V | awk -v cur="$V" '$0 != cur' | tail -1)"
    if [ -n "$prev_v" ] && [ -f "$DIST_REPO/builder/out/$prev_v/$tar_name" ]; then
      rm -rf "$BATTERY_ROOT/prev-unpacked"
      mkdir -p "$BATTERY_ROOT/prev-unpacked"
      tar -xzf "$DIST_REPO/builder/out/$prev_v/$tar_name" -C "$BATTERY_ROOT/prev-unpacked"
      prev_dir="$BATTERY_ROOT/prev-unpacked/linux-unpacked"
      echo "battery: upgrade leg — previous version $prev_v (local builder/out)"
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
  echo "battery: running verify.sh --update under xvfb (virtual display, WAYLAND_DISPLAY scrubbed + GDK_BACKEND=x11)"
  local leg_args=()
  [ -n "$prev_dir" ] && leg_args=(--previous "$prev_dir")
  env -u WAYLAND_DISPLAY GDK_BACKEND=x11 xvfb-run -a bash "$DIST_REPO/builder/verify/verify.sh" \
    "$BATTERY_ROOT/unpacked/linux-unpacked" --update "$BATTERY_ROOT" "${leg_args[@]}" || rc=$?
  if [ "$rc" = 0 ]; then
    echo "battery: GREEN — stand-in removed"
    rm -rf "$BATTERY_ROOT"
  else
    echo "battery: RED (exit $rc) — stand-in LEFT IN PLACE for post-mortem: $BATTERY_ROOT" >&2
  fi
  return "$rc"
}

# ---------- publish ----------
cmd_publish() {
  # Test-build hard refusal (owner decision 2026-10-30): a -test version is
  # a throwaway build lane — it must NEVER reach the public channel. Refuse
  # before any credential, any probe, any network: the strongest gate is the
  # one that never starts.
  if test_version "$V"; then
    echo "error: '$V' is a test build (version carries '-test') — test artifacts are never published. Rebuild under a real version (and tag it) to release." >&2
    return 1
  fi

  status_emit --dist "$V" --target "$TARGET" --phase publish --detail "hcloud obs upload + three-way sha + feed sweep"

  # Publish is platform-agnostic: hcloud obs cp + curl pull-back + python3 json
  # merge, all from this Linux host (hcloud CLI has no Windows build; arm64's
  # manual-mode pattern uploads from the Linux driver too). The win-x64
  # publish path is the same tar+sha+feed flow as Linux — the only difference
  # is the artifact is a .exe (PE magic 4d5a, validated in publish_verify_dir)
  # and the artifactName. macOS dmgs ride the same path.
  # NOTE: win-x64 publish MUST wait for the battery green (base-upgrade-law §2:
  # the U0 preserved-profile upgrade leg must pass before latest/ flips). The
  # operator runs the Windows battery first, then publishes from here.

  local tar_name out_dir
  tar_name="$(artifact_name "$TARGET")"
  out_dir="$DIST_REPO/builder/out/$V"
  local tar="$out_dir/$tar_name"
  local sidecar="$tar.sha256"
  local feed="$out_dir/update.json"

  # Mandatory pre-publish check (owner decision 2026-10-21): the upload is
  # the LAST place a stale installer entry or a drifted repo can be caught
  # before the world curls it. Publish is reachable without a build on this
  # host (arm64's manual mode, or a battery-only session) — so this gate
  # cannot ride on 'build ran check already'. Items 11's OBS probes cost
  # seconds; a red item here stops the upload with nothing sent.
  # The 'all' path runs this twice (its step 1, then build's gate, then this
  # one) — deliberate, not waste: the second probe happens ~20 minutes later,
  # after build + battery, and the bucket/repo may have moved underneath in
  # that window (someone else's mid-session upload). Fresh-at-the-door beats
  # fresh-an-hour-ago.
  # Installer root-sync (the placement law's executor, 2026-10-30): the
  # check gate (item 11) STOPS the publish when the bucket-root
  # install.sh/uninstall.sh drift from builder/install/ — but a stopped
  # line only hands the problem to a human, and "upload the repo version
  # to the ROOT" as a manual step is exactly how a stale one-click entry
  # outlives its fix session (the alpha.34 incident class). The law says
  # the upload rides the same session as the change; this block IS that
  # ride. It MUST run BEFORE the check gate below — check-11's freshness
  # verdict is the deadlock otherwise: install.sh changed in the repo →
  # check red → publish stopped → the sync that would green it never
  # runs. Running first also leaves check as the sync's INDEPENDENT
  # verifier (a second probe over fresh bytes), not its competitor.
  # Mechanics: for each installer script, pull the current ROOT copy and cmp
  # against the repo's; on any difference (or a missing/404 root copy)
  # upload the repo version to the ROOT — never to a version dir — then
  # re-pull and re-cmp to verify what the world will curl. Byte-identical
  # scripts skip (no churn); a FAILED upload or a failed re-verify fails
  # the publish BEFORE the feed sweep, same as the artifact gates.
  # Scratch space is its OWN mktemp (publish_verify_dir's pattern), not
  # BATTERY_ROOT — that path belongs to the battery's stand-in lifecycle
  # and to check's rootcopy probes; a publish must not depend on either.
  local inst inst_bad=0 inst_dir
  inst_dir="$(mktemp -d /tmp/aishell-publish-XXXXXX)"
  for inst in install.sh uninstall.sh; do
    local inst_code
    inst_code="$(curl -sS --max-time 30 -o "$inst_dir/${inst}.rootsync" -w '%{http_code}' "$OBS_PUBLIC/${inst}" 2>/dev/null)" || inst_code=000
    if [ "$inst_code" != 200 ]; then
      echo "  installer root-sync: $OBS_PUBLIC/$inst unreachable (HTTP $inst_code) — uploading the repo version"
    elif cmp -s "$inst_dir/${inst}.rootsync" "$DIST_REPO/builder/install/${inst}"; then
      echo "  installer root-sync: $inst already current at the bucket root"
      continue
    else
      echo "  installer root-sync: $inst stale at the bucket root — uploading the repo version"
    fi
    if hcloud obs cp "$DIST_REPO/builder/install/${inst}" "$OBS_BUCKET/${inst}" -f -acl=public-read >/dev/null 2>&1; then
      echo "  uploaded $OBS_BUCKET/${inst} (bucket root)"
    else
      echo "FAIL: installer root-sync upload $OBS_BUCKET/${inst}" >&2
      inst_bad=1
      continue
    fi
    # Re-verify what the PUBLIC network now serves — never trust the
    # upload tool's own success (same law as the artifact pull-back).
    local inst_code2
    inst_code2="$(curl -sS --max-time 30 -o "$inst_dir/${inst}.rootverify" -w '%{http_code}' "$OBS_PUBLIC/${inst}" 2>/dev/null)" || inst_code2=000
    if [ "$inst_code2" = 200 ] && cmp -s "$inst_dir/${inst}.rootverify" "$DIST_REPO/builder/install/${inst}"; then
      echo "  installer root-sync: $inst verified at the bucket root (public pull-back matches the repo)"
    else
      echo "FAIL: installer root-sync verify $OBS_PUBLIC/$inst — HTTP $inst_code2 or bytes differ from the repo version" >&2
      inst_bad=1
    fi
  done
  rm -rf "$inst_dir"
  [ "$inst_bad" = 0 ] || { echo "publish: installer root-sync FAILED — the one-click entry is not current; nothing else flipped (feed sweep not run)" >&2; return 1; }

  echo "== publish: mandatory check gate =="
  if ! AISHELL_CHECK_VERSION="$V" bash "$SCRIPT_PATH" check --target "$TARGET"; then
    echo "STOPPED AT check (publish precondition) — nothing uploaded" >&2
    return 1
  fi

  # Preconditions.
  [ -f "$tar" ] || { echo "error: $tar missing — build first" >&2; return 1; }
  [ -f "$sidecar" ] || { echo "error: $sidecar missing — build first" >&2; return 1; }
  [ -f "$feed" ] || { echo "error: $feed missing — build first (the feed is generated with the artifact)" >&2; return 1; }
  # Dual-arch merge (owner decision 2026-10-19, replaces the refuse-only
  # guard): latest/ is a SHARED channel — publishing a second arch of the
  # same version from a machine holding only that arch's artifact would
  # overwrite the merged feed and strand the first arch's users (arm64
  # guide §9). Neither machine knows or needs to know publish ORDER: if the
  # OBS version dir already carries a feed, ABSORB its targets into the
  # local one (first publisher's releasedAt is kept — the guide's §9 rule),
  # then upload the MERGED feed. Whichever side runs second merges
  # automatically; running first is a no-op merge. Idempotent re-publish
  # converges to the same merged feed from either side.
  # One hard refusal remains: the SAME target present on both sides with
  # DIFFERENT bytes is not ours to auto-arbitrate (two machines built the
  # same arch of the same version and disagree) — that is an operator
  # decision, so the publish fails loud naming both shas.
  local remote_feed
  remote_feed="$(curl -sS --max-time 30 "$OBS_PUBLIC/$V/update.json" 2>/dev/null)" || remote_feed=""
  if [ -n "$remote_feed" ] && printf '%s' "$remote_feed" | python3 -c 'import json,sys; json.load(sys.stdin)' 2>/dev/null; then
    # `|| rc=$?` INSIDE the assignment: under set -e a bare `merged="$(...)"` whose
    # substitution exits non-zero kills the function before the rc branches below
    # run — the refusal paths would be unreachable dead code (found while unit-
    # driving the merge; the test wrapper's own masking hid it at first).
    local merged rc=0
    merged="$(printf '%s' "$remote_feed" | FEED="$feed" python3 -c '
import json, sys
remote = json.load(sys.stdin)
local = json.load(open(__import__("os").environ["FEED"]))
if remote.get("version") != local["version"]:
    sys.exit(3)  # remote feed is a DIFFERENT version — refuse, never absorb
conflicts = sorted(
    t for t in set(remote.get("targets", {})) & set(local["targets"])
    if remote["targets"][t] != local["targets"][t]
)
if conflicts:
    print(",".join(conflicts), file=sys.stderr)
    sys.exit(4)  # same arch, different bytes — operator decision
merged = dict(local)
merged["releasedAt"] = remote.get("releasedAt", local.get("releasedAt"))
# Changelog (2026-10-22): remote wins when local lacks it (the copy was
# authored on the other arch machine); local wins when both carry it
# (same-version text drift is cosmetic — the byte-conflict refusal above
# already guards what matters). Never dropped silently.
if "changelog" not in merged and "changelog" in remote:
    merged["changelog"] = remote["changelog"]
merged["targets"] = {**remote.get("targets", {}), **local["targets"]}
print(json.dumps(merged, indent=2))' 2>/dev/null)" || rc=$?
    if [ "$rc" = 0 ] && [ -n "$merged" ]; then
      printf '%s\n' "$merged" > "$feed"
      echo "publish: merged remote feed (kept first publisher's releasedAt, local targets win per-arch): $(python3 -c 'import json,sys; print(", ".join(sorted(json.load(open(sys.argv[1]))["targets"])))' "$feed")"
    elif [ "$rc" = 4 ]; then
      echo "error: OBS $OBS_BUCKET/$V/ already carries target(s) with DIFFERENT bytes than the local build ($(printf '%s' "$remote_feed" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(", ".join(f"{t}: remote {d[\"targets\"][t][\"sha256\"][:12]}…" for t in sorted(d.get(\"targets\", {}))))' 2>/dev/null)) — same-arch same-version disagreement is an operator decision (inspect both, pick one, re-run)" >&2
      return 1
    elif [ "$rc" = 3 ]; then
      echo "error: OBS $OBS_BUCKET/$V/ carries a feed for a different version — refusing to absorb across versions" >&2
      return 1
    else
      echo "error: dual-arch merge failed unexpectedly (rc=$rc) — refusing to publish rather than risk stranding a target" >&2
      return 1
    fi
  fi
  local feed_ver
  feed_ver="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$feed")" \
    || { echo "error: $feed is not parseable JSON" >&2; return 1; }
  [ "$feed_ver" = "$V" ] || { echo "error: feed version '$feed_ver' != requested $V" >&2; return 1; }
  python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); sys.exit(0 if sys.argv[2] in d.get("targets", {}) else 1)' "$feed" "$TARGET" \
    || { echo "error: feed carries no entry for target $TARGET" >&2; return 1; }

  # Explicit-approval gate (standing rule: OBS upload needs explicit user
  # instruction). --yes, or an interactive terminal where the operator types
  # the exact version number.
  if [ "$YES" != 1 ]; then
    if [ -t 0 ]; then
      echo "publish: will upload to $OBS_BUCKET (public-read) — OWN TARGET ONLY ($TARGET; other platforms' files are never touched):"
      local d
      for d in "$V" latest; do
        echo "  $OBS_BUCKET/$d/$tar_name"
        echo "  $OBS_BUCKET/$d/$tar_name.sha256"
        echo "  $OBS_BUCKET/$d/update.json"
      done
      printf 'Type "%s" to confirm: ' "$V"
      local confirm=""
      read -r confirm || true
      if [ "${confirm:-}" != "$V" ]; then
        echo "publish: confirmation mismatch — aborting (nothing uploaded)" >&2
        return 1
      fi
    else
      echo "publish requires --yes or an interactive terminal (OBS upload needs explicit approval)" >&2
      return 1
    fi
  fi

  # Local three-way pre-check — BEFORE any byte leaves the machine: local
  # sidecar == feed sha == recomputed tarball bytes. A locally inconsistent
  # version must never reach OBS (half-uploaded-state discipline applies to
  # the source side too: a mismatch here means rebuild, not upload-then-fix).
  local h_local h_feed h_bytes
  h_local="$(cut -d' ' -f1 "$sidecar")"
  h_feed="$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print(d["targets"][sys.argv[2]]["sha256"])' "$feed" "$TARGET")"
  h_bytes="$(sha256sum "$tar" | cut -d' ' -f1)"
  [ "$h_local" = "$h_feed" ] && [ "$h_local" = "$h_bytes" ] \
    || { echo "error: local three-way sha mismatch (sidecar '$h_local', feed '$h_feed', recomputed '$h_bytes') — rebuild $V; nothing uploaded" >&2; return 1; }

  # Upload. Every cp's exit code is checked INDIVIDUALLY and counted — a
  # half-uploaded release must NEVER pass silently (real incident: a cp run
  # from a relative path failed entirely, zero successes, zero errors loud).
  # Absolute source paths throughout (same incident class).
  #
  # OWN-TARGET LAW (owner decision 2026-10-20, the alpha.34 arm64 incident):
  # a publisher uploads ONLY its own target's tar + sidecar plus the (merged)
  # feed — NEVER another platform's artifact files. The merged feed carries
  # every arch's entries, so the channel stays coherent; but re-uploading
  # someone else's tar from a machine that does not hold that artifact's
  # bytes (a "helpful" refresh of a file seen as stale) is exactly how the
  # alpha.34 latest/ ended up advertising the NEW x64 sha over the OLD x64
  # bytes: the arm64 publisher merged the feed, was interrupted before
  # uploading the x64 tar it did not own, and left bytes/sha inconsistent.
  # Publish your own build; leave every other file you did not build alone.
  local up_ok=0 up_fail=0 d
  for d in "$V" latest; do
    # -threshold raises the multipart cutoff above the artifact size:
    # hcloud's multipart channel does NOT carry the -acl header on the
    # InitiateMultipartUpload call, so the bucket's Deny-non-public-read
    # policy (2026-10-19) rejects >50MB uploads with 403 while the
    # single-request path passes. 400MB covers every artifact this line
    # ships (largest ~360MB); if artifacts ever exceed it, raise this.
    if hcloud obs cp "$out_dir/$tar_name" "$OBS_BUCKET/$d/$tar_name" -f -acl=public-read -threshold=419430400 >/dev/null 2>&1; then
      up_ok=$((up_ok + 1))
      echo "  uploaded $OBS_BUCKET/$d/$tar_name"
    else
      up_fail=$((up_fail + 1))
      echo "FAIL: upload $OBS_BUCKET/$d/$tar_name (source $out_dir/$tar_name)" >&2
    fi
    if hcloud obs cp "$out_dir/$tar_name.sha256" "$OBS_BUCKET/$d/$tar_name.sha256" -f -acl=public-read >/dev/null 2>&1; then
      up_ok=$((up_ok + 1))
      echo "  uploaded $OBS_BUCKET/$d/$tar_name.sha256"
    else
      up_fail=$((up_fail + 1))
      echo "FAIL: upload $OBS_BUCKET/$d/$tar_name.sha256 (source $out_dir/$tar_name.sha256)" >&2
    fi
    if hcloud obs cp "$out_dir/update.json" "$OBS_BUCKET/$d/update.json" -f -acl=public-read >/dev/null 2>&1; then
      up_ok=$((up_ok + 1))
      echo "  uploaded $OBS_BUCKET/$d/update.json"
    else
      up_fail=$((up_fail + 1))
      echo "FAIL: upload $OBS_BUCKET/$d/update.json (source $out_dir/update.json)" >&2
    fi
  done
  if [ "$up_fail" != 0 ]; then
    echo "publish: $up_fail of $((up_ok + up_fail)) uploads FAILED — aborting BEFORE any feed flip; the channel is only as uniform as its last complete sweep" >&2
    return 1
  fi

  # Public pull-back self-check (never trust the upload tool's own success):
  # for BOTH the version dir and latest — feed version, sidecar, the FULL
  # tarball bytes, HTTP 200 + downloaded size == local size, gzip magic, and
  # a three-way sha MATCH against the pre-checked local hash.
  local local_size
  local_size="$(stat -c '%s' "$tar")"
  for d in "$V" latest; do
    publish_verify_dir "$d" "$tar_name" "$V" "$h_local" "$local_size" || return 1
  done

  # Feed sweep LAST — the feed is the uniform switch (publish discipline).
  # Run from $DIST_REPO: refresh-feeds.sh resolves its feed input
  # (builder/out/$V/update.json) RELATIVE TO THE CWD — without the cd, a
  # publish started anywhere else uploads everything and then dies with a
  # misleading "no feed — build first", leaving every historical dir's feed
  # unswept (the stranded-pins incident class, live-proven 2026-10-18).
  (cd "$DIST_REPO" && bash builder/release/refresh-feeds.sh "$V") \
    || { echo "FAIL: refresh-feeds.sh exited non-zero — feed sweep incomplete; rerun publish (idempotent) after fixing" >&2; return 1; }

  # Cross-target sha coherence gate (the alpha.34 arm64 incident's blind
  # spot): the own-target pull-back above verifies the bytes THIS machine
  # uploaded, but the merged feed advertises OTHER platforms' targets too,
  # and nothing checked those against what actually sits in latest/. The
  # incident: the arm64 publisher merged the new x64 sha into the feed, was
  # interrupted before uploading the x64 tar (a file it did not own), and
  # left latest/ advertising the new sha over the old bytes — every x64
  # user's next update would fail checksum. The gate: for EVERY target the
  # feed carries, the remote sidecar under latest/ must carry the SAME sha
  # as the feed entry. We do not hold those bytes (own-target law) and do
  # not re-download them (size); the sidecar-vs-feed match catches the
  # bytes/sha split exactly, at a cost of one small GET per target.
  local cross_t cross_bad=0
  for cross_t in $(python3 -c 'import json,sys; print(" ".join(sorted(json.load(open(sys.argv[1])).get("targets", {}))))' "$feed" 2>/dev/null); do
    local cross_name cross_feedsha cross_sc cross_code
    cross_name="$(artifact_name "$cross_t")" || { echo "FAIL: cross-target gate: feed carries unknown target '$cross_t'" >&2; cross_bad=1; continue; }
    cross_feedsha="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["targets"][sys.argv[2]]["sha256"])' "$feed" "$cross_t")"
    cross_code="$(curl -sS --max-time 30 -o /tmp/aishell-cross-sc -w '%{http_code}' "$OBS_PUBLIC/latest/$cross_name.sha256" 2>/dev/null)" || cross_code=000
    if [ "$cross_code" != 200 ]; then
      echo "FAIL: cross-target gate: latest/$cross_name.sha256 HTTP $cross_code — feed advertises '$cross_t' but the sidecar is missing (half-published state)" >&2
      cross_bad=1; continue
    fi
    cross_sc="$(cut -d' ' -f1 /tmp/aishell-cross-sc)"
    if [ "$cross_sc" != "$cross_feedsha" ]; then
      echo "FAIL: cross-target gate: latest/$cross_name sidecar '$cross_sc' != feed sha '$cross_feedsha' — the channel advertises bytes it does not carry (the alpha.34 arm64 incident class); fix by uploading $cross_t's artifact from the machine that built it" >&2
      cross_bad=1
    fi
  done
  rm -f /tmp/aishell-cross-sc
  [ "$cross_bad" = 0 ] || return 1
  echo "  cross-target gate: every feed target's sha matches its latest/ sidecar"

  # Idempotence note: fixed filenames + OBS overwrite semantics mean a
  # re-run re-cps the same objects and re-sweeps the feeds — no duplicates,
  # no corruption, by construction.
  echo "publish: OK — $OBS_BUCKET/$V/ + latest/ carry $V ($TARGET), all feeds swept"
  status_emit --dist "$V" --target "$TARGET" --phase publish --detail "publish: OK — $OBS_BUCKET/$V/ + latest/ flipped ($TARGET)"
  return 0
}

publish_verify_dir() {
  local d="$1" tar_name="$2" v="$3" want_sha="$4" want_size="$5"
  local base="$OBS_PUBLIC/$d"
  local tmp
  tmp="$(mktemp -d /tmp/aishell-publish-XXXXXX)"
  local code size

  code="$(curl -sS --max-time 30 -o "$tmp/feed.json" -w '%{http_code}' "$base/update.json" 2>/dev/null)" || code=000
  [ "$code" = 200 ] || { echo "FAIL: pull-back $d/update.json HTTP $code (expected 200)" >&2; rm -rf "$tmp"; return 1; }
  local rv
  rv="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$tmp/feed.json")" \
    || { echo "FAIL: pull-back $d/update.json unparseable" >&2; rm -rf "$tmp"; return 1; }
  [ "$rv" = "$v" ] || { echo "FAIL: pull-back $d/update.json advertises '$rv', expected $v" >&2; rm -rf "$tmp"; return 1; }

  code="$(curl -sS --max-time 30 -o "$tmp/sidecar" -w '%{http_code}' "$base/$tar_name.sha256" 2>/dev/null)" || code=000
  [ "$code" = 200 ] || { echo "FAIL: pull-back $d/$tar_name.sha256 HTTP $code" >&2; rm -rf "$tmp"; return 1; }
  local h_rs
  h_rs="$(cut -d' ' -f1 "$tmp/sidecar")"

  local dl
  dl="$(curl -sS --max-time 600 -o "$tmp/tar" -w '%{http_code} %{size_download}' "$base/$tar_name" 2>/dev/null)" || dl="000 0"
  code="${dl% *}"; size="${dl#* }"
  [ "$code" = 200 ] || { echo "FAIL: pull-back $d/$tar_name HTTP $code (expected 200)" >&2; rm -rf "$tmp"; return 1; }
  [ "$size" = "$want_size" ] || { echo "FAIL: pull-back $d/$tar_name downloaded $size bytes, local artifact is $want_size" >&2; rm -rf "$tmp"; return 1; }

  local h_rt magic magic_want
  h_rt="$(sha256sum "$tmp/tar" | cut -d' ' -f1)"
  magic="$(od -An -tx1 -N2 "$tmp/tar" | tr -d ' \n')"
  # Magic by artifact kind: Linux tarballs are gzip (1f8b); Windows NSIS .exe
  # and macOS .dmg are PE/Mach-O… actually dmg is UDIF (28 62 00 00 = "xdr"),
  # but the dmg is validated by its own hdiutil attach elsewhere — here the
  # publish pull-back only runs for tar.gz and .exe. NSIS .exe is a PE (MZ =
  # 4d5a); gzip magic against an exe must FAIL (it did, silently, before this
  # branch — the win-x64 publish path was exit-1 until T6).
  case "$tar_name" in
    *.tar.gz) magic_want="1f8b" ;;
    *.exe)    magic_want="4d5a" ;;
    *)        magic_want="$magic" ;;  # unknown kind — accept (the sha gate is authoritative)
  esac
  [ "$magic" = "$magic_want" ] || { echo "FAIL: pull-back $d/$tar_name magic $magic, expected $magic_want" >&2; rm -rf "$tmp"; return 1; }
  if [ "$h_rt" = "$want_sha" ] && [ "$h_rs" = "$want_sha" ]; then
    echo "  pull-back $d: three-way sha MATCH ($want_sha), size $size, magic $magic_want OK"
  else
    echo "FAIL: pull-back $d: sha mismatch — local/feed '$want_sha', remote sidecar '$h_rs', remote tarball '$h_rt'" >&2
    rm -rf "$tmp"; return 1
  fi
  rm -rf "$tmp"
  return 0
}

# ---------- all ----------
cmd_all() {
  semver_shaped "$V" || { echo "error: version '$V' is not semver-shaped" >&2; return 1; }
  # Test-build lane (2026-10-30): 'all' ends in publish — a -test version
  # cannot ride it (publish refuses -test versions by design). Run
  # 'build <V> --target <T>' + 'battery' for a test build instead.
  if test_version "$V"; then
    echo "error: 'all' is the release lane (check → build → battery → publish) and '$V' is a -test version — test builds never publish. Use: bash builder/release/release.sh build $V --target $TARGET && bash builder/release/release.sh battery <unpacked-dir>" >&2
    return 1
  fi
  local steps=4
  [ "$SKIP_BATTERY" = 1 ] && steps=3
  echo "== release all: version $V, target $TARGET, $steps steps =="

  local build_args=(build "$V" --target "$TARGET")
  [ "$FORCE" = 1 ] && build_args+=(--force)
  [ "$FAST" = 1 ] && build_args+=(--fast)
  [ "$TAGOPT" = 1 ] && build_args+=(--tag)
  local publish_args=(publish "$V" --target "$TARGET")
  [ "$YES" = 1 ] && publish_args+=(--yes)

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
  echo "[$steps/$steps] publish"
  if bash "$SCRIPT_PATH" "${publish_args[@]}"; then
    echo "[$steps/$steps] publish: OK"
  else
    echo "STOPPED AT publish (step $steps/$steps)" >&2; return 1
  fi

  echo
  echo "== release all: DONE — $V published ($TARGET) =="
  return 0
}

# ---------- dispatch ----------
# The subcommand's own exit status is the script's exit status (an explicit
# `exit $?` — a bare `exit 0` here would swallow every FAIL above).
case "$CMD" in
  check)   cmd_check ;;
  build)   cmd_build ;;
  battery) cmd_battery ;;
  publish) cmd_publish ;;
  all)     cmd_all ;;
esac
exit $?
