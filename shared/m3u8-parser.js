/**
 * M3U8 播放列表解析器
 *
 * 从 Chrome 扩展 background.js 提取并增强，支持：
 * - Master Playlist 解析（多清晰度）
 * - Media Playlist 解析（分片列表）
 * - AES-128 加密信息解析
 * - #EXT-X-ENDLIST 检测（直播流判断）
 * - #EXT-X-DISCONTINUITY 处理
 * - #EXT-X-MAP 初始化段支持
 *
 * @module m3u8-parser
 */

/**
 * @typedef {Object} SubPlaylist
 * @property {string} url - 子播放列表 URL
 * @property {number} bandwidth - 带宽 (bps)
 * @property {string} resolution - 分辨率，如 "1920x1080"
 */

/**
 * @typedef {Object} EncryptionInfo
 * @property {string} method - 加密方法：NONE, AES-128, SAMPLE-AES
 * @property {string|null} uri - 密钥 URI
 * @property {string|null} iv - 初始化向量（十六进制字符串）
 */

/**
 * @typedef {Object} Segment
 * @property {string} url - 分片 URL
 * @property {number} duration - 分片时长 (秒)
 * @property {number} sequence - 分片序号
 * @property {EncryptionInfo|null} encryption - 该分片的加密信息
 * @property {boolean} discontinuity - 是否在此分片前有不连续标记
 */

/**
 * @typedef {Object} InitSegment
 * @property {string} url - 初始化段 URL
 */

/**
 * @typedef {Object} M3u8ParseResult
 * @property {number} totalDuration - 总时长 (秒)
 * @property {number} segmentCount - 分片数量
 * @property {boolean} isMasterPlaylist - 是否为 Master Playlist
 * @property {boolean} isLive - 是否为直播流（无 ENDLIST）
 * @property {SubPlaylist[]} subPlaylists - 子播放列表（仅 Master Playlist）
 * @property {Segment[]} segments - 分片列表（仅 Media Playlist）
 * @property {number} mediaSequence - 起始序号
 * @property {EncryptionInfo|null} encryption - 当前加密信息
 * @property {InitSegment|null} initSegment - 初始化段
 */

/**
 * 解析 HLS 属性列表字符串
 *
 * 例如：BANDWIDTH=2000000,RESOLUTION=1920x1080,CODECS="avc1.640028"
 *
 * @param {string} value - 属性列表字符串
 * @returns {Object} 解析后的键值对
 */
export function parseAttributeList(value) {
  const attrs = {};
  if (!value) return attrs;

  // 匹配 KEY=VALUE 或 KEY="VALUE" 模式
  const regex = /([A-Z0-9-]+)=(?:"([^"]*)"|([\w./-]+))/g;
  let match;
  while ((match = regex.exec(value)) !== null) {
    const key = match[1];
    const val = match[2] !== undefined ? match[2] : match[3];
    attrs[key] = val;
  }
  return attrs;
}

/**
 * 解析相对 URL 为绝对 URL
 *
 * @param {string} relative - 相对或绝对 URL
 * @param {string} base - 基础 URL
 * @returns {string} 绝对 URL
 */
export function resolveUrl(relative, base) {
  if (!relative) return '';
  if (relative.startsWith('http://') || relative.startsWith('https://')) {
    return relative;
  }
  try {
    return new URL(relative, base).href;
  } catch {
    return relative;
  }
}

/**
 * 解析 M3U8 播放列表内容
 *
 * @param {string} content - M3U8 文件内容
 * @param {string} baseUrl - 基础 URL，用于解析相对路径
 * @returns {M3u8ParseResult} 解析结果
 */
