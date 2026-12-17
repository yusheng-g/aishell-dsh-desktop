@echo off
rem AI Shell CLI launcher (Windows) - boots the official CLI entry of the
rem installed AI Shell desktop artifact (plan section 1.5, route item A5;
rem the Windows counterpart of builder/launcher/aishell on Linux).
rem
rem Form follows the upstream launcher template (apps/desktop/cli/dsh.cmd):
rem locate the artifact's resources/ relative to this script, and run the
rem Electron binary in Node mode against the asar's dsh-desktop-host CLI
rem entry. The upstream template's exe name ("DeepSeek Harness.exe") is
rem broken on AI Shell artifacts where the exe is "AI Shell.exe" (D8
rem identity-isolation renamed it); this launcher targets the real name.
rem
rem Differences from the upstream dsh.cmd, all deliberate:
rem   1. "DeepSeek Harness.exe" -> "AI Shell.exe" (D8 product name).
rem   2. DSH_HOME is pinned to %USERPROFILE%\.aishell - the official
rem      data-directory knob (resolveDshHome: config > $DSH_HOME >
rem      ~/.dsh). The CLI form must land in the AI Shell data domain
rem      regardless of any ambient DSH_HOME the user exported. Mirrors
rem      the Linux launcher's `export DSH_HOME="$HOME/.aishell"`.
rem   3. The command name is "aishell", never "dsh": coexistence with an
rem      official DSH install on the same machine (plan section 1.5).
rem   4. --port 0 injection for `aishell web` (aligns with the Linux
rem      launcher, commit 6b51410): the web template pins 3080 when
rem      --port is absent, colliding with a dsh sandbox on the same port.
rem      When the first argument is literally "web" and no --port is
rem      named, append --port 0 so the OS picks a free port. An explicit
rem      --port is passed through untouched.
rem   5. A3 first-party update (aligns with Linux launcher:71-117 + :153-577):
rem      three interceptions, all mirroring the Linux launcher's behavior -
rem        a. --version answers the DIST version from resources/aishell-version
rem           (the official CLI entry would print the base 0.2.1-rc.2), then
rem           runs the background check so the notice lands after the number.
rem        b. Non-upgrade subcommands: background `check` (start /b, never
rem           blocks, any failure = silence) - the CLI notice surface.
rem        c. `upgrade` forwards to aishell-upgrade.mjs (the Windows upgrade
rem           chain, A3). Business logic lives in .mjs, not batch (decision one).
rem      The upgrade chain's task protection (host.updateTasks inspect/lock +
rem      backend.stop) is the D14 menu hunk's job when spawned from the app;
rem      the CLI path handles the interactive close-ask itself.
rem   6. `credentials` forwards to aishell-credentials-cli.mjs (the formless-
rem      profile credential entry, mirroring the Linux launcher's branch):
rem      the official CLI has no such surface, and its credential form is
rem      browser code that cannot exist in acp/sdk/CI profiles. The forward
rem      sits AFTER the preinstall guard below - the script imports the
rem      store/verify modules from the guarded web profile's node_modules.
rem      Secrets travel only via stdin; argv beyond the subcommand is a usage
rem      error inside the script, so a --ak=... attempt never reaches any
rem      consumer.
rem   7. Two permission flags are consumed at launch (2026-11-19, mirrors
rem      the Linux launcher's header note 5):
rem      --permission <read-only|workspace-write|danger-full-access>
rem        exports DSH_PERMISSION_MODE - the local sandbox + approval
rem        posture the base bundle reads.
rem      --huaweicloud-permission <read-only|read-write>
rem        exports AISHELL_POSTURE_DECLARE - the posture literal
rem        (readOnly/approvedWrite, the connector framework's vocabulary);
rem        the preinstall guard turns it into the connectors plugin's
rem        startupPosture config (plugins 0.0.43: env carries no posture
rem        authority, so an agent cannot steer the cloud posture).
rem      Two INDEPENDENT permission systems; the usage text shows both side
rem      by side. Precedence: flag > ambient export > built-in default.
rem      Both shapes "--flag value" and "--flag=value", any argv position;
rem      repeatable, last occurrence wins. The flags are stripped from argv
rem      before the CLI call - the official CLI (Commander) rejects unknown
rem      options, and unlike --proxy-auth there is no registered official
rem      flag to forward. The block runs EARLY, right after the path-layout
rem      setup and before every first-word dispatch (guard/profile/
rem      --version/upgrade/credentials/--port injection), so a leading
rem      permission flag can never change WHICH branch runs; the dispatches
rem      read PERM_FIRST/PERM_ARGS (the consumed argv), not %~1/%*.
rem      Invalid or missing value: usage error, exit /b 2, nothing launched.
rem
rem Known limitation: the preinstall guard runs the same module the D5
rem seam imports. It guards the profile the invocation boots: `aishell acp`
rem guards the acp profile (ACP pathway, 2026-10-29); every other
rem invocation guards the web profile. A profile named by the user via
rem --profile (e.g. `aishell tui`) is not preinstalled by this guard -
rem only the guarded target (web, or acp via the subcommand) is. The Linux
rem launcher has the same scope (guard_profile dispatch).
setlocal DisableDelayedExpansion
set "ELECTRON_RUN_AS_NODE=1"
set "DSH_HOME=%USERPROFILE%\.aishell"
rem Path layout (same as upstream dsh.cmd - this ships at
rem resources/runtime/cli/bin/): %~dp0 is bin\, four ".." reach the
rem install root (bin->cli->runtime->resources->root) for the exe;
rem three ".." reach resources\ for app.asar.
set "CLI=%~dp0..\..\..\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js"
set "EXE=%~dp0..\..\..\..\AI Shell.exe"
set "PAYLOAD=%~dp0..\..\..\aishell-payload\aishell-payload-manifest.json"
set "PREINSTALL=%~dp0..\..\..\aishell-payload\aishell-preinstall.mjs"
set "WEB_PROFILE=%DSH_HOME%\profiles\web"

rem === 0. Permission flags (2026-11-19, mirrors the Linux launcher's block;
rem runs before every numbered dispatch below) ===
rem --permission / --huaweicloud-permission: consume the flags, validate the
rem value, export the env var, strip them from argv. Whole-word scan - a
rem substring match would make "--permission" also hit inside
rem "--huaweicloud-permission" (the accepted near-confusability).
rem BLOCK ORDER IS THE LOAD-BEARING PART (2026-11-19 review finding, same
rem as the Linux twin): every dispatch below reads the FIRST word of argv
rem (the acp/sdk guard dispatch, --version, the update notice's upgrade
rem exclusion, upgrade, credentials, the web --port 0 gate), so this block
rem runs BEFORE all of them - a leading permission flag must never change
rem WHICH branch runs (`aishell --permission read-only acp` guards acp;
rem `... credentials status` dispatches to the credentials CLI with the
rem flag consumed and the env riding in). Nothing above reads argv.
rem Batch argv surgery: %* cannot be rebuilt word-faithfully in batch
rem (values containing spaces are a known upstream batch limitation), so
rem the scan walks the positionals with SHIFT inside a CALL subroutine,
rem appending each kept word to PERM_ARGS (quoted accumulation), then the
rem dispatches below read PERM_FIRST/PERM_ARGS instead of %*. CALL/SHIFT/
rem GOTO are re-parsed per line, so plain %1/%2 expansion sees each update
rem - the parenthesized-block parse-time trap (the HAS_PORT workaround
rem below) does not apply to this shape. Delayed expansion stays OFF (the
rem file's law): values containing "!" are preserved.
rem Usage errors set PERM_ERROR and every subroutine unwinds immediately
rem (exit /b from a CALL only returns to the caller - the chain must not
rem fall through into the next statement).
set "PERM_ARGS="
set "PERM_LOCAL_DANGER=0"
set "PERM_CLOUD_DANGER=0"
set "PERM_ERROR="
set "PERM_FIRST="
set "PERM_SECOND="
set "PERM_N=0"
call :perm_scan %*
if defined PERM_ERROR exit /b 2
rem Blank-session archive (mirrors the Linux launcher; see that file's
rem perm_archive_blank_sessions for the full mechanism): a declared
rem --permission/--huaweicloud-permission flag retires stored zero-turn
rem sessions by appending their ids to the workspace registry's
rem archivedSessionIds, so the web client cannot reuse a blank pinned
rem under a previous launch's declaration. Runs ONLY when a flag was
rem consumed. Windows has no python3 guarantee; PowerShell edits the
rem registry JSON (PS 5+ ships with every supported Windows). A missing
rem registry or any failure is a silent no-op - bookkeeping never blocks
rem a launch. NOTE live-verify pending: no Windows artifact yet.
if defined PERM_FLAG_SEEN call :perm_archive_blank_sessions
rem first + second KEPT words - the dispatches below read them instead of
rem %~1/%~2 (the permission flags are already consumed out of PERM_ARGS).
rem Captured through a CALL counter, NOT a parenthesized for block: %VAR%
rem inside a for-block expands once at PARSE time (the HAS_PORT trap below),
rem while the CALL body is re-parsed per line and sees each update.
for %%a in (%PERM_ARGS%) do call :perm_take_word "%%~a"
goto perm_done

:perm_take_word
set /a PERM_N+=1
if %PERM_N%==1 set "PERM_FIRST=%~1"
if %PERM_N%==2 set "PERM_SECOND=%~1"
exit /b

:perm_scan
if "%~1"=="" exit /b
if "%~1"=="--permission" goto perm_scan_local
if "%~1"=="--huaweicloud-permission" goto perm_scan_cloud
rem equals form? split on the first "=" via for /f (the word arrives as one
rem token; %%a/%%b are for-loop metas, safe under DisableDelayedExpansion).
rem "eol= " sets the line-skip char to a space (for /f defaults to ";",
rem which would silently DROP a kept argument word that begins with ";").
for /f "tokens=1,2 delims== eol= " %%a in ("%~1") do (
  if "%%~a"=="--permission" (
    call :perm_apply_local "%%~b"
    if defined PERM_ERROR exit /b
    shift
    goto perm_scan
  ) else if "%%~a"=="--huaweicloud-permission" (
    call :perm_apply_cloud "%%~b"
    if defined PERM_ERROR exit /b
    shift
    goto perm_scan
  )
)
rem not a permission flag: keep the word, continue
set "PERM_ARGS=%PERM_ARGS% "%~1""
shift
goto perm_scan

:perm_scan_local
rem two-word form: %2 is the value (empty -> usage error; never a boolean)
if "%~2"=="" (
  call :perm_usage_error "missing value for --permission (a bare flag is never a boolean)"
  exit /b
)
call :perm_apply_local "%~2"
if defined PERM_ERROR exit /b
shift
shift
goto perm_scan

:perm_scan_cloud
if "%~2"=="" (
  call :perm_usage_error "missing value for --huaweicloud-permission (a bare flag is never a boolean)"
  exit /b
)
call :perm_apply_cloud "%~2"
if defined PERM_ERROR exit /b
shift
shift
goto perm_scan

:perm_apply_local
set "PERM_VAL=%~1"
set "PERM_FLAG_SEEN=1"
if "%PERM_VAL%"=="read-only" set "DSH_PERMISSION_MODE=read-only" & set "PERM_LOCAL_DANGER=0" & exit /b
if "%PERM_VAL%"=="workspace-write" set "DSH_PERMISSION_MODE=workspace-write" & set "PERM_LOCAL_DANGER=0" & exit /b
if "%PERM_VAL%"=="danger-full-access" set "DSH_PERMISSION_MODE=danger-full-access" & set "PERM_LOCAL_DANGER=1" & exit /b
rem No bare "|" in this message: a | inside an echo argument is executed as
rem a cmd pipe (proven live via cmd.exe in the WSL interop run), and %~1
rem re-expansion happens AFTER escaping was stripped. The valid values are
rem listed below in the usage block with proper ^| escaping.
call :perm_usage_error "invalid value for --permission: %PERM_VAL% (the valid values are listed below)"
exit /b

:perm_apply_cloud
set "PERM_VAL=%~1"
set "PERM_FLAG_SEEN=1"
if "%PERM_VAL%"=="read-only" set "AISHELL_POSTURE_DECLARE=readOnly" & set "PERM_CLOUD_DANGER=0" & exit /b
if "%PERM_VAL%"=="read-write" set "AISHELL_POSTURE_DECLARE=approvedWrite" & set "PERM_CLOUD_DANGER=1" & exit /b
call :perm_usage_error "invalid value for --huaweicloud-permission: %PERM_VAL% (the valid values are listed below)"
exit /b

:perm_usage_error
echo aishell: usage error: %~1 1>&2
echo   permission flags (apply to this launch only, consumed by the launcher): 1>&2
echo     aishell --permission ^<read-only^|workspace-write^|danger-full-access^> ^<command^> 1>&2
echo         posture for LOCAL files and shell on this machine 1>&2
echo     aishell --huaweicloud-permission ^<read-only^|read-write^> ^<command^> 1>&2
echo         posture for Huawei Cloud resources in the account 1>&2
echo   safe defaults apply when no flag is given; last occurrence wins 1>&2
set "PERM_ERROR=1"
exit /b

:perm_archive_blank_sessions
rem PowerShell mirror of the Linux launcher's python archive: judge
rem blankness by grepping each session log generation for "turn/start"
rem (the Host claim() criterion), then append zero-turn ids to the
rem workspace registry's archivedSessionIds. Any failure is a silent
rem no-op. DSH_HOME is set by the launcher header; sessions root and
rem registry paths mirror the Linux file's shapes.
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference='Stop';" ^
  "try {" ^
  "  $sessionsRoot = Join-Path $env:DSH_HOME 'sessions';" ^
  "  $registryPath = Join-Path $env:DSH_HOME 'storages\workspace.json';" ^
  "  if (-not (Test-Path $sessionsRoot) -or -not (Test-Path $registryPath)) { exit 0 }" ^
  "  $blanks = @();" ^
  "  Get-ChildItem -Path $sessionsRoot -Directory | ForEach-Object {" ^
  "    $project = $_;" ^
  "    Get-ChildItem -Path $project.FullName -Directory -Filter 'session-*' | ForEach-Object {" ^
  "      $logs = Get-ChildItem -Path $_.FullName -Filter 'session*.jsonl*' -ErrorAction SilentlyContinue;" ^
  "      if ($logs) {" ^
  "        $hasTurn = $false;" ^
  "        foreach ($log in $logs) {" ^
  "          if (Select-String -Path $log.FullName -Pattern 'turn/start' -SimpleMatch -Quiet) { $hasTurn = $true; break }" ^
  "        }" ^
  "        if (-not $hasTurn) { $blanks += $_.Name }" ^
  "      }" ^
  "    }" ^
  "  }" ^
  "  if ($blanks.Count -eq 0) { exit 0 }" ^
  "  $registry = Get-Content $registryPath -Raw | ConvertFrom-Json;" ^
  "  $existing = @($registry.global.archivedSessionIds);" ^
  "  $new = @($blanks | Where-Object { $existing -notcontains $_ });" ^
  "  if ($new.Count -eq 0) { exit 0 }" ^
  "  $registry.global.archivedSessionIds = @($existing + $new);" ^
  "  $registry | ConvertTo-Json -Depth 10 | Set-Content $registryPath -Encoding UTF8;" ^
  "  Write-Output ('aishell: archived ' + $new.Count + ' blank session(s) so this launch starts fresh under the declared permission');" ^
  "} catch { exit 0 }"
exit /b

:perm_done
rem Danger-escalation warnings, FLAG-caused only: one plain audit line to
rem stderr ALWAYS; no yellow color in batch (ANSI escapes are unreliable in
rem cmd consoles - the plain line is the TTY copy here). Safe values print
rem nothing. They run HERE, before the guard/update dispatches below, so
rem the notice is the first stderr line the user sees.
if "%PERM_LOCAL_DANGER%"=="1" echo aishell: warning: --permission danger-full-access - the local sandbox is fully open for this launch: the AI may read, write, and run anything on this machine without asking. Applies to this launch only. 1>&2
if "%PERM_CLOUD_DANGER%"=="1" echo aishell: warning: --huaweicloud-permission read-write - the AI may create, modify, and delete real resources in the Huawei Cloud account for this launch. Applies to this launch only. 1>&2

rem Guard-target dispatch (ACP pathway, mirrors the Linux launcher): BOTH
rem invocation shapes dispatch (external-review finding 2026-10-29: the
rem docs say `aishell acp` equals `aishell --profile acp`, and an editor
rem configured with the --profile form would skip the guard entirely) -
rem   aishell acp                 (first positional)
rem   aishell --profile acp ...   (explicit flag form)
rem The comparison is case-SENSITIVE on purpose: the official CLI resolves
rem profile names case-sensitively, and "Acp"/"ACP" are different (absent)
rem profiles - guarding a directory that will never boot would mis-seed.
rem The preinstaller seeds the acp template and writes the aishell
rem model-route row itself - this only picks the directory.
rem Reads PERM_FIRST/PERM_SECOND (the CONSUMED argv, set by the permission
rem block above), not %~1/%~2 - a leading permission flag must not change
rem which profile gets guarded.
set "GUARD_PROFILE=%WEB_PROFILE%"
set "IS_ACP=0"
if "%PERM_FIRST%"=="acp" set "IS_ACP=1" & set "GUARD_PROFILE=%DSH_HOME%\profiles\acp"
if "%PERM_FIRST%"=="--profile" if "%PERM_SECOND%"=="acp" set "IS_ACP=1" & set "GUARD_PROFILE=%DSH_HOME%\profiles\acp"
rem A3 first-party update paths (three ".." reach resources\ - the A3
rem update identity + runtime module ship at resources\aishell-update\
rem beside the payload, sealed pre-chain by cli.mjs injectUpdatePreChain).
rem Mirrors the Linux launcher's $resources/aishell-update/ resolution.
set "UPDATE=%~dp0..\..\..\aishell-update\aishell-update.mjs"
set "UPGRADE=%~dp0..\..\..\aishell-update\aishell-upgrade.mjs"
set "VERSION_FILE=%~dp0..\..\..\aishell-version"

rem === 1. --version interception (aligns with Linux launcher:71-79) ===
rem The official CLI entry answers the BASE version (0.2.1-rc.2 from the asar
rem manifest) - a user comparing against a feed/release notes needs the DIST
rem version. Served BEFORE the preinstall guard (field feedback: a version
rem query was buried under first-run install progress - the user wants the
rem number, first line, nothing else). The file is build-authored by cli.mjs;
rem absent (stripped artifact) falls through to the official entry below.
rem The background check runs AFTER the number (capped 20s via the exe's own
rem timeout - a hung feed never stalls the query); its notice line lands
rem whenever it finishes, same "background, never blocks" semantic as Linux.
rem Reads PERM_FIRST (the CONSUMED first word, set by the permission block
rem above) so a leading permission flag cannot hide the version query.
if /i "%PERM_FIRST%"=="--version" if exist "%VERSION_FILE%" (
  type "%VERSION_FILE%"
  "%EXE%" --expose-internals "%UPDATE%" check
  exit /b 0
)

rem === 2. Background update notice (aligns with Linux launcher:100-117) ===
rem Non-upgrade subcommands: run the check in the background (start /b does
rem not wait - abandoned-subshell semantics; its output still lands in this
rem console). Any failure = silence (the launcher never surfaces updater
rem problems). DSH_UPDATE_CHECK_OFF lets verify scenarios pin the "no notice"
rem path (the update scenario itself must NOT set it - its legs assert the
rem check). Runs BEFORE the preinstall guard so the notice is the first line
rem on a slow first run too - same ordering as Linux.
rem ACP stdout purity (2026-10-29, review finding): the acp branch must keep
rem the console's stdout clean for JSON-RPC, so its check runs with output
rem discarded entirely (the notice never reaches the protocol stream; the
rem guard's own stderr discipline covers the install lines).
rem Reads PERM_FIRST (consumed argv) so `aishell --permission X upgrade`
rem still skips the check, same as a bare upgrade.
if /i not "%PERM_FIRST%"=="upgrade" if not defined DSH_UPDATE_CHECK_OFF (
  if "%IS_ACP%"=="1" (
    start "" /b "%EXE%" --expose-internals "%UPDATE%" check >nul 2>&1
  ) else (
    start "" /b "%EXE%" --expose-internals "%UPDATE%" check
  )
)

rem === 3. upgrade interception -> the Windows upgrade chain (A3) ===
rem One-line forward: the chain logic lives entirely in aishell-upgrade.mjs
rem (decision one - business logic zero into batch). The exe runs in Node
rem mode (ELECTRON_RUN_AS_NODE=1 already set); exit code passes through.
rem Reads PERM_FIRST (consumed argv) so a leading permission flag cannot
rem deflect the upgrade chain into the official CLI.
if /i "%PERM_FIRST%"=="upgrade" (
  "%EXE%" --expose-internals "%UPGRADE%" upgrade
  exit /b %errorlevel%
)

rem Preinstall guard (aligns with Linux launcher): the profile the CLI will
rem boot must carry the aishell plugin set + brand. The desktop form gets
rem this from the D5 seam inside applyRelease(); the CLI path has no
rem official hook, so we call the SAME preinstaller module the D5 seam
rem imports. Clean state short-circuits in one stamp read; the
rem preinstaller itself decides skip-vs-reinstall, so this parses nothing.
rem Guarded by the payload marker: a stripped artifact stays stock.
if exist "%PAYLOAD%" (
  rem acp: stdout is the ACP JSON-RPC stream - the module's own acp-aware
  rem stderr default handles the sink (the script entry passes no explicit
  rem log; see aishell-preinstall.mjs). Every other target keeps stdout.
  rem The failure message also goes to stderr: a batch echo defaults to
  rem stdout, and one human line inside the protocol pipe corrupts the
  rem client's parser (external-review finding 2026-10-29; the Linux twin
  rem has >&2).
  "%EXE%" --expose-internals "%PREINSTALL%" "%GUARD_PROFILE%"
  if errorlevel 1 (
    echo aishell: preinstall guard failed - see messages above 1>&2
    exit /b 1
  )
)

rem === 4. credentials interception -> the first-party credential CLI ===
rem Mirrors the Linux launcher's credentials branch. Sits AFTER the preinstall
rem guard above (the script imports the store/verify modules from the guarded
rem web profile). The exe already runs in Node mode (ELECTRON_RUN_AS_NODE=1
rem at the top); exit code passes through. Reads PERM_FIRST (consumed argv)
rem and forwards PERM_ARGS: `aishell --permission X credentials status`
rem dispatches here with the flag consumed and the env riding in - the
rem credentials script never sees the flag.
if /i "%PERM_FIRST%"=="credentials" (
  "%EXE%" --expose-internals "%~dp0..\..\..\aishell-cli\aishell-credentials-cli.mjs" %PERM_ARGS%
  exit /b %errorlevel%
)

rem Port collision avoidance (aligns with Linux launcher 6b51410): inject
rem --port 0 only when the FIRST kept argument is the literal "web"
rem subcommand and the user did not name a --port. An argument like
rem "plugin --profile web" names a profile VALUE, not the web app - only
rem first-position "web" is the booted subcommand (same logic-table rule as
rem the Linux launcher). findstr /b /i matches both "--port" and
rem "--port=NNN". PERM_FIRST is the first KEPT word (the permission flags
rem are already consumed out of PERM_ARGS), so the web dispatch below sees
rem the same effective argv the official CLI would.
rem
rem Delayed-expansion workaround: batch expands variables at parse time (the
rem whole if/for block is parsed before execution), so HAS_PORT set inside
rem a for-loop is invisible to an "if not defined" in the SAME block. The
rem check is split to a separate top-level if - after the loop finishes,
rem HAS_PORT is set in the environment and "if not defined" sees it.
rem The unquoted for-set below is deliberate: %* here is replaced by
rem PERM_ARGS (built as a quoted word list), and a quoted for-set would
rem treat the whole list as ONE literal token - the flags scan needs the
rem words split. A value containing spaces stays a known batch limitation
rem (upstream dsh.cmd shares it).
rem PERM_FIRST is already computed once by the permission block at the top;
rem this gate just reads it.
if "%PERM_FIRST%"=="web" (
  set "HAS_PORT="
  for %%a in (%PERM_ARGS%) do (
    echo %%~a | findstr /b /i "--port" >nul && set "HAS_PORT=1"
  )
)
if "%PERM_FIRST%"=="web" if not defined HAS_PORT (
  "%EXE%" --expose-internals "%CLI%" %PERM_ARGS% --port 0
  exit /b %errorlevel%
)

"%EXE%" --expose-internals "%CLI%" %PERM_ARGS%
exit /b %errorlevel%
