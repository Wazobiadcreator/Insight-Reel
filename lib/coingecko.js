// Thin CoinGecko Pro API client. The key is read from the server environment only.
// It is never sent to the browser and never written to any file.

const BASE = 'https://pro-api.coingecko.com/api/v3';

export class CoinGeckoError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export async function cg(path, params = {}) {
  const key = process.env.COINGECKO_API_KEY;
  if (!key) throw new CoinGeckoError('COINGECKO_API_KEY is not set on the server', 500);

  const url = new URL(BASE + path);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);

  const res = await fetch(url, { headers: { 'x-cg-pro-api-key': key, accept: 'application/json' } });
  if (!res.ok) {
    throw new CoinGeckoError(`CoinGecko responded ${res.status} for ${path}`, res.status);
  }
  return res.json();
}
