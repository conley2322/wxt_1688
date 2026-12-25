# Windows 一键安装 alocs-data skill 的免 Node 二进制（alocs-pull / alocs-query）
# 从 GitHub Release 下载到 %USERPROFILE%\.alocs-data\bin
$ErrorActionPreference = "Stop"

$Repo = if ($env:ALOCS_REPO) { $env:ALOCS_REPO } else { "conley2322/wxt_1688" }
$Base = "https://github.com/$Repo/releases/latest/download"
$BinDir = Join-Path $env:USERPROFILE ".alocs-data\bin"
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null

foreach ($name in @("pull", "query")) {
  $out = Join-Path $BinDir "alocs-$name.exe"
  Write-Host "下载 alocs-$name.exe ..."
  & curl.exe -fL --retry 5 --retry-delay 2 --retry-all-errors -C - -o $out "$Base/alocs-$name-windows-x64.exe"
  if ($LASTEXITCODE -ne 0) { throw "下载 alocs-$name 失败" }
}

Write-Host "已安装到 $BinDir"
Write-Host "用法：& `"$BinDir\alocs-pull.exe`" --launch; & `"$BinDir\alocs-query.exe`" stats"
