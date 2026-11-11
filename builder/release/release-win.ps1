# release-win.ps1 — the Windows twin of builder/release/release.sh (win-x64 lane)
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File builder\release\release-win.ps1 check
#   powershell -ExecutionPolicy Bypass -File builder\release\release-win.ps1 build <VERSION> [-Tag] [-Force]
#   powershell -ExecutionPolicy Bypass -File builder\release\release-win.ps1 battery <VERSION>
#   powershell -ExecutionPolicy Bypass -File builder\release\release-win.ps1 publish <VERSION> -Yes
#   powershell -ExecutionPolicy Bypass -File builder\release\release-win.ps1 all <VERSION> -Yes
#
# Same discipline as the Linux one-liner (builder/release/RELEASE-WIN-ONE-LINER.md
# is the law): any red step STOPS the line; nothing bypasses a gate; this script
# owns only the win-x64 target (own-target law).
#
# Born 2026-10-22 out of the 0.0.1-alpha.38 win-x64 first-build session: five
# red builds, each a first-run-on-Windows blocker the Linux side never sees.
# Every check below was paid for in build minutes that day.

param(
  [Parameter(Position = 0)][string]$Command = 'check',
  [Parameter(Position = 1)][string]$Version,
  [switch]$Tag,
  [switch]$Force,
  [switch]$Yes,
  [switch]$SkipBattery
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$DistRepo = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $PSCommandPath))  # ...\aishell-dsh-desktop
$PluginsRepo = Join-Path (Split-Path -Parent $DistRepo) 'aishell-dsh-plugins'
$BaseRepo = Join-Path (Split-Path -Parent $DistRepo) 'deepseek-harness'
$KeepWorktree = Join-Path (Split-Path -Parent $DistRepo) 'aishell-base-worktree'
$Downloads = Join-Path $KeepWorktree 'apps\desktop\.desktop-build\downloads'
$PinnedTag = 'dsh-v0.2.2-rc.1'
$ObsBucket = 'obs://aishell/pkg'
$ObsPublic = 'https://aishell.obs.cn-north-4.myhuaweicloud.com/pkg'

$script:CheckFails = 0
function Pass([string]$msg) { Write-Host "PASS: $msg" -ForegroundColor Green }
function Warn([string]$msg) { Write-Host "WARN: $msg" -ForegroundColor Yellow }
function Fail([string]$msg) { Write-Host "FAIL: $msg" -ForegroundColor Red; $script:CheckFails++ }

function Test-Semver([string]$v) { return $v -match '^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$' }

