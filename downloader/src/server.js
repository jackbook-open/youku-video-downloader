/**
 * HTTP 服务
 *
 * 职责：
 * - 创建 http server，仅绑定 127.0.0.1
 * - 解析请求（method / path / query / headers / body）
 * - 将解析后的请求交给 router 处理
 * - 写回响应
 * - 请求体大小限制
 * - 优雅关闭
 */

import { createServer as createHttpServer } from 'node:http';
import { MAX_REQUEST_BODY_SIZE, SERVER_HOST, SERVER_PORT } from '../../shared/constants.js';

/**
 * 创建下载器 HTTP 服务
 *
 * @param {{ router: { handle: Function }, port?: number, host?: string, maxBodySize?: number }} options
 */
export function createServer(options) {
  if (!options || !options.router || typeof options.router.handle !== 'function') {
    throw new Error('createServer 需要 router.handle');
  }
  const router = options.router;
  const host = options.host || SERVER_HOST;
  const port = typeof options.port === 'number' ? options.port : SERVER_PORT;
  const maxBodySize = options.maxBodySize || MAX_REQUEST_BODY_SIZE;

  /** @type {Set<import('node:net').Socket>} */
  const sockets = new Set();

  const httpServer = createHttpServer(async (req, res) => {
    try {
      await handleRequest(req, res, router, maxBodySize);
    } catch (err) {
      writeJson(res, 500, { success: false, error: err.message || String(err), code: 'INTERNAL_ERROR' });
    }
  });

  httpServer.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  /**
   * 启动服务
   */
  function start() {
    return new Promise((resolve, reject) => {
      const onError = (err) => {
        httpServer.off('listening', onListen);
        if (err && err.code === 'EADDRINUSE') {
          reject(new Error(`端口 ${port} 被占用: ${err.message}`));
        } else {
          reject(err);
        }
      };
      const onListen = () => {
        httpServer.off('error', onError);
        resolve();
      };
      httpServer.once('error', onError);
      httpServer.once('listening', onListen);
      httpServer.listen(port, host);
    });
  }

  /**
   * 优雅关闭：停止接受新连接，并关闭既有 socket。
   */
  function stop() {
    return new Promise((resolve) => {
      if (!httpServer.listening) {
        resolve();
        return;
      }
      httpServer.close(() => resolve());
      for (const socket of sockets) {
        socket.destroy();
      }
      sockets.clear();
    });
  }

  /**
   * 返回当前监听地址（未启动返回 null）
   */
  function address() {
    const a = httpServer.address();
    if (!a || typeof a === 'string') return null;
    return a;
  }

  return { start, stop, address, _httpServer: httpServer };
}

/**
 * 处理单个请求
 */
async function handleRequest(req, res, router, maxBodySize) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const query = Object.fromEntries(url.searchParams.entries());

  // 读取 body（限制大小）
  const bodyResult = await readBody(req, maxBodySize);
  if (bodyResult.tooLarge) {
    writeJson(res, 413, { success: false, error: '请求体过大', code: 'PAYLOAD_TOO_LARGE' });
    return;
  }

  // 尝试解析 JSON body（静默失败为 null；路由层会校验）
  let parsedBody = null;
  if (bodyResult.buffer && bodyResult.buffer.length > 0) {
    const contentType = (req.headers['content-type'] || '').toLowerCase();
    if (contentType.includes('application/json')) {
      try {
        parsedBody = JSON.parse(bodyResult.buffer.toString('utf-8'));
      } catch {
        parsedBody = null;
      }
    }
  }

  const parsedRequest = {
    method: req.method || 'GET',
    path: url.pathname,
    query,
    headers: req.headers,
    body: parsedBody,
  };

  const response = await router.handle(parsedRequest);
  writeResponse(res, response);
}

/**
 * 读取请求体
 *
 * @returns {Promise<{ buffer: Buffer|null, tooLarge: boolean }>}
 */
function readBody(req, maxBodySize) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let aborted = false;

    req.on('data', (chunk) => {
      if (aborted) return;
      size += chunk.length;
      if (size > maxBodySize) {
        aborted = true;
        // 丢弃后续数据，但仍需让连接结束
        req.resume();
        resolve({ buffer: null, tooLarge: true });
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (aborted) return;
      resolve({ buffer: chunks.length > 0 ? Buffer.concat(chunks) : null, tooLarge: false });
    });

    req.on('error', reject);
  });
}

/**
 * 写入路由响应
 */
function writeResponse(res, response) {
  const status = response.status || 200;
  const headers = response.headers || {};
  const body = response.body;

  // 204 / 304 无 body
  if (status === 204 || status === 304 || body === null || body === undefined) {
    res.writeHead(status, headers);
    res.end();
    return;
  }

  // 非对象 body 直接发送字符串
  if (typeof body === 'string' || Buffer.isBuffer(body)) {
    res.writeHead(status, headers);
    res.end(body);
    return;
  }

  const payload = JSON.stringify(body);
  const h = { 'Content-Type': 'application/json; charset=utf-8', ...headers };
  res.writeHead(status, h);
  res.end(payload);
}

function writeJson(res, status, obj) {
  const payload = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(payload);
}
