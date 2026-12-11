// Tests for the token search helpers.
// FIXTURES BELOW ARE SYNTHETIC: shaped like CoinGecko's documented /onchain/search/pools response,
// used only by these tests and never by the app.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanQuery, validateQuery, isLikelyAddress, pickPoolsFromSearch } from '../lib/search.js';
import { buildStories } from '../lib/stories.js';

const NOW = Date.parse('2026-12-10T12:00:00Z');
const ADDR_A = 'TokA' + 'x'.repeat(36);
const ADDR_B = 'TokB' + 'y'.repeat(36);
const SOL = 'So11111111111111111111111111111111111111112';
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

const pool = (id, name, base, quote, liq, net = 'solana') => ({
  id: `${net}_${id}`,
  type: 'pool',
  attributes: {
    address: id, name, pool_created_at: '2026-12-09T12:00:00Z', reserve_in_usd: String(liq), fdv_usd: '1000000',
    price_change_percentage: { m5: '0', h1: '1', h6: '2', h24: '10' },
    volume_usd: { m5: '1', h1: '100', h6: '500', h24: '1000' },
    transactions: { h24: { buys: 10, sells: 10, buyers: 5, sellers: 5 } },
  },
  relationships: {
    base_token: { data: { id: `${net}_${base}`, type: 'token' } },
    quote_token: { data: { id: `${net}_${quote}`, type: 'token' } },
    dex: { data: { id: 'raydium', type: 'dex' } },
  },
});

const fixture = {
  data: [
    pool('POOLA1', 'TEST / SOL', ADDR_A, SOL, 50000),
    pool('POOLA2', 'TEST / USDC', ADDR_A, USDC, 90000), // same token, more liquidity: should win
    pool('POOLB1', 'TESTER / SOL', ADDR_B, SOL, 400000),
    pool('POOLC1', 'SOL / TEST', SOL, ADDR_A, 700000), // TEST is only the quote side here
    pool('ethpool', 'TEST / WETH', 'abc', 'def', 9000000, 'eth'), // not a Solana pool
  ],
  included: [
    { id: `solana_${ADDR_A}`, type: 'token', attributes: { name: 'Test Coin', symbol: 'TEST', image_url: 'https://coin-images.coingecko.com/coins/images/1/large/test.png' } },
    { id: `solana_${ADDR_B}`, type: 'token', attributes: { name: 'Tester Token', symbol: 'TESTER', image_url: 'missing.png' } },
    { id: `solana_${SOL}`, type: 'token', attributes: { name: 'Wrapped SOL', symbol: 'SOL', image_url: 'https://coin-images.coingecko.com/coins/images/2/large/sol.png' } },
  ],
};

test('query cleaning and validation', () => {
  assert.equal(cleanQuery('  $BONK  '), 'BONK');
  assert.equal(cleanQuery(null), '');
  assert.equal(validateQuery('a'), 'Type at least 2 characters.');
  assert.match(validateQuery('x'.repeat(65)), /too long/);
  assert.match(validateQuery('bonk; DROP TABLE'), /letters, numbers/i);
  assert.equal(validateQuery('dog wif hat'), null);
  assert.equal(validateQuery(ADDR_A), null);
});

test('address detection', () => {
  assert.ok(isLikelyAddress(SOL));
  assert.ok(isLikelyAddress(ADDR_A));
  assert.ok(!isLikelyAddress('bonk'));
  assert.ok(!isLikelyAddress('0'.repeat(40))); // 0 is not in the base58 alphabet
});

test('one pool per token (most liquidity), exact symbol first, quote-only and non-Solana pools dropped', () => {
  const { pools } = pickPoolsFromSearch(fixture, 'test', { now: NOW });
  assert.deepEqual(pools.map((p) => p.poolAddress), ['POOLA2', 'POOLB1']);
  assert.equal(pools[0].tokenAddress, ADDR_A);
});

test('token name, symbol and image come through from the included list', () => {
  const { pools } = pickPoolsFromSearch(fixture, 'test', { now: NOW });
  assert.equal(pools[0].meta.symbol, 'TEST');
  assert.equal(pools[0].meta.imageUrl, 'https://coin-images.coingecko.com/coins/images/1/large/test.png');
  assert.equal(pools[1].meta.imageUrl, null, 'placeholder image is dropped');
  const [story] = buildStories([pools[0]], {}, NOW, { pulse: false });
  assert.equal(story.image, 'https://coin-images.coingecko.com/coins/images/1/large/test.png');
  assert.equal(story.title, 'TEST');
  assert.equal(story.tokenAddress, ADDR_A);
});

test('searching by mint address returns only that token', () => {
  const { pools, quoteOnly } = pickPoolsFromSearch(fixture, ADDR_A, { now: NOW });
  assert.equal(pools.length, 1);
  assert.equal(pools[0].poolAddress, 'POOLA2');
  assert.equal(quoteOnly, false);
});

test('an address that is only ever the quote side is reported, not shown as a story', () => {
  const { pools, quoteOnly } = pickPoolsFromSearch(fixture, USDC, { now: NOW });
  assert.equal(pools.length, 0);
  assert.equal(quoteOnly, true);
});

test('when no token name matches the text, the closest results are still shown', () => {
  const { pools } = pickPoolsFromSearch(fixture, 'dog wif hat', { now: NOW });
  assert.ok(pools.length > 0);
});

test('max results is respected', () => {
  const { pools } = pickPoolsFromSearch(fixture, 'test', { now: NOW, max: 1 });
  assert.equal(pools.length, 1);
});

test('empty or malformed responses do not crash', () => {
  assert.deepEqual(pickPoolsFromSearch({}, 'test').pools, []);
  assert.deepEqual(pickPoolsFromSearch(null, 'test').pools, []);
});
