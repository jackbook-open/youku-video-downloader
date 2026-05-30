import { test, expect, chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const EXTENSION_DIR = resolve('extension');
const DOWNLOADER_PORT = 9210;

let context;
let userDataDir;
let downloaderServer;
let tasks;
let receivedTasks;
let cancelHits;
let openHits;
let config;

async function launchExtension() {
  userDataDir = mkdtempSync(join(process.cwd(), '.tmp-extension-'));
  try {
    context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      args: [
        `--disable-extensions-except=${EXTENSION_DIR}`,
        `--load-extension=${EXTENSION_DIR}`,
      ],
    });
  } catch (error) {
    throw new Error(
      [
        'Unable to launch Chromium with the MV3 extension.',
        `Reason: ${error.message}`,
        'Reproduce with: npm run test:extension',
        'If Playwright browsers are missing, run: npx playwright install chromium',
      ].join('\n'),
    );
  }

  let worker = context.serviceWorkers()[0];
  if (!worker) {
    worker = await context.waitForEvent('serviceworker', { timeout: 15_000 });
  }
  const extensionId = worker.url().split('/')[2];
  return { worker, extensionId };
}

async function closeExtension() {
  if (context) {
    const closingContext = context;
    context = null;
    await Promise.race([
      closingContext.close(),
      new Promise((resolve) => setTimeout(resolve, 10_000)),
    ]);
  }
  if (userDataDir) {
    try {
      rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // Chromium can hold profile files briefly on Windows; the temp prefix keeps leftovers identifiable.
    }
    userDataDir = null;
  }
}

