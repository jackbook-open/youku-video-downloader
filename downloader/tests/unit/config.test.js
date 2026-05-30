import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Config, DEFAULT_CONFIG } from '../../src/config.js';

let workDir;

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), 'ydl-config-'));
});

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true });
});

describe('Config - 默认值', () => {
  it('应返回默认配置', () => {
    const config = new Config({ configPath: join(workDir, 'missing.json') });
    config.load();
    const cfg = config.get();

    expect(cfg.concurrency).toBe(DEFAULT_CONFIG.concurrency);
    expect(cfg.segmentConcurrency).toBe(DEFAULT_CONFIG.segmentConcurrency);
    expect(cfg.retryCount).toBe(DEFAULT_CONFIG.retryCount);
    expect(cfg.retryDelay).toBe(DEFAULT_CONFIG.retryDelay);
    expect(cfg.timeout).toBe(DEFAULT_CONFIG.timeout);
    expect(cfg.ffmpegPath).toBe(DEFAULT_CONFIG.ffmpegPath);
    expect(typeof cfg.outputDir).toBe('string');
    expect(cfg.outputDir.length).toBeGreaterThan(0);
  });

  it('应在配置文件不存在时使用默认值', () => {
    const config = new Config({ configPath: join(workDir, 'nonexistent.json') });
    config.load();
    expect(config.get('concurrency')).toBe(DEFAULT_CONFIG.concurrency);
  });
});

describe('Config - 文件加载', () => {
  it('应从文件加载配置', () => {
    const file = join(workDir, 'config.json');
    writeFileSync(file, JSON.stringify({
      concurrency: 5,
      outputDir: workDir,
    }));

    const config = new Config({ configPath: file });
    config.load();

    expect(config.get('concurrency')).toBe(5);
    expect(config.get('outputDir')).toBe(workDir);
    // 其他字段仍使用默认
    expect(config.get('segmentConcurrency')).toBe(DEFAULT_CONFIG.segmentConcurrency);
  });

  it('应在配置文件无效 JSON 时回退到默认值', () => {
    const file = join(workDir, 'bad.json');
    writeFileSync(file, '{ not valid json');

    const config = new Config({ configPath: file });
    config.load();

    expect(config.get('concurrency')).toBe(DEFAULT_CONFIG.concurrency);
  });
});

describe('Config - 运行时更新', () => {
  it('应支持运行时更新单个字段', () => {
    const config = new Config({ configPath: join(workDir, 'c.json') });
    config.load();
    config.update({ concurrency: 10 });

    expect(config.get('concurrency')).toBe(10);
  });

  it('应支持部分更新，未提供字段保持不变', () => {
    const config = new Config({ configPath: join(workDir, 'c.json') });
    config.load();
    config.update({ concurrency: 10 });
    config.update({ retryCount: 7 });

    expect(config.get('concurrency')).toBe(10);
    expect(config.get('retryCount')).toBe(7);
  });

  it('更新配置应写回文件', () => {
    const file = join(workDir, 'persist.json');
    const config = new Config({ configPath: file });
    config.load();
    config.update({ concurrency: 3 });

    expect(existsSync(file)).toBe(true);
    const raw = JSON.parse(readFileSync(file, 'utf-8'));
    expect(raw.concurrency).toBe(3);
  });
});

describe('Config - 验证', () => {
  it('应拒绝非法 concurrency（小于 1）', () => {
    const config = new Config({ configPath: join(workDir, 'c.json') });
    config.load();
    expect(() => config.update({ concurrency: 0 })).toThrow();
    expect(() => config.update({ concurrency: -1 })).toThrow();
  });

  it('应拒绝非法 segmentConcurrency', () => {
    const config = new Config({ configPath: join(workDir, 'c.json') });
    config.load();
    expect(() => config.update({ segmentConcurrency: 0 })).toThrow();
  });

  it('应拒绝非数字 retryCount', () => {
    const config = new Config({ configPath: join(workDir, 'c.json') });
    config.load();
    expect(() => config.update({ retryCount: 'foo' })).toThrow();
  });

  it('应拒绝非字符串 outputDir', () => {
    const config = new Config({ configPath: join(workDir, 'c.json') });
    config.load();
    expect(() => config.update({ outputDir: 123 })).toThrow();
  });
});
