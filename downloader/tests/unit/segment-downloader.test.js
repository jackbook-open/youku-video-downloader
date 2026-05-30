import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SegmentDownloader } from '../../src/segment-downloader.js';

/**
 * Mock HTTP server 支持：
 * - 固定路径返回固定字节（data Map）
 * - 路径级钩子返回动态响应（通过 handlers Map）
 * - 跟踪每个路径的命中次数
 */
function createMockServer(options = {}) {
  const {
    data = new Map(),          // path -> { body: Buffer, status?: number, headers?: object, delayMs?: number }
    handlers = new Map(),      // path -> (req, res, hitIndex) => void
  } = options;

  const hits = new Map();

  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    const hitIndex = (hits.get(path) || 0);
    hits.set(path, hitIndex + 1);

    if (handlers.has(path)) {
      handlers.get(path)(req, res, hitIndex);
      return;
    }

    if (data.has(path)) {
      const entry = data.get(path);
      const send = () => {
        res.writeHead(entry.status || 200, entry.headers || { 'Content-Type': 'video/mp2t' });
        res.end(entry.body);
      };
      if (entry.delayMs) {
        setTimeout(send, entry.delayMs);
      } else {
        send();
      }
      return;
    }

    res.writeHead(404);
    res.end();
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        server,
        port,
        baseUrl: `http://127.0.0.1:${port}`,
        hits,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

function makeSegment(url, index) {
  return {
    url,
    duration: 1,
    sequence: index,
    encryption: null,
    discontinuity: false,
  };
}

let workDir;
let mock;

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), 'ydl-seg-'));
});

afterEach(async () => {
  if (mock) {
    await mock.close();
    mock = null;
  }
  rmSync(workDir, { recursive: true, force: true });
});

describe('SegmentDownloader - 基础下载', () => {
  it('应下载单个分片并写入输出目录', async () => {
    const bodyA = Buffer.from('AAAAA');
    mock = await createMockServer({
      data: new Map([['/a.ts', { body: bodyA }]]),
    });

    const dl = new SegmentDownloader({ concurrency: 1, retryCount: 0, outputDir: workDir });
    const segments = [makeSegment(`${mock.baseUrl}/a.ts`, 0)];
    const result = await dl.download(segments);

    expect(result.success).toBe(true);
    expect(result.files).toHaveLength(1);
    expect(readFileSync(result.files[0])).toEqual(bodyA);
  });

  it('应携带指定请求头', async () => {
    let capturedHeaders = null;
    mock = await createMockServer({
      handlers: new Map([[
        '/a.ts',
        (req, res) => {
          capturedHeaders = req.headers;
          res.writeHead(200);
          res.end(Buffer.from('x'));
        },
      ]]),
    });

    const dl = new SegmentDownloader({
      concurrency: 1,
      retryCount: 0,
      outputDir: workDir,
      headers: { 'X-Test': 'yes', 'Referer': 'http://example.com' },
    });
    await dl.download([makeSegment(`${mock.baseUrl}/a.ts`, 0)]);

    expect(capturedHeaders['x-test']).toBe('yes');
    expect(capturedHeaders['referer']).toBe('http://example.com');
  });

  it('应支持自定义超时并将超时归类为可重试失败', async () => {
    mock = await createMockServer({
      data: new Map([['/slow.ts', { body: Buffer.from('slow'), delayMs: 500 }]]),
    });

    const dl = new SegmentDownloader({
      concurrency: 1,
      retryCount: 0,
      timeout: 50,
      outputDir: workDir,
    });
    const result = await dl.download([makeSegment(`${mock.baseUrl}/slow.ts`, 0)]);

    expect(result.success).toBe(false);
    expect(result.failed).toEqual([0]);
  });

  it('应将分片写入 seg_{index}.ts 命名规则', async () => {
    const paths = ['/a.ts', '/b.ts'];
    const data = new Map(paths.map((p, i) => [p, { body: Buffer.from(`chunk-${i}`) }]));
    mock = await createMockServer({ data });

    const dl = new SegmentDownloader({ concurrency: 2, retryCount: 0, outputDir: workDir });
    const segments = paths.map((p, i) => makeSegment(`${mock.baseUrl}${p}`, i));
    const result = await dl.download(segments);

    expect(result.success).toBe(true);
    expect(result.files[0].endsWith('seg_0.ts')).toBe(true);
    expect(result.files[1].endsWith('seg_1.ts')).toBe(true);
  });
});

