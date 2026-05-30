import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createServer } from '../../src/server.js';

/** 返回一个总接受任何请求的假 router */
function echoRouter() {
  return {
    async handle(request) {
      return {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
        body: { echo: request },
      };
    },
  };
}

let server;
afterEach(async () => {
  if (server) {
    await server.stop();
    server = null;
  }
});

describe('Server - 启动与停止', () => {
  it('应在指定端口启动并仅绑定 127.0.0.1', async () => {
    server = createServer({ router: echoRouter(), port: 0 });
    await server.start();

    const address = server.address();
    expect(address.address).toBe('127.0.0.1');
    expect(address.port).toBeGreaterThan(0);
  });

  it('应支持优雅关闭', async () => {
    server = createServer({ router: echoRouter(), port: 0 });
    await server.start();
    await server.stop();
    expect(server.address()).toBeNull();
  });

  it('端口被占用时应抛出错误', async () => {
    server = createServer({ router: echoRouter(), port: 0 });
    await server.start();
    const port = server.address().port;

    const occupied = createServer({ router: echoRouter(), port });
    await expect(occupied.start()).rejects.toThrow(/EADDRINUSE|被占用/);
  });
});

describe('Server - HTTP 请求处理', () => {
  let baseUrl;

  beforeEach(async () => {
    server = createServer({ router: echoRouter(), port: 0 });
    await server.start();
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  it('应解析 GET 查询参数', async () => {
    const res = await fetch(`${baseUrl}/status?status=queued&limit=5`);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.echo.method).toBe('GET');
    expect(json.echo.path).toBe('/status');
    expect(json.echo.query.status).toBe('queued');
    expect(json.echo.query.limit).toBe('5');
  });

  it('应解析 JSON 请求体', async () => {
    const res = await fetch(`${baseUrl}/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'http://e.com/a.m3u8', type: 'hls' }),
    });
    const json = await res.json();
    expect(json.echo.body.url).toBe('http://e.com/a.m3u8');
  });

  it('无 body 的请求 body 应为 null', async () => {
    const res = await fetch(`${baseUrl}/status`);
    const json = await res.json();
    expect(json.echo.body).toBeNull();
  });

  it('非 JSON body 应使 body 为 null 并仍被路由', async () => {
    const res = await fetch(`${baseUrl}/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'not json',
    });
    const json = await res.json();
    expect(json.echo.body).toBeNull();
  });

  it('请求体过大应返回 413', async () => {
    const big = 'x'.repeat(2 * 1024 * 1024); // 2MB
    const res = await fetch(`${baseUrl}/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: big,
    });
    expect(res.status).toBe(413);
  });

  it('路由响应应包含 JSON body', async () => {
    const res = await fetch(`${baseUrl}/status`);
    expect(res.headers.get('Content-Type')).toContain('application/json');
  });

  it('204 响应应无 body', async () => {
    const customRouter = {
      async handle() {
        return { status: 204, headers: {}, body: null };
      },
    };
    await server.stop();
    server = createServer({ router: customRouter, port: 0 });
    await server.start();
    const res = await fetch(`http://127.0.0.1:${server.address().port}/anything`);
    expect(res.status).toBe(204);
  });
});

describe('Server - 异常处理', () => {
  it('router 抛出错误应返回 500', async () => {
    server = createServer({
      router: {
        async handle() {
          throw new Error('boom');
        },
      },
      port: 0,
    });
    await server.start();
    const res = await fetch(`http://127.0.0.1:${server.address().port}/x`);
    expect(res.status).toBe(500);
  });
});
