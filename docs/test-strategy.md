# 测试策略

## 测试分层

```
┌─────────────────────────────────────────┐
│      浏览器测试 (Playwright)             │  ← 验证扩展加载 + 扩展 ↔ 下载器通信
│  Chrome 加载扩展 → popup → HTTP → 下载器 │     (阶段 6 引入)
├─────────────────────────────────────────┤
│           E2E 测试 (端到端)              │  ← 验证完整下载流程
│  扩展提交 → 下载器处理 → MP4 产出       │
├─────────────────────────────────────────┤
│         集成测试 (模块协作)              │  ← 验证模块间交互
│  API 工作流 / HLS 引擎全流程            │
├─────────────────────────────────────────┤
│           单元测试 (模块隔离)            │  ← 验证单个模块逻辑
│  parser / crypto / merger / ffmpeg      │
└─────────────────────────────────────────┘
```

### 测试比例目标

- 单元测试：70%（快速、隔离、覆盖边界）
- 集成测试：20%（验证模块协作）
- E2E 测试：8%（验证端到端流程）
- 浏览器测试：2%（仅扩展相关，阶段 6 引入）

---

## 测试框架与工具

| 工具 | 用途 | 引入阶段 |
|------|------|---------|
| Vitest | 测试运行器 + 断言（单元/集成/E2E） | 阶段 0 |
| undici.MockAgent | Node.js fetch mock | 阶段 2 |
| tmp-promise | 临时文件/目录管理 | 阶段 2 |
| execa | 子进程测试辅助 | 阶段 4 |
| **@playwright/test** | **Chrome 扩展加载与交互测试** | **阶段 6** |

---

## 各模块测试规格

### 1. m3u8-parser.test.js

```javascript
describe('parseM3u8Content', () => {
  // 基础解析
  it('应正确解析简单媒体播放列表')
  it('应正确计算总时长')
  it('应正确统计分片数量')
  it('应正确解析 media sequence')

  // Master Playlist
  it('应识别 master playlist')
  it('应解析子播放列表 URL（相对路径）')
  it('应解析子播放列表 URL（绝对路径）')
  it('应提取 bandwidth 和 resolution')

  // 加密
  it('应解析 AES-128 加密信息')
  it('应解析显式 IV')
  it('应处理 key URI 相对路径')
  it('应标记 SAMPLE-AES 为不支持')
  it('应处理 METHOD=NONE 重置加密状态')

  // 边界情况
  it('应处理空内容')
  it('应处理无 #EXTM3U 头的内容')
  it('应处理 Windows 换行符 (CRLF)')
  it('应忽略注释行')
  it('应处理超长播放列表 (10000+ 分片)')
})

describe('parseAttributeList', () => {
  it('应解析简单键值对')
  it('应解析带引号的值')
  it('应解析多个属性')
  it('应处理空值')
})
```

### 2. crypto.test.js

```javascript
describe('AES128Decryptor', () => {
  // 基础解密
  it('应正确解密 AES-128-CBC 数据')
  it('应使用显式 IV 解密')
  it('应使用 sequence number 生成隐式 IV')
  it('应正确处理 PKCS7 padding')

  // 密钥管理
  it('应从 URI 获取密钥')
  it('应缓存已获取的密钥')
  it('应支持带鉴权头的密钥请求')

  // IV 处理
  it('应正确解析 0x 前缀的十六进制 IV')
  it('应正确将 sequence number 转为 16 字节 IV')

  // 错误处理
  it('应在密钥长度不为 16 字节时抛出错误')
  it('应在网络错误时重试获取密钥')
  it('应在解密数据损坏时抛出明确错误')
})
```

### 3. segment-downloader.test.js

```javascript
describe('SegmentDownloader', () => {
  // 基础下载
  it('应下载单个分片并返回 Buffer')
  it('应携带指定请求头')
  it('应支持自定义超时')

  // 并发控制
  it('应限制并发数为配置值')
  it('应在分片完成后立即启动下一个')
  it('应正确报告进度 (已完成/总数)')

  // 重试
  it('应在 HTTP 5xx 时重试')
  it('应在网络超时时重试')
  it('应在达到最大重试次数后标记失败')
  it('应使用递增延迟重试')
  it('不应在 HTTP 403/404 时重试')

  // 取消
  it('应支持通过 AbortSignal 取消')
  it('取消后应停止所有进行中的请求')
  it('取消后应清理已下载的临时文件')

  // 进度回调
  it('应在每个分片完成时触发进度回调')
  it('进度回调应包含速度和 ETA 信息')
})
```

### 4. merger.test.js

```javascript
describe('TSMerger', () => {
  // 基础合并
  it('应按顺序合并多个 TS 文件')
  it('应生成正确大小的输出文件')
  it('应在合并完成后清理临时分片文件')

  // 流式处理
  it('应使用流式写入，不全部加载到内存')
  it('应正确处理大文件 (> 1GB)')

  // 错误处理
  it('应在分片文件缺失时报错')
  it('应在磁盘空间不足时报错')
  it('应在输出目录不存在时自动创建')
})
```

