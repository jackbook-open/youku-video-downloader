import { describe, it, expect } from 'vitest';
import {
  sanitizeFilename,
  generateTaskId,
  isValidUrl,
  isPathSafe,
  formatSpeed,
  formatEta,
} from '../../src/utils.js';
import { resolve } from 'node:path';

describe('sanitizeFilename', () => {
  it('应替换 Windows 非法字符', () => {
    expect(sanitizeFilename('a<b>c:d"e/f\\g|h?i*j')).toBe('a_b_c_d_e_f_g_h_i_j');
  });

  it('应替换控制字符', () => {
    expect(sanitizeFilename('a\x00b\x1fc')).toBe('a_b_c');
  });

  it('应移除前后空白和点', () => {
    expect(sanitizeFilename('  hello.  ')).toBe('hello');
  });

  it('应截断过长文件名，保留扩展名', () => {
    const long = 'a'.repeat(300) + '.mp4';
    const result = sanitizeFilename(long);
    expect(result.length).toBeLessThanOrEqual(200);
    expect(result.endsWith('.mp4')).toBe(true);
  });

  it('应为空输入返回占位名', () => {
    expect(sanitizeFilename('')).toBe('untitled');
    expect(sanitizeFilename(null)).toBe('untitled');
    expect(sanitizeFilename(undefined)).toBe('untitled');
  });

  it('应处理纯非法字符输入', () => {
    expect(sanitizeFilename('///')).toBe('untitled');
  });

  it('应避免 Windows 保留名', () => {
    const r1 = sanitizeFilename('CON');
    expect(r1).not.toBe('CON');
    expect(r1.toLowerCase()).toContain('con');
    const r2 = sanitizeFilename('PRN.mp4');
    expect(r2).not.toBe('PRN.mp4');
  });
});

describe('generateTaskId', () => {
  it('应生成以 task_ 开头的 ID', () => {
    const id = generateTaskId();
    expect(id.startsWith('task_')).toBe(true);
  });

  it('应生成唯一 ID', () => {
    const ids = new Set();
    for (let i = 0; i < 100; i++) {
      ids.add(generateTaskId());
    }
    expect(ids.size).toBe(100);
  });
});

describe('isValidUrl', () => {
  it('应接受 http/https URL', () => {
    expect(isValidUrl('http://example.com/video.m3u8')).toBe(true);
    expect(isValidUrl('https://example.com/video.m3u8')).toBe(true);
  });

  it('应拒绝非 http(s) 协议', () => {
    expect(isValidUrl('ftp://example.com/a')).toBe(false);
    expect(isValidUrl('file:///etc/passwd')).toBe(false);
    expect(isValidUrl('javascript:alert(1)')).toBe(false);
  });

  it('应拒绝空和非字符串', () => {
    expect(isValidUrl('')).toBe(false);
    expect(isValidUrl(null)).toBe(false);
    expect(isValidUrl(undefined)).toBe(false);
    expect(isValidUrl(123)).toBe(false);
  });

  it('应拒绝格式错误的 URL', () => {
    expect(isValidUrl('not a url')).toBe(false);
    expect(isValidUrl('http://')).toBe(false);
  });
});

describe('isPathSafe', () => {
  const baseDir = resolve('/tmp/downloads');

  it('应接受 baseDir 下的子路径', () => {
    expect(isPathSafe(resolve(baseDir, 'a.mp4'), baseDir)).toBe(true);
    expect(isPathSafe(resolve(baseDir, 'sub/a.mp4'), baseDir)).toBe(true);
  });

  it('应拒绝目录穿越', () => {
    expect(isPathSafe(resolve(baseDir, '../secret'), baseDir)).toBe(false);
    expect(isPathSafe(resolve('/etc/passwd'), baseDir)).toBe(false);
  });

  it('应处理与 baseDir 相同的路径', () => {
    expect(isPathSafe(baseDir, baseDir)).toBe(true);
  });
});

describe('formatSpeed', () => {
  it('应格式化 B/s', () => {
    expect(formatSpeed(500)).toBe('500 B/s');
  });

  it('应格式化 KB/s', () => {
    expect(formatSpeed(2048)).toBe('2.0 KB/s');
  });

  it('应格式化 MB/s', () => {
    expect(formatSpeed(3 * 1024 * 1024)).toBe('3.0 MB/s');
  });

  it('应处理 0 和非数字', () => {
    expect(formatSpeed(0)).toBe('0 B/s');
    expect(formatSpeed(NaN)).toBe('0 B/s');
  });
});

describe('formatEta', () => {
  it('应格式化秒', () => {
    expect(formatEta(5)).toBe('5s');
  });

  it('应格式化分钟', () => {
    expect(formatEta(65)).toBe('1m 5s');
  });

  it('应格式化小时', () => {
    expect(formatEta(3661)).toBe('1h 1m');
  });

  it('应处理 0 和无效值', () => {
    expect(formatEta(0)).toBe('0s');
    expect(formatEta(NaN)).toBe('--');
    expect(formatEta(Infinity)).toBe('--');
    expect(formatEta(-1)).toBe('--');
  });
});
