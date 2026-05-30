# 自动化验证方案

## 概述

本文档定义了开发过程中的自动化验证机制，确保每次代码变更都经过充分验证。

---

## 本地开发验证

### 快速验证（每次保存后自动运行）

```bash
# 在 downloader/ 目录下
npm run test:watch
```

Vitest 监听模式会在文件变更时自动运行相关测试。

### 提交前验证

```bash
# 在 downloader/ 目录下
npm run verify
```

`verify` 脚本执行以下步骤：

```json
{
  "scripts": {
    "verify": "npm run lint && npm run test:unit && npm run test:integration && npm run build"
  }
}
```

### 完整验证（含 E2E）

```bash
npm run verify:full
```

```json
{
  "scripts": {
    "verify:full": "npm run lint && npm test && npm run build"
  }
}
```

---

## Git Hooks（husky + lint-staged）

### pre-commit

```bash
# 仅对暂存文件运行 lint
npx lint-staged
```

### lint-staged 配置

```json
{
  "*.js": ["eslint --fix"]
}
```

### pre-push

```bash
# 推送前运行完整测试
npm run verify
```

---

## CI/CD 验证

### 触发条件

- 每次 push
- 每次 PR

### 验证矩阵

| 维度 | 值 |
|------|-----|
| OS | ubuntu-latest, windows-latest |
| Node.js | 18, 20 |
| ffmpeg | 最新稳定版 |

### CI 步骤

1. 安装依赖
2. 运行 lint
3. 运行单元测试
4. 运行集成测试
5. 运行 E2E 测试（需要 ffmpeg）
6. 生成覆盖率报告
7. 构建可执行文件
8. 上传构建产物

---

## 测试命令速查

```bash
# === 在 downloader/ 目录下 ===

# 运行所有测试
npm test

# 仅单元测试（最快，日常开发用）
npm run test:unit

# 仅集成测试
npm run test:integration

# 仅 E2E 测试（需要 ffmpeg）
npm run test:e2e

# 带覆盖率
npm run test:coverage

# 监听模式
npm run test:watch

# 运行特定文件
npx vitest run tests/unit/m3u8-parser.test.js

# 运行匹配模式的测试
npx vitest run -t "应正确解析"

# 完整验证
npm run verify

# 完整验证（含 E2E）
npm run verify:full
```

---

## Vitest 配置

```javascript
// downloader/vitest.config.js
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // 测试文件模式
    include: ['tests/**/*.test.js'],

    // 按目录分组
    projects: [
      {
        name: 'unit',
        include: ['tests/unit/**/*.test.js'],
        environment: 'node'
      },
      {
        name: 'integration',
        include: ['tests/integration/**/*.test.js'],
        environment: 'node',
        testTimeout: 30000
      },
      {
        name: 'e2e',
        include: ['tests/e2e/**/*.test.js'],
        environment: 'node',
        testTimeout: 120000
      }
    ],

    // 覆盖率配置
    coverage: {
      provider: 'v8',
      include: ['src/**/*.js'],
      exclude: ['src/index.js'],
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 75,
        statements: 80
      }
    }
  }
});
```

---

## 验证检查清单

### 每个模块完成时

- [ ] 单元测试全部通过
- [ ] 覆盖率达到目标
- [ ] 无 lint 错误
- [ ] JSDoc 注释完整

### 每个阶段完成时

- [ ] 该阶段所有模块测试通过
- [ ] 集成测试通过（如果有）
- [ ] `npm run verify` 通过
- [ ] 手动冒烟测试通过

### 最终交付前

- [ ] 全部测试通过（unit + integration + e2e）
- [ ] 覆盖率达标
- [ ] Windows + macOS 双平台验证
- [ ] 构建产物能独立运行
- [ ] 扩展能正常与下载器通信

---

## Mock 服务器

### 用途

集成测试和 E2E 测试需要一个模拟 HLS 服务器。

### 实现

```javascript
// tests/helpers/mock-hls-server.js
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const FIXTURES_DIR = join(import.meta.dirname, '../fixtures');

export function createMockHLSServer(options = {}) {
  const {
    latency = 0,        // 模拟网络延迟 (ms)
    failRate = 0,       // 模拟失败率 (0-1)
    requireAuth = false // 是否要求鉴权头
  } = options;

  const server = createServer(async (req, res) => {
    // 模拟延迟
    if (latency > 0) {
      await new Promise(r => setTimeout(r, latency));
    }

    // 模拟随机失败
    if (Math.random() < failRate) {
      res.writeHead(503);
      res.end('Service Unavailable');
      return;
    }

    // 鉴权检查
    if (requireAuth && !req.headers.cookie) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    // 路由
    const url = new URL(req.url, 'http://localhost');

    if (url.pathname.endsWith('.m3u8')) {
      const filename = url.pathname.split('/').pop();
      const content = readFileSync(join(FIXTURES_DIR, filename), 'utf-8');
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.end(content);
    } else if (url.pathname.endsWith('.ts')) {
      const segment = readFileSync(join(FIXTURES_DIR, 'sample-segment.ts'));
      res.setHeader('Content-Type', 'video/mp2t');
      res.end(segment);
    } else if (url.pathname.endsWith('key.bin')) {
      const key = readFileSync(join(FIXTURES_DIR, 'sample-key.bin'));
      res.setHeader('Content-Type', 'application/octet-stream');
      res.end(key);
    } else {
      res.writeHead(404);
      res.end('Not Found');
    }
  });

  return {
    start: (port = 0) => new Promise((resolve) => {
      server.listen(port, '127.0.0.1', () => {
        const { port: actualPort } = server.address();
        resolve({ port: actualPort, close: () => server.close() });
      });
    })
  };
}
```

### 使用示例

```javascript
import { describe, it, beforeAll, afterAll } from 'vitest';
import { createMockHLSServer } from '../helpers/mock-hls-server.js';

describe('HLS Engine', () => {
  let mockServer;
  let baseUrl;

  beforeAll(async () => {
    mockServer = await createMockHLSServer().start();
    baseUrl = `http://127.0.0.1:${mockServer.port}`;
  });

  afterAll(() => mockServer.close());

  it('应完成未加密 HLS 下载', async () => {
    const engine = new HLSEngine({ config });
    const result = await engine.execute({
      url: `${baseUrl}/media.m3u8`,
      outputPath: tmpDir
    });
    expect(result.success).toBe(true);
    expect(result.outputFile).toMatch(/\.mp4$/);
  });
});
```

---

## 产出验证

### MP4 文件验证

使用 ffprobe 验证产出文件：

```javascript
// tests/helpers/verify-mp4.js
import { execSync } from 'node:child_process';

export function verifyMp4(filePath) {
  const output = execSync(
    `ffprobe -v quiet -print_format json -show_format -show_streams "${filePath}"`,
    { encoding: 'utf-8' }
  );
  const info = JSON.parse(output);

  return {
    valid: info.format?.format_name?.includes('mp4'),
    duration: parseFloat(info.format?.duration || 0),
    streams: info.streams?.length || 0,
    hasVideo: info.streams?.some(s => s.codec_type === 'video'),
    hasAudio: info.streams?.some(s => s.codec_type === 'audio')
  };
}
```

### 使用

```javascript
it('产出的 MP4 应可播放', async () => {
  const result = await engine.execute(task);
  const info = verifyMp4(result.outputFile);

  expect(info.valid).toBe(true);
  expect(info.duration).toBeGreaterThan(0);
  expect(info.hasVideo).toBe(true);
});
```
