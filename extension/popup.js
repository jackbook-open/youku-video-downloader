const btnRefresh = document.getElementById('btnRefresh');
const btnFillPassword = document.getElementById('btnFillPassword');
const btnClear = document.getElementById('btnClear');
const btnRefreshTasks = document.getElementById('btnRefreshTasks');
const btnSaveOutputDir = document.getElementById('btnSaveOutputDir');
const urlListEl = document.getElementById('urlList');
const taskListEl = document.getElementById('taskList');
const taskSummaryEl = document.getElementById('taskSummary');
const taskContextMenu = document.getElementById('taskContextMenu');
const outputDirInput = document.getElementById('outputDirInput');
const outputDirHint = document.getElementById('outputDirHint');
const pageTitleEl = document.getElementById('pageTitle');
const urlCountEl = document.getElementById('urlCount');
const statusEl = document.getElementById('downloaderStatus');
const statusTitleEl = document.getElementById('downloaderStatusTitle');
const statusDetailEl = document.getElementById('downloaderStatusDetail');

let currentUrls = [];
let currentTabId = null;
let currentGrouped = {};
let downloaderAvailable = false;
let candidates = new Map();
let taskPollTimer = null;
let currentTasks = [];
let contextTaskId = null;

const STATUS_META = {
  queued: { label: '排队中', tone: 'queued', message: '任务已创建，等待下载' },
  downloading: { label: '下载中', tone: 'active', message: '正在下载分片或文件' },
  merging: { label: '合并中', tone: 'active', message: '正在合并分片' },
  converting: { label: '转码中', tone: 'active', message: '正在转换输出格式' },
  completed: { label: '已完成', tone: 'done', message: '下载完成，可以打开文件' },
  failed: { label: '失败', tone: 'failed', message: '任务失败，请查看原因' },
  canceled: { label: '已取消', tone: 'muted', message: '任务已取消' },
};

function showToast(message, type = 'ok') {
  let toast = document.querySelector('.toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.className = 'toast';
    document.body.appendChild(toast);
  }
  toast.textContent = message;
  toast.style.background = type === 'error' ? '#b94735' : '#38a169';
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), 2200);
}

