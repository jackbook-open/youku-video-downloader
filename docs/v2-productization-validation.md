# v2 Productization Validation Notes

## Browser extension automation

The repository now has a Playwright entry point for real MV3 extension checks:

```bash
npm run test:extension
```

The test loads `extension/` into Chromium, opens `popup.html`, verifies the downloader disconnected state, then starts a fake downloader on `127.0.0.1:9210` and verifies the connected flow:

- popup status becomes connected;
- a captured direct URL can be submitted through `background.js`;
- a captured HLS playlist URL can be submitted through `background.js`;
- task polling renders downloader tasks, progress, and error code/message text;
- cancel calls `DELETE /tasks/:id`.

If the browser runtime is missing, run:

```bash
npx playwright install chromium
npm run test:extension
```

## Downloader E2E coverage

`npm run test:e2e` covers:

- direct download through the HTTP API;
- unencrypted HLS through the HTTP API;
- AES-128 HLS through the HTTP API;
- ffmpeg available path producing MP4;
- ffmpeg unavailable path falling back to TS.

All test output is created under project-local `.tmp-*` directories and removed by test cleanup hooks.

ffmpeg dependency split:

- `tests/e2e/api-direct-download.test.js` does not require ffmpeg.
- `tests/e2e/api-error-states.test.js` does not require ffmpeg.
- `tests/e2e/api-hls-download.test.js` includes both paths: unencrypted/AES HLS MP4 assertions use real ffmpeg when it is available, while the fallback case forces an unavailable ffmpeg path and can run without a real binary.
- `tests/integration/ffmpeg-pipeline.test.js` depends on real ffmpeg and skips when detection fails.
- `tests/integration/hls-ffmpeg-failure.test.js` forces ffmpeg failure and verifies TS fallback without requiring real ffmpeg.

## Extension communication layer

`extension/downloader-client.js` owns local downloader HTTP calls. `background.js` keeps the existing message protocol unchanged:

- `getDownloaderStatus`
- `submitDownload`
- `getDownloadTasks`
- `cancelDownload`

The split keeps popup/background behavior compatible while making downloader errors preserve `code`, `status`, and `error` for popup display.

## Error and logging behavior

Downloader task snapshots include stable `error` and `errorCode` fields. HTTP 401/403/404, network failures, disk-like filesystem errors, ffmpeg errors, decrypt errors, merge errors, and cancellation map to explicit error codes.

API-level E2E tests currently assert:

- `AUTH_EXPIRED` for HTTP 401;
- `HTTP_FORBIDDEN` for HTTP 403;
- `HTTP_NOT_FOUND` for HTTP 404;
- `NETWORK_ERROR` for connection failures;
- `DISK_ERROR` for output directory creation failures.

The downloader has levelled logging through `Logger`:

- levels: `debug`, `info`, `warn`, `error`, `silent`;
- default output: console;
- optional file output via config `logToFile: true`;
- default file directory: `~/.youku-downloader/logs/`;
- log lines redact cookie/auth/token/password-like values.

## Downloader distribution decision

The current recommendation is **keep the esbuild Node bundle and ship a small installer/launcher package first**.

| Option | Size | Windows/macOS compatibility | Maintenance cost | ffmpeg handling |
| --- | --- | --- | --- | --- |
| `pkg` single executable | Usually tens of MB per OS/arch because it embeds a Node runtime. | Cross-target builds are convenient, but the upstream `vercel/pkg` project is archived/deprecated, with 5.8.1 as the final release. | High long-term risk for current Node support and security updates. | Still external unless we also ship ffmpeg binaries, which would add large per-platform assets and licensing/release work. |
| Node SEA | Similar runtime-sized executable per OS/arch. | Official Node path, but still more involved: generate a SEA blob and inject it into a copied Node binary; practical builds should be done per target OS. | Medium. Promising for later, but packaging/signing/notarization and asset handling need more work. | Still external unless bundled as an asset or shipped beside the executable; bundled ffmpeg increases size and platform complexity. |
| Node bundle + installer | Small package: bundled JS plus extension and scripts. Requires Node 18+ on target machines. | Works with simple PowerShell/sh launchers and is easy to inspect/debug. | Low. Reuses the existing `npm run build` output and avoids binary toolchain churn. | External `ffmpeg` on PATH or configured with `/config`; service starts without it and HLS falls back to TS when remuxing is unavailable. |

References checked during this decision:

- Node SEA is official Node functionality for injecting a prepared blob into a Node executable: <https://nodejs.org/api/single-executable-applications.html>
- `vercel/pkg` is archived/deprecated, with 5.8.1 documented as the last release: <https://github.com/vercel/pkg>

Minimum landing plan:

1. Keep `npm run build` as the existing esbuild bundle.
2. Add `npm run package` to create `dist/package/youku-downloader/` with:
   - `downloader/youku-downloader.js`
   - `extension/`
   - install/uninstall scripts
