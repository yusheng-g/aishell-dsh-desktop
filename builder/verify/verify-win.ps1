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
#   4 compliance  — profile patch layer carries the three telemetry disables
#   5 restore     — crash-recovery deselection auto-restored on relaunch
#   6 aishell     — D12: aishell.cmd in install dir, PATH registered, --version runs, menu removed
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
param(
  [Parameter(Mandatory)][string]$Installer,
  [switch]$Offline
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
    & taskkill /PID $procId /T /F 2>$null | Out-Null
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
    $header = [System.Text.Encoding]::UTF8.GetString($jsonBytes) | ConvertFrom-Json
    $dataOffset = 8 + $payloadSize
    $node = $header.files
    foreach ($part in ($relativePath -split '/')) {
      if ($node.$part) { $node = $node.$part } else { return $null }
    }
    if (-not $node.size) { return $null }
    $fd.Seek($dataOffset + [int64]$node.offset, 'Begin') | Out-Null
    return $br.ReadBytes($node.size)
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
  & taskkill /PID $_.Id /T /F 2>$null | Out-Null
}

# --- 1. smoke: silent install + first launch -----------------------------------
# Silent install via NSIS /S (per-user, no elevation). A prior install is uninstalled
# first so the profile is fresh (the preinstall stamp law keys off a clean profile).
$existingUninstaller = Join-Path $installDir "Uninstall $productName.exe"
if (Test-Path $existingUninstaller) {
  Write-Host "  removing prior install..."
  Start-Process -FilePath $existingUninstaller -ArgumentList '/S' -Wait
  Start-Sleep -Seconds 2  # let the uninstaller release file locks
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
$mainJs = Read-AsarFile $asar 'lib/main.js'
if (-not $mainJs) { Write-Check 'internalize: read main.js' $false 'lib/main.js not found in asar'; exit 1 }
$mainText = [System.Text.Encoding]::UTF8.GetString($mainJs)
$filterShipped = $mainText.Contains('AISHELL_SCOPE')
$scopeCount = ([regex]::Matches($mainText, 'AISHELL_SCOPE')).Count
Write-Check 'internalize: D7 scope filter in asar' $filterShipped "AISHELL_SCOPE occurrences in lib/main.js: $scopeCount"
if (-not $filterShipped) {
  Write-Host "       (alpha.2 had 0 — D7 was missing from the Windows patch list)"
  exit 1
}

# Host write refusals: relaunch and grab the web URL from console output.
$logFile = Join-Path $env:TEMP "aishell-verify-log-$(Get-Random).txt"
$proc = Start-Process -FilePath $exe -PassThru -WindowStyle Minimized `
  -RedirectStandardOutput $logFile -RedirectStandardError "$logFile.err"
$webUrl = $null
$deadline = (Get-Date).AddSeconds(120)
while ((Get-Date) -lt $deadline) {
  if (Test-Path $logFile) {
    $hit = Select-String -Path $logFile -Pattern 'dsh web: (http://[^\s]+)' -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($hit) { $webUrl = $hit.Matches[0].Groups[1].Value; break }
  }
  if ($proc.HasExited) { break }
  Start-Sleep -Seconds 2
}
if (-not $webUrl) {
  Stop-AppTree $proc.Id
  Write-Check 'internalize: Host write refusals' $false 'no dsh web URL in console output within 120s'
  exit 1
}

# The /api channel authenticates via the launch token's session cookie.
$session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
$null = Invoke-WebRequest -Uri $webUrl -WebSession $session -UseBasicParsing -TimeoutSec 30
$apiBase = ($webUrl -replace '/\?.*$','')

function Invoke-PluginRpc([string]$method, [string]$argsJson) {
  $argsObj = $argsJson | ConvertFrom-Json
  $body = @{ type = 'client-request'; rpcId = "v$((Get-Random))"; method = "pluginManager/$method"; payload = @{ args = $argsObj } } | ConvertTo-Json -Depth 5 -Compress
  try {
    $resp = Invoke-WebRequest -Uri "$apiBase/api/pluginManager/$method" -Method Post -WebSession $session `
      -ContentType 'application/json' -Body $body -UseBasicParsing -TimeoutSec 30
    return ($resp.Content | ConvertFrom-Json)
  } catch { return $null }
}

