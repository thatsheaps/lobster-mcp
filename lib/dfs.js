// DataForSEO: Google organic results + the AI Overview, called server side with Jeff's account.
// Cost comes from each task's own `cost` field and is metered against the user's US$1 search credit.
const API = 'https://api.dataforseo.com/v3/serp/google/organic/live/advanced';

function auth() {
  const { DFS_LOGIN, DFS_PASSWORD } = process.env;
  if (!DFS_LOGIN || !DFS_PASSWORD) throw new Error('Search is not configured on the server.');
  return 'Basic ' + Buffer.from(`${DFS_LOGIN}:${DFS_PASSWORD}`).toString('base64');
}

const clean = (md) => String(md || '')
  .replace(/\[\[\d+\]\]\([^)]*\)/g, '')       // citation markers
  .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')    // links -> text
  .replace(/\s*\[Highlight (start|end)\]\s*/g, ' ')
  .replace(/\n{3,}/g, '\n\n').trim();

// Live endpoints take one task per request, so the queries run in parallel.
async function one(keyword, location, tries = 2) {
  const t0 = Date.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 45000);
  let r;
  try {
    r = await fetch(API, {
    signal: ctl.signal,
    method: 'POST',
    headers: { Authorization: auth(), 'Content-Type': 'application/json' },
    body: JSON.stringify([{ keyword, location_name: location, language_code: 'en', load_async_ai_overview: true, depth: 10 }]),
    });
  } catch (e) {
    return { cost: 0, out: { query: keyword, ok: false, error: 'Google search timed out' } };
  } finally { clearTimeout(timer); }
  if (!r.ok) return { cost: 0, out: { query: keyword, ok: false, error: `DataForSEO HTTP ${r.status}` } };
  const d = await r.json();
  const t = d.tasks?.[0] || {};
  const items = t.result?.[0]?.items || [];
  const aio = items.find((i) => i.type === 'ai_overview');
  // One retry for a failed task, only while there is time left in the tool call.
  if (t.status_code !== 20000 && tries > 1 && Date.now() - t0 < 20000) {
    const again = await one(keyword, location, tries - 1);
    again.cost += Number(t.cost || 0);
    return again;
  }
  return {
    cost: Number(t.cost || d.cost || 0),
    out: {
      query: keyword,
      ok: t.status_code === 20000,
      error: t.status_code === 20000 ? undefined : (t.status_message || d.status_message),
      ai_overview: aio ? clean(aio.markdown).slice(0, 3500) : null,
      organic: items.filter((i) => i.type === 'organic').slice(0, 10).map((i) => i.title),
      people_also_ask: items.filter((i) => i.type === 'people_also_ask').flatMap((i) => (i.items || []).map((q) => q.title)).slice(0, 6),
    },
  };
}

export async function googleWithAio(keywords, location = 'United States') {
  const all = await Promise.all(keywords.map((k) => one(k, location)));
  return { cost: Math.round(all.reduce((a, x) => a + x.cost, 0) * 10000) / 10000, results: all.map((x) => x.out) };
}
