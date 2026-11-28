Unicode true
RequestExecutionLevel user
ManifestDPIAware true

!include "MUI2.nsh"

!ifndef DSH_VERSION
!error "Define DSH_VERSION"
!endif
!ifndef DSH_BUILD
!error "Define DSH_BUILD"
!endif
!ifndef DSH_OUTPUT
!error "Define DSH_OUTPUT"
!endif

Name "DSH 影视"
OutFile "${DSH_OUTPUT}"
InstallDir "$LOCALAPPDATA\Programs\DSH Movie"
InstallDirRegKey HKCU "Software\DSH Movie Flutter" "InstallDir"
SetCompressor /SOLID lzma

VIProductVersion "${DSH_VERSION}.0"
VIAddVersionKey "ProductName" "DSH Movie"
VIAddVersionKey "FileVersion" "${DSH_VERSION}"
VIAddVersionKey "FileDescription" "DSH Movie Windows installer"
VIAddVersionKey "LegalCopyright" "DSH Movie contributors"

!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\app\dsh_movie.exe"
!define MUI_FINISHPAGE_RUN_TEXT "打开 DSH 影视"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Section "DSH 影视"
  IfFileExists "$INSTDIR\app\.dsh-install" stage_app
  IfFileExists "$INSTDIR\app\*.*" 0 stage_app
    MessageBox MB_ICONSTOP "此目录的 app 文件夹已有数据，请选择其他目录。"
    Abort
  stage_app:
  IfFileExists "$INSTDIR\.dsh-stage-win\staging.marker" 0 +2
    RMDir /r "$INSTDIR\.dsh-stage-win"
  IfFileExists "$INSTDIR\.dsh-stage-win\*.*" 0 +3
    SetErrors
    Abort
  SetOutPath "$INSTDIR\.dsh-stage-win"
  FileOpen $0 "$INSTDIR\.dsh-stage-win\staging.marker" w
  FileWrite $0 "DSH Movie temporary stage"
  FileClose $0
  File /r "${DSH_BUILD}\*"
  !ifdef DSH_CRT
    File /r "${DSH_CRT}\*.dll"
  !endif
  FileOpen $0 "$INSTDIR\.dsh-stage-win\.dsh-install" w
  FileWrite $0 "DSH Movie Flutter"
  FileClose $0
  SetOutPath "$INSTDIR"
  IfFileExists "$INSTDIR\.dsh-previous-win\.dsh-install" 0 +2
    RMDir /r "$INSTDIR\.dsh-previous-win"
  IfFileExists "$INSTDIR\app\.dsh-install" 0 activate
    StrCpy $1 0
  move_previous:
    ClearErrors
    Rename "$INSTDIR\app" "$INSTDIR\.dsh-previous-win"
    IfErrors 0 activate
    IntOp $1 $1 + 1
    IntCmp $1 24 install_failed 0 install_failed
    Sleep 250
    Goto move_previous
  activate:
    ClearErrors
    Rename "$INSTDIR\.dsh-stage-win" "$INSTDIR\app"
    IfErrors 0 installed
      IfFileExists "$INSTDIR\.dsh-previous-win\.dsh-install" 0 install_failed
        Rename "$INSTDIR\.dsh-previous-win" "$INSTDIR\app"
      Goto install_failed
  install_failed:
    SetErrors
    Abort
  installed:
  IfFileExists "$INSTDIR\.dsh-previous-win\.dsh-install" 0 +2
    RMDir /r "$INSTDIR\.dsh-previous-win"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  !ifndef DSH_TEST
  WriteRegStr HKCU "Software\DSH Movie Flutter" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DSHMovieFlutter" "DisplayName" "DSH 影视"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DSHMovieFlutter" "DisplayVersion" "${DSH_VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DSHMovieFlutter" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DSHMovieFlutter" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DSHMovieFlutter" "NoRepair" 1
  CreateShortcut "$SMPROGRAMS\DSH 影视 Flutter.lnk" "$INSTDIR\app\dsh_movie.exe"
  !endif
SectionEnd

Section "Uninstall"
  !ifndef DSH_TEST
    Delete "$SMPROGRAMS\DSH 影视 Flutter.lnk"
  !endif
  IfFileExists "$INSTDIR\app\.dsh-install" 0 +2
    RMDir /r /REBOOTOK "$INSTDIR\app"
  Delete /REBOOTOK "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  !ifndef DSH_TEST
    DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\DSHMovieFlutter"
    DeleteRegKey HKCU "Software\DSH Movie Flutter"
  !endif
SectionEnd
