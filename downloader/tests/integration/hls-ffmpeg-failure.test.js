import { describe, it, expect, afterEach } from 'vitest';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Config } from '../../src/config.js';
import { HLSEngine } from '../../src/hls-engine.js';

let server;
let baseUrl;
let workDir;

afterEach(async () => {
  if (server) {
    await new Promise((resolve) => server.close(() => resolve()));
    server = null;
  }
  if (workDir) {
    rmSync(workDir, { recursive: true, force: true });
    workDir = null;
  }
});

async function startServer() {
  await new Promise((resolve) => {
    server = createServer((req, res) => {
      const { pathname } = new URL(req.url, 'http://127.0.0.1');
      if (pathname === '/index.m3u8') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end([
          '#EXTM3U',
          '#EXT-X-VERSION:3',
          '#EXT-X-TARGETDURATION:2',
          '#EXT-X-MEDIA-SEQUENCE:0',
          '#EXTINF:1,',
          'seg0.ts',
          '#EXTINF:1,',
          'seg1.ts',
          '#EXT-X-ENDLIST',
        ].join('\n'));
        return;
      }
      if (pathname === '/seg0.ts' || pathname === '/seg1.ts') {
        res.writeHead(200);
        res.end(Buffer.alloc(128, 0x33));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    server.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
}

function makeConfig() {
  workDir = mkdtempSync(join(process.cwd(), '.tmp-hls-ffmpeg-fail-'));
  const config = new Config({ configPath: join(workDir, 'config.json') });
  config.load();
  config.data = {
    ...config.data,
    outputDir: workDir,
    segmentConcurrency: 2,
    retryCount: 0,
    timeout: 1000,
  };
  return config;
}

describe('HLSEngine - ffmpeg failure fallback', () => {
  it('falls back to TS when ffmpeg conversion fails after detection succeeded', async () => {
    await startServer();
    const engine = new HLSEngine({
      config: makeConfig(),
      ffmpegInfo: { available: true, version: 'test', path: 'ffmpeg' },
      ffmpeg: {
        convertToMp4: async () => {
          throw new Error('ffmpeg test failure');
        },
      },
    });

    const result = await engine.execute(
      {
        taskId: 'task_ffmpeg_fail',
        url: `${baseUrl}/index.m3u8`,
        type: 'hls',
        filename: 'ffmpeg-fail.mp4',
        outputDir: workDir,
        headers: {},
      },
      () => {},
      new AbortController().signal,
      () => {},
    );

    expect(result.degraded).toBe(true);
    expect(result.outputPath).toBe(join(workDir, 'ffmpeg-fail.ts'));
    expect(existsSync(result.outputPath)).toBe(true);
  });
});
