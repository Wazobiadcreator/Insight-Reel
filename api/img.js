// GET /api/img?u=<https image url>
// Re-serves token logos from our own origin so the browser can draw them onto the share-card
// canvas (images from other sites would "taint" the canvas and block the PNG download).
// Locked down: https only, coingecko.com / geckoterminal.com hosts only, raster images only,
// 2 MB maximum, and every redirect hop is checked against the same allowlist.

const ALLOWED_DOMAINS = ['coingecko.com', 'geckoterminal.com'];
const ALLOWED_TYPES = /^image\/(png|jpe?g|webp|gif)$/;
const MAX_BYTES = 2_000_000;

export function isAllowedImageUrl(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
  const host = u.hostname.toLowerCase();
  return ALLOWED_DOMAINS.some((d) => host === d || host.endsWith('.' + d));
}

async function fetchAllowed(url, hops = 3) {
  for (let i = 0; i <= hops; i++) {
    if (!isAllowedImageUrl(url)) throw new Error('Image host not allowed');
    const r = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(6000),
      headers: { accept: 'image/png,image/jpeg,image/webp,image/gif' },
    });
    if (r.status >= 300 && r.status < 400) {
      const loc = r.headers.get('location');
      if (!loc) throw new Error('Bad redirect');
      url = new URL(loc, url).toString();
      continue;
    }
    return r;
  }
  throw new Error('Too many redirects');
}

export default async function handler(req, res) {
  const raw = req.query?.u;
  if (typeof raw !== 'string' || raw.length > 800 || !isAllowedImageUrl(raw)) {
    return res.status(400).json({ error: 'Image host not allowed' });
  }
  try {
    const r = await fetchAllowed(raw);
    if (!r.ok) return res.status(502).json({ error: 'Image not available' });

    const type = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!ALLOWED_TYPES.test(type)) return res.status(415).json({ error: 'Not a supported image type' });

    const declared = Number(r.headers.get('content-length') || 0);
    if (declared > MAX_BYTES) return res.status(413).json({ error: 'Image too large' });
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > MAX_BYTES) return res.status(413).json({ error: 'Image too large' });

    res.setHeader('Content-Type', type);
    res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=604800');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(buf);
  } catch {
    return res.status(502).json({ error: 'Could not fetch image' });
  }
}
