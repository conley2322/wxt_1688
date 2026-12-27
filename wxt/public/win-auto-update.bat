@echo off
if /i "%~1"=="--silent" goto silent

rem Register auto-update on Windows startup (idempotent, hidden powershell, no cmd window flash)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0win-auto-update.ps1" -Register
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0win-auto-update.ps1"
exit /b

:silent
powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0win-auto-update.ps1" -Silent
exit /b
