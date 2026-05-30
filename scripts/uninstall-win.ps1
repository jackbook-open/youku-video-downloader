param(
  [string]$TargetDir = (Join-Path $env:LOCALAPPDATA "YoukuDownloader")
)

$ErrorActionPreference = "Stop"

if (Test-Path $TargetDir) {
  Remove-Item -LiteralPath $TargetDir -Recurse -Force
  Write-Host "Removed downloader install directory: $TargetDir"
} else {
  Write-Host "Downloader install directory not found: $TargetDir"
}

Write-Host "User config/log files are left in %USERPROFILE%\.youku-downloader."
Write-Host "Remove that directory manually if you also want to delete local settings and logs."
