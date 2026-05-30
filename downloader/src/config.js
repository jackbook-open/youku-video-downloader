/**
 * 配置管理
 *
 * 提供默认配置、文件持久化、运行时更新与字段校验。
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  DEFAULT_CONCURRENCY,
  DEFAULT_SEGMENT_CONCURRENCY,
  DEFAULT_RETRY_COUNT,
  DEFAULT_RETRY_DELAY,
  DEFAULT_TIMEOUT,
} from '../../shared/constants.js';
import { DEFAULT_LOG_DIR } from './logger.js';

/** 默认配置文件路径 */
export const DEFAULT_CONFIG_PATH = join(homedir(), '.youku-downloader', 'config.json');

/** 默认输出目录 */
const DEFAULT_OUTPUT_DIR = process.env.YOUKU_DOWNLOADER_OUTPUT_DIR || join(process.cwd(), 'downloads');

/** 默认配置 */
export const DEFAULT_CONFIG = Object.freeze({
  outputDir: DEFAULT_OUTPUT_DIR,
  concurrency: DEFAULT_CONCURRENCY,
  segmentConcurrency: DEFAULT_SEGMENT_CONCURRENCY,
  retryCount: DEFAULT_RETRY_COUNT,
  retryDelay: DEFAULT_RETRY_DELAY,
  timeout: DEFAULT_TIMEOUT,
  ffmpegPath: 'ffmpeg',
  logLevel: 'info',
  logToFile: false,
  logDir: DEFAULT_LOG_DIR,
});

/**
 * 字段校验规则：field -> (value) => boolean（合法返回 true）
 * 非法时抛出 Error。
 */
const VALIDATORS = {
  outputDir: (v) => {
    if (typeof v !== 'string' || v.length === 0) {
      throw new Error('outputDir 必须是非空字符串');
    }
  },
  concurrency: (v) => {
    if (!Number.isInteger(v) || v < 1) {
      throw new Error('concurrency 必须是大于等于 1 的整数');
    }
  },
  segmentConcurrency: (v) => {
    if (!Number.isInteger(v) || v < 1) {
      throw new Error('segmentConcurrency 必须是大于等于 1 的整数');
    }
  },
  retryCount: (v) => {
    if (!Number.isInteger(v) || v < 0) {
      throw new Error('retryCount 必须是大于等于 0 的整数');
    }
  },
  retryDelay: (v) => {
    if (typeof v !== 'number' || v < 0) {
      throw new Error('retryDelay 必须是非负数');
    }
  },
  timeout: (v) => {
    if (typeof v !== 'number' || v <= 0) {
      throw new Error('timeout 必须是正数');
    }
  },
  ffmpegPath: (v) => {
    if (typeof v !== 'string' || v.length === 0) {
      throw new Error('ffmpegPath 必须是非空字符串');
    }
  },
  logLevel: (v) => {
    if (!['debug', 'info', 'warn', 'error', 'silent'].includes(v)) {
      throw new Error('logLevel 必须是 debug/info/warn/error/silent 之一');
    }
  },
  logToFile: (v) => {
    if (typeof v !== 'boolean') {
      throw new Error('logToFile 必须是布尔值');
    }
  },
  logDir: (v) => {
    if (typeof v !== 'string' || v.length === 0) {
      throw new Error('logDir 必须是非空字符串');
    }
  },
};

/**
 * 配置管理器
 */
export class Config {
  /**
   * @param {{ configPath?: string }} [options]
   */
  constructor(options = {}) {
    this.configPath = options.configPath || DEFAULT_CONFIG_PATH;
    /** @type {Object} */
    this.data = { ...DEFAULT_CONFIG };
  }

  /**
   * 从文件加载配置；不存在或解析失败回退到默认。
   */
  load() {
    if (!existsSync(this.configPath)) {
      this.data = { ...DEFAULT_CONFIG };
      return;
    }

    try {
      const raw = readFileSync(this.configPath, 'utf-8');
      const parsed = JSON.parse(raw);
      const merged = { ...DEFAULT_CONFIG, ...parsed };
      // 仅对已知字段做校验；若非法则整个配置回退
      for (const [key, value] of Object.entries(merged)) {
        if (VALIDATORS[key]) {
          VALIDATORS[key](value);
        }
      }
      this.data = merged;
    } catch {
      this.data = { ...DEFAULT_CONFIG };
    }
  }

  /**
   * 获取配置（全部或单个字段）
   *
   * @param {string} [field] 字段名；不传返回全部配置的拷贝
   * @returns {any}
   */
  get(field) {
    if (field === undefined) {
      return { ...this.data };
    }
    return this.data[field];
  }

  /**
   * 部分更新配置并写回文件。
   *
   * 非法字段会抛出错误；写入失败不会回滚内存配置，但会抛出错误。
   *
   * @param {Partial<typeof DEFAULT_CONFIG>} patch
   */
  update(patch) {
    if (!patch || typeof patch !== 'object') {
      throw new Error('update 需要对象参数');
    }

    // 先校验所有字段
    for (const [key, value] of Object.entries(patch)) {
      if (VALIDATORS[key]) {
        VALIDATORS[key](value);
      }
    }

    // 合并
    this.data = { ...this.data, ...patch };

    // 持久化
    this.persist();
  }

  /**
   * 写入配置到文件
   */
  persist() {
    mkdirSync(dirname(this.configPath), { recursive: true });
    writeFileSync(this.configPath, JSON.stringify(this.data, null, 2), 'utf-8');
  }
}
