/**
 * 任务队列管理
 *
 * 负责：
 * - 任务对象生命周期（创建、状态迁移、进度更新、取消、重试）
 * - FIFO + 并发限制的调度
 * - 事件发射（状态变更）
 *
 * runner 由外部注入：`(task, ctx) => Promise`。
 * ctx 提供 `signal`、`onProgress(patch)`、`setStatus(status)` 供 runner 使用。
 */

import { EventEmitter } from 'node:events';
import { TASK_STATUS } from '../../shared/constants.js';
import { generateTaskId, isValidUrl, sanitizeFilename } from './utils.js';
import { publicError } from './errors.js';

/** 任务允许的 type 值 */
const ALLOWED_TYPES = new Set(['hls', 'direct']);

/** 活跃状态集合（不可直接取消为 canceled 以外终态） */
const ACTIVE_STATUSES = new Set([
  TASK_STATUS.DOWNLOADING,
  TASK_STATUS.MERGING,
  TASK_STATUS.CONVERTING,
]);

/** 终态集合 */
const TERMINAL_STATUSES = new Set([
  TASK_STATUS.COMPLETED,
  TASK_STATUS.FAILED,
  TASK_STATUS.CANCELED,
]);

/**
 * @typedef {Object} TaskParams
 * @property {string} url
 * @property {'hls'|'direct'} type
 * @property {string} [title]
 * @property {string} [quality]
 * @property {Object} [headers]
 * @property {string} [outputDir]
 * @property {string} [filename]
 */

/**
 * 生成默认文件名
 */
function buildFilename(params) {
  const title = params.title || 'video';
  const quality = params.quality ? `_${params.quality}` : '';
  const name = `${title}${quality}.mp4`;
  return sanitizeFilename(name);
}

/**
 * 任务管理器
 *
 * 事件：
 * - `task:created`    — 新任务入队
 * - `task:statusChange` — { taskId, oldStatus, newStatus, task }
 * - `task:progress`   — { taskId, task }
 */
export class TaskManager extends EventEmitter {
  /**
   * @param {{ concurrency: number, runner: (task: object, ctx: { signal: AbortSignal, onProgress: Function, setStatus: Function }) => Promise<void> }} options
   */
  constructor(options) {
    super();
    if (!options || typeof options.runner !== 'function') {
      throw new Error('TaskManager 需要 runner 函数');
    }
    this.concurrency = typeof options.concurrency === 'number' ? options.concurrency : 1;
    this.runner = options.runner;
    /** @type {Map<string, object>} */
    this.tasks = new Map();
    /** @type {string[]} 排队中的 taskId（FIFO） */
    this.queue = [];
    /** @type {Set<string>} 活跃 taskId */
    this.active = new Set();
    /** @type {Map<string, AbortController>} */
    this.controllers = new Map();
  }

  /**
   * 创建并入队任务
   *
   * @param {TaskParams} params
   * @returns {object} 任务对象（拷贝）
   */
  createTask(params) {
    if (!params || typeof params !== 'object') {
      throw new Error('createTask 需要参数对象');
    }
    if (!params.url) {
      throw new Error('url 为必填');
    }
    if (!isValidUrl(params.url)) {
      throw new Error('url 格式无效');
    }
    if (!params.type || !ALLOWED_TYPES.has(params.type)) {
      throw new Error('type 必须是 hls 或 direct');
    }

    const taskId = generateTaskId();
    const filename = params.filename ? sanitizeFilename(params.filename) : buildFilename(params);

    const task = {
      taskId,
      url: params.url,
      type: params.type,
      title: params.title || '',
      quality: params.quality || '',
      headers: params.headers ? { ...params.headers } : {},
      outputDir: params.outputDir || '',
      filename,
      status: TASK_STATUS.QUEUED,
      percent: 0,
      speed: '0 B/s',
      eta: 0,
      segments: { total: 0, done: 0, failed: 0 },
      fileSize: null,
      outputPath: null,
      error: null,
      errorCode: null,
      createdAt: Date.now(),
      startedAt: null,
      completedAt: null,
    };

    this.tasks.set(taskId, task);
    this.queue.push(taskId);
    this.emit('task:created', this._snapshot(task));

    // 调度
    queueMicrotask(() => this._schedule());

    return this._snapshot(task);
  }

  /**
   * 获取任务（拷贝）
   *
   * @param {string} id
   * @returns {object|null}
   */
  getTask(id) {
    const t = this.tasks.get(id);
    return t ? this._snapshot(t) : null;
  }

  /**
   * 查询任务列表
   *
   * @param {{ status?: string, limit?: number }} [filter]
   * @returns {object[]}
   */
  getTasks(filter = {}) {
    let items = Array.from(this.tasks.values());
    if (filter.status && filter.status !== 'all') {
      if (filter.status === 'active') {
        items = items.filter((t) => ACTIVE_STATUSES.has(t.status));
      } else {
        items = items.filter((t) => t.status === filter.status);
      }
    }
    if (typeof filter.limit === 'number' && filter.limit >= 0) {
      items = items.slice(0, filter.limit);
    }
    return items.map((t) => this._snapshot(t));
  }

