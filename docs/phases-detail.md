# 各阶段详细任务拆分

## 阶段 0：项目初始化（1 天）

### 目标
建立 monorepo 结构、配置测试框架、CI 流水线。

### 任务清单

#### 0.1 根目录初始化
- [ ] 创建根 `package.json`（workspaces 配置）
- [ ] 创建 `.gitignore`
- [ ] 创建 `.editorconfig`
- [ ] 创建 `LICENSE`

#### 0.2 downloader 子项目初始化
- [ ] 创建 `downloader/package.json`
- [ ] 安装依赖：`vitest`
- [ ] 创建 `downloader/vitest.config.js`
- [ ] 创建目录结构：`src/`, `tests/unit/`, `tests/integration/`, `tests/e2e/`, `tests/fixtures/`
- [ ] 配置 npm scripts：`test`, `test:unit`, `test:integration`, `test:e2e`, `test:coverage`, `test:watch`, `verify`
- [ ] 创建 `src/index.js` 占位入口

#### 0.3 extension 子目录
- [ ] 将现有扩展代码移入 `extension/` 目录
- [ ] 验证扩展仍可正常加载

#### 0.4 shared 模块
- [ ] 创建 `shared/` 目录
- [ ] 从 `background.js` 提取 `parseM3u8Content` 和 `parseAttributeList` 到 `shared/m3u8-parser.js`
- [ ] 创建 `shared/constants.js`（端口号、版本号等）

#### 0.5 测试 fixtures
- [ ] 创建 `tests/fixtures/master.m3u8`
- [ ] 创建 `tests/fixtures/media.m3u8`
- [ ] 创建 `tests/fixtures/encrypted.m3u8`
- [ ] 创建 `tests/fixtures/sample-key.bin`（16 字节测试密钥）
- [ ] 创建 `tests/fixtures/sample-segment.ts`（小型测试 TS 片段）

#### 0.6 CI 配置
- [ ] 创建 `.github/workflows/test.yml`

### 验收标准
- `npm test` 在 downloader 目录下能运行（即使 0 个测试）
- 扩展在 `extension/` 目录下能正常加载到 Chrome
- CI 流水线能触发并通过

---

## 阶段 1：HTTP 服务 + 任务队列（3 天）

### 目标
下载器能启动 HTTP 服务，接收任务请求，管理任务队列，返回状态。

### 任务清单

#### 1.1 config.js（0.5 天）

**先写测试：**
```
tests/unit/config.test.js
- 应返回默认配置
- 应从文件加载配置
- 应支持运行时更新配置
- 应验证配置值合法性
- 应在配置文件不存在时使用默认值
```

**实现：**
- [ ] 定义默认配置结构
- [ ] 实现配置文件读写（JSON 文件，存储在用户目录）
- [ ] 实现运行时配置更新
- [ ] 实现配置验证

#### 1.2 utils.js（0.5 天）

**先写测试：**
```
tests/unit/utils.test.js
- sanitizeFilename 应替换非法字符
- sanitizeFilename 应截断过长文件名
- sanitizeFilename 应处理空输入
- generateTaskId 应生成唯一 ID
- isValidUrl 应正确验证 URL
- isPathSafe 应检测目录穿越
```

**实现：**
- [ ] `sanitizeFilename(name)` — 文件名清理
- [ ] `generateTaskId()` — 任务 ID 生成
- [ ] `isValidUrl(url)` — URL 验证
- [ ] `isPathSafe(path, baseDir)` — 路径安全检查
- [ ] `formatSpeed(bytesPerSecond)` — 速度格式化
- [ ] `formatEta(seconds)` — 剩余时间格式化

#### 1.3 task-manager.js（1 天）

**先写测试：**
```
tests/unit/task-manager.test.js
（见 test-strategy.md 中的完整规格）
```

**实现：**
- [ ] Task 类：状态机、属性、序列化
- [ ] TaskManager 类：
  - `createTask(params)` — 创建任务
  - `getTask(id)` — 获取任务
  - `getTasks(filter)` — 查询任务列表
  - `cancelTask(id)` — 取消任务
  - `retryTask(id)` — 重试任务
  - `updateProgress(id, progress)` — 更新进度
  - `getStats()` — 统计信息
- [ ] 队列调度逻辑：FIFO + 并发限制
- [ ] 事件发射：状态变更通知

#### 1.4 router.js（0.5 天）

