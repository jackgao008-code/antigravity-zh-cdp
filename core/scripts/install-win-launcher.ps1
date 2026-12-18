<#
.SYNOPSIS
在 Windows 本机生成自包含的「Antigravity 中文版」桌面与开始菜单快捷方式，并可选立即启动（无需 Node.js）。
#>
param(
  [switch]$AndLaunch
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$coreRoot = Split-Path -Parent $scriptDir
$installDir = Join-Path $env:LOCALAPPDATA 'antigravity-zh-cdp'

New-Item -ItemType Directory -Path (Join-Path $installDir 'scripts') -Force | Out-Null
Copy-Item (Join-Path $coreRoot 'overlay.js') (Join-Path $installDir 'overlay.js') -Force
Copy-Item (Join-Path $coreRoot 'dict.json') (Join-Path $installDir 'dict.json') -Force
Copy-Item (Join-Path $scriptDir 'cdp-injector.ps1') (Join-Path $installDir 'scripts\cdp-injector.ps1') -Force

function Find-AntigravityExe {
  $candidates = @(
    (Join-Path $env:LOCALAPPDATA 'Programs\Antigravity\Antigravity.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\antigravity\Antigravity.exe'),
    (Join-Path $env:ProgramFiles 'Antigravity\Antigravity.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'Antigravity\Antigravity.exe')
  )
  foreach ($p in $candidates) {
    if ($p -and (Test-Path $p)) { return $p }
  }
  return $null
}

$exePath = Find-AntigravityExe
$ps1Path = Join-Path $installDir 'scripts\cdp-injector.ps1'
$args = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$ps1Path`" -Port 19222 -LaunchIfNeeded -GuiAlert"

$shell = New-Object -ComObject WScript.Shell
$desktopPath = [Environment]::GetFolderPath('Desktop')
$startMenuPath = Join-Path ([Environment]::GetFolderPath('Programs')) 'Antigravity 中文版.lnk'
$desktopLnkPath = Join-Path $desktopPath 'Antigravity 中文版.lnk'

foreach ($lnkTarget in @($desktopLnkPath, $startMenuPath)) {
  $sc = $shell.CreateShortcut($lnkTarget)
  $sc.TargetPath = 'powershell.exe'
  $sc.Arguments = $args
  $sc.WorkingDirectory = $installDir
  $sc.WindowStyle = 7
  $sc.Description = '以中文界面启动官方原生 Antigravity（CDP 无损注入）'
  if ($exePath) {
    $sc.IconLocation = "$exePath,0"
  }
  $sc.Save()
}

Write-Host '============================================================'
Write-Host '已在桌面和开始菜单生成「Antigravity 中文版」快捷方式！'
Write-Host '以后只需直接双击桌面的「Antigravity 中文版」图标即可，'
Write-Host '本下载文件夹以后不用再管。'
Write-Host '============================================================'

if ($AndLaunch) {
  Start-Process -FilePath 'powershell.exe' -ArgumentList $args -WindowStyle Hidden
}
