import { describe, it, expect, beforeEach } from 'vitest';
import { createRouter } from '../../src/router.js';

/**
 * 构造一个最小依赖集合用于测试路由逻辑。
 */
function makeDeps() {
  const tasks = new Map();
  const opened = [];
  const taskManager = {
    createTask(params) {
      const t = {
        taskId: `task_${tasks.size + 1}`,
        url: params.url,
        type: params.type,
        status: 'queued',
        filename: params.filename || 'video.mp4',
        outputDir: params.outputDir || '',
        outputPath: params.outputPath || null,
      };
      tasks.set(t.taskId, t);
      return t;
    },
    getTask(id) {
      return tasks.get(id) || null;
    },
    getTasks(filter = {}) {
      let list = Array.from(tasks.values());
      if (filter.status && filter.status !== 'all') {
        list = list.filter((t) => t.status === filter.status);
      }
      if (typeof filter.limit === 'number') list = list.slice(0, filter.limit);
      return list;
    },
    cancelTask(id) {
      const t = tasks.get(id);
      if (!t) throw new Error('任务不存在');
      const prev = t.status;
      t.status = 'canceled';
      return { taskId: id, previousStatus: prev, newStatus: 'canceled' };
    },
    retryTask(id) {
      const t = tasks.get(id);
      if (!t) throw new Error('任务不存在');
      t.status = 'queued';
      return t;
    },
    getStats() {
      return { active: 0, queued: tasks.size, completed: 0, failed: 0, canceled: 0, total: tasks.size };
    },
  };

  const configStore = {
    outputDir: '.',
    concurrency: 2,
    segmentConcurrency: 5,
    retryCount: 3,
    retryDelay: 1000,
    timeout: 30000,
    ffmpegPath: 'ffmpeg',
  };
  const config = {
    get: () => ({ ...configStore }),
    update: (patch) => {
      Object.assign(configStore, patch);
    },
  };

  const getStatusInfo = () => ({
    version: '2.0.0',
    uptime: 0,
    ffmpeg: { available: false, version: null, path: null },
    tasks: taskManager.getStats(),
    config: config.get(),
  });

  return {
    taskManager,
    config,
    getStatusInfo,
    opened,
    openPath: (path, options) => opened.push({ path, options }),
  };
}

/** 便捷：构造一个 parsedRequest */
function req(method, path, { query = {}, headers = {}, body = null } = {}) {
  return { method, path, query, headers, body };
}

let deps;
let router;
beforeEach(() => {
  deps = makeDeps();
  router = createRouter(deps);
});

describe('Router - /status', () => {
  it('GET /status 应返回服务状态', async () => {
    const res = await router.handle(req('GET', '/status'));
    expect(res.status).toBe(200);
    expect(res.body.version).toBe('2.0.0');
    expect(res.body.tasks).toBeDefined();
    expect(res.body.config).toBeDefined();
  });
});

describe('Router - /tasks', () => {
  it('POST /tasks 应创建任务', async () => {
    const res = await router.handle(req('POST', '/tasks', {
      body: { url: 'http://e.com/a.m3u8', type: 'hls' },
    }));
    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.taskId).toBeTruthy();
    expect(res.body.status).toBe('queued');
  });

  it('POST /tasks 缺少 url 应返回 400', async () => {
    const res = await router.handle(req('POST', '/tasks', { body: { type: 'hls' } }));
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.code).toBe('INVALID_URL');
  });

  it('POST /tasks 无 body 应返回 400', async () => {
    const res = await router.handle(req('POST', '/tasks', { body: null }));
    expect(res.status).toBe(400);
  });

  it('POST /tasks 非 JSON body 应返回 400', async () => {
    const res = await router.handle(req('POST', '/tasks', { body: 'not-an-object' }));
    expect(res.status).toBe(400);
  });

  it('POST /tasks 非法 type 应返回 400', async () => {
    const res = await router.handle(req('POST', '/tasks', {
      body: { url: 'http://e.com/a', type: 'weird' },
    }));
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('INVALID_TYPE');
  });

  it('GET /tasks 应返回任务列表', async () => {
    await router.handle(req('POST', '/tasks', { body: { url: 'http://e.com/1', type: 'hls' } }));
    await router.handle(req('POST', '/tasks', { body: { url: 'http://e.com/2', type: 'hls' } }));
    const res = await router.handle(req('GET', '/tasks'));
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.tasks)).toBe(true);
    expect(res.body.tasks).toHaveLength(2);
  });

  it('GET /tasks?status=queued 应按状态过滤', async () => {
    await router.handle(req('POST', '/tasks', { body: { url: 'http://e.com/1', type: 'hls' } }));
    const res = await router.handle(req('GET', '/tasks', { query: { status: 'queued' } }));
    expect(res.body.tasks).toHaveLength(1);
  });

  it('GET /tasks/:id 应返回单个任务', async () => {
    const create = await router.handle(req('POST', '/tasks', {
      body: { url: 'http://e.com/1', type: 'hls' },
    }));
    const id = create.body.taskId;
    const res = await router.handle(req('GET', `/tasks/${id}`));
    expect(res.status).toBe(200);
    expect(res.body.taskId).toBe(id);
  });

  it('GET /tasks/:id 不存在应返回 404', async () => {
    const res = await router.handle(req('GET', '/tasks/nope'));
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('TASK_NOT_FOUND');
  });

  it('DELETE /tasks/:id 应取消任务', async () => {
    const create = await router.handle(req('POST', '/tasks', {
      body: { url: 'http://e.com/1', type: 'hls' },
    }));
    const id = create.body.taskId;
    const res = await router.handle(req('DELETE', `/tasks/${id}`));
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.newStatus).toBe('canceled');
  });

  it('DELETE /tasks/:id 不存在应返回 404', async () => {
    const res = await router.handle(req('DELETE', '/tasks/no_such'));
    expect(res.status).toBe(404);
  });
});

