# ALOCS-1688 扩展自动更新脚本（Windows）
# 用法：把本脚本和 win-auto-update.bat 放进扩展文件夹（「加载已解压的扩展程序」选择的那个目录）里。
# 每次运行：检查 GitHub 最新版本 → 有新版就下载 zip 覆盖本文件夹 → 提示重启 Chrome。
param([switch]$Silent)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$dir = $PSScriptRoot
$base = 'https://github.com/conley2322/wxt_1688/releases/latest/download'

function Show-Msg([string]$text) {
  Add-Type -AssemblyName System.Windows.Forms
  [System.Windows.Forms.MessageBox]::Show($text, 'ALOCS-1688 自动更新') | Out-Null
}

try {
  $manifest = Get-Content (Join-Path $dir 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  $localVersion = $manifest.version

  $resp = Invoke-WebRequest -Uri "$base/update.xml" -UseBasicParsing
  # GitHub 返回的 Content-Type 是 application/octet-stream，此时 Content 是字节数组，需先解码
  $xmlText = if ($resp.Content -is [byte[]]) { [Text.Encoding]::UTF8.GetString($resp.Content) } else { [string]$resp.Content }
  $xml = [xml]$xmlText
  $remoteVersion = $xml.SelectSingleNode("//*[local-name()='updatecheck']").version

  if ([version]$remoteVersion -le [version]$localVersion) {
    if (-not $Silent) { Show-Msg "当前已是最新版本 v$localVersion" }
    exit 0
  }

  $tmp = Join-Path $env:TEMP "alocs-1688-$remoteVersion.zip"
  Invoke-WebRequest -Uri "$base/alocs-1688-standalone-$remoteVersion-chrome.zip" -OutFile $tmp -UseBasicParsing
  Expand-Archive -Path $tmp -DestinationPath $dir -Force
  Remove-Item $tmp -Force

  Show-Msg "已自动更新到 v$remoteVersion。`n请完全退出并重新打开 Chrome 生效（本地数据不受影响）。"
} catch {
  if (-not $Silent) { Show-Msg "更新失败：$($_.Exception.Message)" }
}
