; caret Windows NSIS installer (Unicode, per-machine)
; Invoked by scripts/make-installer.js with /DPRODUCT_VERSION /DAPP_DIR /DOUT_FILE
!include "MUI2.nsh"
!include "FileFunc.nsh"

Name "caret ${PRODUCT_VERSION}"
OutFile "${OUT_FILE}"
InstallDir "$PROGRAMFILES64\caret"
InstallDirRegKey HKLM "Software\caret" "InstallDir"
RequestExecutionLevel admin
Unicode true
SetCompressor /SOLID lzma

!define APP_ICON "${APP_DIR}\resources\app\assets\icon.ico"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\caret"

!define MUI_ICON "${APP_ICON}"
!define MUI_UNICON "${APP_ICON}"
!define MUI_ABORTWARNING
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

!macro RegisterAssoc EXT
  WriteRegStr HKCR "caret${EXT}\DefaultIcon" "" '"$INSTDIR\resources\app\assets\icon.ico"'
  WriteRegStr HKCR "caret${EXT}\shell\open\command" "" '"$INSTDIR\caret.exe" "%1"'
  WriteRegStr HKCR "${EXT}" "" "caret${EXT}"
  WriteRegStr HKCR "${EXT}\shell\open\command" "" '"$INSTDIR\caret.exe" "%1"'
!macroend

!macro UnregisterAssoc EXT
  DeleteRegKey HKCR "caret${EXT}"
  DeleteRegValue HKCR "${EXT}\shell\open\command" ""
!macroend

Section "安装 caret"
  SetOutPath "$INSTDIR"
  File /r "${APP_DIR}\*.*"

  WriteRegStr HKLM "Software\caret" "InstallDir" "$INSTDIR"
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayName" "caret"
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayVersion" "${PRODUCT_VERSION}"
  WriteRegStr HKLM "${UNINST_KEY}" "Publisher" "caret"
  WriteRegStr HKLM "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\resources\app\assets\icon.ico"
  WriteRegStr HKLM "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKLM "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKLM "${UNINST_KEY}" "NoRepair" 1

  CreateDirectory "$SMPROGRAMS\caret"
  CreateShortCut "$SMPROGRAMS\caret\caret.lnk" "$INSTDIR\caret.exe" "" "$INSTDIR\resources\app\assets\icon.ico"
  CreateShortCut "$DESKTOP\caret.lnk" "$INSTDIR\caret.exe" "" "$INSTDIR\resources\app\assets\icon.ico"
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  !insertmacro RegisterAssoc ".txt"
  !insertmacro RegisterAssoc ".md"
  !insertmacro RegisterAssoc ".markdown"
  !insertmacro RegisterAssoc ".log"
  !insertmacro RegisterAssoc ".json"
  !insertmacro RegisterAssoc ".js"
  !insertmacro RegisterAssoc ".ts"
  !insertmacro RegisterAssoc ".py"
  !insertmacro RegisterAssoc ".html"
  !insertmacro RegisterAssoc ".css"
  !insertmacro RegisterAssoc ".xml"
  !insertmacro RegisterAssoc ".yaml"
  !insertmacro RegisterAssoc ".yml"
  !insertmacro RegisterAssoc ".toml"
  !insertmacro RegisterAssoc ".ini"
  !insertmacro RegisterAssoc ".sql"
  !insertmacro RegisterAssoc ".csv"
  !insertmacro RegisterAssoc ".bat"
  !insertmacro RegisterAssoc ".cmd"
  !insertmacro RegisterAssoc ".ps1"
  !insertmacro RegisterAssoc ".sh"
  !insertmacro RegisterAssoc ".java"
  !insertmacro RegisterAssoc ".c"
  !insertmacro RegisterAssoc ".h"
  !insertmacro RegisterAssoc ".cpp"
  !insertmacro RegisterAssoc ".go"
  !insertmacro RegisterAssoc ".rs"
  !insertmacro RegisterAssoc ".diff"
  !insertmacro RegisterAssoc ".patch"
SectionEnd

Section "卸载"
  Delete "$SMPROGRAMS\caret\caret.lnk"
  Delete "$DESKTOP\caret.lnk"
  RMDir "$SMPROGRAMS\caret"

  !insertmacro UnregisterAssoc ".txt"
  !insertmacro UnregisterAssoc ".md"
  !insertmacro UnregisterAssoc ".markdown"
  !insertmacro UnregisterAssoc ".log"
  !insertmacro UnregisterAssoc ".json"
  !insertmacro UnregisterAssoc ".js"
  !insertmacro UnregisterAssoc ".ts"
  !insertmacro UnregisterAssoc ".py"
  !insertmacro UnregisterAssoc ".html"
  !insertmacro UnregisterAssoc ".css"
  !insertmacro UnregisterAssoc ".xml"
  !insertmacro UnregisterAssoc ".yaml"
  !insertmacro UnregisterAssoc ".yml"
  !insertmacro UnregisterAssoc ".toml"
  !insertmacro UnregisterAssoc ".ini"
  !insertmacro UnregisterAssoc ".sql"
  !insertmacro UnregisterAssoc ".csv"
  !insertmacro UnregisterAssoc ".bat"
  !insertmacro UnregisterAssoc ".cmd"
  !insertmacro UnregisterAssoc ".ps1"
  !insertmacro UnregisterAssoc ".sh"
  !insertmacro UnregisterAssoc ".java"
  !insertmacro UnregisterAssoc ".c"
  !insertmacro UnregisterAssoc ".h"
  !insertmacro UnregisterAssoc ".cpp"
  !insertmacro UnregisterAssoc ".go"
  !insertmacro UnregisterAssoc ".rs"
  !insertmacro UnregisterAssoc ".diff"
  !insertmacro UnregisterAssoc ".patch"

  DeleteRegKey HKLM "${UNINST_KEY}"
  DeleteRegKey HKLM "Software\caret"
  RMDir /r "$INSTDIR"
SectionEnd
