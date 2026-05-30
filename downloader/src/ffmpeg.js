/**
 * ffmpeg 封装
 *
 * 职责：
 * - 检测 ffmpeg 是否可用并读取版本号
 * - 将单个 TS 文件转封装为 MP4（-c copy + faststart）
 * - 使用 concat demuxer 合并多个 TS 并转封装
 * - 从 stderr 解析 time= 字段，计算进度百分比
 * - 支持 AbortSignal 取消、超时、kill()
 *
 * 设计要点：
 * - 不做重编码（-c copy），只做容器转换，CPU 开销极低
 * - 默认超时 10 分钟，大文件或慢盘场景可调
 * - stderr 仅保留最近 MAX_STDERR_LINES 行用于错误上报，避免内存膨胀
 * - concat 文件列表写入临时文件，成功/失败后一律清理
 *
 * 使用示例：
 * ```js
 * const info = await FFmpeg.detect();
 * if (!info.available) throw new Error('ffmpeg 不可用');
 *
 * const ff = new FFmpeg();
 * await ff.concatAndConvert(
 *   ['seg_0.ts', 'seg_1.ts'],
 *   'out.mp4',
 *   { totalDuration: 120, onProgress: (p) => console.log(p.percent) },
 * );
 * ```
 *
 * @module ffmpeg
 */

import { spawn } from 'node:child_process';
import { access, unlink, writeFile } from 'node:fs/promises';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

/** 默认超时：10 分钟。 */
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;

/** stderr 最多保留的行数，用于失败时附带诊断信息。 */
const MAX_STDERR_LINES = 20;

/** stderr 中 time=HH:MM:SS.ms 的匹配正则。 */
const TIME_RE = /time=(\d{1,2}):(\d{2}):(\d{2}(?:\.\d+)?)/;

/** ffmpeg 版本行匹配：ffmpeg version X.Y.Z[-suffix] ... */
const VERSION_RE = /ffmpeg version (\S+)/i;

/**
 * @typedef {Object} FFmpegInfo
 * @property {boolean} available
 * @property {string|null} version
 * @property {string} path
 * @property {string} [error]
 */

/**
 * @typedef {Object} Progress
 * @property {number} currentTime - 当前已处理秒数
 * @property {number} percent     - 完成比例 [0, 1]（无 totalDuration 时为 0）
 */

/**
 * @typedef {Object} ConvertOptions
 * @property {number} [totalDuration]           - 总时长（秒），用于计算 percent
 * @property {(p: Progress) => void} [onProgress] - 进度回调
 * @property {AbortSignal} [signal]             - 取消信号
 * @property {number} [timeout=600000]          - 超时时间（ms），默认 10 分钟
 */

/**
 * 文件是否存在且可读。
 * @param {string} p
 */
