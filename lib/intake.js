// Stage 1 intake (Jeff, 15 Dec 2026): a new user picks a route (Fishers or Lobsters), then answers one
// question per message until they confirm who their buyer is and which companies sell to that buyer.
// Companies come back as cards with a match confidence that starts low and rises as the user fills in
// and confirms details. No model runs here: the server keeps state, the user's AI does the talking.
import { sql, logEvent } from './db.js';
import { googleWithAio } from './dfs.js';
import { websiteBrand, squash, domainStem, siteHost } from './footer.js';
import { waitUntil } from '@vercel/functions';

const ROUTES = {
  fishers: { label: 'Fishers (warm intros)', short: 'Fishers' },
  lobsters: { label: 'Lobsters (direct discovery calls)', short: 'Lobsters' },
};

export const WELCOME = `**Lobster MCP gets you sales calls with your exact buyer.** Two routes:

**🎣 Fishers: warm intros.** We find people who used to sell for your competitors, and you pay them to introduce you to buyers they know. Expect 2-3 weeks of calls and more spend up front, but intros close best. Pick this if you're 90% sure who your buyer is and the product is solid.

**🦞 Lobsters: direct discovery calls.** We find your buyers and offer each a gift card (around $100) for 30 minutes. Calls start this week. Close rates are lower, but you learn fast. Pick this if the product is early or you're still working out exactly who buys.

Which route? You can switch later.`;

const STEPS = ['route', 'website', 'buyer_title', 'buyer_company', 'buyer_size', 'confirm_buyer', 'companies', 'confirm_companies'];

const QUESTION = {
  route: 'Which route: Fishers or Lobsters?',
  website: "What's your product's website?",
  buyer_title: 'Who buys it? Their job title, for example "Head of Marketing".',
  buyer_company: 'What kind of company do they work at? For example "B2B SaaS" or "online marketplaces".',
  buyer_size: 'Roughly how many staff do those companies have? For example "10-100".',
  confirm_buyer: 'Is that your buyer? Yes, or tell me what to change.',
  companies: 'Searching for companies that sell to that buyer.',
  confirm_companies: 'Which of these sell to your buyer? Remove any that don\'t, and add any I missed. Say "looks right" when done.',
};

const shortSentence = (t, n = 110) => { const x = String(t).replace(/\s+/g, ' ').trim(); const dot = x.search(/[.!?](\s|$)/); const one = dot > 20 ? x.slice(0, dot + 1) : x; return one.length <= n ? one : `${one.slice(0, one.lastIndexOf(' ', n))}…`; };
const clip = (s, n = 80) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const st = (u) => ({ companies: [], ...(u.intake || {}) });

function nextStep(s) {
  if (!s.route) return 'route';
  if (!s.website) return 'website';
  if (!s.buyer_title) return 'buyer_title';
  if (!s.buyer_company) return 'buyer_company';
  if (!s.buyer_size) return 'buyer_size';
  if (!s.buyer_confirmed) return 'confirm_buyer';
  if (!s.search2_done) return 'companies';
  if (!s.companies_confirmed) return 'confirm_companies';
  return 'done';
}

// How sure Lobster MCP is about the user's buyer (0-100). Starts low, rises with each answer.
export function profileConfidence(s) {
  let c = 5;
  if (s.website) c += 10;
  if (s.product_line) c += 5;
  if (s.buyer_title) c += 15;
  if (s.buyer_company) c += 15;
  if (s.buyer_size) c += 10;
  if (s.buyer_confirmed) c += 10;
  const kept = (s.companies || []).filter((x) => !x.removed);
  if (kept.some((x) => x.confirmed)) c += 10;
  if (s.companies_confirmed) c += 15;
  return Math.min(100, c);
}

// A company's match: evidence from Google's AI answers, capped by how well we know the buyer, then
// set by the user. Confirmed by the user = 95; added by the user = 90.
function companyConfidence(x, s) {
  if (x.removed) return 0;
  if (x.confirmed) return 95;
  if (x.added) return 90;
  const evidence = Math.min(30, 10 + 5 * (x.mentions || 1));
  const known = (s.buyer_title ? 5 : 0) + (s.buyer_company ? 10 : 0) + (s.buyer_size ? 5 : 0) + (s.buyer_confirmed ? 15 : 0);
  return Math.min(70, evidence + known);
}

const bar = (p) => { const n = Math.round(p / 20); return '🟩'.repeat(n) + '⬜'.repeat(5 - n); };

