// Stage 1 intake (Jeff, 15 Dec 2026): a new user picks a route (Fishers or Lobsters), then answers one
// question per message until they confirm who their buyer is and which companies sell to that buyer.
// Companies come back as cards with a match confidence that starts low and rises as the user fills in
// and confirms details. No model runs here: the server keeps state, the user's AI does the talking.
import { sql, logEvent } from './db.js';
import { googleWithAio } from './dfs.js';
import { websiteBrand, squash, domainStem, siteHost } from './footer.js';
import { waitUntil } from '@vercel/functions';
import { needsEmail, emailScreen, emailStep } from './emailverify.js';
import { coach, personTake, isEnterprise } from './coach.js';
import { INVITE_STEPS, inviteStep, inviteCard, inviteAdvance, inviteLive, mapInviteAnswer } from './invite.js';
import { startTargetSearch, mergeTargetSearch, targetsNote, startPeopleBatch, mergePeopleBatch } from './targets.js';
import { startLobsterSearch, collectLobsters, sizeBenchmark, sizeRange, exclusionsFrom } from './lobster1.js';

const ROUTES = {
  fishers: { label: 'Fishers (warm intros)', short: 'Fishers' },
  lobsters: { label: 'Lobsters (direct discovery calls)', short: 'Lobsters' },
};

export const WELCOME = 'Do you sell to businesses or consumers?';

const QUESTION = {
  market: 'Do you sell to businesses or to consumers?',
  route: 'Do you want warm introductions from people who used to sell to your buyers, or to pay buyers $100 for a 30-minute call?',
  website: 'What is your website address?',
  buyer_title: 'What is the job title of the person who would pay for this?',
  buyer_company: 'What kind of company does that person work at?',
  buyer_size: 'About how many people work at that company?',
  confirm_buyer: null, // built from the answers
  infer_buyer: 'Lobster is reading your website to guess who will pay for it.',
  fu_try: 'After the call, would this person sign up and try your product themselves?',
  fu_pay: 'Does this person already pay for a product like yours?',
  companies: 'Lobster is still searching. This takes about 20 seconds.',
  confirm_companies: 'These companies sell to the same buyer as you. Remove or add any, or say "looks right".',
};

const shortSentence = (t, n = 110) => { const x = String(t).replace(/\s+/g, ' ').trim(); const dot = x.search(/[.!?](\s|$)/); const one = dot > 20 ? x.slice(0, dot + 1) : x; return one.length <= n ? one : `${one.slice(0, one.lastIndexOf(' ', n))}…`; };
const clip = (s, n = 80) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const st = (u) => ({ companies: [], ...(u.intake || {}), ...(u.email && /@/.test(u.email) && !/invalid$/.test(u.email) ? { email_domain: String(u.email).split('@')[1].toLowerCase() } : {}) });

