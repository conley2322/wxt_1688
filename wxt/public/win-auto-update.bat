@echo off
if /i "%~1"=="--silent" goto silent

rem Register auto-update on Windows startup (idempotent)
powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup\ALOCS-AutoUpdate.lnk')); $s.TargetPath='%~dp0win-auto-update.bat'; $s.Arguments='--silent'; $s.WindowStyle=7; $s.Save()"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0win-auto-update.ps1"
exit /b

:silent
powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0win-auto-update.ps1" -Silent
exit /b
