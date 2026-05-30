import { describe, it, expect, afterEach, afterAll, beforeAll } from 'vitest';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createCipheriv } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from '../../src/app.js';
import { FFmpeg } from '../../src/ffmpeg.js';
import { sequenceToIV } from '../../src/crypto.js';

let ffmpegAvailable = false;
let app;
let mediaServer;
let workDir;
let baseUrl;
let mediaBaseUrl;
let fixturesDir;
let tsFixtures;

beforeAll(async () => {
  ffmpegAvailable = (await FFmpeg.detect()).available;
  if (!ffmpegAvailable) return;

  fixturesDir = mkdtempSync(join(process.cwd(), '.tmp-e2e-fixtures-'));
  tsFixtures = [
    join(fixturesDir, 'seg0.ts'),
    join(fixturesDir, 'seg1.ts'),
  ];
  const colors = ['red', 'blue'];
  await Promise.all(tsFixtures.map((outPath, index) => runFfmpeg([
    '-y',
    '-f', 'lavfi', '-i', `color=c=${colors[index]}:s=160x120:d=1:r=10`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-g', '10', '-preset', 'ultrafast',
    '-f', 'mpegts', outPath,
  ])));
});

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

afterAll(() => {
  if (fixturesDir) {
    rmSync(fixturesDir, { recursive: true, force: true });
    fixturesDir = null;
  }
});

async function runFfmpeg(args) {
  await new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', args, { stdio: 'ignore', windowsHide: true });
    proc.on('error', reject);
    proc.on('close', (code) => code === 0 ? resolve() : reject(new Error(`ffmpeg exited with ${code}`)));
  });
}

async function startFixtureServer(routes) {
  await new Promise((resolve) => {
    mediaServer = createServer((req, res) => {
      const { pathname } = new URL(req.url, 'http://127.0.0.1');
      const handler = routes[pathname];
      if (!handler) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      handler(req, res);
    });
    mediaServer.listen(0, '127.0.0.1', () => {
      mediaBaseUrl = `http://127.0.0.1:${mediaServer.address().port}`;
      resolve();
    });
  });
}

async function startDownloader(overrides = {}) {
  workDir = mkdtempSync(join(process.cwd(), '.tmp-e2e-hls-'));
  const outputDir = join(workDir, 'downloads');
  app = createApp({
    port: 0,
    configPath: join(workDir, 'config.json'),
  });
  app._config.update({
    outputDir,
    segmentConcurrency: 2,
    retryCount: 1,
    retryDelay: 5,
    timeout: 5000,
    ...overrides,
  });
  if (overrides.ffmpegPath) {
    await app._refreshFfmpegInfo();
  }
  await app.start();
  baseUrl = `http://127.0.0.1:${app.address().port}`;
  return outputDir;
}

async function request(path, init = {}) {
  const res = await fetch(`${baseUrl}${path}`, init);
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function postTask(task) {
  return request('/tasks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(task),
  });
}