# ---------- check ----------
function Invoke-Check {
  Write-Host "== check: dist repo $DistRepo, target win-x64 =="

  # 1. Required tools on PATH. hcloud is publish-critical; node drives the chain.
  foreach ($tool in @('node', 'pnpm', 'git', 'hcloud')) {
    if (Get-Command $tool -ErrorAction SilentlyContinue) { Pass "1. tool: $tool on PATH" }
    else { Fail "1. tool: $tool NOT on PATH — install it (see builder/BUILD-WIN.md section 4)" }
  }

  # 2. Git-for-Windows tar trap (paid for as red build #1): PATH's first tar is
  #    msys GNU tar, which reads E:\... as the remote-host syntax. The repo's
  #    closure.mjs now forces System32 bsdtar on win32, but any NEW bare 'tar'
  #    call in chain scripts hits the trap — probe it the way the chain does.
  $sysTar = 'C:\Windows\System32\tar.exe'
  if (Test-Path $sysTar) {
    $probe = & $sysTar --version 2>&1 | Select-Object -First 1
    if ("$probe" -match 'bsdtar') { Pass "2. tar: System32 bsdtar present (msys E:-host trap avoided)" }
    else { Warn "2. tar: System32 tar unexpected output: $probe" }
  } else {
    Fail "2. tar: C:\Windows\System32\tar.exe missing — the chain's bsdtar fallback has no target"
  }

  # 3. pnpm JS entry (paid for as red build #3): npm_execpath under pnpm from
  #    the @pnpm/exe package-manager-store points at pnpm.exe; node cannot load
  #    a .exe as ESM. cli.mjs substitutes dist/pnpm.mjs — verify one exists.
  $pnpmCmd = (Get-Command pnpm -ErrorAction SilentlyContinue).Source
  if ($pnpmCmd -and (Test-Path $pnpmCmd)) {
    # pnpm.cmd -> resolve the store layout: look for dist/pnpm.mjs next to pnpm.exe
    $exeCandidates = @()
    $cmdContent = if ($pnpmCmd -like '*.cmd') { Get-Content $pnpmCmd -Raw } else { '' }
    if ($cmdContent -match '"([^"]+pnpm\.exe)"') { $exeCandidates += $Matches[1] }
    $found = $false
    foreach ($exe in $exeCandidates) {
      $mjs = Join-Path (Split-Path -Parent $exe) 'dist\pnpm.mjs'
      if (Test-Path $mjs) { $found = $true; Pass "3. pnpm: JS entry beside the exe ($mjs)"; break }
    }
    if (-not $found) {
      $globalMjs = Join-Path $env:APPDATA 'npm\node_modules\pnpm\bin\pnpm.mjs'
      if (Test-Path $globalMjs) { Pass "3. pnpm: JS entry at npm-global ($globalMjs)" }
      else { Warn "3. pnpm: no pnpm.mjs located — first `pnpm run` may hit ERR_UNKNOWN_FILE_EXTENSION (builder/cli.mjs resolves this; here it is a heads-up)" }
    }
  }

  # 4. Runtime asset cache (paid for as the xlsx/prefetch half-day): the six
  #    content-addressed downloads for prepare:runtime. A warm cache means
  #    zero international network during the chain.
  $lockFile = Join-Path $KeepWorktree 'scripts\primary-runtime\lock.json'
  if (Test-Path $lockFile) {
    $lock = Get-Content $lockFile -Raw -Encoding UTF8 | ConvertFrom-Json
    $t = $lock.targets.'win-x64'
    $need = @($t.nodeSha256, $t.pythonSha256) + @($t.wheels | ForEach-Object { $_.sha256 })
    $missing = @($need | Where-Object { -not (Test-Path (Join-Path $Downloads $_)) })
    if ($missing.Count -eq 0) { Pass "4. runtime cache: all $($need.Count) assets present ($Downloads)" }
    else {
      Warn "4. runtime cache: $($missing.Count) asset(s) missing — first build will pull from international sources; prefetch per builder/BUILD-WIN.md section 4:"
      $missing | ForEach-Object { Write-Host "       $($_.Substring(0,12))..." }
    }
  } else {
    Fail "4. runtime cache: lock.json missing at $lockFile — run dset apply first (bash builder/dset/apply.sh $BaseRepo --keep $KeepWorktree)"
  }

  # 5. xlsx tarball reachability (paid for as red build #2): cdn.sheetjs.com is
  #    NOT mirrored by npmmirror (npm tops out at 0.18.5); a cold machine
  #    stalls the chain's pnpm install for ~10 minutes of retries. A local
  #    file: pin in the worktree or a reachable CDN passes.
  $sidebarPkg = Join-Path $KeepWorktree 'packages\client\ui-sidebar-documentpreview\package.json'
  if (Test-Path $sidebarPkg) {
    $spec = (Get-Content $sidebarPkg -Raw -Encoding UTF8 | ConvertFrom-Json).devDependencies.xlsx
    if ("$spec" -match '^file:(.+)$') {
      $local = $Matches[1]
      if (Test-Path $local) { Pass "5. xlsx: pinned to local file ($local)" }
      else { Fail "5. xlsx: local pin $local does not exist — download xlsx-0.20.3.tgz (2,409,319 bytes) or restore the CDN spec" }
    } elseif ("$spec" -match 'cdn\.sheetjs\.com') {
      $code = try { (Invoke-WebRequest -Uri $spec -Method Head -TimeoutSec 15 -UseBasicParsing).StatusCode } catch { 0 }
      if ($code -eq 200) { Warn "5. xlsx: CDN reachable but slow-path (unmirrored; a cold install may time out — consider a local file: pin)" }
      else { Fail "5. xlsx: cdn.sheetjs.com unreachable (HTTP $code) — the chain's pnpm install WILL die; ask the operator to download xlsx-0.20.3.tgz and pin it locally" }
    }
  }

  # 6. VS Build Tools (paid for as red build #3's sibling): vswhere must
  #    locate a VC.Tools.x86.x64 toolchain (compiles window-frame.dll).
  $vswhere = 'C:\Program Files (x86)\Microsoft Visual Studio\Installer\vswhere.exe'
  if (Test-Path $vswhere) {
    $vsPath = & $vswhere -latest -products '*' -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath 2>$null
    if ($vsPath -and (Test-Path (Join-Path $vsPath 'VC\Auxiliary\Build\vcvars32.bat'))) {
      Pass "6. VS Build Tools: C++ toolchain at $vsPath (any drive is fine — vswhere reports it)"
    } else { Fail "6. VS Build Tools: no VC.Tools.x86.x64 — install 'Visual Studio Build Tools 2022' with the 'Desktop development with C++' workload" }
  } else {
    Fail "6. VS Build Tools: vswhere.exe missing — install Visual Studio Build Tools 2022 (C++ workload)"
  }

  # 7. hcloud credentials + public channel (same gate as the Linux side).
  #    hcloud prints its banner to stdout and exits 0 on success; capture and
  #    check $LASTEXITCODE (the *>$null redirect eats the exit code path).
  $lsOut = hcloud obs ls "$ObsBucket/" 2>&1 | Out-String
  if ($LASTEXITCODE -eq 0 -and "$lsOut" -match 'obs://aishell/pkg') { Pass "7. hcloud: obs://aishell/pkg/ listable" }
  else { Fail "7. hcloud: obs ls $ObsBucket failed — no credentials/config; publish cannot run" }
  $chCode = try { (Invoke-WebRequest -Uri "$ObsPublic/latest/update.json" -TimeoutSec 20 -UseBasicParsing).StatusCode } catch { 0 }
  if ($chCode -eq 200) { Pass "7b. public channel live: $ObsPublic/latest/update.json" }
  else { Fail "7b. public channel UNREACHABLE (HTTP $chCode) — network or channel down" }

  # 8. Base worktree at the pinned tag with the D-set diff (Linux check 5).
  if (-not (Test-Path (Join-Path $BaseRepo '.git'))) {
    Fail "8. base repo missing at $BaseRepo — clone deepseek-harness (shallow ok) and fetch the dsh-* tags"
  } else {
    $nullOutput = git -C $BaseRepo rev-parse -q --verify "$PinnedTag^{commit}" 2>&1 | Out-String
    if (-not "$nullOutput".Trim()) { Fail "8. pinned tag $PinnedTag not found in the base repo — git fetch upstream tag $PinnedTag" }
    elseif (-not (Test-Path (Join-Path $KeepWorktree '.git'))) { Fail "8. base worktree missing — bash builder/dset/apply.sh $BaseRepo --keep $KeepWorktree" }
    else {
      $head = git -C $KeepWorktree rev-parse HEAD
      $tagSha = git -C $BaseRepo rev-parse "$PinnedTag^{commit}"
      if ($head -eq $tagSha) { Pass "8. base worktree == $PinnedTag" }
      else { Fail "8. base worktree HEAD $head != pinned $tagSha — re-run apply.sh" }
    }
  }

  # 9. Plugins-repo team-line sync + pin freshness (the 0.0.6 incident's law;
  #    identical gate to the Linux side — never build on a stale checkout).
  if (-not (Test-Path (Join-Path $PluginsRepo '.git'))) {
    Fail "9. plugins repo missing at $PluginsRepo — clone it beside the dist repo"
  } else {
    $remotes = git -C $PluginsRepo remote
    if ($remotes -notcontains 'team') { Fail "9. plugins repo: no 'team' remote — add it (git remote add team git@github.com:yusheng-g/aishell-dsh-plugins.git)" }
    else {
      git -C $PluginsRepo fetch team *>$null
      $behind = git -C $PluginsRepo rev-list --count "main..team/main"
      if ($behind -gt 0) { Fail "9. plugins repo: local main is $behind commit(s) BEHIND team/main — git merge --ff-only team/main, then re-pin per PAYLOAD-IN.md if versions moved" }
      else { Pass "9. plugins repo: local main == team/main" }
    }
  }

  # 9b. Changelog coverage audit (2026-10-26, the alpha.39 lesson: 62
  #     commits shipped on a 3-line changelog because the draft was written
  #     hours before the last fixes landed and nobody re-counted). The
  #     Windows twin of release.sh item 9b. Only runs when the lane knows
  #     the version: the all-lane gate (before build/battery) and publish's
  #     fresh-at-the-door check set AISHELL_CHECK_VERSION; a bare check has
  #     none and the leg is skipped. WARN, never FAIL — the same philosophy
  #     as the Linux side: copy gaps are an information problem, an
  #     emergency release is never blocked by copywriting. Counting rules
  #     (deliberately loose to avoid crying wolf): commits = fix/feat-
  #     prefixed since the LAST TAG, bullets = the version md's '- ' lines;
  #     the alarm fires only when commits exceed bullets by more than 6.
  #     A bullet may legitimately merge several commits, and fix(dset)/
  #     fix(verify) commits are often chain-internal with no user surface —
  #     the warning says so and leaves the judgment to the operator.
  #     Regex note: {7,} not the Linux side's {8} — this clone abbreviates
  #     oneline hashes to 7 chars (git scales abbrev with repo size); a
  #     fixed {8} counted 0 of 11 real fix/feat commits in the live span.
  if ($env:AISHELL_CHECK_VERSION) {
    $auditV = $env:AISHELL_CHECK_VERSION
    $md = Join-Path $DistRepo "builder\release\changelog\${auditV}.md"
    $lastTag = git -C $DistRepo tag --sort=-creatordate | Select-Object -First 1
    $commits = 0
    if ($lastTag) {
      $commits = @(git -C $DistRepo log --oneline "${lastTag}..HEAD" | Where-Object { $_ -match '^[0-9a-f]{7,} (fix|feat)\(' }).Count
    }
    $bullets = 0
    if (Test-Path $md) {
      $bullets = @(Get-Content $md -Encoding UTF8 | Where-Object { $_ -match '^- ' }).Count
    }
    $gap = $commits - $bullets
    if ($commits -gt 0 -and $gap -gt 6) {
      Warn "9b. changelog coverage: $commits fix/feat commits since $lastTag but the $auditV changelog carries $bullets bullets (gap $gap) — review git log ${lastTag}..HEAD for user-visible changes the md misses (bullets may legitimately merge several commits; fix(dset)/fix(verify) are often chain-internal — operator judgment)"
    } else {
      Pass "9b. changelog coverage: $commits commits vs $bullets bullets since $lastTag (within threshold or covered)"
    }
  }

  # 10. Release tag existence (law updated 2026-10-22): a version the other
  #     platform already released carries its tag — check FIRST, never re-push.
  if ($Version) {
    $remoteTag = git ls-remote origin "refs/tags/v$Version"
    if ($remoteTag) {
      Pass "10. release tag v$Version EXISTS on origin (other platform released it) — build from the tagged commit; do NOT re-tag"
    } else {
      Pass "10. release tag v$Version not on origin yet — this build creates it (-Tag) or you tag HEAD first"
    }
  }

  # 11. Disk space (chain + artifacts + battery stand-in need >= 10G).
  $drive = Get-PSDrive -Name ($DistRepo.Substring(0,1)) -ErrorAction SilentlyContinue
  if ($drive) {
    $free = $drive.Free
    if ($free -ge 10GB) { Pass ("11. disk space: {0:N0} GB free on $DistRepo" -f ($free / 1GB)) }
    else { Warn ("11. disk space low: {0:N1} GB (need >= 10 GB)" -f ($free / 1GB)) }
  } else { Warn "11. disk space: drive not measurable for $DistRepo" }

  # 12. Dist-repo freshness: HEAD must equal origin/twb after a fetch —
  #     building from a stale branch ships yesterday's fixes missing (the
  #     same class as the plugins check item 9, one repo closer to home).
  #     git fetch writes progress to stderr; route through cmd so it cannot
  #     become a terminating NativeCommandError under ErrorActionPreference.
  & cmd /d /c "git fetch origin 2>nul" | Out-Null
  $fetchOk = ($LASTEXITCODE -eq 0)
  if ($fetchOk) {
    $head = git rev-parse HEAD
    $remote = git rev-parse origin/twb
    if ($head -eq $remote) { Pass "12. dist repo: HEAD == origin/twb ($($head.Substring(0,8)))" }
    else {
      $behind = git rev-list --count "HEAD..origin/twb"
      $ahead = git rev-list --count "origin/twb..HEAD"
      Fail "12. dist repo: HEAD != origin/twb (behind $behind / ahead $ahead) — the build source must equal the remote authority exactly; pull --rebase AND push your local commits, then re-run check"
    }
  } else { Warn "12. dist repo: git fetch origin failed (network?) — could not verify freshness" }

  # 13. Patch-set freshness: the worktree's patch stamp must match the
  #     CURRENT builder/dset/*.patch contents. apply.sh writes the stamp on
  #     every run; a mismatch means patches changed after the last apply and
  #     the worktree lacks them — the build would ship without those fixes,
  #     green all the way (found while cutting 0.0.1-alpha.39: teammate
  #     patch commits landed and nothing gated the stale worktree).
  $stampPath = Join-Path $KeepWorktree '.aishell-patch-stamp'
  if (-not (Test-Path $stampPath)) {
    Fail "13. patch stamp: $stampPath missing — re-run: bash builder/dset/apply.sh $BaseRepo --keep $KeepWorktree (writes the stamp)"
  } else {
    $stamp = Get-Content $stampPath
    $drift = @()
    foreach ($line in $stamp) {
      $name, $sum = $line.Split(' ', 2)
      $patchFile = Join-Path $DistRepo "builder\dset\$name.patch"
      if (-not (Test-Path $patchFile)) { $drift += "$name.patch deleted since apply"; continue }
      $current = (Get-FileHash $patchFile -Algorithm SHA256).Hash.ToLower()
      if ($current -ne $sum) { $drift += "$name.patch changed since apply" }
    }
    if ($drift.Count -eq 0) { Pass "13. patch set: worktree stamp matches current builder/dset ($($stamp.Count) patches)" }
    else {
      Fail "13. patch set STALE — worktree lacks patch changes made after its last apply:"
      $drift | ForEach-Object { Write-Host "       $_" }
      Write-Host "       rebuild the worktree (cache-preserving, BUILD-WIN.md section 3):"
      Write-Host "         mv $Downloads <tmp>; rm -rf $KeepWorktree; bash builder/dset/apply.sh $BaseRepo --keep $KeepWorktree; mv <tmp> back"
    }
  }

  Write-Host "== check summary: $script:CheckFails failed =="
  if ($script:CheckFails -gt 0) { exit 1 }
}

