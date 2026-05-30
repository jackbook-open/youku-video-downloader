import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseM3u8Content, parseAttributeList, resolveUrl } from '../../../shared/m3u8-parser.js';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const FIXTURES_DIR = join(__dirname, '..', 'fixtures');

describe('parseM3u8Content', () => {
  it('应正确解析简单媒体播放列表', () => {
    const content = readFileSync(join(FIXTURES_DIR, 'media.m3u8'), 'utf-8');
    const result = parseM3u8Content(content, 'http://example.com/video/');

    expect(result.isMasterPlaylist).toBe(false);
    expect(result.segmentCount).toBe(4);
    expect(result.segments).toHaveLength(4);
    expect(result.isLive).toBe(false);
  });

  it('应正确计算总时长', () => {
    const content = readFileSync(join(FIXTURES_DIR, 'media.m3u8'), 'utf-8');
    const result = parseM3u8Content(content, 'http://example.com/video/');

    // 9.009 + 9.009 + 9.009 + 4.504 = 31.531
    expect(result.totalDuration).toBeCloseTo(31.531, 2);
  });

  it('应识别 master playlist', () => {
    const content = readFileSync(join(FIXTURES_DIR, 'master.m3u8'), 'utf-8');
    const result = parseM3u8Content(content, 'http://example.com/video/');

    expect(result.isMasterPlaylist).toBe(true);
    expect(result.subPlaylists).toHaveLength(3);
    expect(result.segments).toHaveLength(0);
  });

  it('应解析子播放列表 URL（相对路径）', () => {
    const content = readFileSync(join(FIXTURES_DIR, 'master.m3u8'), 'utf-8');
    const result = parseM3u8Content(content, 'http://example.com/video/');

    expect(result.subPlaylists[0].url).toBe('http://example.com/video/1080p/index.m3u8');
    expect(result.subPlaylists[1].url).toBe('http://example.com/video/720p/index.m3u8');
    expect(result.subPlaylists[2].url).toBe('http://example.com/video/480p/index.m3u8');
  });

  it('应提取 bandwidth 和 resolution', () => {
    const content = readFileSync(join(FIXTURES_DIR, 'master.m3u8'), 'utf-8');
    const result = parseM3u8Content(content, 'http://example.com/video/');

    expect(result.subPlaylists[0].bandwidth).toBe(2000000);
    expect(result.subPlaylists[0].resolution).toBe('1920x1080');
    expect(result.subPlaylists[1].bandwidth).toBe(1000000);
    expect(result.subPlaylists[1].resolution).toBe('1280x720');
  });

  it('应解析 AES-128 加密信息', () => {
    const content = readFileSync(join(FIXTURES_DIR, 'encrypted.m3u8'), 'utf-8');
    const result = parseM3u8Content(content, 'http://example.com/video/');

    expect(result.segments).toHaveLength(3);
    expect(result.segments[0].encryption).not.toBeNull();
    expect(result.segments[0].encryption.method).toBe('AES-128');
    expect(result.segments[0].encryption.iv).toBe('0x00000000000000000000000000000001');
  });

  it('应解析 key URI 相对路径', () => {
    const content = readFileSync(join(FIXTURES_DIR, 'encrypted.m3u8'), 'utf-8');
    const result = parseM3u8Content(content, 'http://example.com/video/');

    expect(result.segments[0].encryption.uri).toBe('http://example.com/video/key.bin');
  });

  it('应处理空内容', () => {
    const result = parseM3u8Content('', 'http://example.com/');
    expect(result.segmentCount).toBe(0);
    expect(result.segments).toHaveLength(0);
  });

  it('应处理无 #EXTM3U 头的内容', () => {
    const result = parseM3u8Content('not a valid m3u8', 'http://example.com/');
    expect(result.segmentCount).toBe(0);
  });

  it('应处理 Windows 换行符 (CRLF)', () => {
    const content = '#EXTM3U\r\n#EXT-X-TARGETDURATION:10\r\n#EXTINF:9.009,\r\nsegment_000.ts\r\n#EXT-X-ENDLIST\r\n';
    const result = parseM3u8Content(content, 'http://example.com/');

    expect(result.segmentCount).toBe(1);
    expect(result.isLive).toBe(false);
  });

  it('应正确解析 media sequence', () => {
    const content = '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:100\n#EXTINF:9.0,\nseg.ts\n#EXT-X-ENDLIST';
    const result = parseM3u8Content(content, 'http://example.com/');

    expect(result.mediaSequence).toBe(100);
    expect(result.segments[0].sequence).toBe(100);
  });

  it('应解析子播放列表 URL（绝对路径）', () => {
    const content = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1280x720',
      'https://cdn.example.com/v/720p/index.m3u8',
    ].join('\n');
    const result = parseM3u8Content(content, 'http://example.com/video/');

    expect(result.isMasterPlaylist).toBe(true);
    expect(result.subPlaylists).toHaveLength(1);
    expect(result.subPlaylists[0].url).toBe('https://cdn.example.com/v/720p/index.m3u8');
  });

  it('应解析显式 IV（0x 前缀）', () => {
    const content = [
      '#EXTM3U',
      '#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0xABCDEF00112233445566778899AABBCC',
      '#EXTINF:1,',
      'a.ts',
      '#EXT-X-ENDLIST',
    ].join('\n');
    const result = parseM3u8Content(content, 'http://example.com/');

    expect(result.segments[0].encryption.iv).toBe('0xABCDEF00112233445566778899AABBCC');
  });

  it('应标记 SAMPLE-AES 加密方法', () => {
    const content = [
      '#EXTM3U',
      '#EXT-X-KEY:METHOD=SAMPLE-AES,URI="key.bin"',
      '#EXTINF:1,',
      'a.ts',
      '#EXT-X-ENDLIST',
    ].join('\n');
    const result = parseM3u8Content(content, 'http://example.com/');

    expect(result.segments[0].encryption.method).toBe('SAMPLE-AES');
    expect(result.encryption.method).toBe('SAMPLE-AES');
  });

  it('应处理 METHOD=NONE 重置加密状态', () => {
    const content = [
      '#EXTM3U',
      '#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x00000000000000000000000000000001',
      '#EXTINF:1,',
      'a.ts',
      '#EXT-X-KEY:METHOD=NONE',
      '#EXTINF:1,',
      'b.ts',
      '#EXT-X-ENDLIST',
    ].join('\n');
    const result = parseM3u8Content(content, 'http://example.com/');

    expect(result.segments).toHaveLength(2);
    expect(result.segments[0].encryption).not.toBeNull();
    expect(result.segments[0].encryption.method).toBe('AES-128');
    expect(result.segments[1].encryption).toBeNull();
    expect(result.encryption).toBeNull();
  });

  it('应忽略注释行', () => {
    const content = [
      '#EXTM3U',
      '# this is a comment',
      '#EXTINF:1.5,',
      '# another comment',
      'a.ts',
      '#EXT-X-ENDLIST',
    ].join('\n');
    const result = parseM3u8Content(content, 'http://example.com/');

    expect(result.segmentCount).toBe(1);
    expect(result.totalDuration).toBeCloseTo(1.5, 3);
  });

  it('应处理 #EXT-X-DISCONTINUITY 标记', () => {
    const content = [
      '#EXTM3U',
      '#EXTINF:1,',
      'a.ts',
      '#EXT-X-DISCONTINUITY',
      '#EXTINF:1,',
      'b.ts',
      '#EXT-X-ENDLIST',
    ].join('\n');
    const result = parseM3u8Content(content, 'http://example.com/');

    expect(result.segments[0].discontinuity).toBe(false);
    expect(result.segments[1].discontinuity).toBe(true);
  });

  it('应解析 #EXT-X-MAP 初始化段', () => {
    const content = [
      '#EXTM3U',
      '#EXT-X-MAP:URI="init.mp4"',
      '#EXTINF:1,',
      'a.ts',
      '#EXT-X-ENDLIST',
    ].join('\n');
    const result = parseM3u8Content(content, 'http://example.com/v/');

    expect(result.initSegment).not.toBeNull();
    expect(result.initSegment.url).toBe('http://example.com/v/init.mp4');
  });

  it('应标记直播流（无 ENDLIST）', () => {
    const content = [
      '#EXTM3U',
      '#EXTINF:1,',
      'a.ts',
    ].join('\n');
    const result = parseM3u8Content(content, 'http://example.com/');

    expect(result.isLive).toBe(true);
  });

  it('应处理超长播放列表 (10000 分片)', () => {
    const header = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXT-X-MEDIA-SEQUENCE:0';
    const body = [];
    for (let i = 0; i < 10000; i++) {
      body.push('#EXTINF:6.0,');
      body.push(`s_${i}.ts`);
    }
    const content = [header, ...body, '#EXT-X-ENDLIST'].join('\n');

    const start = Date.now();
    const result = parseM3u8Content(content, 'http://example.com/');
    const elapsed = Date.now() - start;

    expect(result.segmentCount).toBe(10000);
    expect(result.totalDuration).toBeCloseTo(60000, 0);
    expect(result.segments[0].sequence).toBe(0);
    expect(result.segments[9999].sequence).toBe(9999);
    // 性能基线：解析应在 500ms 内完成
    expect(elapsed).toBeLessThan(500);
  });

  it('非 Master Playlist 时，分片内容行不会被误识别为子流', () => {
    const content = readFileSync(join(FIXTURES_DIR, 'media.m3u8'), 'utf-8');
    const result = parseM3u8Content(content, 'http://example.com/video/');

    expect(result.subPlaylists).toHaveLength(0);
    expect(result.segments[0].url).toBe('http://example.com/video/segment_000.ts');
  });
});