describe('SegmentDownloader - 并发控制', () => {
  it('应限制并发数为配置值', async () => {
    let active = 0;
    let peak = 0;
    const handlers = new Map();
    for (let i = 0; i < 10; i++) {
      handlers.set(`/s${i}.ts`, (req, res) => {
        active++;
        peak = Math.max(peak, active);
        setTimeout(() => {
          active--;
          res.writeHead(200);
          res.end(Buffer.from('data'));
        }, 30);
      });
    }

    mock = await createMockServer({ handlers });

    const dl = new SegmentDownloader({ concurrency: 3, retryCount: 0, outputDir: workDir });
    const segments = Array.from({ length: 10 }, (_, i) =>
      makeSegment(`${mock.baseUrl}/s${i}.ts`, i)
    );
    const result = await dl.download(segments);

    expect(result.success).toBe(true);
    expect(peak).toBeLessThanOrEqual(3);
    expect(peak).toBeGreaterThan(1);
  });
});

describe('SegmentDownloader - 重试', () => {
  it('应在 HTTP 5xx 时重试', async () => {
    const handlers = new Map([[
      '/r.ts',
      (req, res, hit) => {
        if (hit < 2) {
          res.writeHead(503);
          res.end();
        } else {
          res.writeHead(200);
          res.end(Buffer.from('ok'));
        }
      },
    ]]);
    mock = await createMockServer({ handlers });

    const dl = new SegmentDownloader({
      concurrency: 1,
      retryCount: 3,
      retryDelay: 5,
      outputDir: workDir,
    });
    const result = await dl.download([makeSegment(`${mock.baseUrl}/r.ts`, 0)]);

    expect(result.success).toBe(true);
    expect(mock.hits.get('/r.ts')).toBe(3);
  });

  it('不应在 HTTP 403/404 时重试', async () => {
    mock = await createMockServer({
      data: new Map([['/f.ts', { body: Buffer.alloc(0), status: 403 }]]),
    });

    const dl = new SegmentDownloader({
      concurrency: 1,
      retryCount: 5,
      retryDelay: 5,
      outputDir: workDir,
    });
    const result = await dl.download([makeSegment(`${mock.baseUrl}/f.ts`, 0)]);

    expect(result.success).toBe(false);
    expect(result.failed).toEqual([0]);
    expect(mock.hits.get('/f.ts')).toBe(1);
  });

  it('应在达到最大重试次数后标记失败', async () => {
    mock = await createMockServer({
      data: new Map([['/e.ts', { body: Buffer.alloc(0), status: 500 }]]),
    });

    const dl = new SegmentDownloader({
      concurrency: 1,
      retryCount: 2,
      retryDelay: 5,
      outputDir: workDir,
    });
    const result = await dl.download([makeSegment(`${mock.baseUrl}/e.ts`, 0)]);

    expect(result.success).toBe(false);
    expect(result.failed).toEqual([0]);
    // 初次 + 2 次重试 = 3
    expect(mock.hits.get('/e.ts')).toBe(3);
  });

  it('应使用递增延迟重试', async () => {
    const timestamps = [];
    const handlers = new Map([[
      '/b.ts',
      (req, res) => {
        timestamps.push(Date.now());
        res.writeHead(500);
        res.end();
      },
    ]]);
    mock = await createMockServer({ handlers });

    const dl = new SegmentDownloader({
      concurrency: 1,
      retryCount: 2,
      retryDelay: 30,
      outputDir: workDir,
    });
    await dl.download([makeSegment(`${mock.baseUrl}/b.ts`, 0)]);

    expect(timestamps).toHaveLength(3);
    const firstGap = timestamps[1] - timestamps[0];
    const secondGap = timestamps[2] - timestamps[1];
    expect(firstGap).toBeGreaterThanOrEqual(25);
    expect(secondGap).toBeGreaterThan(firstGap * 1.3);
  });
});