# ---------- build ----------
function Invoke-Build {
  if (-not $Version) { throw 'build requires a version: build <VERSION>' }
  if (-not (Test-Semver $Version)) { throw "version '$Version' is not semver" }

  # Tag gate (release-tag law): no tag, no build. Multi-platform note: the
  # other side's tag on the same version is authoritative — checkout the tag
  # and build from it, never re-tag. The checkout detaches HEAD; remember the
  # branch we started from and restore it afterwards (a repo left detached
  # after a build surprises the operator and invites stray commits).
  $distTag = "v$Version"
  $startedBranch = git rev-parse --abbrev-ref HEAD
  $wasDetached = ($startedBranch -eq 'HEAD')
  $detachedForBuild = $false
  $remoteTag = git ls-remote origin "refs/tags/$distTag"
  if ($remoteTag) {
    Write-Host "build: tag $distTag exists on origin (multi-platform release) — building from the tagged commit"
    $tagCommit = git rev-parse "$distTag^{commit}"
    $head = git rev-parse HEAD
    if ($head -ne $tagCommit) {
      git checkout $distTag
      if ($LASTEXITCODE -ne 0) { throw "checkout $distTag failed" }
      $detachedForBuild = $true
    }
  } else {
    # No REMOTE tag: a LOCAL tag pointing at HEAD is equally valid (the
    # operator may have tagged by hand before invoking this script; found
    # live cutting 0.0.1-alpha.39 — both the -Tag branch and the error
    # branch mishandled it). Use it; otherwise -Tag creates it at HEAD.
    $localTagCommit = git rev-parse -q --verify "$distTag^{commit}" 2>$null
    if ($localTagCommit) {
      $head = git rev-parse HEAD
      if ($head -ne "$localTagCommit") {
        throw "local tag $distTag points at $($localTagCommit.Substring(0,8)) but HEAD is $($head.Substring(0,8)) — build from the tagged commit (checkout $distTag) or re-tag HEAD"
      }
      Write-Host "build: local tag $distTag already at HEAD — using it"
    } elseif ($Tag) {
      git tag -a $distTag -m "dist release $Version (win-x64)"
      if ($LASTEXITCODE -ne 0) { throw 'git tag -a failed' }
      Write-Host "build: tagged $distTag at HEAD $(git rev-parse --short HEAD)"
    } else {
      throw "release tag $distTag does not exist — tag the commit FIRST (or pass -Tag to create it at HEAD)"
    }
  }

  $outDir = Join-Path $DistRepo "builder\out\$Version"
  $exe = Join-Path $outDir 'ai-shell-win-x64-setup.exe'
  if (Test-Path $exe) {
    if ($Force) { Write-Host "build: -Force — wiping $outDir"; Remove-Item $outDir -Recurse -Force }
    else { throw "$exe already exists — a same-version rebuild needs -Force" }
  }

  # The chain.
  Push-Location $DistRepo
  try {
    node builder/cli.mjs --dist $Version --target win-x64
    if ($LASTEXITCODE -ne 0) { throw "builder/cli.mjs failed — see builder\out\build-log.txt" }
  } finally {
    Pop-Location
    # Restore the working branch the build detached us from. Only when the
    # operator was ON a branch before (started detached = leave as-is) and
    # the working tree carries no uncommitted changes (never destroy work).
    if ($detachedForBuild -and -not $wasDetached) {
      $dirty = git status --porcelain
      if (-not $dirty) {
        git switch $startedBranch
        if ($LASTEXITCODE -eq 0) { Write-Host "build: restored branch $startedBranch (was detached at $distTag for the build)" }
        else { Write-Host "build: WARNING — could not switch back to ${startedBranch}: git switch exited $LASTEXITCODE" }
      } else {
        Write-Host "build: WARNING — left detached at $distTag (uncommitted changes present; not switching back automatically)"
      }
    }
  }
}

