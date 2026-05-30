import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { VERSION } from '../shared/constants.js';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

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

function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : null;
      server.close(() => resolvePort(port));
    });
  });
}

async function waitForStatus(port, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/status`);
      if (response.ok) return response.json();
      lastError = new Error(`HTTP ${response.status}`);
    } catch (err) {
      lastError = err;
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 250));
  }
  throw lastError || new Error('Timed out waiting for /status');
}

async function main() {
  run(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'package']);

  const packageRoot = join(rootDir, 'dist', 'package', 'youku-downloader');
  const extensionManifest = join(packageRoot, 'extension', 'manifest.json');
  if (!existsSync(extensionManifest)) {
    throw new Error(`Missing packaged extension manifest: ${extensionManifest}`);
  }

  const tempRoot = await mkdtemp(join(tmpdir(), 'youku-package-'));
  const installDir = join(tempRoot, 'install');
  const outputDir = join(tempRoot, 'downloads');
  const port = await getFreePort();
  let child;

  async function stopChild() {
    if (!child || child.killed) return;
    if (process.platform === 'win32') {
      spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      child.kill('SIGTERM');
    }
    await new Promise((resolveExit) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolveExit();
        return;
      }
      const timeout = setTimeout(resolveExit, 2000);
      child.once('exit', () => {
        clearTimeout(timeout);
        resolveExit();
      });
    });
    child = null;
  }

  try {
    if (process.platform === 'win32') {
      run('powershell.exe', [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        join(packageRoot, 'scripts', 'install-win.ps1'),
        '-TargetDir',
        installDir,
        '-OutputDir',
        outputDir,
      ]);
      const launcher = join(installDir, 'start-youku-downloader.cmd');
      child = spawn('cmd.exe', ['/d', '/c', launcher, '--port', String(port)], {
        cwd: installDir,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } else {
      run('sh', [join(packageRoot, 'scripts', 'install-mac.sh'), installDir], {
        env: { ...process.env, YOUKU_DOWNLOADER_OUTPUT_DIR: outputDir },
      });
      child = spawn(join(installDir, 'start-youku-downloader.sh'), ['--port', String(port)], {
        cwd: installDir,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    }

    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });

    let status;
    try {
      status = await waitForStatus(port);
    } catch (err) {
      if (stdout.trim()) {
        console.log(`Launcher stdout:\n${stdout.trim()}`);
      }
      if (stderr.trim()) {
        console.log(`Launcher stderr:\n${stderr.trim()}`);
      }
      throw err;
    }
    if (!status || status.version !== VERSION || !status.config) {
      throw new Error(`Unexpected /status response: ${JSON.stringify(status)}`);
    }
    console.log(`Packaged launcher started and /status responded on port ${port}.`);
    console.log(`Packaged extension present: ${extensionManifest}`);
    if (stderr.trim()) {
      console.log(`Launcher stderr:\n${stderr.trim()}`);
    }

    await stopChild();

    if (process.platform === 'win32') {
      run('powershell.exe', [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        join(packageRoot, 'scripts', 'uninstall-win.ps1'),
        '-TargetDir',
        installDir,
      ]);
    } else {
      run('sh', [join(packageRoot, 'scripts', 'uninstall-mac.sh'), installDir]);
    }

    if (existsSync(installDir)) {
      throw new Error(`Uninstall did not remove install directory: ${installDir}`);
    }
    console.log(`Packaged uninstall removed install directory: ${installDir}`);
  } finally {
    await stopChild();
    await rm(tempRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
