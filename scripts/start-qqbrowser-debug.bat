@echo off
setlocal
set PORT=9222

set "EXE="
if exist "%ProgramFiles%\Tencent\QQBrowser\QQBrowser.exe" set "EXE=%ProgramFiles%\Tencent\QQBrowser\QQBrowser.exe"
if exist "%ProgramFiles(x86)%\Tencent\QQBrowser\QQBrowser.exe" set "EXE=%ProgramFiles(x86)%\Tencent\QQBrowser\QQBrowser.exe"
if exist "%ProgramFiles(x86)%\Tencent\QQBrowser\Application\QQBrowser.exe" set "EXE=%ProgramFiles(x86)%\Tencent\QQBrowser\Application\QQBrowser.exe"
if exist "%LOCALAPPDATA%\Tencent\QQBrowser\Application\QQBrowser.exe" set "EXE=%LOCALAPPDATA%\Tencent\QQBrowser\Application\QQBrowser.exe"
if exist "%LOCALAPPDATA%\Tencent\QQBrowser\QQBrowser.exe" set "EXE=%LOCALAPPDATA%\Tencent\QQBrowser\QQBrowser.exe"

if "%EXE%"=="" (
  echo 未找到 QQBrowser.exe，请手动以 --remote-debugging-port=%PORT% 启动 QQ 浏览器
  exit /b 1
)

curl.exe -s --max-time 1 http://127.0.0.1:%PORT%/json/version >nul 2>&1
if %errorlevel%==0 (
  echo 调试端口 %PORT% 已在运行
  start "" "%EXE%"
  exit /b 0
)

echo 正在关闭已运行的 QQ 浏览器（如无调试端口）...
taskkill /IM QQBrowser.exe >nul 2>&1
timeout /t 2 /nobreak >nul

start "" "%EXE%" --remote-debugging-port=%PORT% --restore-last-session
echo 已用调试端口 %PORT% 启动 QQ 浏览器
