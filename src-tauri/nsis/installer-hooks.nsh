; Bilingual Windows Start Menu shortcut for Mohasba (Arabic + English)
; Saved strictly as UTF-8 with BOM for NSIS 3.x Unicode Arabic literals.

!macro NSIS_HOOK_POSTINSTALL
  SetOutPath "$INSTDIR"
  CreateShortCut "$SMPROGRAMS\جدول المحاسبة.lnk" "$INSTDIR\${MAINBINARYNAME}.exe" "" "$INSTDIR\${MAINBINARYNAME}.exe" 0
  !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\جدول المحاسبة.lnk"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Delete "$SMPROGRAMS\جدول المحاسبة.lnk"
!macroend
