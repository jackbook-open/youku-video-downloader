import { accessSync, existsSync, mkdirSync } from 'node:fs';
import { constants as fsConstants } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { spawn } from 'node:child_process';

export function ensureWritableDirectory(dir) {
  if (typeof dir !== 'string' || dir.trim().length === 0) {
    throw new Error('下载目录必须是非空路径');
  }
  const resolved = resolve(dir);
  mkdirSync(resolved, { recursive: true });
  accessSync(resolved, fsConstants.W_OK);
  return resolved;
}

export function getFolderForTask(task, fallbackDir) {
  if (task?.outputPath) return dirname(task.outputPath);
  if (task?.outputDir) return task.outputDir;
  return fallbackDir;
}

export function openLocalPath(targetPath, { select = false } = {}) {
  if (typeof targetPath !== 'string' || targetPath.trim().length === 0) {
    throw new Error('打开路径不能为空');
  }

  const resolved = resolve(targetPath);
  const isWindows = process.platform === 'win32';
  const isMac = process.platform === 'darwin';

  if (select && existsSync(resolved)) {
    if (isWindows) {
      return launch('explorer.exe', [`/select,${resolved}`]);
    }
    if (isMac) {
      return launch('open', ['-R', resolved]);
    }
  }

  if (isWindows) return launch('explorer.exe', [resolved]);
  if (isMac) return launch('open', [resolved]);
  return launch('xdg-open', [resolved]);
}

function launch(command, args) {
  const child = spawn(command, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
  return { command, args };
}
