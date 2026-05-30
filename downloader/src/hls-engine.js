/**
 * HLS 下载引擎
 *
 * 串联阶段 2~4 的所有组件，完成从 m3u8 → MP4 的完整流程：
 *
 *   1. 拉取并解析 m3u8
 *   2. 若是 Master Playlist → 选择清晰度子流 → 重新拉取解析
 *   3. 非直播 / 非空检查
 *   4. 创建临时工作目录 <outputDir>/.tmp-<taskId>
 *   5. 并发下载 segments           （进度 0-70%）
 *   6. 若加密 → 逐片 AES-128 解密（进度 70-75%）
 *   7. 合并 TS 为单文件             （进度 75-85%，status=merging）
 *   8. ffmpeg 转封装 MP4            （进度 85-98%，status=converting）
 *      - ffmpeg 不可用时降级输出 .ts
 *   9. 移动到最终路径                （进度 98-100%）
 *  10. 清理临时目录
 *
 * 设计要点：
 * - 每个子步骤都传递 signal，取消会递归传播
 * - 任何失败都会在 finally 中清理临时目录
 * - progress 按区间加权重映射到 0~100
 * - ffmpeg 不可用时降级而非失败（产出 .ts 并在 task.error 字段提示）
 *
 * @module hls-engine
 */

import { mkdir, rm, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseM3u8Content } from '../../shared/m3u8-parser.js';
import { SegmentDownloader } from './segment-downloader.js';
import { AES128Decryptor } from './crypto.js';
import { mergeSegments } from './merger.js';
import { FFmpeg } from './ffmpeg.js';
import { TASK_STATUS, ERROR_CODES } from '../../shared/constants.js';

/** 进度权重 */
const PROGRESS = Object.freeze({
  DOWNLOAD_START: 0,
  DOWNLOAD_END: 70,
  DECRYPT_END: 75,
  MERGE_END: 85,
  CONVERT_END: 98,
  FINAL: 100,
});

/**
 * 选择清晰度子流。
 *
 * 选择策略：
 *   1. 若 quality 形如 "1080p" / "1080"，从 subPlaylists 中匹配分辨率高度（含或等于）
 *   2. 否则选择 bandwidth 最高的子流
 *
 * @param {import('../../shared/m3u8-parser.js').SubPlaylist[]} subPlaylists
 * @param {string} [quality]
 */
export function pickVariant(subPlaylists, quality) {
  if (!Array.isArray(subPlaylists) || subPlaylists.length === 0) return null;

  if (typeof quality === 'string' && quality.length > 0) {
    const m = quality.match(/(\d{3,4})/);
    if (m) {
      const want = Number(m[1]);
      // 分辨率 WxH，取 H 做比较
      const scored = subPlaylists
        .map((s) => {
          const r = /(\d+)x(\d+)/.exec(s.resolution || '');
          const height = r ? Number(r[2]) : 0;
          return { s, height };
        })
        .filter((x) => x.height > 0);
      const exact = scored.find((x) => x.height === want);
      if (exact) return exact.s;
      // 若无精确匹配，优先选 ≥ want 的最小的；否则选最大的
      const geq = scored.filter((x) => x.height >= want).sort((a, b) => a.height - b.height);
      if (geq.length) return geq[0].s;
      const sorted = scored.sort((a, b) => b.height - a.height);
      if (sorted.length) return sorted[0].s;
    }
  }

  // 回退：最高带宽
  return [...subPlaylists].sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0))[0];
}

/**
 * HLS 引擎
 */
export class HLSEngine {
  /**
   * @param {Object} options
   * @param {import('./config.js').Config} options.config
   * @param {typeof fetch} [options.fetchImpl=fetch]
   * @param {FFmpeg} [options.ffmpeg]                - 可注入 FFmpeg 实例
   * @param {{ available: boolean, version: string|null, path: string }} [options.ffmpegInfo] - 已探测好的 ffmpeg 信息（缺省会重新探测）
   */
  constructor(options = {}) {
    if (!options.config) throw new Error('HLSEngine: config is required');
    this.config = options.config;
    this.fetchImpl = options.fetchImpl || fetch;
    this.ffmpeg = options.ffmpeg || new FFmpeg(options.config.get('ffmpegPath'));
    this.ffmpegInfo = options.ffmpegInfo || null;
  }

  /**
   * 执行下载。
   *
   * @param {Object} task - 任务快照
   * @param {(patch: Object) => void} onProgress
   * @param {AbortSignal} [signal]
   * @param {(status: string) => void} [setStatus] - 更新任务状态
   * @returns {Promise<{ outputPath: string, fileSize: number, segments: { total: number, done: number, failed: number }, degraded?: boolean }>}
   */
  async execute(task, onProgress, signal, setStatus) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const outputDir = task.outputDir || this.config.get('outputDir');
    const filename = task.filename;
    if (!outputDir) throw new Error('HLSEngine.execute: outputDir is required');
    if (!filename) throw new Error('HLSEngine.execute: task.filename is required');

    const workDir = join(outputDir, `.tmp-${task.taskId}`);
    await mkdir(outputDir, { recursive: true });
    await mkdir(workDir, { recursive: true });

