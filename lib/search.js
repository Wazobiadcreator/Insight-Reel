// Pure helpers for the token search: clean and validate what the user typed, then pick the
// best pool for each token out of CoinGecko's /onchain/search/pools response.

import { indexIncluded, normalizePool } from './stories.js';

// Solana addresses are base58 strings of 32 to 44 characters.
export const isLikelyAddress = (q) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(q);

export function cleanQuery(raw) {
  return String(raw ?? '').normalize('NFKC').trim().replace(/^\$/, '').replace(/\s+/g, ' ');
}

// Returns an error message, or null when the query is fine.
export function validateQuery(q) {
  if (q.length < 2) return 'Type at least 2 characters.';
  if (q.length > 64) return 'That search is too long. Try a shorter name or the token address.';
  if (!/^[\p{L}\p{N} ._'’-]+$/u.test(q)) return 'Use letters, numbers or a token address.';
  return null;
}

const exactMatch = (pool, q) => {
  const sym = (pool.meta?.symbol || pool.baseSymbol || '').toLowerCase();
  const name = (pool.meta?.name || '').toLowerCase();
  return sym === q || name === q ? 1 : 0;
};

const matchesText = (pool, q) =>
  [pool.meta?.symbol, pool.meta?.name, pool.baseSymbol].some((v) => v && v.toLowerCase().includes(q));

// One pool per token (the one with the most liquidity), exact symbol or name matches first,
// then by liquidity. Only pools where the searched token is the main (base) asset are used,
// because the price moves in a pool describe its base token.
export function pickPoolsFromSearch(json, query, { max = 6, now = Date.now() } = {}) {
  const included = indexIncluded(json);
  const addr = isLikelyAddress(query) ? query : null;
  const q = query.toLowerCase();
  const best = new Map();
  let quoteOnly = false;

  for (const res of json?.data || []) {
    const baseId = res.relationships?.base_token?.data?.id || '';
    const quoteId = res.relationships?.quote_token?.data?.id || '';
    if (!baseId.startsWith('solana_')) continue;
    const pool = normalizePool(res, now, included);
    if (!pool.tokenAddress) continue;

    if (addr && pool.tokenAddress !== addr && pool.poolAddress !== addr) {
      if (quoteId === 'solana_' + addr) quoteOnly = true;
      continue;
    }
    const cur = best.get(pool.tokenAddress);
    if (!cur || (pool.liquidity ?? -1) > (cur.liquidity ?? -1)) best.set(pool.tokenAddress, pool);
  }

  // For a name or symbol search, keep tokens whose own name or symbol contains the text (a pool can
  // match only because its other side does). If nothing matches that way, show the closest results.
  let list = [...best.values()];
  if (!addr) {
    const matching = list.filter((p) => matchesText(p, q));
    if (matching.length) list = matching;
  }

  const pools = list
    .sort((a, b) => exactMatch(b, q) - exactMatch(a, q) || (b.liquidity ?? -1) - (a.liquidity ?? -1))
    .slice(0, max);

  return { pools, quoteOnly: Boolean(addr) && pools.length === 0 && quoteOnly };
}