**先写测试：**
```
tests/unit/router.test.js
（见 test-strategy.md 中的完整规格）
```

**实现：**
- [ ] 路由注册与匹配
- [ ] 请求体解析
- [ ] 响应封装
- [ ] 错误处理中间件
- [ ] CORS 处理

#### 1.5 server.js（0.5 天）

**先写测试：**
```
tests/unit/server.test.js
（见 test-strategy.md 中的完整规格）
```

**实现：**
- [ ] HTTP server 创建（绑定 127.0.0.1:9210）
- [ ] 请求分发到 router
- [ ] 优雅关闭
- [ ] 端口冲突检测

### 验收标准
- 所有单元测试通过
- 能启动服务并通过 curl 测试：
  ```bash
  curl http://127.0.0.1:9210/status
  curl -X POST http://127.0.0.1:9210/tasks -d '{"url":"http://test.m3u8","type":"hls"}'
  curl http://127.0.0.1:9210/tasks
  ```
- 任务能正确排队和状态流转

---

## 阶段 2：m3u8 解析 + 分片下载（3 天）

### 目标
实现 m3u8 解析（从现有代码提取优化）和并发分片下载器。

### 任务清单

#### 2.1 m3u8-parser.js（1 天）

**先写测试：**
```
tests/unit/m3u8-parser.test.js
（见 test-strategy.md 中的完整规格）
```

**实现：**
- [ ] 从 `background.js` 提取 `parseM3u8Content`
- [ ] 改造为 ESM 模块
- [ ] 增强错误处理（返回解析错误而非静默忽略）
- [ ] 增加 `#EXT-X-ENDLIST` 检测
- [ ] 增加 `#EXT-X-DISCONTINUITY` 处理
- [ ] 增加 `#EXT-X-MAP` (初始化段) 支持
- [ ] 导出类型定义（JSDoc）

**接口定义：**
```javascript
/**
 * @typedef {Object} M3u8ParseResult
 * @property {number} totalDuration
 * @property {number} segmentCount
 * @property {boolean} isMasterPlaylist
 * @property {boolean} isLive - 是否为直播流（无 ENDLIST）
 * @property {SubPlaylist[]} subPlaylists
 * @property {Segment[]} segments
 * @property {number} mediaSequence
 * @property {EncryptionInfo} encryption
 * @property {InitSegment|null} initSegment
 */

export function parseM3u8Content(content, baseUrl) → M3u8ParseResult
export function parseAttributeList(value) → Object
export function resolveUrl(relative, base) → string
```

#### 2.2 segment-downloader.js（2 天）

**先写测试：**
```
tests/unit/segment-downloader.test.js
（见 test-strategy.md 中的完整规格）
```

**实现：**
- [ ] `SegmentDownloader` 类：
  - 构造参数：`{ concurrency, retryCount, retryDelay, timeout, headers, outputDir }`
  - `download(segments, onProgress, signal)` — 下载所有分片
  - `downloadOne(segment, outputPath, signal)` — 下载单个分片
- [ ] 并发控制：信号量模式
- [ ] 重试逻辑：指数退避，区分可重试/不可重试错误
- [ ] 进度报告：`{ done, total, speed, eta, currentSegment }`
- [ ] 取消支持：AbortController 传播
- [ ] 临时文件管理：每个分片写入 `{taskDir}/seg_{index}.ts`
- [ ] 速度计算：滑动窗口平均

**关键设计：**
```javascript
class SegmentDownloader {
  constructor(options) {
    this.concurrency = options.concurrency || 5;
    this.retryCount = options.retryCount || 3;
    this.timeout = options.timeout || 30000;
  }

  async download(segments, onProgress, signal) {
    // 信号量并发控制
    // 每个分片下载完成后写入临时文件
    // 返回 { success: boolean, files: string[], failed: number[] }
  }
}
```

### 验收标准
- m3u8 解析测试全部通过，覆盖率 >= 95%
- 分片下载器能从 mock server 并发下载分片
- 并发数正确限制
- 重试逻辑正确
- 取消后资源正确清理

---

## 阶段 3：AES-128 解密（2 天） ✅ 已完成

### 目标
实现 HLS AES-128-CBC 解密，支持密钥获取和缓存。

### 任务清单

#### 3.1 crypto.js（2 天）

**先写测试：**
```
tests/unit/crypto.test.js — 45 个用例通过
（见 test-strategy.md 中的完整规格）
```