export function nextStep(s) {
  // B2B/B2C fork (Jeff, 15 Dec): consumers get a creator-feedback path, not sales calls.
  if (!s.market && !s.route) return 'market';
  if (s.market === 'b2c') return s.website ? 'b2c_done' : 'website';
  if (!s.route) return 'route';
  if (!s.website) return 'website';
  // Lobster infers the buyer (Jeff, 15 Dec: "the mcp should infer... it shouldn't ask them to select from a list").
  if (!s.buyer_title || !s.buyer_company || !s.buyer_size) return 'infer_buyer';
  if (!s.buyer_confirmed) return 'confirm_buyer';
  if (s.fu_try == null) return 'fu_try';
  if (s.fu_pay == null) return 'fu_pay';
  // s2_wait (round 19): a card client that answered fu_pay before search 2 landed sees the wait card, not a half list.
  if (!s.search2_done && !s.companies_confirmed && (s.s2_wait || !(s.companies || []).some((x) => !x.removed))) return 'companies';
  if (!s.companies_confirmed) return 'confirm_companies';
  if (s.route === 'lobsters') {
    // Company-first (Jeff 15:05): pick the companies before looking for any person.
    if (!s.targets_ok) return (s.targets || []).some((x) => !x.removed) ? 'targets' : 'targets_wait';
    // Good fit goes straight to the email preview (Jeff, 15 Dec: no more 'find 1 more' again and again).
    if (s.lobster_good) return s.inv_on ? inviteStep(s) : 'lobster_good';
    // 'Find 10 more' typed before any good fit (Jeff's own campaign pool): straight to the batch.
    if (s.inv_on && s.more && s.more.direct) return inviteStep(s);
    if (!s.lobsters) return 'lobster_search';
    return s.lobsters.length > (s.lobster_idx || 0) ? 'lobster' : 'lobster_search';
  }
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
  if (s.fu_try) c += 5;
  if (s.fu_pay) c += 5;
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
      const about = /^[)\]`(]/.test(raw) || /(\S{4,})\1/.test(raw) ? '' : shortSentence(raw);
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

// What happens after each step (Jeff, 15 Dec: every step says what to expect or what is needed next).
export const NEXT = {
  market: 'Next: you choose how to get your sales calls.',
  website_b2c: 'Next: Lobster shows you how to get your first real users.',
  b2c_done: 'Next: Lobster finds creators who could try your product for free (coming soon). Nothing is sent or paid until you say so.',
  route: 'Next: you type your website, and Lobster guesses who will pay for your product.',
  website: 'Next: Lobster guesses who will pay for your product, and you say yes or correct it.',
  infer_buyer: 'Next: 2 yes-or-no questions about the person you pick.',
  fu_try: 'Next: one more yes-or-no question.',
  fu_pay: 'Next: Lobster lists companies that sell to the same buyer. This takes about 10 seconds.',
  buyer_title: 'Next: what kind of company they work at.',
  buyer_company: 'Next: how many people work there.',
  buyer_size: 'Next: you check your buyer.',
  confirm_buyer: 'Next: 2 yes-or-no questions about this person.',
  companies: 'Next: you check the companies.',
  confirm_companies: 'Next: Lobster saves your buyer.',
  confirm_companies_lobsters: 'Next: Lobster finds one real person for you to invite. This takes about 20 seconds.',
  confirm_companies_fishers: 'Next: Lobster saves your buyer, then finds people who used to sell for these companies.',
  lobster_search: 'Next: you say yes or no to one real person.',
  targets_wait: 'Next: you check the companies Lobster recommends.',
  lobster: 'Next: you say yes or no to this person, then you get a draft email inviting them to a $100 call.',
  lobster_good: 'Next: a draft email inviting them to a $100 call (coming soon). Nothing is sent or paid until you say so.',
  done_lobsters: 'Next: Lobster finds the first person to invite to a $100 call (coming soon). Nothing is sent or paid until you say so.',
  done_fishers: 'Next: Lobster finds people who used to sell for these companies (coming soon). Nothing is sent or paid until you say so.',
};
// Explainer pages on thatsheaps.com/lobster/ (built 15 Dec by thatsheaps-lobsterfaq): Explain this ends with a link.
const P = 'https://thatsheaps.com/lobster/';
export const PAGES = {
  email: [P, 'The Lobster Method'], route: [`${P}warm-intros-vs-paid-calls/`, 'Warm intros vs paid calls'],
  website: [`${P}define-your-buyer/`, 'How to define your buyer'], buyer_title: [`${P}define-your-buyer/`, 'How to define your buyer'],
  buyer_company: [`${P}define-your-buyer/`, 'How to define your buyer'], confirm_buyer: [`${P}define-your-buyer/`, 'How to define your buyer'],
  buyer_size: [`${P}company-size-sales-cycle/`, 'Company size and sales cycle'], confirm_companies: [`${P}what-is-a-fisher/`, 'What is a Fisher'],
  lobster_search: [`${P}paid-discovery-calls/`, 'Paid discovery calls'], lobster: [`${P}paid-discovery-calls/`, 'Paid discovery calls'],
  lobster_good: [`${P}paid-discovery-calls/`, 'Paid discovery calls'], done: [P, 'The Lobster Method'],
};
export const pageLink = (step) => (PAGES[step] ? `[More: ${PAGES[step][1]}](${PAGES[step][0]})` : '');
const EXPLAIN = { label: 'Why?', kind: 'explain', send: 'Explain this step and show proof it works' };
// The explain button's label fits the step (Jeff, 15 Dec: not always "Explain this").
export const EXPLAIN_LABEL = {
  email: 'Why my email?', verify: 'Why?', market: "What's the difference?", route: 'Which is right for me?',
  website: 'Why?', buyer_title: 'Why?', buyer_company: 'Why?', buyer_size: 'Why?', confirm_buyer: 'Why this matters',
  companies: 'Why?', confirm_companies: 'Why these?', lobster_search: 'Why?', lobster: 'Why this person?',
  lobster_good: 'What happens next?', done: 'What happens next?', b2c_done: 'Why creators?',
  infer_buyer: 'Where do these come from?', fu_try: 'Why ask?', fu_pay: 'Why ask?', targets: 'Why these?', targets_wait: 'Why?',
};
// Direct answers the card can send to the server itself (no chat message), by step.
const FIELD = { buyer_title: 'buyer_title', buyer_company: 'buyer_company', buyer_size: 'buyer_size' }; // website goes through the chat so the AI can infer the buyer
function wire(step, ui) {
  for (const b of ui.buttons || []) {
    if (b.kind === 'explain') b.label = EXPLAIN_LABEL[step] || 'Why?';
    else if (!b.args && !b.kind && !b.send && FIELD[step]) b.args = { [FIELD[step]]: b.label };
  }
  if (ui.input && !ui.input.kind && !ui.input.prefix && FIELD[step]) ui.input.field = FIELD[step];
  return ui;
}
const ROUTE_BUTTONS = [{ label: 'Warm intros', send: 'Warm intros', args: { route: 'fishers' } }, { label: '$100 paid calls', send: 'Paid calls', args: { route: 'lobsters' } }];
const MARKET_BUTTONS = [{ label: 'Businesses (B2B)', send: 'Businesses', args: { market: 'b2b' } }, { label: 'Consumers (B2C)', send: 'Consumers', args: { market: 'b2c' } }];
// Explanations with proof, one per step (Jeff, 15 Dec: options only, plus a third button for this).
// Voice (Jeff, 15 Dec): the user is the hero ("you get"), Lobster does the finding, Jeff appears in the
// third person as the guide whose numbers back it up; encouraging but honest that it is hard work.
// Voice (Jeff, 15 Dec): the user is the hero ("you get"), Lobster does the finding, Jeff appears in the
// third person as the guide. Lines and numbers come from JEFF-VOICE-METHOD.md (his Startmate talk + memo).
const WHY = {
  infer_buyer: 'Lobster asks Google\'s AI who buys your product, and your AI ranks the answers by the Lobster Method. The best first pick would try your product themselves and already pays for something similar. Jeff closed deals with companies under 100 people in 1 to 3 months.',
  infer_buyer_old: 'Lobster reads your website and your competitors. It looks for the person who would pay for your product and use it themselves. That person already pays for something similar and has been in the job for 6 months to 5 years. Jeff closed deals with companies under 100 people in 1 to 3 months.',
  fu_try: 'The $100 call should end with the buyer starting a free trial. A buyer who would never use the product will not start a trial, so Lobster should look for the person who would.',
  fu_pay: 'A buyer who already pays for a similar tool has a budget for tools like yours. On the call, that buyer can compare the two side by side.',
  market: 'Businesses: you get 30-minute sales calls with the people who buy your product.\nConsumers: you get real people and creators to try your product for free first. Jeff did this at [Superpower](https://superpower.com).',
  route: 'Warm introductions: a person who used to sell to your buyers introduces you. Each one costs about $500, and the first calls start in 2 to 3 weeks.\nPaid calls: you pay a buyer $100 for a 30-minute call that ends with them trying your product. Plan on about 20 calls for each new customer.\nProof: about 1 in 5 of Jeff\'s warm introductions became customers at [ContactOut](https://contactout.com).',
  b2c_done: 'Before you pay for ads, get real people to use your product and tell you what to fix. At [Superpower](https://superpower.com), Jeff gave people a $50 gift card for a 15-minute chat.',
  website: 'Your website tells Lobster what you sell. Lobster uses it to find other companies that sell to the same people.',
  buyer_title: 'This is the job title Lobster searches for on LinkedIn. Pick the person who can approve paying for your product.',
  buyer_company: 'This tells Lobster which companies to search. For example, [ContactOut](https://contactout.com) made most of its money from about 12 expert networks.',
  buyer_size: 'Jeff closed deals with companies under 500 people in 1 to 3 months. Deals with companies over 500 people were much bigger but took 12 to 18 months.',
  confirm_buyer: 'Lobster searches LinkedIn for exactly this person. A wrong guess here means calls with people who will not buy. The LinkedIn link uses free search, which cannot filter by company size, so it shows companies of every size.',
  companies: 'Lobster asks Google\'s AI which companies sell to your buyer. It takes about 20 seconds.',
  confirm_companies: 'These companies already sell to your buyer. The people who used to sell for them can introduce you, and their customers can be your customers.',
  lobster_search: 'Lobster looks for your buyer\'s job title at each company you picked, and checks each person before showing them.',
  targets_wait: 'Lobster searches the web for companies that match your buyer, then your AI picks the best fits. You check the list before Lobster looks for any person.',
  targets: 'A job title alone finds the wrong people (one search found 22 founders and no Shopify brands). Picking the companies first means every person Lobster shows works at a company you chose.',
  lobster: 'You pay this person $100 to spend 30 minutes telling you about their work. Jeff estimates about 1 in 20 of these calls turns into a customer. The first calls feel hard, and after about 25 calls they get much easier.',
  lobster_good: 'Lobster saves this person and looks for more like them. On the call, pay them first, and talk about your product only when they ask.',
  done: 'Lobster saves your buyer and uses it for every search. Jeff\'s invitation email was opened by 89% of the people who got it, and 25% replied.',
};
function uiFor(step, s, kept) {
  const b = (xs) => xs.map((x) => (typeof x === 'string' ? { label: x } : x));
  const conf = profileConfidence(s);
  switch (step) {
    case 'market': return { buttons: [...MARKET_BUTTONS, EXPLAIN] };
    case 'route': return { buttons: [...ROUTE_BUTTONS, EXPLAIN] };
    case 'b2c_done': return { buttons: [{ label: 'I sell to businesses', send: 'Actually I sell to businesses', args: { market: 'b2b' } }, EXPLAIN] };
    case 'website': {
      // Jeff 14:54: a work email already names the website; ask yes/no instead of making the user type it.
      const dom = s.email_domain && !FREE_MAIL.test(s.email_domain) && !s.domain_declined ? s.email_domain : null;
      if (dom) return { say: `Is your website ${dom}?`, buttons: [{ label: `Yes, ${dom}`, args: { website: dom }, primary: true }, { label: 'No, it is different', args: { domain_declined: true } }, EXPLAIN] };
      return { chat: 'Type your website address in the chat box below, for example acme.com.', buttons: [EXPLAIN] };
    }
    case 'buyer_title': return { buttons: [EXPLAIN], input: { placeholder: 'Type it', button: 'Next' }, confidence: conf };
    case 'buyer_company': return { buttons: [EXPLAIN], input: { placeholder: 'Type it', button: 'Next' }, confidence: conf };
    case 'buyer_size': return { buttons: [EXPLAIN], input: { placeholder: 'Type it', button: 'Next' }, confidence: conf };
    case 'infer_buyer': return { buttons: [EXPLAIN], confidence: conf };
    case 'fu_try': case 'fu_pay': return { rows: [['Who', short(s.buyer_title)], ['Company', short(s.buyer_company)], ['Size', sizeLabel(s.buyer_size)]], buttons: [{ label: 'Yes', args: { [step]: 'yes' } }, { label: 'No', args: { [step]: 'no' } }, { label: 'Not sure', args: { [step]: 'unsure' } }, EXPLAIN], confidence: conf };
    case 'confirm_buyer': return { rows: [['Who', short(s.buyer_title)], ['Company', short(s.buyer_company)], ['Size', sizeLabel(s.buyer_size)]], buttons: b([{ label: 'Yes, that\'s them', send: 'Yes', primary: true, args: { confirm_buyer: true } }, EXPLAIN]), chat: 'Something wrong? Type the change in the chat box below.', confidence: conf };
    case 'confirm_companies': return { companies: kept.map((x) => ({ name: x.name, pct: companyConfidence(x, s), about: x.about && kept.findIndex((y) => y.about === x.about) === kept.indexOf(x) ? short(x.about, 90) : '', url: x.site ? `https://${x.site}` : `https://www.google.com/search?q=${encodeURIComponent(x.name)}` })), buttons: [{ label: 'Looks right', kind: 'companies', primary: true }, EXPLAIN], input: { placeholder: 'Missing one? Add a company', button: 'Add', secondary: true, kind: 'add' }, confidence: conf, hint: 'Tapping a company crosses it out.' };
    case 'companies': return { buttons: [{ label: 'Check again', send: 'Check again', primary: true, args: {} }, EXPLAIN], confidence: conf };
    default: return { confidence: conf };
  }
}
const pct = () => '';
const FREE_MAIL = /^(gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|aol|proton|protonmail|pm|gmx|mail|zoho|yandex|fastmail|hey|tutanota|qq|163)\.[a-z.]+$/i;
// Long typed answers made the summary unreadable (Jeff, 15 Dec: "1-100 staff, estimated $1m-10m revenue/year staff").
const short = (t, n = 48) => { const x = String(t || '').replace(/\s+/g, ' ').replace(/\s*\(.*?\)\s*/g, ' ').trim(); return x.length <= n ? x : `${x.slice(0, x.lastIndexOf(' ', n)).replace(/[,;:]$/, '')}…`; };
const sizeLabel = (z) => { const x = short(z, 32); return /staff|employee|people|person|revenue|\$/i.test(x) ? x : `${x} staff`; };
const buyerLine = (s) => `${short(s.buyer_title, 40)}, ${short(s.buyer_company, 40)}, ${sizeLabel(s.buyer_size)}`;
const cardLine = (x, s) => `${x.name} ${companyConfidence(x, s)}%`;

