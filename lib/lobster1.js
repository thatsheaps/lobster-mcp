// Stage 2 start (Jeff, 15 Dec 2026): once the buyer is set on the paid-calls route, find ONE ideal
// Lobster (a buyer to offer a $100 gift card for a 30-minute call), show them as a card, and take
// feedback (good fit / not a fit / another one). Sends nothing and pays nothing.
import { sql, logEvent } from './db.js';
import { startRun, waitRun, settleNow } from './apify.js';

const C_SUITE = ['CEO', 'COO', 'CMO', 'CRO'];
const SIZE_CODES = [['B', 1, 10], ['C', 11, 50], ['D', 51, 200], ['E', 201, 500], ['F', 501, 1000], ['G', 1001, 5000], ['H', 5001, 10000], ['I', 10001, 1e9]];

// "(not agencies, consultants or frac...)" in an answer = words to keep out.
export function exclusionsFrom(...texts) {
  const out = [];
  for (const t of texts) for (const m of String(t || '').matchAll(/\bnot ([^.;)]+)/gi)) out.push(...m[1].split(/,|\bor\b|\band\b|\//i).map((x) => x.trim().replace(/s$/, '')).filter((x) => x && x.length < 25));
  const map = { frac: 'fractional', consultant: 'consultant', agencie: 'agency' };
  return [...new Set(out.map((x) => map[x.toLowerCase()] || x.toLowerCase()))].slice(0, 6);
}

export function titlesFrom(t) {
  // A long description is not a job title: keep only short title-like parts.
  t = String(t || '').replace(/\([^)]*\)/g, '');
  const out = [];
  for (const raw of String(t || '').split(/,|\/|\bor\b|\band\b/i).map((x) => x.trim()).filter(Boolean)) {
    if (/c-?suite|c-?level|exec/i.test(raw)) out.push(...C_SUITE);
    else if (/high level|senior people|decision/i.test(raw)) continue;
    else if (raw.split(/\s+/).length <= 5) out.push(raw.replace(/\b\w/g, (c) => c.toUpperCase()));
  }
  const ROLE = /founder|ceo|cmo|coo|cro|cfo|cto|owner|head|director|vp|vice president|manager|lead|chief|president|partner/i;
  const good = [...new Set(out)].filter((x) => ROLE.test(x));
  return (good.length ? good : ['Founder', 'CEO', 'Head of Marketing']).slice(0, 6);
}

export function sizeRange(t) {
  const s = String(t || '');
  const n = (s.match(/\d[\d,]*/g) || []).map((x) => Number(x.replace(/,/g, '')));
  if (!n.length) return [11, 100];
  if (/\+|over|more/i.test(s) && n.length === 1) return [n[0], 1e9];
  return [Math.min(...n), Math.max(...n)];
}
const sizeCodes = ([lo, hi]) => SIZE_CODES.filter(([, a, b]) => a <= hi && b >= lo).map(([c]) => c);

// Benchmarks for the size they picked (Jeff's ContactOut numbers, MRRch doc).
export function sizeBenchmark([, hi]) {
  if (hi <= 100) return 'Sweet spot: SMB closes in 1-3 months in my experience, smaller deals.';
  if (hi <= 500) return 'Mid-market: expect 3-6 months to close, more people in the deal.';
  return 'Enterprise: huge deals but 12-18 months to close in my experience.';
}

const norm = (x) => String(x || '').toLowerCase();
const ym = (d) => (d && d.year ? Number(d.year) * 12 + (({ Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 })[String(d.month || '').slice(0, 3)] || 1) : null);