    const report = (patch) => {
      if (typeof onProgress !== 'function') return;
      try { onProgress(patch); } catch { /* ignore */ }
    };

    try {
      // ---- 1. 解析 playlist（可能递归一次 master → media）----
      const { parsed, resolvedUrl } = await this._resolvePlaylist(task.url, task.quality, task.headers, signal);

      if (parsed.isLive) {
        throw new Error('不支持的直播流（m3u8 缺少 EXT-X-ENDLIST）');
      }
      if (!parsed.segments || parsed.segments.length === 0) {
        throw new Error('m3u8 不包含分片');
      }

      const totalSegments = parsed.segments.length;
      report({
        percent: 0,
        segments: { total: totalSegments, done: 0, failed: 0 },
      });

      // ---- 2. 并发下载分片（0-70%）----
      const downloader = new SegmentDownloader({
        concurrency: this.config.get('segmentConcurrency'),
        retryCount: this.config.get('retryCount'),
        retryDelay: this.config.get('retryDelay'),
        timeout: this.config.get('timeout'),
        headers: task.headers || {},
        outputDir: workDir,
      });

      const dlResult = await downloader.download(
        parsed.segments,
        (p) => {
          const ratio = p.total > 0 ? p.done / p.total : 0;
          report({
            percent: Math.round(PROGRESS.DOWNLOAD_START + ratio * (PROGRESS.DOWNLOAD_END - PROGRESS.DOWNLOAD_START)),
            segments: { total: p.total, done: p.done, failed: 0 },
            speed: formatSpeedBytes(p.speed),
            eta: p.eta === Infinity ? 0 : Math.ceil(p.eta),
          });
        },
        signal,
      );

      if (!dlResult.success) {
        const failedCount = dlResult.failed.length;
        const err = new Error(`分片下载失败：${failedCount} 个分片失败`);
        err.code = ERROR_CODES.NETWORK_ERROR;
        err.failed = dlResult.failed;
        throw err;
      }

      // ---- 3. 解密（70-75%）----
      const hasEncryption = parsed.segments.some(
        (s) => s.encryption && s.encryption.method && s.encryption.method !== 'NONE',
      );
      let segmentFiles = dlResult.files;

      if (hasEncryption) {
        segmentFiles = await this._decryptSegments(
          parsed.segments,
          dlResult.files,
          workDir,
          task.headers || {},
          (processed) => {
            const ratio = parsed.segments.length > 0 ? processed / parsed.segments.length : 0;
            report({
              percent: Math.round(PROGRESS.DOWNLOAD_END + ratio * (PROGRESS.DECRYPT_END - PROGRESS.DOWNLOAD_END)),
            });
          },
          signal,
        );
      }

      // ---- 4. 合并 TS（75-85%）----
      if (typeof setStatus === 'function') setStatus(TASK_STATUS.MERGING);
      report({ percent: PROGRESS.DECRYPT_END });

      const mergedTs = join(workDir, 'merged.ts');
      await mergeSegments(segmentFiles, mergedTs, {
        cleanup: true,
        signal,
        onProgress: ({ index, total }) => {
          const ratio = total > 0 ? (index + 1) / total : 1;
          report({
            percent: Math.round(PROGRESS.DECRYPT_END + ratio * (PROGRESS.MERGE_END - PROGRESS.DECRYPT_END)),
          });
        },
      });

      // ---- 5. ffmpeg 转封装（85-98%）----
      if (typeof setStatus === 'function') setStatus(TASK_STATUS.CONVERTING);
      report({ percent: PROGRESS.MERGE_END });

      const ffmpegInfo = this.ffmpegInfo || (await FFmpeg.detect(this.config.get('ffmpegPath')));
      const finalPath = join(outputDir, filename);
      let degraded = false;
      let outputPath;

      if (ffmpegInfo.available) {
        const tempMp4 = join(workDir, 'out.mp4');
        try {
          await this.ffmpeg.convertToMp4(mergedTs, tempMp4, {
            totalDuration: parsed.totalDuration,
            signal,
            onProgress: (p) => {
              const ratio = Math.max(0, Math.min(1, p.percent));
              report({
                percent: Math.round(PROGRESS.MERGE_END + ratio * (PROGRESS.CONVERT_END - PROGRESS.MERGE_END)),
              });
            },
          });
        } catch (err) {
          // 若 ffmpeg 执行异常，降级为输出 TS（但取消/中断直接上抛）
          if (err?.name === 'AbortError' || signal?.aborted) throw err;
          degraded = true;
        }

        if (!degraded) {
          // 移动到最终路径
          outputPath = await this._moveToFinal(tempMp4, finalPath);
        }
      }

      if (!ffmpegInfo.available || degraded) {
        // 降级：直接把 merged.ts 放到输出目录
        degraded = true;
        const fallbackName = replaceExt(filename, '.ts');
        const fallbackPath = join(outputDir, fallbackName);
        outputPath = await this._moveToFinal(mergedTs, fallbackPath);
      }

      const { size } = await stat(outputPath);

      report({
        percent: PROGRESS.FINAL,
        outputPath,
        fileSize: size,
      });

      return {
        outputPath,
        fileSize: size,
        segments: { total: totalSegments, done: totalSegments, failed: 0 },
        degraded,
      };
    } finally {
      // 清理临时工作目录
      await rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  /**
   * 解析 m3u8（处理 master → media）。
   *
   * @param {string} url
   * @param {string|undefined} quality
   * @param {Object<string,string>} headers
   * @param {AbortSignal|undefined} signal
   * @returns {Promise<{ parsed: import('../../shared/m3u8-parser.js').M3u8ParseResult, resolvedUrl: string }>}
   */
  async _resolvePlaylist(url, quality, headers, signal) {
    const text = await this._fetchText(url, headers, signal);
    let parsed = parseM3u8Content(text, url);

    if (parsed.isMasterPlaylist) {
      const pick = pickVariant(parsed.subPlaylists, quality);
      if (!pick) throw new Error('Master Playlist 不含任何子流');
      const subText = await this._fetchText(pick.url, headers, signal);
      parsed = parseM3u8Content(subText, pick.url);
      if (parsed.isMasterPlaylist) {
        throw new Error('子流仍为 Master Playlist，拒绝递归加载');
      }
      return { parsed, resolvedUrl: pick.url };
    }

    return { parsed, resolvedUrl: url };
  }

  /**
   * 逐片解密：读取密文 → 解密 → 覆盖写回（保留 seg_N.ts 命名供 merger 使用）。
   *
   * @param {import('../../shared/m3u8-parser.js').Segment[]} segments
   * @param {string[]} files
   * @param {string} workDir
   * @param {Object<string,string>} headers
   * @param {(processed: number) => void} onProgress
   * @param {AbortSignal|undefined} signal
   * @returns {Promise<string[]>} 解密后的文件路径数组
   */
  async _decryptSegments(segments, files, workDir, headers, onProgress, signal) {
    const { readFile } = await import('node:fs/promises');
    const decryptor = new AES128Decryptor({
      headers,
      retryCount: this.config.get('retryCount'),
      retryDelay: this.config.get('retryDelay'),
      timeout: this.config.get('timeout'),
    });

    let processed = 0;
    for (let i = 0; i < segments.length; i++) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const seg = segments[i];
      const filePath = files[i];
      if (!filePath) continue;
      const cipher = await readFile(filePath);
      const plain = await decryptor.decrypt(cipher, seg.encryption, seg.sequence, { signal });
      await writeFile(filePath, plain);
      processed++;
      onProgress?.(processed);
    }
    return files;
  }