**实现：**
- [x] `AES128Decryptor` 类：
  - `constructor({ headers, retryCount, retryDelay, timeout })`
  - `decrypt(data, keyInfo, sequence, { signal })` — 解密单个分片
  - `fetchKey(uri, signal)` — 获取密钥（带缓存 + 并发去重 + 重试）
  - `resolveIV(keyInfo, sequence)` — 解析 IV
  - `clearKeyCache()` — 清除缓存
  - `setKey(uri, key)` — 预注入密钥（绕过 HTTP）
- [x] 密钥缓存：`Map<uri, Buffer>` + `Map<uri, Promise>` 并发去重
- [x] IV 解析：
  - 显式 IV：`0x` / `0X` 前缀或纯 32 位十六进制 → 16 字节
  - 隐式 IV：sequence number → 16 字节大端（低 64 位）
- [x] 使用 `node:crypto` 的 `createDecipheriv('aes-128-cbc', key, iv)`（含 PKCS7 自动去填充）
- [x] 重试策略：与 segment-downloader 一致的指数退避 + 非重试状态码集合（400/401/403/404/410/451）
- [x] 超时 + AbortSignal 透传取消
- [~] 流式解密支持（用于大分片）— 暂未需要，当前一次性 Buffer 解密；后续如遇超大分片再引入 `pipeline`

**接口定义：**
```javascript
class AES128Decryptor {
  /**
   * @param {Buffer} data - 加密的分片数据
   * @param {{ method: string, uri: string, iv: string|null }} keyInfo
   * @param {number} sequence - 分片序号
   * @returns {Promise<Buffer>} 解密后的数据
   */
  async decrypt(data, keyInfo, sequence) {}
}
```

**测试数据生成：**
- [x] 编写辅助脚本生成加密测试分片：
  ```
  scripts/generate-encrypted-fixture.js
  产出：
    tests/fixtures/encrypted-segment-seq0.bin   (隐式 IV, sequence=0)
    tests/fixtures/encrypted-segment-seq1.bin   (隐式 IV, sequence=1)
    tests/fixtures/encrypted-segment-iv.bin     (显式 IV)
    tests/fixtures/encrypted-meta.json          (元信息)
  ```

### 验收标准
- [x] 能正确解密用已知密钥加密的数据（显式/隐式 IV + 自加密回环共 3 组回归用例）
- [x] 密钥缓存生效（同 URI 只请求一次；并发请求去重）
- [x] 显式和隐式 IV 都能正确处理
- [x] 错误情况有明确报错（密钥长度 / 不支持的方法 / 缺 URI / 密文对齐 / 超时 / 损坏 / 鉴权失败）
- [x] 单元测试 45/45 通过，覆盖率 96.64% 行 / 91.26% 分支（规格要求 ≥95%）
- [x] 集成测试 `hls-decrypt.test.js` 打通 m3u8→下载→解密 全链路，并验证密钥只下载一次 + 503 自动重试

---

## 阶段 4：TS 合并 + ffmpeg 转封装（2 天）

### 目标
实现 TS 分片合并和 ffmpeg 转封装为 MP4。

### 任务清单

#### 4.1 merger.js（0.5 天）

**先写测试：**
```
tests/unit/merger.test.js — 19 个用例通过
（见 test-strategy.md 中的完整规格）
```

**实现：**
- [x] `mergeSegments(segmentFiles, outputPath, options)` — 流式合并
- [x] 使用 `fs.promises.FileHandle#write` + `createReadStream` async iteration 流式拼接
  - 为什么不是 `pipeline + createWriteStream`：分片数多时 `pipeline(..., { end:false })` 会为每段在同一 writable 上挂 `close/error` 监听器，触发 `MaxListenersExceededWarning`；destroy 后仍有 FS 回调会以 `ERR_STREAM_DESTROYED` 泄漏到 `uncaughtException`。FileHandle 上每次 `await write` 的错误都能被本地 `try/catch` 精确捕获，语义更干净。
- [x] 合并完成后可选清理源文件（`cleanup: true`）
- [x] 验证输出文件大小 > 0（返回 `{ outputPath, size, count }`）
- [x] 失败时清理半成品输出（避免被上层误判为成功）
- [x] AbortSignal 取消 + 进度回调（`onProgress({ index, total, bytes })`）

#### 4.2 ffmpeg.js（1.5 天）

