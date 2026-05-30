import { describe, it, expect, afterEach } from 'vitest';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from '../../src/app.js';

let app;
let mediaServer;
let workDir;
let baseUrl;
let mediaBaseUrl;

afterEach(async () => {
  if (app) {
    await app.stop();
    app = null;
  }
  if (mediaServer) {
    await new Promise((resolve) => mediaServer.close(() => resolve()));
    mediaServer = null;
  }
  if (workDir) {
    rmSync(workDir, { recursive: true, force: true });
    workDir = null;
  }
});

async function startDownloader(configPatch = {}) {
  workDir = mkdtempSync(join(process.cwd(), '.tmp-e2e-error-'));
  app = createApp({
    port: 0,
    configPath: join(workDir, 'config.json'),
  });
  app._config.update({ outputDir: join(workDir, 'downloads'), retryCount: 0, timeout: 500, ...configPatch });
  await app.start();
  baseUrl = `http://127.0.0.1:${app.address().port}`;
}

async function startMediaServer(status) {
  await new Promise((resolve) => {
    mediaServer = createServer((req, res) => {
      res.writeHead(status, { 'Content-Type': 'text/plain' });
      res.end(`HTTP ${status}`);
    });
    mediaServer.listen(0, '127.0.0.1', () => {
      mediaBaseUrl = `http://127.0.0.1:${mediaServer.address().port}`;
      resolve();
    });
  });
}

async function request(path, init = {}) {
  const res = await fetch(`${baseUrl}${path}`, init);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function postTask(url) {
  return request('/tasks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, type: 'direct', filename: 'error.mp4' }),
  });
}

async function waitForTask(taskId) {
  let task;
  for (let i = 0; i < 80; i++) {
    const result = await request(`/tasks/${taskId}`);
    task = result.body;
    if (task.status === 'completed' || task.status === 'failed') break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return task;
}

describe('E2E - API error states', () => {
  it('preserves explicit errorCode for HTTP 401 auth failures', async () => {
    await startMediaServer(401);
    await startDownloader();

    const created = await postTask(`${mediaBaseUrl}/auth.mp4`);
    expect(created.status).toBe(201);

    const task = await waitForTask(created.body.taskId);
    expect(task.status).toBe('failed');
    expect(task.error).toContain('HTTP 401');
    expect(task.errorCode).toBe('AUTH_EXPIRED');
  });

  it('preserves explicit errorCode for HTTP 403 failures', async () => {
    await startMediaServer(403);
    await startDownloader();

    const created = await postTask(`${mediaBaseUrl}/forbidden.mp4`);
    expect(created.status).toBe(201);

    const task = await waitForTask(created.body.taskId);
    expect(task.status).toBe('failed');
    expect(task.error).toContain('HTTP 403');
    expect(task.errorCode).toBe('HTTP_FORBIDDEN');
  });

  it('preserves explicit errorCode for HTTP 404 failures', async () => {
    await startMediaServer(404);
    await startDownloader();

    const created = await postTask(`${mediaBaseUrl}/missing.mp4`);
    expect(created.status).toBe(201);

    const task = await waitForTask(created.body.taskId);
    expect(task.status).toBe('failed');
    expect(task.error).toContain('HTTP 404');
    expect(task.errorCode).toBe('HTTP_NOT_FOUND');
  });

  it('preserves NETWORK_ERROR for connection failures', async () => {
    await startDownloader();

    const created = await postTask('http://127.0.0.1:9/not-listening.mp4');
    expect(created.status).toBe(201);

    const task = await waitForTask(created.body.taskId);
    expect(task.status).toBe('failed');
    expect(task.errorCode).toBe('NETWORK_ERROR');
  });

  it('preserves DISK_ERROR when output directory cannot be created', async () => {
    workDir = mkdtempSync(join(process.cwd(), '.tmp-e2e-error-'));
    const blockedOutputDir = join(workDir, 'blocked-output');
    writeFileSync(blockedOutputDir, 'not a directory');
    app = createApp({
      port: 0,
      configPath: join(workDir, 'config.json'),
    });
    app._config.update({ outputDir: blockedOutputDir, retryCount: 0, timeout: 500 });
    await app.start();
    baseUrl = `http://127.0.0.1:${app.address().port}`;
    await startMediaServer(200);

    const created = await postTask(`${mediaBaseUrl}/video.mp4`);
    expect(created.status).toBe(201);

    const task = await waitForTask(created.body.taskId);
    expect(task.status).toBe('failed');
    expect(task.errorCode).toBe('DISK_ERROR');
  });
});
