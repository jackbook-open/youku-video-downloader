/**
 * HLS 分片下载器
 *
 * 职责：
 * - 并发下载分片（信号量控制）
 * - 自动重试（指数退避，区分可重试 / 不可重试错误）
 * - 进度回调（已完成 / 总数 / 速度 / ETA）
 * - 取消支持（AbortSignal 传播，失败或取消后清理临时文件）
 *
 * 分片文件命名：{outputDir}/seg_{index}.ts
 */

import { writeFile, unlink, mkdir } from 'node:fs/promises';
import { join } from 'node:path';

/** @typedef {import('../../shared/m3u8-parser.js').Segment} Segment */

/**
 * @typedef {Object} Progress
 * @property {number} done           - 已完成的分片数
 * @property {number} total          - 分片总数
 * @property {number} bytes          - 已下载字节数
 * @property {number} speed          - 平均速度（bytes/s）
 * @property {number} eta            - 剩余时间（秒，Infinity 表示不可知）
 * @property {number} currentSegment - 最近完成的分片序号
 */

/**
 * @typedef {Object} DownloadResult
 * @property {boolean}  success - 是否全部下载成功
 * @property {string[]} files   - 成功分片的输出路径（按输入顺序，含失败项对应的 null）
 * @property {number[]} failed  - 失败分片的索引列表
 */

/**
 * 不可重试的 HTTP 状态码（客户端永久错误）。
 */
const NON_RETRIABLE_STATUS = new Set([400, 401, 403, 404, 410, 451]);

/**
 * 判断错误是否可重试。
 * @param {unknown} err
 * @returns {boolean}
 */
function isRetriable(err) {
  if (!err || typeof err !== 'object') return true;
  if (err.name === 'AbortError') return false;
  if (typeof err.status === 'number' && NON_RETRIABLE_STATUS.has(err.status)) return false;
  return true;
}

/**
 * Sleep，可被 AbortSignal 打断。
 * @param {number} ms
 * @param {AbortSignal} [signal]
 */
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

export class SegmentDownloader {
  /**
   * @param {Object} [options]
   * @param {number} [options.concurrency=5]
   * @param {number} [options.retryCount=3]   - 失败后的重试次数（不含首次请求）
   * @param {number} [options.retryDelay=500] - 首次重试延迟（ms），指数退避
   * @param {number} [options.timeout=30000]  - 单次请求超时（ms）
   * @param {Object<string,string>} [options.headers={}]
   * @param {string} options.outputDir        - 分片输出目录（必填）
   */
  constructor(options = {}) {
    this.concurrency = Math.max(1, options.concurrency || 5);
    this.retryCount = Math.max(0, options.retryCount ?? 3);
    this.retryDelay = Math.max(0, options.retryDelay ?? 500);
    this.timeout = Math.max(1, options.timeout || 30000);
    this.headers = { ...(options.headers || {}) };
    this.outputDir = options.outputDir;
    if (!this.outputDir) {
      throw new Error('SegmentDownloader: outputDir is required');
    }
  }

  /**
   * 下载所有分片。
   *
   * @param {Segment[]} segments
   * @param {(progress: Progress) => void} [onProgress]
   * @param {AbortSignal} [signal]
   * @returns {Promise<DownloadResult>}
   */
  async download(segments, onProgress, signal) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    await mkdir(this.outputDir, { recursive: true });

    const total = segments.length;
    const files = new Array(total).fill(null);
    const failed = [];
    let done = 0;
    let bytes = 0;
    const startedAt = Date.now();

    const emitProgress = (currentSegment) => {
      if (typeof onProgress !== 'function') return;
      const elapsedMs = Math.max(1, Date.now() - startedAt);
      const speed = (bytes * 1000) / elapsedMs;
      let eta = Infinity;
      if (done > 0 && done < total) {
        const remaining = total - done;
        const perSegMs = elapsedMs / done;
        eta = (remaining * perSegMs) / 1000;
      } else if (done >= total) {
        eta = 0;
      }
      onProgress({ done, total, bytes, speed, eta, currentSegment });
    };