**先写测试：**
```
tests/unit/ffmpeg.test.js — 21 个用例通过（mock 子进程）
tests/integration/ffmpeg-pipeline.test.js — 6 个用例通过（真实 ffmpeg + ffprobe）
（见 test-strategy.md 中的完整规格）
```

**实现：**
- [x] `FFmpeg` 类：
  - [x] `static async detect(customPath)` — 检测 ffmpeg 与版本号（支持 `version X.Y.Z-suffix` 形式）
  - [x] `async convertToMp4(inputPath, outputPath, options)` — 转封装（`-c copy` + `+faststart`）
  - [x] `async concatAndConvert(segmentFiles, outputPath, options)` — concat demuxer + 转封装
  - [x] `kill(signal)` — 终止进程
- [x] 进度解析：从 stderr 提取 `time=HH:MM:SS.ms`，结合 `totalDuration` 计算 `percent`
- [x] 参数构建：
  ```
  ffmpeg -y -f concat -safe 0 -i filelist.txt -c copy -movflags +faststart output.mp4
  ```
- [x] 子进程管理：`spawn` + `error/close` 事件监听 + `windowsHide: true`
- [x] 超时处理：默认 10 分钟，超时 SIGKILL
- [x] 错误收集：缓存 stderr 最后 20 行，错误 `err.stderr` 可用于上层上报
- [x] concat 文件列表中单引号使用 `'\''` 转义，保证路径含 `'` 时仍合法
- [x] 临时 concat 列表文件无论成功/失败都在 `finally` 中清理
- [x] AbortSignal 取消（预取消直接拒绝不启动子进程）

**关键设计：**
```javascript
class FFmpeg {
  constructor(ffmpegPath = 'ffmpeg') {
    this.path = ffmpegPath;
    this.process = null;
  }

  async concatAndConvert(segmentFiles, outputPath, { onProgress, signal, totalDuration }) {
    // 1. 生成 concat 文件列表
    // 2. spawn ffmpeg
    // 3. 解析 stderr 进度
    // 4. 等待完成或超时
    // 5. 清理 concat 文件
  }
}
```

### 验收标准
- [x] TS 合并能正确拼接多个文件（字节级相等、大文件流式、异常清理）
- [x] ffmpeg 检测能正确返回版本或不可用状态（ENOENT / 非零退出均覆盖）
- [x] 转封装能产出有效 MP4（ffprobe 验证 format 为 mp4/mov、duration 符合预期）
- [x] 进度回调正确触发（`currentTime` 与 `percent` 均经断言）
- [x] 取消能终止 ffmpeg 进程（AbortSignal 与显式 `kill()` 双路径）
- [x] 单元 40 用例（merger 19 + ffmpeg 21）+ 集成 6 用例通过
- [x] 覆盖率：merger 98.49% 行 / 91.66% 分支，ffmpeg 96.92% 行 / 88.05% 分支（均超 test-strategy 指标）
- [x] 全量 `npm run verify` 通过：10 unit suites 216 + 4 integration suites 22 = 238 用例全绿

---

## 阶段 5：HLS 引擎集成（2 天）

### 目标
将 m3u8 解析、分片下载、解密、合并、转封装串联为完整流程。

### 任务清单

#### 5.1 hls-engine.js（2 天）

**先写测试：**
```
tests/integration/hls-engine.test.js
（见 test-strategy.md 中的完整规格）
```

**实现：**
- [ ] `HLSEngine` 类：
  - `constructor({ config, ffmpeg })`
  - `async execute(task, onProgress, signal)` — 执行完整下载
- [ ] 流程编排：
  ```
  1. 拉取 m3u8
  2. 解析（判断 master/media）
  3. 如果 master → 选择目标清晰度子流 → 重新拉取
  4. 获取 segment 列表
  5. 创建临时目录
  6. 并发下载 segments（进度：0-70%）
  7. 如果加密 → 逐片解密
  8. 合并 TS（进度：70-80%）
  9. ffmpeg 转封装（进度：80-95%）
  10. 移动到最终输出路径（进度：95-100%）
  11. 清理临时目录
  ```
- [ ] 错误恢复：
  - 分片下载失败 → 重试
  - ffmpeg 失败 → 降级输出 TS
  - 磁盘空间不足 → 提前检测并报错
- [ ] 取消处理：
  - 传播 AbortSignal 到所有子操作
  - 清理已下载的临时文件

#### 5.2 集成到 task-manager

