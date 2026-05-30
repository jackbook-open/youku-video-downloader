import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createServer } from 'node:http';
import { createCipheriv } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AES128Decryptor, parseHexIV, sequenceToIV } from '../../src/crypto.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixturesDir = join(__dirname, '..', 'fixtures');

// ---- Fixture 加载 ----
const KEY = readFileSync(join(fixturesDir, 'sample-key.bin'));
const PLAINTEXT = readFileSync(join(fixturesDir, 'sample-segment.ts'));
const ENC_SEQ0 = readFileSync(join(fixturesDir, 'encrypted-segment-seq0.bin'));
const ENC_SEQ1 = readFileSync(join(fixturesDir, 'encrypted-segment-seq1.bin'));
const ENC_EXPLICIT = readFileSync(join(fixturesDir, 'encrypted-segment-iv.bin'));
const EXPLICIT_IV_HEX = '0x00000000000000000000000000000001';

// ---- Mock HTTP server：提供密钥下载 ----
function createKeyServer(options = {}) {
  const {
    keyData = KEY,
    status = 200,
    requireHeader = null,    // { name, value }
    delayMs = 0,
    failCount = 0,           // 前 failCount 次返回 500，之后成功
  } = options;

  const hits = { total: 0 };
  const headerLog = [];
  let failed = 0;

  const server = createServer((req, res) => {
    hits.total++;
    headerLog.push({ ...req.headers });

    if (requireHeader) {
      const got = req.headers[requireHeader.name.toLowerCase()];
      if (got !== requireHeader.value) {
        res.writeHead(401);
        res.end();
        return;
      }
    }

    if (failed < failCount) {
      failed++;
      res.writeHead(500);
      res.end();
      return;
    }

    const send = () => {
      res.writeHead(status, { 'Content-Type': 'application/octet-stream' });
      res.end(keyData);
    };
    if (delayMs) setTimeout(send, delayMs);
    else send();
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        server,
        port,
        hits,
        headerLog,
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

let keyServer;

afterEach(async () => {
  if (keyServer) {
    await keyServer.close();
    keyServer = null;
  }
});

// ============================================================
// 辅助函数测试
// ============================================================

describe('parseHexIV', () => {
  it('应解析 0x 前缀的 32 位十六进制 IV', () => {
    const iv = parseHexIV('0x00000000000000000000000000000001');
    expect(iv).toBeInstanceOf(Buffer);
    expect(iv.length).toBe(16);
    expect(iv[15]).toBe(0x01);
    expect(iv[0]).toBe(0x00);
  });

  it('应解析大写 0X 前缀', () => {
    const iv = parseHexIV('0X000102030405060708090A0B0C0D0E0F');
    expect(iv.length).toBe(16);
    expect(iv[0]).toBe(0x00);
    expect(iv[15]).toBe(0x0f);
  });

  it('应支持无 0x 前缀的 32 位十六进制', () => {
    const iv = parseHexIV('0102030405060708090a0b0c0d0e0f10');
    expect(iv.length).toBe(16);
    expect(iv[0]).toBe(0x01);
    expect(iv[15]).toBe(0x10);
  });

  it('应在 IV 长度不为 32 位十六进制时抛出错误', () => {
    expect(() => parseHexIV('0x01')).toThrow(/IV/);
    expect(() => parseHexIV('0x' + '0'.repeat(31))).toThrow(/IV/);
  });

  it('应在 IV 包含非法字符时抛出错误', () => {
    expect(() => parseHexIV('0xZZ00000000000000000000000000000001')).toThrow();
  });

  it('应在输入为空/非字符串时抛出错误', () => {
    expect(() => parseHexIV('')).toThrow();
    expect(() => parseHexIV(null)).toThrow();
    expect(() => parseHexIV(undefined)).toThrow();
  });
});

describe('sequenceToIV', () => {
  it('应将 sequence 0 转为全零 IV', () => {
    const iv = sequenceToIV(0);
    expect(iv.length).toBe(16);
    expect(iv.equals(Buffer.alloc(16))).toBe(true);
  });

  it('应将 sequence 转为 16 字节大端表示（低 8 字节）', () => {
    const iv = sequenceToIV(1);
    expect(iv.length).toBe(16);
    // 前 8 字节全零
    expect(iv.slice(0, 8).equals(Buffer.alloc(8))).toBe(true);
    // 第 15 字节为 0x01
    expect(iv[15]).toBe(0x01);
  });

  it('应处理大序号（接近 32 位边界）', () => {
    const iv = sequenceToIV(0xdeadbeef);
    expect(iv.length).toBe(16);
    // 低 4 字节是 0xdeadbeef
    expect(iv.readUInt32BE(12)).toBe(0xdeadbeef);
    expect(iv.readUInt32BE(8)).toBe(0);
  });

  it('应在 sequence 为负数时抛出错误', () => {
    expect(() => sequenceToIV(-1)).toThrow();
  });

  it('应在 sequence 非整数时抛出错误', () => {
    expect(() => sequenceToIV(1.5)).toThrow();
    expect(() => sequenceToIV('1')).toThrow();
  });
});

// ============================================================
// AES128Decryptor - 基础解密
// ============================================================

describe('AES128Decryptor - 基础解密', () => {
  it('应正确解密 AES-128-CBC 数据（显式 IV）', async () => {
    keyServer = await createKeyServer();
    const dec = new AES128Decryptor();
    const keyInfo = {
      method: 'AES-128',
      uri: `${keyServer.baseUrl}/key.bin`,
      iv: EXPLICIT_IV_HEX,
    };

    const out = await dec.decrypt(ENC_EXPLICIT, keyInfo, 0);
    expect(out.equals(PLAINTEXT)).toBe(true);
  });

  it('应使用 sequence number 生成隐式 IV 解密（sequence=0）', async () => {
    keyServer = await createKeyServer();
    const dec = new AES128Decryptor();
    const keyInfo = {
      method: 'AES-128',
      uri: `${keyServer.baseUrl}/key.bin`,
      iv: null,
    };

    const out = await dec.decrypt(ENC_SEQ0, keyInfo, 0);
    expect(out.equals(PLAINTEXT)).toBe(true);
  });

  it('应使用 sequence number 生成隐式 IV 解密（sequence=1）', async () => {
    keyServer = await createKeyServer();
    const dec = new AES128Decryptor();
    const keyInfo = {
      method: 'AES-128',
      uri: `${keyServer.baseUrl}/key.bin`,
      iv: null,
    };

    const out = await dec.decrypt(ENC_SEQ1, keyInfo, 1);
    expect(out.equals(PLAINTEXT)).toBe(true);
  });

  it('应在 keyInfo.method 为 NONE 时直接返回原数据', async () => {
    const dec = new AES128Decryptor();
    const raw = Buffer.from('plain');
    const out = await dec.decrypt(raw, { method: 'NONE', uri: null, iv: null }, 0);
    expect(out.equals(raw)).toBe(true);
  });

  it('应在 keyInfo 为 null 时直接返回原数据', async () => {
    const dec = new AES128Decryptor();
    const raw = Buffer.from('plain');
    const out = await dec.decrypt(raw, null, 0);
    expect(out.equals(raw)).toBe(true);
  });

  it('应正确处理 PKCS7 padding（输出长度等于明文长度）', async () => {
    // 明文 1880 字节 → 16 对齐填充一个完整块 → 密文 1888 字节
    expect(ENC_EXPLICIT.length).toBe(1888);
    expect(PLAINTEXT.length).toBe(1880);

    keyServer = await createKeyServer();
    const dec = new AES128Decryptor();
    const keyInfo = {
      method: 'AES-128',
      uri: `${keyServer.baseUrl}/key.bin`,
      iv: EXPLICIT_IV_HEX,
    };
    const out = await dec.decrypt(ENC_EXPLICIT, keyInfo, 0);
    expect(out.length).toBe(PLAINTEXT.length);
  });

  it('应支持接收 Buffer 与 Uint8Array 两种输入', async () => {
    keyServer = await createKeyServer();
    const dec = new AES128Decryptor();
    const keyInfo = {
      method: 'AES-128',
      uri: `${keyServer.baseUrl}/key.bin`,
      iv: EXPLICIT_IV_HEX,
    };
    const u8 = new Uint8Array(ENC_EXPLICIT);
    const out = await dec.decrypt(u8, keyInfo, 0);
    expect(out.equals(PLAINTEXT)).toBe(true);
  });
});

// ============================================================
// 密钥管理
// ============================================================

describe('AES128Decryptor - 密钥管理', () => {
  it('应从 URI 获取密钥', async () => {
    keyServer = await createKeyServer();
    const dec = new AES128Decryptor();

    const key = await dec.fetchKey(`${keyServer.baseUrl}/key.bin`);
    expect(key).toBeInstanceOf(Buffer);
    expect(key.equals(KEY)).toBe(true);
    expect(keyServer.hits.total).toBe(1);
  });

  it('应缓存已获取的密钥（相同 URI 仅请求一次）', async () => {
    keyServer = await createKeyServer();
    const dec = new AES128Decryptor();
    const uri = `${keyServer.baseUrl}/key.bin`;

    await dec.fetchKey(uri);
    await dec.fetchKey(uri);
    await dec.fetchKey(uri);

    expect(keyServer.hits.total).toBe(1);
  });

  it('连续解密多个使用同一密钥的分片时仅请求一次', async () => {
    keyServer = await createKeyServer();
    const dec = new AES128Decryptor();
    const keyInfo = {
      method: 'AES-128',
      uri: `${keyServer.baseUrl}/key.bin`,
      iv: null,
    };

    await dec.decrypt(ENC_SEQ0, keyInfo, 0);
    await dec.decrypt(ENC_SEQ1, keyInfo, 1);

    expect(keyServer.hits.total).toBe(1);
  });

  it('应支持带鉴权头的密钥请求', async () => {
    keyServer = await createKeyServer({
      requireHeader: { name: 'Authorization', value: 'Bearer token123' },
    });

    const dec = new AES128Decryptor({
      headers: { Authorization: 'Bearer token123' },
    });
    const key = await dec.fetchKey(`${keyServer.baseUrl}/key.bin`);
    expect(key.equals(KEY)).toBe(true);
  });

  it('应在缺少鉴权头时失败（401）', async () => {
    keyServer = await createKeyServer({
      requireHeader: { name: 'Authorization', value: 'Bearer token123' },
    });

    const dec = new AES128Decryptor({ retryCount: 0 });
    await expect(
      dec.fetchKey(`${keyServer.baseUrl}/key.bin`)
    ).rejects.toThrow();
  });

  it('clearKeyCache 应清除缓存', async () => {
    keyServer = await createKeyServer();
    const dec = new AES128Decryptor();
    const uri = `${keyServer.baseUrl}/key.bin`;

    await dec.fetchKey(uri);
    expect(keyServer.hits.total).toBe(1);

    dec.clearKeyCache();

    await dec.fetchKey(uri);
    expect(keyServer.hits.total).toBe(2);
  });

  it('并发请求同一 URI 应去重为一次 HTTP 调用', async () => {
    keyServer = await createKeyServer({ delayMs: 50 });
    const dec = new AES128Decryptor();
    const uri = `${keyServer.baseUrl}/key.bin`;

    const [a, b, c] = await Promise.all([
      dec.fetchKey(uri),
      dec.fetchKey(uri),
      dec.fetchKey(uri),
    ]);

    expect(a.equals(KEY)).toBe(true);
    expect(b.equals(KEY)).toBe(true);
    expect(c.equals(KEY)).toBe(true);
    expect(keyServer.hits.total).toBe(1);
  });
});

// ============================================================
// IV 处理
// ============================================================

describe('AES128Decryptor - resolveIV', () => {
  it('应在 keyInfo.iv 存在时使用显式 IV', () => {
    const dec = new AES128Decryptor();
    const iv = dec.resolveIV({ iv: EXPLICIT_IV_HEX }, 99);
    expect(iv.length).toBe(16);
    expect(iv[15]).toBe(0x01);
  });

  it('应在 keyInfo.iv 为 null 时使用 sequence 生成 IV', () => {
    const dec = new AES128Decryptor();
    const iv = dec.resolveIV({ iv: null }, 42);
    expect(iv.length).toBe(16);
    expect(iv.readUInt32BE(12)).toBe(42);
  });

  it('应在 keyInfo 为 null 时使用 sequence 生成 IV', () => {
    const dec = new AES128Decryptor();
    const iv = dec.resolveIV(null, 7);
    expect(iv.length).toBe(16);
    expect(iv[15]).toBe(0x07);
  });
});

// ============================================================
// 错误处理
// ============================================================

describe('AES128Decryptor - 错误处理', () => {
  it('应在密钥长度不为 16 字节时抛出错误', async () => {
    keyServer = await createKeyServer({ keyData: Buffer.alloc(8) });
    const dec = new AES128Decryptor({ retryCount: 0 });
    await expect(
      dec.fetchKey(`${keyServer.baseUrl}/key.bin`)
    ).rejects.toThrow(/16/);
  });

  it('应在网络错误（500）时重试获取密钥', async () => {
    keyServer = await createKeyServer({ failCount: 2 });
    const dec = new AES128Decryptor({ retryCount: 3, retryDelay: 5 });

    const key = await dec.fetchKey(`${keyServer.baseUrl}/key.bin`);
    expect(key.equals(KEY)).toBe(true);
    expect(keyServer.hits.total).toBe(3);
  });

  it('应在达到最大重试次数后抛出错误', async () => {
    keyServer = await createKeyServer({ failCount: 10 });
    const dec = new AES128Decryptor({ retryCount: 2, retryDelay: 5 });

    await expect(
      dec.fetchKey(`${keyServer.baseUrl}/key.bin`)
    ).rejects.toThrow();
    expect(keyServer.hits.total).toBe(3);
  });

  it('应在 403/404 时不重试', async () => {
    keyServer = await createKeyServer({ status: 403, keyData: Buffer.alloc(0) });
    const dec = new AES128Decryptor({ retryCount: 5, retryDelay: 5 });

    await expect(
      dec.fetchKey(`${keyServer.baseUrl}/key.bin`)
    ).rejects.toThrow();
    expect(keyServer.hits.total).toBe(1);
  });

  it('应在解密数据损坏时抛出明确错误', async () => {
    keyServer = await createKeyServer();
    const dec = new AES128Decryptor();

    // 破坏密文最后一个块（会使 PKCS7 unpad 失败）
    const corrupted = Buffer.from(ENC_EXPLICIT);
    corrupted[corrupted.length - 1] ^= 0xff;

    await expect(
      dec.decrypt(
        corrupted,
        { method: 'AES-128', uri: `${keyServer.baseUrl}/key.bin`, iv: EXPLICIT_IV_HEX },
        0
      )
    ).rejects.toThrow(/decrypt|padding|解密/i);
  });

  it('应在加密方法不支持时抛出错误', async () => {
    const dec = new AES128Decryptor();
    await expect(
      dec.decrypt(
        Buffer.from('x'),
        { method: 'SAMPLE-AES', uri: 'http://x/key', iv: null },
        0
      )
    ).rejects.toThrow(/method|SAMPLE-AES/i);
  });

  it('应在 AES-128 但缺少 uri 时抛出错误', async () => {
    const dec = new AES128Decryptor();
    await expect(
      dec.decrypt(Buffer.from('x'), { method: 'AES-128', uri: null, iv: null }, 0)
    ).rejects.toThrow(/uri|URI/);
  });

  it('应在密文长度不是 16 倍数时抛出错误', async () => {
    keyServer = await createKeyServer();
    const dec = new AES128Decryptor();

    const broken = Buffer.concat([ENC_EXPLICIT, Buffer.from([0x00])]);
    await expect(
      dec.decrypt(
        broken,
        { method: 'AES-128', uri: `${keyServer.baseUrl}/key.bin`, iv: EXPLICIT_IV_HEX },
        0
      )
    ).rejects.toThrow();
  });

  it('fetchKey 应支持超时', async () => {
    keyServer = await createKeyServer({ delayMs: 500 });
    const dec = new AES128Decryptor({ retryCount: 0, timeout: 50 });

    await expect(
      dec.fetchKey(`${keyServer.baseUrl}/key.bin`)
    ).rejects.toThrow();
  });
});

// ============================================================
// 自定义密钥（绕过 HTTP，验证纯解密路径）
// ============================================================

describe('AES128Decryptor - 自定义密钥注入', () => {
  it('应支持预先注入密钥避免 HTTP 请求', async () => {
    const dec = new AES128Decryptor();
    dec.setKey('inline://my-key', KEY);

    const out = await dec.decrypt(
      ENC_EXPLICIT,
      { method: 'AES-128', uri: 'inline://my-key', iv: EXPLICIT_IV_HEX },
      0
    );
    expect(out.equals(PLAINTEXT)).toBe(true);
  });

  it('setKey 在密钥长度不为 16 时抛出错误', () => {
    const dec = new AES128Decryptor();
    expect(() => dec.setKey('inline://bad', Buffer.alloc(8))).toThrow(/16/);
  });
});

// ============================================================
// 端到端：用同密钥加密的明文，经 encrypt → decrypt 应还原
// ============================================================

describe('AES128Decryptor - 自加密回环验证', () => {
  it('自加密后解密应还原明文', async () => {
    const iv = Buffer.from('112233445566778899aabbccddeeff00', 'hex');
    const plaintext = Buffer.from('Hello, HLS AES-128 decryption end-to-end!');
    const cipher = createCipheriv('aes-128-cbc', KEY, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);

    const dec = new AES128Decryptor();
    dec.setKey('inline://loop', KEY);

    const out = await dec.decrypt(
      encrypted,
      { method: 'AES-128', uri: 'inline://loop', iv: '0x' + iv.toString('hex') },
      123
    );
    expect(out.equals(plaintext)).toBe(true);
  });
});

// ============================================================
// 输入校验与边界
// ============================================================

describe('AES128Decryptor - 输入校验与边界', () => {
  it('fetchKey 在 uri 为空字符串时抛出错误', async () => {
    const dec = new AES128Decryptor();
    await expect(dec.fetchKey('')).rejects.toThrow(/uri/);
  });

  it('fetchKey 在 uri 非字符串时抛出错误', async () => {
    const dec = new AES128Decryptor();
    await expect(dec.fetchKey(null)).rejects.toThrow(/uri/);
    await expect(dec.fetchKey(undefined)).rejects.toThrow(/uri/);
    await expect(dec.fetchKey(123)).rejects.toThrow(/uri/);
  });

  it('decrypt 在空 Buffer 时直接返回空 Buffer（短路避免 fetch）', async () => {
    const dec = new AES128Decryptor();
    // 故意不注入密钥，若走到 fetchKey 会失败
    const out = await dec.decrypt(
      Buffer.alloc(0),
      { method: 'AES-128', uri: 'http://unused/key', iv: EXPLICIT_IV_HEX },
      0
    );
    expect(out.length).toBe(0);
  });

  it('fetchKey 在 signal 已取消时立即抛出 AbortError', async () => {
    const dec = new AES128Decryptor();
    const controller = new AbortController();
    controller.abort();

    // uri 有效但 signal 已取消，_fetchKeyWithRetry 循环首次即应退出
    await expect(
      dec.fetchKey('http://localhost:0/key', controller.signal)
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('decrypt 支持通过 options.signal 透传取消', async () => {
    // 用一个永不返回的 server 配合已取消 signal
    keyServer = await createKeyServer({ delayMs: 10_000 });
    const dec = new AES128Decryptor({ retryCount: 0 });

    const controller = new AbortController();
    const p = dec.decrypt(
      ENC_EXPLICIT,
      { method: 'AES-128', uri: `${keyServer.baseUrl}/key.bin`, iv: EXPLICIT_IV_HEX },
      0,
      { signal: controller.signal }
    );
    setTimeout(() => controller.abort(), 20);

    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
  });
});
