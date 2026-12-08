// Adjacent companies (Jeff, 8 Dec 15:36): when direct competitors are too small to yield Fishers, fish at companies
// with real sales teams that sell a DIFFERENT product to the SAME buyers. Found with Google AI Overviews via DataForSEO.
import { sql, logEvent } from './db.js';
import { googleWithAio } from './dfs.js';
import { squash, domainStem } from './footer.js';

const GENERIC = /offering|retailer|store|supermarket|grocer|amazon|instacart|walmart|target\b|costco|&|competitor|alternative|platform|software|tool|solution|service|provider|vendor|agenc|consult|firm|compan|option|categor|type|example|crm\b|marketing|sales|email|payment|ecommerce|retail|brand|product|customer|business|small|large|key|top|best|other|their|these|many|leading|popular|major|\d|[():]/i;

export async function findAdjacent(u, { icp, brand, exclude = [] }) {
  const who = String(icp || '').trim();
  const qs = who
    ? [`companies that sell to ${who}`, `${who} software vendors`, `best tools for ${who}`]
    : [`companies that sell to the same customers as ${brand}`, `${brand} customers also buy from`, `who sells to ${brand} customers`];
  const g = await googleWithAio(qs, 'United States');
  await sql`UPDATE lobster_users SET apify_spend_usd = apify_spend_usd + ${g.cost} WHERE id = ${u.id}`;
  const stem = domainStem(u.website);
  const skip = new Set([squash(brand), ...exclude.map(squash)]);
  const counts = new Map();
  for (const r of g.results) {
    const text = `${r.ai_overview || ''}`;
    for (const m of text.matchAll(/\*\*([^*]{2,40})\*\*/g)) {
      const n = m[1].replace(/[:.]$/, '').trim();
      const q = squash(n);
      if (!q || GENERIC.test(n) || n.split(/\s+/).length > 3 || skip.has(q) || (stem && q.includes(stem))) continue;
      counts.set(n, (counts.get(n) || 0) + 1);
    }
  }
  const companies = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n).slice(0, 10);
  await logEvent(u.id, 'adjacent_lookup', { icp: who || null, cost: g.cost, companies });
  return { icp: who || null, searched: qs, cost_usd: g.cost, companies, overviews: g.results.map((r) => ({ query: r.query, ai_overview: String(r.ai_overview || '').slice(0, 1200) })) };
}