# ---------- battery ----------
function Invoke-Battery {
  if (-not $Version) { throw 'battery requires a version: battery <VERSION>' }
  $outDir = Join-Path $DistRepo "builder\out\$Version"
  $exe = Join-Path $outDir 'ai-shell-win-x64-setup.exe'
  foreach ($f in @($exe, "$exe.sha256", (Join-Path $outDir 'update.json'))) {
    if (-not (Test-Path $f)) { throw "battery: $f missing — build first"; }
  }

  # Stand-in OBS (the Linux battery's contract): pkg/<V>/ + pkg/latest/.
  $standin = Join-Path $DistRepo 'builder\out\win-standin'
  if (Test-Path $standin) { Remove-Item $standin -Recurse -Force }
  foreach ($d in @("pkg\$Version", 'pkg\latest')) {
    New-Item -ItemType Directory -Force (Join-Path $standin $d) | Out-Null
    foreach ($f in @('ai-shell-win-x64-setup.exe', 'ai-shell-win-x64-setup.exe.sha256', 'update.json')) {
      Copy-Item (Join-Path $outDir $f) (Join-Path $standin "$d\$f")
    }
  }

  # KNOWN ISSUE (2026-10-22, unresolved): assisted installer (oneClick:false)
  # shows its wizard under /S — the battery's install legs stall. Until the
  # silent path is fixed, run WITHOUT -Update for the non-install sections and
  # treat the operator hand-test as the acceptance (decided with the owner
  # while shipping 0.0.1-alpha.38).
  Write-Host 'battery: WARNING — the /S silent-install legs are known-broken (assisted-installer wizard pops);'
  Write-Host 'battery: running the install smoke only. Operator hand-test remains the acceptance gate.'
  powershell -ExecutionPolicy Bypass -File (Join-Path $DistRepo 'builder\verify\verify-win.ps1') -Installer $exe
  if ($LASTEXITCODE -ne 0) { throw "battery FAILED — see output above; the stand-in is kept at $standin" }
}

