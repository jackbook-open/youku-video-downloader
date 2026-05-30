import { describe, it, expect, vi } from 'vitest';
import { TaskManager } from '../../src/task-manager.js';
import { TASK_STATUS } from '../../../shared/constants.js';

/**
 * 创建一个受控 runner，返回 { runner, resolvers }
 * resolvers 中每个 task.id 对应一个 { resolve, reject, signal, onProgress, setStatus }
 */
function createControlledRunner() {
  const resolvers = {};
  const runner = (task, ctx) => new Promise((resolve, reject) => {
    resolvers[task.taskId] = {
      resolve,
      reject,
      signal: ctx.signal,
      onProgress: ctx.onProgress,
      setStatus: ctx.setStatus,
      task,
    };
  });
  return { runner, resolvers };
}

/** 简易 sleep */
const tick = () => new Promise((r) => setImmediate(r));

describe('TaskManager - 任务创建', () => {
  it('应创建任务并返回唯一 ID', () => {
    const mgr = new TaskManager({ concurrency: 1, runner: () => new Promise(() => {}) });
    const t1 = mgr.createTask({ url: 'http://example.com/a.m3u8', type: 'hls' });
    const t2 = mgr.createTask({ url: 'http://example.com/b.m3u8', type: 'hls' });
    expect(t1.taskId).not.toBe(t2.taskId);
    expect(t1.status).toBe(TASK_STATUS.QUEUED);
  });

  it('应验证必填字段 url', () => {
    const mgr = new TaskManager({ concurrency: 1, runner: () => {} });
    expect(() => mgr.createTask({ type: 'hls' })).toThrow();
  });

  it('应拒绝无效 URL', () => {
    const mgr = new TaskManager({ concurrency: 1, runner: () => {} });
    expect(() => mgr.createTask({ url: 'not-a-url', type: 'hls' })).toThrow();
  });

  it('应拒绝非法 type', () => {
    const mgr = new TaskManager({ concurrency: 1, runner: () => {} });
    expect(() => mgr.createTask({ url: 'http://e.com/a', type: 'bogus' })).toThrow();
  });

  it('应生成合理的文件名', () => {
    const mgr = new TaskManager({ concurrency: 1, runner: () => new Promise(() => {}) });
    const t = mgr.createTask({
      url: 'http://example.com/a.m3u8',
      type: 'hls',
      title: '视频标题',
      quality: '1080p',
    });
    expect(t.filename).toContain('视频标题');
    expect(t.filename.endsWith('.mp4')).toBe(true);
  });

  it('应清理非法文件名字符', () => {
    const mgr = new TaskManager({ concurrency: 1, runner: () => new Promise(() => {}) });
    const t = mgr.createTask({
      url: 'http://example.com/a.m3u8',
      type: 'hls',
      title: 'bad/name:with*chars',
    });
    expect(t.filename).not.toMatch(/[<>:"/\\|?*]/);
  });
});

describe('TaskManager - 队列管理', () => {
  it('应按 FIFO 顺序执行任务', async () => {
    const { runner, resolvers } = createControlledRunner();
    const mgr = new TaskManager({ concurrency: 1, runner });

    const t1 = mgr.createTask({ url: 'http://e.com/1', type: 'hls' });
    const t2 = mgr.createTask({ url: 'http://e.com/2', type: 'hls' });
    const t3 = mgr.createTask({ url: 'http://e.com/3', type: 'hls' });

    await tick();
    // 仅 t1 应该开始执行
    expect(resolvers[t1.taskId]).toBeDefined();
    expect(resolvers[t2.taskId]).toBeUndefined();
    expect(resolvers[t3.taskId]).toBeUndefined();

    // 完成 t1，t2 应开始
    resolvers[t1.taskId].resolve();
    await tick();
    await tick();
    expect(resolvers[t2.taskId]).toBeDefined();
  });

  it('应限制并发任务数', async () => {
    const { runner, resolvers } = createControlledRunner();
    const mgr = new TaskManager({ concurrency: 2, runner });

    const ids = [];
    for (let i = 0; i < 4; i++) {
      ids.push(mgr.createTask({ url: `http://e.com/${i}`, type: 'hls' }).taskId);
    }
    await tick();
    await tick();

    // 前两个执行中，后两个排队
    const running = ids.filter((id) => resolvers[id]).length;
    expect(running).toBe(2);

    const stats = mgr.getStats();
    expect(stats.active).toBe(2);
    expect(stats.queued).toBe(2);
  });

  it('任务完成后应自动启动下一个', async () => {
    const { runner, resolvers } = createControlledRunner();
    const mgr = new TaskManager({ concurrency: 1, runner });

    const t1 = mgr.createTask({ url: 'http://e.com/1', type: 'hls' });
    const t2 = mgr.createTask({ url: 'http://e.com/2', type: 'hls' });
    await tick();

    resolvers[t1.taskId].resolve();
    await tick();
    await tick();

    expect(resolvers[t2.taskId]).toBeDefined();
    expect(mgr.getTask(t1.taskId).status).toBe(TASK_STATUS.COMPLETED);
  });

  it('应正确统计各状态任务数', async () => {
    const { runner, resolvers } = createControlledRunner();
    const mgr = new TaskManager({ concurrency: 1, runner });

    const t1 = mgr.createTask({ url: 'http://e.com/1', type: 'hls' });
    mgr.createTask({ url: 'http://e.com/2', type: 'hls' });
    mgr.createTask({ url: 'http://e.com/3', type: 'hls' });
    await tick();

    resolvers[t1.taskId].resolve();
    await tick();
    await tick();

    const stats = mgr.getStats();
    expect(stats.completed).toBe(1);
    expect(stats.active).toBe(1);
    expect(stats.queued).toBe(1);
  });
});

describe('TaskManager - 状态管理', () => {
  it('任务失败时应进入 failed 状态并记录错误', async () => {
    const { runner, resolvers } = createControlledRunner();
    const mgr = new TaskManager({ concurrency: 1, runner });

    const t = mgr.createTask({ url: 'http://e.com/1', type: 'hls' });
    await tick();

    resolvers[t.taskId].reject(new Error('boom'));
    await tick();
    await tick();

    const task = mgr.getTask(t.taskId);
    expect(task.status).toBe(TASK_STATUS.FAILED);
    expect(task.error).toContain('boom');
  });

  it('应记录状态变更时间戳', async () => {
    const { runner, resolvers } = createControlledRunner();
    const mgr = new TaskManager({ concurrency: 1, runner });
    const t = mgr.createTask({ url: 'http://e.com/1', type: 'hls' });
    expect(t.createdAt).toBeGreaterThan(0);
    await tick();

    const running = mgr.getTask(t.taskId);
    expect(running.startedAt).toBeGreaterThan(0);

    resolvers[t.taskId].resolve();
    await tick();
    await tick();

    const done = mgr.getTask(t.taskId);
    expect(done.completedAt).toBeGreaterThan(0);
  });

  it('应发射 task:statusChange 事件', async () => {
    const { runner, resolvers } = createControlledRunner();
    const mgr = new TaskManager({ concurrency: 1, runner });
    const events = [];
    mgr.on('task:statusChange', (e) => events.push(e));

    const t = mgr.createTask({ url: 'http://e.com/1', type: 'hls' });
    await tick();
    resolvers[t.taskId].resolve();
    await tick();
    await tick();

    const statuses = events.map((e) => e.newStatus);
    expect(statuses).toContain(TASK_STATUS.DOWNLOADING);
    expect(statuses).toContain(TASK_STATUS.COMPLETED);
  });
});

describe('TaskManager - 取消', () => {
  it('应能取消排队中的任务', () => {
    const mgr = new TaskManager({ concurrency: 1, runner: () => new Promise(() => {}) });
    mgr.createTask({ url: 'http://e.com/1', type: 'hls' });
    const t2 = mgr.createTask({ url: 'http://e.com/2', type: 'hls' });

    const result = mgr.cancelTask(t2.taskId);
    expect(result.newStatus).toBe(TASK_STATUS.CANCELED);
    expect(mgr.getTask(t2.taskId).status).toBe(TASK_STATUS.CANCELED);
  });

  it('应能取消下载中的任务并触发 abort', async () => {
    const { runner, resolvers } = createControlledRunner();
    const mgr = new TaskManager({ concurrency: 1, runner });
    const t = mgr.createTask({ url: 'http://e.com/1', type: 'hls' });
    await tick();

    const abortHandler = vi.fn();
    resolvers[t.taskId].signal.addEventListener('abort', abortHandler);

    mgr.cancelTask(t.taskId);
    // runner 负责在 abort 后 reject
    resolvers[t.taskId].reject(new Error('aborted'));
    await tick();
    await tick();

    expect(abortHandler).toHaveBeenCalled();
    expect(mgr.getTask(t.taskId).status).toBe(TASK_STATUS.CANCELED);
  });

  it('取消不存在的任务应抛出', () => {
    const mgr = new TaskManager({ concurrency: 1, runner: () => {} });
    expect(() => mgr.cancelTask('not_exist')).toThrow();
  });

  it('取消已完成的任务（非 force）应抛出', async () => {
    const { runner, resolvers } = createControlledRunner();
    const mgr = new TaskManager({ concurrency: 1, runner });
    const t = mgr.createTask({ url: 'http://e.com/1', type: 'hls' });
    await tick();
    resolvers[t.taskId].resolve();
    await tick();
    await tick();

    expect(() => mgr.cancelTask(t.taskId)).toThrow();
  });
});

describe('TaskManager - 重试', () => {
  it('应支持将失败任务重新排队', async () => {
    const { runner, resolvers } = createControlledRunner();
    const mgr = new TaskManager({ concurrency: 1, runner });
    const t = mgr.createTask({ url: 'http://e.com/1', type: 'hls' });
    await tick();
    resolvers[t.taskId].reject(new Error('x'));
    await tick();
    await tick();

    mgr.retryTask(t.taskId);
    const after = mgr.getTask(t.taskId);
    expect([TASK_STATUS.QUEUED, TASK_STATUS.DOWNLOADING]).toContain(after.status);
  });

  it('重试正在进行的任务应抛出', async () => {
    const { runner } = createControlledRunner();
    const mgr = new TaskManager({ concurrency: 1, runner });
    const t = mgr.createTask({ url: 'http://e.com/1', type: 'hls' });
    await tick();
    expect(() => mgr.retryTask(t.taskId)).toThrow();
  });
});

describe('TaskManager - 进度更新', () => {
  it('updateProgress 应更新任务进度字段', async () => {
    const { runner, resolvers } = createControlledRunner();
    const mgr = new TaskManager({ concurrency: 1, runner });
    const t = mgr.createTask({ url: 'http://e.com/1', type: 'hls' });
    await tick();

    resolvers[t.taskId].onProgress({
      percent: 50,
      speed: '1.0 MB/s',
      eta: 10,
      segments: { total: 10, done: 5, failed: 0 },
    });

    const task = mgr.getTask(t.taskId);
    expect(task.percent).toBe(50);
    expect(task.speed).toBe('1.0 MB/s');
    expect(task.segments.done).toBe(5);
  });

  it('runner 可通过 setStatus 迁移中间状态', async () => {
    const { runner, resolvers } = createControlledRunner();
    const mgr = new TaskManager({ concurrency: 1, runner });
    const t = mgr.createTask({ url: 'http://e.com/1', type: 'hls' });
    await tick();

    resolvers[t.taskId].setStatus(TASK_STATUS.MERGING);
    expect(mgr.getTask(t.taskId).status).toBe(TASK_STATUS.MERGING);

    resolvers[t.taskId].setStatus(TASK_STATUS.CONVERTING);
    expect(mgr.getTask(t.taskId).status).toBe(TASK_STATUS.CONVERTING);

    resolvers[t.taskId].resolve();
    await tick();
    await tick();
    expect(mgr.getTask(t.taskId).status).toBe(TASK_STATUS.COMPLETED);
  });
});

describe('TaskManager - 查询', () => {
  it('应支持按状态过滤任务', async () => {
    const { runner, resolvers } = createControlledRunner();
    const mgr = new TaskManager({ concurrency: 1, runner });

    const t1 = mgr.createTask({ url: 'http://e.com/1', type: 'hls' });
    mgr.createTask({ url: 'http://e.com/2', type: 'hls' });
    mgr.createTask({ url: 'http://e.com/3', type: 'hls' });
    await tick();

    resolvers[t1.taskId].resolve();
    await tick();
    await tick();

    const completed = mgr.getTasks({ status: 'completed' });
    expect(completed).toHaveLength(1);
    expect(completed[0].taskId).toBe(t1.taskId);

    const queued = mgr.getTasks({ status: 'queued' });
    expect(queued.length).toBeGreaterThanOrEqual(1);

    const all = mgr.getTasks();
    expect(all.length).toBe(3);
  });

  it('应支持 limit 截断', () => {
    const mgr = new TaskManager({ concurrency: 0, runner: () => new Promise(() => {}) });
    for (let i = 0; i < 10; i++) {
      mgr.createTask({ url: `http://e.com/${i}`, type: 'hls' });
    }
    const limited = mgr.getTasks({ limit: 3 });
    expect(limited).toHaveLength(3);
  });

  it('getTask 对不存在的 ID 返回 null', () => {
    const mgr = new TaskManager({ concurrency: 1, runner: () => {} });
    expect(mgr.getTask('no_such')).toBeNull();
  });
});
