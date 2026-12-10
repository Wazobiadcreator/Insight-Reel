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

// ---------- normalisers ----------

// CoinGecko wraps resources as JSON:API ({id, type, attributes, relationships}).
export function normalizePool(res, now = Date.now()) {
  const a = res.attributes || {};
  const baseId = res.relationships?.base_token?.data?.id || '';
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
    imageUrl: a.image_url || null,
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

// ---------- story writing ----------

const joinList = (items) =>
  items.length <= 1 ? items.join('') : items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1];

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export function buildTokenStory(pool, token, now = Date.now()) {
  const { flags, verdict, derived } = analyze(pool, token);
  const sym = token?.symbol || pool.baseSymbol;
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

  const script = [
    `${sym}. ${verdict.label}.`,
    ...changed,
    signal,
    who,
    'Data by CoinGecko API.',
  ].join(' ');

  return {
    id: 'pool-' + pool.poolAddress,
    type: 'token',
    title: sym,
    name: token?.name || pool.name,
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
    script,
    image: token?.imageUrl || null,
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
    `${n} Solana pools are trending right now. ${newCount} of them are under 24 hours old.`,
    `The median pool holds ${fmtUsd(medLiq)} of liquidity, and ${thin} of ${n} hold less than $50K.`,
  ];
  if (checked > 0) changed.push(`${mintActive} of ${checked} tokens with authority data still have an active mint authority.`);
  if (mover) changed.push(`The biggest 24h mover is ${mover.story.title} at ${fmtPct(mover.pool.change.h24, 0)}.`);

  const signal =
    thin >= n / 2
      ? 'Rule of thumb: when most trending pools are this small, trending says more about attention than about depth. Check liquidity before trusting a headline number.'
      : 'Rule of thumb: most of the trending pools have meaningful liquidity right now, so chart moves are somewhat more likely to reflect real trading.';
  const who = `Creators picking topics: ${goes} ${goes === 1 ? 'looks' : 'look'} worth a video and ${skips} ${skips === 1 ? 'is' : 'are'} better used as ${skips === 1 ? 'a warning' : 'warnings'}. Open each card for the reasons.`;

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
    script: [changed.join(' '), signal, who, 'Data by CoinGecko API.'].join(' '),
    image: null,
    link: 'https://www.geckoterminal.com/solana/pools',
    generatedAt: new Date(now).toISOString(),
  };
}

export function buildStories(pools, tokensByAddress, now = Date.now()) {
  const items = pools.map((pool) => {
    const token = tokensByAddress[pool.tokenAddress] || null;
    return { pool, token, story: buildTokenStory(pool, token, now) };
  });
  const pulse = buildPulseStory(items, now);
  return [pulse, ...items.map((i) => i.story)].filter(Boolean);
}
