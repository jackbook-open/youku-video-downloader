/**
 * 应用装配。
 *
 * 将 config / task-manager / router / server 组装成可启动的下载器服务。
 * CLI 入口与集成测试都通过 createApp 启动。
 */

import { Config, DEFAULT_CONFIG_PATH } from './config.js';
import { TaskManager } from './task-manager.js';
import { createRouter } from './router.js';
import { createServer } from './server.js';
import { DirectEngine } from './direct-engine.js';
import { HLSEngine } from './hls-engine.js';
import { FFmpeg } from './ffmpeg.js';
import { Logger } from './logger.js';
import { SERVER_HOST, SERVER_PORT, VERSION } from '../../shared/constants.js';

/**
 * 创建默认下载 runner。
 *
 * runner 是 TaskManager 与具体下载引擎之间的适配层：
 * - hls 任务交给 HLSEngine，负责 m3u8 -> segments -> decrypt -> merge -> mp4/ts
 * - direct 任务交给 DirectEngine，负责普通 HTTP 文件流式下载
 */
function createDefaultRunner(config, ffmpegState) {
  return async (task, ctx) => {
    const taskWithDefaults = {
      ...task,
      outputDir: task.outputDir || config.get('outputDir'),
    };

    if (task.type === 'hls') {
      if (ffmpegState.info.checking && ffmpegState.ready) {
        await ffmpegState.ready.catch(() => {});
      }
      const engine = new HLSEngine({
        config,
        ffmpegInfo: ffmpegState.info,
      });
      await engine.execute(taskWithDefaults, ctx.onProgress, ctx.signal, ctx.setStatus);
      return;
    }

    if (task.type === 'direct') {
      const engine = new DirectEngine();
      await engine.execute(taskWithDefaults, ctx.onProgress, ctx.signal);
      return;
    }

    throw new Error(`Unsupported task type: ${task.type}`);
  };
}

/**
 * 创建应用实例。
 *
 * @param {{
 *   port?: number,
 *   host?: string,
 *   configPath?: string,
 *   runner?: Function,
 * }} [options]
 */
export function createApp(options = {}) {
  const startedAt = Date.now();

  const config = new Config({ configPath: options.configPath || DEFAULT_CONFIG_PATH });
  config.load();
  const logger = options.logger || new Logger({
    level: config.get('logLevel'),
    toFile: config.get('logToFile'),
    logDir: config.get('logDir'),
  });

  const ffmpegState = {
    info: {
      available: false,
      version: null,
      path: config.get('ffmpegPath'),
      checking: true,
    },
    ready: null,
  };

  const refreshFfmpegInfo = async () => {
    ffmpegState.info = {
      ...(await FFmpeg.detect(config.get('ffmpegPath'))),
      checking: false,
    };
    return ffmpegState.info;
  };

  const markFfmpegDetectionFailed = (err) => {
    ffmpegState.info = {
      available: false,
      version: null,
      path: config.get('ffmpegPath'),
      error: err?.message || String(err),
      checking: false,
    };
  };

  ffmpegState.ready = refreshFfmpegInfo().catch(markFfmpegDetectionFailed);

  const runner = options.runner || createDefaultRunner(config, ffmpegState);
  const taskManager = new TaskManager({
    concurrency: config.get('concurrency'),
    runner,
  });

  taskManager.on('task:created', (task) => logger.info('task created', {
    taskId: task.taskId,
    type: task.type,
    filename: task.filename,
  }));
  taskManager.on('task:statusChange', ({ taskId, oldStatus, newStatus, task }) => {
    const level = newStatus === 'failed' ? 'error' : 'info';
    logger[level]('task status changed', {
      taskId,
      oldStatus,
      newStatus,
      errorCode: task.errorCode || undefined,
      error: task.error || undefined,
    });
  });

  const originalUpdate = config.update.bind(config);
  config.update = (patch) => {
    originalUpdate(patch);
    if (typeof patch.concurrency === 'number') {
      taskManager.concurrency = patch.concurrency;
    }
    if (typeof patch.ffmpegPath === 'string') {
      ffmpegState.info = {
        available: false,
        version: null,
        path: patch.ffmpegPath,
        checking: true,
      };
      ffmpegState.ready = refreshFfmpegInfo().catch(markFfmpegDetectionFailed);
    }
  };

  const getStatusInfo = () => ({
    version: VERSION,
    uptime: Math.floor((Date.now() - startedAt) / 1000),
    ffmpeg: { ...ffmpegState.info },
    tasks: taskManager.getStats(),
    config: config.get(),
  });

  const router = createRouter({
    taskManager,
    config,
    getStatusInfo,
    openPath: options.openPath,
  });

  const server = createServer({
    router,
    host: options.host || SERVER_HOST,
    port: typeof options.port === 'number' ? options.port : SERVER_PORT,
  });

  return {
    start: () => server.start(),
    stop: () => server.stop(),
    address: () => server.address(),
    getStatusInfo,
    _config: config,
    _taskManager: taskManager,
    _router: router,
    _server: server,
    _refreshFfmpegInfo: refreshFfmpegInfo,
    _logger: logger,
  };
}