- [ ] TaskManager 在任务出队时调用 HLSEngine
- [ ] 进度回调更新 task 状态
- [ ] 完成/失败/取消正确反映到 task

#### 5.3 直链下载支持

- [ ] 实现 `DirectEngine`：简单 HTTP 下载 + 进度
- [ ] TaskManager 根据 `task.type` 选择引擎

### 验收标准
- 集成测试：从 mock HLS server 完成完整下载
- 加密流能正确解密并产出 MP4
- 进度回调覆盖全流程
- 取消后临时文件被清理
- ffmpeg 不可用时降级输出 TS

---

## 阶段 6：扩展改造（3 天）

### 目标
精简扩展，让它专注于资源发现和任务提交。

### 任务清单

#### 6.1 扩展通信层（0.5 天）

- [ ] 在 `background.js` 中新增 `downloader-client.js` 逻辑：
  - `isDownloaderAvailable()` — 探测下载器
  - `submitTask(params)` — 提交任务
  - `getTasks()` — 查询任务列表
  - `getTaskProgress(id)` — 查询单个任务
  - `cancelTask(id)` — 取消任务
- [ ] 定时探测下载器状态（每 5 秒）
- [ ] 状态缓存到 `chrome.storage.session`

#### 6.2 background.js 改造（1 天）

- [ ] 保留：webRequest 拦截、资源存储、m3u8 解析、资源分组
- [ ] 移除：`createMp4Plan`、`resolveDownloadPlan`（下载逻辑移到下载器）
- [ ] 新增消息类型：
  - `getDownloaderStatus` — 返回下载器连接状态
  - `submitDownload` — 提交下载任务到下载器
  - `getDownloadTasks` — 查询下载任务列表
  - `cancelDownload` — 取消下载任务
- [ ] 更新 `analyzeAndGroup`：根据下载器是否可用调整资源状态
  - 下载器可用 → HLS 资源也标记为 `downloadable`
  - 下载器不可用 → 保持原有逻辑

#### 6.3 popup.js 改造（1 天）

- [ ] 移除：`runDirectDownload`、`fetchArrayBufferWithRetry`、`saveBlob`
- [ ] 新增：下载器状态指示器（顶部）
- [ ] 新增：任务列表面板（底部）
- [ ] 改造下载按钮：点击后通过 background 提交到下载器
- [ ] 实现任务进度轮询（每 2 秒）
- [ ] 下载器未运行时显示引导提示

#### 6.4 popup.html + styles.css 更新（0.5 天）

- [ ] 添加下载器状态区域
- [ ] 添加任务列表区域
- [ ] 添加安装引导弹窗
- [ ] 更新样式

#### 6.5 manifest.json 更新

- [ ] 添加 `host_permissions`: `http://127.0.0.1:9210/*`
- [ ] 移除 `downloads` 权限（不再需要扩展自己下载）

#### 6.6 Playwright 扩展测试（0.5 天）⚡ 本阶段首次引入浏览器测试

> **提醒**：阶段 0-5 只涉及 Node 模块，用 Vitest 即可。从本阶段开始，扩展改造后需要验证「真实 Chrome 中加载扩展 + 与下载器 HTTP 通信」，这是 Vitest 覆盖不到的场景，必须用 Playwright。

**安装依赖：**
```bash
cd downloader
npm install -D @playwright/test
npx playwright install chromium
```

**配置 `playwright.config.js`（放在 downloader/）：**
```javascript
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/extension',
  timeout: 30_000,
  fullyParallel: false, // 扩展测试共享 userDataDir，串行更稳
  workers: 1,
  reporter: 'list',
});
```

**在 `package.json` 新增：**
```json
{
  "scripts": {
    "test:extension": "playwright test"
  }
}
```

**测试用例 `tests/extension/`：**
- [ ] `load.spec.js` — 扩展能加载到 Chrome，manifest 正确
  - 使用 `chromium.launchPersistentContext` + `--load-extension`
  - 验证 service worker 启动、manifest_version=3
  - 验证 popup.html 可访问
- [ ] `downloader-status.spec.js` — 下载器状态检测
  - 下载器未启动：popup 显示"未连接"引导
  - 启动真实下载器（端口 9210）：popup 显示"已连接"
- [ ] `submit-task.spec.js` — 任务提交流程
  - 打开 popup → 点击下载按钮 → 任务出现在下载器任务列表
  - 通过 HTTP 请求 `GET /tasks` 验证任务已接收
