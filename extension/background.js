importScripts('downloader-client.js');

const MAX_STORED_URLS = 200;

function safeUrlForLog(url, maxLength = 120) {
  try {
    const parsed = new URL(url);
    const redacted = `${parsed.origin}${parsed.pathname}${parsed.search ? '?…' : ''}`;
    return redacted.length > maxLength ? `${redacted.slice(0, maxLength)}…` : redacted;
  } catch {
    return String(url || '').slice(0, maxLength);
  }
}

function safeHeaderForLog(header) {
  const name = header?.name || '';
  const lower = name.toLowerCase();
  if (['cookie', 'authorization'].includes(lower)) return `${name}: <redacted>`;
  if (lower === 'user-agent') return `${name}: <present>`;
  return `${name}: ${String(header?.value || '').slice(0, 80)}`;
}

function isPlaylistUrl(url) {
  const lower = url.toLowerCase();
  return lower.includes('.m3u8') || lower.includes('/playlist/m3u8');
}

function isVideoFileUrl(url) {
  const lower = url.toLowerCase();
  return lower.includes('.mp4') || lower.includes('.flv') || lower.includes('.f4v');
}

function getQualityFromUrl(url) {
  const match = url.match(/(\d{3,4})x(\d{3,4})/);
  if (match) return `${match[2]}p`;

  const qualityMap = [
    { pattern: /4k|uhd/i, label: '4K' },
    { pattern: /1080|blue/i, label: '1080p' },
    { pattern: /720|super/i, label: '720p' },
    { pattern: /540|high/i, label: '540p' },
    { pattern: /360|standard/i, label: '360p' },
    { pattern: /270|low/i, label: '270p' }
  ];

  for (const q of qualityMap) {
    if (q.pattern.test(url)) return q.label;
  }
  return '未知';
}

function parseM3u8Content(content, baseUrl) {
  const lines = content.split('\n').map(l => l.trim()).filter(l => l);
  let totalDuration = 0;
  let segmentCount = 0;
  const segments = [];
  let isMasterPlaylist = false;
  const subPlaylists = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (line.startsWith('#EXTINF:')) {
      const durMatch = line.match(/#EXTINF:([\d.]+)/);
      if (durMatch) {
        totalDuration += parseFloat(durMatch[1]);
        segmentCount++;
      }
    }

    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      isMasterPlaylist = true;
      if (i + 1 < lines.length && !lines[i + 1].startsWith('#')) {
        let subUrl = lines[i + 1];
        if (!subUrl.startsWith('http')) {
          subUrl = new URL(subUrl, baseUrl).href;
        }
        const bandwidth = line.match(/BANDWIDTH=(\d+)/);
        const resolution = line.match(/RESOLUTION=(\d+x\d+)/);
        subPlaylists.push({
          url: subUrl,
          bandwidth: bandwidth ? parseInt(bandwidth[1]) : 0,
          resolution: resolution ? resolution[1] : ''
        });
      }
    }

    if (!line.startsWith('#') && line.length > 0 && !isMasterPlaylist) {
      let segUrl = line;
      if (!segUrl.startsWith('http')) {
        segUrl = new URL(segUrl, baseUrl).href;
      }
      segments.push(segUrl);
    }
  }

  return {
    totalDuration,
    segmentCount,
    isMasterPlaylist,
    subPlaylists,
    segments
  };
}

async function fetchAndAnalyzeM3u8(url, headers = {}) {
  try {
    const response = await fetch(url, { headers });
    const content = await response.text();
    return parseM3u8Content(content, url);
  } catch (e) {
    console.error('Failed to fetch m3u8:', e);
    return null;
  }
}

async function getVideoUrlsForTab(tabId) {
  const result = await chrome.storage.session.get(`videoUrls_${tabId}`);
  return result[`videoUrls_${tabId}`] || [];
}

