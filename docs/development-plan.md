# 优酷视频下载器 v2 — 完整开发方案

## 文档索引

| 文档 | 内容 |
|------|------|
| [development-plan.md](./development-plan.md) | 本文件 — 项目概述、架构、目录结构、阶段总览 |
| [api-protocol.md](./api-protocol.md) | 扩展与下载器之间的 HTTP API 协议规范 |
| [phases-detail.md](./phases-detail.md) | 各阶段详细任务拆分、验收标准 |
| [test-strategy.md](./test-strategy.md) | 测试分层、各模块测试规格、fixtures |
| [automation.md](./automation.md) | 自动化验证方案、CI 配置、Mock 服务器 |

---

## 项目概述

将现有 Chrome 扩展从"资源分析器 + 直链下载"升级为"扩展（资源发现）+ 本地下载器服务（完整下载能力）"的双组件架构。

### 核心目标

- 扩展负责：拦截视频请求、提取 URL 和鉴权上下文、展示资源列表、提交下载任务
- 下载器负责：接收任务、HLS 分片下载、AES-128 解密、TS 合并、ffmpeg 转封装为 MP4

### 技术选型

| 组件 | 技术 | 理由 |
|------|------|------|
| 扩展 | Chrome Extension MV3 | 现有基础，webRequest 拦截能力 |
| 下载器 | Node.js | 与现有代码技术栈统一，跨平台 |
| 转封装 | ffmpeg (外部依赖) | 业界标准，TS→MP4 转封装速度快 |
| 测试框架 | Vitest | 快速、ESM 原生支持、兼容 Jest API |
| HTTP 服务 | Node.js 内置 http 模块 | 零依赖，轻量 |
| 打包 | pkg / esbuild | 单文件可执行程序分发 |

### 通信方式

扩展通过 `fetch('http://127.0.0.1:9210/...')` 与本地下载器通信。

选择 HTTP 而非 Native Messaging 的理由：
- 不需要注册表配置
- 调试方便（curl 可测）
- 未来可扩展为 CLI / Web UI 客户端
- 不依赖 Chrome 特有协议

---

## 目录结构规划

```
youku-video-downloader/
├── docs/                          # 开发文档
│   ├── development-plan.md        # 本文件
│   ├── api-protocol.md            # API 协议规范
│   └── test-strategy.md           # 测试策略
│
├── extension/                     # Chrome 扩展（v2 改造后）
│   ├── manifest.json
│   ├── background.js
│   ├── content.js
│   ├── popup.html
│   ├── popup.js
│   ├── styles.css
│   ├── icons/
│   └── tests/                     # 扩展单元测试
│       ├── background.test.js
│       └── popup.test.js
│
├── downloader/                    # 本地下载器服务
│   ├── package.json
│   ├── vitest.config.js
│   ├── src/
│   │   ├── index.js               # CLI 启动入口
│   │   ├── server.js              # HTTP 服务
│   │   ├── router.js              # 路由分发
│   │   ├── task-manager.js        # 任务队列管理
│   │   ├── hls-engine.js          # HLS 下载引擎
│   │   ├── m3u8-parser.js         # m3u8 解析（从扩展提取共享）
│   │   ├── segment-downloader.js  # 分片下载器（并发控制）
│   │   ├── crypto.js              # AES-128 解密
│   │   ├── ffmpeg.js              # ffmpeg 封装
│   │   ├── merger.js              # TS 合并
│   │   ├── config.js              # 配置管理
│   │   └── utils.js               # 工具函数
│   └── tests/
│       ├── unit/
│       │   ├── m3u8-parser.test.js
│       │   ├── crypto.test.js
│       │   ├── segment-downloader.test.js
│       │   ├── merger.test.js
│       │   ├── ffmpeg.test.js
│       │   ├── task-manager.test.js
│       │   ├── router.test.js
│       │   └── server.test.js
│       ├── integration/
│       │   ├── hls-engine.test.js
│       │   ├── api-workflow.test.js
│       │   └── extension-communication.test.js
│       ├── e2e/
│       │   └── full-download.test.js
│       └── fixtures/
│           ├── master.m3u8
│           ├── media.m3u8
│           ├── encrypted.m3u8
│           ├── sample-key.bin
│           ├── sample-segment.ts
│           └── expected-output.mp4
│
├── shared/                        # 扩展与下载器共享代码
│   ├── m3u8-parser.js
│   └── constants.js
│
├── scripts/                       # 安装与构建脚本
│   ├── install-win.ps1
│   ├── install-mac.sh
│   ├── build.js
│   └── dev.js
│
├── .github/                       # CI/CD
│   └── workflows/
│       └── test.yml
│
└── package.json                   # 根 monorepo 配置
```

---

## 开发原则

### 测试先行 (TDD)

每个模块的开发流程：

1. 先写测试用例（定义期望行为）
2. 运行测试，确认失败（红）
3. 实现最小代码使测试通过（绿）
4. 重构优化（重构）
5. 补充边界用例

### 自动化验证

- 每个 PR 必须通过 CI（`npm test`）
- 提交前本地运行 `npm run verify`（lint + test + build）
- 集成测试使用 mock HTTP server 模拟优酷响应
- E2E 测试使用真实 ffmpeg（CI 环境预装）

### 渐进式交付

每个阶段完成后都是一个可工作的状态：
- 阶段 1 完成：下载器能接收请求并返回状态
- 阶段 2 完成：能下载未加密 HLS 并输出 TS
- 阶段 3 完成：能解密 AES-128 HLS
- 阶段 4 完成：能转封装为 MP4
- 阶段 5 完成：扩展能提交任务到下载器
- 阶段 6 完成：完整端到端可用

---

## 阶段拆分总览

| 阶段 | 名称 | 核心交付物 | 预估 |
|------|------|-----------|------|
| 0 | 项目初始化 | monorepo 结构、测试框架、CI | 1 天 |
| 1 | HTTP 服务 + 任务队列 | server + router + task-manager | 3 天 |
| 2 | m3u8 解析 + 分片下载 | m3u8-parser + segment-downloader | 3 天 |
| 3 | AES-128 解密 | crypto 模块 | 2 天 |
| 4 | TS 合并 + ffmpeg 转封装 | merger + ffmpeg | 2 天 |
| 5 | HLS 引擎集成 | hls-engine 串联全流程 | 2 天 |
| 6 | 扩展改造 ⚡ 引入 Playwright | extension v2 + 浏览器测试 | 3 天 |
| 7 | 打包与安装 | 可执行文件 + 安装脚本 | 2 天 |
| 8 | E2E 测试与打磨 | 端到端验证 + 错误处理 | 2 天 |
| **合计** | | | **20 天** |