- [ ] `progress-polling.spec.js` — 进度轮询
  - mock 下载器返回不同状态，验证 popup UI 更新
- [ ] `webrequest-capture.spec.js` — webRequest 拦截（可选）
  - 打开测试页面（含 m3u8 请求）
  - 验证 background.js 捕获到 URL

**关键技术要点：**
```javascript
// 加载扩展
const context = await chromium.launchPersistentContext(userDataDir, {
  headless: false,  // MV3 service worker 在 headless 下不稳定
  args: [
    `--disable-extensions-except=${EXTENSION_PATH}`,
    `--load-extension=${EXTENSION_PATH}`,
  ],
});

// 获取 extension ID
const [worker] = context.serviceWorkers().length
  ? context.serviceWorkers()
  : [await context.waitForEvent('serviceworker')];
const extensionId = worker.url().split('/')[2];

// 打开 popup
const page = await context.newPage();
await page.goto(`chrome-extension://${extensionId}/popup.html`);
```

**CI 集成：**
- [ ] 更新 `.github/workflows/test.yml`：在 ubuntu-latest 上跑 Playwright
  - Windows 上可跳过（耗时且需要 GUI）
- [ ] 考虑将扩展测试放到独立 job（不阻塞单元/集成测试）

### 验收标准
- 扩展能检测下载器状态并显示
- 点击下载能成功提交任务到下载器
- 任务进度能在 popup 中实时显示
- 下载器未运行时有明确提示
- 原有资源发现功能不受影响
- **Playwright 扩展测试全部通过**（至少覆盖加载、状态检测、任务提交三项）

---

## 阶段 7：打包与安装（2 天）

### 目标
将下载器打包为可执行文件，提供安装脚本。

### 任务清单

#### 7.1 构建配置（0.5 天）

- [ ] 配置 esbuild 打包 downloader 为单文件
- [ ] 配置 pkg 生成各平台可执行文件
- [ ] 创建 `scripts/build.js`

#### 7.2 CLI 入口（0.5 天）

- [ ] `src/index.js` 实现 CLI：
  ```
  youku-downloader              # 启动服务
  youku-downloader --port 9210  # 指定端口
  youku-downloader --version    # 显示版本
  youku-downloader --help       # 帮助信息
  youku-downloader status       # 检查状态
  ```
- [ ] 启动时打印：端口、ffmpeg 状态、输出目录

#### 7.3 安装脚本（1 天）

**Windows (install-win.ps1)：**
- [ ] 下载可执行文件到 `%LOCALAPPDATA%\youku-downloader\`
- [ ] 检测 ffmpeg（winget / scoop / chocolatey）
- [ ] 创建开始菜单快捷方式（可选）
- [ ] 添加到 PATH（可选）

**macOS/Linux (install-mac.sh)：**
- [ ] 下载可执行文件到 `~/.local/bin/`
- [ ] 检测 ffmpeg（brew / apt）
- [ ] 创建 launchd plist（可选，开机自启）

### 验收标准
- `npm run build` 能产出各平台可执行文件
- 可执行文件能独立运行（不依赖 Node.js）
- 安装脚本能正确安装并启动服务

---

## 阶段 8：E2E 测试与打磨（2 天）

### 目标
端到端验证完整流程，处理边界情况。

### 任务清单

#### 8.1 E2E 测试（1 天）

- [ ] 编写完整 E2E 测试（见 test-strategy.md）
- [ ] 搭建 mock HLS server（含加密流）
- [ ] 验证产出 MP4 可播放（ffprobe 检查）
- [ ] 测试大文件场景（模拟 1000+ 分片）

#### 8.2 错误处理完善（0.5 天）

- [ ] Cookie 过期场景：检测 403 并提示用户刷新页面
- [ ] 网络中断：自动暂停并等待恢复
- [ ] 磁盘空间不足：提前检测并报错
- [ ] ffmpeg 崩溃：降级输出 TS 并提示

#### 8.3 日志与调试（0.5 天）

- [ ] 实现分级日志（debug/info/warn/error）
- [ ] 日志写入文件（`~/.youku-downloader/logs/`）
- [ ] 错误时附带上下文信息
- [ ] 添加 `--verbose` 启动参数

### 验收标准
- E2E 测试全部通过
- 各种异常场景有合理的错误提示
- 日志文件能辅助问题排查
