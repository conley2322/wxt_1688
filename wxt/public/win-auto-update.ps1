# ALOCS-1688 扩展自动更新脚本（Windows）
# 用法：本脚本和 win-auto-update.bat 位于扩展文件夹（「加载已解压的扩展程序」选择的那个目录）内。
# 更新源：默认在「自建服务器」与「GitHub」之间测速，选用更快的那个；
#        也可在同目录放一个 update-source.txt（一行地址），强制只用指定源。
param([switch]$Silent, [switch]$Register)

$ErrorActionPreference = 'Stop'

$dir = $PSScriptRoot
$serverBase = 'http://43.142.148.77:8789/updates'
$githubBase = 'https://github.com/conley2322/wxt_1688/releases/latest/download'
$logPath = Join-Path $dir 'update.log'

function Write-Log([string]$msg) {
  try { Add-Content -Path $logPath -Value "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $msg" -Encoding UTF8 } catch {}
}

function Show-Msg([string]$text) {
  Add-Type -AssemblyName System.Windows.Forms
  [System.Windows.Forms.MessageBox]::Show($text, 'ALOCS-1688 自动更新') | Out-Null
}

# 可用更新源：优先 update-source.txt 指定；否则 自建服务器 + GitHub 都参与测速
function Get-UpdateBases {
  $cfg = Join-Path $dir 'update-source.txt'
  if (Test-Path $cfg) {
    $line = Get-Content $cfg -Encoding UTF8 | ForEach-Object { $_.Trim() } | Where-Object { $_ -and -not $_.StartsWith('#') } | Select-Object -First 1
    if ($line) { return @($line.TrimEnd('/')) }
  }
  return @($serverBase, $githubBase)
}

# 下载文件：优先用系统自带 curl.exe（带超时），没有则退回 Invoke-WebRequest
function Download([string]$url, [string]$out) {
  if (Get-Command curl.exe -ErrorAction SilentlyContinue) {
    & curl.exe -fsSL --connect-timeout 10 --max-time 120 -o $out $url
    if ($LASTEXITCODE -ne 0) { throw "下载失败（curl 退出码 $LASTEXITCODE）：$url" }
  } else {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -Uri $url -OutFile $out -UseBasicParsing -TimeoutSec 60
  }
}

# -Register：注册开机自启（直接调用 powershell 隐藏窗口，不闪黑框）
if ($Register) {
  $ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $lnk = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup\ALOCS-AutoUpdate.lnk'
  $shell = New-Object -ComObject WScript.Shell
  $shortcut = $shell.CreateShortcut($lnk)
  $shortcut.TargetPath = $ps
  $shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$dir\win-auto-update.ps1`" -Silent"
  $shortcut.Save()
  Write-Log '已注册开机自启'
}

try {
  Write-Host '正在检查更新...'
  $manifest = Get-Content (Join-Path $dir 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  $localVersion = $manifest.version

  # 各更新源下载 update.xml 并计时，选最快的一个
  $xmlFile = Join-Path $env:TEMP 'alocs-update.xml'
  $bestBase = $null
  $bestMs = [long]::MaxValue
  $xmlText = $null
  foreach ($b in (Get-UpdateBases)) {
    try {
      $sw = [System.Diagnostics.Stopwatch]::StartNew()
      Download "$b/update.xml" $xmlFile
      $sw.Stop()
      $ms = $sw.ElapsedMilliseconds
      Write-Log "更新源 $b 可用，耗时 ${ms}ms"
      if ($ms -lt $bestMs) {
        $bestMs = $ms
        $bestBase = $b
        $xmlText = Get-Content $xmlFile -Raw -Encoding UTF8
      }
    } catch {
      Write-Log "更新源 $b 不可用：$($_.Exception.Message)"
    }
  }
  Remove-Item $xmlFile -Force -ErrorAction SilentlyContinue
  if (-not $bestBase) { throw '所有更新源均不可用' }
  Write-Host "使用更新源：$bestBase（${bestMs}ms）"
  Write-Log "当前版本 v$localVersion，选用更新源 $bestBase"

  $xml = [xml]$xmlText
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
  Download "$bestBase/alocs-1688-standalone-$remoteVersion-chrome.zip" $tmp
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