### 5. ffmpeg.test.js

```javascript
describe('FFmpeg', () => {
  // 检测
  it('应检测 ffmpeg 是否可用')
  it('应返回 ffmpeg 版本号')
  it('应支持自定义 ffmpeg 路径')
  it('ffmpeg 不可用时应返回明确状态')

  // 转封装
  it('应将 TS 文件转封装为 MP4')
  it('应使用 -c copy 不重编码')
  it('应添加 -movflags +faststart')
  it('应正确处理含中文的文件路径')

  // concat demuxer
  it('应生成正确的 concat 文件列表')
  it('应使用 concat demuxer 合并多个 TS')

  // 进度解析
  it('应从 stderr 解析当前时间')
  it('应计算转换进度百分比')

  // 错误处理
  it('应在 ffmpeg 退出码非 0 时报错')
  it('应在超时后终止 ffmpeg 进程')
  it('应支持取消正在进行的转换')
})
```

### 6. task-manager.test.js

```javascript
describe('TaskManager', () => {
  // 任务创建
  it('应创建任务并返回唯一 ID')
  it('应验证必填字段')
  it('应拒绝无效 URL')
  it('应生成合理的文件名')

  // 队列管理
  it('应按 FIFO 顺序执行任务')
  it('应限制并发任务数')
  it('任务完成后应自动启动下一个')
  it('应正确统计各状态任务数')

  // 状态管理
  it('应正确转移任务状态')
  it('应拒绝非法状态转移')
  it('应记录状态变更时间戳')

  // 取消
  it('应能取消排队中的任务')
  it('应能取消下载中的任务')
  it('取消应触发资源清理')

  // 重试
  it('应支持将失败任务重新排队')
  it('重试应保留原始参数')

  // 查询
  it('应支持按状态过滤任务')
  it('应支持分页查询')
  it('应返回任务详细进度')
})
```

### 7. router.test.js

```javascript
describe('Router', () => {
  // 路由匹配
  it('GET /status 应返回服务状态')
  it('POST /tasks 应创建任务')
  it('GET /tasks 应返回任务列表')
  it('GET /tasks/:id 应返回单个任务')
  it('DELETE /tasks/:id 应取消任务')
  it('GET /config 应返回配置')
  it('PUT /config 应更新配置')

  // 错误处理
  it('未知路由应返回 404')
  it('不支持的方法应返回 405')
  it('请求体过大应返回 413')
  it('JSON 解析失败应返回 400')

  // CORS
  it('应正确响应 OPTIONS 预检请求')
  it('应设置 Access-Control-Allow-Origin')
})
```

### 8. server.test.js

```javascript
describe('Server', () => {
  // 启动/停止
  it('应在指定端口启动')
  it('应仅绑定 127.0.0.1')
  it('端口被占用时应报错并提示')
  it('应支持优雅关闭')

  // 请求处理
  it('应正确解析 JSON 请求体')
  it('应设置正确的响应头')
  it('应限制请求体大小')
})
```

---

## 集成测试规格

### hls-engine.test.js

```javascript
describe('HLSEngine (集成)', () => {
  // 使用 mock HTTP server 模拟完整 HLS 服务

  it('应完成未加密 HLS 的完整下载流程')
  it('应完成 AES-128 加密 HLS 的完整下载流程')
  it('应处理 master playlist → 选择清晰度 → 下载')
  it('应在部分分片失败时重试并最终成功')
  it('应在全部分片下载后调用 ffmpeg 转封装')
  it('应正确报告各阶段进度')
  it('应支持中途取消')
  it('取消后应清理所有临时文件')
})
```

### api-workflow.test.js

```javascript
describe('API 工作流 (集成)', () => {
  // 启动真实 server，通过 HTTP 请求测试

  it('完整工作流：提交 → 查询进度 → 完成')
  it('并发提交多个任务应正确排队')
  it('取消正在下载的任务')
  it('修改配置后新任务应使用新配置')
  it('服务重启后应能查询历史任务')
})
```

---

## E2E 测试规格

### full-download.test.js

```javascript
describe('端到端下载 (E2E)', () => {
  // 需要真实 ffmpeg 环境

  it('应从 mock HLS 服务下载并产出可播放的 MP4')
  it('应从加密 mock HLS 服务下载并产出可播放的 MP4')
  it('直链视频应直接下载为 MP4')
  it('产出的 MP4 应能被 ffprobe 正确识别')
})
```

---

## 浏览器测试规格（阶段 6 引入）

> ⚡ **阶段 0-5 不需要 Playwright**。阶段 6 扩展改造后必须引入，用于验证真实 Chrome 环境下的扩展行为。详见 `phases-detail.md` 阶段 6.6。

### 测试目录：`tests/extension/`

### load.spec.js — 扩展加载

```javascript
describe('扩展加载', () => {
  it('应能通过 --load-extension 加载到 Chrome')
  it('service worker 应正常启动')
  it('manifest.json 应可访问且 manifest_version=3')
  it('popup.html 应可打开并渲染')
  it('icons 应正确引用')
})
```

