import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const packageRoot = join(rootDir, 'dist', 'package', 'youku-downloader');

function run(command, args, options = {}) {
  const isWindowsNpm = process.platform === 'win32' && command === 'npm.cmd';
  const result = spawnSync(isWindowsNpm ? 'cmd.exe' : command, isWindowsNpm ? ['/d', '/s', '/c', ['npm', ...args].join(' ')] : args, {
    cwd: rootDir,
    stdio: 'inherit',
    ...options,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed with exit code ${result.status}`);
  }
}

await run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build']);

await rm(packageRoot, { recursive: true, force: true });
await mkdir(packageRoot, { recursive: true });

await cp(join(rootDir, 'dist', 'downloader'), join(packageRoot, 'downloader'), { recursive: true });
await cp(join(rootDir, 'dist', 'extension'), join(packageRoot, 'extension'), { recursive: true });
await cp(join(rootDir, 'scripts', 'install-win.ps1'), join(packageRoot, 'scripts', 'install-win.ps1'), { recursive: true });
await cp(join(rootDir, 'scripts', 'install-mac.sh'), join(packageRoot, 'scripts', 'install-mac.sh'), { recursive: true });
await cp(join(rootDir, 'scripts', 'uninstall-win.ps1'), join(packageRoot, 'scripts', 'uninstall-win.ps1'), { recursive: true });
await cp(join(rootDir, 'scripts', 'uninstall-mac.sh'), join(packageRoot, 'scripts', 'uninstall-mac.sh'), { recursive: true });

await writeFile(
  join(packageRoot, 'README.txt'),
  [
    'Youku downloader v2 distributable package',
    '',
    'Contents:',
    '  downloader/  Node bundle for the local HTTP downloader service',
    '  extension/   Chrome extension that connects to http://127.0.0.1:9210',
    '  scripts/     Install and uninstall helpers',
    '',
    'Requirements:',
    '  Node.js 18 or newer is still required.',
    '  ffmpeg is optional for startup, recommended for MP4 remuxing.',
    '  Without ffmpeg, HLS downloads can fall back to merged TS output.',
    '',
    'Windows install:',
    '  powershell -ExecutionPolicy Bypass -File scripts\\install-win.ps1',
    '  %LOCALAPPDATA%\\YoukuDownloader\\start-youku-downloader.cmd',
    '  curl.exe http://127.0.0.1:9210/status',
    '',
    'Windows stop:',
    '  Press Ctrl+C in the downloader console window.',
    '',
    'Windows uninstall:',
    '  powershell -ExecutionPolicy Bypass -File scripts\\uninstall-win.ps1',
    '',
    'macOS install:',
    '  sh scripts/install-mac.sh "$HOME/Applications/youku-downloader"',
    '  "$HOME/Applications/youku-downloader/start-youku-downloader.sh"',
    '  curl http://127.0.0.1:9210/status',
    '',
    'macOS stop:',
    '  Press Ctrl+C in the downloader terminal.',
    '',
    'macOS uninstall:',
    '  sh scripts/uninstall-mac.sh "$HOME/Applications/youku-downloader"',
    '',
    'Chrome extension:',
    '  Open chrome://extensions, enable Developer mode, and load the extension/ directory.',
    '  The extension defaults to http://127.0.0.1:9210.',
    '',
    'Default locations:',
    '  Windows install: %LOCALAPPDATA%\\YoukuDownloader',
    '  Windows downloads: package-local downloads/ unless -OutputDir is provided',
    '  Config/logs: %USERPROFILE%\\.youku-downloader',
    '  macOS install: path passed to scripts/install-mac.sh',
    '  macOS config/logs: ~/.youku-downloader',
    '',
    'Current limits:',
    '  This is not a single .exe or .app.',
    '  macOS has no .app, LaunchAgent, codesigning, or notarization yet.',
    '',
  ].join('\n'),
  'utf8',
);

console.log(`Packaged local distributable: ${packageRoot}`);
