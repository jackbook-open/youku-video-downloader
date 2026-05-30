import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  existsSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// ---- 动态 mock node:child_process ----
// vi.hoisted 保证 mock 工厂在 import 之前定义
const spawnMock = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, spawn: spawnMock };
});

// 测试对象在 mock 声明后导入
const { FFmpeg } = await import('../../src/ffmpeg.js');

/**
 * 构造一个模拟的 ffmpeg 子进程，支持：
 * - 推送 stderr 行
 * - 在指定延迟后 exit
 * - 响应 kill() 调用
 */
function createFakeProc({ stderrChunks = [], exitCode = 0, exitDelayMs = 5 } = {}) {
  const proc = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stdin = { write: vi.fn(), end: vi.fn() };
  proc.pid = Math.floor(Math.random() * 100000) + 1000;
  proc.killed = false;
  proc.kill = vi.fn((sig) => {
    if (proc.killed) return true;
    proc.killed = true;
    // 模拟被 kill 的 ffmpeg 返回非 0 退出码
    setTimeout(() => {
      proc.emit('exit', null, sig || 'SIGTERM');
      proc.emit('close', null, sig || 'SIGTERM');
    }, 1);
    return true;
  });

  // 推送 stderr
  setTimeout(() => {
    for (const line of stderrChunks) {
      proc.stderr.emit('data', Buffer.from(line));
    }
  }, 1);

  // 正常退出
  if (exitCode !== null) {
    setTimeout(() => {
      if (proc.killed) return;
      proc.emit('exit', exitCode, null);
      proc.emit('close', exitCode, null);
    }, exitDelayMs);
  }

  return proc;
}

let tmpDir;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'ffmpeg-test-'));
  spawnMock.mockReset();
});

