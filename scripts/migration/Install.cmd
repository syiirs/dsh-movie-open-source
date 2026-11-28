@echo off
setlocal EnableExtensions
set "DSH_INSTALLER="
for /d %%D in ("%~dp0"*) do if exist "%%~fD\install.ps1" if exist "%%~fD\manifest.json" set "DSH_INSTALLER=%%~fD\install.ps1"
if not defined DSH_INSTALLER (
  echo The migration installer is missing. Copy the full migration package.
  pause
  exit /b 1
)
powershell.exe -NoProfile -STA -ExecutionPolicy Bypass -File "%DSH_INSTALLER%"
if errorlevel 1 (
  echo Setup did not finish. You can rerun Install.cmd to resume.
  pause
)
