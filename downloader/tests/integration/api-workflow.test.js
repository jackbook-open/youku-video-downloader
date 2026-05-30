import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from '../../src/app.js';

let app;
let baseUrl;
let workDir;
let mediaServer;
let mediaBaseUrl;

beforeEach(async () => {
  workDir = mkdtempSync(join(process.cwd(), '.tmp-api-'));
  app = createApp({
    port: 0,
    configPath: join(workDir, 'config.json'),
    // 用可控 runner：不自动完成任务，直到我们手动 resolve
    runner: () => new Promise(() => {}),
  });
  await app.start();
  baseUrl = `http://127.0.0.1:${app.address().port}`;
});

describe('API workflow - default real runner', () => {
  it('runs a direct task to completion when no custom runner is injected', async () => {
    await app.stop();
    const outputDir = join(workDir, 'downloads');
    app = createApp({
      port: 0,
      configPath: join(workDir, 'real-runner-config.json'),
    });
    app._config.update({ outputDir });
    await app.start();
    baseUrl = `http://127.0.0.1:${app.address().port}`;

    const body = Buffer.from('direct media body');
    await startMediaServer((req, res) => {
      res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Content-Length': String(body.length),
      });
      res.end(body);
    });

    const create = await postJson('/tasks', {
      url: `${mediaBaseUrl}/video.mp4`,
      type: 'direct',
      title: 'api-direct',
      filename: 'api-direct.mp4',
    });
    expect(create.status).toBe(201);

    let task;
    for (let i = 0; i < 50; i++) {
      const res = await getJson(`/tasks/${create.body.taskId}`);
      task = res.body;
      if (task.status === 'completed' || task.status === 'failed') break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    expect(task.status).toBe('completed');
    expect(task.outputPath).toBe(join(outputDir, 'api-direct.mp4'));
    expect(existsSync(task.outputPath)).toBe(true);
    expect(readFileSync(task.outputPath)).toEqual(body);
  });
});

afterEach(async () => {
  if (app) await app.stop();
  if (mediaServer) {
    await new Promise((resolve) => mediaServer.close(() => resolve()));
    mediaServer = null;
    mediaBaseUrl = null;
  }
  rmSync(workDir, { recursive: true, force: true });
});

async function startMediaServer(handler) {
  await new Promise((resolve) => {
    mediaServer = createServer(handler);
    mediaServer.listen(0, '127.0.0.1', () => {
      mediaBaseUrl = `http://127.0.0.1:${mediaServer.address().port}`;
      resolve();
    });
  });
}

async function getJson(path, init = {}) {
  const res = await fetch(`${baseUrl}${path}`, init);
  const text = await res.text();
  const body = text.length > 0 ? JSON.parse(text) : null;
  return { status: res.status, body };
}

async function postJson(path, data) {
  return getJson(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
}

describe('API 工作流 - 状态探测', () => {
  it('GET /status 应返回服务信息', async () => {
    const { status, body } = await getJson('/status');
    expect(status).toBe(200);
    expect(body.version).toBeDefined();
    expect(body.tasks).toBeDefined();
    expect(body.config).toBeDefined();
  });

  it('应回复 CORS 预检', async () => {
    const res = await fetch(`${baseUrl}/tasks`, { method: 'OPTIONS' });
    expect(res.status).toBe(204);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBeTruthy();
  });
});

describe('API 工作流 - 任务生命周期', () => {
  it('完整工作流：提交 → 查询 → 取消', async () => {
    // 1. 提交
    const create = await postJson('/tasks', {
      url: 'http://mock.local/video/master.m3u8',
      type: 'hls',
      title: '测试视频',
      quality: '1080p',
    });
    expect(create.status).toBe(201);
    expect(create.body.success).toBe(true);
    const taskId = create.body.taskId;

    // 2. 列表应包含该任务
    const list = await getJson('/tasks');
    expect(list.status).toBe(200);
    const found = list.body.tasks.find((t) => t.taskId === taskId);
    expect(found).toBeDefined();

    // 3. 单个任务
    const single = await getJson(`/tasks/${taskId}`);
    expect(single.status).toBe(200);
    expect(single.body.taskId).toBe(taskId);

    // 4. 取消
    const cancel = await getJson(`/tasks/${taskId}`, { method: 'DELETE' });
    expect(cancel.status).toBe(200);
    expect(cancel.body.newStatus).toBe('canceled');

    // 5. 状态应变为 canceled
    const after = await getJson(`/tasks/${taskId}`);
    expect(after.body.status).toBe('canceled');
  });

  it('并发提交多个任务应正确排队', async () => {
    for (let i = 0; i < 5; i++) {
      await postJson('/tasks', {
        url: `http://mock.local/v${i}.m3u8`,
        type: 'hls',
      });
    }

    const status = await getJson('/status');
    const total = status.body.tasks.active + status.body.tasks.queued;
    expect(total).toBe(5);
  });

  it('取消不存在的任务应返回 404', async () => {
    const res = await getJson('/tasks/nope_123', { method: 'DELETE' });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('TASK_NOT_FOUND');
  });

  it('按状态过滤 queued 任务', async () => {
    await postJson('/tasks', { url: 'http://mock.local/a.m3u8', type: 'hls' });
    await postJson('/tasks', { url: 'http://mock.local/b.m3u8', type: 'hls' });

    const active = await getJson('/tasks?status=queued');
    // 默认 concurrency=2，所以前 2 个会立刻变 downloading，queued 可能为 0
    // 这里仅验证接口可用
    expect(Array.isArray(active.body.tasks)).toBe(true);
  });
});

describe('API 工作流 - 配置', () => {
  it('GET /config 与 PUT /config 应往返一致', async () => {
    const before = await getJson('/config');
    expect(before.status).toBe(200);

    const put = await postJson('/config', { concurrency: 4 }); // 先测试 POST 应 405
    expect(put.status).toBe(405);

    const res = await fetch(`${baseUrl}/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ concurrency: 4 }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.config.concurrency).toBe(4);

    const after = await getJson('/config');
    expect(after.body.concurrency).toBe(4);
  });

  it('PUT /config 非法值应返回 400', async () => {
    const res = await fetch(`${baseUrl}/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ concurrency: -1 }),
    });
    expect(res.status).toBe(400);
  });
});

describe('API 工作流 - 输入验证', () => {
  it('POST /tasks 缺少 url 应返回 400', async () => {
    const res = await postJson('/tasks', { type: 'hls' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_URL');
  });

  it('POST /tasks 非法 url 应返回 400', async () => {
    const res = await postJson('/tasks', { url: 'file:///etc/passwd', type: 'hls' });
    expect(res.status).toBe(400);
  });

  it('POST /tasks 非法 type 应返回 400', async () => {
    const res = await postJson('/tasks', { url: 'http://e.com/a.m3u8', type: 'rtmp' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_TYPE');
  });

  it('未知路径应返回 404', async () => {
    const res = await getJson('/unknown');
    expect(res.status).toBe(404);
  });
});
