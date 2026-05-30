import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const extensionDir = join(rootDir, 'dist', 'extension');
const port = Number(process.argv[2] || 9322);

const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
};

createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const relative = url.pathname === '/' ? 'popup.html' : decodeURIComponent(url.pathname.slice(1));
  const filePath = resolve(extensionDir, relative);

  if (!filePath.startsWith(extensionDir)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  try {
    const body = await readFile(filePath);
    res.writeHead(200, { 'Content-Type': contentTypes[extname(filePath)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404);
    res.end('Not found');
  }
}).listen(port, '127.0.0.1', () => {
  console.log(`Extension preview: http://127.0.0.1:${port}/popup.html`);
});
