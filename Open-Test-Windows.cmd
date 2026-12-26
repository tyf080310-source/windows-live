@echo off
setlocal
cd /d "%~dp0"
where.exe node.exe >nul 2>&1
if errorlevel 1 (
  echo Node.js x64 22.12 or newer is required.
  if not "%WINDOWS_LIVE_BATCH%"=="1" if errorlevel 1 pause
  exit /b 1
)
node.exe test\open-demo.mjs
set "rc=%errorlevel%"
if not "%WINDOWS_LIVE_BATCH%"=="1" if errorlevel 1 pause
exit /b %rc%