// Rank candidates: title match, time in role (6 months to 5 years is best), filled profile.
function rank(p, titles) {
  const cur = (p.currentPosition || [])[0] || {};
  const title = cur.position || p.headline || '';
  const now = new Date(); const nowM = now.getFullYear() * 12 + now.getMonth() + 1;
  const start = ym(cur.startDate); const inRole = start ? nowM - start : null;
  let score = 0; const why = [];
  // Title match = every meaningful word of a wanted title is in their title ("Head of Research" does not match "Head of User Experience").
  const words = (t) => norm(t).split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !['the', 'and', 'for'].includes(w));
  const titleMatch = titles.some((t) => { const w = words(t); return w.length && w.every((x) => norm(title).includes(x)); });
  if (titleMatch) { score += 40; why.push(`${title}`); } else if (title) why.push(title);
  if (inRole != null) {
    if (inRole >= 6 && inRole <= 60) { score += 30; why.push(`${Math.floor(inRole / 12) ? `${Math.floor(inRole / 12)} yr ` : ''}${inRole % 12} mo in the role`); }
    else if (inRole < 6) { score += 5; why.push('new in the role'); } else { score += 15; why.push(`${Math.floor(inRole / 12)} yrs in the role`); }
  }
  if (p.about) score += 5;
  if ((p.connectionsCount || 0) >= 300) score += 5;
  return {
    score, titleMatch,
    person: {
      name: [p.firstName, p.lastName].filter(Boolean).join(' '),
      title, company: cur.companyName || null, company_linkedin: cur.companyLinkedinUrl || null,
      company_search: cur.companyName ? `https://www.google.com/search?q=${encodeURIComponent(cur.companyName)}` : null, location: p.location?.linkedinText || p.location?.parsed?.text || null,
      linkedin: p.linkedinUrl || (p.publicIdentifier ? `https://www.linkedin.com/in/${p.publicIdentifier}` : null),
      why,
    },
  };
}

export async function startLobsterSearch(u, s, deadline) {
  const titles = titlesFrom(s.buyer_title);
  const range = sizeRange(s.buyer_size);
  const input = { profileScraperMode: 'Full', maxItems: 25, takePages: 1, startPage: s.page || 1, currentJobTitles: titles.length ? titles : [s.buyer_title], companyHeadcount: sizeCodes(range), locations: [s.location || 'United States'] };
  const pr = s.prefs || {};
  if (pr.titles && pr.titles.length) input.currentJobTitles = [...new Set([...pr.titles, ...input.currentJobTitles])].slice(0, 8);
  if (pr.exclude_titles && pr.exclude_titles.length) input.excludeCurrentJobTitles = pr.exclude_titles;
  const q = [];
  if (s.buyer_company && s.buyer_company.split(/\s+/).length <= 3) q.push(s.buyer_company);
  for (const k of pr.include_keywords || []) q.push(k);
  const excl = [...new Set([...(pr.exclude_keywords || []), ...exclusionsFrom(s.buyer_title, s.buyer_company)])];
  // Exclusions are a post-filter only (collectLobsters): NOT terms in the LinkedIn query over-narrowed it to nobody.
  s._excl = excl;
  if (q.length) input.searchQuery = q.join(' ');
  const r = await startRun(u, 'lobster1', input, deadline, { minUsd: 0.15 });
  await logEvent(u.id, 'lobster1_start', { titles, range, run: r.run_id || null, capped: !!r.capped, busy: !!r.busy, failed: r.failed ? r.message : null });
  return { ...r, titles, range, excl: s._excl || [] };
}

// Wait for the search and rank everyone it found; keeps the ranked list in intake.lobsters.
export async function collectLobsters(u, s, deadline) {
  if (!s.l1 || !s.l1.run_id) return { none: true };
  const w = await waitRun(u, s.l1.run_id, deadline);
  if (w.running) return { running: true };
  if (w.notFound) return { none: true };
  await settleNow(u, s.l1.run_id, w.usd || 0);
  const titles = s.l1.titles || [];
  const excl = (s.l1.excl || []).map((x) => x.toLowerCase());
  const bad = (p) => { const cur = (p.currentPosition || [])[0] || {}; const txt = `${cur.position || ''} ${p.headline || ''} ${cur.companyName || ''}`.toLowerCase(); return excl.some((x) => txt.includes(x)); };
  const all = w.items.filter((p) => !bad(p)).map((p) => rank(p, titles)).sort((a, b) => b.score - a.score);
  const matched = all.filter((x) => x.titleMatch);
  // Only real title matches when there are any; otherwise show the closest, flagged by the card.
  const ranked = (matched.length ? matched : all).map((x) => x.person).filter((p) => p.name);
  await logEvent(u.id, 'lobster1_found', { n: ranked.length, usd: w.usd });
  return { ranked, usd: w.usd };
}