async function getCapturedVideoTabs() {
  const stored = await chrome.storage.session.get(null);
  return Object.entries(stored)
    .filter(([key, value]) => key.startsWith('videoUrls_') && Array.isArray(value) && value.length > 0)
    .map(([key, value]) => ({
      tabId: Number(key.replace('videoUrls_', '')),
      count: value.length,
      latest: Math.max(...value.map((item) => item.timestamp || 0)),
    }))
    .sort((a, b) => b.latest - a.latest);
}

async function addVideoUrl(tabId, url, headers) {
  console.log(`[YoukuDL] addVideoUrl 被调用 | tabId=${tabId} url=${safeUrlForLog(url)}`);
  console.log(`[YoukuDL]   isPlaylist=${isPlaylistUrl(url)} isVideoFile=${isVideoFileUrl(url)} headers数量=${headers ? headers.length : 0}`);

  if (!isPlaylistUrl(url) && !isVideoFileUrl(url)) {
    console.warn(`[YoukuDL] ⚠ URL 不匹配视频格式，跳过: ${safeUrlForLog(url, 100)}`);
    return;
  }

  const key = `videoUrls_${tabId}`;
  const result = await chrome.storage.session.get(key);
  const urls = result[key] || [];

  console.log(`[YoukuDL] 当前 tabId=${tabId} 已存储 ${urls.length} 个URL`);

  if (urls.some(item => item.url === url)) {
    console.log(`[YoukuDL] URL 已存在，跳过重复: ${safeUrlForLog(url, 100)}`);
    return;
  }

  const quality = getQualityFromUrl(url);
  const isPlaylist = isPlaylistUrl(url);

  const headerObj = {};
  if (headers) {
    for (const h of headers) {
      const name = h.name.toLowerCase();
      if (name === 'referer' || name === 'user-agent' || name === 'cookie') {
        headerObj[h.name] = h.value;
      }
    }
  }

  const newItem = {
    url,
    quality,
    isPlaylist,
    headers: headerObj,
    timestamp: Date.now(),
    analysis: null
  };

  urls.unshift(newItem);
  if (urls.length > MAX_STORED_URLS) urls.length = MAX_STORED_URLS;

  await chrome.storage.session.set({ [key]: urls });
  console.log(`[YoukuDL] ✓ URL 已保存到 storage | quality=${quality} isPlaylist=${isPlaylist} 总数=${urls.length}`);

  if (isPlaylist) {
    console.log(`[YoukuDL] 开始异步分析 m3u8 内容: ${safeUrlForLog(url, 100)}`);
    fetchAndAnalyzeM3u8(url, headerObj).then(async (analysis) => {
      if (!analysis) {
        console.warn(`[YoukuDL] ⚠ m3u8 分析失败: ${safeUrlForLog(url, 100)}`);
        return;
      }
      console.log(`[YoukuDL] m3u8 分析完成 | duration=${analysis.totalDuration}s segments=${analysis.segmentCount} isMaster=${analysis.isMasterPlaylist}`);
      const current = await chrome.storage.session.get(key);
      const currentUrls = current[key] || [];
      const item = currentUrls.find(i => i.url === url);
      if (item) {
        item.analysis = {
          totalDuration: analysis.totalDuration,
          segmentCount: analysis.segmentCount,
          isMasterPlaylist: analysis.isMasterPlaylist,
          subPlaylistUrls: analysis.subPlaylists.map(sp => sp.url),
          segmentUrls: analysis.segments.slice(0, 5)
        };
        await chrome.storage.session.set({ [key]: currentUrls });
      }
    });
  }

  const m3u8Count = urls.filter(u => u.isPlaylist).length;
  console.log(`[YoukuDL] 更新角标 | tabId=${tabId} m3u8Count=${m3u8Count}`);
  try {
    await chrome.action.setBadgeText({ text: m3u8Count.toString(), tabId });
    await chrome.action.setBadgeBackgroundColor({ color: '#4361ee', tabId });
  } catch (e) {
    console.warn(`[YoukuDL] ⚠ 设置角标失败: ${e.message}`);
  }
}

