/**
 * 集成测试：m3u8 解析 + 分片下载
 *
 * 模拟一个最小 HLS 服务，验证：
 *   1. 获取 media playlist 并解析
 *   2. 根据解析结果批量下载分片
 *   3. 每个分片写入输出目录，字节内容与服务端一致
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseM3u8Content } from '../../../shared/m3u8-parser.js';
import { SegmentDownloader } from '../../src/segment-downloader.js';

function buildPlaylist(segmentCount) {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:2', '#EXT-X-MEDIA-SEQUENCE:0'];
  for (let i = 0; i < segmentCount; i++) {
    lines.push('#EXTINF:2.0,');
    lines.push(`seg${i}.ts`);
  }
  lines.push('#EXT-X-ENDLIST');
  return lines.join('\n');
}

/**
 * 启动 mock HLS server。
 *   GET /stream/index.m3u8 -> playlist
 *   GET /stream/segN.ts    -> body `SEG-N-<repeat>`
 */
async function startHlsServer({ segmentCount, segmentSize = 64 }) {
  const playlist = buildPlaylist(segmentCount);
  const segments = new Map();
  for (let i = 0; i < segmentCount; i++) {
    segments.set(`/stream/seg${i}.ts`, Buffer.alloc(segmentSize, 65 + (i % 26)));
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/stream/index.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end(playlist);
      return;
    }
    if (segments.has(url.pathname)) {
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      res.end(segments.get(url.pathname));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        segments,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

let hls;
let workDir;

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), 'ydl-hls-int-'));
});

afterEach(async () => {
  if (hls) {
    await hls.close();
    hls = null;
  }
  rmSync(workDir, { recursive: true, force: true });
});

describe('集成：m3u8 解析 + 分片并发下载', () => {
  it('应获取 playlist、解析并下载全部分片', async () => {
    hls = await startHlsServer({ segmentCount: 8, segmentSize: 128 });

    // 1. 拉取 playlist
    const playlistUrl = `${hls.baseUrl}/stream/index.m3u8`;
    const text = await fetch(playlistUrl).then((r) => r.text());

    // 2. 解析
    const parsed = parseM3u8Content(text, playlistUrl);
    expect(parsed.isMasterPlaylist).toBe(false);
    expect(parsed.segmentCount).toBe(8);
    expect(parsed.isLive).toBe(false);
    expect(parsed.segments[0].url).toBe(`${hls.baseUrl}/stream/seg0.ts`);

    // 3. 下载
    const progressEvents = [];
    const dl = new SegmentDownloader({
      concurrency: 3,
      retryCount: 1,
      retryDelay: 10,
      outputDir: workDir,
    });
    const result = await dl.download(parsed.segments, (p) => progressEvents.push(p));

    expect(result.success).toBe(true);
    expect(result.files).toHaveLength(8);
    expect(result.failed).toHaveLength(0);

    // 4. 字节一致
    for (let i = 0; i < 8; i++) {
      const got = readFileSync(result.files[i]);
      const expected = hls.segments.get(`/stream/seg${i}.ts`);
      expect(got).toEqual(expected);
    }

    // 5. 进度最后一帧覆盖全部
    const last = progressEvents[progressEvents.length - 1];
    expect(last.done).toBe(8);
    expect(last.total).toBe(8);
  });

  it('应在部分分片临时失败时重试并最终成功', async () => {
    // 手写一个更复杂的 mock：第 2 个分片前 2 次请求返回 500，第 3 次成功
    const segmentCount = 4;
    const playlist = buildPlaylist(segmentCount);
    const successBodies = Array.from({ length: segmentCount }, (_, i) =>
      Buffer.alloc(32, 65 + i)
    );
    const hits = new Map();

    const server = createServer((req, res) => {
      const { pathname } = new URL(req.url, 'http://localhost');
      if (pathname === '/stream/index.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(playlist);
        return;
      }
      const match = pathname.match(/\/stream\/seg(\d+)\.ts/);
      if (match) {
        const idx = Number(match[1]);
        const hit = (hits.get(pathname) || 0) + 1;
        hits.set(pathname, hit);
        if (idx === 2 && hit < 3) {
          res.writeHead(500);
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'video/mp2t' });
        res.end(successBodies[idx]);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const close = () => new Promise((r) => server.close(() => r()));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();
    hls = { close };

    try {
      const playlistUrl = `http://127.0.0.1:${port}/stream/index.m3u8`;
      const text = await fetch(playlistUrl).then((r) => r.text());
      const parsed = parseM3u8Content(text, playlistUrl);

      const dl = new SegmentDownloader({
        concurrency: 2,
        retryCount: 3,
        retryDelay: 10,
        outputDir: workDir,
      });
      const result = await dl.download(parsed.segments);

      expect(result.success).toBe(true);
      expect(hits.get('/stream/seg2.ts')).toBe(3);

      const body2 = readFileSync(result.files[2]);
      expect(body2).toEqual(successBodies[2]);
    } finally {
      await close();
      hls = null;
    }
  });
});
