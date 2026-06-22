@echo off
title SlowMo Booth
cd /d "%~dp0"

echo ==================================================
echo    Starting SlowMo Booth...
echo    Backend  : http://localhost:4000
echo    Frontend : http://localhost:5173
echo.
echo    Open http://localhost:5173 on this PC, or use this
echo    PC's IP address from a tablet/phone on the same WiFi.
echo.
echo    (First time? Run setup.bat instead.)
echo ==================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [X] Node.js is not installed. Please run setup.bat first.
  echo.
  pause
  exit /b 1
)

call npm run dev

echo.
echo The booth has stopped. Press any key to close.
pause >nul