### downloader-status.spec.js — 下载器状态检测

```javascript
describe('下载器状态检测', () => {
  it('下载器未启动时 popup 应显示"未连接"提示')
  it('下载器启动后 popup 应显示"已连接"')
  it('应每 5 秒自动探测一次')
  it('下载器中途关闭应更新 UI 为"未连接"')
})
```

### submit-task.spec.js — 任务提交

```javascript
describe('任务提交流程', () => {
  // 启动真实 downloader + mock HLS server

  it('点击下载按钮应提交任务到下载器 /tasks')
  it('应带上 Referer/Cookie/User-Agent 请求头')
  it('提交成功后 popup 应显示任务在列表中')
  it('下载器未运行时应显示引导提示，而非报错')
})
```

### progress-polling.spec.js — 进度轮询

```javascript
describe('进度轮询', () => {
  // 用路由拦截 mock 下载器响应

  it('应每 2 秒轮询一次 /tasks')
  it('进度变化应实时反映到 popup UI')
  it('任务完成时应停止轮询')
  it('popup 关闭后应停止轮询')
})
```

### webrequest-capture.spec.js — 资源发现（可选）

```javascript
describe('webRequest 捕获', () => {
  it('应在优酷页面拦截 m3u8 请求')
  it('应提取 Referer 和 Cookie 存储')
  it('"刷新列表"应返回已捕获的 URL')
})
```

---

## 测试 Fixtures

### fixtures/master.m3u8

```
#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1920x1080
1080p/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=1000000,RESOLUTION=1280x720
720p/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=500000,RESOLUTION=854x480
480p/index.m3u8
```

### fixtures/media.m3u8

```
#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:10
#EXT-X-MEDIA-SEQUENCE:0
#EXTINF:9.009,
segment_000.ts
#EXTINF:9.009,
segment_001.ts
#EXTINF:9.009,
segment_002.ts
#EXTINF:4.504,
segment_003.ts
#EXT-X-ENDLIST
```

### fixtures/encrypted.m3u8

```
#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:10
#EXT-X-MEDIA-SEQUENCE:0
#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x00000000000000000000000000000001
#EXTINF:9.009,
enc_segment_000.ts
#EXTINF:9.009,
enc_segment_001.ts
#EXTINF:9.009,
enc_segment_002.ts
#EXT-X-ENDLIST
```

---

## CI 配置

### .github/workflows/test.yml

```yaml
name: Test
on: [push, pull_request]

jobs:
  test:
    runs-on: ${{ matrix.os }}
    strategy:
      matrix:
        os: [ubuntu-latest, windows-latest]
        node-version: [18, 20]

    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: ${{ matrix.node-version }}

      - name: Install ffmpeg
        uses: FedericoCarboni/setup-ffmpeg@v3

      - name: Install dependencies
        run: npm ci
        working-directory: ./downloader

      - name: Run unit tests
        run: npm run test:unit
        working-directory: ./downloader

      - name: Run integration tests
        run: npm run test:integration
        working-directory: ./downloader

      - name: Run E2E tests
        run: npm run test:e2e
        working-directory: ./downloader

      - name: Check coverage
        run: npm run test:coverage
        working-directory: ./downloader
```

---

## 本地验证命令

```bash
# 下载器目录下

# 运行全部测试
npm test

# 仅单元测试（快速反馈）
npm run test:unit

# 仅集成测试
npm run test:integration

# 仅 E2E 测试（需要 ffmpeg）
npm run test:e2e

# 测试覆盖率
npm run test:coverage

# 监听模式（开发时使用）
npm run test:watch

# 完整验证（lint + test + build）
npm run verify
```

---

## 覆盖率目标

| 模块 | 行覆盖率目标 |
|------|-------------|
| m3u8-parser | >= 95% |
| crypto | >= 95% |
| segment-downloader | >= 85% |
| merger | >= 90% |
| ffmpeg | >= 80% |
| task-manager | >= 90% |
| router | >= 90% |
| server | >= 80% |
| hls-engine | >= 75% |

---

## Mock 策略

### HTTP 请求 Mock

集成测试中使用本地 HTTP server 模拟优酷的响应：

```javascript
// test-helpers/mock-hls-server.js
import { createServer } from 'node:http';

export function createMockHLSServer(fixtures) {
  const server = createServer((req, res) => {
    if (req.url.endsWith('.m3u8')) {
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
      res.end(fixtures.playlist);
    } else if (req.url.endsWith('.ts')) {
      res.setHeader('Content-Type', 'video/mp2t');
      res.end(fixtures.segment);
    } else if (req.url.endsWith('key.bin')) {
      res.setHeader('Content-Type', 'application/octet-stream');
      res.end(fixtures.key);
    }
  });
  return server;
}
```

### ffmpeg Mock

单元测试中 mock ffmpeg 子进程：

```javascript
// 使用 vitest mock
vi.mock('node:child_process', () => ({
  spawn: vi.fn(() => mockChildProcess)
}));
```

集成测试和 E2E 测试使用真实 ffmpeg。
