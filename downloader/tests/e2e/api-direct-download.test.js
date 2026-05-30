import { describe, it, expect, afterEach } from 'vitest';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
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

async function startMediaServer(body) {
  await new Promise((resolve) => {
    mediaServer = createServer((req, res) => {
      res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Content-Length': String(body.length),
      });
      res.end(body);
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
  return {
    status: res.status,
    body: text ? JSON.parse(text) : null,
  };
}

async function postJson(path, body) {
  return request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('E2E - API direct download', () => {
  it('creates a task through HTTP API and writes the final file', async () => {
    workDir = mkdtempSync(join(process.cwd(), '.tmp-e2e-'));
    const outputDir = join(workDir, 'downloads');
    const body = Buffer.from('e2e direct media body');

    await startMediaServer(body);

    app = createApp({
      port: 0,
      configPath: join(workDir, 'config.json'),
    });
    app._config.update({ outputDir });
    await app.start();
    baseUrl = `http://127.0.0.1:${app.address().port}`;

    const created = await postJson('/tasks', {
      url: `${mediaBaseUrl}/video.mp4`,
      type: 'direct',
      title: 'e2e-direct',
      filename: 'e2e-direct.mp4',
    });

    expect(created.status).toBe(201);
    expect(created.body.success).toBe(true);

    let task;
    for (let i = 0; i < 100; i++) {
      const result = await request(`/tasks/${created.body.taskId}`);
      task = result.body;
      if (task.status === 'completed' || task.status === 'failed') break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }

    expect(task.status).toBe('completed');
    expect(task.outputPath).toBe(join(outputDir, 'e2e-direct.mp4'));
    expect(existsSync(task.outputPath)).toBe(true);
    expect(readFileSync(task.outputPath)).toEqual(body);
  });
});
