// One past trading day in 5-minute candles, for Replay a day. Free, no key.
// Yahoo's public chart feed is unofficial and only goes back about 60 days, so the page has a made-up day to fall back on.
async function candles(request) {
  const q = new URL(request.url).searchParams, s = (q.get('s') || '').toUpperCase(), d = q.get('d') || '';
  const reply = (status, body, keep) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': keep ? 'public, max-age=86400, s-maxage=604800' : 'no-store' } });
  if (request.method !== 'GET') return reply(405, { error: 'GET only' });
  const from = Date.parse(d + 'T00:00:00Z'), age = Date.now() - from;
  if (!/^[A-Z][A-Z0-9.-]{0,9}$/.test(s) || !/^\d{4}-\d\d-\d\d$/.test(d) || !(age > 864e5 && age < 59 * 864e5)) return reply(400, { error: 'Pick a symbol and a day in the last 8 weeks.' });
  try {
    const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(s)}?interval=5m&includePrePost=false&period1=${from / 1000}&period2=${from / 1000 + 86400}`, { headers: { 'user-agent': 'Mozilla/5.0', accept: 'application/json' } });
    if (!r.ok) return reply(502, { error: 'feed-' + r.status });
    const x = (await r.json())?.chart?.result?.[0], p = x?.indicators?.quote?.[0];
    const c = (x?.timestamp || []).map((t, i) => [t, p.open[i], p.high[i], p.low[i], p.close[i], p.volume[i] || 0]).filter((k) => k.slice(1, 5).every((v) => typeof v === 'number'));
    if (c.length < 30) return reply(404, { error: 'The market was closed that day.' });
    return reply(200, { s, d, c }, true);
  } catch { return reply(502, { error: 'feed' }); }
}
export const config = { runtime: 'edge' };
export default candles;