export function parseM3u8Content(content, baseUrl) {
  if (!content || typeof content !== 'string') {
    return createEmptyResult();
  }

  // 标准化换行符（处理 CRLF）
  const lines = content.replace(/\r\n/g, '\n').split('\n').map(l => l.trim()).filter(l => l.length > 0);

  // 检查 M3U8 头
  if (lines.length === 0 || !lines[0].startsWith('#EXTM3U')) {
    return createEmptyResult();
  }

  let totalDuration = 0;
  let segmentCount = 0;
  let isMasterPlaylist = false;
  let isLive = true; // 默认为直播，遇到 ENDLIST 则标记为非直播
  let mediaSequence = 0;
  /** @type {EncryptionInfo|null} */
  let currentEncryption = null;
  /** @type {InitSegment|null} */
  let initSegment = null;
  let nextDiscontinuity = false;
  let nextDuration = 0;

  /** @type {SubPlaylist[]} */
  const subPlaylists = [];
  /** @type {Segment[]} */
  const segments = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // 跳过注释（非标签的 # 行）
    if (line.startsWith('#') && !line.startsWith('#EXT')) {
      continue;
    }

    // #EXT-X-ENDLIST - 标记为 VOD（非直播）
    if (line === '#EXT-X-ENDLIST') {
      isLive = false;
      continue;
    }

    // #EXT-X-MEDIA-SEQUENCE
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      const val = line.substring('#EXT-X-MEDIA-SEQUENCE:'.length).trim();
      mediaSequence = parseInt(val, 10) || 0;
      continue;
    }

    // #EXT-X-STREAM-INF - Master Playlist 标记
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      isMasterPlaylist = true;
      const attrStr = line.substring('#EXT-X-STREAM-INF:'.length);
      const attrs = parseAttributeList(attrStr);

      // 下一行应该是子播放列表 URL
      if (i + 1 < lines.length && !lines[i + 1].startsWith('#')) {
        const subUrl = resolveUrl(lines[i + 1], baseUrl);
        subPlaylists.push({
          url: subUrl,
          bandwidth: parseInt(attrs['BANDWIDTH'], 10) || 0,
          resolution: attrs['RESOLUTION'] || '',
        });
        i++; // 跳过 URL 行
      }
      continue;
    }

    // #EXTINF - 分片时长
    if (line.startsWith('#EXTINF:')) {
      const durMatch = line.match(/#EXTINF:([\d.]+)/);
      if (durMatch) {
        nextDuration = parseFloat(durMatch[1]);
      }
      continue;
    }

    // #EXT-X-KEY - 加密信息
    if (line.startsWith('#EXT-X-KEY:')) {
      const attrStr = line.substring('#EXT-X-KEY:'.length);
      const attrs = parseAttributeList(attrStr);
      const method = attrs['METHOD'] || 'NONE';

      if (method === 'NONE') {
        currentEncryption = null;
      } else {
        currentEncryption = {
          method,
          uri: attrs['URI'] ? resolveUrl(attrs['URI'], baseUrl) : null,
          iv: attrs['IV'] || null,
        };
      }
      continue;
    }

    // #EXT-X-MAP - 初始化段
    if (line.startsWith('#EXT-X-MAP:')) {
      const attrStr = line.substring('#EXT-X-MAP:'.length);
      const attrs = parseAttributeList(attrStr);
      if (attrs['URI']) {
        initSegment = {
          url: resolveUrl(attrs['URI'], baseUrl),
        };
      }
      continue;
    }

    // #EXT-X-DISCONTINUITY - 不连续标记
    if (line === '#EXT-X-DISCONTINUITY') {
      nextDiscontinuity = true;
      continue;
    }

    // 非 # 开头的行 = 分片 URL（仅在非 Master Playlist 时）
    if (!line.startsWith('#') && !isMasterPlaylist) {
      const segUrl = resolveUrl(line, baseUrl);
      const sequence = mediaSequence + segmentCount;

      segments.push({
        url: segUrl,
        duration: nextDuration,
        sequence,
        encryption: currentEncryption ? { ...currentEncryption } : null,
        discontinuity: nextDiscontinuity,
      });

      totalDuration += nextDuration;
      segmentCount++;
      nextDuration = 0;
      nextDiscontinuity = false;
    }
  }

  return {
    totalDuration,
    segmentCount,
    isMasterPlaylist,
    isLive,
    subPlaylists,
    segments,
    mediaSequence,
    encryption: currentEncryption,
    initSegment,
  };
}

/**
 * 创建空的解析结果
 * @returns {M3u8ParseResult}
 */
function createEmptyResult() {
  return {
    totalDuration: 0,
    segmentCount: 0,
    isMasterPlaylist: false,
    isLive: false,
    subPlaylists: [],
    segments: [],
    mediaSequence: 0,
    encryption: null,
    initSegment: null,
  };
}
