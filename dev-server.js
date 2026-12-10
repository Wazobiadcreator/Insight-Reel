// Local dev server: serves /public and the /api/stories function.
// Usage: put your key in .env, then run `node --env-file=.env dev-server.js`
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import handler from './api/stories.js';

const root = join(fileURLToPath(new URL('.', import.meta.url)), 'public');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' };
const port = process.env.PORT || 3000;

http
  .createServer(async (req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    if (path === '/api/stories') {
      res.status = (c) => ((res.statusCode = c), res);
      res.json = (o) => (res.setHeader('content-type', 'application/json'), res.end(JSON.stringify(o)));
      return handler(req, res);
    }
    const file = normalize(join(root, path === '/' ? 'index.html' : path));
    if (!file.startsWith(root)) return res.writeHead(403).end();
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream' }).end(body);
    } catch {
      res.writeHead(404).end('Not found');
    }
  })
  .listen(port, () => console.log(`InsightReel running at http://localhost:${port}`));
