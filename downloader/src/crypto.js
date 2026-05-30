/**
 * HLS AES-128-CBC 解密器
 *
 * 职责：
 * - 从 URI 获取 16 字节密钥，带缓存 + 并发去重 + 重试
 * - 解析 IV：显式（keyInfo.iv，十六进制字符串）或隐式（sequence number → 16 字节大端）
 * - 使用 node:crypto 的 AES-128-CBC + PKCS7 padding 解密
 *
 * 与 {@link ./segment-downloader.js} 的设计保持一致：
 * - 可重试错误使用指数退避（retryDelay * 2^attempt）
 * - 不可重试状态码（4xx 客户端永久错误）直接失败
 * - 通过 AbortController 支持外部取消与超时
 *
 * 使用示例：
 * ```js
 * const dec = new AES128Decryptor({ headers: { Cookie: '...' } });
 * const plain = await dec.decrypt(encryptedBuf, keyInfo, segment.sequence);
 * ```
 *
 * @module crypto
 */

import { createDecipheriv } from 'node:crypto';

/** 不可重试的 HTTP 状态码（与 segment-downloader 保持一致）。 */
const NON_RETRIABLE_STATUS = new Set([400, 401, 403, 404, 410, 451]);

/** 支持的加密方法（`NONE` 视为未加密直通）。 */
const SUPPORTED_METHODS = new Set(['NONE', 'AES-128']);

/**
 * @typedef {Object} KeyInfo
 * @property {string} method - NONE / AES-128 / SAMPLE-AES（仅 AES-128 支持解密）
 * @property {string|null} uri - 密钥 URI
 * @property {string|null} iv - 显式 IV（`0x` 前缀十六进制），为空时使用 sequence 生成隐式 IV
 */

/**
 * 将 `0x` 前缀的 32 位十六进制字符串解析为 16 字节 Buffer。
 *
 * 支持大小写 `0x` / `0X` 前缀；也接受无前缀的 32 位十六进制。
 *
 * @param {string} hex
 * @returns {Buffer}
 */
export function parseHexIV(hex) {
  if (typeof hex !== 'string' || hex.length === 0) {
    throw new Error('IV must be a non-empty hex string');
  }
  let stripped = hex;
  if (stripped.startsWith('0x') || stripped.startsWith('0X')) {
    stripped = stripped.slice(2);
  }
  if (stripped.length !== 32) {
    throw new Error(`IV must be 32 hex chars (128 bits), got ${stripped.length}`);
  }
  if (!/^[0-9a-fA-F]{32}$/.test(stripped)) {
    throw new Error('IV contains non-hex characters');
  }
  return Buffer.from(stripped, 'hex');
}

/**
 * 将 HLS 分片序号转为 16 字节大端 IV（高 64 位补零，低 64 位为 sequence）。
 *
 * 参考 RFC 8216 §5.2：若 EXT-X-KEY 未提供 IV，则用 Media Sequence Number 作为 IV。
 *
 * @param {number} sequence
 * @returns {Buffer}
 */
export function sequenceToIV(sequence) {
  if (typeof sequence !== 'number' || !Number.isInteger(sequence) || sequence < 0) {
    throw new Error(`sequence must be a non-negative integer, got ${sequence}`);
  }
  const iv = Buffer.alloc(16);
  iv.writeBigUInt64BE(BigInt(sequence), 8);
  return iv;
}

/**
 * 将任意可能是 Buffer / Uint8Array / ArrayBuffer 的输入标准化为 Buffer。
 * @param {Buffer|Uint8Array|ArrayBuffer} data
 * @returns {Buffer}
 */
function toBuffer(data) {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof Uint8Array) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  throw new TypeError('decrypt: data must be Buffer | Uint8Array | ArrayBuffer');
}

/**
 * Sleep，可被 AbortSignal 打断。
 * @param {number} ms
 * @param {AbortSignal} [signal]
 */
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

/**
 * 判断错误是否可重试。
 * @param {unknown} err
 */
function isRetriable(err) {
  if (!err || typeof err !== 'object') return true;
  if (err.name === 'AbortError') return false;
  if (typeof err.status === 'number' && NON_RETRIABLE_STATUS.has(err.status)) return false;
  return true;
}

export class AES128Decryptor {
  /**
   * @param {Object} [options]
   * @param {Object<string,string>} [options.headers={}] - 获取密钥时携带的请求头
   * @param {number} [options.retryCount=3]  - 密钥请求失败后的重试次数（不含首次请求）
   * @param {number} [options.retryDelay=500] - 首次重试延迟（ms），指数退避
   * @param {number} [options.timeout=15000] - 单次密钥请求超时（ms）
   */
  constructor(options = {}) {
    this.headers = { ...(options.headers || {}) };
    this.retryCount = Math.max(0, options.retryCount ?? 3);
    this.retryDelay = Math.max(0, options.retryDelay ?? 500);
    this.timeout = Math.max(1, options.timeout ?? 15000);

    /** @type {Map<string, Buffer>} */
    this._keyCache = new Map();
    /** @type {Map<string, Promise<Buffer>>} */
    this._pending = new Map();
  }

  /**
   * 清空密钥缓存。
   */
  clearKeyCache() {
    this._keyCache.clear();
    this._pending.clear();
  }

