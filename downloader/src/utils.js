/**
 * 通用工具函数
 */

import { randomBytes } from 'node:crypto';
import { resolve, extname, sep } from 'node:path';

/** 文件名最大长度（字符） */
const MAX_FILENAME_LEN = 200;

/** Windows 保留文件名（大小写不敏感） */
const WINDOWS_RESERVED = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
]);

/**
 * 清理文件名：替换非法字符、截断过长、避免保留名。
 *
 * @param {string} name 原始文件名
 * @returns {string} 安全的文件名
 */
export function sanitizeFilename(name) {
  if (typeof name !== 'string' || name.length === 0) {
    return 'untitled';
  }

  // 替换 Windows 非法字符与控制字符为 _
  let s = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_');

  // 移除前后空白与点（Windows 不允许结尾为 . 或空格）
  s = s.replace(/^[.\s]+|[.\s]+$/g, '');

  // 去除纯占位字符（全由 _ 或空白构成时视为无效）
  if (s.length === 0 || /^[_\s]+$/.test(s)) {
    return 'untitled';
  }

  // 截断：保留扩展名
  if (s.length > MAX_FILENAME_LEN) {
    const ext = extname(s);
    if (ext && ext.length < 20) {
      const base = s.slice(0, s.length - ext.length);
      s = base.slice(0, MAX_FILENAME_LEN - ext.length) + ext;
    } else {
      s = s.slice(0, MAX_FILENAME_LEN);
    }
  }

  // 避开 Windows 保留名（对主名部分判断）
  const ext = extname(s);
  const base = ext ? s.slice(0, s.length - ext.length) : s;
  if (WINDOWS_RESERVED.has(base.toLowerCase())) {
    s = `${base}_file${ext}`;
  }

  return s;
}

/**
 * 生成任务 ID：task_<毫秒时间戳>_<6字符随机>
 *
 * @returns {string}
 */
export function generateTaskId() {
  const ts = Date.now();
  const rand = randomBytes(4).toString('hex').slice(0, 6);
  return `task_${ts}_${rand}`;
}

/**
 * 验证 URL：仅接受 http / https。
 *
 * @param {unknown} url
 * @returns {boolean}
 */
export function isValidUrl(url) {
  if (typeof url !== 'string' || url.length === 0) return false;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (!u.hostname) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * 检查路径是否安全（位于 baseDir 内部，防目录穿越）。
 *
 * @param {string} path
 * @param {string} baseDir
 * @returns {boolean}
 */
export function isPathSafe(path, baseDir) {
  try {
    const resolved = resolve(path);
    const base = resolve(baseDir);
    if (resolved === base) return true;
    return resolved.startsWith(base + sep);
  } catch {
    return false;
  }
}

/**
 * 速度格式化：bytes/s → 人类可读。
 *
 * @param {number} bytesPerSecond
 * @returns {string}
 */
export function formatSpeed(bytesPerSecond) {
  if (typeof bytesPerSecond !== 'number' || !Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) {
    return '0 B/s';
  }
  if (bytesPerSecond < 1024) return `${Math.round(bytesPerSecond)} B/s`;
  if (bytesPerSecond < 1024 * 1024) return `${(bytesPerSecond / 1024).toFixed(1)} KB/s`;
  if (bytesPerSecond < 1024 * 1024 * 1024) return `${(bytesPerSecond / 1024 / 1024).toFixed(1)} MB/s`;
  return `${(bytesPerSecond / 1024 / 1024 / 1024).toFixed(1)} GB/s`;
}

/**
 * 剩余时间格式化（秒 → 1h 2m / 1m 2s / 5s）。
 *
 * @param {number} seconds
 * @returns {string}
 */
export function formatEta(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) {
    return '--';
  }
  const s = Math.floor(seconds);
  if (s === 0) return '0s';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${sec}s`;
  return `${sec}s`;
}