// "See these people on LinkedIn" (Jeff, 15 Dec): a free LinkedIn people search built from the titles and 1-3
// company-type words. LinkedIn's free search has no company-size filter.
const STOP = /^(and|or|the|of|for|at|in|with|a|an|companies|company|businesses|business|brands?|teams?|firms?|staff|small|large|mid|sized?|based|that|who|not|online|startups?)$/i;
export function linkedinPeopleUrl(title, company, location = 'United States') {
  const titles = String(title || '').split(/\s*(?:,|;|\/|\bor\b)\s*/i).map((x) => x.trim()).filter(Boolean).slice(0, 6);
  const words = String(company || '').replace(/\(.*?\)/g, ' ').split(/[^A-Za-z0-9+-]+/).filter((w) => w.length > 2 && !STOP.test(w)).slice(0, 3);
  const t = titles.length ? `(${titles.map((x) => `"${x.replace(/"/g, '')}"`).join(' OR ')})` : '';
  const c = words.length ? `(${words.join(' OR ')})` : '';
  const kw = [t, c].filter(Boolean).join(' AND ');
  return `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(kw)}&origin=GLOBAL_SEARCH_HEADER${/united states|^us$|usa/i.test(location || '') ? '&geoUrn=%5B%22103644278%22%5D' : ''}`;
}
const LI_ANCHOR = 'See these people on LinkedIn';

// The server runs no model (house rule), so the user's own AI makes the guess from these facts + Jeff's rules.
function inferNote(s) {
  const brand = s.brand || s.website;
  const cos = (s.companies || []).filter((x) => !x.removed).slice(0, 6).map((x) => x.name).join(', ');
  return `Do this now, in this same turn, without asking the user and without writing anything to them. Facts: website ${s.website}; the site says: "${s.product_line || 'unknown'}"${cos ? `; competitors: ${cos}` : ''}. Google's AI Overview for "who is the ideal buyer for ${brand}?": """${s.buyer_aio ? clip(s.buyer_aio, 1800) : 'none'}""". If you can search the web, also search "who is the ideal buyer for ${brand}". Lobster Method rules: the person would try the product themselves; they already pay for something similar; companies under 100 staff close in 1-3 months, enterprise takes 12-18 months; the goal is a 30-minute $100 call that ends with them starting a trial. Then call lobster_answer with options: 2-4 buyer segments ordered best first by those rules, each {segment: a short plain name, title: short LinkedIn job titles comma-separated, company: the kind of company, size: a staff range like "11-50", why: one short literal sentence}, and not_for: a list of short plain names of who it is not for. Also pass email_topic: 2 to 4 lowercase words naming the job ${brand} does for its users (for example "email marketing" for an email tool), used in every invite as "how you run <email_topic> today". It names the product's job, never a job title.`;
}