# ---------- publish ----------
function Invoke-Publish {
  if (-not $Version) { throw 'publish requires a version: publish <VERSION> -Yes' }
  if (-not $Yes) { throw 'publish requires -Yes (explicit approval — this uploads to the public channel)' }
  $outDir = Join-Path $DistRepo "builder\out\$Version"
  $exe = Join-Path $outDir 'ai-shell-win-x64-setup.exe'

  # Mandatory fresh-at-the-door check. The version is fed via
  # AISHELL_CHECK_VERSION (same env contract as the Linux release.sh gate
  # calls) so the changelog coverage audit (check item 9b) runs at this
  # door too; a bare `check` has no version and that leg skips.
  $env:AISHELL_CHECK_VERSION = $Version
  Invoke-Check
  if ($script:CheckFails -gt 0) { throw 'publish precondition check failed — nothing uploaded' }

  # Tag race gate (found live cutting 0.0.1-alpha.39): the build-time check
  # verified no remote tag, but a teammate pushed one DURING the build window
  # (same version, other platform, first). The local tag then pointed at a
  # different commit and the push bounced. At publish time, re-resolve: if a
  # remote tag exists, it is authoritative (tag honesty law) — verify our
  # build commit carries it in its history; if not, this build predates the
  # teammate's tag and the divergence needs the operator, not a push.
  $remoteTagNow = git ls-remote origin "refs/tags/v$Version"
  if ($remoteTagNow) {
    $remoteTagObj = ($remoteTagNow | Select-Object -First 1).Split("`t")[0]
    # cmd-wrapped: git's stderr (the "From github.com..." progress line) under
    # ErrorActionPreference=Stop becomes a terminating NativeCommandError that
    # kills publish at the tag gate (same class as verify-win's taskkill wrap).
    & cmd /d /c "git fetch origin refs/tags/v$Version --force >nul 2>&1" | Out-Null
    $tagCommit = git rev-parse "v$Version^{commit}" 2>$null
    $buildCommit = git rev-parse HEAD
    # is-ancestor signals via EXIT CODE (silent on success); assigning its
    # output captures nothing and made $carries always falsy — the gate threw
    # on a perfectly good ancestry (found live cutting 39). cmd-wrapped so the
    # stderr redirect cannot trip NativeCommandError under EAP=Stop.
    & cmd /d /c "git merge-base --is-ancestor $tagCommit $buildCommit >nul 2>&1"
    if ($LASTEXITCODE -ne 0) {
      throw "publish: remote tag v$Version (pushed by another platform during our build window) is NOT an ancestor of this build's commit — do NOT push; adopt the remote tag locally (git tag -d v$Version; git fetch origin tag v$Version --force) and confirm the build content is tag-equivalent before uploading"
    }
    Write-Host "publish: remote tag v$Version verified — this build carries it in history (tag-equivalent)"
  }

  # Local three-way pre-check BEFORE any byte leaves the machine.
  $hLocal = (Get-Content "$exe.sha256" -Raw).Trim().Split(' ')[0]
  $feed = Get-Content (Join-Path $outDir 'update.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  $hFeed = $feed.targets.'win-x64'.sha256
  $hBytes = (Get-FileHash $exe -Algorithm SHA256).Hash.ToLower()
  if (-not (($hLocal -eq $hFeed) -and ($hLocal -eq $hBytes))) {
    throw "local three-way sha mismatch (sidecar $hLocal, feed $hFeed, bytes $hBytes) — rebuild; nothing uploaded"
  }

  # Version dir (the hand-test staging area) — three-piece set.
  # FEED MERGE LAW (owner decision 2026-10-22, after the win-x64 upload
  # clobbered the multi-platform feed): update.json is a SHARED channel
  # file. Before uploading, pull the remote copy and merge — this target's
  # entry overwrites its own platform slot, every OTHER platform's entry
  # is preserved verbatim. Never upload a single-target feed over a
  # multi-target remote.
  $feedPath = Join-Path $outDir 'update.json'
  $localFeed = Get-Content $feedPath -Raw -Encoding UTF8 | ConvertFrom-Json
  # Remote read: PS 5.1 hands binary-ish responses back as byte[], and a
  # Chinese changelog in the feed makes the ANSI decode die inside
  # ConvertFrom-Json — the catch used to swallow that and upload local
  # AS-IS, wiping the other platforms' entries (live incident, alpha.39:
  # the merge never ran and Linux's entries were lost; recovered from the
  # version dir's sidecars). Decode bytes to UTF-8 text BEFORE parsing, and
  # fail LOUD when the merge cannot run instead of silently uploading.
  $remoteRaw = ''
  try {
    $rt = (Invoke-WebRequest -Uri "$ObsPublic/$Version/update.json" -TimeoutSec 30 -UseBasicParsing).Content
    $remoteRaw = if ($rt -is [byte[]]) { [System.Text.Encoding]::UTF8.GetString($rt) } else { "$rt" }
  } catch { }
  if ($remoteRaw) {
    $remoteFeed = $null
    try { $remoteFeed = $remoteRaw | ConvertFrom-Json } catch { }
    if ($remoteFeed -eq $null) {
      throw "publish: remote feed exists but is unreadable — REFUSING to upload the local feed (it would wipe the other platforms); fix the encoding/parsing, then re-run"
    }
    if ($remoteFeed.version -eq $Version -and $remoteFeed.targets) {
      $merged = @{}
      foreach ($p in $remoteFeed.targets.PSObject.Properties) {
        if ($p.Name -eq 'win-x64') { continue }  # this build's entry wins its own slot
        $merged[$p.Name] = $p.Value
      }
      foreach ($p in $localFeed.targets.PSObject.Properties) { $merged[$p.Name] = $p.Value }
      $localFeed.targets = [PSCustomObject]$merged
      $localFeed.releasedAt = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
      # PS 5.1 has no utf8NoBOM encoding enum (PS7-only) — write via .NET for
      # a BOM-less UTF-8 feed (a BOM would ride the first byte of update.json;
      # node JSON.parse tolerates it, but the Linux feed law keeps feeds BOM-free).
      [System.IO.File]::WriteAllText($feedPath, ($localFeed | ConvertTo-Json -Depth 5), (New-Object System.Text.UTF8Encoding $false))
      Write-Host "publish: feed merged with remote (kept: $(($merged.Keys | Where-Object { $_ -ne 'win-x64' }) -join ', '))"
    }
  }
  foreach ($f in @('ai-shell-win-x64-setup.exe', 'ai-shell-win-x64-setup.exe.sha256', 'update.json')) {
    $src = Join-Path $outDir $f
    $th = if ($f -like '*.exe') { '-threshold=419430400' } else { '' }
    hcloud obs cp $src "$ObsBucket/$Version/$f" -f -acl=public-read $th
    if ($LASTEXITCODE -ne 0) { throw "upload failed: $f (nothing else uploaded after this point)" }
  }

  # Pull-back verify from the public URL: sha + size + PE magic.
  # Invoke-WebRequest .Content on a binary-ish file under PS 5.1 returns a
  # byte[] (not a string) — decode explicitly (found live: the pull-back
  # threw "[System.Byte] cannot be trimmed" and failed a green upload).
  $rtBytes = (Invoke-WebRequest -Uri "$ObsPublic/$Version/ai-shell-win-x64-setup.exe.sha256" -TimeoutSec 60 -UseBasicParsing).Content
  $sidecarRt = if ($rtBytes -is [byte[]]) { [System.Text.Encoding]::UTF8.GetString($rtBytes) } else { "$rtBytes" }
  $sidecarRt = $sidecarRt.Trim()
  if ($sidecarRt.Split(' ')[0] -ne $hLocal) { throw "pull-back sidecar sha mismatch: remote '$sidecarRt' vs local '$hLocal'" }
  $head = New-Object byte[] 2
  $rs = [System.Net.HttpWebResponse]$null
  $req = [System.Net.HttpWebRequest][System.Net.WebRequest]::Create("$ObsPublic/$Version/ai-shell-win-x64-setup.exe")
  $req.AddRange(0, 1); $req.Timeout = 60000
  try { $rs = $req.GetResponse(); $stream = $rs.GetResponseStream(); $stream.Read($head, 0, 2) | Out-Null; $stream.Close() } finally { if ($rs) { $rs.Close() } }
  $magic = ($head | ForEach-Object { $_.ToString('x2') }) -join ''
  if ($magic -ne '4d5a') { throw "pull-back magic $magic, expected 4d5a (PE)" }
  Write-Host "publish: version dir green — sha $hLocal, PE magic OK"

  # NOTE: latest/ is NOT touched here. The formal release (latest + feed merge
  # + historical sweep) happens on the operator's word per the upload
  # discipline — see RELEASE-WIN-ONE-LINER.md "传latest".
  Write-Host "publish: done for the version dir. latest/ waits for the operator's word after hand-test."
}

# ---------- main ----------
switch ($Command) {
  'check'   { Invoke-Check }
  'build'   { Invoke-Build }
  'battery' { Invoke-Battery }
  'publish' { Invoke-Publish }
  'all'     {
    # Version-aware gate (release.sh twin): the lane knows the version it
    # is about to build — feed it to check so the changelog coverage audit
    # (item 9b) runs; a bare check has no version and that leg skips.
    $env:AISHELL_CHECK_VERSION = $Version
    Invoke-Check; if ($script:CheckFails -gt 0) { throw 'STOPPED AT check' }
    Invoke-Build
    if (-not $SkipBattery) { Invoke-Battery }
    Invoke-Publish
  }
  default { throw "unknown command '$Command' — check|build|battery|publish|all" }
}
