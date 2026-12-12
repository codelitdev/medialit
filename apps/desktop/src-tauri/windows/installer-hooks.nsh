; Hooks for the Tauri NSIS installer (see bundle.windows.nsis in
; tauri.conf.json).
;
; Uninstalling removes the start-at-login entry, which the app writes under
; HKCU\...\Run and the stock uninstaller does not know about. The synced
; folder is never touched; the app's own data (settings, sync index) goes
; only if the user ticks "Delete the application data".
;
; An update runs the uninstaller too, in update mode: keep the entry then,
; so the new version still starts at login.

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "MediaLit"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "MediaLit"
  ${EndIf}
!macroend