3. Add `npm run package:verify` to install into a temporary directory, start the packaged launcher, verify `GET /status`, run uninstall, and confirm the install directory is removed.
4. Defer single-binary work until the service API and extension UX are stable enough to justify per-platform binary signing/notarization.

## Build and package

Build only:

```bash
npm run build
node dist/downloader/youku-downloader.js
```

Create the distributable directory:

```bash
npm run package
```

Output:

```text
dist/package/youku-downloader/
  downloader/
  extension/
  scripts/
  README.txt
```

This is **not** a standalone executable. Target machines still need Node.js 18 or newer. `ffmpeg` is optional for service startup, but recommended for MP4 output. Without `ffmpeg`, HLS tasks can still finish as TS fallback where supported by the downloader engine.

## Install, start, and uninstall

### Windows

From the package directory:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-win.ps1
```

Optional install paths:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-win.ps1 `
  -TargetDir "$env:LOCALAPPDATA\YoukuDownloader" `
  -OutputDir "$env:USERPROFILE\Videos\Youku"
```

Start:

```powershell
& "$env:LOCALAPPDATA\YoukuDownloader\start-youku-downloader.cmd"
```

Verify:

```powershell
curl.exe http://127.0.0.1:9210/status
```

Uninstall:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\uninstall-win.ps1 `
  -TargetDir "$env:LOCALAPPDATA\YoukuDownloader"
```

The uninstall script removes the installed downloader files only. It leaves user config/log data under `%USERPROFILE%\.youku-downloader` so settings are not deleted accidentally.

### macOS

macOS packaging is documented but not fully validated on this Windows host.

From the package directory:

```bash
sh scripts/install-mac.sh "$HOME/Applications/youku-downloader"
```

Start:

```bash
"$HOME/Applications/youku-downloader/start-youku-downloader.sh"
```

Verify:

```bash
curl http://127.0.0.1:9210/status
```

Uninstall:

```bash
sh scripts/uninstall-mac.sh "$HOME/Applications/youku-downloader"
```

macOS limitations to address before a polished public release:

- no `.app`, LaunchAgent, codesigning, or notarization yet;
- Node.js 18+ must be installed by the user;
- `ffmpeg` should be installed separately, for example through Homebrew, if MP4 remuxing is desired.

### Chrome extension connection

Load the packaged `extension/` directory in Chrome developer mode. The extension calls `http://127.0.0.1:9210`, so the downloader should be started on the default port for the extension to connect without changes.

Validated install checks:

- `scripts/install-win.ps1` parses with PowerShell and installs a local launcher.
- `scripts/install-mac.sh` passes shell syntax checking and creates an executable launcher when run under the available shell.
- `npm run package:verify` installs the packaged downloader to a temporary directory, starts the launcher, verifies `/status`, runs uninstall, and verifies the install directory was removed.

## CI coverage

`.github/workflows/test.yml` runs the stable release gates on Node.js 18 and 20 across Ubuntu and Windows:

- dependency install through `npm ci`;
- unit tests;
- integration tests;
- E2E tests with ffmpeg installed;
- build;
- coverage generation.

The CI additionally runs the heavier release checks on Node.js 20:

- `npm run package:verify` on Ubuntu and Windows;
- `npm run test:extension` on Ubuntu under `xvfb-run` after installing the Playwright Chromium browser.

This keeps the package and extension smoke tests covered while avoiding a full browser-extension matrix on every OS/version combination.

## Latest local validation

Run on Windows from the repository root on 2026-05-25:

| Command | Result |
| --- | --- |
| `npm run build` | Passed. Built `dist/downloader/youku-downloader.js` and copied `dist/extension`. |
| `npm run verify` | Passed. Unit: 12 files / 231 tests. Integration: 6 files / 30 tests. Build completed. |
| `npm run package:verify` | Passed. Created `dist/package/youku-downloader`, installed to a temp directory, launched the packaged Windows launcher, verified `GET /status`, ran uninstall, and confirmed the install directory was removed. |
| `npm run test:extension` | Passed. 3 Playwright tests loaded the MV3 extension popup, checked disconnected/connected states, submitted direct and HLS tasks, rendered polling/error data, and canceled a task. |
| `npm run test:e2e` | Passed. 3 files / 9 tests covering direct download, HLS, AES-128 HLS, ffmpeg MP4 output, TS fallback, and stable task error codes. |

## Remaining distribution risks

- Single-binary distribution is deferred. Node SEA is the likely future direction if the project needs "no Node installed" later.
- ffmpeg is still external. Bundling ffmpeg would add large platform-specific binaries and release/licensing work.
- Windows startup is a launcher script, not a Windows Service or tray app.
- macOS startup is a shell launcher, not a signed `.app`.

## Encoding check

A UTF-8 fatal decoder check covered project text files (`.js`, `.json`, `.md`, `.html`, `.css`, `.ps1`, `.sh`) outside generated/dependency folders. Result: no invalid UTF-8 and no replacement characters. Mojibake observed in some PowerShell command output is a terminal display risk, not confirmed source corruption, so no broad rewrite was done.
