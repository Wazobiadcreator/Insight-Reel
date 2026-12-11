// GET /api/stories  ->  { stories: [...], updatedAt, source }
// Runs on the server so the CoinGecko key stays hidden.

import { cg, CoinGeckoError } from '../lib/coingecko.js';
import { normalizePool, normalizeToken, buildStories, indexIncluded } from '../lib/stories.js';

const MAX_POOLS = 8; // 1 trending call + up to 8 token-info calls per refresh
const TTL_MS = 60_000;

let cache = { at: 0, payload: null };

async function load() {
  const trending = await cg('/onchain/networks/solana/trending_pools', { include: 'base_token,dex' });
  const now = Date.now();
  const included = indexIncluded(trending);
  const pools = (trending.data || [])
    .map((r) => normalizePool(r, now, included))
    .filter((p) => p.tokenAddress)
    .slice(0, MAX_POOLS);

  const results = await Promise.allSettled(
    pools.map((p) => cg(`/onchain/networks/solana/tokens/${p.tokenAddress}/info`))
  );
  const tokensByAddress = {};
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      tokensByAddress[pools[i].tokenAddress] = normalizeToken(r.value?.data);
    }
  });

  return {
    stories: buildStories(pools, tokensByAddress, now),
    updatedAt: new Date(now).toISOString(),
    source: 'Data by Coingecko API',
    tokenInfoFailures: results.filter((r) => r.status === 'rejected').length,
  };
}

export default async function handler(req, res) {
  try {
    if (!cache.payload || Date.now() - cache.at > TTL_MS) {
      cache = { at: Date.now(), payload: await load() };
    }
    res.setHeader('Cache-Control', 's-maxage=60, stale-while-revalidate=120');
    res.status(200).json(cache.payload);
  } catch (err) {
    // Serve the last good result if CoinGecko hiccups (e.g. rate limit).
    if (cache.payload) {
      res.setHeader('Cache-Control', 's-maxage=15');
      return res.status(200).json({ ...cache.payload, stale: true });
    }
    const status = err instanceof CoinGeckoError ? err.status : 500;
    // The error message never contains the API key.
    res.status(status === 429 ? 429 : 500).json({ error: err.message || 'Unexpected error' });
  }
}
