# ALOCS-1688 扩展自动更新脚本（Windows）
# 用法：本脚本和 win-auto-update.bat 位于扩展文件夹（「加载已解压的扩展程序」选择的那个目录）内。
# 每次运行：检查 GitHub 最新版本 → 有新版就下载 zip 覆盖本文件夹 → 提示重启 Chrome。
param([switch]$Silent)

$ErrorActionPreference = 'Stop'

$dir = $PSScriptRoot
$base = 'https://github.com/conley2322/wxt_1688/releases/latest/download'
$logPath = Join-Path $dir 'update.log'

function Write-Log([string]$msg) {
  try { Add-Content -Path $logPath -Value "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $msg" -Encoding UTF8 } catch {}
}

function Show-Msg([string]$text) {
  Add-Type -AssemblyName System.Windows.Forms
  [System.Windows.Forms.MessageBox]::Show($text, 'ALOCS-1688 自动更新') | Out-Null
}

# 下载文件：优先用系统自带 curl.exe（带超时），没有则退回 Invoke-WebRequest
function Download([string]$url, [string]$out) {
  if (Get-Command curl.exe -ErrorAction SilentlyContinue) {
    & curl.exe -fsSL --connect-timeout 15 --max-time 120 -o $out $url
    if ($LASTEXITCODE -ne 0) { throw "下载失败（curl 退出码 $LASTEXITCODE）：$url" }
  } else {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -Uri $url -OutFile $out -UseBasicParsing -TimeoutSec 90
  }
}

try {
  Write-Host '正在检查更新...'
  $manifest = Get-Content (Join-Path $dir 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  $localVersion = $manifest.version
  Write-Log "当前版本 v$localVersion，开始检查更新"

  $xmlFile = Join-Path $env:TEMP 'alocs-update.xml'
  Download "$base/update.xml" $xmlFile
  $xml = [xml](Get-Content $xmlFile -Raw -Encoding UTF8)
  Remove-Item $xmlFile -Force -ErrorAction SilentlyContinue
  $remoteVersion = $xml.SelectSingleNode("//*[local-name()='updatecheck']").version
  Write-Log "远端版本 v$remoteVersion"

  if ([version]$remoteVersion -le [version]$localVersion) {
    Write-Host "已是最新版本 v$localVersion"
    Write-Log '已是最新版'
    if (-not $Silent) { Show-Msg "当前已是最新版本 v$localVersion" }
    exit 0
  }

  Write-Host "发现新版本 v$remoteVersion，正在下载..."
  $tmp = Join-Path $env:TEMP "alocs-1688-$remoteVersion.zip"
  Download "$base/alocs-1688-standalone-$remoteVersion-chrome.zip" $tmp
  Expand-Archive -Path $tmp -DestinationPath $dir -Force
  Remove-Item $tmp -Force
  Write-Host "已更新到 v$remoteVersion"
  Write-Log "已更新到 v$remoteVersion"

  Show-Msg "已自动更新到 v$remoteVersion。`n请完全退出并重新打开 Chrome 生效（本地数据不受影响）。"
} catch {
  Write-Host "更新失败：$($_.Exception.Message)"
  Write-Log "失败：$($_.Exception.Message)"
  if (-not $Silent) { Show-Msg "更新失败：$($_.Exception.Message)" }
}
