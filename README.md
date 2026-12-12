# InsightReel

**Live Solana data turned into short stories people can read, watch and share.**

Most market tools show numbers. InsightReel answers three questions about each trending Solana token:

1. **What changed?**
2. **What does it usually signal?**
3. **Who should care?**

Built for the **Analytics track** of the Long Tail hackathon (Superteam x Coingecko API, 1-15 Dec 2026).

- Live app: https://insight-reel-delta.vercel.app/
- Demo video: _add your link here_
## Screenshots

![Market pulse overview](Screenshot/1-overview.png.png)

![Token card](Screenshot/2-token-card.png.png)

![Share card](Screenshot/3-share-card.png.png)

![Story mode](Screenshot/4-story-mode.png.png)
## What you get

- **Search any token**: type a name, a symbol or paste a Solana contract address and get the same story card for it. Links like `/?q=bonk` work too.
- **Story cards** for every trending Solana pool, each with a verdict: *Worth a video*, *Cover with caution* or *Skip*, and the reasons behind it. Each card shows the token's image as used by Coingecko, its name and a short version of its address.
- **Market pulse** card that summarises the whole trending set (how many pools are thin, how many are brand new, how many tokens still have an active mint authority).
- **Share cards**: one click downloads a 1080x1350 image with the token image, the headline, the insight and the key numbers.
- **Video script** per story in four parts (Hook, Body, Takeaway, Outro), copied to the clipboard, ready to read for a 30-60 second video. Every number in it is the live number for that token.
- **Themes**: one icon button cycles warm, cool and dark. Your choice is remembered.
- **Story mode**: a full-screen 9:16 slideshow of every story that plays automatically. Screen-record it for X, Shorts or Reels.

## How Coingecko API is used

All data comes from the Coingecko API (Pro, Analyst plan). The data drives every sentence the app writes.

| Endpoint | Used for |
| --- | --- |
| `GET /onchain/networks/solana/trending_pools` (with `include=base_token,dex`) | The list of trending Solana pools: liquidity, 24h volume, price change over 5m/1h/6h/24h, buy and sell counts, pool age |
| `GET /onchain/networks/solana/tokens/{address}/info` | Safety and holder data per token: mint authority, freeze authority, holder count, top-10 holder share, GT score, GT Verified |
| `GET /onchain/search/pools` (with `network=solana`, `include=base_token,quote_token,dex`) | Token search by name, symbol or address. The `included` tokens also carry each token's name and image |

Up to 9 API calls are made per refresh (1 trending call and 8 token-info calls). A search makes up to 7 (1 search call and up to 6 token-info calls). Both are cached on the server for 60 seconds.

Token images come from Coingecko's own `image_url`. The browser shows them directly on the page. For the downloadable share card they are fetched through a small same-origin proxy (`api/img.js`) that only accepts `https` images from `coingecko.com` and `geckoterminal.com`, so the card can be exported as a PNG.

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
4. Deploy. The key stays on the server (`api/*.js`) and is never sent to the browser.

### Tests

```bash
npm test
```

The tests cover the story engine with synthetic fixtures shaped like Coingecko's documented responses. The fixtures are only used by the tests, never by the app.

## Project layout

```
api/stories.js     Server function: trending pools -> stories (key stays here)
api/search.js      Server function: search any Solana token -> stories
api/img.js         Image proxy for token images (Coingecko / GeckoTerminal hosts only)
lib/coingecko.js   Small API client
lib/stories.js     Story engine: normalise data, flag risks, write the stories and video scripts
lib/search.js      Search helpers: query checks, one pool per token, ranking
public/index.html  The app (search, cards, share-card export, story mode, theme toggle)
public/*.svg, *.png  Logo, favicon and social preview image
test/              Unit tests
```

## Built during the hackathon

Everything in this repository was built from 1 Dec 2026 for the Long Tail hackathon. It is not based on a Builder Kit recipe.

## Limitations

- Covers Solana tokens that have a pool on a tracked DEX (trending pools, or any token you search). Not perps, funding or TVL.
- Anyone can launch a token with any name, so a search can return look-alikes. The short address on each card helps you confirm you have the right one.
- Holder data from Coingecko is in beta and may be missing for some tokens.
- Verdicts are based on a handful of transparent rules and are not a guarantee of anything.

## License

MIT