$bundles = Invoke-PluginRpc 'listBundles' '{}'
$present = @()
if ($bundles -and $bundles.result -and $bundles.result.value) {
  $present = @($bundles.result.value | Where-Object { $_.name -like '@huaweidevtools/*' } | ForEach-Object { $_.name })
}
Write-Check 'internalize: aishell set present in Host list' ($present.Count -ge 6) `
  "$($present.Count) @huaweidevtools packages listed (set installed, hide is meaningful)"

$refusalFailed = $false
foreach ($attempt in @(
    @{ method = 'setBundleEnabled'; args = '{"name":"@huaweidevtools/aishell-dsh-base","enabled":false}' },
    @{ method = 'removeBundle';      args = '{"name":"@huaweidevtools/aishell-dsh-base"}' }
  )) {
  $resp = Invoke-PluginRpc $attempt.method $attempt.args
  $code = if ($resp -and $resp.result -and $resp.result.value -and $resp.result.value.error) { $resp.result.value.error.code }
          elseif ($resp -and $resp.result -and $resp.result.ok) { 'ok' } else { 'transport' }
  Write-Check "internalize: $($attempt.method) on aishell base refused" ($code -eq 'management-required') "refusal code: $code"
  if ($code -ne 'management-required') { $refusalFailed = $true }
}
Stop-AppTree $proc.Id
if ($refusalFailed) { exit 1 }

# --- 3. brand: no "DeepSeek Harness" in lib/main.js (shell bundle) --------------
# Only the shell bundle (lib/main.js) is D6's brand territory. The dsh tree
# legitimately carries official internal strings (318 hits in a real artifact),
# so whole-asar search is a permanent false red. D6 patches lib/main.js locale
# strings + comments; zero hits there is the brand gate.
$brandHits = ([regex]::Matches($mainText, 'DeepSeek Harness')).Count
Write-Check 'brand: no official strings in lib/main.js' ($brandHits -eq 0) "$brandHits 'DeepSeek Harness' hits in lib/main.js"
if ($brandHits -ne 0) { exit 1 }

# --- 4. compliance: three telemetry disables in the profile patch ---------------
$patchPath = Join-Path $profileDir 'cordis.patch.yml'
if (-not (Test-Path $patchPath)) { Write-Check 'compliance: patch file' $false 'cordis.patch.yml missing'; exit 1 }
$patch = Get-Content $patchPath -Raw
$rows = @('session-telemetry-otel', 'desktop-product-telemetry', 'product-analytics')
$allDisabled = $true
foreach ($row in $rows) {
  if ($patch -notmatch "id:\s*$row" -or $patch -notmatch '(?s)id:\s*' + [regex]::Escape($row) + '.*?disabled:\s*true') {
    $allDisabled = $false
  }
}
Write-Check 'compliance: telemetry disabled' $allDisabled "$($rows.Count) rows checked in cordis.patch.yml"
if (-not $allDisabled) { exit 1 }

# --- 5 restore: crash-recovery deselection auto-restored on relaunch ----------
# Official recovery (fatal-recovery "disable third-party plugins") rewrites
# dsh.profile.bundles to the web template, deselecting the aishell base while
# the stamp keeps its digest. Simulate that rewrite, relaunch, and assert the
# preinstaller reinstalls and re-selects the set (plan §2.2 / R16).
$manifestJson = Join-Path $profileDir 'package.json'
if (-not (Test-Path $manifestJson)) { Write-Check 'restore: profile manifest' $false 'package.json missing'; exit 1 }
$pkg = Get-Content $manifestJson -Raw | ConvertFrom-Json
$pkg.dsh.profile.bundles = @('@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app')
# No BOM: the preinstaller reads this with readFileSync + JSON.parse, which
# chokes on a UTF-8 BOM (Set-Content -Encoding UTF8 adds one in PS 5.1).
[System.IO.File]::WriteAllText($manifestJson, ($pkg | ConvertTo-Json -Depth 10) + "`n")

