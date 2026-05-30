/**
 * DirectEngine 单元测试
 *
 * 使用本地 http server 验证：
 * - 流式下载到输出文件
 * - Content-Length 驱动的进度回调
 * - 无 Content-Length 时仍能正常完成
 * - HTTP 错误抛出（并清理半成品）
 * - AbortSignal 取消（并清理半成品）
 * - 请求头透传
 * - 文件名冲突自动加后缀
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DirectEngine } from '../../src/direct-engine.js';

let server;
let baseUrl;
let workDir;

beforeEach(async () => {
  workDir = mkdtempSync(join(tmpdir(), 'ydl-direct-'));
});

afterEach(async () => {
  if (server) {
    await new Promise((r) => server.close(() => r()));
    server = null;
  }
  rmSync(workDir, { recursive: true, force: true });
});

/** 启动一个受控响应的 http server */
function startServer(handler) {
  return new Promise((resolve) => {
    server = createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    });
  });
}

describe('DirectEngine - 基础下载', () => {
  it('应将响应体写入输出文件', async () => {
    const body = Buffer.alloc(4096, 0x41);
    await startServer((req, res) => {
      res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Content-Length': String(body.length),
      });
      res.end(body);
    });

    const engine = new DirectEngine();
    const task = {
      taskId: 'task_direct_1',
      url: `${baseUrl}/video.mp4`,
      type: 'direct',
      filename: 'out.mp4',
      outputDir: workDir,
      headers: {},
    };
    const result = await engine.execute(task, () => {}, new AbortController().signal);

    expect(result.outputPath).toBe(join(workDir, 'out.mp4'));
    expect(result.fileSize).toBe(body.length);
    expect(existsSync(result.outputPath)).toBe(true);
    expect(readFileSync(result.outputPath)).toEqual(body);
  });

  it('应在 Content-Length 存在时报告 0-1 百分比进度', async () => {
    const body = Buffer.alloc(2048, 0x42);
    await startServer((req, res) => {
      res.writeHead(200, {
        'Content-Length': String(body.length),
      });
      // 分两次发送
      res.write(body.subarray(0, 1024));
      setTimeout(() => res.end(body.subarray(1024)), 10);
    });

    const engine = new DirectEngine();
    const progress = [];
    const task = {
      taskId: 'task_direct_2',
      url: `${baseUrl}/video.mp4`,
      type: 'direct',
      filename: 'p.mp4',
      outputDir: workDir,
      headers: {},
    };
    await engine.execute(task, (p) => progress.push(p), new AbortController().signal);

    expect(progress.length).toBeGreaterThan(0);
    const last = progress[progress.length - 1];
    expect(last.percent).toBeGreaterThanOrEqual(99);
    expect(last.percent).toBeLessThanOrEqual(100);
  });

  it('无 Content-Length 时也应完成下载', async () => {
    const body = Buffer.alloc(512, 0x43);
    await startServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'video/mp4' });
      res.end(body);
    });

    const engine = new DirectEngine();
    const task = {
      taskId: 'task_direct_3',
      url: `${baseUrl}/video.mp4`,
      type: 'direct',
      filename: 'n.mp4',
      outputDir: workDir,
      headers: {},
    };
    const result = await engine.execute(task, () => {}, new AbortController().signal);
    expect(result.fileSize).toBe(body.length);
  });
});

describe('DirectEngine - 请求头透传', () => {
  it('应将 task.headers 传递到请求', async () => {
    let captured;
    await startServer((req, res) => {
      captured = req.headers;
      res.writeHead(200, { 'Content-Length': '1' });
      res.end('x');
    });

    const engine = new DirectEngine();
    const task = {
      taskId: 'task_direct_4',
      url: `${baseUrl}/x`,
      type: 'direct',
      filename: 'h.mp4',
      outputDir: workDir,
      headers: {
        'Referer': 'https://example.com/',
        'Cookie': 'a=1',
      },
    };
    await engine.execute(task, () => {}, new AbortController().signal);
    expect(captured['referer']).toBe('https://example.com/');
    expect(captured['cookie']).toBe('a=1');
  });
});

describe('DirectEngine - 错误处理', () => {
  it('HTTP 错误状态应抛错并清理半成品', async () => {
    await startServer((req, res) => {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('forbidden');
    });

    const engine = new DirectEngine();
    const task = {
      taskId: 'task_direct_5',
      url: `${baseUrl}/forbidden`,
      type: 'direct',
      filename: 'bad.mp4',
      outputDir: workDir,
      headers: {},
    };
    await expect(
      engine.execute(task, () => {}, new AbortController().signal),
    ).rejects.toThrow(/403/);
    expect(existsSync(join(workDir, 'bad.mp4'))).toBe(false);
  });

  it('AbortSignal 触发应立即停止并清理半成品', async () => {
    await startServer((req, res) => {
      res.writeHead(200, { 'Content-Length': '10000000' });
      // 慢慢发送
      let sent = 0;
      const timer = setInterval(() => {
        res.write(Buffer.alloc(1024));
        sent += 1024;
        if (sent >= 10000000) {
          clearInterval(timer);
          res.end();
        }
      }, 5);
      req.on('close', () => clearInterval(timer));
    });

    const engine = new DirectEngine();
    const ctl = new AbortController();
    const task = {
      taskId: 'task_direct_6',
      url: `${baseUrl}/slow`,
      type: 'direct',
      filename: 'slow.mp4',
      outputDir: workDir,
      headers: {},
    };
    const p = engine.execute(task, () => {}, ctl.signal);
    setTimeout(() => ctl.abort(), 50);
    await expect(p).rejects.toThrow(/abort/i);
    expect(existsSync(join(workDir, 'slow.mp4'))).toBe(false);
  });
});

describe('DirectEngine - 文件名冲突', () => {
  it('输出目录下已存在同名文件时应自动加后缀', async () => {
    const body = Buffer.alloc(64, 0x44);
    await startServer((req, res) => {
      res.writeHead(200, { 'Content-Length': String(body.length) });
      res.end(body);
    });

    // 预先写一个同名文件
    const existingPath = join(workDir, 'dup.mp4');
    writeFileSync(existingPath, 'existing');

    const engine = new DirectEngine();
    const task = {
      taskId: 'task_direct_7',
      url: `${baseUrl}/d`,
      type: 'direct',
      filename: 'dup.mp4',
      outputDir: workDir,
      headers: {},
    };
    const result = await engine.execute(task, () => {}, new AbortController().signal);
    expect(result.outputPath).not.toBe(existingPath);
    expect(result.outputPath).toMatch(/dup.*\.mp4$/);
    // 原文件仍在
    expect(readFileSync(existingPath, 'utf8')).toBe('existing');
  });
});
