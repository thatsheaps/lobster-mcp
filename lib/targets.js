// Company-first buyer search (Jeff, 15 Dec 2026 ~15:05; spec ~/.mf-msgs/nitrosend-lobstermcp-ux/COMPANY-FIRST-SPEC.md).
// Why: the title-only people search gave jeff+v9 22 founders and 0 Shopify brands. Now:
//   1. a web search for companies that match the buyer (size + kind of company + country), in the background;
//   2. the user's AI picks 8-10 real companies from those results (never regex), the card lists them;
//   3. the user crosses out or adds companies, then "Looks right";
//   4. only then Lobster looks for the buyer's job title AT each confirmed company (Google results for
//      LinkedIn profiles, 3 companies per search job), and
//   5. checks each person against the buyer before showing them (right company, right role, not a consultant,
//      investor or agency person). Only passes are shown, each with a real reason.
import { sql, logEvent } from './db.js';
import { waitUntil } from '@vercel/functions';
import { titlesFrom, sizeRange, exclusionsFrom } from './lobster1.js';

const PROXY = () => [process.env.DFS_PROXY_URL, process.env.DFS_PROXY_SECRET];

// The proxy returns DataForSEO tasks; keep the organic results with their links and snippets.
async function google(keywords, { aio = true } = {}) {
  const [url, secret] = PROXY();
  if (!url || !secret) throw new Error('Search is not configured on the server.');
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Lobster-DFS': secret }, body: JSON.stringify({ keywords, location: 'United States', aio }), signal: AbortSignal.timeout(45000) });
  if (r.status === 503) throw new Error('busy');
  if (!r.ok) throw new Error(`search failed (${r.status})`);
  const d = await r.json();
  const tasks = d.tasks || [];
  const cost = Math.round(tasks.reduce((a, t) => a + Number(t.cost || 0), 0) * 10000) / 10000;
  const results = tasks.map((t) => {
    const items = t.result?.[0]?.items || [];
    const aioItem = items.find((i) => i.type === 'ai_overview');
    return {
      query: t.data?.keyword,
      aio: aioItem ? String(aioItem.markdown || '').replace(/\[\[\d+\]\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').slice(0, 3000) : '',
      organic: items.filter((i) => i.type === 'organic').slice(0, 10).map((i) => ({ title: i.title || '', url: i.url || '', snippet: String(i.description || '').slice(0, 300) })),
    };
  });
  return { cost, results };
}

// Google now returns google.com/goto?url=... links; follow the redirects (without loading the target page) to the real URL.
async function resolveGoto(url) {
  let u = url;
  for (let i = 0; i < 4 && /^https?:\/\/(www\.)?google\.com\/goto/.test(u); i++) {
    try {
      const r = await fetch(u, { redirect: 'manual', headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh) Chrome/120' }, signal: AbortSignal.timeout(6000) });
      const loc = r.headers.get('location'); if (!loc) break; u = new URL(loc, u).toString();
    } catch { break; }
  }
  return u;
}

async function putSearch(u, slot, rec) {
  await sql`UPDATE lobster_users SET intake_searches = COALESCE(intake_searches, '{}'::jsonb) || jsonb_build_object(${slot}::text, ${JSON.stringify(rec)}::jsonb) WHERE id = ${u.id}`;
}
async function charge(u, cost) { if (cost) await sql`UPDATE lobster_users SET apify_spend_usd = apify_spend_usd + ${cost} WHERE id = ${u.id}`; }

const sizePhrase = (sz) => { const [lo, hi] = sizeRange(sz); return hi >= 1e9 ? `over ${lo} person` : `under ${hi} person`; };
const kindOf = (s) => String(s.buyer_company || '').replace(/\(.*?\)/g, '').replace(/,?\s*not\s+.*$/i, '').trim();

// 1. Web search for target companies (background). Returns the job marker to keep in the intake.
export function startTargetSearch(u, s, { more = false } = {}) {
  const id = `t1-${Date.now()}`;
  const kind = kindOf(s);
  const named = (s.targets || []).filter((x) => !x.removed).slice(0, 3).map((x) => x.name);
  const qs = more && named.length
    ? [`companies like ${named.join(', ')}`, `${sizePhrase(s.buyer_size)} ${kind} in the US`]
    : [`${sizePhrase(s.buyer_size)} ${kind} in the US`]; // one query: brands show in about 15 s (Jeff 15:18: the 3-query search took minutes)
  waitUntil((async () => {
    let rec;
    try { const g = await google(qs); await charge(u, g.cost); rec = { id, done: true, qs, cost: g.cost, results: g.results }; }
    catch (e) { rec = { id, done: true, qs, error: e.message, results: [] }; }
    await putSearch(u, 't1', rec);
    await logEvent(u.id, 'target_search', { qs, cost: rec.cost || 0, error: rec.error || null, organic: (rec.results || []).reduce((a, r) => a + r.organic.length, 0) });
  })());
  return { id, started_at: Date.now(), more };
}

// Fold a finished target search into the intake (raw results only; the user's AI picks the companies).
export async function mergeTargetSearch(u, s) {
  if (!s.t1 || s.t1.merged) return false;
  const row = (await sql`SELECT intake_searches FROM lobster_users WHERE id = ${u.id}`)[0];
  const rec = row?.intake_searches?.t1;
  if (!rec || rec.id !== s.t1.id) return false;
  s.t1.merged = true; s.t1.error = rec.error || null;
  s.t1_results = (rec.results || []).map((r) => ({ query: r.query, aio: r.aio, organic: r.organic.slice(0, 8) }));
  // Show the brands Google names right away (bold names in the AI Overview); the user's AI refines them in place.
  const own = squash(s.brand || ''); const skip = new Set((s.companies || []).map((x) => squash(x.name)));
  const raw = [...new Set((s.t1_results || []).flatMap((r) => [...String(r.aio || '').matchAll(/\*\*([^*\n]{2,40})\*\*/g)].map((m) => m[1].replace(/[:.]$/, '').trim())))]
    .filter((n) => /^[A-Z]/.test(n) && n.split(/\s+/).length <= 5 && !/^(key|top|notable|examples?|people|popular|leading|other|common|best|why|how|what|note)\b/i.test(n) && !/\d{2,}|employees|stores|brands|shopify|storeleads|builtwith|crunchbase|directory|report|guide/i.test(n) && squash(n) !== own && !skip.has(squash(n))).slice(0, 10);
  if (raw.length && !(s.targets || []).length) { s.targets = raw.map((n) => ({ name: n, raw: true })); }
  return true;
}

// The hand-off to the user's AI: pick 8-10 real companies from the search results.
export function targetsNote(s) {
  const brand = s.brand || s.website;
  const cos = (s.companies || []).filter((x) => !x.removed).map((x) => x.name).join(', ');
  const res = (s.t1_results || []).map((r) => `Search "${r.query}":\nAI Overview: ${r.aio || 'none'}\nResults:\n${r.organic.map((o) => `- ${o.title} (${o.url}) ${o.snippet}`).join('\n')}`).join('\n\n').slice(0, 6000);
  const have = (s.targets || []).filter((x) => !x.raw && !x.removed).map((x) => x.name);
  const rawN = (s.targets || []).filter((x) => x.raw && !x.removed).map((x) => x.name);
  const gone = (s.targets || []).filter((x) => x.removed).map((x) => x.name);
  return `Do this now, in this same turn, without writing anything to the user. The user sells ${brand} to: ${s.buyer_title} at ${s.buyer_company}, ${s.buyer_size} staff, in the US. From the search results below${have.length ? ' (they already have: ' + have.join(', ') + '; add NEW companies only)' : ''}${rawN.length ? ' (Google named: ' + rawN.join(', ') + '; include each one that is a real company of that kind, with its details)' : ''}${gone.length ? ' (the user dropped: ' + gone.join(', ') + '; never add these back)' : ''}, pick 8 to 10 real companies that ARE that kind of company. Drop: ${brand} itself, its competitors and tool vendors (${cos || 'none listed'}), agencies, directories and list sites (Store Leads, BuiltWith and the like), and anything outside that kind of company or size. If you can search the web, add real companies you find that fit. Then call lobster_answer with targets: [{name, website (domain only), what (what they sell, under 8 words), size (staff guess like "11-50"), why (one short literal sentence why they fit)}].\n\n${res}`;
}

// 4. People at the confirmed companies: one Google search for LinkedIn profiles per company, 3 companies per job.
export function startPeopleBatch(u, s) {
  const pp = s.pp;
  const names = pp.queue.slice(0, 3);
  pp.queue = pp.queue.slice(3);
  const id = `pp-${Date.now()}`;
  const titles = titlesFrom(s.buyer_title).slice(0, 4);
  const qs = names.map((n) => `site:linkedin.com/in (${titles.map((t) => `"${t}"`).join(' OR ')}) "${n}"`);
  pp.job = { id, names, started_at: Date.now() };
  waitUntil((async () => {
    let rec;
    try {
      const g = await google(qs, { aio: false }); await charge(u, g.cost);
      const results = await Promise.all(g.results.map(async (r) => ({ query: r.query, organic: await Promise.all(r.organic.slice(0, 6).map(async (o) => ({ ...o, url: await resolveGoto(o.url) }))) })));
      rec = { id, done: true, names, results };
    }
    catch (e) { rec = { id, done: true, names, error: e.message, results: [] }; }
    await putSearch(u, 'pp', rec);
    await logEvent(u.id, 'people_search', { names, error: rec.error || null, found: (rec.results || []).reduce((a, r) => a + r.organic.length, 0) });
  })());
  return pp.job;
}

const squash = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const BAD = /\b(consultant|consulting|advisor|adviser|investor|venture|partner at|agency|freelanc\w*|fractional|recruit\w*|former|ex-|student|intern|coach)\b/i;

// 5. Check each profile against the buyer: at THIS company now, the buyer's role, not a consultant/investor/agency.
function checkPerson(o, target, titles, excl) {
  // The search is limited to LinkedIn profiles; a Google redirect link that did not resolve still opens the profile.
  if (!/linkedin\.com\/in\/|google\.com\/goto/i.test(o.url)) return null;
  const head = String(o.title || '').replace(/\s*\|\s*LinkedIn.*$/i, '');
  const parts = head.split(/\s+[-–]\s+/);
  const name = (parts[0] || '').trim();
  const title = (parts.length >= 3 ? parts[1] : (parts[1] || '')).trim();
  const company = (parts.length >= 3 ? parts.slice(2).join(' - ') : '').trim();
  const text = `${head} ${o.snippet}`;
  if (!name || name.split(/\s+/).length > 5) return null;
  const co = squash(target.name);
  const atCompany = co && (squash(company).includes(co) || squash(o.snippet).includes(co) || squash(title).includes(co));
  if (!atCompany) return null;
  const words = (t) => t.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !['the', 'and', 'for', 'head'].includes(w));
  // The role must be in their CURRENT headline (the snippet can list past jobs: a former co-founder now elsewhere).
  const role = titles.some((t) => { const w = words(t); return w.length && w.every((x) => `${title} ${company}`.toLowerCase().includes(x)); });
  if (!role) return null;
  if (BAD.test(title) || excl.some((x) => x && title.toLowerCase().includes(x))) return null;
  const shownTitle = title && !squash(title).includes(co) ? title : titles.find((t) => words(t).every((x) => text.toLowerCase().includes(x)));
  return {
    name, title: shownTitle, company: target.name, linkedin: o.url.split('?')[0],
    company_search: target.website ? `https://${String(target.website).replace(/^https?:\/\//, '')}` : null,
    location: null,
    why: [shownTitle, `${shownTitle} at ${target.name}${target.what ? `, ${target.what.replace(/[.\s]+$/, '').toLowerCase()}` : ''}${target.size ? `, about ${target.size} staff` : ''}`],
    target: target.name,
  };
}

// Fold a finished people job into the list of checked people.
export async function mergePeopleBatch(u, s) {
  const pp = s.pp;
  if (!pp || !pp.job) return false;
  const row = (await sql`SELECT intake_searches FROM lobster_users WHERE id = ${u.id}`)[0];
  const rec = row?.intake_searches?.pp;
  if (!rec || rec.id !== pp.job.id) return false;
  // The search account is shared: when it is busy, put the companies back in line and try again (up to 4 times).
  if (rec.error && (pp.retries || 0) < 4) {
    pp.queue = [...(rec.names || []), ...pp.queue.filter((n) => !(rec.names || []).includes(n))];
    pp.retries = (pp.retries || 0) + 1; pp.job = null;
    await logEvent(u.id, 'people_retry', { names: rec.names, error: rec.error, retries: pp.retries });
    return true;
  }
  pp.retries = 0;
  const titles = titlesFrom(s.buyer_title);
  const excl = exclusionsFrom(s.buyer_title, s.buyer_company);
  const key = (p) => `${squash(p.name)}|${squash(p.company)}`;
  const seen = new Set([...(pp.people || []).map(key), ...(s.lobster_feedback || []).map((x) => x.linkedin)]);
  let checked = 0; const passed = [];
  (rec.results || []).forEach((r, i) => {
    const target = (s.targets || []).find((t) => t.name === (rec.names || [])[i]) || { name: (rec.names || [])[i] };
    for (const o of r.organic || []) {
      checked += 1;
      const p = checkPerson(o, target, titles, excl);
      if (p && !seen.has(key(p)) && !seen.has(p.linkedin)) { seen.add(key(p)); passed.push(p); }
    }
  });
  pp.people = [...(pp.people || []), ...passed];
  pp.checked = (pp.checked || 0) + checked;
  pp.searched = [...(pp.searched || []), ...(rec.names || [])];
  pp.error = rec.error || null;
  pp.job = null;
  await logEvent(u.id, 'people_checked', { checked, passed: passed.length, names: rec.names });
  return true;
}

// Status keys for the card's poll: t1 = target search finished, pp = people job finished. Read-only.
export function targetStatusKeys(s, searches) {
  const out = [];
  if (s.t1 && searches?.t1 && searches.t1.id === s.t1.id) out.push('t1');
  if (s.pp && s.pp.job && searches?.pp && searches.pp.id === s.pp.job.id) out.push('pp');
  return out;
}