async function exists(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * 将 HH:MM:SS(.ms) 转为秒数。
 * @param {string} h
 * @param {string} m
 * @param {string} s
 */
function hmsToSeconds(h, m, s) {
  return Number(h) * 3600 + Number(m) * 60 + Number(s);
}

export class FFmpeg {
  /**
   * @param {string} [ffmpegPath='ffmpeg']
   */
  constructor(ffmpegPath = 'ffmpeg') {
    this.path = ffmpegPath;
    /** @type {import('node:child_process').ChildProcess | null} */
    this.process = null;
  }

  /**
   * 检测 ffmpeg 是否可用。
   *
   * @param {string} [customPath='ffmpeg']
   * @returns {Promise<FFmpegInfo>}
   */
  static detect(customPath = 'ffmpeg') {
    return new Promise((resolve) => {
      const proc = spawn(customPath, ['-version'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });

      let out = '';
      const onData = (buf) => {
        out += buf.toString('utf8');
      };
      proc.stdout?.on('data', onData);
      proc.stderr?.on('data', onData);

      proc.on('error', (err) => {
        resolve({
          available: false,
          version: null,
          path: customPath,
          error: err.message,
        });
      });

      proc.on('close', (code) => {
        if (code !== 0) {
          resolve({
            available: false,
            version: null,
            path: customPath,
            error: `ffmpeg exit code ${code}`,
          });
          return;
        }
        const m = out.match(VERSION_RE);
        resolve({
          available: true,
          version: m ? m[1] : null,
          path: customPath,
        });
      });
    });
  }

  /**
   * 终止正在运行的 ffmpeg 进程。
   * @param {NodeJS.Signals} [signal='SIGTERM']
   */
  kill(signal = 'SIGTERM') {
    if (this.process && !this.process.killed) {
      try {
        this.process.kill(signal);
      } catch {
        // ignore
      }
    }
  }

  /**
   * 单文件转封装为 MP4（-c copy + faststart）。
   *
   * @param {string} inputPath
   * @param {string} outputPath
   * @param {ConvertOptions} [options]
   */
  async convertToMp4(inputPath, outputPath, options = {}) {
    if (!inputPath || typeof inputPath !== 'string') {
      throw new TypeError('convertToMp4: inputPath must be a non-empty string');
    }
    if (!outputPath || typeof outputPath !== 'string') {
      throw new TypeError('convertToMp4: outputPath must be a non-empty string');
    }

    if (!(await exists(inputPath))) {
      const err = new Error(`convertToMp4: input not found: ${inputPath}`);
      err.code = 'ENOENT';
      throw err;
    }

    const args = [
      '-y',
      '-i', inputPath,
      '-c', 'copy',
      '-movflags', '+faststart',
      outputPath,
    ];

    return this._run(args, options);
  }

  /**
   * 使用 concat demuxer 将多个 TS 合并并转封装为 MP4。
   *
   * @param {string[]} segmentFiles
   * @param {string} outputPath
   * @param {ConvertOptions} [options]
   */
  async concatAndConvert(segmentFiles, outputPath, options = {}) {
    if (!Array.isArray(segmentFiles) || segmentFiles.length === 0) {
      throw new Error('concatAndConvert: segmentFiles is empty, no segments to convert');
    }
    if (!outputPath || typeof outputPath !== 'string') {
      throw new TypeError('concatAndConvert: outputPath must be a non-empty string');
    }

    // 生成 concat 列表文件
    const listDir = await mkdtemp(join(tmpdir(), 'ffmpeg-concat-'));
    const listPath = join(listDir, `list-${randomUUID()}.txt`);
    const content = segmentFiles
      .map((f) => `file '${f.replace(/'/g, "'\\''")}'`)
      .join('\n') + '\n';
    await writeFile(listPath, content, 'utf8');

    const args = [
      '-y',
      '-f', 'concat',
      '-safe', '0',
      '-i', listPath,
      '-c', 'copy',
      '-movflags', '+faststart',
      outputPath,
    ];

    try {
      return await this._run(args, options);
    } finally {
      // 无论成功失败都清理列表文件
      await unlink(listPath).catch(() => {});
      // 清理临时目录（ENOTEMPTY 时忽略）
      const { rm } = await import('node:fs/promises');
      await rm(listDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  /**
   * 运行 ffmpeg 并处理 stderr、超时、取消。
   * @param {string[]} args
   * @param {ConvertOptions} options
   */
  _run(args, options = {}) {
    const {
      totalDuration,
      onProgress,
      signal,
      timeout = DEFAULT_TIMEOUT_MS,
    } = options;

    if (signal?.aborted) {
      return Promise.reject(new DOMException('Aborted', 'AbortError'));
    }

    return new Promise((resolve, reject) => {
      let proc;
      try {
        proc = spawn(this.path, args, {
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });
      } catch (err) {
        reject(err);
        return;
      }
      this.process = proc;

      /** @type {string[]} */
      const stderrLines = [];
      let stderrBuf = '';
      let settled = false;

      const finish = (err, result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener?.('abort', onAbort);
        this.process = null;
        if (err) reject(err);
        else resolve(result);
      };

      // stderr 处理：按行分片、提取 time=、保留尾部行
      proc.stderr?.on('data', (buf) => {
        stderrBuf += buf.toString('utf8');
        let idx;
        while ((idx = stderrBuf.search(/[\r\n]/)) >= 0) {
          const line = stderrBuf.slice(0, idx);
          stderrBuf = stderrBuf.slice(idx + 1);
          if (!line) continue;
          stderrLines.push(line);
          if (stderrLines.length > MAX_STDERR_LINES) stderrLines.shift();

          const m = line.match(TIME_RE);
          if (m && onProgress) {
            const currentTime = hmsToSeconds(m[1], m[2], m[3]);
            const percent = totalDuration > 0
              ? Math.min(1, currentTime / totalDuration)
              : 0;
            try {
              onProgress({ currentTime, percent });
            } catch {
              // ignore
            }
          }
        }
      });

      proc.on('error', (err) => {
        finish(err);
      });

      proc.on('close', (code, sigName) => {
        if (sigName || proc.killed) {
          if (signal?.aborted) {
            finish(new DOMException('Aborted', 'AbortError'));
          } else if (timedOut) {
            finish(Object.assign(new Error(`ffmpeg timeout after ${timeout}ms`), { code: 'TIMEOUT' }));
          } else {
            finish(Object.assign(new Error(`ffmpeg killed by ${sigName || 'signal'}`), {
              stderr: stderrLines.join('\n'),
            }));
          }
          return;
        }
        if (code === 0) {
          finish(null, { code: 0, stderr: stderrLines.join('\n') });
          return;
        }
        const tail = stderrLines.join('\n');
        const err = new Error(
          `ffmpeg exit code ${code}\n${tail.slice(-2000)}`,
        );
        err.exitCode = code;
        err.stderr = tail;
        finish(err);
      });

      // 取消 & 超时
      const onAbort = () => {
        if (proc && !proc.killed) proc.kill('SIGKILL');
      };
      signal?.addEventListener?.('abort', onAbort, { once: true });

      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        if (proc && !proc.killed) proc.kill('SIGKILL');
      }, timeout);
    });
  }
}
