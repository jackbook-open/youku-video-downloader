/**
 * 共享常量 - 扩展与下载器共用
 */

/** 下载器 HTTP 服务端口 */
export const SERVER_PORT = 9210;

/** 下载器 HTTP 服务地址 */
export const SERVER_HOST = '127.0.0.1';

/** 下载器基础 URL */
export const SERVER_BASE_URL = `http://${SERVER_HOST}:${SERVER_PORT}`;

/** 版本号 */
export const VERSION = '2.0.0';

/** 最大存储 URL 数量 */
export const MAX_STORED_URLS = 200;

/** 默认并发任务数 */
export const DEFAULT_CONCURRENCY = 2;

/** 默认分片并发数 */
export const DEFAULT_SEGMENT_CONCURRENCY = 5;

/** 默认重试次数 */
export const DEFAULT_RETRY_COUNT = 3;

/** 默认重试延迟 (ms) */
export const DEFAULT_RETRY_DELAY = 1000;

/** 默认请求超时 (ms) */
export const DEFAULT_TIMEOUT = 30000;

/** 请求体大小限制 (bytes) */
export const MAX_REQUEST_BODY_SIZE = 1 * 1024 * 1024; // 1MB

/** 单个任务超时 (ms) */
export const TASK_TIMEOUT = 2 * 60 * 60 * 1000; // 2 hours

/** 任务状态 */
export const TASK_STATUS = {
  QUEUED: 'queued',
  DOWNLOADING: 'downloading',
  MERGING: 'merging',
  CONVERTING: 'converting',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELED: 'canceled',
};

/** 错误码 */
export const ERROR_CODES = {
  INVALID_URL: 'INVALID_URL',
  INVALID_TYPE: 'INVALID_TYPE',
  TASK_NOT_FOUND: 'TASK_NOT_FOUND',
  AUTH_EXPIRED: 'AUTH_EXPIRED',
  HTTP_FORBIDDEN: 'HTTP_FORBIDDEN',
  HTTP_NOT_FOUND: 'HTTP_NOT_FOUND',
  FFMPEG_NOT_AVAILABLE: 'FFMPEG_NOT_AVAILABLE',
  FFMPEG_ERROR: 'FFMPEG_ERROR',
  NETWORK_ERROR: 'NETWORK_ERROR',
  DECRYPT_ERROR: 'DECRYPT_ERROR',
  MERGE_ERROR: 'MERGE_ERROR',
  DISK_ERROR: 'DISK_ERROR',
  CANCELED: 'CANCELED',
  UNKNOWN_ERROR: 'UNKNOWN_ERROR',
};