  /**
   * 拉取文本（带 headers + signal）。
   * @param {string} url
   * @param {Object<string,string>} headers
   * @param {AbortSignal|undefined} signal
   */
  async _fetchText(url, headers, signal) {
    const res = await this.fetchImpl(url, { headers: headers || {}, signal });
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}: ${res.statusText || ''}`);
      err.status = res.status;
      err.code = res.status === 401 ? ERROR_CODES.AUTH_EXPIRED : res.status === 403 ? ERROR_CODES.HTTP_FORBIDDEN : res.status === 404 ? ERROR_CODES.HTTP_NOT_FOUND : ERROR_CODES.NETWORK_ERROR;
      throw err;
    }
    return await res.text();
  }

  /**
   * 移动到最终路径。若已存在则加后缀。
   * @param {string} src
   * @param {string} dst
   */
  async _moveToFinal(src, dst) {
    const finalPath = await resolveUniquePath(dst);
    await mkdir(join(finalPath, '..'), { recursive: true });
    await rename(src, finalPath);
    return finalPath;
  }
}

// ---- 工具函数 ----

function formatSpeedBytes(bps) {
  if (!Number.isFinite(bps) || bps <= 0) return '0 B/s';
  if (bps < 1024) return `${Math.round(bps)} B/s`;
  if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(1)} KB/s`;
  if (bps < 1024 * 1024 * 1024) return `${(bps / 1024 / 1024).toFixed(1)} MB/s`;
  return `${(bps / 1024 / 1024 / 1024).toFixed(1)} GB/s`;
}

function replaceExt(filename, newExt) {
  const idx = filename.lastIndexOf('.');
  if (idx <= 0) return filename + newExt;
  return filename.slice(0, idx) + newExt;
}

async function resolveUniquePath(fullPath) {
  const { access } = await import('node:fs/promises');
  const { dirname: _dir, basename, extname } = await import('node:path');
  const dir = _dir(fullPath);
  const file = basename(fullPath);
  const ext = extname(file);
  const base = ext ? file.slice(0, -ext.length) : file;

  const tryAccess = async (p) => {
    try { await access(p); return true; } catch { return false; }
  };

  if (!(await tryAccess(fullPath))) return fullPath;
  for (let i = 1; i < 1000; i++) {
    const candidate = join(dir, `${base} (${i})${ext}`);
    if (!(await tryAccess(candidate))) return candidate;
  }
  return join(dir, `${base}_${Date.now()}${ext}`);
}