function sendMessage(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response) => resolve(response));
  });
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function formatDuration(seconds) {
  if (!seconds || seconds <= 0) return '时长未知';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}时${m}分${s}秒`;
  if (m > 0) return `${m}分${s}秒`;
  return `${s}秒`;
}

function formatEta(seconds) {
  if (!seconds || seconds <= 0) return '剩余时间未知';
  if (seconds < 60) return `约 ${Math.ceil(seconds)} 秒`;
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `约 ${m} 分 ${s} 秒`;
}

function formatBytes(bytes) {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function formatTime(ts) {
  if (!ts) return '';
  return new Date(ts).toLocaleString('zh-CN', { hour12: false });
}

function getStatusMeta(status) {
  return STATUS_META[status] || { label: status || '未知', tone: 'muted', message: '状态未知' };
}

function isTerminalStatus(status) {
  return ['completed', 'failed', 'canceled'].includes(status);
}

function getTaskById(taskId) {
  return currentTasks.find((task) => task.taskId === taskId) || null;
}

function hideTaskContextMenu() {
  taskContextMenu.hidden = true;
  contextTaskId = null;
}

function showTaskContextMenu(taskId, x, y) {
  const task = getTaskById(taskId);
  if (!task) return;
  contextTaskId = taskId;

  const openFile = taskContextMenu.querySelector('[data-action="open-file"]');
  const openFolder = taskContextMenu.querySelector('[data-action="open-folder"]');
  const cancel = taskContextMenu.querySelector('[data-action="cancel"]');

  openFile.hidden = !(task.status === 'completed' && task.outputPath);
  openFolder.hidden = false;
  cancel.hidden = isTerminalStatus(task.status);

  taskContextMenu.hidden = false;
  const menuRect = taskContextMenu.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - menuRect.width - 8);
  const top = Math.min(y, window.innerHeight - menuRect.height - 8);
  taskContextMenu.style.left = `${Math.max(8, left)}px`;
  taskContextMenu.style.top = `${Math.max(8, top)}px`;
}

function getTitleForTask() {
  const title = pageTitleEl.textContent || document.title || 'youku-video';
  return title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 120) || 'youku-video';
}

async function getSourceTab() {
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (activeTab && !String(activeTab.url || '').startsWith('chrome-extension://')) {
    return activeTab;
  }

  let tabs = await chrome.tabs.query({ currentWindow: true });
  let fallback = chooseFallbackContentTab(tabs);

  if (!fallback) {
    tabs = await chrome.tabs.query({});
    fallback = chooseFallbackContentTab(tabs);
  }

  return fallback
    || activeTab
    || null;
}

function chooseFallbackContentTab(tabs) {
  const contentTabs = tabs
    .filter((tab) => /^https?:\/\//.test(tab.url || ''))
    .sort((a, b) => (b.lastAccessed || b.id || 0) - (a.lastAccessed || a.id || 0));
  return contentTabs.find((tab) => String(tab.url || '').includes('v.youku.com'))
    || contentTabs[0]
    || null;
}

function setDownloaderStatus(result) {
  downloaderAvailable = Boolean(result?.available);
  statusEl.classList.toggle('connected', downloaderAvailable);

  if (downloaderAvailable) {
    const ffmpeg = result.status?.ffmpeg;
    statusTitleEl.textContent = '本地下载器已连接';
    statusDetailEl.textContent = ffmpeg?.available
      ? `ffmpeg ${ffmpeg.version || ''}`.trim()
      : 'ffmpeg 不可用时会降级输出 TS';
  } else {
    statusTitleEl.textContent = '本地下载器未连接';
    statusDetailEl.textContent = '请先运行 downloader 服务：npm run start --workspace=downloader';
  }

  renderResources();
}

async function refreshDownloaderStatus() {
  const result = await sendMessage({ type: 'getDownloaderStatus' });
  setDownloaderStatus(result);
  if (result?.available && result.status?.config?.outputDir) {
    outputDirInput.value = result.status.config.outputDir;
  }
}

async function saveOutputDir() {
  const outputDir = outputDirInput.value.trim();
  if (!outputDir) {
    showToast('请先输入下载目录', 'error');
    return;
  }
  btnSaveOutputDir.disabled = true;
  outputDirHint.textContent = '正在通过本地 downloader 验证目录...';
  const validated = await sendMessage({ type: 'validateDownloaderOutputDir', outputDir });
  if (!validated?.success) {
    outputDirHint.textContent = validated?.error || '目录验证失败';
    showToast(validated?.error || '目录验证失败', 'error');
    btnSaveOutputDir.disabled = false;
    return;
  }

  const response = await sendMessage({
    type: 'updateDownloaderConfig',
    patch: { outputDir: validated.result.outputDir },
  });
  btnSaveOutputDir.disabled = false;

  if (response?.success) {
    outputDirInput.value = response.result.config.outputDir;
    outputDirHint.textContent = '目录已保存，本地 downloader 会持久化到配置文件。';
    showToast('下载目录已保存');
  } else {
    outputDirHint.textContent = response?.error || '保存目录失败';
    showToast(response?.error || '保存目录失败', 'error');
  }
}

function buildCandidates() {
  candidates = new Map();
  const items = [];
  let id = 0;

  for (const [quality, group] of Object.entries(currentGrouped || {})) {
    if (!group.segments || group.segments.length === 0) continue;
    const segment = group.segments[0];
    const candidate = {
      id: String(id++),
      type: 'hls',
      quality,
      url: segment.url,
      headers: segment.headers || {},
      duration: group.totalDuration || 0,
      count: group.segments.length,
    };
    candidates.set(candidate.id, candidate);
    items.push(candidate);
  }

  for (const item of currentUrls.filter((x) => !x.isPlaylist)) {
    const candidate = {
      id: String(id++),
      type: 'direct',
      quality: item.quality || '直链',
      url: item.url,
      headers: item.headers || {},
      duration: 0,
      count: 1,
    };
    candidates.set(candidate.id, candidate);
    items.push(candidate);
  }

  return items;
}

function renderResources() {
  const items = buildCandidates();

  if (items.length === 0) {
    urlListEl.innerHTML = `
      <div class="empty-state">
        <p>暂未捕获到视频流</p>
        <p class="hint">在优酷页面播放视频后点击刷新列表</p>
      </div>
    `;
    urlCountEl.textContent = '0';
    return;
  }

  urlCountEl.textContent = String(items.length);
  urlListEl.innerHTML = items.map((item) => `
    <div class="quality-group">
      <div class="quality-group-header">
        <div class="quality-info">
          <span class="quality-badge">${escapeHtml(item.quality)}</span>
          <span class="quality-stats">${item.type === 'hls' ? `${item.count} 个媒体列表/分片入口` : '直链文件'}</span>
          <span class="quality-duration">${escapeHtml(formatDuration(item.duration))}</span>
        </div>
        <button class="btn btn-primary btn-submit" data-id="${item.id}" ${downloaderAvailable ? '' : 'disabled'}>下载</button>
      </div>
      <div class="quality-segments">
        <div class="segment-item">
          <span class="segment-index">${item.type.toUpperCase()}</span>
          <span class="segment-url" title="${escapeHtml(item.url)}">${escapeHtml(item.url)}</span>
          <span class="segment-info">${escapeHtml(item.headers?.Cookie || item.headers?.cookie ? '含鉴权' : '')}</span>
        </div>
      </div>
    </div>
  `).join('');
}

function renderTasks(tasks) {
  currentTasks = Array.isArray(tasks) ? [...tasks] : [];
  currentTasks.sort((a, b) => {
    const activeA = ['queued', 'downloading', 'merging', 'converting'].includes(a.status) ? 0 : 1;
    const activeB = ['queued', 'downloading', 'merging', 'converting'].includes(b.status) ? 0 : 1;
    if (activeA !== activeB) return activeA - activeB;
    return (b.createdAt || 0) - (a.createdAt || 0);
  });

  const activeCount = currentTasks.filter((task) => ['queued', 'downloading', 'merging', 'converting'].includes(task.status)).length;
  const failedCount = currentTasks.filter((task) => task.status === 'failed').length;
  const completedCount = currentTasks.filter((task) => task.status === 'completed').length;
  taskSummaryEl.textContent = currentTasks.length
    ? `${activeCount} 个进行中 · ${completedCount} 个完成 · ${failedCount} 个失败`
    : '等待任务';

  if (!tasks || tasks.length === 0) {
    taskListEl.innerHTML = `
      <div class="empty-state compact">
        <p>暂无任务</p>
      </div>
    `;
    return;
  }

  taskListEl.innerHTML = currentTasks.map((task) => {
    const percent = Math.max(0, Math.min(100, Number(task.percent || 0)));
    const canCancel = !isTerminalStatus(task.status);
    const canOpenFile = task.status === 'completed' && task.outputPath;
    const meta = getStatusMeta(task.status);
    const errorText = task.error ? `${task.errorCode ? `[${task.errorCode}] ` : ''}${task.error}` : '';
    const segments = task.segments || {};
    const segmentText = `${segments.done || 0}/${segments.total || 0} 分片${segments.failed ? ` · ${segments.failed} 失败` : ''}`;
    const doneText = task.status === 'completed'
      ? [formatBytes(task.fileSize), task.outputPath, task.completedAt ? `完成于 ${formatTime(task.completedAt)}` : ''].filter(Boolean).join(' · ')
      : '';
    return `
      <div class="task-item task-${escapeHtml(meta.tone)}" data-task-id="${escapeHtml(task.taskId)}" title="右键打开任务菜单">
        <span class="task-state">${escapeHtml(meta.label)}</span>
        <div class="task-body">
          <div class="task-title" title="${escapeHtml(task.filename || task.title || task.url)}">${escapeHtml(task.filename || task.title || task.url)}</div>
          <div class="task-meta">${escapeHtml(meta.message)} · ${percent}% · ${escapeHtml(task.speed || '0 B/s')} · ${escapeHtml(formatEta(task.eta))} · ${escapeHtml(segmentText)}</div>
          ${errorText ? `<div class="task-error">${escapeHtml(errorText)}</div>` : ''}
          ${doneText ? `<div class="task-complete-info" title="${escapeHtml(task.outputPath || '')}">${escapeHtml(doneText)}</div>` : ''}
          <div class="progress"><div class="progress-bar" style="width:${percent}%"></div></div>
        </div>
        <div class="task-actions">
          ${canOpenFile ? `<button class="btn btn-tiny btn-open-file" data-task-id="${escapeHtml(task.taskId)}">打开文件</button>` : ''}
          <button class="btn btn-tiny btn-open-folder" data-task-id="${escapeHtml(task.taskId)}">打开文件夹</button>
          ${canCancel ? `<button class="btn btn-tiny btn-cancel" data-task-id="${escapeHtml(task.taskId)}">取消</button>` : ''}
        </div>
      </div>
    `;
  }).join('');
}

async function refreshTasks() {
  if (!downloaderAvailable) {
    renderTasks([]);
    return;
  }
  const response = await sendMessage({ type: 'getDownloadTasks' });
  if (response && response.success === false) {
    taskSummaryEl.textContent = '任务刷新失败';
    taskListEl.innerHTML = `
      <div class="empty-state compact error">
        <p>${escapeHtml(response.error || '获取任务失败')}</p>
      </div>
    `;
    return;
  }
  renderTasks(response?.tasks || []);
}

async function submitCandidate(id) {
  const candidate = candidates.get(id);
  if (!candidate) return;
  if (!downloaderAvailable) {
    showToast('本地下载器未连接', 'error');
    return;
  }

  const response = await sendMessage({
    type: 'submitDownload',
    task: {
      url: candidate.url,
      type: candidate.type,
      quality: candidate.quality,
      title: getTitleForTask(),
      headers: candidate.headers || {},
    },
  });

  if (response?.success) {
    showToast(`任务已创建：${response.result?.filename || candidate.quality}`);
    await refreshTasks();
  } else {
    showToast(response?.error || '提交失败', 'error');
  }
}

async function cancelTask(taskId) {
  const response = await sendMessage({ type: 'cancelDownload', taskId });
  showToast(response?.success ? '任务已取消' : response?.error || '取消失败', response?.success ? 'ok' : 'error');
  await refreshTasks();
}

async function openTaskPath(taskId, target) {
  const response = await sendMessage({
    type: 'openDownloadTaskPath',
    taskId,
    target,
  });
  showToast(response?.success ? (target === 'file' ? '正在打开文件' : '正在打开文件夹') : response?.error || '打开失败', response?.success ? 'ok' : 'error');
  await refreshTasks();
}

async function loadVideoUrls() {
  const sourceTab = await getSourceTab();
  if (!sourceTab) return;

  currentTabId = sourceTab.id;
  pageTitleEl.textContent = sourceTab.title || '未知页面';

  const response = await sendMessage({ type: 'getVideoUrls', tabId: currentTabId });
  currentUrls = response?.urls || [];
  if (currentUrls.length === 0) {
    const captured = await sendMessage({ type: 'getCapturedVideoTabs' });
    const fallback = captured?.tabs?.find((tab) => tab.tabId && tab.tabId !== currentTabId);
    if (fallback) {
      currentTabId = fallback.tabId;
      const fallbackResponse = await sendMessage({ type: 'getVideoUrls', tabId: currentTabId });
      currentUrls = fallbackResponse?.urls || [];
      pageTitleEl.textContent = '最近捕获的优酷页面';
    }
  }

  if (currentUrls.length === 0) {
    currentGrouped = {};
    renderResources();
    return;
  }

  const grouped = await sendMessage({ type: 'analyzeAndGroup', tabId: currentTabId });
  currentGrouped = grouped?.grouped || {};
  renderResources();

  chrome.tabs.sendMessage(currentTabId, { type: 'getVideoInfo' }, (info) => {
    if (info?.title) pageTitleEl.textContent = info.title;
  });
}

btnRefresh.addEventListener('click', async () => {
  await loadVideoUrls();
});

btnRefreshTasks.addEventListener('click', async () => {
  await refreshTasks();
});

btnSaveOutputDir.addEventListener('click', async () => {
  await saveOutputDir();
});

btnFillPassword.addEventListener('click', async () => {
  const sourceTab = await getSourceTab();
  if (!sourceTab) return;
  const password = window.prompt('Enter video password');
  if (!password) return;
  chrome.tabs.sendMessage(sourceTab.id, { type: 'fillPassword', password }, (response) => {
    showToast(response?.success ? '密码已填入' : '未找到密码输入框', response?.success ? 'ok' : 'error');
  });
});

btnClear.addEventListener('click', async () => {
  if (!currentTabId) return;
  await sendMessage({ type: 'clearVideoUrls', tabId: currentTabId });
  currentUrls = [];
  currentGrouped = {};
  renderResources();
  showToast('已清空');
});

urlListEl.addEventListener('click', (event) => {
  const button = event.target.closest('.btn-submit');
  if (!button) return;
  submitCandidate(button.dataset.id);
});

taskListEl.addEventListener('click', async (event) => {
  const cancelButton = event.target.closest('.btn-cancel');
  const openFileButton = event.target.closest('.btn-open-file');
  const openFolderButton = event.target.closest('.btn-open-folder');

  if (cancelButton) {
    await cancelTask(cancelButton.dataset.taskId);
    return;
  }

  const openButton = openFileButton || openFolderButton;
  if (!openButton) return;
  const target = openFileButton ? 'file' : 'folder';
  await openTaskPath(openButton.dataset.taskId, target);
});

taskListEl.addEventListener('contextmenu', (event) => {
  const taskItem = event.target.closest('.task-item');
  if (!taskItem) return;
  event.preventDefault();
  showTaskContextMenu(taskItem.dataset.taskId, event.clientX, event.clientY);
});

taskContextMenu.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-action]');
  if (!button || !contextTaskId) return;
  const taskId = contextTaskId;
  const action = button.dataset.action;
  hideTaskContextMenu();

  if (action === 'open-file') {
    await openTaskPath(taskId, 'file');
  } else if (action === 'open-folder') {
    await openTaskPath(taskId, 'folder');
  } else if (action === 'cancel') {
    await cancelTask(taskId);
  }
});

document.addEventListener('click', (event) => {
  if (!taskContextMenu.hidden && !taskContextMenu.contains(event.target)) {
    hideTaskContextMenu();
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    hideTaskContextMenu();
  }
});

document.addEventListener('DOMContentLoaded', async () => {
  await refreshDownloaderStatus();
  await loadVideoUrls();
  await refreshTasks();
  taskPollTimer = setInterval(async () => {
    await refreshDownloaderStatus();
    await refreshTasks();
  }, 2000);
});

window.addEventListener('unload', () => {
  if (taskPollTimer) clearInterval(taskPollTimer);
});
