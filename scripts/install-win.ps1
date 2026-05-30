param(
  [string]$TargetDir = (Join-Path $env:LOCALAPPDATA "YoukuDownloader"),
  [string]$OutputDir = (Join-Path $PSScriptRoot "..\downloads")
)

$ErrorActionPreference = "Stop"

$PackageRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$RepoRoot = $PackageRoot
$PackageBundle = Join-Path $PackageRoot "downloader\youku-downloader.js"
$RepoBundle = Join-Path $RepoRoot "dist\downloader\youku-downloader.js"
$Bundle = $PackageBundle

if (-not (Test-Path $Bundle)) {
  $Bundle = $RepoBundle
}

if (-not (Test-Path $Bundle)) {
  Write-Host "Build output not found. Running npm build..."
  Push-Location $RepoRoot
  try {
    npm.cmd run build
  } finally {
    Pop-Location
  }
  $Bundle = $RepoBundle
}

New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null
New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null

Copy-Item -Path $Bundle -Destination (Join-Path $TargetDir "youku-downloader.js") -Force

$Readme = Join-Path (Split-Path -Parent $Bundle) "README.txt"
if (Test-Path $Readme) {
  Copy-Item -Path $Readme -Destination (Join-Path $TargetDir "README.txt") -Force
}

$Launcher = Join-Path $TargetDir "start-youku-downloader.cmd"
$LauncherContent = @"
@echo off
set YOUKU_DOWNLOADER_OUTPUT_DIR=$OutputDir
node "%~dp0youku-downloader.js" %*
"@
Set-Content -Path $Launcher -Value $LauncherContent -Encoding ASCII

Write-Host "Installed downloader to: $TargetDir"
Write-Host "Default output directory: $OutputDir"
Write-Host "Run: $Launcher"