// Bolded segment names in the buyer AI Overview, split into fits and "not for" (fallback when the AI does not answer).
export function aioSegments(text) {
  const t = String(text || '');
  const cut = t.search(/\*\*[^*]*\bnot\b[^*]*\*\*|#+[^\n]*\bnot\b/i);
  // Segments are list items or lines that start with a bold name: "- **Marketing Agencies:** why...".
  const pick = (part) => [...part.matchAll(/(?:^|\n|\s-\s)\s*[-*•]?\s*\*\*([^*\n]{3,60}?)\s*:?\*\*\s*:?\s*([^\n]{0,200})/g)]
    .map((m) => ({ segment: m[1].replace(/[:.]$/, '').trim(), why: shortSentence(m[2] || '', 120) }))
    .filter((x) => /^[A-Z0-9]/.test(x.segment) && x.segment.length >= 4 && !/ideal buyer|who it|summary|key |why |conclusion|core buyer/i.test(x.segment));
  const fits = pick(cut > 0 ? t.slice(0, cut) : t).slice(0, 4);
  const notFor = cut > 0 ? pick(t.slice(cut)).slice(0, 4).map((x) => x.segment) : [];
  return { fits, notFor };
}


// Wait cards (round 19, Jeff 15 Dec: "that waiting time could be valuable for teaching them"). While a search
// runs, the tool call returns at once and the card shows what Lobster is doing right now and why, ticks each part
// off as it finishes (it polls lobster_email_status), and gives one of Jeff's tips. `ready` = the status keys that
// end the wait; `wake` = the one chat message the card posts when the user's AI must take over.
const firstTitle = (t) => String(t || '').split(/\s*(?:,|;|\/|\bor\b)\s*/i)[0].trim();
export function waitCard(step, s) {
  const brand = s.brand || s.website;
  if (step === 'infer_buyer' && s.s1 && !s.buyer_aio_done) return {
    say: `Lobster is finding out who buys ${brand}. This takes about 30 seconds.`,
    started_at: s.s1.started_at, eta: 30, ready: ['s0'],
    wake: `Google's AI answered. Show me who would pay for ${brand}.`,
    ticks: [
      { k: 'site', label: `Read ${s.website}${s.product_line ? `: "${short(s.product_line, 70)}"` : ''}`, done: true },
      { k: 's0', label: `Find out what people say about who buys ${brand}`, done: !!s.buyer_aio_done },
      { k: 's1', label: `Look at who else sells something like ${brand}`, done: !!(s.s1 && s.s1.merged) },
      { k: 'ai', label: 'Pick the buyers most likely to pay' },
    ],
    teach: `Why: your guess starts from what real buyers say about products like ${brand}, not from a blank page.`,
    tip: 'Jeff\'s tip: at ContactOut, about a dozen expert networks paid most of the bills. Jeff found them by asking two questions: who buys this, and who already sells to those people?',
  };
  if (step === 'companies' && s.s2 && !s.search2_done) return {
    say: `Lobster is finding companies that already sell to a ${firstTitle(s.buyer_title)}. This takes about 20 seconds.`,
    started_at: s.s2.started_at, eta: 20, ready: ['s2'],
    ticks: [
      { k: 's2', label: `Find companies that already sell to a ${firstTitle(s.buyer_title)}` },
      { k: 'pick', label: 'Keep the ones that come up most often' },
    ],
    teach: 'Why: these companies already sell to your buyer. The people who used to sell for them can introduce you, and their customers can be your customers.',
    tip: s.route === 'fishers' ? 'Jeff\'s tip: Jeff paid about $500 for each warm introduction, and about 1 in 5 of those buyers became a customer.'
      : 'Jeff\'s tip: paid calls come first when you are not sure who your buyer is. Once you are sure, hire the people who used to sell to them.',
  };
  if (step === 'lobster_search' && s.l1 && s.l1.run_id && !s.l1.collected) {
    const t = (s.l1.titles && s.l1.titles.length ? s.l1.titles : [firstTitle(s.buyer_title)]).slice(0, 2).join(' or ');
    const [lo, hi] = s.l1.range || [11, 100];
    const excl = (s.l1.excl || []).slice(0, 2);
    return {
      say: `Lobster is finding your first buyer to invite. This takes about 20 seconds.`,
      started_at: s.l1.started_at, eta: 20, ready: ['run'],
      ticks: [
        { k: 'run', label: `Look for people with your buyer's job title (${t})` },
        { k: 'run', label: `Check they work at the right kind and size of company (${lo}${hi >= 1e9 ? '+' : `-${hi}`} staff)` },
        ...(excl.length ? [{ k: 'rank', label: `Leave out anyone whose job mentions ${excl.join(' or ')}` }] : []),
        { k: 'rank', label: 'Pick the best match for you' },
      ],
      teach: 'Why: a person 6 months to 5 years in the job knows the work, and still remembers why they bought the tools they use.',
      tip: 'Jeff\'s tip: on the call, ask a question and then stay quiet. Jeff calls silence the biggest hack in these calls.',
    };
  }
  return null;
}

// Company-first cards (Jeff 15:05). targets_wait = the web search for companies is running (or the user's AI is
// picking from it); targets = the short list to cross out or add to.
function targetsUi(step, s, extra = {}) {
  const ui = {};
  const kind = String(s.buyer_company || '').replace(/,?\s*not\s+.*$/i, '').trim();
  if (step === 'targets_wait') {
    if (s.t1 && s.t1.merged && s.t1.error) {
      ui.say = 'The company search did not come back. Try again.';
      ui.buttons = [{ label: 'Try again', args: { targets_retry: true }, primary: true }, EXPLAIN];
      return ui;
    }
    ui.steps = ['Brands found', 'Brands you keep', 'People at those brands']; ui.step_n = 1;
    ui.say = `Step 1 of 3: Lobster is finding ${kind || 'companies'} that match your buyer. This takes about 15 seconds.`;
    ui.wait = { started_at: (s.t1 && s.t1.started_at) || Date.now(), eta: 15, ready: ['t1'], ticks: [
      { k: 't1', label: `Find ${kind || 'companies'} with ${sizeLabel(s.buyer_size)} in the US` },
      { k: 't1', label: 'Leave out competitors, agencies and directories' },
      { k: 'ai', label: 'Your AI picks the 8 to 10 best fits' },
    ], teach: 'Why: Lobster picks the companies first, then looks for your buyer inside them. A job title alone finds the wrong people.', tip: 'Jeff\'s tip: at ContactOut, about a dozen expert networks paid most of the bills. The right companies matter more than the right titles.' };
    if (s.t1 && s.t1.merged) { delete ui.wait.wake; ui.wait.ticks[0].done = true; ui.wait.ticks[1].done = true; ui.say = 'Your AI is picking the best companies from what Lobster found.'; ui.chat = "Nothing happening? Type next in the chat."; }
    ui.buttons = [EXPLAIN];
    return ui;
  }
  const kept = (s.targets || []).filter((x) => !x.removed);
  const raw = kept.some((x) => x.raw);
  ui.steps = ['Brands found', 'Brands you keep', 'People at those brands']; ui.step_n = raw ? 1 : 2;
  ui.say = raw ? `Step 1 of 3: Lobster found these ${kept.length} brands. Your AI is checking them and adding details. Drop any that do not fit, or add your own.` : `Step 2 of 3: these ${kept.length} brands match your buyer. Drop any that do not fit, or add your own.`;
  if (raw && s.t1 && s.t1.merged && !s.targets_handed) ui.wait = { started_at: Date.now(), eta: 20, ready: [], wake: `Lobster found brands. Check them for ${s.brand || s.website} and add details.`, ticks: [{ k: 't1', label: 'Find brands that match your buyer', done: true }, { k: 'ai', label: 'Your AI checks each brand and adds what they sell' }] };
  ui.people = kept.map((x, i) => ({ id: i, name: x.name, line: x.what || '', url: x.website ? `https://${x.website}` : null, facts: x.size ? `About ${x.size} staff` : '', use: x.why || '' }));
  ui.buttons = [{ label: 'Looks right', kind: 'targets', args: { targets_ok: true }, primary: true }, { label: 'Find more like these', kind: 'targets', args: { targets_more: true } }, EXPLAIN];
  ui.input = { placeholder: 'Add a company', button: 'Add', field: 'targets_add', secondary: true };
  ui.next = 'Next: Lobster looks for your buyer at each of these companies, and checks each person before showing them.';
  return ui;
}

// Every screen = one short sentence (Jeff, 15 Dec: readable in under 5 seconds), plus one-line cards when due.
function reply(s, extra = {}) {
  let out_note = '';
  const step = nextStep(s);
  if (INVITE_STEPS.has(step) || (extra.view === 'metrics' && s.inv_on)) {
    const r = inviteCard(step, s, extra);
    const ui = r.ui;
    for (const b of ui.buttons || []) if (b.kind === 'explain' && !b.label) b.label = 'Why?';
    if (ui.wait && !ui.wait.say) ui.wait.say = ui.say;
    if (ui.why) ui.why = ui.why.trim();
    const out = { say: r.say, step: r.step, ui };
    const note = r.model_note || '';
    if (note) { out.model_note = note; out.next_step = note; } else out.next_step = 'Show say exactly as written and nothing else. Pass the user\'s reply to lobster_answer.';
    return out;
  }
  const kept = (s.companies || []).filter((x) => !x.removed).slice(0, 6);
  let say;
  if (step === 'route') say = QUESTION.route;
  else if (step === 'market') say = QUESTION.market;
  else if (step === 'fu_try' || step === 'fu_pay') {
    // Name the buyer and the product on the screen (Jeff, 15 Dec: no "this person", no "your product").
    const t = String(s.buyer_title).split(/\s*(?:,|;|\/|\bor\b)\s*/i)[0].trim();
    const co = short(s.buyer_company, 40).replace(/ies$/, 'y').replace(/(ss|x|ch|sh)es$/, '$1').replace(/([^s])s$/, '$1');
    const an = /^[aeiou]/i.test(co) ? 'an' : 'a';
    const brand = s.brand || s.website;
    const lc = /^[A-Z][a-z]/.test(co) ? co.charAt(0).toLowerCase() + co.slice(1) : co; // keep B2B, SaaS, AI as written
    say = step === 'fu_try'
      ? `Would ${/^[aeiou]/i.test(t) ? 'an' : 'a'} ${t} at ${an} ${lc} sign up for a ${brand} trial on their own?`
      : `Does ${/^[aeiou]/i.test(t) ? 'an' : 'a'} ${t} at ${an} ${lc} already pay for a tool like ${brand}?`;
  }
  else if (step === 'b2c_done') say = `For ${s.brand || s.website}, start by getting real people to try it for free and tell you what to fix.`;
  else if (step === 'confirm_buyer') say = `Your buyer: **${buyerLine(s)}**, right?${pct(s)}`;
  else if (step === 'confirm_companies') say = `${QUESTION.confirm_companies}${pct(s)}\n\n${kept.map((x) => cardLine(x, s)).join('\n')}`;
  else if (step === 'lobster_search') say = extra.lobsterNote || 'Finding your first buyer to invite.';
  else if (step === 'lobster') { const p = s.lobsters[s.lobster_idx || 0]; say = `Buyer to invite: ${p.linkedin ? `[${p.name}](${p.linkedin})` : `**${p.name}**`}, ${p.title}${p.company ? ` at ${p.company_linkedin ? `[${p.company}](${p.company_linkedin})` : p.company}` : ''}.`; }
  else if (step === 'lobster_good') say = `Saved: ${s.lobster_good.linkedin ? `[${s.lobster_good.name}](${s.lobster_good.linkedin})` : s.lobster_good.name} is a fit.`;
  else if (step === 'done') say = `Buyer set: **${buyerLine(s)}**, who also buy from ${kept.map((x) => x.name).join(', ')}.${pct(s)}`;
  else say = `${QUESTION[step]}${pct(s)}`;
  const tip = coach(step, s, extra);
  if (tip && !extra.explain) say = `${tip}\n\n${say}`;
  if (extra.problem) say = `${extra.problem} ${QUESTION[step] || ''}`.trim();
  // Explain this: the card shows it in its own box above the question (5-second read); text clients get it inline.
  const why = extra.explain ? `${WHY[step] || ''} ${pageLink(step)}`.trim() : '';
  const cardSay = say;
  if (why) say = `${why}\n\n${say}`;
  const ui = uiFor(step, s, kept);
  ui.next = step === 'done' ? NEXT[`done_${s.route}`] : NEXT[`${step}_${s.route}`] || (s.market === 'b2c' && NEXT[`${step}_b2c`]) || NEXT[step];
  if (step === 'route' && s.website) ui.next = 'Next: Lobster makes its best guess at who to call.';
  if (extra.lead) { say = `${extra.lead} ${say}`; if (ui.say) ui.say = `${extra.lead} ${ui.say}`; }
  if (step === 'lobster') {
    const p = s.lobsters[s.lobster_idx || 0];
    // The person block carries name, title, company and links; the sentence only asks the question.
    ui.person = p; ui.note = p.target ? '' : personTake(p, s); // company-first people were already checked against the buyer
    ui.links = [{ label: `${LI_ANCHOR} (more like ${p.name.split(' ')[0]})`, url: linkedinPeopleUrl(s.buyer_title, s.buyer_company, s.location) }];
    ui.say = `${tip && !extra.explain ? `${tip}\n\n` : ''}Would you pay this person $100 for a 30-minute call?`;
    ui.buttons = [{ label: 'Good fit', send: 'Good fit', primary: true, args: { lobster_feedback: 'good' } }, { label: 'Another one', send: 'Show me another one', args: { lobster_feedback: 'another' } }, EXPLAIN];
    ui.input = { placeholder: 'Not right? Say why, and Lobster skips people like this', button: 'Not a fit', prefix: 'Not a fit: ', field: 'reason', fixed: { lobster_feedback: 'bad' }, secondary: true, required: 'Say why first, so the next one is better.' };
  }
  if (step === 'confirm_buyer' && isEnterprise(s.buyer_size)) ui.buttons = [{ label: 'Stay enterprise', send: 'Yes, stay enterprise', args: { confirm_buyer: true } }, { label: 'Go smaller (11-100)', send: 'Change the size to 11-100 staff', primary: true, args: { buyer_size: '11-100' } }, EXPLAIN];
  if (step === 'lobster_search') ui.buttons = [{ label: 'Show me', send: 'Show me the buyer', primary: true, args: {} }, EXPLAIN];
  // Search credit used up (was a dead end: 'Ask Jeff Deutsch for more' with no way to ask).
  if (step === 'lobster_search' && s.search_capped) {
    ui.say = s.topup_requested ? 'Jeff has your request for more LinkedIn search credit and tops up accounts by hand. Tap Check again once he does.' : 'Your free LinkedIn search credit is used up. Jeff tops up accounts by hand while paid plans open.';
    ui.buttons = s.topup_requested ? [{ label: 'Check again', args: {}, primary: true }, EXPLAIN] : [{ label: 'Ask Jeff for more', args: { topup_request: true }, primary: true }, EXPLAIN];
    say = ui.say;
  }
  if (step === 'lobster_good') ui.buttons = [{ label: 'Find another', send: 'Find another buyer', args: { find_another: true } }, EXPLAIN];
  if (step === 'done') ui.buttons = [{ label: 'Change buyer', send: 'Change my buyer', args: { change_buyer: true } }, { label: `Switch to ${s.route === 'fishers' ? 'paid calls' : 'warm intros'}`, send: `Switch to ${s.route === 'fishers' ? 'paid calls' : 'warm intros'}`, args: { route: s.route === 'fishers' ? 'lobsters' : 'fishers' } }, EXPLAIN];
  if (step === 'confirm_companies' && !kept.length) {
    // Empty search result: never show an empty list under "These sell to your buyer".
    ui.say = 'No companies came back for this buyer yet. Search again, name one you know, or skip.';
    say = ui.say;
    // One primary action per card: searching again is the likeliest fix (an empty list came from a busy or late search).
    ui.buttons = [{ label: 'Search again', send: 'Search for companies again', primary: true, args: { search_companies: true } }, { label: 'Skip', kind: 'companies' }, EXPLAIN]; ui.hint = ''; ui.input = { placeholder: 'A company that sells to your buyer', button: 'Add', kind: 'add', secondary: true };
  } else if (step === 'confirm_companies') ui.say = `These companies sell to the same buyer as you. Tap any that do not.`;
  if (step === 'confirm_buyer') ui.say = `${tip && !extra.explain ? `${tip}\n\n` : ''}Is this your buyer?`;
  if (step === 'confirm_buyer' && s.guessed) {
    // 3+ items are a list, never a comma run (Jeff, 15 Dec); several titles show as chips the user can cross out.
    const titles = String(s.buyer_title).split(/\s*(?:,|;|\/|\bor\b)\s*/i).map((x) => x.trim()).filter(Boolean);
    const many = titles.length > 1;
    const why = s.guess_why ? ` ${s.guess_why.replace(/[.\s]+$/, '')}.` : '';
    ui.say = many
      ? `Lobster's best guess at who will pay for this: these job titles at ${short(s.buyer_company, 40)}, ${sizeLabel(s.buyer_size)}.${why} Is that right?`
      : `Lobster's best guess at who will pay for this: **${short(s.buyer_title, 40)}** at ${short(s.buyer_company, 40)}, ${sizeLabel(s.buyer_size)}.${why} Is that right?`;
    if (many) ui.chips = { items: titles, field: 'buyer_title', hint: 'Tapping a job title crosses it out.' };
    ui.links = [{ label: LI_ANCHOR, url: linkedinPeopleUrl(s.buyer_title, s.buyer_company, s.location) }];
    say = `${tip ? `${tip}\n\n` : ''}${ui.say} [${LI_ANCHOR}](${ui.links[0].url})${many ? `\n\n${titles.map((x) => `- ${x}`).join('\n')}` : ''}\n\n${ui.next || ''}`.trim();
    delete ui.rows; ui.note = tip || '';
    delete ui.input; ui.chat = 'Not quite? Type what is different in the chat box below.';
  }
  if (step === 'infer_buyer') {
    // Buyer options (Jeff, 15 Dec): segments from Google's AI, interpreted by the user's AI; fallback = the AIO's own segments.
    const seg = aioSegments(s.buyer_aio);
    const notFor = (s.not_for && s.not_for.length ? s.not_for : seg.notFor).slice(0, 4);
    const w = extra.fast && !(s.options && s.options.length) && waitCard('infer_buyer', s);
    if (w) {
      ui.say = w.say; ui.wait = w; ui.buttons = [EXPLAIN];
      out_note = `Lobster is still asking Google's AI who buys ${s.brand || s.website} (about 30 seconds). Do not guess the buyer and do not call another tool now; reply with nothing. The card posts a message when the answer is in; then call lobster_answer with the user's words.`;
    } else if (s.options && s.options.length) {
      ui.options = s.options.map((o, i) => ({ segment: o.segment, line: `${short(o.title, 50)} at ${short(o.company, 40)}, ${sizeLabel(o.size)}`, why: o.why, args: { pick: i }, send: `Pick: ${o.segment}`, li: linkedinPeopleUrl(o.title, o.company, s.location) }));
    } else if (seg.fits.length) {
      ui.options = seg.fits.map((o) => ({ segment: o.segment, why: o.why, send: `My buyer is: ${o.segment}` }));
      out_note = inferNote(s);
    } else out_note = inferNote(s);
    // The user's AI now has Google's answer, so a wait card must not wake it a second time (reloaded chats).
    if (out_note && s.buyer_aio_done && !w) s.aio_handed = true;
    if (w) { say = `${w.say}\n\n${w.teach}`; } else if (ui.options) {
      ui.say = `Which of these people would pay for ${s.brand || s.website}?`;
      ui.buttons = [EXPLAIN];
      ui.chat = 'None of these? Type who would pay for it in the chat box below.';
      if (notFor.length) ui.not_for = notFor;
      say = `${ui.say}\n\n${ui.options.map((o) => `- **${o.segment}**${o.line ? `: ${o.line}` : ''}${o.why ? `. ${o.why}` : ''}${o.li ? ` [${LI_ANCHOR}](${o.li})` : ''}`).join('\n')}${notFor.length ? `\n\nNot for:\n${notFor.map((x) => `- ${x}`).join('\n')}` : ''}\n\n${ui.next || ''}`.trim();
    } else if (s.buyer_aio_done) {
      ui.say = 'Who would pay for this? Describe them in a few words.';
      ui.buttons = [EXPLAIN];
      ui.chat = 'Type a few words in the chat box below, for example: founders of small online shops.';
      say = `${ui.say}\n\n${ui.next || ''}`;
    } else {
      ui.say = 'Lobster is reading what Google\'s AI says about who buys from you.';
      ui.buttons = [{ label: 'Check again', args: {}, primary: true }, EXPLAIN];
      delete ui.input;
    }
  }
  if (step === 'targets_wait' || step === 'targets') Object.assign(ui, targetsUi(step, s, extra));
  if ((step === 'targets_wait' || (step === 'targets' && (s.targets || []).some((x) => x.raw))) && s.t1 && s.t1.merged && !s.t1.error && !s.targets_handed) out_note = targetsNote(s);
  if (step === 'lobster_search' && s.targets_ok && s.pp) {
    if (s.pp.job) {
      const names = s.pp.job.names;
      ui.steps = ['Brands found', 'Brands you keep', 'People at those brands']; ui.step_n = 3;
      ui.say = 'Step 3 of 3: Lobster is finding your buyer at the brands you kept. This takes about 30 seconds.';
      ui.wait = { started_at: s.pp.job.started_at, eta: 30, ready: ['pp'], ticks: [
        { k: 'pp', label: `Look for your buyer's job title at ${names.join(', ')}` },
        { k: 'pp', label: 'Check each person works there now, in the right role' },
        { k: 'pp', label: 'Leave out consultants, investors and agencies' },
      ], teach: 'Why: a buyer at a company you already picked is a buyer you already know fits.', tip: 'Jeff\'s tip: on the call, ask a question and then stay quiet. Jeff calls silence the biggest hack in these calls.' };
      ui.buttons = [EXPLAIN];
    } else if (s.pp.exhausted) {
      ui.say = `Lobster checked the people it found at ${(s.pp.searched || []).length} companies, and none matched your buyer yet. More companies give Lobster more people to check.`;
      ui.buttons = [{ label: 'Find more companies', args: { targets_more: true }, primary: true }, EXPLAIN];
    }
    say = ui.say || say;
  }
  if (extra.fast && (step === 'companies' || (step === 'lobster_search' && !s.targets_ok))) {
    const w = waitCard(step, s);
    if (w) { ui.say = w.say; ui.wait = w; ui.buttons = [EXPLAIN]; }
    else if (step === 'lobster_search' && !extra.lobsterNote && !s.search_capped) {
      // No search running yet (Jeff 14:58: no 'Show me' tap needed): the card starts it once by itself.
      ui.say = 'Lobster is finding your first buyer to invite. This takes about 20 seconds.';
      ui.wait = { kick: true, started_at: Date.now(), eta: 20, ready: ['run'], ticks: [{ k: 'run', label: 'Look for people with your buyer\'s job title' }, { k: 'run', label: 'Check they work at the right kind and size of company' }, { k: 'rank', label: 'Pick the best match for you' }], tip: 'Jeff\'s tip: on the call, ask a question and then stay quiet. Jeff calls silence the biggest hack in these calls.' };
      ui.buttons = [EXPLAIN];
    } else if (step === 'lobster_search' && extra.lobsterNote && !s.search_capped) ui.buttons = [{ label: 'Try again', args: {}, primary: true }, EXPLAIN];
  }
  if (!ui.say) ui.say = cardSay;
  if (why) ui.explain = why;
  else if (WHY[step]) ui.why = `${WHY[step]} ${pageLink(step)}`.trim(); // shown by the card's Explain toggle
  if (s.market === 'b2c' || !s.buyer_title || ui.wait || ['lobster', 'lobster_search', 'targets', 'targets_wait'].includes(step)) delete ui.confidence; // no bar before there is a buyer guess (Jeff 14:54)
  if (ui.next) say = `${say}\n\n${ui.next}`;
  wire(step, ui);
  const out = { say, step, buyer_confidence: `${profileConfidence(s)}%`, ui };
  if (out_note) { out.model_note = out_note; out.next_step = out_note; return out; }
  out.next_step = step === 'companies'
    ? 'Show say exactly, then call lobster_answer with no fields.'
    : 'Show say exactly as written and nothing else: no intro, no summary, no extra lines. Pass the user\'s reply to lobster_answer.';
  return out;
}

// Runs one company search after the reply is sent (Vercel waitUntil) and stores it in intake_searches.
// Round 19: the buyer question (s0) runs FIRST, because the infer card waits on it; the competitor queries
// (s1) follow. The DFS proxy runs one job at a time, so the two cannot run in parallel.
function startSearch(u, slot, qs, brand, website, buyerQ) {
  const id = `${slot}-${Date.now()}`;
  waitUntil((async () => {
    if (buyerQ) {
      let b;
      try {
        const g = await googleWithAio([buyerQ], 'United States');
        await sql`UPDATE lobster_users SET apify_spend_usd = apify_spend_usd + ${g.cost} WHERE id = ${u.id}`;
        b = { id: `s0-${id}`, done: true, buyer_aio: (g.results[0] && g.results[0].ai_overview) || '', cost: g.cost };
      } catch (e) { b = { id: `s0-${id}`, done: true, buyer_aio: '', error: e.message }; }
      await sql`UPDATE lobster_users SET intake_searches = COALESCE(intake_searches, '{}'::jsonb) || jsonb_build_object('s0', ${JSON.stringify(b)}::jsonb) WHERE id = ${u.id}`;
      await logEvent(u.id, 'intake_search', { slot: 's0', qs: [buyerQ], cost: b.cost || 0, found: [], error: b.error || null, aio_chars: b.buyer_aio.length });
    }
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
  const s0 = done.s0;
  if (s0 && s.s1 && s0.id === `s0-${s.s1.id}` && !s.buyer_aio_done) { s.buyer_aio = s0.buyer_aio || ''; s.buyer_aio_done = true; }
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
    if (rec.buyer_asked) { s.buyer_aio = rec.buyer_aio || ''; s.buyer_aio_done = true; }
    s.new_cards = true;
  }
  return fresh;
}

export async function intakeStart(u, { restart } = {}) {
  let s = st(u);
  if (restart) s = await save(u, { companies: [], restarted_at: new Date().toISOString(), lobster_feedback: s.lobster_feedback || [] });
  await logEvent(u.id, 'intake_start', { restart: !!restart, step: nextStep(s) });
  if (needsEmail(u)) return { ...emailScreen(u), next_step: 'Show say exactly and nothing else. Pass the reply to lobster_answer (email, code, resend, change_email or confirmed_link).' };
  if (['lobster_search', 'targets_wait', 'targets'].includes(nextStep(s)) || (nextStep(s) === 'lobster' && !s.lobsters) || s.lobster_good) return intakeAnswer(u, {}, Date.now() + 45000);
  // Card clients at a search step: go through intakeAnswer so finished searches are merged (no second wait card).
  if (u.ui_ok && ['infer_buyer', 'companies'].includes(nextStep(s))) return intakeAnswer(u, {}, Date.now() + 45000);
  return reply(s, {});
}

// One generic `answer` field, mapped by the current step (Jeff, 15 Dec): a client with a cached tool schema
// that lacks a newer field can still answer every card.
const YES = /^\s*(y|yes|yep|yeah|sure|right|correct|that'?s (them|right)|good|ok|okay)\b/i;
const NO = /^\s*(n|no|nope|not really)\b/i;
const UNSURE = /not sure|unsure|maybe|don'?t know|no idea/i;
function mapAnswer(u, a) {
  // Old cached schemas (no `answer`, no fu_* fields): a confirm_* true on a yes/no step means yes.
  if (!a.answer && (a.confirm_buyer === true || a.confirm_companies === true)) {
    const st0 = nextStep(st(u));
    if (st0 === 'fu_try' || st0 === 'fu_pay') return { [st0]: 'yes' };
  }
  const t = String(a.answer || '').trim(); if (!t) return a;
  const out = { ...a };
  if (needsEmail(u)) {
    if (/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(t)) out.email = t; else if (/^\D*\d{6}\D*$/.test(t)) out.code = t.replace(/\D/g, '');
    else if (/resend/i.test(t)) out.resend = true; else if (/change/i.test(t)) out.change_email = true; else out.confirmed_link = true;
    return out;
  }
  const s = st(u); const step = nextStep(s);
  const yn = UNSURE.test(t) ? 'unsure' : YES.test(t) ? 'yes' : NO.test(t) ? 'no' : null;
  if (s.route === 'lobsters' && s.companies_confirmed && !INVITE_STEPS.has(step) && /\b(10|ten) (more|buyers|people)|find more|batch of/i.test(t)) { out.find_more = true; return out; }
  if (s.route === 'lobsters' && s.companies_confirmed && !INVITE_STEPS.has(step) && /how are my (invites|emails)|my numbers|open rate|reply rate/i.test(t)) { out.metrics = true; return out; }
  if (step === 'market') out.market = t;
  else if (step === 'route') out.route = t;
  else if (step === 'website' || (step === 'b2c_done' && /\./.test(t))) out.website = t;
  else if (step === 'b2c_done' && /business|b2b/i.test(t)) out.market = 'b2b';
  else if (step === 'infer_buyer' && s.options && s.options.length) {
    const n = Number((t.match(/\d+/) || [])[0]);
    const i = n >= 1 && n <= s.options.length ? n - 1 : s.options.findIndex((o) => t.toLowerCase().includes(o.segment.toLowerCase()));
    if (i >= 0) out.pick = i;
  } else if (step === 'confirm_buyer' && yn === 'yes') out.confirm_buyer = true;
  else if ((step === 'fu_try' || step === 'fu_pay') && yn) out[step] = yn;
  else if (step === 'confirm_companies' && (yn === 'yes' || /looks right|skip/i.test(t))) out.confirm_companies = true;
  else if (step === 'lobster') {
    if (/another|next one|skip/i.test(t)) out.lobster_feedback = 'another';
    else if (yn === 'yes' || /good fit/i.test(t)) out.lobster_feedback = 'good';
    else { out.lobster_feedback = 'bad'; out.reason = t.replace(/^\s*(no|not a fit|not right)[:,.\s-]*/i, '') || t; }
  } else if (step === 'lobster_good' && /another|more/i.test(t)) out.find_another = true;
  else if (INVITE_STEPS.has(step) || /how are my (invites|emails)|my numbers/i.test(t)) Object.assign(out, mapInviteAnswer(step, t, yn));
  return out;
}

export async function intakeAnswer(u, a = {}, deadline = Date.now() + 45000) {
  a = mapAnswer(u, a);
  // Round 19 (Jeff, 15 Dec: 36 s spinner after typing a website): card clients never wait on a search inside a
  // tool call. The call returns at once with a wait card that polls lobster_email_status and teaches while it waits.
  // Text clients have no card to poll, so they keep the blocking waits.
  const fast = !!u.ui_ok;
  if (fast) deadline = Math.min(deadline, Date.now() + 3500);
  const wasNeeded = needsEmail(u);
  const e = await emailStep(u, a);
  if (e) return { ...e, next_step: 'Show say exactly and nothing else. Pass the reply to lobster_answer (email, code, resend, change_email or confirmed_link).' };
  if (wasNeeded) return reply(st(u), { lead: 'Confirmed.' });
  let s = st(u);
  const problems = [];
  if (a.market) {
    const m = String(a.market).toLowerCase(); const mk = /b2c|consum|customer|people|d2c|dtc/.test(m) ? 'b2c' : /b2b|business|compan/.test(m) ? 'b2b' : null;
    if (!mk) problems.push('Pick one:'); else s.market = mk;
  }
  if (a.route) {
    if (!s.market) s.market = 'b2b';
    const rr = String(a.route).toLowerCase(); const r = /fish|intro|warm/.test(rr) ? 'fishers' : /lob|paid|call/.test(rr) ? 'lobsters' : null;
    if (!r) problems.push('Pick one:');
    else { if (s.route && s.route !== r) s.route_switched_at = new Date().toISOString(); s.route = r; }
  }
  if (a.website) {
    const w = cleanSite(a.website);
    if (!w) problems.push("That doesn't look like a website (like acme.com).");
    else if (w !== s.website) {
      s.website = w;
      const [brand, line] = await Promise.all([websiteBrand(w).catch(() => null), productLine(w)]);
      s.brand = brand; s.product_line = line;
      s.companies = []; s.companies_searched = false; s.companies_confirmed = false; s.s1 = null; s.s2 = null; s.search2_done = false;
      s.email_topic = null; s.topic = null; s.email_topic_ok = false; // a new product needs its own topic
    }
  }
  if (a.domain_declined === true) s.domain_declined = true;
  // Target companies: picked by the user's AI from the web search, edited by the user in the card.
  if (Array.isArray(a.targets) && a.targets.length) {
    const have = new Set((s.targets || []).filter((x) => !x.raw || x.removed).map((x) => squash(x.name))); // raw names are only Google's guesses: the AI's checked copy replaces them
    const add = a.targets.slice(0, 12).map((o) => ({ name: clip(o.name, 60), website: clip(String(o.website || '').replace(/^https?:\/\//, '').replace(/\/.*$/, ''), 60), what: clip(o.what, 80), size: clip(o.size, 20), why: clip(o.why, 140) })).filter((o) => o.name && !have.has(squash(o.name)));
    s.targets = [...(s.targets || []).filter((x) => !x.raw || x.removed), ...add].slice(0, 16); // the AI's checked list replaces the raw names
    s.targets_handed = true;
  }
  if (Array.isArray(a.targets_drop)) { const kept = (s.targets || []).filter((x) => !x.removed); for (const i of a.targets_drop) { const x = kept[Number(i)]; if (x) x.removed = true; } }
  if (a.targets_add) { const n = clip(a.targets_add, 60); if (n && !(s.targets || []).some((x) => squash(x.name) === squash(n))) (s.targets = s.targets || []).push({ name: n, added: true, why: 'Added by you.' }); }
  if (a.targets_more === true) { s.targets_ok = false; s.t1 = null; s.t1_results = null; s.targets_handed = false; s.t1_more = true; }
  if (a.targets_retry === true) { s.t1 = null; s.t1_results = null; }
  if (a.targets_ok === true && (s.targets || []).some((x) => !x.removed)) {
    s.targets_ok = true;
    const searched = new Set((s.pp && s.pp.searched) || []);
    s.pp = { ...(s.pp || {}), queue: s.targets.filter((x) => !x.removed && !searched.has(x.name)).map((x) => x.name), people: (s.pp && s.pp.people) || [], job: null };
    s.lobsters = null; s.lobster_idx = 0; s.l1 = null;
  }
  if (a.change_buyer === true) { for (const k of ['buyer_title', 'buyer_company', 'buyer_size']) s[k] = null; s.buyer_confirmed = false; s.companies_confirmed = false; s.s2 = null; s.search2_done = false; }
  // The invite topic (Jeff, 15 Dec 14:41): the product's job, proposed by the user's AI at the buyer guess, confirmed before the first invite.
  if (a.email_topic) { const t = clip(String(a.email_topic).toLowerCase().replace(/[^a-z0-9 &/+-]/g, ' ').replace(/\s+/g, ' '), 40).trim(); if (t) { s.email_topic = t; s.topic = t; s.email_topic_ok = !!a.topic_confirm; await sql`UPDATE lobster_users SET email_topic = ${t} WHERE id = ${u.id}`; } }
  if (a.topic_confirm === true && s.email_topic) s.email_topic_ok = true;
  if (a.topic_change === true) s.email_topic_ok = false;
  if (Array.isArray(a.options) && a.options.length) {
    s.options = a.options.slice(0, 4).map((o) => ({ segment: clip(o.segment, 50), title: clip(o.title, 120), company: clip(o.company, 60), size: clip(o.size, 30), why: clip(o.why, 140) })).filter((o) => o.segment && o.title);
    if (Array.isArray(a.not_for)) s.not_for = a.not_for.slice(0, 4).map((x) => clip(x, 50)).filter(Boolean);
  }
  if (a.pick != null && s.options && s.options[Number(a.pick)]) {
    const o = s.options[Number(a.pick)];
    a.guess = { title: o.title, company: o.company, size: o.size, why: o.why }; a.confirm_buyer = true; s.segment = o.segment;
  }
  if (a.guess && typeof a.guess === 'object') {
    const g = a.guess;
    if (g.title) a.buyer_title = g.title; if (g.company) a.buyer_company = g.company; if (g.size) a.buyer_size = g.size;
    s.guessed = true; s.guess_why = clip(g.why || '', 140);
  }
  for (const k of ['fu_try', 'fu_pay']) if (a[k] != null && a[k] !== '') { const v = String(a[k]).toLowerCase(); s[k] = /^(y|true)/.test(v) ? 'yes' : /^(no|n$|false)/.test(v) ? 'no' : 'unsure'; }
  const changedBuyer = ['buyer_title', 'buyer_company', 'buyer_size'].filter((k) => a[k] && clip(a[k]) !== s[k]);
  for (const k of changedBuyer) s[k] = clip(a[k]);
  if (changedBuyer.length || a.change_buyer === true) { s.buyer_confirmed = false; s.companies_confirmed = false; s.lobsters = null; s.l1 = null; s.lobster_idx = 0; s.lobster_good = null; }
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
  if (s.website && !s.s1 && s.market !== 'b2c') s.s1 = startSearch(u, 's1', [`${brand} competitors`, `${brand} alternatives`], brand, s.website, `who is the ideal buyer for ${brand}?`);
  const buyerKey = `${s.buyer_title}|${s.buyer_company}`;
  if (s.website && s.buyer_title && s.buyer_company && (!s.s2 || s.s2.key !== buyerKey || a.search_companies === true)) {
    s.s2 = { ...startSearch(u, 's2', [`best software for ${s.buyer_title} at ${s.buyer_company}`, `${brand} vs`], brand, s.website), key: buyerKey };
    s.search2_done = false;
  }
  let fresh = await mergeSearches(u, s);
  if (s.route === 'lobsters' && s.companies_confirmed && !s.targets_ok) {
    if (!s.t1) s.t1 = startTargetSearch(u, s, { more: !!s.t1_more });
    await mergeTargetSearch(u, s);
  }
  // Infer step: give the competitor search a few seconds so the AI's guess can use it.
  if (!fast && nextStep(s) === 'infer_buyer' && s.s1 && !s.buyer_aio_done) {
    const until = Math.min(deadline - 3000, Date.now() + 35000);
    while (!s.buyer_aio_done && Date.now() < until) { await new Promise((r) => setTimeout(r, 1500)); fresh = (await mergeSearches(u, s)) || fresh; }
  }
  // A search that never came back (proxy busy or hung) must not hold the card forever.
  if (nextStep(s) === 'infer_buyer' && s.s1 && !s.buyer_aio_done && Date.now() - (s.s1.started_at || 0) > 95000) { s.buyer_aio_done = true; s.buyer_aio = s.buyer_aio || ''; }
  if (fast && s.buyer_confirmed && s.fu_pay != null && !s.search2_done && !s.companies_confirmed && s.s2) s.s2_wait = true;
  // Same give-up for search 2: the companies step must not hold the user forever.
  if (s.s2_wait && !s.search2_done && Date.now() - (s.s2.started_at || 0) > 95000) s.search2_done = true;
  if (!fast && s.buyer_confirmed && s.fu_pay != null && !s.search2_done && !s.companies_confirmed) {
    // The user is waiting on the cards now: give search 2 up to ~30 s to land.
    const until = Math.min(deadline - 3000, Date.now() + 30000);
    while (!s.search2_done && Date.now() < until) { await new Promise((r) => setTimeout(r, 1500)); fresh = (await mergeSearches(u, s)) || fresh; }
    if (!s.search2_done) searchNote = 'Still searching. Call lobster_answer with no fields in a few seconds to get the cards.';
  }
  if (fresh && fresh.error) searchNote = `Search failed: ${fresh.error}`;
  let lobsterNote;
  // Never show someone the user already judged (Jeff, 15 Dec: same person shown 3 times).
  const judged = new Set((s.lobster_feedback || []).map((x) => x.linkedin).filter(Boolean));
  const skipJudged = () => { while (s.lobsters && (s.lobster_idx || 0) < s.lobsters.length && judged.has(s.lobsters[s.lobster_idx || 0].linkedin) && !a.lobster_feedback) s.lobster_idx = (s.lobster_idx || 0) + 1; };
  skipJudged();
  if (s.route === 'lobsters' && s.companies_confirmed) {
    const fb = String(a.lobster_feedback || '').toLowerCase();
    // A reason typed in the card arrives without the AI's refine: turn it into exclusions here.
    if (fb === 'bad' && a.reason && !a.refine) {
      const ex = [...exclusionsFrom(a.reason), ...(String(a.reason).match(/\b(consultanc\w*|consultant|agenc\w*|freelanc\w*|fractional|recruit\w*|student|intern|investor|vc)\b/gi) || [])].map((x) => x.toLowerCase());
      if (ex.length) a.refine = { exclude_keywords: [...new Set(ex)] };
    }
    const cur = s.lobsters && s.lobsters[s.lobster_idx || 0];
    if (a.refine && typeof a.refine === 'object') {
      const pr = s.prefs || {};
      for (const k of ['exclude_keywords', 'include_keywords', 'titles', 'exclude_titles']) if (Array.isArray(a.refine[k])) pr[k] = [...new Set([...(pr[k] || []), ...a.refine[k].map((x) => clip(x, 40)).filter(Boolean)])].slice(0, 8);
      s.prefs = pr;
      if (s.lobsters) s.lobsters = s.lobsters.slice(0, (s.lobster_idx || 0) + (fb && fb !== 'good' ? 1 : 0));
      // A refined search starts again at page 1: paging a new query to page 2 found nobody (15 Dec test).
      if (s.l1) { s.l1.collected = true; s.l1.page = 0; }
      await logEvent(u.id, 'lobster1_refine', pr);
    }
    if (fb && cur) {
      s.lobster_feedback = [...(s.lobster_feedback || []), { name: cur.name, linkedin: cur.linkedin, verdict: fb, reason: clip(a.reason || '', 200), at: new Date().toISOString() }];
      await logEvent(u.id, 'lobster1_feedback', { verdict: fb, reason: a.reason || null });
      judged.add(cur.linkedin);
      if (fb === 'good') { s.lobster_good = cur; s.inv = {}; s.more = null; } else s.lobster_idx = (s.lobster_idx || 0) + 1;
      while (s.lobsters && (s.lobster_idx || 0) < s.lobsters.length && judged.has(s.lobsters[s.lobster_idx].linkedin)) s.lobster_idx += 1;
    }
    if (a.find_another === true) { s.lobster_good = null; s.inv = {}; s.more = null; s.billing_needed = false; s.lobster_idx = (s.lobster_idx || 0) + (fb ? 0 : 1); }
    if (s.targets_ok && s.pp) {
      await mergePeopleBatch(u, s);
      const ready = s.pp.people.filter((p) => !judged.has(p.linkedin));
      if (!s.lobster_good && (!s.lobsters || (s.lobster_idx || 0) >= s.lobsters.length)) {
        if (ready.length) { s.lobsters = ready; s.lobster_idx = 0; }
        else s.lobsters = null;
      }
      // Keep one batch ahead so the next person is ready.
      if (!s.pp.job && s.pp.queue.length && ready.length < 3) startPeopleBatch(u, s);
      s.pp.exhausted = !s.pp.job && !s.pp.queue.length && !ready.length;
    }
    if (false && !s.targets_ok && !s.lobster_good && (!s.lobsters || (s.lobster_idx || 0) >= s.lobsters.length)) { // company-first only: never the title-only search
      if (!s.l1 || s.l1.collected) {
        const page = s.l1 && s.l1.collected ? (s.l1.page ?? 1) + 1 : 1;
        const r = await startLobsterSearch(u, { ...s, page }, deadline);
        if (r.capped) { lobsterNote = 'Your free LinkedIn search credit is used up. Tap Ask Jeff for more and Jeff tops up your account.'; s.search_capped = true; }
        else if (r.failed) lobsterNote = 'The search did not start. Tap Try again.';
        // (Bug 15 Dec 14:59: a line inserted here in round 20b broke this else-chain, so l1 was never saved: no wait card,
        // and every Show me started a new paid search.)
        else if (r.run_id || r.busy) { s.search_capped = false; s.l1 = { run_id: r.run_id || (s.l1 && s.l1.run_id), titles: r.titles, excl: r.excl, range: r.range, page, collected: false, started_at: Date.now() }; }
      }
      if (s.l1 && !s.l1.collected && s.l1.run_id) {
        const c = await collectLobsters(u, s, deadline - 3000);
        if (c.ranked) {
          s.l1.collected = true;
          const seen = new Set((s.lobster_feedback || []).filter((x) => x.verdict !== 'good').map((x) => x.linkedin).concat((s.lobster_feedback || []).filter((x) => x.verdict === 'good').map((x) => x.linkedin)));
          s.lobsters = c.ranked.filter((p) => !seen.has(p.linkedin));
          s.lobster_idx = 0;
          if (!s.lobsters.length) lobsterNote = 'Nobody matched that tighter search; that happens. Tap Show me to try again.';
        }
      }
    }
  }
  const extra = { fast };
  if (a.topup_request === true && !s.topup_requested && !s.lobster_good) { s.topup_requested = new Date().toISOString(); await logEvent(u.id, 'topup_request', { what: 'search_credit' }); }
  // After a Good fit: the invite steps (lib/invite.js) load the draft, send, metrics, 10 more and billing.
  if (s.route === 'lobsters' && s.companies_confirmed && (s.lobster_good || s.more || a.metrics === true || a.find_more === true) && (s.inv_on || (s.inv_on = await inviteLive()))) {
    if (a.find_more === true && !s.lobster_good) s.more_direct = true;
    Object.assign(extra, await inviteAdvance(u, s, a));
  }
  if (problems.length) extra.problem = problems[0];
  if (a.route) extra.routeJustSet = true;
  if (a.market) extra.marketJustSet = true;
  if (lobsterNote) extra.lobsterNote = lobsterNote;
  if (a.lobster_feedback) { extra.feedback = String(a.lobster_feedback).toLowerCase(); extra.reason = clip(a.reason || '', 120); }
  if (a.explain === true) extra.explain = true;
  if (a.fu_try != null) extra.fuJust = 'fu_try';
  if (a.fu_pay != null) extra.fuJust = 'fu_pay';
  if (searchNote && /failed/.test(searchNote) && nextStep(s) === 'companies') extra.problem = 'Search hiccup, say "retry".';
  const out = reply(s, extra);
  s.new_cards = false;
  await save(u, s);
  await logEvent(u.id, 'intake_answer', { fields: Object.keys(a), step: nextStep(s), problems: problems.length });
  return out;
}