$logFile2 = Join-Path $env:TEMP "aishell-verify-restore-$(Get-Random).txt"
$proc = Start-Process -FilePath $exe -PassThru -WindowStyle Minimized `
  -RedirectStandardOutput $logFile2 -RedirectStandardError "$logFile2.err"
$deadline = (Get-Date).AddSeconds(180)
$hostUp = $false
while ((Get-Date) -lt $deadline) {
  if ((Test-Path $logFile2) -and (Select-String -Path $logFile2 -Pattern 'dsh web: http' -Quiet -ErrorAction SilentlyContinue)) { $hostUp = $true; break }
  if ($proc.HasExited) { break }
  Start-Sleep -Seconds 2
}
$restoredLog = $false
if (Test-Path $logFile2) {
  $restoredLog = Select-String -Path $logFile2 -Pattern 'bundle deselected \(recovery path\?\) — reinstalling' -Quiet -ErrorAction SilentlyContinue
}
Stop-AppTree $proc.Id
Write-Check 'restore: preinstaller detected recovery deselection' $restoredLog "log: $logFile2"

$pkgAfter = Get-Content $manifestJson -Raw | ConvertFrom-Json
$reselected = @($pkgAfter.dsh.profile.bundles) -contains '@huaweidevtools/aishell-dsh-base'
Write-Check 'restore: aishell base re-selected in profile bundles' $reselected "bundles: $($pkgAfter.dsh.profile.bundles -join ', ')"
if (-not ($restoredLog -and $reselected)) { exit 1 }

# --- 6 aishell command: D12 auto-install on PATH + menu removed --------------
# D12 removes the "Manage dsh Command…" menu item from Windows (the cliCommandMenu
# gate narrows to darwin-only) and auto-installs the aishell command via NSIS:
# aishell.cmd ships in resources/runtime/cli/bin/ and the install dir is prepended
# to HKCU\Environment\Path. Checks mirror Linux verify.sh's aishell checks.
$cmdDir = Join-Path $installDir 'resources\runtime\cli\bin'
$aishellCmd = Join-Path $cmdDir 'aishell.cmd'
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

# PATH registration: HKCU\Environment\Path must contain the command dir.
# ReadRegStr-equivalent: the registry value is REG_EXPAND_SZ or REG_SZ; PowerShell
# expands it, but the raw install-dir path is present either way.
$userPath = (Get-ItemProperty HKCU:\Environment -Name Path -ErrorAction SilentlyContinue).Path
$pathOk = $userPath -and ($userPath -match [regex]::Escape($cmdDir))
Write-Check 'aishell: install dir on user PATH' $pathOk "HKCU\Environment\Path contains $cmdDir"
if (-not $pathOk) { exit 1 }

# Ownership marker (for clean uninstall): the NSIS macro records the exact dir.
$marker = (Get-ItemProperty 'HKCU:\Software\HuaweiCloudAIShell\Command' -Name Directory -ErrorAction SilentlyContinue).Directory
$markerOk = $marker -eq $cmdDir
Write-Check 'aishell: PATH ownership marker' $markerOk "HKCU\...\Command\Directory = $marker"
if (-not $markerOk) { exit 1 }

# aishell --version in a fresh process (the current PS session won't have the new
# PATH until WM_SETTINGCHANGE is processed; launch a child that re-reads the reg).
$verOut = & powershell -NoProfile -Command "
  `$p = (Get-ItemProperty HKCU:\Environment -Name Path).Path
  `$env:Path = `$p
  & 'aishell' --version 2>&1
" 2>&1
$verOk = $LASTEXITCODE -eq 0 -and $verOut
Write-Check 'aishell: aishell --version runs' $verOk "output: $($verOut | Select-Object -First 1)"
if (-not $verOk) { exit 1 }

# Menu removed: the cliCommandMenu gate in lib/main.js must NOT match win32.
# D12 narrowed it to darwin-only; a stray 'darwin"||"win32' (or the upstream
# 'darwin"||process.platform==="win32"') would mean D12's hunk didn't ship.
$menuGateOk = $mainText -notmatch 'cliCommandMenu.*win32' -and $mainText -notmatch 'win32.*cliCommandMenu'
# Also confirm the menu label string still exists (it's used on macOS) but the
# win32 gate is gone: search for the gate pattern around cliCommandMenu.
$hasCliCommandMenu = $mainText -match 'cliCommandMenu'
Write-Check 'aishell: cliCommandMenu gate excludes win32' $menuGateOk "cliCommandMenu present (macOS): $hasCliCommandMenu; win32 gate removed: $menuGateOk"
if (-not $menuGateOk) { exit 1 }

Write-Host "verify-win: all checks passed"
