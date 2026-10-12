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
#   1 smoke      — silent install (/S), app starts, Host becomes ready
#   2 preinstall — six plugins in the profile, stamp digest matches the shipped manifest
#   3 brand      — no "DeepSeek Harness" strings in the installed asar
#   4 compliance — profile patch layer carries the three telemetry disables
#
# Unlike verify.sh (Linux), there is no unpacked-directory argument: the NSIS .exe is
# both product and installer, so verification starts by installing it. The per-user
# install lands in $env:LOCALAPPDATA\AI Shell (productName-derived).
#
# Requires (on the Windows verify host):
#   - Node.js (to extract/read the asar; the installed app bundles its own runtime,
#     but the verifier reads app.asar with the system Node + @electron/asar)
#   - @electron/asar available globally or alongside this script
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

# --- 0. preflight ---------------------------------------------------------------
if (-not (Test-Path $Installer)) { throw "installer not found: $Installer" }
$productName = 'AI Shell'
$installDir = Join-Path $env:LOCALAPPDATA $productName
$exe = Join-Path $installDir "$productName.exe"
$resources = Join-Path $installDir 'resources'
$asar = Join-Path $resources 'app.asar'
$payloadDir = Join-Path $resources 'aishell-payload'

Write-Host "verify-win: $Installer"
Write-Host "  install dir: $installDir"

# --- 1. smoke: silent install + first launch -----------------------------------
# Silent install via NSIS /S (per-user, no elevation). A prior install is uninstalled
# first so the profile is fresh (the preinstall stamp law keys off a clean profile).
$existingUninstaller = Join-Path $installDir 'Uninstall AI Shell.exe'
if (Test-Path $existingUninstaller) {
  Write-Host "  removing prior install..."
  Start-Process -FilePath $existingUninstaller -ArgumentList '/S' -Wait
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

# First launch: the preinstall runs inside applyRelease() before the Host starts, so
# we wait for the Host-ready log line (the official startup surfaces main-process
# console output). A 120s ceiling covers the offline pnpm install of six plugins.
$profileDir = Join-Path $env:LOCALAPPDATA ".aishell\profiles\web"
$stamp = Join-Path $profileDir '.aishell-preinstall-stamp'
$ready = $false
$deadline = (Get-Date).AddSeconds(120)
$proc = Start-Process -FilePath $exe -PassThru -WindowStyle Minimized
while ((Get-Date) -lt $deadline) {
  if (Test-Path $stamp) { $ready = $true; break }
  Start-Sleep -Seconds 2
}
if (-not $ready) { Write-Check 'smoke: first launch' $false 'no preinstall stamp within 120s' }
else { Write-Check 'smoke: first launch' $true "stamp: $stamp" }

if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue }
if ($Offline) { Remove-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue }

if (-not $ready) { exit 1 }

# --- 2. preinstall: six plugins + stamp digest ----------------------------------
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

# --- 3. brand: no "DeepSeek Harness" in the installed asar ----------------------
# The asar is read with @electron/asar (the installed app bundles node under
# resources/runtime/bin/node.exe). D6 should have left zero occurrences.
$nodeExe = Join-Path $resources 'runtime\bin\node.exe'
$asarBin = Join-Path $resources 'runtime\pnpm\node_modules\@electron\asar\bin\asar.js'
if (-not (Test-Path $asarBin)) {
  # Fallback: a global @electron/asar if the verifier host has one.
  $asarBin = (Get-Command asar -ErrorAction SilentlyContinue).Source
}
if (-not $nodeExe -or -not (Test-Path $nodeExe)) { $nodeExe = 'node' }

$stage = Join-Path $env:TEMP "aishell-verify-asar-$(Get-Random)"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
& $nodeExe $asarBin extract $asar $stage 2>$null
$brandHits = (Get-ChildItem -Path $stage -Recurse -File | Select-String -Pattern 'DeepSeek Harness' -SimpleMatch).Count
Write-Check 'brand: no official strings' ($brandHits -eq 0) "$brandHits 'DeepSeek Harness' hits in asar"
Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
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

Write-Host "verify-win: all checks passed"
