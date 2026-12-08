@echo off
setlocal
title SlowMo Booth - GoPro
cd /d "%~dp0"
echo Connecting to GoPro over Bluetooth and Wi-Fi...

where node.exe >nul 2>nul
if errorlevel 1 (
  echo [X] Node.js is missing. Run setup.bat first.
  pause
  exit /b 1
)

node scripts/start-gopro.mjs
if errorlevel 1 (
  pause
  exit /b 1
)
