/**
 * 优酷视频下载器 - CLI 启动入口
 *
 * 启动本地 HTTP 服务，接收来自 Chrome 扩展的下载任务。
 * 服务仅绑定 127.0.0.1:9210，不暴露到网络。
 *
 * 用法：
 *   node src/index.js              # 默认端口 9210
 *   node src/index.js --port 9300  # 自定义端口
 *   node src/index.js --verbose    # 详细日志
 */

import { createApp } from './app.js';
import { SERVER_PORT, VERSION } from '../../shared/constants.js';

function parseArgs(argv) {
  const args = { port: SERVER_PORT, verbose: false };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--port' || arg === '-p') {
      const n = parseInt(argv[++i], 10);
      if (Number.isFinite(n) && n > 0) args.port = n;
    } else if (arg === '--verbose' || arg === '-v') {
      args.verbose = true;
    } else if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else if (arg === '--version') {
      console.log(VERSION);
      process.exit(0);
    }
  }
  return args;
}

function printHelp() {
  console.log(`优酷视频下载器 v${VERSION}

用法：
  youku-downloader [选项]

选项：
  --port, -p <port>   指定监听端口（默认 ${SERVER_PORT}）
  --verbose, -v       输出详细日志
  --version           显示版本号
  --help, -h          显示帮助`);
}

async function main() {
  const args = parseArgs(process.argv);

  const app = createApp({ port: args.port });

  if (args.verbose) {
    app._taskManager.on('task:statusChange', (e) => {
      console.log(`[task] ${e.taskId}: ${e.oldStatus} → ${e.newStatus}`);
    });
  }

  try {
    await app.start();
  } catch (err) {
    console.error(`启动失败: ${err.message}`);
    process.exit(1);
  }

  const addr = app.address();
  console.log(`优酷视频下载器 v${VERSION} 已启动`);
  console.log(`监听地址: http://${addr.address}:${addr.port}`);
  console.log(`输出目录: ${app._config.get('outputDir')}`);
  console.log('按 Ctrl+C 退出');

  // 优雅关闭
  const shutdown = async (signal) => {
    console.log(`\n收到 ${signal}，正在关闭...`);
    try {
      await app.stop();
    } catch {
      // 忽略关闭错误
    }
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