async function startDownloaderServer() {
  tasks = [
    {
      taskId: 'task_polling',
      url: 'https://cdn.example.test/video.mp4',
      type: 'direct',
      filename: 'existing.mp4',
      status: 'downloading',
      percent: 42,
      speed: '1.0 MB/s',
      eta: 10,
      segments: { total: 1, done: 0, failed: 0 },
      error: null,
    },
    {
      taskId: 'task_failed',
      url: 'https://cdn.example.test/missing.mp4',
      type: 'direct',
      filename: 'failed.mp4',
      status: 'failed',
      percent: 12,
      speed: '0 B/s',
      eta: 0,
      segments: { total: 1, done: 0, failed: 1 },
      error: 'HTTP 404: Not Found',
      errorCode: 'HTTP_NOT_FOUND',
    },
    {
      taskId: 'task_done',
      url: 'https://cdn.example.test/done.mp4',
      type: 'direct',
      filename: 'done.mp4',
      status: 'completed',
      percent: 100,
      speed: '0 B/s',
      eta: 0,
      segments: { total: 1, done: 1, failed: 0 },
      fileSize: 1024,
      outputPath: 'D:\\Downloads\\Youku\\done.mp4',
      completedAt: Date.now(),
      error: null,
    },
  ];
  receivedTasks = [];
  cancelHits = [];
  openHits = [];
  config = { outputDir: 'D:\\Downloads\\Youku' };

  downloaderServer = createServer((req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${DOWNLOADER_PORT}`);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === 'GET' && url.pathname === '/status') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        version: 'test',
        ffmpeg: { available: true, version: 'test-ffmpeg', path: 'ffmpeg' },
        tasks: { active: 1, queued: 0, completed: 0, failed: 0, canceled: 0, total: tasks.length },
        config,
      }));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/config') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(config));
      return;
    }

    if (req.method === 'PUT' && url.pathname === '/config') {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        config = { ...config, ...body };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, config }));
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/config/validate-output-dir') {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, outputDir: body.outputDir }));
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/tasks') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ tasks }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/tasks') {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        receivedTasks.push(body);
        const task = {
          taskId: 'task_submitted',
          ...body,
          filename: 'submitted.mp4',
          status: 'queued',
          percent: 0,
          segments: { total: 1, done: 0, failed: 0 },
          error: null,
        };
        tasks.unshift(task);
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, taskId: task.taskId, status: task.status, filename: task.filename }));
      });
      return;
    }

    const taskMatch = /^\/tasks\/([^/]+)$/.exec(url.pathname);
    if (req.method === 'DELETE' && taskMatch) {
      const taskId = decodeURIComponent(taskMatch[1]);
      cancelHits.push(taskId);
      tasks = tasks.map((task) => task.taskId === taskId ? { ...task, status: 'canceled' } : task);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, taskId, previousStatus: 'downloading', newStatus: 'canceled' }));
      return;
    }

    const openMatch = /^\/tasks\/([^/]+)\/open$/.exec(url.pathname);
    if (req.method === 'POST' && openMatch) {
      const taskId = decodeURIComponent(openMatch[1]);
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        openHits.push({ taskId, target: body.target });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, target: body.target, path: config.outputDir }));
      });
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, code: 'NOT_FOUND', error: 'not found' }));
  });

  await new Promise((resolve, reject) => {
    downloaderServer.once('error', reject);
    downloaderServer.listen(DOWNLOADER_PORT, '127.0.0.1', resolve);
  }).catch((error) => {
    throw new Error(
      [
        `Unable to bind test downloader on 127.0.0.1:${DOWNLOADER_PORT}.`,
        `Reason: ${error.message}`,
        'Stop the local downloader or rerun: npm run test:extension',
      ].join('\n'),
    );
  });
}

async function stopDownloaderServer() {
  if (downloaderServer) {
    if (typeof downloaderServer.closeAllConnections === 'function') {
      downloaderServer.closeAllConnections();
    }
    await new Promise((resolve) => downloaderServer.close(() => resolve()));
    downloaderServer = null;
  }
}

test.afterEach(async () => {
  await stopDownloaderServer();
  await closeExtension();
});

test('loads MV3 extension popup and shows downloader disconnected state', async () => {
  const { extensionId } = await launchExtension();

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);

  await expect(popup.locator('#downloaderStatusTitle')).toContainText('未连接');
  await expect(popup.locator('#downloaderStatusDetail')).toContainText('npm run start --workspace=downloader');
});

test('popup submits, polls, and cancels tasks through background downloader client', async () => {
  await startDownloaderServer();
  const { worker, extensionId } = await launchExtension();

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  const tabId = await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab.id;
  });

  await worker.evaluate(async ({ tabId: activeTabId }) => {
    await chrome.storage.session.set({
      [`videoUrls_${activeTabId}`]: [
        {
          url: 'https://cdn.example.test/video.mp4',
          quality: '720p',
          isPlaylist: false,
          headers: { Referer: 'https://v.youku.com/' },
          timestamp: Date.now(),
          analysis: null,
        },
      ],
    });
  }, { tabId });

  await expect(popup.locator('#downloaderStatusTitle')).toContainText('已连接');
  await expect(popup.locator('#outputDirInput')).toHaveValue('D:\\Downloads\\Youku');
  await expect(popup.locator('#taskSummary')).toContainText('个进行中');
  await popup.locator('#btnRefresh').click();
  await expect(popup.locator('.task-error')).toContainText('[HTTP_NOT_FOUND] HTTP 404: Not Found');
  await expect(popup.locator('.task-complete-info')).toContainText('done.mp4');
  await popup.locator('#outputDirInput').fill('D:\\Videos\\Youku');
  await popup.locator('#btnSaveOutputDir').click();
  await expect(popup.locator('#outputDirHint')).toContainText('目录已保存');
  expect(config.outputDir).toBe('D:\\Videos\\Youku');
  await popup.locator('.btn-open-folder').first().click();
  await expect.poll(() => openHits.length).toBe(1);
  await popup.locator('.task-item', { hasText: 'done.mp4' }).click({ button: 'right' });
  await expect(popup.locator('#taskContextMenu')).toBeVisible();
  await expect(popup.locator('#taskContextMenu [data-action="open-file"]')).toBeVisible();
  await popup.locator('#taskContextMenu [data-action="open-file"]').click();
  await expect.poll(() => openHits.length).toBe(2);
  expect(openHits[1]).toMatchObject({ taskId: 'task_done', target: 'file' });
  await expect(popup.locator('.btn-submit')).toBeEnabled();
  await popup.locator('.btn-submit').click();

  await expect.poll(() => receivedTasks.length).toBe(1);
  expect(receivedTasks[0]).toMatchObject({
    url: 'https://cdn.example.test/video.mp4',
    type: 'direct',
    quality: '720p',
  });

  await expect(popup.locator('.task-item').first()).toContainText('submitted.mp4');
  await expect(popup.locator('.btn-cancel').first()).toBeVisible();
  await popup.locator('.btn-cancel').first().click();

  await expect.poll(() => cancelHits.length).toBe(1);
  expect(cancelHits[0]).toBe('task_submitted');
});

test('popup submits an HLS task through background downloader client', async () => {
  await startDownloaderServer();
  const { worker, extensionId } = await launchExtension();

  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  const tabId = await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab.id;
  });

  await worker.evaluate(async ({ tabId: activeTabId }) => {
    await chrome.storage.session.set({
      [`videoUrls_${activeTabId}`]: [
        {
          url: 'https://cdn.example.test/master.m3u8',
          quality: '1080p',
          isPlaylist: true,
          headers: { Referer: 'https://v.youku.com/' },
          timestamp: Date.now(),
          analysis: {
            totalDuration: 60,
            segmentCount: 3,
            isMasterPlaylist: false,
            subPlaylistUrls: [],
            segmentUrls: ['https://cdn.example.test/seg0.ts'],
          },
        },
      ],
    });
  }, { tabId });

  await expect(popup.locator('#downloaderStatus')).toHaveClass(/connected/);
  await popup.locator('#btnRefresh').click();
  await expect(popup.locator('.btn-submit')).toBeEnabled();
  await popup.locator('.btn-submit').click();

  await expect.poll(() => receivedTasks.length).toBe(1);
  expect(receivedTasks[0]).toMatchObject({
    url: 'https://cdn.example.test/master.m3u8',
    type: 'hls',
    quality: '1080p',
  });
});
