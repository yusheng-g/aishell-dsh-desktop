#!/usr/bin/env bash
# test-installer-sync.sh — behavior test of the publish flow's installer
# root-sync block against a STUB bucket (no network, no real OBS — the
# standing rule: nothing touches the owner's bucket outside a release).
#
# The stubs replicate the two calls the block makes:
#   curl -sS --max-time N -o FILE -w '%{http_code}' URL
#   hcloud obs cp SRC DST -f -acl=public-read
# Both parse ARGUMENTS BY FLAG (the first draft of this stub read fixed
# positions and the whole suite failed on phantom 404s — the real curl
# call puts -o before the URL and the real hcloud call puts 'cp' at $2).
# Four scenarios: current-skips / stale-uploads / missing-uploads /
# source-missing-fails.
set -uo pipefail

# ---- stub environment ---------------------------------------------------
STUB_DIR="$(mktemp -d /tmp/aishell-instsync-test-XXXXXX)"
ROOT_SERVED="$STUB_DIR/root"           # what the "public URL" serves
REPO_DIR="$STUB_DIR/repo"              # builder/install/ stand-in
HCLOUD_LOG="$STUB_DIR/hcloud.log"
mkdir -p "$ROOT_SERVED" "$REPO_DIR"; : > "$HCLOUD_LOG"

# repo scripts (the authoritative versions)
printf '#!/bin/sh\necho "repo install v2"\n'    > "$REPO_DIR/install.sh"
printf '#!/bin/sh\necho "repo uninstall v2"\n' > "$REPO_DIR/uninstall.sh"

# stub curl: serves $ROOT_SERVED/<basename> when present; flag-parsed.
curl() {
  local out="" url="" a
  while [ $# -gt 0 ]; do
    case "$1" in
      -o)   out="$2"; shift 2 ;;
      -w)   shift 2 ;;
      --max-time) shift 2 ;;
      -sS|-s|-S) shift ;;
      *)    url="$1"; shift ;;
    esac
  done
  local name; name="${url##*/}"
  if [ -f "$ROOT_SERVED/$name" ]; then cp "$ROOT_SERVED/$name" "$out" 2>/dev/null; printf 200
  else printf 404; fi
}

# stub hcloud: records the upload, lands it in ROOT_SERVED, fails when
# the source file is absent. Flag-parsed ($1=obs $2=cp $3=SRC $4=DST).
hcloud() {
  local src="$3" dst="$4"
  if [ -n "$src" ] && [ -f "$src" ]; then
    printf 'cp %s -> %s\n' "$src" "$dst" >> "$HCLOUD_LOG"
    cp "$src" "$ROOT_SERVED/$(basename "$dst")"
    return 0
  fi
  return 1
}

# ---- the block under test (verbatim logic from release.sh) --------------
OBS_PUBLIC="https://stub.invalid/pkg"
OBS_BUCKET="obs://stub/pkg"
SYNC_OUT=""; SYNC_RC=0  # SYNC_OUT accumulates "inst:decision" per script, space-separated
run_sync() {
  local inst inst_bad=0 inst_dir
  inst_dir="$(mktemp -d /tmp/aishell-publish-XXXXXX)"
  for inst in install.sh uninstall.sh; do
    local inst_code
    inst_code="$(curl -sS --max-time 30 -o "$inst_dir/${inst}.rootsync" -w '%{http_code}' "$OBS_PUBLIC/${inst}" 2>/dev/null)" || inst_code=000
    if [ "$inst_code" != 200 ]; then
      SYNC_OUT="$SYNC_OUT $inst:unreachable-uploads"
    elif cmp -s "$inst_dir/${inst}.rootsync" "$REPO_DIR/${inst}"; then
      SYNC_OUT="$SYNC_OUT $inst:current-skips"; continue
    else
      SYNC_OUT="$SYNC_OUT $inst:stale-uploads"
    fi
    if hcloud obs cp "$REPO_DIR/${inst}" "$OBS_BUCKET/${inst}" -f -acl=public-read >/dev/null 2>&1; then :; else
      SYNC_OUT="$SYNC_OUT $inst:UPLOAD-FAIL"; inst_bad=1; continue
    fi
    local inst_code2
    inst_code2="$(curl -sS --max-time 30 -o "$inst_dir/${inst}.rootverify" -w '%{http_code}' "$OBS_PUBLIC/${inst}" 2>/dev/null)" || inst_code2=000
    if [ "$inst_code2" = 200 ] && cmp -s "$inst_dir/${inst}.rootverify" "$REPO_DIR/${inst}"; then
      SYNC_OUT="$SYNC_OUT+verified"
    else
      SYNC_OUT="$SYNC_OUT $inst:VERIFY-FAIL"; inst_bad=1
    fi
  done
  rm -rf "$inst_dir"
  SYNC_RC=$inst_bad
  return $inst_bad
}