afterEach(() => {
  if (tmpDir && existsSync(tmpDir)) {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

describe('FFmpeg.detect — 检测', () => {
  it('应检测 ffmpeg 可用并返回版本号', async () => {
    spawnMock.mockImplementation(() =>
      createFakeProc({
        stderrChunks: [
          'ffmpeg version 6.1.1 Copyright (c) 2000-2023 the FFmpeg developers\n',
          'built with gcc 13.2.0\n',
        ],
        exitCode: 0,
      }),
    );

    const info = await FFmpeg.detect();

    expect(info.available).toBe(true);
    expect(info.version).toMatch(/6\.1\.1/);
    expect(info.path).toBe('ffmpeg');
    expect(spawnMock).toHaveBeenCalledWith('ffmpeg', ['-version'], expect.any(Object));
  });

  it('应支持自定义 ffmpeg 路径', async () => {
    spawnMock.mockImplementation(() =>
      createFakeProc({
        stderrChunks: ['ffmpeg version 5.0.0\n'],
        exitCode: 0,
      }),
    );

    const info = await FFmpeg.detect('/custom/path/ffmpeg');

    expect(info.available).toBe(true);
    expect(info.path).toBe('/custom/path/ffmpeg');
    expect(spawnMock).toHaveBeenCalledWith('/custom/path/ffmpeg', ['-version'], expect.any(Object));
  });

  it('ffmpeg 不可用时应返回 available=false', async () => {
    spawnMock.mockImplementation(() => {
      const proc = new EventEmitter();
      proc.stderr = new EventEmitter();
      proc.stdout = new EventEmitter();
      proc.kill = vi.fn();
      setTimeout(() => {
        const err = new Error('spawn ffmpeg ENOENT');
        err.code = 'ENOENT';
        proc.emit('error', err);
      }, 1);
      return proc;
    });

    const info = await FFmpeg.detect();

    expect(info.available).toBe(false);
    expect(info.error).toBeDefined();
    expect(info.version).toBeNull();
  });

  it('ffmpeg 退出码非 0 时应返回 available=false', async () => {
    spawnMock.mockImplementation(() =>
      createFakeProc({ stderrChunks: ['bad command\n'], exitCode: 1 }),
    );

    const info = await FFmpeg.detect();

    expect(info.available).toBe(false);
  });

  it('应从输出中解析包含中划线的版本号（如 4.4.2-0ubuntu0.22.04.1）', async () => {
    spawnMock.mockImplementation(() =>
      createFakeProc({
        stderrChunks: ['ffmpeg version 4.4.2-0ubuntu0.22.04.1 Copyright ...\n'],
        exitCode: 0,
      }),
    );

    const info = await FFmpeg.detect();

    expect(info.available).toBe(true);
    expect(info.version).toBe('4.4.2-0ubuntu0.22.04.1');
  });
});

describe('FFmpeg.convertToMp4 — 参数构建与进度', () => {
  it('应使用 -c copy 与 -movflags +faststart', async () => {
    let capturedArgs;
    spawnMock.mockImplementation((_cmd, args) => {
      capturedArgs = args;
      return createFakeProc({ exitCode: 0 });
    });

    const ff = new FFmpeg();
    const input = join(tmpDir, 'in.ts');
    const output = join(tmpDir, 'out.mp4');
    writeFileSync(input, Buffer.alloc(100));

    await ff.convertToMp4(input, output);

    expect(capturedArgs).toContain('-c');
    expect(capturedArgs).toContain('copy');
    expect(capturedArgs).toContain('-movflags');
    expect(capturedArgs).toContain('+faststart');
    expect(capturedArgs).toContain('-y');
    expect(capturedArgs).toContain(input);
    expect(capturedArgs[capturedArgs.length - 1]).toBe(output);
  });

  it('应从 stderr 解析 time= 并触发进度回调', async () => {
    spawnMock.mockImplementation(() =>
      createFakeProc({
        stderrChunks: [
          'Input #0, mpegts, from ...\n',
          'frame=  100 fps=50 q=-1.0 size=  1024kB time=00:00:05.00 bitrate=...\n',
          'frame=  200 fps=50 q=-1.0 size=  2048kB time=00:00:10.50 bitrate=...\n',
        ],
        exitCode: 0,
      }),
    );

    const progressEvents = [];
    const ff = new FFmpeg();
    const input = join(tmpDir, 'in.ts');
    const output = join(tmpDir, 'out.mp4');
    writeFileSync(input, Buffer.alloc(100));

    await ff.convertToMp4(input, output, {
      totalDuration: 60,
      onProgress: (p) => progressEvents.push({ ...p }),
    });

    expect(progressEvents.length).toBeGreaterThanOrEqual(2);
    expect(progressEvents[0].currentTime).toBeCloseTo(5, 1);
    expect(progressEvents[1].currentTime).toBeCloseTo(10.5, 1);
    // 进度百分比 = currentTime / totalDuration
    expect(progressEvents[1].percent).toBeCloseTo(10.5 / 60, 2);
  });

  it('应正确处理含中文的文件路径', async () => {
    let capturedArgs;
    spawnMock.mockImplementation((_cmd, args) => {
      capturedArgs = args;
      return createFakeProc({ exitCode: 0 });
    });

    const ff = new FFmpeg();
    const input = join(tmpDir, '中文输入.ts');
    const output = join(tmpDir, '中文输出.mp4');
    writeFileSync(input, Buffer.alloc(100));

    await ff.convertToMp4(input, output);

    expect(capturedArgs).toContain(input);
    expect(capturedArgs).toContain(output);
  });

  it('应在退出码非 0 时抛错并包含 stderr 尾部', async () => {
    spawnMock.mockImplementation(() =>
      createFakeProc({
        stderrChunks: [
          'Input #0, mpegts\n',
          'Error opening output file: Invalid argument\n',
          'Conversion failed!\n',
        ],
        exitCode: 1,
      }),
    );

    const ff = new FFmpeg();
    const input = join(tmpDir, 'in.ts');
    const output = join(tmpDir, 'out.mp4');
    writeFileSync(input, Buffer.alloc(10));

    await expect(ff.convertToMp4(input, output)).rejects.toThrow(
      /exit code 1|Conversion failed|Invalid argument/i,
    );
  });

  it('应在 input 不存在时快速失败', async () => {
    const ff = new FFmpeg();
    const input = join(tmpDir, 'nope.ts');
    const output = join(tmpDir, 'out.mp4');

    await expect(ff.convertToMp4(input, output)).rejects.toThrow(/not found|ENOENT|不存在/i);
  });

  it('应在 input 为空时报错', async () => {
    const ff = new FFmpeg();
    await expect(ff.convertToMp4('', 'out.mp4')).rejects.toThrow();
    await expect(ff.convertToMp4('in.ts', '')).rejects.toThrow();
  });
});

describe('FFmpeg.concatAndConvert — concat demuxer', () => {
  it('应生成 concat 文件列表并使用 -f concat -safe 0', async () => {
    let capturedArgs;
    let concatListPath;
    spawnMock.mockImplementation((_cmd, args) => {
      capturedArgs = args;
      const idx = args.indexOf('-i');
      concatListPath = args[idx + 1];
      return createFakeProc({ exitCode: 0 });
    });

    const ff = new FFmpeg();
    const seg1 = join(tmpDir, 's1.ts');
    const seg2 = join(tmpDir, 's2.ts');
    const seg3 = join(tmpDir, 's3.ts');
    writeFileSync(seg1, Buffer.alloc(10));
    writeFileSync(seg2, Buffer.alloc(10));
    writeFileSync(seg3, Buffer.alloc(10));
    const output = join(tmpDir, 'out.mp4');

    // 通过 onBeforeSpawn 钩子拦截：在 spawn 前读 concat 文件
    const read = [];
    spawnMock.mockImplementation((_cmd, args) => {
      capturedArgs = args;
      const idx = args.indexOf('-i');
      const listPath = args[idx + 1];
      concatListPath = listPath;
      if (existsSync(listPath)) {
        read.push(readFileSync(listPath, 'utf8'));
      }
      return createFakeProc({ exitCode: 0 });
    });

    await ff.concatAndConvert([seg1, seg2, seg3], output);

    expect(capturedArgs).toContain('-f');
    expect(capturedArgs).toContain('concat');
    expect(capturedArgs).toContain('-safe');
    expect(capturedArgs).toContain('0');
    expect(capturedArgs).toContain('-c');
    expect(capturedArgs).toContain('copy');

    expect(read[0]).toContain('file ');
    expect(read[0].split('\n').filter(Boolean).length).toBe(3);
  });

  it('应在单引号路径中正确转义', async () => {
    let concatListContent = '';
    spawnMock.mockImplementation((_cmd, args) => {
      const idx = args.indexOf('-i');
      const listPath = args[idx + 1];
      if (existsSync(listPath)) {
        concatListContent = readFileSync(listPath, 'utf8');
      }
      return createFakeProc({ exitCode: 0 });
    });

    const ff = new FFmpeg();
    const trickyPath = join(tmpDir, "它'可能包含.ts");
    writeFileSync(trickyPath, Buffer.alloc(10));
    const output = join(tmpDir, 'out.mp4');

    await ff.concatAndConvert([trickyPath], output);

    // ffmpeg concat 文件要求：file '...'，内部单引号写成 '\''
    expect(concatListContent).toContain("'\\''");
  });

  it('应在合并完成后清理 concat 列表临时文件', async () => {
    let listPath;
    spawnMock.mockImplementation((_cmd, args) => {
      const idx = args.indexOf('-i');
      listPath = args[idx + 1];
      return createFakeProc({ exitCode: 0 });
    });

    const ff = new FFmpeg();
    const seg = join(tmpDir, 's.ts');
    writeFileSync(seg, Buffer.alloc(10));

    await ff.concatAndConvert([seg], join(tmpDir, 'out.mp4'));

    expect(existsSync(listPath)).toBe(false);
  });

  it('失败时仍应清理 concat 列表临时文件', async () => {
    let listPath;
    spawnMock.mockImplementation((_cmd, args) => {
      const idx = args.indexOf('-i');
      listPath = args[idx + 1];
      return createFakeProc({
        stderrChunks: ['fatal\n'],
        exitCode: 1,
      });
    });

    const ff = new FFmpeg();
    const seg = join(tmpDir, 's.ts');
    writeFileSync(seg, Buffer.alloc(10));

    await expect(
      ff.concatAndConvert([seg], join(tmpDir, 'out.mp4')),
    ).rejects.toThrow();

    expect(existsSync(listPath)).toBe(false);
  });

  it('应拒绝空 segmentFiles', async () => {
    const ff = new FFmpeg();
    await expect(
      ff.concatAndConvert([], join(tmpDir, 'out.mp4')),
    ).rejects.toThrow(/empty|no segments/i);
  });
});

describe('FFmpeg — 取消与超时', () => {
  it('应支持通过 AbortSignal 取消正在进行的转换', async () => {
    let fakeProc;
    spawnMock.mockImplementation(() => {
      fakeProc = createFakeProc({
        stderrChunks: ['frame=  1 time=00:00:00.10\n'],
        exitCode: null, // 不自动退出，等待被 kill
      });
      return fakeProc;
    });

    const ff = new FFmpeg();
    const input = join(tmpDir, 'in.ts');
    writeFileSync(input, Buffer.alloc(100));
    const output = join(tmpDir, 'out.mp4');

    const ctl = new AbortController();
    const p = ff.convertToMp4(input, output, { signal: ctl.signal });

    // 等一小会儿让 spawn 完成
    await new Promise((r) => setTimeout(r, 20));
    ctl.abort();

    await expect(p).rejects.toThrow(/abort|cancel/i);
    expect(fakeProc.kill).toHaveBeenCalled();
  });

  it('kill() 应终止正在运行的进程', async () => {
    let fakeProc;
    spawnMock.mockImplementation(() => {
      fakeProc = createFakeProc({ exitCode: null });
      return fakeProc;
    });

    const ff = new FFmpeg();
    const input = join(tmpDir, 'in.ts');
    writeFileSync(input, Buffer.alloc(100));

    const p = ff.convertToMp4(input, join(tmpDir, 'out.mp4'));
    await new Promise((r) => setTimeout(r, 20));

    ff.kill();

    await expect(p).rejects.toThrow();
    expect(fakeProc.kill).toHaveBeenCalled();
  });

  it('超时应终止进程并抛错', async () => {
    spawnMock.mockImplementation(() =>
      createFakeProc({ exitCode: null }),
    );

    const ff = new FFmpeg();
    const input = join(tmpDir, 'in.ts');
    writeFileSync(input, Buffer.alloc(100));

    const p = ff.convertToMp4(input, join(tmpDir, 'out.mp4'), {
      timeout: 30,
    });

    await expect(p).rejects.toThrow(/timeout|超时/i);
  });

  it('预先取消的 signal 应不启动 ffmpeg', async () => {
    spawnMock.mockImplementation(() => createFakeProc({ exitCode: 0 }));

    const ff = new FFmpeg();
    const input = join(tmpDir, 'in.ts');
    writeFileSync(input, Buffer.alloc(100));

    const ctl = new AbortController();
    ctl.abort();

    await expect(
      ff.convertToMp4(input, join(tmpDir, 'out.mp4'), { signal: ctl.signal }),
    ).rejects.toThrow(/abort/i);

    expect(spawnMock).not.toHaveBeenCalled();
  });
});

describe('FFmpeg — stderr 错误信息收集', () => {
  it('应在失败时包含 stderr 最后若干行', async () => {
    const lines = [];
    for (let i = 0; i < 50; i++) {
      lines.push(`stderr line ${i}\n`);
    }
    lines.push('Error: catastrophic\n');
    spawnMock.mockImplementation(() =>
      createFakeProc({ stderrChunks: lines, exitCode: 1 }),
    );

    const ff = new FFmpeg();
    const input = join(tmpDir, 'in.ts');
    writeFileSync(input, Buffer.alloc(10));

    try {
      await ff.convertToMp4(input, join(tmpDir, 'out.mp4'));
      throw new Error('should have thrown');
    } catch (err) {
      expect(err.message).toContain('catastrophic');
      // 错误对象应暴露 stderr 尾部以便上层上报
      expect(err.stderr).toBeDefined();
      expect(err.stderr.split('\n').length).toBeLessThanOrEqual(25);
    }
  });
});
