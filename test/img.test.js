// Tests for the image proxy: it must only ever fetch token art from CoinGecko / GeckoTerminal.
import test from 'node:test';
import assert from 'node:assert/strict';
import handler, { isAllowedImageUrl } from '../api/img.js';

const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

const mkRes = () => ({
  code: 200, headers: {}, body: null,
  setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
  status(c) { this.code = c; return this; },
  json(o) { this.body = o; return this; },
  send(b) { this.body = b; return this; },
});

async function run(url, fetchImpl) {
  const orig = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (u, opts) => { calls.push(String(u)); return fetchImpl(String(u), opts, calls.length); };
  try {
    const res = mkRes();
    await handler({ query: { u: url } }, res);
    return { res, calls };
  } finally {
    globalThis.fetch = orig;
  }
}

test('host allowlist', () => {
  assert.ok(isAllowedImageUrl('https://coin-images.coingecko.com/coins/images/1/large/a.png'));
  assert.ok(isAllowedImageUrl('https://assets.geckoterminal.com/abc.png'));
  assert.ok(isAllowedImageUrl('https://coingecko.com/a.png'));
  assert.ok(!isAllowedImageUrl('http://coin-images.coingecko.com/a.png'), 'https only');
  assert.ok(!isAllowedImageUrl('https://evilcoingecko.com/a.png'), 'lookalike domain');
  assert.ok(!isAllowedImageUrl('https://coingecko.com.evil.example/a.png'), 'suffix trick');
  assert.ok(!isAllowedImageUrl('https://user:pw@coin-images.coingecko.com/a.png'), 'credentials');
  assert.ok(!isAllowedImageUrl('https://coin-images.coingecko.com:8443/a.png'), 'odd port');
  assert.ok(!isAllowedImageUrl('https://127.0.0.1/a.png'));
  assert.ok(!isAllowedImageUrl('not a url'));
});

test('a disallowed host is refused before any request is made', async () => {
  const { res, calls } = await run('https://example.com/a.png', () => new Response(PNG));
  assert.equal(res.code, 400);
  assert.equal(calls.length, 0);
});

test('serves an allowed raster image with safe headers', async () => {
  const { res } = await run('https://coin-images.coingecko.com/a.png', () => new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } }));
  assert.equal(res.code, 200);
  assert.equal(res.headers['content-type'], 'image/png');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.ok(Buffer.isBuffer(res.body));
});

test('SVG and other non-raster types are refused', async () => {
  const { res } = await run('https://coin-images.coingecko.com/a.svg', () => new Response('<svg/>', { status: 200, headers: { 'content-type': 'image/svg+xml' } }));
  assert.equal(res.code, 415);
});

test('oversized images are refused', async () => {
  const { res } = await run('https://coin-images.coingecko.com/big.png', () => new Response(PNG, { status: 200, headers: { 'content-type': 'image/png', 'content-length': '9000000' } }));
  assert.equal(res.code, 413);
});

test('a redirect to another allowed host is followed', async () => {
  const { res, calls } = await run('https://coin-images.coingecko.com/a.png', (u, o, n) =>
    n === 1
      ? new Response(null, { status: 302, headers: { location: 'https://assets.geckoterminal.com/b.png' } })
      : new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } })
  );
  assert.equal(res.code, 200);
  assert.equal(calls.length, 2);
});

test('a redirect to a disallowed host is not followed', async () => {
  const { res, calls } = await run('https://coin-images.coingecko.com/a.png', () =>
    new Response(null, { status: 302, headers: { location: 'https://evil.example/steal.png' } })
  );
  assert.equal(res.code, 502);
  assert.equal(calls.length, 1, 'the evil host was never requested');
});

test('missing or oversized parameter is refused', async () => {
  const res = mkRes();
  await handler({ query: {} }, res);
  assert.equal(res.code, 400);
  const res2 = mkRes();
  await handler({ query: { u: 'https://coin-images.coingecko.com/' + 'a'.repeat(900) } }, res2);
  assert.equal(res2.code, 400);
});