export function card(x, i, s) {
  const p = companyConfidence(x, s);
  const why = x.confirmed ? 'you confirmed it' : x.added ? 'you added it' : `named in ${x.mentions || 1} of ${s.searches || 2} Google AI answers`;
  return `> **${i + 1}. ${x.name}**${x.site ? ` · ${x.site}` : ''}\n> ${x.about ? clip(x.about, 140) : 'Sells to the same buyer'}\n> Match ${bar(p)} **${p}%** · ${why}`;
}

function buyerCard(s) {
  const p = profileConfidence(s);
  return `> **Your buyer**\n> ${s.buyer_title || '?'} at ${s.buyer_company || '?'}, ${s.buyer_size || '?'} staff\n> Product: ${s.product_line || s.brand || s.website || '?'}\n> Route: ${s.route ? ROUTES[s.route].label : 'not chosen'}\n> Confidence ${bar(p)} **${p}%**`;
}

// Names bolded in Google's AI Overviews, with the sentence after each as its description.
export function aioCompanies(results, ownBrand, website) {
  const own = squash(ownBrand), stem = domainStem(website || '');
  const found = new Map();
  for (const r of results || []) {
    const t = String(r.ai_overview || '');
    const seen = new Set();
    for (const m of t.matchAll(/\*\*([^*]{2,40})\*\*\s*[:\-–—]?\s*([^\n*]{0,200})/g)) for (const n0 of m[1].split(/\s+(?:&|and)\s+|\s*\/\s*/)) {
      const n = n0.replace(/[:.]$/, '').trim();
      const q = squash(n);
      if (!q || q === own || (stem && (q.includes(stem) || stem.includes(q)))) continue;
      if (n.split(/\s+/).slice(1).some((w) => /^[a-z]/.test(w))) continue; // "Primary use case" = a heading, not a brand
      if (!/^[A-Z0-9][A-Za-z0-9 .&'+-]*$/.test(n) || /\b(mcp|api|apis|workflows?|server|integrations?|automation|crm|sms|newsletters?|analytics|ecommerce|b2b|saas|startups?|teams?|control|built-in|marketplaces?)$/i.test(n.split(/\s+/)[0])) continue;
      if (/competitor|alternative|platform|software|tool|email|marketing|developer|ai\b|advisors|agencies|consultan|firms|freelanc|providers|services|solutions|options|focused|pricing|features|best|key|why|[()]/i.test(n) || n.split(/\s+/).length > 4 || (/\s/.test(n) && n === n.toLowerCase())) continue;
      const e = found.get(q) || { name: n, mentions: 0, about: '' };
      if (!seen.has(q)) { e.mentions += 1; seen.add(q); }
      const raw = m[2].replace(/\u2060\S*( \+\d+)?/g, '').replace(/\s+([,.;:])/g, '$1').replace(/^[,.;:\s]+/, '');
      const about = /^[)\]`(]/.test(raw) || /(\b[A-Z]\w{3,})\1/.test(raw) ? '' : shortSentence(raw);
      if (!e.about && about.length > 15) e.about = about;
      found.set(q, e);
    }
  }
  return [...found.values()].sort((a, b) => b.mentions - a.mentions);
}

// What the website says it sells: the meta description or title, short.
async function productLine(website) {
  try {
    const r = await fetch(`https://${siteHost(website)}`, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; LobsterMCP/1.0)' }, redirect: 'follow', signal: AbortSignal.timeout(5000) });
    const h = (await r.text()).slice(0, 200000);
    const pick = (re) => (h.match(re) || [])[1];
    const d = pick(/<meta[^>]+name=["']description["'][^>]*content=["']([^"']+)["']/i) || pick(/<meta[^>]+content=["']([^"']+)["'][^>]*name=["']description["']/i)
      || pick(/<meta[^>]+property=["']og:description["'][^>]*content=["']([^"']+)["']/i) || pick(/<title[^>]*>([^<]*)/i);
    return d ? clip(d.replace(/&amp;/g, '&').replace(/&#39;|&#x27;/g, "'").replace(/&quot;/g, '"'), 140) : null;
  } catch { return null; }
}

async function save(u, s) {
  const row = (await sql`UPDATE lobster_users SET intake = ${JSON.stringify(s)}::jsonb WHERE id = ${u.id} RETURNING *`)[0];
  Object.assign(u, row);
  return s;
}

function cleanSite(raw) {
  const h = siteHost(String(raw || '').trim().toLowerCase());
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h) ? h : null;
}

function reply(s, extra = {}) {
  const step = nextStep(s);
  const kept = (s.companies || []).filter((x) => !x.removed);
  const out = {
    ...extra,
    route: s.route || null,
    buyer_confidence: `${profileConfidence(s)}%`,
    confidence_line: `_Buyer confidence ${bar(profileConfidence(s))} ${profileConfidence(s)}%_`,
    ...(step === 'confirm_buyer' || step === 'done' ? { buyer_card: buyerCard(s) } : {}),
    ...(kept.length && ['confirm_companies', 'done'].includes(step) ? { company_cards: kept.map((x, i) => card(x, i, s)).join('\n\n') } : {}),
    ...(kept.length && s.new_cards && !['confirm_companies', 'done'].includes(step) ? { company_cards: `**Companies that sell to your buyer** (match so far, rises as you answer)\n${kept.map((x) => `${x.name} ${companyConfidence(x, s)}%`).join(' · ')}` } : {}),
    step,
    ...(step === 'done' ? {} : { ask_next: QUESTION[step] }),
  };
  if (step === 'done') {
    out.done = true;
    out.next_step = s.route === 'fishers'
      ? 'Show buyer_card and company_cards as given. Say the buyer is set and they can switch route any time (say "switch to Lobsters"). Then offer to find Fishers who used to sell for the confirmed companies (find_fishers with those companies).'
      : 'Show buyer_card and company_cards as given. Say the buyer is set and they can switch route any time (say "switch to Fishers"). Then say the next step, finding their first Lobster to invite, is coming soon.';
  } else if (step === 'companies') {
    out.next_step = 'Tell the user you are still searching, then call lobster_answer with no fields to get the cards.';
  } else {
    out.next_step = `In one short message: show any cards above exactly as given (they are Markdown), ask only this: "${QUESTION[step]}", and end with confidence_line on its own line. Pass the answer to lobster_answer.`;
  }
  return out;
}

// Runs one company search after the reply is sent (Vercel waitUntil) and stores it in intake_searches.
function startSearch(u, slot, qs, brand, website) {
  const id = `${slot}-${Date.now()}`;
  waitUntil((async () => {
    let rec;
    try {
      const g = await googleWithAio(qs, 'United States');
      await sql`UPDATE lobster_users SET apify_spend_usd = apify_spend_usd + ${g.cost} WHERE id = ${u.id}`;
      rec = { id, done: true, qs, cost: g.cost, found: aioCompanies(g.results, brand, website) };
    } catch (e) { rec = { id, done: true, qs, error: e.message, found: [] }; }
    await sql`UPDATE lobster_users SET intake_searches = COALESCE(intake_searches, '{}'::jsonb) || jsonb_build_object(${slot}::text, ${JSON.stringify(rec)}::jsonb) WHERE id = ${u.id}`;
    await logEvent(u.id, 'intake_search', { slot, qs, cost: rec.cost || 0, found: rec.found.map((x) => x.name), error: rec.error || null });
  })());
  return { id, started_at: Date.now() };
}

// Folds finished searches into the company list once each. Returns the last newly merged search.
async function mergeSearches(u, s) {
  const row = (await sql`SELECT intake_searches FROM lobster_users WHERE id = ${u.id}`)[0];
  const done = row?.intake_searches || {};
  let fresh = null;
  for (const slot of ['s1', 's2']) {
    const want = s[slot]; const rec = done[slot];
    if (!want || !rec || rec.id !== want.id || want.merged) continue;
    want.merged = true; fresh = rec;
    s.searches = (s.searches || 0) + (rec.qs || []).length;
    for (const f of rec.found || []) {
      const x = (s.companies || []).find((c) => squash(c.name) === squash(f.name));
      if (x) { x.mentions = (x.mentions || 0) + f.mentions; if (!x.about && f.about) x.about = f.about; }
      else s.companies.push({ ...f });
    }
    s.companies.sort((p, q) => (q.added || q.confirmed ? 99 : q.mentions) - (p.added || p.confirmed ? 99 : p.mentions));
    s.companies = s.companies.slice(0, 8);
    s.companies_searched = true;
    if (slot === 's2') s.search2_done = true;
    s.new_cards = true;
  }
  return fresh;
}

export async function intakeStart(u, { restart } = {}) {
  let s = st(u);
  if (restart) s = await save(u, { companies: [], restarted_at: new Date().toISOString() });
  await logEvent(u.id, 'intake_start', { restart: !!restart, step: nextStep(s) });
  if (!s.route) {
    return { message: WELCOME, step: 'route', ask_next: QUESTION.route, buyer_confidence: `${profileConfidence(s)}%`, next_step: 'Show message exactly as written (keep the bold and line breaks), nothing before or after it. Wait for their choice, then call lobster_answer with route.' };
  }
  return reply(s, { resumed: true, note: 'Picking up where they left off. Say so in a few words.' });
}

export async function intakeAnswer(u, a = {}, deadline = Date.now() + 45000) {
  let s = st(u);
  const problems = [];
  if (a.route) {
    const r = String(a.route).toLowerCase().includes('fish') ? 'fishers' : String(a.route).toLowerCase().includes('lob') ? 'lobsters' : null;
    if (!r) problems.push('route must be fishers or lobsters');
    else { if (s.route && s.route !== r) s.route_switched_at = new Date().toISOString(); s.route = r; }
  }
  if (a.website) {
    const w = cleanSite(a.website);
    if (!w) problems.push(`"${clip(a.website, 60)}" doesn't look like a website. Ask again, for example acme.com.`);
    else if (w !== s.website) {
      s.website = w;
      const [brand, line] = await Promise.all([websiteBrand(w).catch(() => null), productLine(w)]);
      s.brand = brand; s.product_line = line;
      s.companies = []; s.companies_searched = false; s.companies_confirmed = false; s.s1 = null; s.s2 = null; s.search2_done = false;
    }
  }
  const changedBuyer = ['buyer_title', 'buyer_company', 'buyer_size'].filter((k) => a[k] && clip(a[k]) !== s[k]);
  for (const k of changedBuyer) s[k] = clip(a[k]);
  if (changedBuyer.length) { s.buyer_confirmed = false; s.companies_confirmed = false; }
  if (a.confirm_buyer === true && s.buyer_title && s.buyer_company && s.buyer_size) s.buyer_confirmed = true;

  // Company edits by name (case and punctuation ignored) or by card number.
  const find = (ref) => {
    const kept = (s.companies || []).filter((x) => !x.removed);
    const n = Number(ref);
    if (Number.isInteger(n) && n >= 1 && n <= kept.length) return kept[n - 1];
    return (s.companies || []).find((x) => squash(x.name) === squash(ref));
  };
  for (const r of a.remove_companies || []) { const x = find(r); if (x) { x.removed = true; x.confirmed = false; } else problems.push(`No company "${clip(r, 40)}" in the list`); }
  for (const r of a.add_companies || []) {
    const name = clip(r, 40); if (!name) continue;
    const x = find(name);
    if (x) { x.removed = false; x.added = true; } else s.companies.push({ name, added: true, mentions: 0 });
  }
  for (const r of a.keep_companies || []) { const x = find(r); if (x) { x.confirmed = true; x.removed = false; } }
  if (a.confirm_companies === true && s.companies_searched) {
    for (const x of s.companies) if (!x.removed) x.confirmed = true;
    s.companies_confirmed = true;
  }

  let searchNote;
  const brand = s.brand || domainStem(s.website || '');
  // Search 1 (competitors) starts in the background as soon as the website is known, so its cards are
  // ready by the next answer. Search 2 (who else sells to this buyer) starts once title + company type are known.
  if (s.website && !s.s1) s.s1 = startSearch(u, 's1', [`${brand} competitors`, `${brand} alternatives`], brand, s.website);
  const buyerKey = `${s.buyer_title}|${s.buyer_company}`;
  if (s.website && s.buyer_title && s.buyer_company && (!s.s2 || s.s2.key !== buyerKey || a.search_companies === true)) {
    s.s2 = { ...startSearch(u, 's2', [`best software for ${s.buyer_title} at ${s.buyer_company}`, `${brand} vs`], brand, s.website), key: buyerKey };
    s.search2_done = false;
  }
  let fresh = await mergeSearches(u, s);
  if (s.buyer_confirmed && !s.search2_done) {
    // The user is waiting on the cards now: give search 2 up to ~30 s to land.
    const until = Math.min(deadline - 3000, Date.now() + 30000);
    while (!s.search2_done && Date.now() < until) { await new Promise((r) => setTimeout(r, 1500)); fresh = (await mergeSearches(u, s)) || fresh; }
    if (!s.search2_done) searchNote = 'Still searching. Call lobster_answer with no fields in a few seconds to get the cards.';
  }
  if (fresh && fresh.error) searchNote = `Search failed: ${fresh.error}`;
  const extra = {};
  if (problems.length) extra.problems = problems;
  if (searchNote) extra.search_note = searchNote;
  if (a.website && s.product_line) extra.website_says = s.product_line;
  if (s.s1 && !s.s1.merged && !s.new_cards) extra.cards_note = 'Company search running; cards come with the next answer.';
  const out = reply(s, extra);
  s.new_cards = false;
  await save(u, s);
  await logEvent(u.id, 'intake_answer', { fields: Object.keys(a), step: nextStep(s), problems: problems.length });
  return out;
}
