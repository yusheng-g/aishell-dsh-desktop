; AI Shell: register the `aishell` command on the user PATH (per-user,
; no elevation). Writes HKCU\Environment\Path, prepending
; $INSTDIR\resources\runtime\cli\bin (where prepare-cli places aishell.cmd).
;
; Design (aligns with Linux install.sh's ~/.local/bin prepend + the
; upstream command-path.ps1 registry approach):
;   - ReadRegStr/WriteRegStr go through the registry API directly, so
;     they are NOT capped by NSIS_MAX_STRLEN (1024) — user PATH can
;     exceed that. The upstream command-path.ps1 does the same.
;   - Idempotent: if our directory is already on PATH, skip the write.
;     The check is semicolon-aware and case-insensitive (NSIS string
;     compares are case-insensitive by default).
;   - An ownership marker (HKCU\Software\HuaweiCloudAIShell\Command\Directory)
;     records the exact directory we added, so uninstall removes only
;     that entry — not whatever happens to match today.
;   - WM_SETTINGCHANGE broadcast so new processes pick up the PATH;
;     already-running processes need a restart (Windows behavior).
;
; Included by installer.nsh via the D12 windows-aishell-command patch:
;   !include "${INSTALLER_SOURCE_DIR}\aishell-path.nsh"
;   !insertmacro InstallAishellCommand   (in customInstall)
;   !insertmacro un.RemoveAishellCommand (in customUnInstall)

!ifndef AISHELL_PATH_NSH
!define AISHELL_PATH_NSH

; ---------- install: prepend the command directory to user PATH ----------
!macro InstallAishellCommand
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  ; The command directory (same location prepare-cli places aishell.cmd).
  StrCpy $0 "$INSTDIR\resources\runtime\cli\bin"
  ; Read current user PATH (raw, not expanded).
  ReadRegStr $1 HKCU "Environment" "Path"
  ; Idempotent check: is $0 already a semicolon-delimited segment of $1?
  ; Wrap $1 in trailing ";" so a trailing or sole segment matches, then
  ; search for "$0;". NSIS StrLen + manual substring loop (no StrFunc
  ; dependency). NSIS string compares are case-insensitive.
  StrCpy $2 "$1;"
  StrCpy $3 ""          ; found flag
  StrLen $4 "$0;"
  StrLen $5 "$2"
  ${If} $5 >= $4
    StrCpy $R0 0
    ${Do}
      StrCpy $R1 "$2" $4 $R0
      ${If} $R1 == "$0;"
        StrCpy $3 "1"
        ${ExitDo}
      ${EndIf}
      IntOp $R0 $R0 + 1
      ; Stop when the remaining window is shorter than the needle.
      IntOp $R2 $5 - $R0
      ${If} $R2 < $4
        ${ExitDo}
      ${EndIf}
    ${Loop}
  ${EndIf}
  ${If} $3 == ""
    ; Not present: prepend (highest precedence, like Linux ~/.local/bin).
    WriteRegStr HKCU "Environment" "Path" "$0;$1"
    ; Ownership marker for clean uninstall (records the exact dir added).
    WriteRegStr HKCU "Software\HuaweiCloudAIShell\Command" "Directory" "$0"
  ${EndIf}
  ; Broadcast so new terminals/explorer pick up the changed PATH.
  SendMessage ${HWND_BROADCAST} ${WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=2000
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend

; ---------- uninstall: remove our directory from user PATH ----------
!macro un.RemoveAishellCommand
  Push $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $7
  ; Read our ownership marker to find the directory we added (robust to
  ; the user changing $INSTDIR between install and uninstall — we remove
  ; what we actually put on PATH, not what $INSTDIR is now).
  ReadRegStr $0 HKCU "Software\HuaweiCloudAIShell\Command" "Directory"
  ${If} $0 != ""
    ReadRegStr $1 HKCU "Environment" "Path"
    ; Strip "$0;" or ";$0" from $1, rebuilding the string without our
    ; segment. Walk the semicolon-separated list, copying every segment
    ; that does not equal $0.
    StrCpy $2 ""          ; rebuilt PATH
    StrCpy $3 "$1;"       ; ensure trailing separator for uniform parsing
    StrCpy $4 0           ; cursor
    StrLen $5 "$3"
    ${Do}
      ; Find next ";" from cursor $4.
      StrCpy $6 -1
      ${For} $7 $4 $5
        StrCpy $R0 "$3" 1 $7
        ${If} $R0 == ";"
          StrCpy $6 $7
          ${ExitFor}
        ${EndIf}
      ${Next}
      ${If} $6 < 0
        ${ExitDo}
      ${EndIf}
      ; Segment is [$4, $6).
      IntOp $7 $6 - $4
      ${If} $7 > 0
        StrCpy $R0 "$3" $7 $4
        ${If} $R0 != "$0"
          ${If} $2 == ""
            StrCpy $2 "$R0"
          ${Else}
            StrCpy $2 "$2;$R0"
          ${EndIf}
        ${EndIf}
      ${EndIf}
      IntOp $4 $6 + 1
      ${If} $4 > $5
        ${ExitDo}
      ${EndIf}
    ${Loop}
    ; Write the cleaned PATH back (only if it changed).
    ${If} $2 != "$1"
      WriteRegStr HKCU "Environment" "Path" "$2"
    ${EndIf}
    ; Clean up our ownership marker.
    DeleteRegValue HKCU "Software\HuaweiCloudAIShell\Command" "Directory"
    DeleteRegKey /ifempty HKCU "Software\HuaweiCloudAIShell\Command"
    SendMessage ${HWND_BROADCAST} ${WM_SETTINGCHANGE} 0 "STR:Environment" /TIMEOUT=2000
  ${EndIf}
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend

!endif ; AISHELL_PATH_NSH