    // 队列游标 + 信号量
    let cursor = 0;
    const workers = [];
    const workerCount = Math.min(this.concurrency, total);

    /** @type {(err: Error) => void} */
    let rejectAll;
    const allDone = new Promise((resolve, reject) => {
      rejectAll = reject;
      let finished = 0;

      const worker = async () => {
        while (true) {
          if (signal?.aborted) return;
          const index = cursor++;
          if (index >= total) return;

          const seg = segments[index];
          const outputPath = join(this.outputDir, `seg_${index}.ts`);
          try {
            const buf = await this.#downloadWithRetry(seg, signal);
            if (signal?.aborted) return;
            await writeFile(outputPath, buf);
            files[index] = outputPath;
            bytes += buf.byteLength;
            done++;
            emitProgress(seg.sequence);
          } catch (err) {
            if (err?.name === 'AbortError' || signal?.aborted) {
              return;
            }
            failed.push(index);
            done++;
            emitProgress(seg.sequence);
          }
        }
      };

      const onFinish = () => {
        finished++;
        if (finished >= workerCount) resolve();
      };

      for (let i = 0; i < workerCount; i++) {
        workers.push(worker().finally(onFinish));
      }

      if (workerCount === 0) resolve();
    });

    const onExternalAbort = () => rejectAll(new DOMException('Aborted', 'AbortError'));
    signal?.addEventListener?.('abort', onExternalAbort, { once: true });

    try {
      await allDone;
    } catch (err) {
      // 取消时清理已写入的分片
      await Promise.allSettled(workers);
      await this.#cleanupFiles(files);
      throw err;
    } finally {
      signal?.removeEventListener?.('abort', onExternalAbort);
    }

    return {
      success: failed.length === 0,
      files,
      failed: failed.sort((a, b) => a - b),
    };
  }

  /**
   * 带重试的单分片下载。
   * @param {Segment} segment
   * @param {AbortSignal} [signal]
   */
  async #downloadWithRetry(segment, signal) {
    let lastErr;
    for (let attempt = 0; attempt <= this.retryCount; attempt++) {
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      try {
        return await this.#fetchSegment(segment.url, signal);
      } catch (err) {
        lastErr = err;
        if (err?.name === 'AbortError') throw err;
        if (!isRetriable(err)) throw err;
        if (attempt >= this.retryCount) break;

        const delay = this.retryDelay * Math.pow(2, attempt);
        await sleep(delay, signal);
      }
    }
    throw lastErr;
  }

  /**
   * 执行单次 HTTP 请求，支持超时 + 外部取消。
   * @param {string} url
   * @param {AbortSignal} [externalSignal]
   */
  async #fetchSegment(url, externalSignal) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeout);
    const onExternalAbort = () => controller.abort();
    externalSignal?.addEventListener?.('abort', onExternalAbort, { once: true });

    try {
      const res = await fetch(url, {
        headers: this.headers,
        signal: controller.signal,
      });

      if (!res.ok) {
        const err = new Error(`HTTP ${res.status}: ${res.statusText}`);
        err.status = res.status;
        err.code = res.status === 401 ? 'AUTH_EXPIRED' : res.status === 403 ? 'HTTP_FORBIDDEN' : res.status === 404 ? 'HTTP_NOT_FOUND' : 'NETWORK_ERROR';
        throw err;
      }

      const buf = Buffer.from(await res.arrayBuffer());
      return buf;
    } catch (err) {
      // 超时 / 外部取消的 AbortError 需要区分
      if (err?.name === 'AbortError') {
        if (externalSignal?.aborted) {
          throw err;
        }
        // 超时
        const timeoutErr = new Error(`Request timeout after ${this.timeout}ms`);
        timeoutErr.code = 'TIMEOUT';
        throw timeoutErr;
      }
      throw err;
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener?.('abort', onExternalAbort);
    }
  }

  /**
   * 删除已下载的临时文件（取消时清理）。
   * @param {(string|null)[]} files
   */
  async #cleanupFiles(files) {
    await Promise.allSettled(
      files.filter(Boolean).map((p) => unlink(p).catch(() => {}))
    );
  }
}
