/**
 * 集成测试：AES-128 加密 HLS 下载与解密
 *
 * 模拟一个托管 AES-128-CBC 加密 HLS 流的服务器：
 *   GET /stream/index.m3u8 -> 包含 EXT-X-KEY 的 playlist
 *   GET /stream/key.bin    -> 16 字节密钥
 *   GET /stream/segN.ts    -> 加密后的分片密文
 *
 * 验证完整链路：
 *   m3u8 解析 → 并发下载分片 → 使用 crypto 模块解密 → 明文与原始一致
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createServer } from 'node:http';
import { createCipheriv } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseM3u8Content } from '../../../shared/m3u8-parser.js';
import { SegmentDownloader } from '../../src/segment-downloader.js';
import { AES128Decryptor, sequenceToIV } from '../../src/crypto.js';

/** 构造一个使用隐式 IV（sequence number）的 AES-128 加密 playlist。 */
function buildEncryptedPlaylist(segmentCount, keyPath) {
  const lines = [
    '#EXTM3U',
    '#EXT-X-VERSION:3',
    '#EXT-X-TARGETDURATION:2',
    '#EXT-X-MEDIA-SEQUENCE:0',
    `#EXT-X-KEY:METHOD=AES-128,URI="${keyPath}"`,
  ];
  for (let i = 0; i < segmentCount; i++) {
    lines.push('#EXTINF:2.0,');
    lines.push(`seg${i}.ts`);
  }
  lines.push('#EXT-X-ENDLIST');
  return lines.join('\n');
}

function encryptSegment(plaintext, key, iv) {
  const cipher = createCipheriv('aes-128-cbc', key, iv);
  return Buffer.concat([cipher.update(plaintext), cipher.final()]);
}

/**
 * 启动加密 HLS mock server。
 *
 * @param {Object} options
 * @param {number} options.segmentCount
 * @param {number} [options.segmentSize=256] - 每个明文分片的字节数（必须已对齐或会被 PKCS7 填充）
 * @param {Buffer} options.key               - 16 字节 AES-128 密钥
 */
async function startEncryptedHlsServer({ segmentCount, segmentSize = 256, key }) {
  const keyPath = '/stream/key.bin';
  const playlist = buildEncryptedPlaylist(segmentCount, 'key.bin');

  /** 明文分片：每个分片填充不同的字节便于断言 */
  const plaintexts = new Map();
  /** 密文分片（使用 sequence 作为隐式 IV） */
  const ciphertexts = new Map();
  for (let i = 0; i < segmentCount; i++) {
    const pt = Buffer.alloc(segmentSize, 65 + (i % 26));
    const iv = sequenceToIV(i);
    const ct = encryptSegment(pt, key, iv);
    plaintexts.set(i, pt);
    ciphertexts.set(`/stream/seg${i}.ts`, ct);
  }

  const keyHits = { count: 0 };

  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');

    if (pathname === '/stream/index.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end(playlist);
      return;
    }

    if (pathname === keyPath) {
      keyHits.count++;
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(key);
      return;
    }

    if (ciphertexts.has(pathname)) {
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      res.end(ciphertexts.get(pathname));
      return;
    }

    res.writeHead(404);
    res.end();
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        plaintexts,
        ciphertexts,
        keyHits,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

let hls;
let workDir;
const KEY = Buffer.from('0123456789abcdef0123456789abcdef', 'hex');

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), 'ydl-hls-enc-'));
});

afterEach(async () => {
  if (hls) {
    await hls.close();
    hls = null;
  }
  rmSync(workDir, { recursive: true, force: true });
});

describe('集成：AES-128 加密 HLS 下载 + 解密', () => {
  it('应下载加密分片并使用隐式 IV 全部正确解密', async () => {
    hls = await startEncryptedHlsServer({ segmentCount: 5, segmentSize: 256, key: KEY });

    // 1. 拉取 + 解析 playlist
    const playlistUrl = `${hls.baseUrl}/stream/index.m3u8`;
    const text = await fetch(playlistUrl).then((r) => r.text());
    const parsed = parseM3u8Content(text, playlistUrl);

    expect(parsed.segmentCount).toBe(5);
    expect(parsed.segments[0].encryption).toEqual({
      method: 'AES-128',
      uri: `${hls.baseUrl}/stream/key.bin`,
      iv: null,
    });

    // 2. 下载密文分片
    const dl = new SegmentDownloader({
      concurrency: 3,
      retryCount: 1,
      retryDelay: 10,
      outputDir: workDir,
    });
    const result = await dl.download(parsed.segments);
    expect(result.success).toBe(true);
    expect(result.files).toHaveLength(5);

    // 3. 解密每个分片并与明文对比
    const dec = new AES128Decryptor();
    for (let i = 0; i < 5; i++) {
      const ciphertext = readFileSync(result.files[i]);
      const plaintext = await dec.decrypt(ciphertext, parsed.segments[i].encryption, i);
      expect(plaintext.equals(hls.plaintexts.get(i))).toBe(true);
    }

    // 4. 密钥应只下载一次（缓存生效）
    expect(hls.keyHits.count).toBe(1);
  });

  it('密钥服务端临时 503 时应自动重试并成功', async () => {
    const segmentCount = 2;
    const plaintexts = new Map();
    const ciphertexts = new Map();
    for (let i = 0; i < segmentCount; i++) {
      const pt = Buffer.alloc(128, 90 + i);
      plaintexts.set(i, pt);
      ciphertexts.set(`/stream/seg${i}.ts`, encryptSegment(pt, KEY, sequenceToIV(i)));
    }
    const playlist = buildEncryptedPlaylist(segmentCount, 'key.bin');
    const keyState = { hits: 0 };

    const server = createServer((req, res) => {
      const { pathname } = new URL(req.url, 'http://localhost');
      if (pathname === '/stream/index.m3u8') {
        res.writeHead(200);
        res.end(playlist);
        return;
      }
      if (pathname === '/stream/key.bin') {
        keyState.hits++;
        if (keyState.hits < 3) {
          res.writeHead(503);
          res.end();
          return;
        }
        res.writeHead(200);
        res.end(KEY);
        return;
      }
      if (ciphertexts.has(pathname)) {
        res.writeHead(200);
        res.end(ciphertexts.get(pathname));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();
    hls = { close: () => new Promise((r) => server.close(() => r())) };

    const playlistUrl = `http://127.0.0.1:${port}/stream/index.m3u8`;
    const text = await fetch(playlistUrl).then((r) => r.text());
    const parsed = parseM3u8Content(text, playlistUrl);

    const dl = new SegmentDownloader({
      concurrency: 1,
      retryCount: 0,
      outputDir: workDir,
    });
    const result = await dl.download(parsed.segments);
    expect(result.success).toBe(true);

    const dec = new AES128Decryptor({ retryCount: 5, retryDelay: 10 });
    for (let i = 0; i < segmentCount; i++) {
      const ciphertext = readFileSync(result.files[i]);
      const plaintext = await dec.decrypt(ciphertext, parsed.segments[i].encryption, i);
      expect(plaintext.equals(plaintexts.get(i))).toBe(true);
    }

    expect(keyState.hits).toBe(3);
  });
});
