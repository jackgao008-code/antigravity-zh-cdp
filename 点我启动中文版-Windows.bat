@echo off
setlocal
chcp 65001 >nul

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0core\scripts\install-win-launcher.ps1" -AndLaunch
if errorlevel 1 (
  echo.
  pause
)
