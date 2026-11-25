@echo off
title SlowMo Booth
cd /d "%~dp0"

echo ==================================================
echo    Starting SlowMo Booth...
echo    Backend  : http://localhost:4000
echo    Frontend : http://localhost:5173
echo.
echo    The booth runs on THREE screens (same build, one URL each):
echo      Entry  tablet : http://localhost:5173/?role=entry
echo      Camera laptop : http://localhost:5173/?role=camera
echo      Output tablet : http://localhost:5173/?role=output
echo.
echo    From a tablet/phone on the same WiFi, swap localhost for
echo    this PC's IP address. Opening the plain URL lets you pick.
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