PASS=0; FAIL=0
check() { if [ "$2" = "$3" ]; then PASS=$((PASS+1)); echo "PASS: $1"; else FAIL=$((FAIL+1)); echo "FAIL: $1 (got '$2' want '$3')"; fi; }

# Scenario A: both current at root -> skip, zero uploads
cp "$REPO_DIR/install.sh" "$ROOT_SERVED/"; cp "$REPO_DIR/uninstall.sh" "$ROOT_SERVED/"
: > "$HCLOUD_LOG"; SYNC_OUT=""
run_sync; check "A: verdict" "$SYNC_RC" 0
check "A: install decision" "$(printf '%s' "$SYNC_OUT" | grep -o 'install.sh:[a-z-]*' | head -1)" "install.sh:current-skips"
check "A: uninstall decision" "$(printf '%s' "$SYNC_OUT" | grep -o 'uninstall.sh:[a-z-]*')" "uninstall.sh:current-skips"
check "A: zero uploads" "$(wc -l < "$HCLOUD_LOG" | tr -d ' ')" 0

# Scenario B: install stale at root -> upload + public verify
printf '#!/bin/sh\necho "root install v1 OLD"\n' > "$ROOT_SERVED/install.sh"
: > "$HCLOUD_LOG"; SYNC_OUT=""
run_sync; check "B: verdict" "$SYNC_RC" 0
check "B: decision" "$(printf '%s' "$SYNC_OUT" | grep -o 'install.sh:[a-z-]*+verified')" "install.sh:stale-uploads+verified"
check "B: exactly one install upload" "$(grep -c ' -> obs://stub/pkg/install.sh$' "$HCLOUD_LOG")" 1
check "B: root now serves repo version" "$(grep -c 'repo install v2' "$ROOT_SERVED/install.sh")" 1

# Scenario C: root copy missing (404) -> upload + verify
rm -f "$ROOT_SERVED/uninstall.sh"
: > "$HCLOUD_LOG"; SYNC_OUT=""
run_sync; check "C: verdict" "$SYNC_RC" 0
check "C: decision" "$(printf '%s' "$SYNC_OUT" | grep -o 'uninstall.sh:unreachable-uploads+verified')" "uninstall.sh:unreachable-uploads+verified"
check "C: root now serves repo version" "$(grep -c 'repo uninstall v2' "$ROOT_SERVED/uninstall.sh")" 1

# Scenario D: repo source missing -> hcloud fails -> sync fails the publish
rm -f "$REPO_DIR/install.sh"
: > "$HCLOUD_LOG"; SYNC_OUT=""
run_sync; check "D: verdict (nonzero)" "$SYNC_RC" 1
check "D: decision" "$(printf '%s' "$SYNC_OUT" | grep -o 'install.sh:UPLOAD-FAIL')" "install.sh:UPLOAD-FAIL"

echo "== installer-sync test: $PASS passed, $FAIL failed =="
rm -rf "$STUB_DIR" /tmp/aishell-publish-* 2>/dev/null
[ "$FAIL" = 0 ]
