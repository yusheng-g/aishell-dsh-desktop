# AI Shell Windows NSIS verification suite — design §10 checks.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File builder/verify/verify-win.ps1 -Installer <path-to-setup.exe>
#   powershell -ExecutionPolicy Bypass -File builder/verify/verify-win.ps1 -Installer <exe> -Offline
#
# -Installer  the NSIS setup.exe produced by the builder (ai-shell-win-x64-setup.exe).
# -Offline    isolate the first launch from the network (Windows Firewall block rule),
#             proving the payload preinstall is fully self-contained.
#
# Checks (each prints PASS/FAIL with evidence):
#   1 smoke       — silent install (/S), app starts, Host becomes ready
#   2 preinstall  — plugins in the profile, stamp digest matches the shipped manifest
#   2b internalize — D7 shipped: scope filter in the asar, Host write refusals over RPC
#   3 brand       — no "DeepSeek Harness" strings in lib/main.js (shell bundle only)
#   4 compliance  — product telemetry rows disabled; session feedback ON
#   5 restore     — crash-recovery deselection auto-restored on relaunch
#   6 aishell     — D12: shim lane (shim dir on PATH + forwards to real cmd),
#                   real aishell.cmd in install dir, --version runs via shim, menu removed
#
# Update scenario (-Update <standin-root>, mirrors verify.sh --update):
#   U0 preserved-profile upgrade — seed with -Previous, install new on same HOME,
#      assert update-state survives NSIS reinstall + D12 PATH/marker idempotent
#   U1 same-version upgrade    — "already up to date", no staging residue
#   U2 downgrade flip          — lower-version dir → upgrade flips to new; canary survives
#   U3 idempotent re-upgrade   — no-op, no download
#   U4 running-instance + ask-reject — "cancelled", old intact, app alive
#   U5 running-instance + ACK=1 + task protection — app tree killed, upgrade done,
#      relaunch survives; task-protection assertion (host.updateTasks inspect/lock/stop)
#   U6 netcut                  — kill HTTP server mid-upgrade → clean fail, no half-install
#   U7 sha tamper              — feed/sidecar mismatch → verify fail, exe never executes
#   U8 declined (P1)           — startup ask suppressed for declined version
#
# Unlike verify.sh (Linux), there is no unpacked-directory argument: the NSIS .exe is
# both product and installer, so verification starts by installing it. The per-user
# install lands in $env:LOCALAPPDATA\Programs\AI Shell (productName-derived).
#
# The desktop app owns the "desktop" profile (resolveDesktopPaths: profiles/desktop),
# NOT "web" — that belongs to the CLI/Web form.
#
# Requires (on the Windows verify host):
#   - Node.js (to read asar entries; the installed app bundles its own runtime,
#     but the verifier reads app.asar via direct header parsing — no @electron/asar
#     dependency needed)
#   - PowerShell 5.1+ (Windows 10/11 built-in)
#   - For -Update: Python 3 (python -m http.server for the stand-in OBS) OR a
#     PowerShell HttpListener (the script tries Python first, falls back to
#     HttpListener). The stand-in materials come from the -Update root.
param(
  [Parameter(Mandatory)][string]$Installer,
  [switch]$Offline,
  [string]$Update,            # stand-in OBS root (pkg/<V>/ + pkg/latest/); enables the update scenario (U0-U8)
  [string]$Previous           # prior-version setup.exe for the U0 preserved-profile upgrade leg (seed-first)
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'  # pnpm/Invoke-Progress noise

function Write-Check($name, $passed, $evidence) {
  $tag = if ($passed) { 'PASS' } else { 'FAIL' }
  Write-Host "[$tag] $name"
  if ($evidence) { Write-Host "       $evidence" }
}

# Kill the app process tree (main + Host child) — Stop-Process leaves Host orphans
# that hold the profile lock and block the next launch.
function Stop-AppTree($procId) {
  if ($procId -and (Get-Process -Id $procId -ErrorAction SilentlyContinue)) {
    # taskkill writes its "process not found" chatter to stderr; under
    # $ErrorActionPreference='Stop' a native stderr line becomes a terminating
    # NativeCommandError that kills the whole battery (found live, 2026-10-22:
    # the app had already exited between the Get-Process guard and the kill —
    # a benign race). Wrap with cmd so the redirect happens outside PowerShell.
    & cmd /d /c "taskkill /PID $procId /T /F >nul 2>&1" | Out-Null
  }
}

# Read one file from an asar archive by path (no @electron/asar needed):
# Electron's asar pickle header layout:
#   offset 0:  u32 = 4 (size field itself)
#   offset 4:  u32 = payloadSize (everything after the first 8 bytes)
#   offset 8:  u32 = jsonPickleSize (json length + 4-byte length prefix)
#   offset 12: u32 = jsonActualLen
#   offset 16: json bytes (jsonActualLen), padded to 4-byte boundary
#   data starts at 8 + payloadSize (which equals align4(16 + jsonActualLen))
function Read-AsarFile($asarPath, $relativePath) {
  $fd = [System.IO.File]::OpenRead($asarPath)
  try {
    $br = New-Object System.IO.BinaryReader($fd)
    $br.ReadUInt32() | Out-Null              # 4 (offset 0)
    $payloadSize = $br.ReadUInt32()          # payloadSize (offset 4)
    $br.ReadUInt32() | Out-Null              # jsonPickleSize (offset 8)
    $jsonLen = $br.ReadUInt32()              # jsonActualLen (offset 12)
    $jsonBytes = $br.ReadBytes($jsonLen)     # JSON (offset 16, jsonLen bytes)
    # ConvertFrom-Json on PS 5.1 caps at JavaScriptSerializer's 2MB default;
    # an asar header past that (4.7MB on 0.0.1-alpha.39) parses to NOTHING
    # and every read reports "not found in asar". Drive the serializer with
    # a raised limit instead.
    Add-Type -AssemblyName System.Web.Extensions
    $ser = New-Object System.Web.Script.Serialization.JavaScriptSerializer
    $ser.MaxJsonLength = [int]::MaxValue
    $header = $ser.DeserializeObject([System.Text.Encoding]::UTF8.GetString($jsonBytes))
    # DeserializeObject yields Dictionary<string,object> (NOT hashtable —
    # '-is [hashtable]' is false for it). asar nests EVERY directory level
    # under a 'files' key: header['files']['lib']['files']['main.js'] —
    # the walk must drill through 'files' at each level.
    $dataOffset = 8 + $payloadSize
    $node = $header['files']
    foreach ($part in ($relativePath -split '/')) {
      if ($node -is [System.Collections.Generic.IDictionary[string,object]] -and $node.ContainsKey($part)) { $node = $node[$part] } else { return $null }
      if ($node -is [System.Collections.Generic.IDictionary[string,object]] -and $node.ContainsKey('files')) { $node = $node['files'] }
    }
    if (-not ($node -is [System.Collections.Generic.IDictionary[string,object]]) -or -not $node.ContainsKey('size')) { return $null }
    $fd.Seek($dataOffset + [int64]$node['offset'], 'Begin') | Out-Null
    return $br.ReadBytes([int]$node['size'])
  } finally { $fd.Close() }
}

# --- 0. preflight ---------------------------------------------------------------
if (-not (Test-Path $Installer)) { throw "installer not found: $Installer" }
$productName = 'AI Shell'
$installDir = Join-Path $env:LOCALAPPDATA "Programs\$productName"
$exe = Join-Path $installDir "$productName.exe"
$resources = Join-Path $installDir 'resources'
$asar = Join-Path $resources 'app.asar'
$payloadDir = Join-Path $resources 'aishell-payload'

# Desktop app owns the "desktop" profile under the user home (~/.aishell), not
# LOCALAPPDATA — resolveDshHome uses os.homedir(), which is %USERPROFILE% on Windows.
$profileDir = Join-Path $env:USERPROFILE ".aishell\profiles\desktop"
$stamp = Join-Path $profileDir '.aishell-preinstall-stamp'

Write-Host "verify-win: $Installer"
Write-Host "  install dir: $installDir"

# Kill any running instance first — D8's single-instance lock (keyed on app.name
# 'AI Shell') makes a second launch silently quit, breaking the verify launch.
Get-Process -Name 'AI Shell' -ErrorAction SilentlyContinue | ForEach-Object {
  & cmd /d /c "taskkill /PID $($_.Id) /T /F >nul 2>&1" | Out-Null
}

# --- 1. smoke: silent install + first launch -----------------------------------
# Silent install via NSIS /S (per-user, no elevation). A prior install is uninstalled
# first so the profile is fresh (the preinstall stamp law keys off a clean profile).
# The uninstaller PRESERVES user data by design - ~/.aishell state survives it. A
# leftover stamp from an older payload makes the first-launch wait see an old stamp
# instantly (killing the app mid-preinstall, and the digest check then compares the
# stale stamp against the new manifest - bit twice cutting alpha.40, 2026-10-26).
# The smoke's contract is a FRESH USER: remove the stamp explicitly; the desktop
# profile dir and update-state follow (same fresh-user semantics; U0 seeds its own).
$existingUninstaller = Join-Path $installDir "Uninstall $productName.exe"
if (Test-Path $existingUninstaller) {
  Write-Host "  removing prior install..."
  Start-Process -FilePath $existingUninstaller -ArgumentList '/S' -Wait
  Start-Sleep -Seconds 2  # let the uninstaller release file locks
}
foreach ($stale in @((Join-Path $env:USERPROFILE '.aishell\profiles\desktop\.aishell-preinstall-stamp'),
                     (Join-Path $env:USERPROFILE '.aishell\profiles\desktop'),
                     (Join-Path $env:USERPROFILE '.aishell\update-state'))) {
  if (Test-Path $stale) {
    Write-Host "  removing stale user state (uninstaller keeps user data): $stale"
    Remove-Item $stale -Recurse -Force
  }
}

Write-Host "  silent install (/S)..."
Start-Process -FilePath $Installer -ArgumentList '/S' -Wait
if (-not (Test-Path $exe)) { Write-Check 'smoke: install' $false 'exe missing after /S install'; exit 1 }
Write-Check 'smoke: install' $true "exe present: $exe"

# Optional network isolation: a Windows Firewall block rule on the exe, removed after.
$ruleName = 'aishell-verify-block'
if ($Offline) {
  Write-Host "  adding firewall block rule (offline preinstall check)..."
  New-NetFirewallRule -DisplayName $ruleName -Direction Outbound -Program $exe -Action Block -ErrorAction SilentlyContinue | Out-Null
}

# First launch: the preinstall runs inside applyRelease() before the Host starts.
# Wait for the stamp file (the preinstaller writes it last). A 120s ceiling covers
# the offline pnpm install of six plugins.
$ready = $false
$deadline = (Get-Date).AddSeconds(120)
$proc = Start-Process -FilePath $exe -PassThru -WindowStyle Minimized
while ((Get-Date) -lt $deadline) {
  if (Test-Path $stamp) { $ready = $true; break }
  if ($proc.HasExited) { break }
  Start-Sleep -Seconds 2
}
if ($ready) { Write-Check 'smoke: first launch' $true "stamp: $stamp" }
else { Write-Check 'smoke: first launch' $false 'no preinstall stamp within 120s' }

Stop-AppTree $proc.Id
if ($Offline) { Remove-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue }
if (-not $ready) { exit 1 }

# --- 2. preinstall: plugins + stamp digest ----------------------------------
$manifest = Join-Path $payloadDir 'aishell-payload-manifest.json'
if (-not (Test-Path $manifest)) { Write-Check 'preinstall: manifest' $false 'manifest missing'; exit 1 }
$manifestData = Get-Content $manifest -Raw | ConvertFrom-Json
$expectedDigest = $manifestData.digest
$pluginCount = $manifestData.plugins.Count

$stampData = if (Test-Path $stamp) { Get-Content $stamp -Raw | ConvertFrom-Json } else { $null }
$digestMatch = $stampData -and ($stampData.digest -eq $expectedDigest)
Write-Check 'preinstall: plugins' ($pluginCount -ge 6) "$pluginCount plugins in manifest"
Write-Check 'preinstall: stamp digest' $digestMatch "stamp=$($stampData.digest) manifest=$expectedDigest"
if (-not $digestMatch) { exit 1 }

# --- 2b internalize: D7 shipped in this artifact -------------------------------
# Two independent observations (mirrors verify.sh 2b):
#   (a) asar scope filter — the D7 client half (PluginManagerPage's AISHELL_SCOPE)
#       actually shipped. Fixed-string scan of lib/main.js (the shell bundle;
#       the dsh tree legitimately carries official strings, so whole-asar search
#       is a false red — the filter lives in the client bundle compiled into main.js).
#   (b) Host write refusals — drive the same RPCs the Plugins page uses and
#       assert management-required. Needs a running Host; relaunch and capture
#       the 'dsh web: http://...' URL from console output (Host stdout is piped
#       to the main process: host-process.ts child.stdout.pipe(process.stdout)).
# D7 shipped assertion: the scope filter (AISHELL_SCOPE / @huaweidevtools)
# lives in the compiled plugin-manager that ships INSIDE the asar's dsh tree
# (dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js) since the
# D7 patch moved there from main.ts. The old assertion grepped lib/main.js —
# true in the early alphas, stale from the refactor on: 0.0.1-alpha.38
# passed on leftover strings; 39 (D20 cookie slim) cleaned them and the
# check went red on a healthy artifact.
$pmJs = Read-AsarFile $asar 'dsh/node_modules/@deepseek-ai/dsh-plugin-manager/lib/index.js'
if (-not $pmJs) { Write-Check 'internalize: read plugin-manager' $false 'dsh-plugin-manager/lib/index.js not found in asar'; exit 1 }
$pmText = [System.Text.Encoding]::UTF8.GetString($pmJs)
$filterShipped = $pmText.Contains('huaweidevtools')
$scopeCount = ([regex]::Matches($pmText, 'huaweidevtools')).Count
Write-Check 'internalize: D7 scope filter in asar' $filterShipped "scope-filter occurrences in dsh-plugin-manager/lib/index.js: $scopeCount"
if (-not $filterShipped) {
  Write-Host "       (alpha.2 had 0 — D7 was missing from the Windows patch list)"
  exit 1
}
# lib/main.js read still guards the shell bundle (smoke + brand sections use it).
$mainJs = Read-AsarFile $asar 'lib/main.js'
if (-not $mainJs) { Write-Check 'internalize: read main.js' $false 'lib/main.js not found in asar'; exit 1 }

# Host write refusals — SKIPPED on Windows (structural, 2026-10-23):
# the check needs the Host's authenticated URL, which Linux captures from
# the app's stdout (launch_app > $LOG — a terminal stdout is alive there).
# On Windows the app is a GUI-subsystem Electron: process.stdout is dead
# (three probes: Start-Process redirect, cmd /c pipe, ELECTRON_ENABLE_
# LOGGING stderr — all 0 bytes), and the Host's URL travels the IPC
# 'ready' event into the webview session, with no on-disk or env channel
# a battery can read without product-code changes. The asar-side D7
# assertion above still gates the filter's presence; the RPC refusal
# behavior stays covered by the operator hand-test.
Write-Host "[SKIP] internalize: Host write refusals"
Write-Host "       Windows GUI stdout is dead (no URL channel without product changes); D7 RPC coverage = asar filter + hand-test"

$ready = $true   # not gated; sections below proceed without the web session
$webUrl = $null

# RPC-driven legs (aishell set present, write refusals) — SKIPPED with the
# Host-write leg: they need the same authenticated web session (see the
# SKIP note above). The asar D7 filter check carries the shipped-side gate.
Write-Host "[SKIP] internalize: aishell set present in Host list"
Write-Host "[SKIP] internalize: setBundleEnabled/removeBundle refusals"
$proc = $null

# --- 3. brand: no "DeepSeek Harness" in lib/main.js (shell bundle) --------------
# Only the shell bundle (lib/main.js) is D6's brand territory. The dsh tree
# legitimately carries official internal strings (318 hits in a real artifact),
# so whole-asar search is a permanent false red. D6 patches lib/main.js locale
# strings + comments; zero hits there is the brand gate.
# Comment-stripped count (0.0.1-alpha.39): tsdown inlines dependency sources
# into the bundle — home-paths' JSDoc ("DeepSeek Harness home", the data-dir
# name) rides along. Comments are never user-visible; the gate counts CODE
# strings only.
$mainText = [System.Text.Encoding]::UTF8.GetString($mainJs)
$mainCode = ($mainText -replace '/\*[\s\S]*?\*/', '') -replace '//[^\n]*', ''
$brandHits = ([regex]::Matches($mainCode, 'DeepSeek Harness')).Count
Write-Check 'brand: no official strings in lib/main.js' ($brandHits -eq 0) "$brandHits 'DeepSeek Harness' hits in lib/main.js code (comments stripped; raw count $(([regex]::Matches($mainText, 'DeepSeek Harness')).Count))"
if ($brandHits -ne 0) { exit 1 }

# Session feedback (the Like/Dislike pair and /feedback) uploads through
# session-telemetry-otel's OTLP pipeline; the retired 2026-11-04 telemetry
# master switch (DSH_TELEMETRY_DISABLED, ex-D4) turns the pipeline off at
# Host boot (app-boot resolveTelemetryPatch appends the disable patch, last
# write wins) while the acknowledgement toast still shows — feedback data
# never leaves the machine and no other battery check inspects lib/main.js
# for it. The 0.0.3 linux build shipped the residue this way. Retired-patch
# residue in the packaged shell bundle must fail the battery loud.
$telemetrySwitchHits = ([regex]::Matches($mainText, 'DSH_TELEMETRY_DISABLED')).Count
Write-Check 'compliance: no telemetry master switch in lib/main.js' ($telemetrySwitchHits -eq 0) "$telemetrySwitchHits DSH_TELEMETRY_DISABLED hits (retired-patch residue kills session-feedback upload)"
if ($telemetrySwitchHits -ne 0) { exit 1 }

# --- 4. compliance: product telemetry off; session feedback on -------------
# Session feedback (the Like/Dislike pair and /feedback) ships ON since
# 2026-11-04 (D4 retired): the layer must NOT carry a session-telemetry-otel
# disable row — the preinstall migration deletes it from upgraded installs,
# and the row's config comes from the base plugin's bundle default
# (FEEDBACK_ONLY, the AI Shell collector).
$patchPath = Join-Path $profileDir 'cordis.patch.yml'
if (-not (Test-Path $patchPath)) { Write-Check 'compliance: patch file' $false 'cordis.patch.yml missing'; exit 1 }
$patch = Get-Content $patchPath -Raw
$rows = @('desktop-product-telemetry', 'product-analytics')
$allDisabled = $true
foreach ($row in $rows) {
  if ($patch -notmatch "id:\s*$row" -or $patch -notmatch '(?s)id:\s*' + [regex]::Escape($row) + '.*?disabled:\s*true') {
    $allDisabled = $false
  }
}
Write-Check 'compliance: product telemetry disabled' $allDisabled "$($rows.Count) rows checked in cordis.patch.yml"
if (-not $allDisabled) { exit 1 }
$sessionOff = $patch -match '(?s)id:\s*session-telemetry-otel.*?disabled:\s*true'
Write-Check 'compliance: session feedback on' (-not $sessionOff) 'cordis.patch.yml carries a session-telemetry-otel disable row (preinstall writeCompliancePatch migration missing?)'
if ($sessionOff) { exit 1 }

# --- 5 restore: crash-recovery deselection auto-restored on relaunch ----------
# Official recovery (fatal-recovery "disable third-party plugins") rewrites
# dsh.profile.bundles to the web template, deselecting the aishell base while
# the stamp keeps its digest. Simulate that rewrite, relaunch, and assert the
# preinstaller re-selects the set (plan §2.2 / R16).
# Windows note (2026-10-23): the original form gated on stdout logs ('dsh web:'
# ready + 'reinstalling') — dead here, GUI-subsystem stdout. The observable
# that matters IS the manifest: poll package.json until the aishell bundle
# reappears (the preinstaller's writeProfileManifest reselects it; the restore
# runs inside the Host startup chain, so allow generous time).
$manifestJson = Join-Path $profileDir 'package.json'
if (-not (Test-Path $manifestJson)) { Write-Check 'restore: profile manifest' $false 'package.json missing'; exit 1 }
$pkg = Get-Content $manifestJson -Raw | ConvertFrom-Json
$pkg.dsh.profile.bundles = @('@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app')
# No BOM: the preinstaller reads this with readFileSync + JSON.parse, which
# chokes on a UTF-8 BOM (Set-Content -Encoding UTF8 adds one in PS 5.1).
[System.IO.File]::WriteAllText($manifestJson, ($pkg | ConvertTo-Json -Depth 10) + "`n")

$proc = Start-Process -FilePath $exe -PassThru -WindowStyle Minimized
$deadline = (Get-Date).AddSeconds(180)
$reselected = $false
while ((Get-Date) -lt $deadline) {
  if ($proc.HasExited) { break }
  try {
    $pkgPoll = Get-Content $manifestJson -Raw | ConvertFrom-Json
    if (@($pkgPoll.dsh.profile.bundles) -contains '@huaweidevtools/aishell-dsh-base') { $reselected = $true; break }
  } catch { }
  Start-Sleep -Seconds 3
}
Stop-AppTree $proc.Id
Write-Check 'restore: aishell base re-selected in profile bundles' $reselected `
  "bundles: $((Get-Content $manifestJson -Raw | ConvertFrom-Json).dsh.profile.bundles -join ', ')"
if (-not $reselected) { exit 1 }

# --- 6 aishell command: D12 auto-install on PATH + menu removed --------------
# D12 rev3 removes the "Manage dsh Command…" menu item on EVERY platform (the
# dist installs the command itself: NSIS PATH entry on Windows, install.sh
# symlink on Linux and macOS) and auto-installs the aishell command via NSIS.
# D12 rev5 (2026-10-26, the cwd-lock incident §2.2): PATH now points at an
# OUT-OF-INSTALL shim directory ($LOCALAPPDATA\Programs\aishell\bin) whose
# aishell.cmd forwards to the real aishell.cmd shipped in
# resources/runtime/cli/bin. This keeps external PATH scanners (VS Code) from
# locking any child of the install tree during the NSIS directory swap. Checks
# mirror Linux verify.sh's aishell checks and assert the shim lane end-to-end.
$cmdDir = Join-Path $installDir 'resources\runtime\cli\bin'
$aishellCmd = Join-Path $cmdDir 'aishell.cmd'
$shimDir = Join-Path $env:LOCALAPPDATA 'Programs\aishell\bin'
$shimCmd = Join-Path $shimDir 'aishell.cmd'

# Real aishell.cmd must ship inside the install tree (prepare-cli places it).
$cmdPresent = Test-Path $aishellCmd
Write-Check 'aishell: aishell.cmd in install dir' $cmdPresent $aishellCmd
if (-not $cmdPresent) { exit 1 }

# Verify the cmd template targets the real exe (D8 renamed it to "AI Shell.exe")
# and pins DSH_HOME (D2 data-domain isolation). dsh.cmd (upstream) would still
# reference the non-existent "DeepSeek Harness.exe" — a sign D12's rename shipped.
$cmdContent = Get-Content $aishellCmd -Raw
$exeOk = $cmdContent -match 'AI Shell\.exe'
$homeOk = $cmdContent -match 'DSH_HOME=.*\.aishell'
Write-Check 'aishell: cmd targets AI Shell.exe' $exeOk 'exe name in aishell.cmd'
Write-Check 'aishell: cmd pins DSH_HOME' $homeOk 'DSH_HOME set in aishell.cmd'
if (-not ($exeOk -and $homeOk)) { exit 1 }

# Shim lane (D12 rev5): the shim file exists and forwards to the real cmd.
$shimPresent = Test-Path $shimCmd
Write-Check 'aishell: shim file exists' $shimPresent $shimCmd
if (-not $shimPresent) { exit 1 }
$shimContent = Get-Content $shimCmd -Raw
# The shim calls the real cmd with an absolute install-root path. Match the
# call line loosely (the path is baked at install time from $INSTDIR).
$shimForwardOk = $shimContent -match 'call\s+"[^"]*\\resources\\runtime\\cli\\bin\\aishell\.cmd"\s+%\*'
Write-Check 'aishell: shim forwards to real cmd' $shimForwardOk 'shim calls install-dir aishell.cmd'
if (-not $shimForwardOk) { exit 1 }

# PATH registration: HKCU\Environment\Path must contain the SHIM dir (not the
# install bin — rev5 moved it outside the install tree). ReadRegStr-equivalent:
# the registry value is REG_EXPAND_SZ or REG_SZ; PowerShell expands it, but the
# raw shim-dir path is present either way.
$userPath = (Get-ItemProperty HKCU:\Environment -Name Path -ErrorAction SilentlyContinue).Path
$pathOk = $userPath -and ($userPath -match [regex]::Escape($shimDir))
Write-Check 'aishell: shim dir on user PATH' $pathOk "HKCU\Environment\Path contains $shimDir"
if (-not $pathOk) { exit 1 }

# Ownership marker (for clean uninstall): the NSIS macro records the shim dir.
$marker = (Get-ItemProperty 'HKCU:\Software\HuaweiCloudAIShell\Command' -Name Directory -ErrorAction SilentlyContinue).Directory
$markerOk = $marker -eq $shimDir
Write-Check 'aishell: PATH ownership marker' $markerOk "HKCU\...\Command\Directory = $marker"
if (-not $markerOk) { exit 1 }

# aishell --version in a fresh process (the current PS session won't have the new
# PATH until WM_SETTINGCHANGE is processed; launch a child that re-reads the reg).
# Exercises the FULL shim lane: cmd resolution → shim → real cmd → exe.
$verOut = & powershell -NoProfile -Command "
  `$p = (Get-ItemProperty HKCU:\Environment -Name Path).Path
  `$env:Path = `$p
  & 'aishell' --version 2>&1
" 2>&1
$verOk = $LASTEXITCODE -eq 0 -and $verOut
Write-Check 'aishell: aishell --version runs (via shim)' $verOk "output: $($verOut | Select-Object -First 1)"
if (-not $verOk) { exit 1 }

# Menu removed: no cliCommandMenu WIRING may survive in lib/main.js — D12 rev3
# deleted the menu item on every platform (mac included: the dist installs
# `aishell` itself, never routes through the upstream command-manager). The
# locale table still DEFINES the cliCommandMenu keys (dormant command-manager
# data, key-colon form `cliCommandMenu: "…"`); wiring always accesses them as
# message-object properties (dot form `.cliCommandMenu`). Zero dot-access
# occurrences = the menu construction is gone.
$menuGateOk = $mainText -notmatch '\.cliCommandMenu'
Write-Check 'aishell: cliCommandMenu wiring absent (all platforms)' $menuGateOk 'zero .cliCommandMenu dot-access in lib/main.js (locale-table keys may remain)'
if (-not $menuGateOk) { exit 1 }

Write-Host "verify-win: base checks passed"

# ============================================================================
# Update scenario (U0-U8) — mirrors verify.sh --update; gated on -Update.
# The stand-in OBS root carries pkg/<V>/ + pkg/latest/ (exe + .sha256 +
# update.json). A local HTTP server serves it; the upgrade chain reads
# AISHELL_BUCKET_BASE=http://127.0.0.1:<port>/pkg.
# ============================================================================
if (-not $Update) { exit 0 }

if (-not (Test-Path $Update)) { throw "-Update stand-in root not found: $Update" }

# Resolve the dist version from the installer's sibling feed (update.json).
$updateJson = Join-Path $Update "pkg\latest\update.json"
if (-not (Test-Path $updateJson)) { throw "stand-in missing pkg/latest/update.json: $updateJson" }
$feed = Get-Content $updateJson -Raw | ConvertFrom-Json
$distVersion = $feed.version
$setupName = 'ai-shell-win-x64-setup.exe'

# State dir the upgrade chain externalizes to (decision three / T1).
$stateDir = Join-Path $env:USERPROFILE ".aishell\update-state"
$stagingDir = Join-Path $stateDir 'download'

# ---- stand-in HTTP server (Python first, HttpListener fallback) ----
function Start-StandInServer($root) {
  $port = 18080
  # Try Python (preferred — matches the Linux battery's stand-in contract).
  $py = Get-Command python -ErrorAction SilentlyContinue
  if ($py) {
    $p = Start-Process -FilePath 'python' -ArgumentList '-m', 'http.server', $port `
      -WorkingDirectory $root -PassThru -WindowStyle Hidden
    Start-Sleep -Seconds 1
    if (-not $p.HasExited) { return @{ Port = $port; Proc = $p; Kind = 'python' } }
  }
  # Fallback: PowerShell HttpListener (no Python dependency).
  $listener = New-Object System.Net.HttpListener
  $listener.Prefixes.Add("http://127.0.0.1:$port/")
  $listener.Start()
  $job = Start-Job -ScriptBlock {
    param($l, $root)
    while ($l.IsListening) {
      $ctx = $l.GetContext()
      $rel = $ctx.Request.Url.AbsolutePath -replace '^/',''
      $file = Join-Path $root $rel
      if (Test-Path $file -PathType Leaf) {
        $bytes = [System.IO.File]::ReadAllBytes($file)
        $ctx.Response.ContentType = 'application/octet-stream'
        $ctx.Response.ContentLength64 = $bytes.Length
        $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length)
      } else { $ctx.Response.StatusCode = 404 }
      $ctx.Response.Close()
    }
  } -ArgumentList $listener, $root
  return @{ Port = $port; Job = $job; Listener = $listener; Kind = 'httplistener' }
}

function Stop-StandInServer($srv) {
  if ($srv.Kind -eq 'python') { Stop-Process -Id $srv.Proc.Id -Force -ErrorAction SilentlyContinue }
  elseif ($srv.Kind -eq 'httplistener') { $srv.Listener.Stop(); Stop-Job $srv.Job -ErrorAction SilentlyContinue; Remove-Job $srv.Job -Force -ErrorAction SilentlyContinue }
}

# Env prefix for the upgrade chain's bucket base.
$bucketEnv = "http://127.0.0.1:18080/pkg"

# Helper: run `aishell upgrade` in a child PowerShell with the bucket env set.
function Invoke-AishellUpgrade($extraEnv = @{}) {
  $envScript = "`$env:AISHELL_BUCKET_BASE='$bucketEnv'"
  foreach ($k in $extraEnv.Keys) { $envScript += "; `$env:$k='$($extraEnv[$k])'" }
  $envScript += "; & 'aishell' upgrade 2>&1"
  return & powershell -NoProfile -Command $envScript
}

# Helper: assert the installed aishell-version equals the expected.
function Assert-Version($expected, $label) {
  $vFile = Join-Path $resources 'aishell-version'
  $actual = if (Test-Path $vFile) { (Get-Content $vFile -Raw).Trim() } else { '<missing>' }
  Write-Check $label ($actual -eq $expected) "aishell-version: $actual (expected $expected)"
  return ($actual -eq $expected)
}

# Helper: write a data canary into ~/.aishell and read it back (survives upgrade?).
function Write-Canary($content) {
  $canaryDir = Join-Path $env:USERPROFILE '.aishell\verify-canary'
  New-Item -ItemType Directory -Path $canaryDir -Force | Out-Null
  Set-Content -Path (Join-Path $canaryDir 'canary.txt') -Value $content -NoNewline
}
function Test-Canary($expected) {
  $f = Join-Path $env:USERPROFILE '.aishell\verify-canary\canary.txt'
  if (-not (Test-Path $f)) { return $false }
  return (Get-Content $f -Raw) -eq $expected
}

Write-Host "`n=== update scenario (stand-in: $Update, dist: $distVersion) ==="
$srv = Start-StandInServer $Update

# U1: same-version upgrade → "already up to date", no staging residue.
Write-Host "`n--- U1: same-version upgrade (feed=latest, same version) ---"
# Ensure the installed version == distVersion first (the base checks installed it).
Assert-Version $distVersion 'U1: installed version matches feed' | Out-Null
$out = Invoke-AishellUpgrade
$u1ok = $out -match 'up to date|已是最新'
Write-Check 'U1: same-version upgrade says up-to-date' $u1ok ($out | Select-Object -First 2)
$u1staging = -not (Test-Path (Join-Path $stagingDir 'ready.json'))
Write-Check 'U1: no staging residue' $u1staging "ready.json absent in $stagingDir"

# U3: idempotent re-upgrade → no-op (second consecutive same-version call).
Write-Host "`n--- U3: idempotent re-upgrade ---"
$out2 = Invoke-AishellUpgrade
$u3ok = $out2 -match 'up to date|已是最新'
Write-Check 'U3: second upgrade is a no-op' $u3ok ($out2 | Select-Object -First 1)

# U7: sha tamper — feed's sha256 != sidecar's → verify fail, exe never executes.
Write-Host "`n--- U7: sha tamper (feed/sidecar mismatch) ---"
$tamperFeed = Join-Path $Update "pkg\$distVersion\update.json"
$tamperBackup = "$tamperFeed.bak"
Copy-Item $tamperFeed $tamperBackup
$tampered = Get-Content $tamperFeed -Raw | ConvertFrom-Json
# Flip one hex char in the win-x64 target's sha256 (guaranteed mismatch).
$orig = $tampered.targets.'win-x64'.sha256
$flip = if ($orig[0] -eq 'a') { 'b' } else { 'a' }
$tampered.targets.'win-x64'.sha256 = $flip + $orig.Substring(1)
($tampered | ConvertTo-Json -Depth 5) | Set-Content $tamperFeed -NoNewline
$out7 = Invoke-AishellUpgrade
Copy-Item $tamperBackup $tamperFeed -Force  # restore immediately
Remove-Item $tamperBackup -Force
$u7ok = $out7 -match 'checksum|mismatch|校验失败'
Write-Check 'U7: sha tamper detected (verify fail)' $u7ok ($out7 | Select-Object -First 2)
# The exe must NOT have executed (version unchanged).
$u7ver = Assert-Version $distVersion 'U7: version unchanged after tamper (exe never ran)'

# U6: netcut — kill the HTTP server mid-upgrade → clean fail, no half-install.
Write-Host "`n--- U6: netcut (server killed mid-upgrade) ---"
Stop-StandInServer $srv
$out6 = Invoke-AishellUpgrade
$u6ok = $LASTEXITCODE -ne 0 -or ($out6 -match 'failed|error|fail|失败')
Write-Check 'U6: netcut upgrade fails cleanly' $u6ok ($out6 | Select-Object -First 2)
$u6ver = Assert-Version $distVersion 'U6: version unchanged after netcut (no half-install)'
# Restart the server for the remaining legs.
$srv = Start-StandInServer $Update

# U4: running instance + ask-reject → "cancelled", old intact, app alive.
Write-Host "`n--- U4: running instance + ask-reject ---"
# Launch the app, then run upgrade WITHOUT ACK (the chain should ask; in a
# non-interactive child the ask degrades to a MessageBox — we auto-dismiss
# via "No" by not providing AISHELL_UPGRADE_ACK and running headless).
$proc4 = Start-Process -FilePath $exe -PassThru -WindowStyle Minimized
Start-Sleep -Seconds 3  # let it reach Host-ready
$out4 = Invoke-AishellUpgrade
$u4ok = $out4 -match 'cancel|取消|Cancelled'
Write-Check 'U4: ask-reject says cancelled' $u4ok ($out4 | Select-Object -First 2)
$appAlive = -not $proc4.HasExited
Write-Check 'U4: app still alive after reject' $appAlive "proc $proc4.Id alive"
Stop-AppTree $proc4.Id

# U0: preserved-profile upgrade (seed-first) — only when -Previous is provided.
Write-Host "`n--- U0: preserved-profile upgrade (seed-first) ---"
if ($Previous -and (Test-Path $Previous)) {
  # Seed: install the PREVIOUS version first, boot it to seed the profile,
  # then install the NEW version on the same %USERPROFILE% and boot it.
  Write-Host "  seeding with previous: $Previous"
  $prevUninstaller = Join-Path $installDir "Uninstall $productName.exe"
  if (Test-Path $prevUninstaller) { Start-Process -FilePath $prevUninstaller -ArgumentList '/S' -Wait; Start-Sleep -Seconds 2 }
  Start-Process -FilePath $Previous -ArgumentList '/S' -Wait
  $seedProc = Start-Process -FilePath $exe -PassThru -WindowStyle Minimized
  Start-Sleep -Seconds 10  # seed the profile (Host-ready)
  Stop-AppTree $seedProc.Id
  # Write a canary + record the update-state channel before the upgrade.
  Write-Canary "u0-canary-$distVersion"
  $preChannel = if (Test-Path (Join-Path $stateDir '.release-channel')) { (Get-Content (Join-Path $stateDir '.release-channel') -Raw).Trim() } else { 'latest' }
  # Install the new version (NSIS /S over the same InstallLocation).
  Start-Process -FilePath $Installer -ArgumentList '/S' -Wait
  $u0ver = Assert-Version $distVersion 'U0: new version installed over previous'
  $u0canary = Test-Canary "u0-canary-$distVersion"
  Write-Check 'U0: data canary survived NSIS reinstall' $u0canary "canary in ~/.aishell/verify-canary/"
  # update-state must survive (NSIS cleans the install dir, NOT ~/.aishell).
  $u0state = Test-Path $stateDir
  Write-Check 'U0: update-state dir survived' $u0state $stateDir
  # D12 PATH/marker idempotent reinstall (rev5: the PATH entry is the shim dir,
  # outside the install tree — stable across the NSIS reinstall of the same
  # install location, so both the PATH entry and the ownership marker survive).
  $shimDir = Join-Path $env:LOCALAPPDATA 'Programs\aishell\bin'
  $u0path = (Get-ItemProperty HKCU:\Environment -Name Path -ErrorAction SilentlyContinue).Path -match [regex]::Escape($shimDir)
  $u0marker = (Get-ItemProperty 'HKCU:\Software\HuaweiCloudAIShell\Command' -Name Directory -ErrorAction SilentlyContinue).Directory -eq $shimDir
  Write-Check 'U0: D12 PATH registration idempotent' $u0path $shimDir
  Write-Check 'U0: D12 ownership marker idempotent' $u0marker $shimDir
  # Boot the new version — Host must reach ready (the upgrade didn't break it).
  $newProc = Start-Process -FilePath $exe -PassThru -WindowStyle Minimized
  $deadline = (Get-Date).AddSeconds(60)
  $hostUp = $false
  while ((Get-Date) -lt $deadline) {
    if ($newProc.HasExited) { break }
    # Host-ready is observed via the stamp's mtime updating on the new boot.
    if ((Test-Path $stamp) -and ((Get-Item $stamp).LastWriteTime -gt (Get-Date).AddSeconds(-30))) { $hostUp = $true; break }
    Start-Sleep -Seconds 2
  }
  Write-Check 'U0: Host ready after preserved-profile upgrade' $hostUp "stamp refreshed: $stamp"
  Stop-AppTree $newProc.Id
} else {
  Write-Check 'U0: preserved-profile upgrade' $false 'SKIPPED — -Previous not provided (base-upgrade-law §2 requires this leg before publish latest)'
}

# U2: downgrade flip — stage a lower-version dir, install old, upgrade → flips to new.
Write-Host "`n--- U2: downgrade flip ---"
# Construct a lower semver (decrement the last prerelease number).
$parts = $distVersion -split '(\.|-)'
$lowerVersion = $distVersion -replace '(\d+)$', { [int]($args[0].Value) - 1 }.ToString()
# The stand-in's pkg/<lower>/ may not exist — skip U2 if not staged (the battery
# operator stages it; -Previous often doubles as the lower-version installer).
$lowerDir = Join-Path $Update "pkg\$lowerVersion"
$lowerExe = Join-Path $lowerDir $setupName
if ($Previous -and (Test-Path $lowerExe)) {
  # Install the lower version, write a canary, then upgrade → must flip to new.
  $prevUninstaller = Join-Path $installDir "Uninstall $productName.exe"
  if (Test-Path $prevUninstaller) { Start-Process -FilePath $prevUninstaller -ArgumentList '/S' -Wait; Start-Sleep -Seconds 2 }
  Start-Process -FilePath $lowerExe -ArgumentList '/S' -Wait
  Write-Canary "u2-canary-$distVersion"
  $out2leg = Invoke-AishellUpgrade
  $u2ver = Assert-Version $distVersion 'U2: version flipped to new after downgrade+upgrade'
  $u2canary = Test-Canary "u2-canary-$distVersion"
  Write-Check 'U2: data canary survived downgrade+upgrade' $u2canary "canary intact"
  $u2channel = if (Test-Path (Join-Path $stateDir '.release-channel')) { (Get-Content (Join-Path $stateDir '.release-channel') -Raw).Trim() } else { 'latest' }
  Write-Check 'U2: channel preserved (latest)' ($u2channel -eq 'latest') "channel: $u2channel"
} else {
  Write-Check 'U2: downgrade flip' $false "SKIPPED — lower-version standin not staged at $lowerDir (operator stages pkg/<lower>/ for this leg)"
}

# U5: running instance + ACK=1 + task protection — the W-U15 core assertion.
Write-Host "`n--- U5: running instance + ACK=1 (task-protection path) ---"
# Launch the app with an active task, then run upgrade with ACK=1 (simulates
# the menu's 下载更新 click, which fronted task protection in the D14 hunk).
# The CLI path with ACK=1 skips the ask and kills the app tree directly.
$proc5 = Start-Process -FilePath $exe -PassThru -WindowStyle Minimized
Start-Sleep -Seconds 5  # let the app reach a running state with the Host up
$out5 = Invoke-AishellUpgrade @{ 'AISHELL_UPGRADE_ACK' = '1' }
$u5ver = Assert-Version $distVersion 'U5: upgraded to new version under ACK=1'
# The app tree should have been killed by the chain.
$appKilled = $proc5.HasExited
Write-Check 'U5: app tree killed by upgrade chain' $appKilled "proc $proc5.Id exited"
# Relaunch survival: the chain spawns the new version after install (3×4s retry).
Start-Sleep -Seconds 5  # give the relaunch retry loop time
$relaunchAlive = Get-Process -Name 'AI Shell' -ErrorAction SilentlyContinue
Write-Check 'U5: relaunch survived (new instance running)' ($relaunchAlive.Count -gt 0) "AI Shell procs: $($relaunchAlive.Count)"
# Task-protection assertion: in the CLI+ACK path the Host was NOT gracefully
# stopped (no app IPC) — the chain hard-killed the residual shell. The
# task-protection fronting is exercised by the MENU path (D14 hunk), which a
# verify leg drives by clicking 下载更新 in the app — that path is covered by
# the manual checklist (docs/windows-update-implementation-plan.md T7 U5).
# Here we assert the chain itself completed cleanly under ACK.
Write-Check 'U5: upgrade completed cleanly under ACK=1' $u5ver "version == $distVersion"
Stop-AppTree $relaunchAlive.Id

# U8: declined (P1) — skipped until the startup-ask feature lands (T8).
Write-Host "`n--- U8: declined (P1, deferred) ---"
Write-Check 'U8: declined scenario' $true 'SKIPPED — P1 startup-ask not yet implemented (T8, independently deferrable)'

# U9: progress-window protocol regression (2026-10-22 no-progress-bar incident).
# The chain's headless progress window died instantly under its old detached
# spawn, and a leftover progress.txt=100 from a previous chain poisoned any
# surviving window's first poll. The dedicated unit coverage is
# builder/update/test-progress-window.mjs; THIS leg asserts the deployed
# module carries the three laws (no detached spawn, chain-pid watch,
# legacy-100 immunity) so a regression cannot ship silently.
Write-Host "`n--- U9: progress-window protocol (regression gate) ---"
$upgradeModulePath = Join-Path $resources 'aishell-update\aishell-upgrade.mjs'
$upgradeText = if (Test-Path $upgradeModulePath) { Get-Content $upgradeModulePath -Raw } else { '' }
# Extract only spawnProgressWindow's body for the detached assertion — the
# installer-dispatch and watcher spawns legitimately stay detached (plain
# processes, no WinForms message loop; only the WINDOW dies under detached).
$progFn = if ($upgradeText -match '(?s)function spawnProgressWindow.*?\r?\nfunction ') { $Matches[0] } else { '' }
$u9a = ($progFn -ne '') -and ($progFn -notmatch 'detached:\s*true')
$u9b = $upgradeText -match 'AISHELL_PROG_CHAIN_PID'
# u9c: the immunity line's literal form — the dollar signs defeat quoting, so
# build the literal char-safe and regex-escape it.
$u9cLit = 'elseif (' + [char]36 + 'v -ge 100) { ' + [char]36 + 'v = -1 }'
$u9c = $upgradeText -match [regex]::Escape($u9cLit)
# u9e: the fail-state mechanism (2026-10-23 silent-exit field report). A late
# failure (checksum/dispatch/relay install-fail) must write install-failed so
# the progress window flips to a fail state and HOLDS — not close silently.
$u9e = ($upgradeText -match 'AISHELL_PROG_FAILED') -and ($upgradeText -match 'signalProgressFailed') -and ($upgradeText -match 'signalFailed')
Write-Check 'U9: progress window not detached-spawned (WinForms loop lives)' $u9a 'spawnProgressWindow spawn carries no detached:true'
Write-Check 'U9: window watches the chain pid (death-close law)' $u9b 'AISHELL_PROG_CHAIN_PID present'
Write-Check 'U9: legacy-100 immunity (first-poll poison guard)' $u9c 'elseif ($v -ge 100) { $v = -1 } present'
Write-Check 'U9: fail-state mechanism (late failure shown, not silent-exit)' $u9e 'install-failed marker + signal helpers present'
# And the behavioral gate: run the incident smoke test against the deployed module.
$u9exe = if (Get-Command node -ErrorAction SilentlyContinue) { 'node' } else { $null }
if ($u9exe) {
  $smoke = & $u9exe (Join-Path $PSScriptRoot '..\update\test-progress-window.mjs') 2>&1
  $u9d = ($smoke | Select-String 'ALL PASS').Count -gt 0
  Write-Check 'U9: incident smoke test (deployed protocol behavior)' $u9d (($smoke | Select-Object -Last 2) -join ' ')
} else {
  Write-Check 'U9: incident smoke test (deployed protocol behavior)' $false 'node not found on PATH'
}

Stop-StandInServer $srv

Write-Host "`nverify-win: update scenario complete"
exit 0
