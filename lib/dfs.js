// DataForSEO: Google organic results + the AI Overview. Calls go through the mainframe proxy
// (~/.local/lobster-dfs-proxy/server.py via Tailscale Funnel) so they run under the account-wide
// dfs-account.lock, as house rules require. Cost comes from each task's `cost` and is metered
// against the user's US$1 search credit.
const clean = (md) => String(md || '')
  .replace(/\[\[\d+\]\]\([^)]*\)/g, '')       // citation markers
  .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')    // links -> text
  .replace(/\s*\[Highlight (start|end)\]\s*/g, ' ')
  .replace(/\n{3,}/g, '\n\n').trim();

function parse(t) {
  const items = t.result?.[0]?.items || [];
  const aio = items.find((i) => i.type === 'ai_overview');
  return {
    query: t.data?.keyword,
    ok: t.status_code === 20000,
    error: t.status_code === 20000 ? undefined : t.status_message,
    ai_overview: aio ? clean(aio.markdown).slice(0, 3500) : null,
    organic: items.filter((i) => i.type === 'organic').slice(0, 10).map((i) => i.title),
    people_also_ask: items.filter((i) => i.type === 'people_also_ask').flatMap((i) => (i.items || []).map((q) => q.title)).slice(0, 6),
  };
}

export async function googleWithAio(keywords, location = 'United States') {
  const { DFS_PROXY_URL, DFS_PROXY_SECRET } = process.env;
  if (!DFS_PROXY_URL || !DFS_PROXY_SECRET) throw new Error('Search is not configured on the server.');
  // Lobster's own searches share one account lock (the buyer and competitor searches start together),
  // so a busy reply is usually Lobster waiting on itself: try again while the call still has time.
  const t0 = Date.now(); const budget = 75000; let r;
  for (;;) {
    const left = budget - (Date.now() - t0);
    try {
      r = await fetch(DFS_PROXY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Lobster-DFS': DFS_PROXY_SECRET },
        body: JSON.stringify({ keywords, location }),
        signal: AbortSignal.timeout(Math.max(5000, Math.min(55000, left))),
      });
    } catch { throw new Error('Google search timed out. Try again in a minute.'); }
    if (r.status !== 503 || budget - (Date.now() - t0) < 25000) break;
    await new Promise((ok) => setTimeout(ok, 1500));
  }
  if (r.status === 503) throw new Error('Google search is busy with another job. Try again in a minute.');
  if (!r.ok) throw new Error(`Google search failed (${r.status}).`);
  const d = await r.json();
  const tasks = d.tasks || [];
  const cost = Math.round(tasks.reduce((a, t) => a + Number(t.cost || 0), 0) * 10000) / 10000;
  return { cost, results: tasks.map(parse) };
}
