# API 协议规范

## 基本信息

- 基础地址：`http://127.0.0.1:9210`
- 内容类型：`application/json`
- 仅监听本地回环地址，不暴露到网络
- CORS 允许 Chrome 扩展 origin（`chrome-extension://*`）

---

## 接口列表

### 1. GET /status

检测下载器运行状态和能力。

**响应：**

```json
{
  "version": "2.0.0",
  "uptime": 3600,
  "ffmpeg": {
    "available": true,
    "version": "6.1.1",
    "path": "/usr/local/bin/ffmpeg"
  },
  "tasks": {
    "active": 1,
    "queued": 2,
    "completed": 5,
    "failed": 0
  },
  "config": {
    "outputDir": "~/Downloads",
    "concurrency": 2,
    "segmentConcurrency": 5
  }
}
```

---

### 2. POST /tasks

提交新的下载任务。

**请求体：**

```json
{
  "url": "https://example.com/video/master.m3u8",
  "type": "hls",
  "quality": "1080p",
  "title": "视频标题",
  "headers": {
    "Referer": "https://v.youku.com/xxx",
    "Cookie": "cna=xxx; ...",
    "User-Agent": "Mozilla/5.0 ..."
  },
  "outputDir": "D:/Videos",
  "filename": "custom_name.mp4"
}
```

**字段说明：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| url | string | 是 | m3u8 或直链视频 URL |
| type | string | 是 | `"hls"` 或 `"direct"` |
| quality | string | 否 | 清晰度标识，如 `"1080p"` |
| title | string | 否 | 视频标题，用于生成文件名 |
| headers | object | 否 | 请求头，用于鉴权 |
| outputDir | string | 否 | 输出目录，默认使用配置值 |
| filename | string | 否 | 自定义文件名 |

**响应：**

```json
{
  "success": true,
  "taskId": "task_1714470360000_abc123",
  "status": "queued",
  "filename": "视频标题_1080p.mp4"
}
```

**错误响应：**

```json
{
  "success": false,
  "error": "Invalid URL format",
  "code": "INVALID_URL"
}
```

---

### 3. GET /tasks

获取所有任务列表。

**查询参数：**

| 参数 | 类型 | 说明 |
|------|------|------|
| status | string | 过滤状态：`active`, `queued`, `completed`, `failed`, `all` |
| limit | number | 返回数量限制，默认 50 |

**响应：**

```json
{
  "tasks": [
    {
      "taskId": "task_1714470360000_abc123",
      "url": "https://...",
      "type": "hls",
      "quality": "1080p",
      "title": "视频标题",
      "filename": "视频标题_1080p.mp4",
      "status": "downloading",
      "percent": 67,
      "speed": "2.1 MB/s",
      "eta": 83,
      "segments": {
        "total": 200,
        "done": 134,
        "failed": 0
      },
      "fileSize": null,
      "outputPath": "D:/Videos/视频标题_1080p.mp4",
      "error": null,
      "createdAt": 1714470360000,
      "startedAt": 1714470361000,
      "completedAt": null
    }
  ]
}
```

---

### 4. GET /tasks/:id

获取单个任务详情。

**响应：** 同上单个 task 对象。

**404 响应：**

```json
{
  "success": false,
  "error": "Task not found",
  "code": "TASK_NOT_FOUND"
}
```

---

### 5. DELETE /tasks/:id

取消或删除任务。

**查询参数：**

| 参数 | 类型 | 说明 |
|------|------|------|
| force | boolean | 是否强制删除已完成任务的记录 |

**响应：**

```json
{
  "success": true,
  "taskId": "task_1714470360000_abc123",
  "previousStatus": "downloading",
  "newStatus": "canceled"
}
```

---

### 6. GET /config

获取当前配置。

**响应：**

```json
{
  "outputDir": "D:/Videos",
  "concurrency": 2,
  "segmentConcurrency": 5,
  "ffmpegPath": "ffmpeg",
  "retryCount": 3,
  "retryDelay": 1000,
  "timeout": 30000
}
```

---

### 7. PUT /config

更新配置。

**请求体（部分更新）：**

```json
{
  "outputDir": "E:/Downloads",
  "concurrency": 3
}
```

**响应：**

```json
{
  "success": true,
  "config": { ... }
}
```

---

### 8. POST /config/validate-output-dir

验证下载目录是否可写。服务会创建不存在的目录并返回规范化后的绝对路径。Chrome 扩展应通过此接口验证用户输入的本地目录，不能假装 popup 能直接无权限选择任意系统目录。

**请求体：**

```json
{
  "outputDir": "D:/Videos/Youku"
}
```

**响应：**

```json
{
  "success": true,
  "outputDir": "D:\\Videos\\Youku"
}
```

---

### 9. POST /tasks/:id/open

通过本地 downloader 打开任务文件或所在文件夹。浏览器扩展不直接打开本地路径，只发送任务操作请求。

**请求体：**

```json
{
  "target": "folder"
}
```

`target` 可为：

| target | 说明 |
|--------|------|
| file | 打开已完成任务的输出文件 |
| folder | 打开输出文件所在文件夹；下载中任务打开当前下载目录 |

**响应：**

```json
{
  "success": true,
  "target": "folder",
  "path": "D:\\Videos\\Youku"
}
```

---

## 任务状态定义

| 状态 | 含义 | 可转移到 |
|------|------|---------|
| queued | 排队等待 | downloading, canceled |
| downloading | 正在下载分片 | merging, failed, canceled |
| merging | 正在合并 TS 分片 | converting, completed, failed |
| converting | 正在 ffmpeg 转封装 | completed, failed |
| completed | 下载完成 | (终态) |
| failed | 下载失败 | queued (重试) |
| canceled | 已取消 | (终态) |

---

## 错误码

| 错误码 | 含义 |
|--------|------|
| INVALID_URL | URL 格式无效 |
| INVALID_TYPE | type 字段不合法 |
| TASK_NOT_FOUND | 任务不存在 |
| FFMPEG_NOT_AVAILABLE | ffmpeg 不可用 |
| FFMPEG_ERROR | ffmpeg 执行出错 |
| NETWORK_ERROR | 网络请求失败 |
| DECRYPT_ERROR | 解密失败 |
| MERGE_ERROR | 合并失败 |
| DISK_ERROR | 磁盘写入失败 |
| CANCELED | 任务被取消 |

---

## 安全约束

1. 服务仅绑定 `127.0.0.1`，不接受外部连接
2. 不执行任何用户传入的 shell 命令
3. ffmpeg 参数通过数组传递，不做字符串拼接
4. 输出路径做目录穿越检查
5. 请求体大小限制 1MB
6. 单个任务超时 2 小时自动取消
