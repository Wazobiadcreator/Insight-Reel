// InsightReel story engine.
// Pure functions: raw CoinGecko onchain data in -> plain-language stories out.
// Every sentence is built from numbers returned by the API. Nothing is invented,
// and where data is missing the story says "unknown" instead of guessing.

const num = (v) => {
  const n = typeof v === 'string' ? parseFloat(v) : v;
  return Number.isFinite(n) ? n : null;
};

export const fmtUsd = (n) => {
  if (n == null) return 'n/a';
  const a = Math.abs(n);
  if (a >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
  if (a >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
  return '$' + n.toFixed(0);
};

export const fmtPct = (n, d = 1) =>
  n == null ? 'n/a' : (n > 0 ? '+' : '') + n.toFixed(d) + '%';

export const fmtAge = (hours) => {
  if (hours == null) return 'unknown age';
  if (hours < 1) return Math.max(1, Math.round(hours * 60)) + ' minutes old';
  if (hours < 48) return Math.floor(hours) + ' hours old';
  return Math.round(hours / 24) + ' days old';
};

const median = (arr) => {
  const a = arr.filter((x) => x != null).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
};

// Only https image links are accepted (GeckoTerminal returns "missing.png" for tokens without art).
export const cleanImg = (u) => (typeof u === 'string' && /^https:\/\//.test(u) ? u : null);

// Related resources ("included") come back as a flat list; index the tokens by id.
export function indexIncluded(json) {
  const map = {};
  for (const it of json?.included || []) {
    if (it && it.type === 'token' && it.id) map[it.id] = it.attributes || {};
  }
  return map;
}

// ---------- normalisers ----------

// CoinGecko wraps resources as JSON:API ({id, type, attributes, relationships}).
export function normalizePool(res, now = Date.now(), included = {}) {
  const a = res.attributes || {};
  const baseId = res.relationships?.base_token?.data?.id || '';
  const meta = included[baseId] || {};
  const dexId = res.relationships?.dex?.data?.id || null;
  const created = a.pool_created_at ? Date.parse(a.pool_created_at) : null;
  const tx = a.transactions || {};
  const h24 = tx.h24 || {};
  const h1 = tx.h1 || {};
  const [baseSymbol] = String(a.name || '').split(' / ');
  return {
    poolAddress: a.address || String(res.id || '').replace(/^solana_/, ''),
    name: a.name || 'Unknown pool',
    baseSymbol: (baseSymbol || '?').trim(),
    tokenAddress: baseId.replace(/^solana_/, '') || null,
    dex: dexId,
    ageHours: created ? Math.max(0, (now - created) / 36e5) : null,
    liquidity: num(a.reserve_in_usd),
    fdv: num(a.fdv_usd),
    marketCap: num(a.market_cap_usd),
    vol: {
      m5: num(a.volume_usd?.m5),
      h1: num(a.volume_usd?.h1),
      h6: num(a.volume_usd?.h6),
      h24: num(a.volume_usd?.h24),
    },
    change: {
      m5: num(a.price_change_percentage?.m5),
      h1: num(a.price_change_percentage?.h1),
      h6: num(a.price_change_percentage?.h6),
      h24: num(a.price_change_percentage?.h24),
    },
    tx24: {
      buys: num(h24.buys),
      sells: num(h24.sells),
      buyers: num(h24.buyers),
      sellers: num(h24.sellers),
    },
    tx1: { buys: num(h1.buys), sells: num(h1.sells) },
    meta: {
      name: meta.name || null,
      symbol: meta.symbol || null,
      imageUrl: cleanImg(meta.image_url),
      coingeckoId: meta.coingecko_coin_id || null,
    },
  };
}

const authority = (v) => (v === 'no' ? false : v === 'yes' ? true : null);

export function normalizeToken(res) {
  if (!res) return null;
  const a = res.attributes || res;
  const dist = a.holders?.distribution_percentage || {};
  return {
    name: a.name || null,
    symbol: a.symbol || null,
    imageUrl: cleanImg(a.image_url),
    gtScore: num(a.gt_score),
    gtVerified: a.gt_verified === true,
    holders: num(a.holders?.count),
    top10: num(dist.top_10),
    mintActive: authority(a.mint_authority),
    freezeActive: authority(a.freeze_authority),
    twitter: a.twitter_handle || null,
  };
}

// ---------- analysis ----------

export function analyze(pool, token) {
  const flags = [];
  const risk = (code, text) => flags.push({ type: 'risk', code, text });
  const hype = (code, text) => flags.push({ type: 'hype', code, text });

  const liq = pool.liquidity;
  if (liq != null && liq < 10000) risk('liq_tiny', `only ${fmtUsd(liq)} of liquidity`);
  else if (liq != null && liq < 50000) risk('liq_thin', `thin liquidity (${fmtUsd(liq)})`);

  if (token) {
    if (token.mintActive === true) risk('mint', 'the mint authority is still active (more supply can be created)');
    if (token.freezeActive === true) risk('freeze', 'the freeze authority is still active (wallets can be frozen)');
    if (token.top10 != null && token.top10 >= 60) risk('top10', `the top 10 holders own ${token.top10.toFixed(0)}% of supply`);
    if (token.gtScore != null && token.gtScore < 30) risk('gt', `a low GeckoTerminal score (${token.gtScore.toFixed(0)}/100)`);
  }

  const { buys, sells } = pool.tx24;
  const buyShare = buys != null && sells != null && buys + sells > 0 ? buys / (buys + sells) : null;
  if (buyShare != null && buyShare < 0.4 && (pool.change.h24 ?? 0) <= -30) {
    risk('dump', `sells outnumber buys while the price is down ${Math.abs(pool.change.h24).toFixed(0)}% in 24h`);
  }

  // Volume spike: last hour vs this pool's own hourly average over (up to) 24h.
  const effHours = pool.ageHours == null ? 24 : Math.min(24, Math.max(pool.ageHours, 1));
  const hourlyAvg = pool.vol.h24 != null ? pool.vol.h24 / effHours : null;
  const spike = hourlyAvg && pool.vol.h1 != null && effHours >= 2 ? pool.vol.h1 / hourlyAvg : null;
  if (spike != null && spike >= 2.5) hype('spike', `last-hour volume is ${spike.toFixed(1)}x its own hourly average`);

  const extreme = pool.change.h24 != null && (pool.change.h24 >= 500 || pool.change.h24 <= -90);
  if (extreme) {
    risk('extreme', `an extreme price move (${fmtPct(pool.change.h24, 0)} in 24h) that is worth verifying before you cover it`);
  }
  if (!extreme && pool.change.h24 != null && Math.abs(pool.change.h24) >= 25) {
    flags.push({
      type: pool.change.h24 > 0 ? 'hype' : 'note',
      code: 'move',
      text: `the price moved ${fmtPct(pool.change.h24, 0)} in 24h`,
    });
  }
  if (token?.gtVerified) hype('verified', 'it is GT Verified');
  if (pool.ageHours != null && pool.ageHours < 24) hype('new', 'the pool is under 24 hours old');

  const turnover = liq && pool.vol.h24 != null ? pool.vol.h24 / liq : null;
  if (turnover != null && turnover >= 20) {
    flags.push({ type: 'note', code: 'turnover', text: `24h volume is ${turnover.toFixed(0)}x the pool's liquidity` });
  }

  const risks = flags.filter((f) => f.type === 'risk');
  const severe = risks.some((r) => ['liq_tiny', 'mint', 'freeze'].includes(r.code));
  let verdict;
  if (risks.length >= 2 || (severe && risks.length >= 1 && liq != null && liq < 10000)) {
    verdict = { label: 'Skip', tone: 'skip' };
  } else if (risks.length === 1) {
    verdict = { label: 'Cover with caution', tone: 'caution' };
  } else {
    verdict = { label: 'Worth a video', tone: 'go' };
  }

  return { flags, verdict, derived: { buyShare, spike, turnover, hourlyAvg } };
}


// ---------- video script (the creator's own template) ----------
// Every script uses the same Hook / Body / Takeaway / Outro wording. Only the statistics,
// and the few words that must agree with them (up/down, brand-new, GT-verified, over/around),
// change. Every number comes from the API response.

const OUTRO =
  'Remember, this is just a content signal, not financial advice—always do your own research. Data powered by CoinGecko.';

const floorCommas = (n) => Math.floor(n).toLocaleString('en-US');
const pctOne = (n) => Math.abs(n).toFixed(1).replace(/\.0$/, '');

// "up over 8,075%": floored so "over" is always true. Under 1% we show one decimal instead.
function bigMove(n) {
  const dir = n >= 0 ? 'up' : 'down';
  const a = Math.abs(n);
  return a < 1 ? `${dir} ${pctOne(n)}%` : `${dir} over ${floorCommas(a)}%`;
}

// "...and it's still holding steady—up 1.5% in the past hour": the wording follows the direction.
function hourClause(h24, h1) {
  if (h1 == null) return '';
  const a = pctOne(h1);
  if (Math.abs(h1) < 0.05) return ', and it’s flat over the past hour';
  if (h1 > 0) {
    if (h24 < 0) return `, though it’s bouncing—up ${a}% in the past hour`;
    return h1 >= 5
      ? `, and it’s still climbing—up ${a}% in the past hour`
      : `, and it’s still holding steady—up ${a}% in the past hour`;
  }
  if (h24 < 0) return `, and it’s still sliding—down ${a}% in the past hour`;
  return h1 > -5
    ? `, though it’s cooling slightly—down ${a}% in the past hour`
    : `, though it’s pulling back—down ${a}% in the past hour`;
}

const withCommas = (n) => {
  const v = parseFloat(String(n).replace(/,/g, ''));
  return v >= 1000 ? Math.floor(v).toLocaleString('en-US') : String(n);
};

// Card phrases ("+5238%", "24h") become the way you would say them.
export const scriptify = (t) =>
  String(t)
    .replace(/\+(\d[\d,.]*)%/g, (m, n) => `up ${withCommas(n)}%`)
    .replace(/-(\d[\d,.]*)%/g, (m, n) => `down ${withCommas(n)}%`)
    .replace(/\b(\d+)h\b/g, (m, n) => (n === '1' ? '1 hour' : `${n} hours`));

// "It's trading in a brand-new, GT-verified pool that's under 24 hours old, sitting at $118.5K in
// liquidity with a massive $4.45M in 24-hour volume."
function poolSentence(pool, token) {
  const isNew = pool.ageHours != null && pool.ageHours < 24;
  const adj = [isNew ? 'brand-new' : null, token?.gtVerified ? 'GT-verified' : null].filter(Boolean).join(', ');
  let age = '';
  if (pool.ageHours != null) {
    if (isNew) age = ' that’s under 24 hours old';
    else if (pool.ageHours < 48) age = ' that’s about a day old';
    else age = ` that’s ${Math.round(pool.ageHours / 24)} days old`;
  }
  const liq = pool.liquidity != null ? `, sitting at ${fmtUsd(pool.liquidity)} in liquidity` : '';
  const turnover = pool.liquidity && pool.vol.h24 != null ? pool.vol.h24 / pool.liquidity : null;
  const vol =
    pool.vol.h24 != null
      ? ` with ${turnover != null && turnover >= 10 ? 'a massive ' : ''}${fmtUsd(pool.vol.h24)} in 24-hour volume`
      : '';
  return `It’s trading in a ${adj ? adj + ' ' : ''}pool${age}${liq}${vol}.`;
}

// "Out of more than 91,000 trades, 55% have been buys—over 50,000 buys compared to around 41,000 sells."
function tradesSentence(pool) {
  const { buys, sells } = pool.tx24;
  if (buys == null || sells == null || buys + sells <= 0) return '';
  const total = buys + sells;
  const pct = Math.round((buys / total) * 100);
  const step = total >= 10000 ? 1000 : total >= 1000 ? 100 : 0;
  if (!step) return `Out of ${total} trades, ${pct}% have been buys—${buys} buys compared to ${sells} sells.`;
  const fl = (n) => (Math.floor(n / step) * step).toLocaleString('en-US');
  const rd = (n) => (Math.round(n / step) * step).toLocaleString('en-US');
  const buyTxt = Math.floor(buys / step) >= 1 ? `over ${fl(buys)}` : String(buys);
  const sellTxt = Math.round(sells / step) >= 1 ? `around ${rd(sells)}` : String(sells);
  return `Out of more than ${fl(total)} trades, ${pct}% have been buys—${buyTxt} buys compared to ${sellTxt} sells.`;
}

function riskForScript(f, pool) {
  if (f.code === 'extreme') {
    return `an extreme price move—${bigMove(pool.change.h24)} in 24 hours—that’s worth verifying before you cover it`;
  }
  return scriptify(f.text);
}

function takeawayText({ verdict, flags, pool, token }) {
  const risks = flags.filter((f) => f.type === 'risk').map((f) => riskForScript(f, pool));
  const isNew = pool.ageHours != null && pool.ageHours < 24;
  const surge = pool.change.h24 != null && pool.change.h24 >= 25;
  let t;
  if (verdict.tone === 'go') {
    t =
      `There are no major red flags in the data we checked, and ${isNew && surge ? 'massive early surges like this tend' : 'activity like this tends'} to pull a lot of eyes. ` +
      'If you’re a creator looking for a topic with real on-chain activity behind it, this one is worth putting on your radar.';
  } else if (verdict.tone === 'caution') {
    t =
      `There’s a red flag in the data we checked: ${risks[0]}. ` +
      'Moves like this tend to pull a lot of eyes, so if you cover it, frame it as “what to check before you ape in”—not as a recommendation.';
  } else {
    t =
      `${risks.length === 1 ? 'There’s a red flag' : 'There are red flags'} in the data we checked: ${risks.join('; ')}. ` +
      'This one works better as a warning than a recommendation, so show people what to check before they go near it.';
  }
  if (!token) t += ' We couldn’t pull this token’s safety data, so this read is only partial.';
  return t;
}

function assembleScript(parts) {
  const text = `Hook: ${parts.hook}\n\nBody: ${parts.body}\n\nTakeaway: ${parts.takeaway}\n\nOutro: ${parts.outro}`;
  const words = Object.values(parts).join(' ').split(/\s+/).filter(Boolean).length;
  return { text, parts, seconds: Math.max(5, Math.round(words / 2.5)) }; // ~150 words per minute
}

function buildTokenScript({ sym, pool, token, verdict, flags }) {
  const { h1, h24 } = pool.change;
  const body = [];
  if (h24 != null) body.push(`Over the last 24 hours, ${sym} is ${bigMove(h24)}${hourClause(h24, h1)}.`);
  body.push(poolSentence(pool, token));
  const trades = tradesSentence(pool);
  if (trades) body.push(trades);
  return assembleScript({
    hook: `Is ${sym} worth making a video about today? Let’s look at the numbers.`,
    body: body.join(' '),
    takeaway: takeawayText({ verdict, flags, pool, token }),
    outro: OUTRO,
  });
}

// ---------- story writing ----------

const joinList = (items) =>
  items.length <= 1 ? items.join('') : items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1];

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export function buildTokenStory(pool, token, now = Date.now()) {
  const { flags, verdict, derived } = analyze(pool, token);
  const sym = token?.symbol || pool.meta?.symbol || pool.baseSymbol;
  const risks = flags.filter((f) => f.type === 'risk');
  const hypes = flags.filter((f) => f.type === 'hype');

  // WHAT CHANGED: facts straight from the pool data.
  const changed = [];
  if (pool.change.h24 != null) {
    changed.push(`${sym} is ${fmtPct(pool.change.h24)} over 24h${pool.change.h1 != null ? ` (${fmtPct(pool.change.h1)} in the last hour)` : ''}.`);
  }
  changed.push(
    `It trades in a pool with ${fmtUsd(pool.liquidity)} of liquidity and ${fmtUsd(pool.vol.h24)} of 24h volume, and the pool is ${fmtAge(pool.ageHours)}.`
  );
  if (derived.spike != null && derived.spike >= 2.5) {
    changed.push(`Volume is accelerating: the last hour ran at ${derived.spike.toFixed(1)}x this pool's own hourly average.`);
  } else if (derived.buyShare != null) {
    changed.push(`${(derived.buyShare * 100).toFixed(0)}% of 24h trades were buys (${pool.tx24.buys.toLocaleString('en-US')} buys vs ${pool.tx24.sells.toLocaleString('en-US')} sells).`);
  }

  // WHAT IT USUALLY SIGNALS: rules of thumb tied to measured facts, no historical claims.
  let signal;
  const standing = flags.filter((f) => f.type !== 'risk');
  if (risks.length) {
    signal =
      (risks.length > 1 ? 'Warning signs in the data: ' : 'Warning sign in the data: ') +
      risks.map((r) => r.text).join('; ') + '. ' +
      (pool.liquidity != null && pool.liquidity < 50000
        ? 'Rule of thumb: in a small pool, a few large trades can move the price sharply in either direction, so a big chart move says little about real demand.'
        : 'Rule of thumb: treat any hype around it with extra care.');
  } else if (standing.length) {
    signal =
      'Standing out: ' + standing.map((h) => h.text).join('; ') + '. ' +
      'Rule of thumb: with no major red flags in the data we checked, activity like this tends to pull attention, which makes it a reasonable topic.';
  } else {
    signal = 'Nothing unusual stands out in the numbers we checked. Rule of thumb: a quiet profile like this is rarely a reason to make content on its own.';
  }
  if (!token) signal += ' We could not fetch this token\'s safety data, so the verdict only reflects pool numbers.';
  else if (token.mintActive === null || token.freezeActive === null) signal += ' Authority status was not available for this token.';

  // WHO SHOULD CARE
  let who;
  if (verdict.tone === 'go') {
    who = 'Creators looking for a topic with real activity behind it. Viewers should still do their own research: this is a content signal, not investment advice.';
  } else if (verdict.tone === 'caution') {
    who = 'Creators can cover it as a "what to check before you ape in" explainer. Anyone thinking of trading it should verify the flagged risk first.';
  } else {
    who = 'Best used as a warning example, not a recommendation. Anyone seeing hype around it should check the flagged risks before doing anything.';
  }

  const facts = [
    { k: 'Liquidity', v: fmtUsd(pool.liquidity) },
    { k: '24h volume', v: fmtUsd(pool.vol.h24) },
    { k: 'Pool age', v: fmtAge(pool.ageHours).replace(' old', '') },
    { k: 'Holders', v: token?.holders != null ? Math.round(token.holders).toLocaleString('en-US') : 'unknown' },
    { k: 'Top 10 own', v: token?.top10 != null ? token.top10.toFixed(0) + '%' : 'unknown' },
    { k: 'Mint auth.', v: token?.mintActive == null ? 'unknown' : token.mintActive ? 'ACTIVE' : 'renounced' },
    { k: 'Freeze auth.', v: token?.freezeActive == null ? 'unknown' : token.freezeActive ? 'ACTIVE' : 'renounced' },
    { k: 'GT score', v: token?.gtScore != null ? token.gtScore.toFixed(0) + '/100' : 'unknown' },
  ];

  const headline =
    pool.change.h24 != null
      ? `${sym}: ${fmtPct(pool.change.h24, 0)} in 24h on ${fmtUsd(pool.liquidity)} of liquidity`
      : `${sym}: ${fmtUsd(pool.liquidity)} of liquidity, ${fmtAge(pool.ageHours)}`;

  const sc = buildTokenScript({ sym, pool, token, verdict, flags, derived });

  return {
    id: 'pool-' + pool.poolAddress,
    type: 'token',
    title: sym,
    symbol: sym,
    tokenAddress: pool.tokenAddress,
    name: token?.name || pool.meta?.name || pool.name,
    verdict,
    headline,
    changed,
    signal,
    who,
    facts,
    bars: [
      { k: '5m', v: pool.change.m5 },
      { k: '1h', v: pool.change.h1 },
      { k: '6h', v: pool.change.h6 },
      { k: '24h', v: pool.change.h24 },
    ],
    flags: flags.map((f) => ({ type: f.type, text: cap(f.text) })),
    script: sc.text,
    scriptParts: sc.parts,
    scriptSeconds: sc.seconds,
    image: token?.imageUrl || pool.meta?.imageUrl || null,
    link: `https://www.geckoterminal.com/solana/pools/${pool.poolAddress}`,
    generatedAt: new Date(now).toISOString(),
  };
}

// An opening "market pulse" story computed across the whole set.
export function buildPulseStory(items, now = Date.now()) {
  const n = items.length;
  if (!n) return null;
  const newCount = items.filter((i) => i.pool.ageHours != null && i.pool.ageHours < 24).length;
  const thin = items.filter((i) => i.pool.liquidity != null && i.pool.liquidity < 50000).length;
  const mintActive = items.filter((i) => i.token?.mintActive === true).length;
  const checked = items.filter((i) => i.token?.mintActive != null).length;
  const medLiq = median(items.map((i) => i.pool.liquidity));
  const skips = items.filter((i) => i.story.verdict.tone === 'skip').length;
  const goes = items.filter((i) => i.story.verdict.tone === 'go').length;
  const mover = [...items]
    .filter((i) => i.pool.change.h24 != null)
    .sort((a, b) => Math.abs(b.pool.change.h24) - Math.abs(a.pool.change.h24))[0];

  const changed = [
    `${n} Solana ${n === 1 ? 'pool is' : 'pools are'} trending right now. ${n === 1 ? (newCount ? 'It is' : 'It is not') : newCount + ' of them are'} under 24 hours old.`,
    `The median pool holds ${fmtUsd(medLiq)} of liquidity, and ${thin} of ${n} hold less than $50K.`,
  ];
  if (checked > 0) changed.push(`${mintActive} of ${checked} tokens with authority data still have an active mint authority.`);
  if (mover) changed.push(`The biggest 24h mover is ${mover.story.title} at ${fmtPct(mover.pool.change.h24, 0)}.`);

  const signal =
    thin >= n / 2
      ? 'Rule of thumb: when most trending pools are this small, trending says more about attention than about depth. Check liquidity before trusting a headline number.'
      : 'Rule of thumb: most of the trending pools have meaningful liquidity right now, so chart moves are somewhat more likely to reflect real trading.';
  const who = `Creators picking topics: ${goes} ${goes === 1 ? 'looks' : 'look'} worth a video and ${skips} ${skips === 1 ? 'is' : 'are'} better used as ${skips === 1 ? 'a warning' : 'warnings'}. Open each card for the reasons.`;

  const pulseScript = assembleScript({
    hook: 'Is Solana’s trending list worth making a video about today? Let’s look at the numbers.',
    body:
      `Right now, ${n} ${n === 1 ? 'pool is' : 'pools are'} trending, and ${n === 1 ? (newCount ? 'it is' : 'it is not') : newCount + ' of them are'} under 24 hours old. ` +
      `The median pool holds ${fmtUsd(medLiq)} in liquidity, and ${thin} of ${n} sit below $50K.` +
      (checked > 0 ? ` ${mintActive} of ${checked} tokens we could check still have an active mint authority—meaning more supply can be created.` : '') +
      (mover ? ` The biggest mover over 24 hours is ${mover.story.title}, ${bigMove(mover.pool.change.h24)}.` : ''),
    takeaway:
      (thin >= n / 2
        ? 'When most trending pools are this small, trending tells you about attention, not depth—so check liquidity before you trust a headline number.'
        : 'Most trending pools have real liquidity right now, so these moves are a bit more likely to reflect real trading.') +
      ` ${goes} ${goes === 1 ? 'looks' : 'look'} worth a video, and ${skips} ${skips === 1 ? 'works' : 'work'} better as ${skips === 1 ? 'a warning' : 'warnings'}.`,
    outro: OUTRO,
  });

  return {
    id: 'pulse',
    type: 'pulse',
    title: 'Market pulse',
    name: 'Trending on Solana',
    verdict: { label: 'Overview', tone: 'info' },
    headline: `${n} trending Solana pools: ${thin} thin, ${newCount} brand new`,
    changed,
    signal,
    who,
    facts: [
      { k: 'Pools checked', v: String(n) },
      { k: 'Under 24h old', v: String(newCount) },
      { k: 'Under $50K liquidity', v: String(thin) },
      { k: 'Median liquidity', v: fmtUsd(medLiq) },
    ],
    bars: [],
    flags: [],
    script: pulseScript.text,
    scriptParts: pulseScript.parts,
    scriptSeconds: pulseScript.seconds,
    image: null,
    link: 'https://www.geckoterminal.com/solana/pools',
    generatedAt: new Date(now).toISOString(),
  };
}

export function buildStories(pools, tokensByAddress, now = Date.now(), { pulse: withPulse = true } = {}) {
  const items = pools.map((pool) => {
    const token = tokensByAddress[pool.tokenAddress] || null;
    return { pool, token, story: buildTokenStory(pool, token, now) };
  });
  const pulse = withPulse ? buildPulseStory(items, now) : null;
  return [pulse, ...items.map((i) => i.story)].filter(Boolean);
}
