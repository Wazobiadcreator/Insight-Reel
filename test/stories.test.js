// Unit tests for the story engine.
// FIXTURES BELOW ARE SYNTHETIC and exist only to test the logic.
// They are shaped like CoinGecko's documented responses and are never used by the app.
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePool, normalizeToken, analyze, buildTokenStory, buildStories, fmtUsd, scriptify, indexIncluded, cleanImg } from '../lib/stories.js';

const NOW = Date.parse('2026-12-10T12:00:00Z');

const poolRes = (over = {}) => ({
  id: 'solana_POOL111',
  type: 'pool',
  attributes: {
    address: 'POOL111',
    name: 'TESTCOIN / SOL',
    pool_created_at: '2026-12-10T06:00:00Z', // 6h old
    fdv_usd: '900000',
    market_cap_usd: null,
    reserve_in_usd: '120000',
    price_change_percentage: { m5: '1.2', h1: '8.5', h6: '40.1', h24: '55.3' },
    // 6h-old pool: hourly average = 480000 / 6 = 80000, so a 240000 last hour is a 3.0x spike.
    volume_usd: { m5: '5000', h1: '240000', h6: '300000', h24: '480000' },
    transactions: { h1: { buys: 300, sells: 150 }, h24: { buys: 2000, sells: 1200, buyers: 900, sellers: 600 } },
    ...over,
  },
  relationships: { base_token: { data: { id: 'solana_MINT111' } }, dex: { data: { id: 'raydium' } } },
});

const tokenRes = (over = {}) => ({
  attributes: {
    name: 'Test Coin', symbol: 'TEST', image_url: 'https://example.com/t.png', gt_score: 72.4, gt_verified: false,
    holders: { count: 5400, distribution_percentage: { top_10: '28.5' } },
    mint_authority: 'no', freeze_authority: 'no',
    ...over,
  },
});

test('formatting', () => {
  assert.equal(fmtUsd(1234567), '$1.23M');
  assert.equal(fmtUsd(45300), '$45.3K');
  assert.equal(fmtUsd(null), 'n/a');
});

test('normalizePool parses strings and age', () => {
  const p = normalizePool(poolRes(), NOW);
  assert.equal(p.tokenAddress, 'MINT111');
  assert.equal(p.baseSymbol, 'TESTCOIN');
  assert.equal(p.liquidity, 120000);
  assert.equal(p.ageHours, 6);
  assert.equal(p.change.h24, 55.3);
  assert.equal(p.marketCap, null);
});

test('healthy token with volume spike gets "Worth a video"', () => {
  const pool = normalizePool(poolRes(), NOW);
  const token = normalizeToken(tokenRes());
  const { verdict, flags, derived } = analyze(pool, token);
  assert.equal(verdict.tone, 'go');
  assert.ok(derived.spike > 2.5, 'spike = last hour vs hourly average over 6h pool life');
  assert.ok(flags.some((f) => f.code === 'spike'));
  assert.ok(flags.some((f) => f.code === 'new'));
});

test('active mint authority + tiny liquidity => Skip', () => {
  const pool = normalizePool(poolRes({ reserve_in_usd: '4000' }), NOW);
  const token = normalizeToken(tokenRes({ mint_authority: 'yes' }));
  assert.equal(analyze(pool, token).verdict.tone, 'skip');
});

test('single risk flag => Cover with caution', () => {
  const pool = normalizePool(poolRes(), NOW);
  const token = normalizeToken(tokenRes({ holders: { count: 90, distribution_percentage: { top_10: '82' } } }));
  const { verdict, flags } = analyze(pool, token);
  assert.equal(verdict.tone, 'caution');
  assert.ok(flags.some((f) => f.code === 'top10'));
});

