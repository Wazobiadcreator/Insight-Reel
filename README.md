# InsightReel

**Live Solana data turned into short stories people can read, watch and share.**

Most market tools show numbers. InsightReel answers three questions about each trending Solana token:

1. **What changed?**
2. **What does it usually signal?**
3. **Who should care?**

Built for the **Analytics track** of the Long Tail hackathon (Superteam x Coingecko API, 1-15 Dec 2026).

- Live app: _add your Vercel link here_
- Demo video: _add your link here_

## What you get

- **Story cards** for every trending Solana pool, each with a verdict: *Worth a video*, *Cover with caution* or *Skip*, and the reasons behind it.
- **Market pulse** card that summarises the whole trending set (how many pools are thin, how many are brand new, how many tokens still have an active mint authority).
- **Share cards**: one click downloads a 1080x1350 image with the headline, the insight and the key numbers.
- **Video script** per story, copied to the clipboard, ready to read for a 30-60 second video.
- **Story mode**: a full-screen 9:16 slideshow of every story that plays automatically. Screen-record it for X, Shorts or Reels.

## How Coingecko API is used

All data comes from the Coingecko API (Pro, Analyst plan). The data drives every sentence the app writes.

| Endpoint | Used for |
| --- | --- |
| `GET /onchain/networks/solana/trending_pools` (with `include=base_token,dex`) | The list of trending Solana pools: liquidity, 24h volume, price change over 5m/1h/6h/24h, buy and sell counts, pool age |
| `GET /onchain/networks/solana/tokens/{address}/info` | Safety and holder data per token: mint authority, freeze authority, holder count, top-10 holder share, GT score, GT Verified |

Up to 9 API calls are made per refresh (1 trending call and 8 token-info calls), cached on the server for 60 seconds.

Data is attributed as **"Data by Coingecko API"** in the page header, on every share card, in every script and on every story-mode slide.

## How Solana is used

InsightReel reads **Solana onchain data** (pools, tokens, holders and authorities on the `solana` network) through Coingecko's onchain endpoints. Each story links to the pool on GeckoTerminal.

## How the stories are written (and why you can trust them)

The story engine (`lib/stories.js`) is plain, deterministic code, with no AI-generated claims. Every sentence is assembled from numbers the API just returned. If data is missing, the card says **unknown** instead of guessing.

- **Volume spike**: last-hour volume compared with the pool's *own* hourly average over its life (up to 24h).
- **Risk flags**: liquidity under $10K or $50K, active mint authority, active freeze authority, top 10 holders owning 60% or more, GT score under 30, sells outnumbering buys while the price is down 30% or more.
- **Verdict**: two or more risk flags (or a severe flag with tiny liquidity) means *Skip*; one means *Cover with caution*; none means *Worth a video*.
- The "what it usually signals" text uses mechanical rules of thumb (for example, a small pool can be moved sharply by a few large trades). It does **not** make claims about historical outcomes.

InsightReel gives **content signals, not investment advice**.

## Run it

You need Node 20 or newer.

```bash
cp .env.example .env        # then put your Coingecko key in .env
node --env-file=.env dev-server.js
# open http://localhost:3000
```

### Deploy to Vercel (free)

1. Push this folder to a public GitHub repo.
2. On Vercel, choose **Add New Project** and import the repo.
3. Before deploying, open **Environment Variables** and add `COINGECKO_API_KEY` with your key.
4. Deploy. The key stays on the server (`api/stories.js`) and is never sent to the browser.

### Tests

```bash
npm test
```

The tests cover the story engine with synthetic fixtures shaped like Coingecko's documented responses. The fixtures are only used by the tests, never by the app.

## Project layout

```
api/stories.js     Server function: calls Coingecko, returns stories (key stays here)
lib/coingecko.js   Small API client
lib/stories.js     Story engine: normalise data, flag risks, write the three-part stories
public/index.html  The app (cards, share-card export, story mode)
test/              Unit tests
```

## Built during the hackathon

Everything in this repository was built from 1 Dec 2026 for the Long Tail hackathon. It is not based on a Builder Kit recipe.

## Limitations

- Covers trending Solana pools only (not perps, funding or TVL).
- Holder data from Coingecko is in beta and may be missing for some tokens.
- Verdicts are based on a handful of transparent rules and are not a guarantee of anything.

## License

MIT