describe('parseAttributeList', () => {
  it('应解析简单键值对', () => {
    const result = parseAttributeList('BANDWIDTH=2000000');
    expect(result['BANDWIDTH']).toBe('2000000');
  });

  it('应解析带引号的值', () => {
    const result = parseAttributeList('URI="key.bin"');
    expect(result['URI']).toBe('key.bin');
  });

  it('应解析多个属性', () => {
    const result = parseAttributeList('BANDWIDTH=2000000,RESOLUTION=1920x1080');
    expect(result['BANDWIDTH']).toBe('2000000');
    expect(result['RESOLUTION']).toBe('1920x1080');
  });

  it('应处理空值', () => {
    const result = parseAttributeList('');
    expect(Object.keys(result)).toHaveLength(0);
  });
});

describe('resolveUrl', () => {
  it('应保留绝对 URL', () => {
    expect(resolveUrl('http://cdn.example.com/seg.ts', 'http://example.com/')).toBe('http://cdn.example.com/seg.ts');
  });

  it('应解析相对 URL', () => {
    expect(resolveUrl('seg.ts', 'http://example.com/video/index.m3u8')).toBe('http://example.com/video/seg.ts');
  });

  it('应处理空输入', () => {
    expect(resolveUrl('', 'http://example.com/')).toBe('');
  });
});