test('missing token data is reported as unknown, never assumed safe', () => {
  const pool = normalizePool(poolRes(), NOW);
  const story = buildTokenStory(pool, null, NOW);
  assert.match(story.signal, /could not fetch/i);
  assert.equal(story.facts.find((f) => f.k === 'Mint auth.').v, 'unknown');
  assert.equal(story.facts.find((f) => f.k === 'Holders').v, 'unknown');
});

test('unknown authority values stay unknown', () => {
  const t = normalizeToken(tokenRes({ mint_authority: null, freeze_authority: 'maybe' }));
  assert.equal(t.mintActive, null);
  assert.equal(t.freezeActive, null);
});

test('story includes attribution and the three sections', () => {
  const pool = normalizePool(poolRes(), NOW);
  const s = buildTokenStory(pool, normalizeToken(tokenRes()), NOW);
  assert.ok(s.changed.length >= 2);
  assert.ok(s.signal.length > 20);
  assert.ok(s.who.length > 20);
  assert.match(s.script, /Data powered by CoinGecko/);
  assert.match(s.headline, /TEST/);
});

test('pulse story counts match the inputs', () => {
  const pools = [
    normalizePool(poolRes(), NOW),
    normalizePool(poolRes({ address: 'POOL222', name: 'RUG / SOL', reserve_in_usd: '3000', pool_created_at: '2026-12-10T11:00:00Z' }), NOW),
  ];
  pools[1].tokenAddress = 'MINT222';
  pools[1].poolAddress = 'POOL222';
  const tokens = { MINT111: normalizeToken(tokenRes()), MINT222: normalizeToken(tokenRes({ mint_authority: 'yes' })) };
  const stories = buildStories(pools, tokens, NOW);
  assert.equal(stories[0].type, 'pulse');
  assert.equal(stories.length, 3);
  assert.match(stories[0].headline, /2 trending Solana pools: 1 thin, 2 brand new/);
  assert.match(stories[0].changed.join(' '), /1 of 2 tokens with authority data still have an active mint authority/);
});

test('no invented historical claims in generated text', () => {
  const pool = normalizePool(poolRes(), NOW);
  const s = buildTokenStory(pool, normalizeToken(tokenRes()), NOW);
  const all = [s.signal, s.who, s.script, ...s.changed].join(' ').toLowerCase();
  for (const banned of ['historically', 'has preceded', 'guaranteed', 'will pump', 'buy now']) {
    assert.ok(!all.includes(banned), `text must not contain "${banned}"`);
  }
});

test('extreme 24h move forces a caution even when everything else looks fine', () => {
  const pool = normalizePool(poolRes({ price_change_percentage: { m5: '1', h1: '5', h6: '900', h24: '7308.5' } }), NOW);
  const { verdict, flags } = analyze(pool, normalizeToken(tokenRes()));
  assert.equal(verdict.tone, 'caution');
  assert.ok(flags.some((f) => f.code === 'extreme'));
  assert.ok(!flags.some((f) => f.code === 'move'), 'no duplicate generic move note');
});

test('very high volume vs liquidity is surfaced as a neutral note, not a risk', () => {
  const pool = normalizePool(poolRes({ reserve_in_usd: '100000', volume_usd: { m5: '1', h1: '100000', h6: '2000000', h24: '4000000' } }), NOW);
  const { flags } = analyze(pool, normalizeToken(tokenRes()));
  const n = flags.find((f) => f.code === 'turnover');
  assert.ok(n && n.type === 'note');
  assert.match(n.text, /40x/);
});

test('age label never contradicts "under 24 hours"', () => {
  const pool = normalizePool(poolRes({ pool_created_at: '2026-12-09T12:20:00Z' }), NOW); // 23h40m old
  const s = buildTokenStory(pool, normalizeToken(tokenRes()), NOW);
  assert.match(s.changed.join(' '), /23 hours old/);
  assert.ok(s.flags.some((f) => /under 24 hours old/i.test(f.text)));
});

