// GET /api/search?q=<token name, symbol or Solana address>  ->  { query, stories, updatedAt, note }
// Runs on the server so the CoinGecko key stays hidden.

import { cg, CoinGeckoError } from '../lib/coingecko.js';
import { normalizeToken, buildStories } from '../lib/stories.js';
import { cleanQuery, validateQuery, pickPoolsFromSearch } from '../lib/search.js';

const MAX_TOKENS = 6; // 1 search call + up to 6 token-info calls per new search
const TTL_MS = 60_000;
const MAX_CACHE = 200;
const cache = new Map();

export default async function handler(req, res) {
  if (req.method && req.method !== 'GET') return res.status(405).json({ error: 'Use GET' });

  const q = cleanQuery(req.query?.q);
  const problem = validateQuery(q);
  if (problem) return res.status(400).json({ error: problem });

  const key = q.toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) {
    res.setHeader('Cache-Control', 's-maxage=60');
    return res.status(200).json(hit.payload);
  }

  try {
    const json = await cg('/onchain/search/pools', {
      query: q,
      network: 'solana',
      include: 'base_token,quote_token,dex',
    });
    const now = Date.now();
    const { pools, quoteOnly } = pickPoolsFromSearch(json, q, { max: MAX_TOKENS, now });

    const results = await Promise.allSettled(
      pools.map((p) => cg(`/onchain/networks/solana/tokens/${encodeURIComponent(p.tokenAddress)}/info`))
    );
    const tokensByAddress = {};
    results.forEach((r, i) => {
      if (r.status === 'fulfilled') tokensByAddress[pools[i].tokenAddress] = normalizeToken(r.value?.data);
    });

    const payload = {
      query: q,
      stories: buildStories(pools, tokensByAddress, now, { pulse: false }),
      updatedAt: new Date(now).toISOString(),
      source: 'Data by Coingecko API',
      note: quoteOnly
        ? 'That address only appears as the quote asset (like SOL or USDC) in Solana pools, so there is no story for it.'
        : null,
    };

    if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
    cache.set(key, { at: now, payload });
    res.setHeader('Cache-Control', 's-maxage=60');
    return res.status(200).json(payload);
  } catch (err) {
    const status = err instanceof CoinGeckoError ? err.status : 500;
    if (status === 429) {
      return res.status(429).json({ error: 'Too many searches right now. Wait a minute and try again.' });
    }
    return res.status(500).json({ error: 'Search failed. Please try again in a moment.' });
  }
}
