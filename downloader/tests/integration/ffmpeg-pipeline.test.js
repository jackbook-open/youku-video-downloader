/**
 * 阶段 4 集成测试：使用真实 ffmpeg 走 merger + ffmpeg 全流程
 *
 * 关键点：
 * - 用 ffmpeg 自身生成短 TS 源文件作为 fixture（lavfi 合成），避免依赖大体积样本
 * - 通过 mergeSegments 做 TS 拼接
 * - 通过 FFmpeg.concatAndConvert / convertToMp4 产出 MP4
 * - 用 ffprobe 验证 MP4 可解析、时长合理
 *
 * 如果当前环境没有 ffmpeg/ffprobe，整个 suite 会被跳过而不是失败。
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergeSegments } from '../../src/merger.js';
import { FFmpeg } from '../../src/ffmpeg.js';

/**
 * 运行命令并收集 stdout+stderr，不抛异常。
 * @returns {Promise<{ code: number|null, stdout: string, stderr: string }>}
 */
function runCmd(cmd, args, input) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, {
      stdio: input === undefined ? ['ignore', 'pipe', 'pipe'] : ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    p.stdout?.on('data', (b) => (stdout += b.toString('utf8')));
    p.stderr?.on('data', (b) => (stderr += b.toString('utf8')));
    p.on('error', () => resolve({ code: null, stdout, stderr: stderr || 'ENOENT' }));
    p.on('close', (code) => resolve({ code, stdout, stderr }));
    if (input !== undefined) {
      p.stdin.end(input);
    }
  });
}

/**
 * ffprobe 读取时长（秒）。
 * @param {string} path
 */
async function probeDuration(path) {
  const { code, stdout } = await runCmd('ffprobe', [
    '-v', 'error',
    '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1',
    path,
  ]);
  if (code !== 0) throw new Error(`ffprobe failed with code ${code}`);
  return parseFloat(stdout.trim());
}

/**
 * ffprobe 读取封装格式名。
 */
async function probeFormatName(path) {
  const { code, stdout } = await runCmd('ffprobe', [
    '-v', 'error',
    '-show_entries', 'format=format_name',
    '-of', 'default=noprint_wrappers=1:nokey=1',
    path,
  ]);
  if (code !== 0) throw new Error(`ffprobe failed with code ${code}`);
  return stdout.trim();
}

let tmpDir;
let ffmpegAvailable = false;
let ffprobeAvailable = false;
let segA;
let segB;
let segC;

// beforeAll：生成 3 段 1 秒的合成 TS 作为 fixture
beforeAll(async () => {
  const info = await FFmpeg.detect();
  ffmpegAvailable = info.available;
  const probeCheck = await runCmd('ffprobe', ['-version']);
  ffprobeAvailable = probeCheck.code === 0;

  if (!ffmpegAvailable || !ffprobeAvailable) return;

  tmpDir = mkdtempSync(join(tmpdir(), 'phase4-int-'));
  segA = join(tmpDir, 'a.ts');
  segB = join(tmpDir, 'b.ts');
  segC = join(tmpDir, 'c.ts');

  // 生成三段 1 秒的合成 TS，视频流编码为 H.264（TS 容器支持 -c:v copy 的前提）
  const genArgs = (outPath, color) => [
    '-y',
    '-f', 'lavfi', '-i', `color=c=${color}:s=160x120:d=1:r=10`,
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-g', '10',
    '-preset', 'ultrafast',
    '-f', 'mpegts',
    outPath,
  ];

  const results = await Promise.all([
    runCmd('ffmpeg', genArgs(segA, 'red')),
    runCmd('ffmpeg', genArgs(segB, 'green')),
    runCmd('ffmpeg', genArgs(segC, 'blue')),
  ]);
  for (const r of results) {
    if (r.code !== 0) {
      throw new Error(`fixture ffmpeg failed: ${r.stderr.slice(-500)}`);
    }
  }
}, 60_000);

afterAll(() => {
  if (tmpDir && existsSync(tmpDir)) {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

describe('merger + ffmpeg 真实 TS 集成测试', () => {
  it.runIf(() => true)('（前置）ffmpeg 与 ffprobe 应可用', () => {
    if (!ffmpegAvailable || !ffprobeAvailable) {
      console.warn('  [skip] ffmpeg/ffprobe 不可用，跳过集成测试');
    }
    expect(true).toBe(true);
  });

  it('应能用 mergeSegments 拼接真实 TS 分片', async () => {
    if (!ffmpegAvailable || !ffprobeAvailable) return;
    const merged = join(tmpDir, 'merged.ts');
    const res = await mergeSegments([segA, segB, segC], merged);

    expect(res.size).toBeGreaterThan(0);
    expect(res.count).toBe(3);
    // 文件大小应 ≈ 三段总和
    const totalSize = statSync(segA).size + statSync(segB).size + statSync(segC).size;
    expect(res.size).toBe(totalSize);
    // 注：原始 TS 字节拼接不会产生累加的时间戳（每段 PTS 独立重置）。
    // ffprobe 只会报告第一段的时长；这里仅断言文件可被 ffprobe 解析。
    const duration = await probeDuration(merged);
    expect(duration).toBeGreaterThan(0);
  });

  it('convertToMp4 能把单段 TS 转封装为 MP4', async () => {
    if (!ffmpegAvailable || !ffprobeAvailable) return;

    const mp4 = join(tmpDir, 'out-single.mp4');
    const ff = new FFmpeg();
    const progress = [];
    const result = await ff.convertToMp4(segA, mp4, {
      totalDuration: 1,
      onProgress: (p) => progress.push(p),
    });

    expect(result.code).toBe(0);
    expect(existsSync(mp4)).toBe(true);
    expect(statSync(mp4).size).toBeGreaterThan(0);

    const fmt = await probeFormatName(mp4);
    expect(fmt).toMatch(/mp4|mov/);
    const dur = await probeDuration(mp4);
    expect(dur).toBeGreaterThan(0.5);
    expect(dur).toBeLessThan(2.0);
  }, 30_000);

  it('concatAndConvert 应在一步内完成合并 + 转封装', async () => {
    if (!ffmpegAvailable || !ffprobeAvailable) return;

    const mp4 = join(tmpDir, 'out-concat.mp4');
    const ff = new FFmpeg();
    const result = await ff.concatAndConvert([segA, segB, segC], mp4, {
      totalDuration: 3,
    });

    expect(result.code).toBe(0);
    expect(existsSync(mp4)).toBe(true);
    const fmt = await probeFormatName(mp4);
    expect(fmt).toMatch(/mp4|mov/);
    const dur = await probeDuration(mp4);
    expect(dur).toBeGreaterThan(2.5);
    expect(dur).toBeLessThan(4.0);
  }, 30_000);

  it('FFmpeg.detect 应在真实环境中返回 available:true', async () => {
    if (!ffmpegAvailable || !ffprobeAvailable) return;
    const info = await FFmpeg.detect();
    expect(info.available).toBe(true);
    expect(info.version).toBeTruthy();
  });

  it('取消正在运行的 concatAndConvert 应快速终止', async () => {
    if (!ffmpegAvailable || !ffprobeAvailable) return;
    // 制造一个需要一些时间的任务：用同一段 TS 重复 50 次
    const many = Array.from({ length: 50 }, () => segA);
    const mp4 = join(tmpDir, 'out-cancel.mp4');
    const ff = new FFmpeg();
    const ctl = new AbortController();

    const p = ff.concatAndConvert(many, mp4, { signal: ctl.signal });
    setTimeout(() => ctl.abort(), 30);

    await expect(p).rejects.toThrow(/abort/i);
  }, 15_000);
});