console.log('[YoukuDL] Service Worker 已加载, 时间:', new Date().toISOString());

function isVideoUrl(url) {
  const lower = url.toLowerCase();
  return lower.includes('.m3u8') || lower.includes('/playlist/m3u8') || lower.includes('.mp4') || lower.includes('.flv') || lower.includes('.f4v');
}

const pendingRequests = {};

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.url.includes('youku.com') || details.url.includes('ykimg.com') || details.url.includes('alicdn.com') || details.url.includes('playlist/m3u8') || details.url.includes('.m3u8') || details.url.includes('.mp4')) {
      console.log(`[YoukuDL] onBeforeRequest | type=${details.type} tabId=${details.tabId} url=${safeUrlForLog(details.url, 150)}`);
    }

    if (!isVideoUrl(details.url)) return;

    console.log(`[YoukuDL] ★ 检测到视频URL | type=${details.type} tabId=${details.tabId} requestId=${details.requestId}`);
    console.log(`[YoukuDL]   URL: ${safeUrlForLog(details.url, 180)}`);

    if (details.tabId < 0) {
      console.warn(`[YoukuDL] ⚠ tabId=${details.tabId} 为无效标签页，跳过 (请求可能来自扩展/后台)`);
      return;
    }

    pendingRequests[details.requestId] = { tabId: details.tabId, url: details.url };
    console.log(`[YoukuDL] 已加入 pendingRequests, 当前待处理数: ${Object.keys(pendingRequests).length}`);
  },
  { urls: ['<all_urls>'] }
);

chrome.webRequest.onBeforeSendHeaders.addListener(
  (details) => {
    const pending = pendingRequests[details.requestId];
    if (!pending) return;

    console.log(`[YoukuDL] ★ onBeforeSendHeaders 匹配成功 | requestId=${details.requestId} tabId=${pending.tabId}`);
    console.log(`[YoukuDL]   请求头数量: ${details.requestHeaders ? details.requestHeaders.length : 0}`);
    if (details.requestHeaders) {
      details.requestHeaders.forEach(h => {
        if (['referer', 'user-agent', 'cookie', 'authorization', 'range'].includes(h.name.toLowerCase())) {
          console.log(`[YoukuDL]   Header: ${safeHeaderForLog(h)}`);
        }
      });
    }

    delete pendingRequests[details.requestId];
    addVideoUrl(pending.tabId, pending.url, details.requestHeaders);
  },
  { urls: ['<all_urls>'] },
  ['requestHeaders']
);

chrome.webRequest.onCompleted.addListener(
  (details) => {
    if (pendingRequests[details.requestId]) {
      console.warn(`[YoukuDL] ⚠ onCompleted 清理未匹配的 pendingRequest | requestId=${details.requestId} url=${safeUrlForLog(details.url, 100)}`);
      delete pendingRequests[details.requestId];
    }
  },
  { urls: ['<all_urls>'] }
);

chrome.webRequest.onErrorOccurred.addListener(
  (details) => {
    if (pendingRequests[details.requestId]) {
      console.warn(`[YoukuDL] ⚠ onErrorOccurred 清理 pendingRequest | requestId=${details.requestId} error=${details.error}`);
      delete pendingRequests[details.requestId];
    }
  },
  { urls: ['<all_urls>'] }
);

chrome.tabs.onRemoved.addListener((tabId) => {
  console.log(`[YoukuDL] 标签页关闭 | tabId=${tabId}, 清理对应数据`);
  chrome.storage.session.remove(`videoUrls_${tabId}`).catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading') {
    console.log(`[YoukuDL] 标签页加载中 | tabId=${tabId}, 清理旧数据`);
    chrome.storage.session.remove(`videoUrls_${tabId}`).catch(() => {});
    try {
      chrome.action.setBadgeText({ text: '', tabId });
    } catch (e) {}
  }
});

