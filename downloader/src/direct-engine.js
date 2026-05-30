/**
 * 直链下载引擎
 *
 * 职责：
 * - 通过 HTTP GET 拉取目标 URL 流式写入输出文件
 * - 进度回调（基于 Content-Length 百分比）
 * - AbortSignal 取消支持（取消后清理半成品）
 * - HTTP 错误 / 网络错误明确抛错
 * - 文件名冲突时自动加后缀（不覆盖已有文件）
 * - 请求头透传（用于 Referer / Cookie / User-Agent 鉴权）
 *
 * 使用示例：
 * ```js
 * const engine = new DirectEngine();
 * const result = await engine.execute(task, onProgress, signal);
 * // → { outputPath, fileSize }
 * ```
 *
 * @module direct-engine
 */

import { createWriteStream } from 'node:fs';
import { access, mkdir, stat, unlink } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { dirname, extname, join } from 'node:path';

/**
 * @typedef {Object} DirectExecuteResult
 * @property {string} outputPath
 * @property {number} fileSize
 */

/**
 * 路径是否存在。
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
 * 如 `name (1).mp4` 已存在，继续尝试 `name (2).mp4` ……
 * @param {string} dir
 * @param {string} filename
 */
async function resolveUniquePath(dir, filename) {
  const first = join(dir, filename);
  if (!(await exists(first))) return first;

  const ext = extname(filename);
  const base = ext ? filename.slice(0, -ext.length) : filename;
  for (let i = 1; i < 1000; i++) {
    const candidate = join(dir, `${base} (${i})${ext}`);
    if (!(await exists(candidate))) return candidate;
  }
  // 兜底：加时间戳
  return join(dir, `${base}_${Date.now()}${ext}`);
}

export class DirectEngine {
  /**
   * @param {Object} [options]
   * @param {typeof fetch} [options.fetchImpl=fetch] - 可注入的 fetch（方便测试）
   * @param {number} [options.progressIntervalMs=200] - 进度回调节流间隔
   */
  constructor(options = {}) {
    this.fetchImpl = options.fetchImpl || fetch;
    this.progressIntervalMs = options.progressIntervalMs ?? 200;
  }

  /**
   * 执行直链下载。
   *
   * @param {Object} task - 任务对象快照
   * @param {(patch: Object) => void} onProgress - 进度回调
   * @param {AbortSignal} [signal]
   * @returns {Promise<DirectExecuteResult>}
   */
  async execute(task, onProgress, signal) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const outputDir = task.outputDir;
    const filename = task.filename;
    if (!outputDir) throw new Error('DirectEngine.execute: task.outputDir is required');
    if (!filename) throw new Error('DirectEngine.execute: task.filename is required');

    await mkdir(outputDir, { recursive: true });

    // 解析最终路径（避免覆盖已有文件）
    const outputPath = await resolveUniquePath(outputDir, filename);

    // 发请求
    const res = await this.fetchImpl(task.url, {
      headers: task.headers || {},
      signal,
    });

    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}: ${res.statusText || 'request failed'}`);
      err.status = res.status;
      err.code = res.status === 401 ? 'AUTH_EXPIRED' : res.status === 403 ? 'HTTP_FORBIDDEN' : res.status === 404 ? 'HTTP_NOT_FOUND' : 'NETWORK_ERROR';
      throw err;
    }

    const total = Number(res.headers.get('content-length') || 0);
    let downloaded = 0;
    let lastReport = 0;

    const report = (patch) => {
      if (typeof onProgress !== 'function') return;
      try { onProgress(patch); } catch { /* ignore */ }
    };

    // 初始进度
    report({ percent: 0, segments: { total: 1, done: 0, failed: 0 } });

    // 确保目录存在（resolveUniquePath 的 dirname 可能不等于 outputDir）
    await mkdir(dirname(outputPath), { recursive: true });

    const writer = createWriteStream(outputPath);
    const webStream = res.body;
    if (!webStream) {
      writer.end();
      await unlink(outputPath).catch(() => {});
      throw new Error('DirectEngine: 响应体为空');
    }

    // Web ReadableStream -> Node Readable，并在过程中统计字节
    const nodeReadable = Readable.fromWeb(webStream);

    nodeReadable.on('data', (chunk) => {
      downloaded += chunk.length;
      const now = Date.now();
      if (now - lastReport >= this.progressIntervalMs) {
        lastReport = now;
        const percent = total > 0 ? Math.min(99, Math.floor((downloaded / total) * 100)) : 0;
        report({ percent, fileSize: total || downloaded });
      }
    });

    try {
      await pipeline(nodeReadable, writer, { signal });
    } catch (err) {
      // 失败清理
      await unlink(outputPath).catch(() => {});
      if (err?.name === 'AbortError' || signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      throw err;
    }

    const finalSize = (await stat(outputPath)).size;
    // 终态进度
    report({
      percent: 100,
      fileSize: finalSize,
      outputPath,
      segments: { total: 1, done: 1, failed: 0 },
    });

    return { outputPath, fileSize: finalSize };
  }
}