  /**
   * 取消任务
   *
   * @param {string} id
   * @returns {{ taskId: string, previousStatus: string, newStatus: string }}
   */
  cancelTask(id) {
    const task = this.tasks.get(id);
    if (!task) {
      throw new Error(`任务不存在: ${id}`);
    }
    if (TERMINAL_STATUSES.has(task.status)) {
      throw new Error(`任务已处于终态（${task.status}），无法取消`);
    }

    const previousStatus = task.status;

    // 从队列移除
    const idx = this.queue.indexOf(id);
    if (idx !== -1) {
      this.queue.splice(idx, 1);
    }

    // 终止正在进行的 runner
    const controller = this.controllers.get(id);
    if (controller) {
      controller.abort();
    }

    // 若任务处于活跃，实际的 canceled 状态会在 runner reject 后再确定写入，
    // 但我们立刻将状态标记为 canceled 以提供一致视图。
    this._setStatus(task, TASK_STATUS.CANCELED);
    task.completedAt = Date.now();

    return {
      taskId: id,
      previousStatus,
      newStatus: task.status,
    };
  }

  /**
   * 重试失败任务
   *
   * @param {string} id
   * @returns {object}
   */
  retryTask(id) {
    const task = this.tasks.get(id);
    if (!task) {
      throw new Error(`任务不存在: ${id}`);
    }
    if (task.status !== TASK_STATUS.FAILED && task.status !== TASK_STATUS.CANCELED) {
      throw new Error(`只能重试 failed / canceled 任务，当前状态: ${task.status}`);
    }

    // 重置可变字段
    task.percent = 0;
    task.speed = '0 B/s';
    task.eta = 0;
    task.segments = { total: 0, done: 0, failed: 0 };
    task.error = null;
    task.errorCode = null;
    task.startedAt = null;
    task.completedAt = null;

    this._setStatus(task, TASK_STATUS.QUEUED);
    this.queue.push(id);
    queueMicrotask(() => this._schedule());

    return this._snapshot(task);
  }

  /**
   * 外部直接更新进度（也可由 runner 通过 ctx.onProgress 触发）
   */
  updateProgress(id, patch) {
    const task = this.tasks.get(id);
    if (!task) return;
    this._applyProgress(task, patch);
  }

  /**
   * 统计信息
   *
   * @returns {{ active: number, queued: number, completed: number, failed: number, canceled: number, total: number }}
   */
  getStats() {
    let active = 0;
    let queued = 0;
    let completed = 0;
    let failed = 0;
    let canceled = 0;
    for (const t of this.tasks.values()) {
      if (ACTIVE_STATUSES.has(t.status)) active++;
      else if (t.status === TASK_STATUS.QUEUED) queued++;
      else if (t.status === TASK_STATUS.COMPLETED) completed++;
      else if (t.status === TASK_STATUS.FAILED) failed++;
      else if (t.status === TASK_STATUS.CANCELED) canceled++;
    }
    return { active, queued, completed, failed, canceled, total: this.tasks.size };
  }

  // ---- 内部方法 ----

  /** 启动可调度的任务 */
  _schedule() {
    while (this.active.size < this.concurrency && this.queue.length > 0) {
      const id = this.queue.shift();
      const task = this.tasks.get(id);
      if (!task || task.status !== TASK_STATUS.QUEUED) continue;
      this._start(task);
    }
  }

  _start(task) {
    this.active.add(task.taskId);
    const controller = new AbortController();
    this.controllers.set(task.taskId, controller);

    task.startedAt = Date.now();
    this._setStatus(task, TASK_STATUS.DOWNLOADING);

    const ctx = {
      signal: controller.signal,
      onProgress: (patch) => this._applyProgress(task, patch),
      setStatus: (status) => this._setStatus(task, status),
    };

    Promise.resolve()
      .then(() => this.runner(this._snapshot(task), ctx))
      .then(
        () => {
          // 若已被取消，不覆盖终态
          if (task.status === TASK_STATUS.CANCELED) return;
          this._setStatus(task, TASK_STATUS.COMPLETED);
          task.percent = 100;
          task.completedAt = Date.now();
        },
        (err) => {
          if (task.status === TASK_STATUS.CANCELED) return;
          const normalized = publicError(err);
          task.error = normalized.message;
          task.errorCode = normalized.code;
          this._setStatus(task, TASK_STATUS.FAILED);
          task.completedAt = Date.now();
        }
      )
      .finally(() => {
        this.active.delete(task.taskId);
        this.controllers.delete(task.taskId);
        this._schedule();
      });
  }

  _applyProgress(task, patch) {
    if (!patch || typeof patch !== 'object') return;
    if (typeof patch.percent === 'number') task.percent = patch.percent;
    if (typeof patch.speed === 'string') task.speed = patch.speed;
    if (typeof patch.eta === 'number') task.eta = patch.eta;
    if (patch.segments && typeof patch.segments === 'object') {
      task.segments = { ...task.segments, ...patch.segments };
    }
    if (typeof patch.fileSize === 'number') task.fileSize = patch.fileSize;
    if (typeof patch.outputPath === 'string') task.outputPath = patch.outputPath;
    this.emit('task:progress', { taskId: task.taskId, task: this._snapshot(task) });
  }

  _setStatus(task, newStatus) {
    if (task.status === newStatus) return;
    const oldStatus = task.status;
    task.status = newStatus;
    this.emit('task:statusChange', {
      taskId: task.taskId,
      oldStatus,
      newStatus,
      task: this._snapshot(task),
    });
  }

  /** 返回任务的浅拷贝（headers / segments 也做一层拷贝） */
  _snapshot(task) {
    return {
      ...task,
      headers: { ...task.headers },
      segments: { ...task.segments },
    };
  }
}