async function waitForTask(taskId) {
  let task;
  for (let i = 0; i < 160; i++) {
    const result = await request(`/tasks/${taskId}`);
    task = result.body;
    if (task.status === 'completed' || task.status === 'failed') break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return task;
}

function mediaPlaylist(segmentNames) {
  return [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:2',
    '#EXT-X-MEDIA-SEQUENCE:0',
    ...segmentNames.flatMap((name) => ['#EXTINF:1,', name]),
    '#EXT-X-ENDLIST',
  ].join('\n');
}

function encryptedPlaylist(keyName, segmentNames) {
  return [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:2',
    '#EXT-X-MEDIA-SEQUENCE:0',
    `#EXT-X-KEY:METHOD=AES-128,URI="${keyName}"`,
    ...segmentNames.flatMap((name) => ['#EXTINF:1,', name]),
    '#EXT-X-ENDLIST',
  ].join('\n');
}

function segmentBody(index) {
  if (ffmpegAvailable && tsFixtures) return readFileSync(tsFixtures[index]);
  return Buffer.alloc(256, 0x41 + index);
}

describe('E2E - API HLS downloads', () => {
  it('downloads unencrypted HLS through the HTTP API and produces MP4 when ffmpeg is available', async () => {
    const segments = [segmentBody(0), segmentBody(1)];
    await startFixtureServer({
      '/hls/index.m3u8': (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(mediaPlaylist(['seg0.ts', 'seg1.ts']));
      },
      '/hls/seg0.ts': (req, res) => { res.writeHead(200); res.end(segments[0]); },
      '/hls/seg1.ts': (req, res) => { res.writeHead(200); res.end(segments[1]); },
    });
    const outputDir = await startDownloader();

    const created = await postTask({
      url: `${mediaBaseUrl}/hls/index.m3u8`,
      type: 'hls',
      title: 'e2e-hls',
      filename: 'e2e-hls.mp4',
    });
    expect(created.status).toBe(201);

    const task = await waitForTask(created.body.taskId);
    expect(task.status).toBe('completed');
    expect(existsSync(task.outputPath)).toBe(true);
    expect(task.outputPath).toBe(join(outputDir, ffmpegAvailable ? 'e2e-hls.mp4' : 'e2e-hls.ts'));
  }, 60_000);

  it('downloads AES-128 HLS through the HTTP API', async () => {
    const key = Buffer.from('0123456789abcdef0123456789abcdef', 'hex');
    const plaintexts = [segmentBody(0), segmentBody(1)];
    const ciphertexts = plaintexts.map((plain, index) => {
      const cipher = createCipheriv('aes-128-cbc', key, sequenceToIV(index));
      return Buffer.concat([cipher.update(plain), cipher.final()]);
    });
    let keyHits = 0;

    await startFixtureServer({
      '/secure/index.m3u8': (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(encryptedPlaylist('key.bin', ['seg0.ts', 'seg1.ts']));
      },
      '/secure/key.bin': (req, res) => { keyHits++; res.writeHead(200); res.end(key); },
      '/secure/seg0.ts': (req, res) => { res.writeHead(200); res.end(ciphertexts[0]); },
      '/secure/seg1.ts': (req, res) => { res.writeHead(200); res.end(ciphertexts[1]); },
    });
    await startDownloader();

    const created = await postTask({
      url: `${mediaBaseUrl}/secure/index.m3u8`,
      type: 'hls',
      title: 'e2e-aes',
      filename: 'e2e-aes.mp4',
    });
    expect(created.status).toBe(201);

    const task = await waitForTask(created.body.taskId);
    expect(task.status).toBe('completed');
    expect(existsSync(task.outputPath)).toBe(true);
    expect(keyHits).toBe(1);
  }, 60_000);

  it('falls back to TS output when ffmpeg is unavailable', async () => {
    const body = Buffer.alloc(128, 0x55);
    await startFixtureServer({
      '/fallback/index.m3u8': (req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end(mediaPlaylist(['seg0.ts', 'seg1.ts']));
      },
      '/fallback/seg0.ts': (req, res) => { res.writeHead(200); res.end(body); },
      '/fallback/seg1.ts': (req, res) => { res.writeHead(200); res.end(body); },
    });
    const outputDir = await startDownloader({ ffmpegPath: 'ffmpeg-not-installed-for-test' });

    const created = await postTask({
      url: `${mediaBaseUrl}/fallback/index.m3u8`,
      type: 'hls',
      title: 'e2e-fallback',
      filename: 'e2e-fallback.mp4',
    });
    expect(created.status).toBe(201);

    const task = await waitForTask(created.body.taskId);
    expect(task.status).toBe('completed');
    expect(task.outputPath).toBe(join(outputDir, 'e2e-fallback.ts'));
    expect(existsSync(task.outputPath)).toBe(true);
  }, 60_000);
});