describe('SegmentDownloader - 取消', () => {
  it('应支持通过 AbortSignal 取消', async () => {
    const handlers = new Map();
    for (let i = 0; i < 5; i++) {
      handlers.set(`/c${i}.ts`, (req, res) => {
        setTimeout(() => {
          res.writeHead(200);
          res.end(Buffer.from('x'));
        }, 200);
      });
    }
    mock = await createMockServer({ handlers });

    const dl = new SegmentDownloader({ concurrency: 2, retryCount: 0, outputDir: workDir });
    const controller = new AbortController();
    const segments = Array.from({ length: 5 }, (_, i) =>
      makeSegment(`${mock.baseUrl}/c${i}.ts`, i)
    );

    const p = dl.download(segments, () => {}, controller.signal);
    setTimeout(() => controller.abort(), 50);

    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('取消后应清理已下载的临时文件', async () => {
    const handlers = new Map();
    // 前两个立即完成，其余挂起到超时
    handlers.set('/c0.ts', (req, res) => {
      res.writeHead(200);
      res.end(Buffer.from('done-0'));
    });
    handlers.set('/c1.ts', (req, res) => {
      res.writeHead(200);
      res.end(Buffer.from('done-1'));
    });
    for (let i = 2; i < 5; i++) {
      handlers.set(`/c${i}.ts`, (req, res) => {
        // never responds
      });
    }
    mock = await createMockServer({ handlers });

    const dl = new SegmentDownloader({ concurrency: 2, retryCount: 0, outputDir: workDir });
    const controller = new AbortController();
    const segments = Array.from({ length: 5 }, (_, i) =>
      makeSegment(`${mock.baseUrl}/c${i}.ts`, i)
    );

    const p = dl.download(segments, () => {}, controller.signal);
    setTimeout(() => controller.abort(), 80);
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });

    // 取消后应清理所有 seg_*.ts
    const remaining = readdirSync(workDir).filter((f) => /^seg_\d+\.ts$/.test(f));
    expect(remaining).toHaveLength(0);
  });
});

describe('SegmentDownloader - 进度回调', () => {
  it('应在每个分片完成时触发进度回调', async () => {
    const data = new Map();
    for (let i = 0; i < 4; i++) {
      data.set(`/p${i}.ts`, { body: Buffer.from(`x${i}`) });
    }
    mock = await createMockServer({ data });

    const events = [];
    const dl = new SegmentDownloader({ concurrency: 2, retryCount: 0, outputDir: workDir });
    const segments = Array.from({ length: 4 }, (_, i) =>
      makeSegment(`${mock.baseUrl}/p${i}.ts`, i)
    );

    await dl.download(segments, (p) => events.push(p));

    expect(events.length).toBeGreaterThanOrEqual(4);
    const last = events[events.length - 1];
    expect(last.done).toBe(4);
    expect(last.total).toBe(4);
  });

  it('进度回调应包含速度与 ETA 字段', async () => {
    mock = await createMockServer({
      data: new Map([
        ['/a.ts', { body: Buffer.from('A'.repeat(1000)) }],
        ['/b.ts', { body: Buffer.from('B'.repeat(1000)) }],
      ]),
    });

    const events = [];
    const dl = new SegmentDownloader({ concurrency: 1, retryCount: 0, outputDir: workDir });
    await dl.download(
      [
        makeSegment(`${mock.baseUrl}/a.ts`, 0),
        makeSegment(`${mock.baseUrl}/b.ts`, 1),
      ],
      (p) => events.push(p)
    );

    const final = events[events.length - 1];
    expect(typeof final.speed).toBe('number');
    expect(typeof final.eta).toBe('number');
    expect(final.done).toBe(2);
  });
});
