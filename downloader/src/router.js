/**
 * 路由分发
 *
 * 纯函数式路由：接收 parsedRequest，返回 { status, headers, body }。
 * 不直接接触 http.IncomingMessage / ServerResponse，便于单元测试。
 *
 * parsedRequest:
 *   { method, path, query, headers, body }
 *
 * 依赖通过 `createRouter(deps)` 注入：
 *   - taskManager
 *   - config
 *   - getStatusInfo()  — 返回 /status 响应体
 */

import { ERROR_CODES } from '../../shared/constants.js';
import { ensureWritableDirectory, getFolderForTask, openLocalPath } from './file-access.js';

const ALLOWED_TYPES = new Set(['hls', 'direct']);

/** CORS 头（允许 Chrome 扩展访问本地服务） */
const CORS_HEADERS = Object.freeze({
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
});

/**
 * 构造响应对象
 */
function respond(status, body, extraHeaders = {}) {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...extraHeaders };
  return { status, headers, body };
}

/**
 * 错误响应
 */
function errorResponse(status, code, message) {
  return respond(status, { success: false, error: message, code });
}

/**
 * 构建路由器
 *
 * @param {{ taskManager: object, config: object, getStatusInfo: Function }} deps
 */
export function createRouter(deps) {
  const { taskManager, config, getStatusInfo } = deps;
  const openPath = deps.openPath || openLocalPath;

  /**
   * 主入口
   *
   * @param {{ method: string, path: string, query: object, headers: object, body: any }} request
   * @returns {Promise<{ status: number, headers: object, body: any }>}
   */
  async function handle(request) {
    const method = (request.method || 'GET').toUpperCase();
    const path = request.path || '/';

    // CORS 预检
    if (method === 'OPTIONS') {
      return { status: 204, headers: { ...CORS_HEADERS }, body: null };
    }

    // GET /status
    if (path === '/status') {
      if (method !== 'GET') return errorResponse(405, 'METHOD_NOT_ALLOWED', `Method ${method} not allowed`);
      return respond(200, getStatusInfo());
    }

    // /tasks  | /tasks/:id
    if (path === '/tasks') {
      if (method === 'POST') return handleCreateTask(request);
      if (method === 'GET') return handleListTasks(request);
      return errorResponse(405, 'METHOD_NOT_ALLOWED', `Method ${method} not allowed`);
    }

    const taskMatch = /^\/tasks\/([^/]+)$/.exec(path);
    if (taskMatch) {
      const id = decodeURIComponent(taskMatch[1]);
      if (method === 'GET') return handleGetTask(id);
      if (method === 'DELETE') return handleCancelTask(id, request);
      if (method === 'POST') return handleRetryTask(id, request);
      return errorResponse(405, 'METHOD_NOT_ALLOWED', `Method ${method} not allowed`);
    }

    const taskOpenMatch = /^\/tasks\/([^/]+)\/open$/.exec(path);
    if (taskOpenMatch) {
      const id = decodeURIComponent(taskOpenMatch[1]);
      if (method === 'POST') return handleOpenTaskPath(id, request);
      return errorResponse(405, 'METHOD_NOT_ALLOWED', `Method ${method} not allowed`);
    }

    // /config
    if (path === '/config') {
      if (method === 'GET') return respond(200, config.get());
      if (method === 'PUT') return handleUpdateConfig(request);
      return errorResponse(405, 'METHOD_NOT_ALLOWED', `Method ${method} not allowed`);
    }

    if (path === '/config/validate-output-dir') {
      if (method === 'POST') return handleValidateOutputDir(request);
      return errorResponse(405, 'METHOD_NOT_ALLOWED', `Method ${method} not allowed`);
    }

    return errorResponse(404, 'NOT_FOUND', `Path not found: ${path}`);
  }

  // ---- handlers ----

  function handleCreateTask(request) {
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return errorResponse(400, 'INVALID_BODY', '请求体必须是 JSON 对象');
    }
    if (!body.url) {
      return errorResponse(400, ERROR_CODES.INVALID_URL, 'url 为必填字段');
    }
    if (!body.type || !ALLOWED_TYPES.has(body.type)) {
      return errorResponse(400, ERROR_CODES.INVALID_TYPE, 'type 必须是 hls 或 direct');
    }

    try {
      const task = taskManager.createTask(body);
      return respond(201, {
        success: true,
        taskId: task.taskId,
        status: task.status,
        filename: task.filename,
      });
    } catch (err) {
      // 细分错误：url 格式无效 vs 其它
      const msg = err && err.message ? err.message : String(err);
      const code = /url/i.test(msg) ? ERROR_CODES.INVALID_URL : 'INVALID_PARAMS';
      return errorResponse(400, code, msg);
    }
  }

  function handleListTasks(request) {
    const query = request.query || {};
    const filter = {};
    if (query.status) filter.status = query.status;
    if (query.limit !== undefined) {
      const n = parseInt(query.limit, 10);
      if (Number.isFinite(n) && n >= 0) filter.limit = n;
    }
    const tasks = taskManager.getTasks(filter);
    return respond(200, { tasks });
  }

  function handleGetTask(id) {
    const task = taskManager.getTask(id);
    if (!task) {
      return errorResponse(404, ERROR_CODES.TASK_NOT_FOUND, `任务不存在: ${id}`);
    }
    return respond(200, task);
  }

  function handleCancelTask(id, request) {
    const task = taskManager.getTask(id);
    if (!task) {
      return errorResponse(404, ERROR_CODES.TASK_NOT_FOUND, `任务不存在: ${id}`);
    }
    try {
      const result = taskManager.cancelTask(id);
      return respond(200, { success: true, ...result });
    } catch (err) {
      return errorResponse(409, 'CANCEL_FAILED', err.message || String(err));
    }
  }

  function handleRetryTask(id, request) {
    const task = taskManager.getTask(id);
    if (!task) {
      return errorResponse(404, ERROR_CODES.TASK_NOT_FOUND, `任务不存在: ${id}`);
    }
    try {
      const t = taskManager.retryTask(id);
      return respond(200, { success: true, taskId: t.taskId, status: t.status });
    } catch (err) {
      return errorResponse(409, 'RETRY_FAILED', err.message || String(err));
    }
  }

  function handleUpdateConfig(request) {
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return errorResponse(400, 'INVALID_BODY', '请求体必须是 JSON 对象');
    }
    try {
      if (typeof body.outputDir === 'string') {
        body.outputDir = ensureWritableDirectory(body.outputDir);
      }
      config.update(body);
      return respond(200, { success: true, config: config.get() });
    } catch (err) {
      return errorResponse(400, 'INVALID_CONFIG', err.message || String(err));
    }
  }

  function handleValidateOutputDir(request) {
    const body = request.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return errorResponse(400, 'INVALID_BODY', '请求体必须是 JSON 对象');
    }
    try {
      const outputDir = ensureWritableDirectory(body.outputDir);
      return respond(200, { success: true, outputDir });
    } catch (err) {
      return errorResponse(400, 'INVALID_OUTPUT_DIR', err.message || String(err));
    }
  }

  function handleOpenTaskPath(id, request) {
    const task = taskManager.getTask(id);
    if (!task) {
      return errorResponse(404, ERROR_CODES.TASK_NOT_FOUND, `任务不存在: ${id}`);
    }

    const target = request.body?.target || 'folder';
    try {
      if (target === 'file') {
        if (task.status !== 'completed' || !task.outputPath) {
          return errorResponse(409, 'FILE_NOT_READY', '任务尚未完成，不能打开文件');
        }
        openPath(task.outputPath, { select: false });
        return respond(200, { success: true, target: 'file', path: task.outputPath });
      }

      if (target === 'folder') {
        const folder = ensureWritableDirectory(getFolderForTask(task, config.get('outputDir')));
        openPath(task.outputPath || folder, { select: Boolean(task.outputPath) });
        return respond(200, { success: true, target: 'folder', path: folder });
      }

      return errorResponse(400, 'INVALID_OPEN_TARGET', 'target 必须是 file 或 folder');
    } catch (err) {
      return errorResponse(500, 'OPEN_PATH_FAILED', err.message || String(err));
    }
  }

  return { handle };
}
