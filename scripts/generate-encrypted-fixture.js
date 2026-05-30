#!/usr/bin/env node
/**
 * 生成 AES-128-CBC 加密测试 fixture。
 *
 * 输入：
 *   - 明文片段：downloader/tests/fixtures/sample-segment.ts
 *   - 密钥：   downloader/tests/fixtures/sample-key.bin (16 字节)
 *
 * 输出：
 *   - 隐式 IV（sequence=0）加密片段：downloader/tests/fixtures/encrypted-segment-seq0.bin
 *   - 隐式 IV（sequence=1）加密片段：downloader/tests/fixtures/encrypted-segment-seq1.bin
 *   - 显式 IV 加密片段：           downloader/tests/fixtures/encrypted-segment-iv.bin
 *   - 元信息：                     downloader/tests/fixtures/encrypted-meta.json
 *
 * 使用方式：
 *   node scripts/generate-encrypted-fixture.js
 *
 * 该脚本是幂等的：使用固定密钥和 IV，多次运行产出完全一致的字节。
 */

import { createCipheriv } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixturesDir = join(__dirname, '..', 'downloader', 'tests', 'fixtures');

const plaintextPath = join(fixturesDir, 'sample-segment.ts');
const keyPath = join(fixturesDir, 'sample-key.bin');

const plaintext = readFileSync(plaintextPath);
const key = readFileSync(keyPath);

if (key.length !== 16) {
  throw new Error(`Expected 16-byte key, got ${key.length} bytes`);
}

/**
 * 将 sequence 转为 16 字节大端 IV（HLS spec：高位补零，低 64/128 bit 为 sequence）。
 */
function sequenceToIV(sequence) {
  const iv = Buffer.alloc(16);
  iv.writeBigUInt64BE(BigInt(sequence), 8);
  return iv;
}

function encrypt(plaintext, key, iv) {
  const cipher = createCipheriv('aes-128-cbc', key, iv);
  return Buffer.concat([cipher.update(plaintext), cipher.final()]);
}

// 1. 隐式 IV（sequence 0）
const iv0 = sequenceToIV(0);
const enc0 = encrypt(plaintext, key, iv0);
writeFileSync(join(fixturesDir, 'encrypted-segment-seq0.bin'), enc0);

// 2. 隐式 IV（sequence 1）
const iv1 = sequenceToIV(1);
const enc1 = encrypt(plaintext, key, iv1);
writeFileSync(join(fixturesDir, 'encrypted-segment-seq1.bin'), enc1);

// 3. 显式 IV（与 encrypted.m3u8 对应）
const explicitIV = Buffer.from('00000000000000000000000000000001', 'hex');
const encExplicit = encrypt(plaintext, key, explicitIV);
writeFileSync(join(fixturesDir, 'encrypted-segment-iv.bin'), encExplicit);

const meta = {
  plaintextSize: plaintext.length,
  keyHex: key.toString('hex'),
  variants: [
    { name: 'encrypted-segment-seq0.bin', mode: 'implicit-iv', sequence: 0, ivHex: iv0.toString('hex'), size: enc0.length },
    { name: 'encrypted-segment-seq1.bin', mode: 'implicit-iv', sequence: 1, ivHex: iv1.toString('hex'), size: enc1.length },
    { name: 'encrypted-segment-iv.bin',   mode: 'explicit-iv', ivHex: explicitIV.toString('hex'), size: encExplicit.length },
  ],
};
writeFileSync(join(fixturesDir, 'encrypted-meta.json'), JSON.stringify(meta, null, 2) + '\n');

// eslint-disable-next-line no-console
console.log('Generated encrypted fixtures:');
for (const v of meta.variants) {
  // eslint-disable-next-line no-console
  console.log(`  - ${v.name} (${v.size} bytes, ${v.mode})`);
}
