@echo off
title SlowMo Booth - Setup
cd /d "%~dp0"

echo ==================================================
echo    SlowMo Booth  -  One-Click Setup
echo ==================================================
echo.
echo This will install everything needed to run the booth:
echo   - Node.js   (if missing)
echo   - FFmpeg    (if missing)
echo   - all project dependencies
echo.

REM ---------------------------------------------------------------
REM  Node.js  (required to run the app + install dependencies)
REM ---------------------------------------------------------------
where node >nul 2>nul
if errorlevel 1 (
  echo [!] Node.js not found - installing via winget...
  winget install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements
  echo.
  echo ==================================================
  echo  [i] Node.js was just installed.
  echo      CLOSE this window and double-click setup.bat
  echo      AGAIN so Windows can see Node.
  echo ==================================================
  echo.
  pause
  exit /b 0
)
for /f "delims=" %%v in ('node -v') do echo [OK] Node.js %%v

REM Open GoPro SDK supports Python 3.11 through 3.13. The GoPro launcher
REM creates a private environment and installs the SDK on its first run.
py -3.12 --version >nul 2>nul
if errorlevel 1 (
  echo [!] Python 3.12 not found - installing for GoPro mode via winget...
  winget install -e --id Python.Python.3.12 --accept-source-agreements --accept-package-agreements
  if errorlevel 1 goto FAILED
  echo [i] Close this window and run setup.bat again so Windows can see Python.
  pause
  exit /b 0
)

REM ---------------------------------------------------------------
REM  FFmpeg  (required at runtime: ffmpeg + ffprobe)
REM ---------------------------------------------------------------
where ffmpeg >nul 2>nul
if errorlevel 1 (
  echo [!] FFmpeg not found - installing via winget...
  winget install -e --id Gyan.FFmpeg --accept-source-agreements --accept-package-agreements
  echo [i] FFmpeg installed. If the booth later says "FFmpeg not found",
  echo     close all terminals and run start.bat again so PATH refreshes.
) else (
  echo [OK] FFmpeg found
)

REM ---------------------------------------------------------------
REM  Project dependencies
REM ---------------------------------------------------------------
echo.
echo --- Installing project dependencies (this can take a few minutes) ---
call npm install
if errorlevel 1 goto FAILED
call npm run install:all
if errorlevel 1 goto FAILED

echo.
echo ==================================================
echo    Setup complete!
echo    Now double-click  start.bat  to run the booth.
echo ==================================================
echo.
pause
exit /b 0

:FAILED
echo.
echo [X] Dependency installation failed - scroll up to see the error.
echo     Make sure you have internet access, then run setup.bat again.
echo.
pause
exit /b 1
