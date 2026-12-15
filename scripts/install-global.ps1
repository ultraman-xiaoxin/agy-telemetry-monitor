$ErrorActionPreference = 'Stop'

$SourceDir = Split-Path -Parent $PSScriptRoot
$TargetRoot = Join-Path $HOME '.gemini\config\plugins'
$TargetDir = Join-Path $TargetRoot 'agy-telemetry-monitor'

New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null

$Items = @('package.json', 'plugin.json', 'mcp_config.json', 'hooks.json', 'README.md', 'core', 'hooks', 'mcp', 'sidecars', 'skills', 'docs', 'scripts')

$LegacyAssetsDir = Join-Path $TargetDir 'assets'
if (Test-Path $LegacyAssetsDir) {
  Remove-Item -Recurse -Force -Path $LegacyAssetsDir
}
foreach ($Item in $Items) {
  $Src = Join-Path $SourceDir $Item
  if (-not (Test-Path $Src)) { continue }

  $Attr = Get-Item $Src
  if ($Attr.PSIsContainer) {
    Get-ChildItem -Path $Src -Recurse -File | ForEach-Object {
      $RelPath = $_.FullName.Substring($SourceDir.Length).TrimStart('\', '/')
      $DestFile = Join-Path $TargetDir $RelPath
      $DestParent = Split-Path -Parent $DestFile
      New-Item -ItemType Directory -Force -Path $DestParent | Out-Null
      Copy-Item -Force -Path $_.FullName -Destination $DestFile
    }
  } else {
    $DestFile = Join-Path $TargetDir $Item
    Copy-Item -Force -Path $Src -Destination $DestFile
  }
}

Write-Host "已将 agy-telemetry-monitor 同步安装至: $TargetDir"
Write-Host "提示: 插件仅使用官方扩展点，未修改任何 AGY 客户端文件或 config.json。"
