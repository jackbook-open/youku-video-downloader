/**
 * TS 分片合并器
 *
 * 职责：
 * - 按顺序将多个 TS 分片流式拼接为单个文件（默认输出 .ts）
 * - 自动创建输出目录
 * - 可选清理源分片（全部合并成功后）
 * - 进度回调（每分片写入完成触发）
 * - AbortSignal 取消支持（取消后清理半成品输出）
 *
 * 为什么用「拼接 TS + 后续 ffmpeg -c copy 转封装」而非直接用 concat demuxer？
 * - 单文件 TS 便于断点续传诊断 / 失败重试 / 上传分析
 * - ffmpeg 对单文件 TS 的转封装鲁棒性高于多文件列表
 * - 合并过程不依赖 ffmpeg，单元测试可独立验证
 *
 * 使用示例：
 * ```js
 * await mergeSegments(
 *   ['seg_0.ts', 'seg_1.ts', 'seg_2.ts'],
 *   'out/full.ts',
 *   { cleanup: true, onProgress: (p) => console.log(p) },
 * );
 * ```
 *
 * @module merger
 */

import { createReadStream } from 'node:fs';
import { mkdir, open, stat, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';

/**
 * @typedef {Object} MergeProgress
 * @property {number} index - 当前刚写完的分片索引（0-based）
 * @property {number} total - 分片总数
 * @property {number} bytes - 累计写入字节数
 */

/**
 * @typedef {Object} MergeOptions
 * @property {boolean}        [cleanup=false]       - 合并成功后删除源分片
 * @property {(p: MergeProgress) => void} [onProgress] - 每分片写入完成回调（异常会被吞掉）
 * @property {AbortSignal}    [signal]              - 取消信号
 */

/**
 * @typedef {Object} MergeResult
 * @property {string} outputPath - 输出文件路径
 * @property {number} size       - 输出文件大小（字节）
 * @property {number} count      - 合并的分片数
 */

/**
 * 按顺序合并多个分片为单个文件。
 *
 * @param {string[]} segmentFiles
 * @param {string} outputPath
 * @param {MergeOptions} [options]
 * @returns {Promise<MergeResult>}
 */
export async function mergeSegments(segmentFiles, outputPath, options = {}) {
  // ---- 参数校验 ----
  if (!Array.isArray(segmentFiles)) {
    throw new TypeError('mergeSegments: segmentFiles must be an array');
  }
  if (segmentFiles.length === 0) {
    throw new Error('mergeSegments: segmentFiles is empty, no segments to merge');
  }
  if (typeof outputPath !== 'string' || outputPath.length === 0) {
    throw new TypeError('mergeSegments: outputPath must be a non-empty string');
  }

  const { cleanup = false, onProgress, signal } = options;

  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  // ---- 确保输出目录存在 ----
  await mkdir(dirname(outputPath), { recursive: true });

  // ---- 流式合并 ----
  // 使用 FileHandle 而非 WriteStream：避免 pipe/destroy 的异步错误传播问题，
  // 每次 fh.write 的错误都能通过 await 精确捕获，不会泄漏到 process 'uncaughtException'。
  const fh = await open(outputPath, 'w');
  let bytes = 0;
  let aborted = false;

  const onAbort = () => {
    aborted = true;
  };
  signal?.addEventListener?.('abort', onAbort, { once: true });

  try {
    for (let i = 0; i < segmentFiles.length; i++) {
      if (signal?.aborted || aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      const file = segmentFiles[i];
      const readStream = createReadStream(file);
      let segBytes = 0;

      try {
        for await (const chunk of readStream) {
          if (signal?.aborted || aborted) {
            throw new DOMException('Aborted', 'AbortError');
          }
          await fh.write(chunk);
          segBytes += chunk.length;
        }
      } finally {
        if (!readStream.destroyed) readStream.destroy();
      }

      bytes += segBytes;

      // 进度回调（吞掉用户异常，避免影响合并主流程）
      if (onProgress) {
        try {
          onProgress({ index: i, total: segmentFiles.length, bytes });
        } catch {
          // ignore
        }
      }
    }

    await fh.close();

    // ---- 可选清理源文件 ----
    if (cleanup) {
      await Promise.all(
        segmentFiles.map((f) => unlink(f).catch(() => {})),
      );
    }

    const finalSize = (await stat(outputPath)).size;
    return {
      outputPath,
      size: finalSize,
      count: segmentFiles.length,
    };
  } catch (err) {
    // 失败时清理半成品输出，避免误以为合并成功
    await fh.close().catch(() => {});
    await unlink(outputPath).catch(() => {});
    throw err;
  } finally {
    signal?.removeEventListener?.('abort', onAbort);
  }
}