test('token script follows the creator template, with live statistics', () => {
  const pool = normalizePool(poolRes(), NOW);
  const s = buildTokenStory(pool, normalizeToken(tokenRes({ gt_verified: true })), NOW);
  const p = s.scriptParts;
  assert.equal(p.hook, 'Is TEST worth making a video about today? Let’s look at the numbers.');
  assert.match(p.body, /^Over the last 24 hours, TEST is up over 55%, and it’s still climbing—up 8\.5% in the past hour\./);
  assert.match(p.body, /It’s trading in a brand-new, GT-verified pool that’s under 24 hours old, sitting at \$120\.0K in liquidity with \$480\.0K in 24-hour volume\./);
  assert.match(p.body, /Out of more than 3,200 trades, 63% have been buys—over 2,000 buys compared to around 1,200 sells\./);
  assert.equal(
    p.takeaway,
    'There are no major red flags in the data we checked, and massive early surges like this tend to pull a lot of eyes. If you’re a creator looking for a topic with real on-chain activity behind it, this one is worth putting on your radar.'
  );
  assert.equal(p.outro, 'Remember, this is just a content signal, not financial advice—always do your own research. Data powered by CoinGecko.');
  assert.match(s.script, /^Hook: .*\n\nBody: .*\n\nTakeaway: .*\n\nOutro: /s);
});

test('golden: the creator\'s own sample body comes out word for word from the same statistics', () => {
  const pool = normalizePool(
    poolRes({
      name: 'TWO / SOL',
      price_change_percentage: { m5: '0.1', h1: '1.5', h6: '200', h24: '8075.4' },
      reserve_in_usd: '118500',
      volume_usd: { m5: '1', h1: '10000', h6: '900000', h24: '4450000' },
      transactions: { h1: { buys: 1, sells: 1 }, h24: { buys: 50100, sells: 41200, buyers: 1, sellers: 1 } },
    }),
    NOW
  );
  const s = buildTokenStory(pool, normalizeToken(tokenRes({ symbol: 'TWO', gt_verified: true })), NOW);
  assert.equal(
    s.scriptParts.body,
    'Over the last 24 hours, TWO is up over 8,075%, and it’s still holding steady—up 1.5% in the past hour. ' +
      'It’s trading in a brand-new, GT-verified pool that’s under 24 hours old, sitting at $118.5K in liquidity with a massive $4.45M in 24-hour volume. ' +
      'Out of more than 91,000 trades, 55% have been buys—over 50,000 buys compared to around 41,000 sells.'
  );
  assert.equal(s.scriptParts.hook, 'Is TWO worth making a video about today? Let’s look at the numbers.');
});

test('"a massive" only appears when volume is at least 10x liquidity', () => {
  const quiet = buildTokenStory(normalizePool(poolRes(), NOW), normalizeToken(tokenRes()), NOW);
  assert.ok(!/a massive/.test(quiet.scriptParts.body));
  const wild = buildTokenStory(
    normalizePool(poolRes({ reserve_in_usd: '118500', volume_usd: { m5: '1', h1: '1000', h6: '5000', h24: '4450000' } }), NOW),
    normalizeToken(tokenRes()),
    NOW
  );
  assert.match(wild.scriptParts.body, /sitting at \$118\.5K in liquidity with a massive \$4\.45M in 24-hour volume\./);
});

test('the hour clause follows the direction of the move', () => {
  const body = (h1, h24) =>
    buildTokenStory(
      normalizePool(poolRes({ price_change_percentage: { m5: '0', h1: String(h1), h6: '0', h24: String(h24) } }), NOW),
      normalizeToken(tokenRes()),
      NOW
    ).scriptParts.body;
  assert.match(body(1.5, 20), /still holding steady—up 1\.5% in the past hour/);
  assert.match(body(12, 20), /still climbing—up 12% in the past hour/);
  assert.match(body(-2, 20), /cooling slightly—down 2% in the past hour/);
  assert.match(body(-9, 20), /pulling back—down 9% in the past hour/);
  assert.match(body(3, -17), /Over the last 24 hours, TEST is down over 17%, though it’s bouncing—up 3% in the past hour/);
  assert.match(body(-3, -17), /still sliding—down 3% in the past hour/);
});

