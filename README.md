# Youku Video Downloader v2

Chrome extension plus a local Node.js downloader service for direct and HLS video downloads.

## Requirements

- Node.js 18 or newer is required.
- ffmpeg is optional for startup, but recommended. When ffmpeg is unavailable, HLS downloads can fall back to merged TS output instead of MP4 remuxing.

## Quick Start

1. Install dependencies and create the package:

```bash
npm ci
npm run package
```

2. Install and start the local downloader from the package directory.

Windows:

```powershell
cd dist\package\youku-downloader
powershell -ExecutionPolicy Bypass -File .\scripts\install-win.ps1
& "$env:LOCALAPPDATA\YoukuDownloader\start-youku-downloader.cmd"
```

macOS:

```bash
cd dist/package/youku-downloader
sh scripts/install-mac.sh "$HOME/Applications/youku-downloader"
"$HOME/Applications/youku-downloader/start-youku-downloader.sh"
```

3. Verify the downloader is running:

```bash
curl http://127.0.0.1:9210/status
```

On Windows PowerShell, use:

```powershell
curl.exe http://127.0.0.1:9210/status
```

4. Load the Chrome extension:

- Open `chrome://extensions`.
- Enable Developer mode.
- Click `Load unpacked`.
- Select `dist/package/youku-downloader/extension`.

5. Submit a download:

- Open a Youku video page and start playback so the extension can capture video URLs.
- Click the Youku Video Downloader extension icon.
- Confirm the downloader status shows connected.
- Choose a captured direct or HLS resource and click the download button.
- Watch the task list for progress, errors, completion, or cancel the task if needed.

6. Stop or uninstall:

- Stop: press `Ctrl+C` in the downloader terminal or console window.
- Windows uninstall: `powershell -ExecutionPolicy Bypass -File .\scripts\uninstall-win.ps1`
- macOS uninstall: `sh scripts/uninstall-mac.sh "$HOME/Applications/youku-downloader"`

## Build And Package

```bash
npm ci
npm run build
npm run package
```

The distributable package is written to:

```text
dist/package/youku-downloader/
```

This package is intentionally not a single `.exe` or `.app`. The v2 release keeps a small Node bundle plus installer scripts; future single-binary work is tracked in [docs/v2-productization-validation.md](docs/v2-productization-validation.md).

## Install From Package

Windows:

```powershell
cd dist\package\youku-downloader
powershell -ExecutionPolicy Bypass -File .\scripts\install-win.ps1
& "$env:LOCALAPPDATA\YoukuDownloader\start-youku-downloader.cmd"
curl.exe http://127.0.0.1:9210/status
```

macOS:

```bash
cd dist/package/youku-downloader
sh scripts/install-mac.sh "$HOME/Applications/youku-downloader"
"$HOME/Applications/youku-downloader/start-youku-downloader.sh"
curl http://127.0.0.1:9210/status
```

macOS currently ships as shell scripts only: no `.app`, LaunchAgent, codesigning, or notarization.

## Chrome Extension

Open `chrome://extensions`, enable Developer mode, and load the packaged `extension/` directory. The extension connects to `http://127.0.0.1:9210` by default, detects downloader status, submits direct/HLS tasks, and keeps a fixed download task panel near the top of the popup.

The task panel shows queued, downloading, merging, converting, completed, failed, and canceled states with filename, progress, percent, speed, ETA, segment counts, errors, output path, final size, and completion time where available. Active tasks appear before recent terminal tasks so progress is visible without scrolling down the captured URL list. Each task also supports direct action buttons and a right-click menu for opening the file, opening the folder, or canceling active work.

Chrome extension popups cannot choose arbitrary local folders without a native/local helper. Use the popup `下载目录` field to enter a Windows/macOS/Linux path; the local downloader validates that the directory is writable, creates it if needed, and persists it in the downloader config. Completed tasks can open the file or folder, and active tasks can open the current download folder through the local downloader API.

## Verification

```bash
npm run build
npm run verify
npm run package:verify
npm run test:extension
```

Optional E2E:

```bash
npm run test:e2e
```

The full install, config, log, download directory, ffmpeg, E2E, CI, and known-risk notes are in [docs/v2-productization-validation.md](docs/v2-productization-validation.md).