describe('Router - /config', () => {
  it('GET /config 应返回配置', async () => {
    const res = await router.handle(req('GET', '/config'));
    expect(res.status).toBe(200);
    expect(res.body.concurrency).toBe(2);
  });

  it('PUT /config 应更新配置', async () => {
    const res = await router.handle(req('PUT', '/config', { body: { concurrency: 4 } }));
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.config.concurrency).toBe(4);
  });

  it('PUT /config 无效值应返回 400', async () => {
    // mock config.update 抛出错误
    deps.config.update = () => { throw new Error('非法值'); };
    const res = await router.handle(req('PUT', '/config', { body: { concurrency: -1 } }));
    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
  });

  it('PUT /config 非对象 body 应返回 400', async () => {
    const res = await router.handle(req('PUT', '/config', { body: 'foo' }));
    expect(res.status).toBe(400);
  });

  it('POST /config/validate-output-dir 应验证并返回规范化目录', async () => {
    const res = await router.handle(req('POST', '/config/validate-output-dir', {
      body: { outputDir: '.' },
    }));
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.outputDir).toBeTruthy();
  });
});

describe('Router - task file access', () => {
  it('POST /tasks/:id/open target=folder 应打开任务下载目录', async () => {
    const create = await router.handle(req('POST', '/tasks', {
      body: { url: 'http://e.com/1', type: 'direct', outputDir: '.' },
    }));
    const res = await router.handle(req('POST', `/tasks/${create.body.taskId}/open`, {
      body: { target: 'folder' },
    }));

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.target).toBe('folder');
    expect(deps.opened).toHaveLength(1);
  });

  it('POST /tasks/:id/open target=file 对未完成任务返回 409', async () => {
    const create = await router.handle(req('POST', '/tasks', {
      body: { url: 'http://e.com/1', type: 'direct' },
    }));
    const res = await router.handle(req('POST', `/tasks/${create.body.taskId}/open`, {
      body: { target: 'file' },
    }));

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('FILE_NOT_READY');
    expect(deps.opened).toHaveLength(0);
  });
});

describe('Router - 错误处理', () => {
  it('未知路径应返回 404', async () => {
    const res = await router.handle(req('GET', '/unknown'));
    expect(res.status).toBe(404);
  });

  it('不支持的方法应返回 405', async () => {
    const res = await router.handle(req('PATCH', '/status'));
    expect(res.status).toBe(405);
  });
});

describe('Router - CORS', () => {
  it('OPTIONS 预检应返回 204 并带 CORS 头', async () => {
    const res = await router.handle(req('OPTIONS', '/tasks'));
    expect(res.status).toBe(204);
    expect(res.headers['Access-Control-Allow-Origin']).toBeDefined();
    expect(res.headers['Access-Control-Allow-Methods']).toContain('POST');
  });

  it('任何响应应携带 CORS 头', async () => {
    const res = await router.handle(req('GET', '/status'));
    expect(res.headers['Access-Control-Allow-Origin']).toBeDefined();
  });
});