test('a flagged token never claims "no major red flags" and repeats the same number', () => {
  const pool = normalizePool(poolRes({ price_change_percentage: { m5: '1', h1: '5', h6: '900', h24: '7308.5' } }), NOW);
  const s = buildTokenStory(pool, normalizeToken(tokenRes()), NOW);
  assert.equal(s.verdict.tone, 'caution');
  assert.match(s.scriptParts.body, /TEST is up over 7,308%/);
  assert.match(
    s.scriptParts.takeaway,
    /There’s a red flag in the data we checked: an extreme price move—up over 7,308% in 24 hours—that’s worth verifying before you cover it\./
  );
  assert.match(s.scriptParts.takeaway, /“what to check before you ape in”/);
  assert.ok(!/no major red flags/i.test(s.script));
});

test('skip scripts list every red flag', () => {
  const pool = normalizePool(poolRes({ reserve_in_usd: '4000' }), NOW);
  const s = buildTokenStory(pool, normalizeToken(tokenRes({ mint_authority: 'yes' })), NOW);
  assert.equal(s.verdict.tone, 'skip');
  assert.match(
    s.scriptParts.takeaway,
    /^There are red flags in the data we checked: only \$4\.0K of liquidity; the mint authority is still active \(more supply can be created\)\./
  );
});

test('missing token data is admitted in the script', () => {
  const s = buildTokenStory(normalizePool(poolRes(), NOW), null, NOW);
  assert.match(s.scriptParts.takeaway, /only partial/);
});

test('market pulse script uses the same four-part template', () => {
  const pools = [normalizePool(poolRes(), NOW)];
  const stories = buildStories(pools, { MINT111: normalizeToken(tokenRes()) }, NOW);
  const p = stories[0].scriptParts;
  assert.equal(p.hook, 'Is Solana’s trending list worth making a video about today? Let’s look at the numbers.');
  assert.match(p.body, /^Right now, 1 pool is trending, and it is under 24 hours old\./);
  assert.match(p.outro, /Data powered by CoinGecko\.$/);
});

test('search results can skip the market pulse card', () => {
  const pools = [normalizePool(poolRes(), NOW)];
  const stories = buildStories(pools, { MINT111: normalizeToken(tokenRes()) }, NOW, { pulse: false });
  assert.equal(stories.length, 1);
  assert.equal(stories[0].type, 'token');
});

test('scriptify makes card phrases speakable', () => {
  assert.equal(scriptify('an extreme price move (+5238% in 24h)'), 'an extreme price move (up 5,238% in 24 hours)');
  assert.equal(scriptify('sells outnumber buys while the price is down 64% in 1h'), 'sells outnumber buys while the price is down 64% in 1 hour');
});

test('token name, symbol and image from the response fill in when token info is missing', () => {
  const included = indexIncluded({
    included: [{ id: 'solana_MINT111', type: 'token', attributes: { name: 'Test Coin', symbol: 'TEST', image_url: 'https://coin-images.coingecko.com/x.png' } }],
  });
  const pool = normalizePool(poolRes(), NOW, included);
  const s = buildTokenStory(pool, null, NOW);
  assert.equal(s.image, 'https://coin-images.coingecko.com/x.png');
  assert.equal(s.name, 'Test Coin');
  assert.equal(s.tokenAddress, 'MINT111');
});

test('placeholder image values are ignored', () => {
  assert.equal(cleanImg('missing.png'), null);
  assert.equal(cleanImg('http://insecure.example/a.png'), null);
  assert.equal(cleanImg(null), null);
  assert.equal(cleanImg('https://coin-images.coingecko.com/a.png'), 'https://coin-images.coingecko.com/a.png');
});
