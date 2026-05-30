/**
 * HLSEngine 单元测试（纯函数部分）
 *
 * 整体流程的集成验证放在 tests/integration/hls-engine.test.js。
 */

import { describe, it, expect } from 'vitest';
import { pickVariant } from '../../src/hls-engine.js';

describe('pickVariant - 清晰度选择', () => {
  const sublists = [
    { url: 'https://e.com/low.m3u8', bandwidth: 400_000, resolution: '640x360' },
    { url: 'https://e.com/mid.m3u8', bandwidth: 1_200_000, resolution: '1280x720' },
    { url: 'https://e.com/high.m3u8', bandwidth: 3_000_000, resolution: '1920x1080' },
    { url: 'https://e.com/uhd.m3u8', bandwidth: 8_000_000, resolution: '3840x2160' },
  ];

  it('空列表返回 null', () => {
    expect(pickVariant([], '1080p')).toBeNull();
    expect(pickVariant(null, '1080p')).toBeNull();
  });

  it('未传 quality 时返回带宽最高的子流', () => {
    const pick = pickVariant(sublists);
    expect(pick.url).toBe('https://e.com/uhd.m3u8');
  });

  it('quality="1080p" 应精确匹配 1920x1080', () => {
    const pick = pickVariant(sublists, '1080p');
    expect(pick.url).toBe('https://e.com/high.m3u8');
  });

  it('quality="720" 应匹配 1280x720', () => {
    const pick = pickVariant(sublists, '720');
    expect(pick.url).toBe('https://e.com/mid.m3u8');
  });

  it('无精确匹配时优先选择 ≥ 目标高度的最小的', () => {
    const pick = pickVariant(sublists, '900p');
    expect(pick.url).toBe('https://e.com/high.m3u8');
  });

  it('目标高度大于所有选项时退回最高分辨率', () => {
    const pick = pickVariant(sublists, '4320p');
    expect(pick.url).toBe('https://e.com/uhd.m3u8');
  });

  it('quality 不含数字时回退到带宽最高', () => {
    const pick = pickVariant(sublists, 'best');
    expect(pick.url).toBe('https://e.com/uhd.m3u8');
  });

  it('子流缺少 resolution 时仍按带宽挑选', () => {
    const noRes = [
      { url: 'https://e.com/a.m3u8', bandwidth: 1_000_000, resolution: '' },
      { url: 'https://e.com/b.m3u8', bandwidth: 2_000_000, resolution: '' },
    ];
    const pick = pickVariant(noRes, '1080p');
    expect(pick.url).toBe('https://e.com/b.m3u8');
  });
});