function formatDuration(seconds) {
  if (!seconds || seconds === 0) return '未知';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}时${m}分${s}秒`;
  if (m > 0) return `${m}分${s}秒`;
  return `${s}秒`;
}

async function analyzeAllM3u8s(urls) {
  const playlists = urls.filter(u => u.isPlaylist);
  const grouped = {};

  for (const item of playlists) {
    let analysis = item.analysis;

    if (!analysis) {
      const fetched = await fetchAndAnalyzeM3u8(item.url, item.headers || {});
      if (fetched) {
        analysis = {
          totalDuration: fetched.totalDuration,
          segmentCount: fetched.segmentCount,
          isMasterPlaylist: fetched.isMasterPlaylist,
          subPlaylistUrls: fetched.subPlaylists.map(sp => sp.url),
          segmentUrls: fetched.segments.slice(0, 5)
        };
      }
    }

    if (analysis && analysis.isMasterPlaylist && analysis.subPlaylistUrls.length > 0) {
      for (const subUrl of analysis.subPlaylistUrls) {
        if (!playlists.some(p => p.url === subUrl)) {
          const subAnalysis = await fetchAndAnalyzeM3u8(subUrl, item.headers || {});
          const subQuality = getQualityFromUrl(subUrl);
          if (!grouped[subQuality]) {
            grouped[subQuality] = { quality: subQuality, segments: [], totalDuration: 0 };
          }
          grouped[subQuality].segments.push({
            url: subUrl,
            duration: subAnalysis ? subAnalysis.totalDuration : 0,
            segmentCount: subAnalysis ? subAnalysis.segmentCount : 0,
            headers: item.headers
          });
          grouped[subQuality].totalDuration += subAnalysis ? subAnalysis.totalDuration : 0;
        }
      }
    } else if (analysis && !analysis.isMasterPlaylist) {
      const q = item.quality;
      if (!grouped[q]) {
        grouped[q] = { quality: q, segments: [], totalDuration: 0 };
      }
      grouped[q].segments.push({
        url: item.url,
        duration: analysis.totalDuration,
        segmentCount: analysis.segmentCount,
        headers: item.headers
      });
      grouped[q].totalDuration += analysis.totalDuration;
    } else {
      const q = item.quality;
      if (!grouped[q]) {
        grouped[q] = { quality: q, segments: [], totalDuration: 0 };
      }
      grouped[q].segments.push({
        url: item.url,
        duration: 0,
        segmentCount: 0,
        headers: item.headers
      });
    }
  }

  for (const q of Object.keys(grouped)) {
    grouped[q].segments.sort((a, b) => {
      const numA = extractSegmentNumber(a.url);
      const numB = extractSegmentNumber(b.url);
      return numA - numB;
    });
  }

  return grouped;
}

function extractSegmentNumber(url) {
  const match = url.match(/seg[_-]?(\d+)/i) || url.match(/part[_-]?(\d+)/i) || url.match(/(\d+)\.m3u8/);
  return match ? parseInt(match[1]) : 0;
}

async function getDownloaderStatus() {
  try {
    const status = await DownloaderClient.getStatus();
    await chrome.storage.session.set({ downloaderStatus: { available: true, status, checkedAt: Date.now() } });
    return { available: true, status };
  } catch (error) {
    await chrome.storage.session.set({
      downloaderStatus: {
        available: false,
        error: error.message,
        checkedAt: Date.now(),
      },
    });
    return { available: false, error: error.message };
  }
}

async function submitDownloaderTask(params) {
  return DownloaderClient.submitTask(params);
}

async function getDownloaderTasks() {
  return DownloaderClient.getTasks();
}

async function cancelDownloaderTask(taskId) {
  return DownloaderClient.cancelTask(taskId);
}

async function getDownloaderConfig() {
  return DownloaderClient.getConfig();
}

async function updateDownloaderConfig(patch) {
  return DownloaderClient.updateConfig(patch);
}

async function validateDownloaderOutputDir(outputDir) {
  return DownloaderClient.validateOutputDir(outputDir);
}

async function openDownloaderTaskPath(taskId, target) {
  return DownloaderClient.openTaskPath(taskId, target);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  console.log(`[YoukuDL] onMessage 收到消息 | type=${message.type} tabId=${message.tabId || 'N/A'}`);

  if (message.type === 'getDownloaderStatus') {
    getDownloaderStatus().then(sendResponse);
    return true;
  }

  if (message.type === 'submitDownload') {
    submitDownloaderTask(message.task).then(
      (result) => sendResponse({ success: true, result }),
      (error) => sendResponse({ success: false, error: error.message, code: error.code, status: error.status }),
    );
    return true;
  }

  if (message.type === 'getDownloadTasks') {
    getDownloaderTasks().then(
      (result) => sendResponse({ success: true, tasks: result.tasks || [] }),
      (error) => sendResponse({ success: false, error: error.message, code: error.code, tasks: [] }),
    );
    return true;
  }

  if (message.type === 'cancelDownload') {
    cancelDownloaderTask(message.taskId).then(
      (result) => sendResponse({ success: true, result }),
      (error) => sendResponse({ success: false, error: error.message, code: error.code, status: error.status }),
    );
    return true;
  }

  if (message.type === 'getDownloaderConfig') {
    getDownloaderConfig().then(
      (config) => sendResponse({ success: true, config }),
      (error) => sendResponse({ success: false, error: error.message, code: error.code, status: error.status }),
    );
    return true;
  }

  if (message.type === 'updateDownloaderConfig') {
    updateDownloaderConfig(message.patch || {}).then(
      (result) => sendResponse({ success: true, result }),
      (error) => sendResponse({ success: false, error: error.message, code: error.code, status: error.status }),
    );
    return true;
  }

  if (message.type === 'validateDownloaderOutputDir') {
    validateDownloaderOutputDir(message.outputDir).then(
      (result) => sendResponse({ success: true, result }),
      (error) => sendResponse({ success: false, error: error.message, code: error.code, status: error.status }),
    );
    return true;
  }

  if (message.type === 'openDownloadTaskPath') {
    openDownloaderTaskPath(message.taskId, message.target).then(
      (result) => sendResponse({ success: true, result }),
      (error) => sendResponse({ success: false, error: error.message, code: error.code, status: error.status }),
    );
    return true;
  }

  if (message.type === 'getVideoUrls') {
    getVideoUrlsForTab(message.tabId).then(urls => {
      console.log(`[YoukuDL] getVideoUrls 返回 | tabId=${message.tabId} urlCount=${urls.length}`);
      sendResponse({ urls });
    });
    return true;
  }

  if (message.type === 'getCapturedVideoTabs') {
    getCapturedVideoTabs().then((tabs) => {
      sendResponse({ tabs });
    });
    return true;
  }

  if (message.type === 'clearVideoUrls') {
    console.log(`[YoukuDL] clearVideoUrls | tabId=${message.tabId}`);
    const key = `videoUrls_${message.tabId}`;
    chrome.storage.session.remove(key).then(() => {
      sendResponse({ success: true });
    });
    return true;
  }

  if (message.type === 'analyzeAndGroup') {
    console.log(`[YoukuDL] analyzeAndGroup 开始 | tabId=${message.tabId}`);
    getVideoUrlsForTab(message.tabId).then(async (urls) => {
      console.log(`[YoukuDL] analyzeAndGroup 获取到 ${urls.length} 个URL, 开始分析`);
      const grouped = await analyzeAllM3u8s(urls);
      const groupKeys = Object.keys(grouped);
      console.log(`[YoukuDL] analyzeAndGroup 完成 | 质量分组数=${groupKeys.length} 分组=${groupKeys.join(', ')}`);
      sendResponse({ grouped });
    });
    return true;
  }

  console.warn(`[YoukuDL] ⚠ 未知消息类型: ${message.type}`);
});
