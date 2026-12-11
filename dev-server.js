// Local dev server: serves /public and the /api functions.
// Usage: put your key in .env, then run `node --env-file=.env dev-server.js`
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import stories from './api/stories.js';
import search from './api/search.js';
import img from './api/img.js';

const routes = { '/api/stories': stories, '/api/search': search, '/api/img': img };
const root = join(fileURLToPath(new URL('.', import.meta.url)), 'public');
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};
const port = process.env.PORT || 3000;

http
  .createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const handler = routes[url.pathname];
    if (handler) {
      // Small shim so the same handlers that run on Vercel also run here.
      req.query = Object.fromEntries(url.searchParams);
      res.status = (c) => ((res.statusCode = c), res);
      res.json = (o) => (res.setHeader('content-type', 'application/json'), res.end(JSON.stringify(o)));
      res.send = (b) => res.end(b);
      return handler(req, res);
    }
    const file = normalize(join(root, url.pathname === '/' ? 'index.html' : url.pathname));
    if (!file.startsWith(root)) return res.writeHead(403).end();
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream' }).end(body);
    } catch {
      res.writeHead(404).end('Not found');
    }
  })
  .listen(port, () => console.log(`InsightReel running at http://localhost:${port}`));