  /**
   * 预先注入密钥，绕过 HTTP 请求（测试 / 自定义场景使用）。
   * @param {string} uri
   * @param {Buffer} key
   */
  setKey(uri, key) {
    const buf = toBuffer(key);
    if (buf.length !== 16) {
      throw new Error(`AES-128 key must be 16 bytes, got ${buf.length}`);
    }
    this._keyCache.set(uri, buf);
  }

  /**
   * 获取密钥（带缓存 + 并发去重 + 重试）。
   * @param {string} uri
   * @param {AbortSignal} [signal]
   * @returns {Promise<Buffer>}
   */
  async fetchKey(uri, signal) {
    if (typeof uri !== 'string' || uri.length === 0) {
      throw new Error('fetchKey: uri is required');
    }

    const cached = this._keyCache.get(uri);
    if (cached) return cached;

    const pending = this._pending.get(uri);
    if (pending) return pending;

    const task = this._fetchKeyWithRetry(uri, signal)
      .then((key) => {
        this._keyCache.set(uri, key);
        return key;
      })
      .finally(() => {
        this._pending.delete(uri);
      });

    this._pending.set(uri, task);
    return task;
  }

  /**
   * 解析 IV：优先使用 keyInfo.iv，否则根据 sequence 生成。
   * @param {KeyInfo|null} keyInfo
   * @param {number} sequence
   * @returns {Buffer}
   */
  resolveIV(keyInfo, sequence) {
    if (keyInfo && typeof keyInfo.iv === 'string' && keyInfo.iv.length > 0) {
      return parseHexIV(keyInfo.iv);
    }
    return sequenceToIV(sequence);
  }

  /**
   * 解密单个分片。
   *
   * - 当 keyInfo 为 null 或 method === 'NONE' 时，直接返回原始数据（等效透传）。
   * - 仅支持 AES-128-CBC，其他方法（如 SAMPLE-AES）抛错。
   *
   * @param {Buffer|Uint8Array|ArrayBuffer} data
   * @param {KeyInfo|null} keyInfo
   * @param {number} sequence
   * @param {Object} [options]
   * @param {AbortSignal} [options.signal]
   * @returns {Promise<Buffer>}
   */
  async decrypt(data, keyInfo, sequence, options = {}) {
    const buf = toBuffer(data);

    if (!keyInfo || keyInfo.method === 'NONE') {
      return buf;
    }

    if (!SUPPORTED_METHODS.has(keyInfo.method)) {
      throw new Error(`Unsupported encryption method: ${keyInfo.method}`);
    }

    if (!keyInfo.uri) {
      throw new Error('AES-128 keyInfo.uri is required');
    }

    if (buf.length === 0) {
      return buf;
    }

    if (buf.length % 16 !== 0) {
      throw new Error(
        `AES-128-CBC ciphertext length must be a multiple of 16, got ${buf.length}`
      );
    }

    const key = await this.fetchKey(keyInfo.uri, options.signal);
    const iv = this.resolveIV(keyInfo, sequence);

    try {
      const decipher = createDecipheriv('aes-128-cbc', key, iv);
      return Buffer.concat([decipher.update(buf), decipher.final()]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const wrapped = new Error(`Failed to decrypt segment (sequence=${sequence}): ${msg}`);
      wrapped.cause = err;
      throw wrapped;
    }
  }

  // ------------------- 内部实现 -------------------

  /**
   * 带指数退避的密钥获取。
   * @param {string} uri
   * @param {AbortSignal} [signal]
   * @returns {Promise<Buffer>}
   */
  async _fetchKeyWithRetry(uri, signal) {
    let lastErr;
    for (let attempt = 0; attempt <= this.retryCount; attempt++) {
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      try {
        return await this._fetchKeyOnce(uri, signal);
      } catch (err) {
        lastErr = err;
        if (!isRetriable(err)) break;
        if (attempt >= this.retryCount) break;

        const delay = this.retryDelay * Math.pow(2, attempt);
        await sleep(delay, signal);
      }
    }
    throw lastErr;
  }

  /**
   * 单次密钥请求，支持超时 + 外部取消，并验证长度。
   * @param {string} uri
   * @param {AbortSignal} [externalSignal]
   * @returns {Promise<Buffer>}
   */
  async _fetchKeyOnce(uri, externalSignal) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeout);
    const onExternalAbort = () => controller.abort();
    externalSignal?.addEventListener?.('abort', onExternalAbort, { once: true });

    try {
      const res = await fetch(uri, {
        headers: this.headers,
        signal: controller.signal,
      });

      if (!res.ok) {
        const err = new Error(`HTTP ${res.status}: ${res.statusText}`);
        err.status = res.status;
        throw err;
      }

      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length !== 16) {
        throw new Error(`AES-128 key must be 16 bytes, got ${buf.length}`);
      }
      return buf;
    } catch (err) {
      if (err?.name === 'AbortError') {
        if (externalSignal?.aborted) throw err;
        const timeoutErr = new Error(`Key request timeout after ${this.timeout}ms`);
        timeoutErr.code = 'TIMEOUT';
        throw timeoutErr;
      }
      throw err;
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener?.('abort', onExternalAbort);
    }
  }
}
