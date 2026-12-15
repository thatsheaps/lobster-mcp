import { inviteStatusKeys } from './invite.js';
import { targetStatusKeys } from './targets.js';
import { sql, logEvent } from './db.js';
import { decrypt } from './crypto.js';
import { BASE } from './http.js';
import { accountLinkToken } from './auth.js';
import { startRun, waitRun, settleRuns, runState } from './apify.js';
import { scoreFisher, scoreLobster, fishersTable, SCORING_KEY } from './score.js';
import { nsCall, nsSendEmail } from './nitrosend.js';
import { nsAuth } from './nsoauth.js';
import { googleWithAio } from './dfs.js';
import { buildFooterForUser } from './footer.js';
import { setupLobster, setupStatus, nsConnectLink } from './setup.js';
import { contactJeff, withContact } from './contact.js';
import { planSteps, runHunt } from './hunt.js';
import { findAdjacent } from './adjacent.js';
import { intakeStart, intakeAnswer, nextStep } from './intake.js';
import { websiteBrand, domainStem, squash } from './footer.js';

const withFooter = (body, footer) => (footer && !String(body).includes(footer) ? `${String(body).trimEnd()}\n\n--\n${footer}` : body);
import { METHOD, lobsterEmail, screeningEmail, ADVISOR_SCRIPT, SCREENING_SCRIPT, referralAsk } from './method.js';

const SALES_TITLES = ['Account Executive', 'Sales Development Representative', 'Business Development Representative', 'Account Manager', 'Partnerships Manager', 'Sales Manager', 'Head of Sales', 'VP Sales'];
const str = (d) => ({ type: 'string', description: d });
const arr = (d) => ({ type: 'array', items: { type: 'string' }, description: d });

export const TOOLS = [
  { name: 'lobster_email_status', description: 'Used by the Lobster card only: whether the user has confirmed their email, and which background searches have finished. Read-only. Free.', inputSchema: { type: 'object', properties: {} } },
  { name: 'lobster_start', description: 'Call this first when the user greets you, types "Start Lobster" (or start, or lobster), asks what Lobster MCP is or does, or wants to start or start over. Starts Lobster MCP for this user: returns a short welcome that explains the two routes (Fishers: warm intros; Lobsters: direct discovery calls) and the first question, or picks up where the user left off. restart: true starts over from the first question. Free and instant.', inputSchema: { type: 'object', properties: { restart: { type: 'boolean', description: 'true to clear the saved answers and start over' }, no_cards: { type: 'boolean', description: 'true when the user says they see no card or buttons: switches to plain text questions' } } } },
  { name: 'lobster_answer', description: 'Saves the user\'s answers about their route and buyer (any subset of fields, one question at a time) and returns the next question, the buyer confidence, and company cards (companies that sell to the same buyer, each with a match confidence). Searching companies takes about 20 seconds and uses about US$0.02 of search credit. Sends nothing.', inputSchema: { type: 'object', properties: {
    answer: { type: 'string', description: 'The user\'s reply to whatever the current card asks, in their words (yes, no, not sure, a pick by name or number, a website, a reason). The server maps it to the current step. Use this when no other field clearly fits.' },
    options: { type: 'array', description: 'When the step is infer_buyer: 2-4 buyer segments, best first by the Lobster rules', items: { type: 'object', properties: { segment: { type: 'string' }, title: { type: 'string', description: 'Short LinkedIn job titles, comma-separated' }, company: { type: 'string' }, size: { type: 'string' }, why: { type: 'string' } } } },
    not_for: { type: 'array', items: { type: 'string' }, description: 'Who the product is not for (short plain names)' },
    pick: { type: 'integer', description: 'Index of the buyer option the user picked (sent by the card)' },
    guess: { type: 'object', description: 'Your best guess at the buyer when the step is infer_buyer (made by you from the facts and rules given, without asking the user)', properties: { title: { type: 'string', description: 'Short LinkedIn job titles, comma-separated' }, company: { type: 'string', description: 'The kind of company' }, size: { type: 'string', description: 'Staff range, like 11-50' }, why: { type: 'string', description: 'One short line on why this person' } } },
    fu_try: { type: 'string', enum: ['yes', 'no', 'unsure'], description: 'Would the buyer try it themselves after the call' },
    fu_pay: { type: 'string', enum: ['yes', 'no', 'unsure'], description: 'Does the buyer already pay for something like it' },
    market: { type: 'string', enum: ['b2b', 'b2c'], description: 'Who the user sells to: b2b = businesses, b2c = consumers. Asked first.' },
    route: { type: 'string', enum: ['fishers', 'lobsters'], description: 'fishers = warm intros, lobsters = paid calls (also used to switch later)' },
    website: str('Their product website, for example acme.com'),
    buyer_title: str('Short LinkedIn job titles only, comma-separated, for example "Head of Ecommerce, Email Marketing Manager, Founder". Put any other detail the user gives (industry, exclusions like "not agencies", revenue) into buyer_company, not here.'),
    buyer_company: str('What kind of company the buyer works at, plus any detail that is not a job title, for example "Expert networks" or "Ecommerce brands, not agencies"'),
    buyer_size: str('Staff count of those companies, for example "10-100"'),
    confirm_buyer: { type: 'boolean', description: 'true when the user confirms the buyer summary' },
    keep_companies: arr('Companies (names or card numbers) the user says do sell to their buyer'),
    remove_companies: arr('Companies (names or card numbers) the user says do not sell to their buyer'),
    add_companies: arr('Companies the user adds'),
    confirm_companies: { type: 'boolean', description: 'true when the user says the company list looks right' },
    search_companies: { type: 'boolean', description: 'true to run the company search again' },
    explain: { type: 'boolean', description: 'true when the user asks why, what this step means, or for proof it works' },
    invite_ok: { type: 'boolean', description: 'true when the user says the invite email looks right (step invite_preview); the next card lists who gets it' },
    invite_send: { type: 'boolean', description: 'true when the user says the invite email is OK to send (step invite_preview)' },
    invite_subject: str('The rewritten invite subject, when the user asked to change the email'),
    invite_text: str('The full rewritten invite email body, when the user asked to change the email'),
    find_more: { type: 'boolean', description: 'true to find 10 more people like the good fit' },
    fit_ids: { type: 'array', items: { type: 'integer' }, description: 'Ids of the people from the 10-more list that fit' },
    not_fit_ids: { type: 'array', items: { type: 'integer' }, description: 'Ids of the people from the 10-more list that do not fit' },
    metrics: { type: 'boolean', description: 'true when the user asks how their invites are doing (opens, replies, bounces)' },
    billing_check: { type: 'boolean', description: 'true when the user says they paid for more contacts' },
    cap: { type: 'integer', description: 'Card only: how many $100 calls the user can pay for' },
    reply_id: { type: 'integer', description: 'Card only: a reply the user labels' },
    positive: { type: 'boolean', description: 'Card only: true when that reply was a yes' },
    gmail_check: { type: 'boolean', description: 'Card only: the user says Gmail is connected' },
    notify_me: { type: 'boolean', description: 'Card only: tell the user when a coming-soon feature is ready' },
    confirm_send: { type: 'boolean', description: 'Set ONLY by the Send button inside the card. Never set this yourself.' },
    sender_change: { type: 'boolean', description: 'Card only: show who invites send from' },
    sender_request: str('Card only: the address the user wants to send from'),
    domain_declined: { type: 'boolean', description: 'Card only: the website is not the email domain' },
    targets: { type: 'array', description: 'When the step is targets_wait: 8-10 real companies that match the buyer, picked from the search results given', items: { type: 'object', properties: { name: { type: 'string' }, website: { type: 'string' }, what: { type: 'string' }, size: { type: 'string' }, why: { type: 'string' } } } },
    targets_ok: { type: 'boolean', description: 'true when the user says the company list looks right' },
    targets_more: { type: 'boolean', description: 'true to find more companies like these' },
    targets_drop: { type: 'array', items: { type: 'integer' }, description: 'Card only: companies dropped' },
    targets_add: str('A company the user adds to the list'),
    targets_retry: { type: 'boolean', description: 'Card only: run the company search again' },
    send_now: { type: 'boolean', description: 'Card only: send to the picked person now while the list fills' },
    calls_goal: { type: 'integer', description: 'How many $100 calls the user wants in the first round (5, 10, 20 or their own number)' },
    calls_change: { type: 'boolean', description: 'Card only: change the number of calls' },
    email_topic: str('2-4 lowercase words naming the job the product does for its users, like "email marketing" (never a job title)'),
    topic_confirm: { type: 'boolean', description: 'Card only: the user confirms the topic' },
    topic_change: { type: 'boolean', description: 'Card only: change the topic' },
    proof_url: str('A third-party link that shows the product is real (video, review, news story), pasted by the user or picked'),
    proof_options: { type: 'array', description: 'When the step is proof_link and the user asked you to find one: 2-3 pages on OTHER websites about the product, from your web search', items: { type: 'object', properties: { url: { type: 'string' }, title: { type: 'string' }, source: { type: 'string', description: 'Site name, like YouTube or TechCrunch' } } } },
    proof_pick: { type: 'integer', description: 'Card only: index of the picked link' },
    proof_skip: { type: 'boolean', description: 'true when the user skips the link' },
    proof_change: { type: 'boolean', description: 'Card only: ask for a different link' },
    topup_request: { type: 'boolean', description: 'Card only: the user asks Jeff for more contacts' },
    email: str('The user\'s email (first step: a code is emailed to it)'),
    code: str('The 6-digit code from the email'),
    resend: { type: 'boolean', description: 'true to email a new code' },
    change_email: { type: 'boolean', description: 'true to enter a different email' },
    lobster_feedback: { type: 'string', enum: ['good', 'bad', 'another'], description: 'The user\'s verdict on the buyer shown: good fit, not a fit (bad), or show another' },
    reason: str('Why the buyer shown is not a fit, in the user\'s words'),
    refine: { type: 'object', description: 'What to change in the next search, from the user\'s reason (learn from every not-a-fit): keywords to exclude or include (industry words like "wellness"), titles to add or exclude', properties: { exclude_keywords: arr('Words to keep out, for example ["wellness", "agency"]'), include_keywords: arr('Words to require'), titles: arr('Job titles to add'), exclude_titles: arr('Job titles to drop') } },
    find_another: { type: 'boolean', description: 'true to look for another buyer after a good fit' },
    change_buyer: { type: 'boolean', description: 'true when the user wants to redo their buyer answers' },
    confirmed_link: { type: 'boolean', description: 'true when the user says they tapped the confirm link' },
  } } },
  { name: 'setup_lobster', description: 'Saves a new Lobster MCP user\'s setup answers: LinkedIn profile URL, product website, and optionally who buys the product (icp). Accepts any subset of the fields; each call checks and saves the fields given and returns the next missing question (ask_next) or field problems. When all answers are in it returns setup_done with the product brand and a next_step. Sends nothing. Free.', inputSchema: { type: 'object', properties: { linkedin_url: str('Their LinkedIn profile URL or handle (linkedin.com/in/...)'), website: str('Their product website, for example acme.com'), icp: str('Optional: who buys the product (buyer title, industry, company size), for example "heads of growth at B2B SaaS startups"'), skip_icp: { type: 'boolean', description: 'true when the user skips the who-buys question' }, proof_url: str('Optional third-party link about the product (press, funding news, G2). Default: the website.') } } },
  { name: 'whoami', description: 'Returns the user\'s setup status: saved setup fields, missing fields, Nitrosend connection and a suggested next step. Free.', inputSchema: { type: 'object', properties: {} } },
  { name: 'lobster_method', description: 'Returns Jeff Deutsch\'s Lobster Method: the 7 steps, Fisher criteria, 60-10-1 rule, senpai principle and funnel math.', inputSchema: { type: 'object', properties: {} } },
  { name: 'find_competitors', description: 'Searches Google for a product ("<product> alternatives", "<product> competitors", "best <category>") and returns likely competitors (names bolded in Google\'s AI Overviews, most mentioned first) plus the overviews and top results. About US$0.01 of search credit.', inputSchema: { type: 'object', properties: { product: str('Product or company name (default: the brand of the website saved in setup)'), category: str('What it is, for example "email marketing software" (makes the search sharper)'), location: str('Google location, default "United States"') } } },
  { name: 'build_email_footer', description: 'Builds a plain-text email footer (name, title, LinkedIn, website) from a LinkedIn profile and saves it as the user\'s footer. About US$0.01 of search credit.', inputSchema: { type: 'object', required: ['linkedin_url', 'website'], properties: { linkedin_url: str('Your LinkedIn profile URL'), website: str('Your product website, for example acme.com'), title: str('Override the title from LinkedIn'), company: str('Company to show after your title (default: your LinkedIn company when it matches the website)') } } },
  { name: 'set_footer', description: 'Saves the user\'s plain-text email footer, which draft_lobster_email and queue_cold_send append to emails. An empty footer removes it. Free.', inputSchema: { type: 'object', required: ['footer'], properties: { footer: str('The footer text, plain text, up to 6 lines. No HTML.') } } },
  { name: 'find_adjacent_companies', description: 'Finds adjacent companies: companies with sales teams that sell a different product to the same buyers (same persona, industry, company size), from Google AI Overviews. Used when direct competitors are too small to have many ex-salespeople; pass the result to find_fishers. Saves icp when given. About US$0.01 of search credit.', inputSchema: { type: 'object', properties: { icp: str('Who buys the product: buyer title, industry and company size, for example "ecommerce founders at DTC brands"'), product: str('Product or brand name (default: the website brand)') } } },
  { name: 'find_fishers', description: 'Finds Fishers: people who used to work in sales at the given competitors (for example ex-Klaviyo account executives). Searches page by page (next page, next competitor, then any location) until 25 people score 60+ or the free credit runs out, and returns a ranked fishers_list with a weighted 0-100 Fisher score (Recent 30, Book 30, Career 25, Non-compete 15; color band) and the running total toward 100 Fishers at 60+. Unfinished searches continue with check_search and the search_id. About US$0.20 of Apify credit per search.', inputSchema: { type: 'object', properties: { companies: arr('Up to 5 competitors they used to sell for (names or LinkedIn company URLs). One search covers all of them.'), adjacent: { type: 'boolean', description: 'true when companies are adjacent companies (same buyers, different product) from find_adjacent_companies' }, company: str('Or one company'), competitors: arr('Your competitors. People who now work at one are flagged.'), titles: arr('Past sales titles to match (default: AE, SDR, BDR, AM, partnerships, sales leaders)'), locations: arr('Locations, for example "United States" or "Australia"'), max_people: { type: 'integer', minimum: 5, maximum: 25, description: 'Default 25' } } } },
  { name: 'find_lobsters', description: 'Finds Lobsters: people who currently hold the given buyer titles, optionally at given companies. Uses Apify credit.', inputSchema: { type: 'object', required: ['titles'], properties: { titles: arr('Current job titles of your buyer, for example "Head of Growth"'), companies: arr('Target companies (names or LinkedIn URLs). Optional.'), locations: arr('Locations'), max_people: { type: 'integer', minimum: 5, maximum: 25 } } } },
  { name: 'check_search', description: 'Continues a find_fishers search (search_id) or returns the results of a find_lobsters run (run_id).', inputSchema: { type: 'object', properties: { search_id: { type: 'integer', description: 'From find_fishers' }, run_id: str('From find_lobsters'), competitors: arr('Your competitors (for Fisher scoring)') } } },
  { name: 'score_people', description: 'Re-scores the people from a finished search on the 4 Fisher criteria (long career at the target, left recently, book of business, not at a competitor now). Free.', inputSchema: { type: 'object', required: ['run_id', 'target_company'], properties: { run_id: str('Search run id'), target_company: str('The company they used to sell for'), competitors: arr('Your competitors'), min_total: { type: 'integer', description: 'Only return people scoring at least this (0-100)' } } } },
  { name: 'draft_lobster_email', description: 'Returns the "Paid advisory offer" email (initial and follow-up) for one Fisher as a preview, filled with the given names and links plus the user\'s footer. Product, sender name, LinkedIn and proof link default to the user\'s setup. Sends nothing. The template is the one that got Nitrosend 1 positive reply per 12 contacts.', inputSchema: { type: 'object', properties: { first_name: str('The Fisher\'s first name'), company: str('The competitor they ran sales for (their ex-employer)'), product_name: str('Product name (default: from setup)'), sender_name: str('Sender full name (default: from LinkedIn)'), sender_linkedin: str('Sender LinkedIn URL (default: from setup)'), about_product: str('A third-party link about the product: press, funding news, G2 (default: from setup)') } } },
  { name: 'connect_nitrosend', description: 'Returns a link that connects the user\'s free Nitrosend account to Lobster MCP (so Fisher emails send from their own address), or the connection and Outreach status if already connected. The connection happens on Nitrosend\'s site; no password or API key is needed in the chat.', inputSchema: { type: 'object', properties: {} } },
  { name: 'queue_cold_send', description: 'Adds people as leads in the user\'s Nitrosend Outreach and creates a draft outreach with the given email. The draft does not send until the user presses Start sending in Nitrosend. Counts against the user\'s 100 cold sends.', inputSchema: { type: 'object', required: ['name', 'subject', 'body', 'people'], properties: { name: str('Name for this outreach, for example "Ex-Klaviyo Fishers Dec"'), subject: str('Subject, for example "Paid consulting offer"'), body: str('Plain text. Liquid merge fields work: {{ contact.first_name | default: "there" }}'), people: { type: 'array', maxItems: 25, items: { type: 'object', required: ['email'], properties: { email: str('Personal email'), first_name: str(''), last_name: str(''), company: str('Company they handled (shown as {{ outreach.company }})'), title: str('') } } } } } },
  { name: 'send_status', description: 'Returns the user\'s Nitrosend Outreach status: sending on or off, connected mailboxes, warm-up and outreaches.', inputSchema: { type: 'object', properties: {} } },
  { name: 'screening_call_email', description: 'Returns a reply for a Fisher who said yes, offering a 15-minute chat at times in their timezone (no Calendly link, per the senpai principle), plus the screening call questions.', inputSchema: { type: 'object', properties: { first_name: str(''), sender_name: str(''), slots: arr('Two windows in their timezone, for example "Tue 9 Dec between 8-10am"'), their_timezone: str('For example "ET" or "AEDT"') } } },
  { name: 'advisor_call_script', description: 'Returns the agenda for the paid 1-hour advisor call and the "page of notes" rule.', inputSchema: { type: 'object', properties: {} } },
  { name: 'referral_ask', description: 'Returns a referral ask for after a call. kind great_fit asks for intros; not_fit asks who else sold to the buyer.', inputSchema: { type: 'object', properties: { first_name: str(''), kind: { type: 'string', enum: ['great_fit', 'not_fit'] }, sender_name: str('') } } },
  { name: 'my_usage', description: 'Returns the user\'s access status, Apify credit used (of US$1 free) and cold sends used (of 100).', inputSchema: { type: 'object', properties: {} } },
  { name: 'set_apify_token', description: 'Returns a private link where the user can add their own Apify API token, used after the free US$1 of credit.', inputSchema: { type: 'object', properties: {} } },
  { name: 'request_unlimited', description: 'Sends one request to the Nitrosend team to lift the user\'s 100 cold send limit.', inputSchema: { type: 'object', properties: { reason: str('What is being sent and to whom, in one or two sentences') } } },
];

const text = (t) => ({ content: [{ type: 'text', text: typeof t === 'string' ? t : JSON.stringify(t, null, 2) }] });
const fail = (t) => ({ content: [{ type: 'text', text: t }], isError: true });
const accountUrl = (u) => `${BASE()}/account?t=${accountLinkToken(u.id)}`;

function gate(u) {
  if (u.status === 'approved') return null;
  if (u.status === 'rejected') return fail('Your Lobster MCP access was not approved. Contact Jeff Deutsch if you think this is a mistake.');
  return null;
}

function companyRef(c) { return c.trim(); }

async function apifyGuard(u, kind, input, deadline, opts) {
  // Workshop budget (Jeff, 8 Dec 15:26): free Apify credit across all users stops at US$60 total.
  if (!u.apify_token_enc) {
    const tot = Number((await sql`SELECT COALESCE(sum(apify_spend_usd), 0) AS t FROM lobster_users WHERE apify_token_enc IS NULL`)[0].t);
    if (tot >= Number(process.env.APIFY_TOTAL_CAP_USD || 60)) return { stop: fail(`The free workshop search credit is used up for today. First option: ask Jeff Deutsch to whitelist you for more (contact below). Second option: add your own Apify token: ${accountUrl(u)}`) };
  }
  const r = await startRun(u, kind, input, deadline, opts);
  if (r.failed) return { stop: fail(`Search could not start: ${r.message}`) };
  if (r.capped) {
    const cap = Number(u.apify_cap_usd);
    return { stop: fail(`Your free search credit is used up. First option: ask Jeff Deutsch to whitelist you for more (contact below). Second option: add your own Apify API token (US$${(cap - Number(r.remaining || 0)).toFixed(2)} of US$${cap.toFixed(2)} used; a search needs about US$0.20): ${accountUrl(u)}\nApify's free plan includes US$5 of usage a month: https://console.apify.com/sign-up, then Settings > API & Integrations.`) };
  }
  if (r.busy) return { stop: fail(r.run_id ? `You already have a search running (run_id ${r.run_id}). Call check_search with that run_id first.` : 'Another of your searches is starting. Wait a few seconds, then try again.') };
  return r;
}

async function huntReply(u, hunt, deadline) {
  const r = await runHunt(u, hunt, { start: (input) => apifyGuard(u, 'fishers', input, deadline), deadline, accountUrl: accountUrl(u), contact: contactJeff(u, 'credit') });
  return text(r);
}

async function finish(u, runId, mode, target, competitors, minTotal = 0, deadline) {
  const w = await waitRun(u, runId, deadline);
  if (w.notFound) return fail('No search with that run_id on your account.');
  if (w.running) return text({ status: 'still_running', run_id: runId, next: 'Call check_search with this run_id in about 30 seconds.' });
  let people;
  const isFisher = mode === 'fisher' || (mode === 'auto' && w.run.kind === 'fishers');
  if (isFisher) {
    // Score each person against every searched competitor and keep their best match.
    const targets = target ? [target] : (w.run.input?.pastCompanies || []);
    const comp = [...new Set([...(competitors || []), ...(w.run.input?.pastCompanies || [])])];
    people = w.items.map((p) => targets.map((t) => ({ ...scoreFisher(p, t, comp), competitor_sold_for: t })).sort((a, b) => (b.score || 0) - (a.score || 0))[0] || scoreFisher(p, '', comp))
      .map((p) => ({ score: p.score || 0, band: p.band || '🟥', ...p }))
      .filter((p) => p.score >= minTotal).sort((a, b) => b.score - a.score);
  } else {
    people = w.items.map(scoreLobster);
  }
  const fresh = (await sql`SELECT apify_spend_usd, apify_cap_usd, apify_token_enc IS NOT NULL AS own FROM lobster_users WHERE id = ${u.id}`)[0];
  const pending = (await sql`SELECT counted FROM lobster_apify_runs WHERE run_id = ${runId}`)[0];
  if (pending && !pending.counted && !fresh.own) fresh.apify_spend_usd = Number(fresh.apify_spend_usd) + w.usd;
  return text({
    run_id: runId,
    status: w.status,
    search_cost_usd: w.usd || 'settling (Apify posts the final cost about 20 s after a search)',
    ...(w.items.length ? {} : { apify_message: w.statusMessage || null }),
    credit: fresh.own ? 'using your own Apify token' : `US$${Number(fresh.apify_spend_usd).toFixed(2)} of US$${Number(fresh.apify_cap_usd).toFixed(2)} free credit used`,
    found: people.length,
    ...(isFisher ? {
      scoring_key: SCORING_KEY,
      legend: 'Weights: Recent 30 · Book 30 · Career 25 · Non-compete 15. Colors: 🟩 80-100 · 🟨 60-79 · 🟧 40-59 · 🟥 0-39 (still at the target or at a competitor = capped at 39).',
      fishers_table: fishersTable(people),
    } : {}),
    people,
    next: mode === 'lobster' ? 'Pick the people to contact. Their emails are not included.' : 'Show legend, then fishers_table. Pick the green and yellow people. Check each current employer live on LinkedIn. You need their PERSONAL email (not included); then draft_lobster_email.',
  });
}

const nsKey = (u) => nsAuth(u);

// Competitor names bolded in the AI Overviews, most mentioned first, minus the user's own brand and generic words.
function aioCompetitors(results, brand, website) {
  const stem = domainStem(website || '');
  const own = squash(brand);
  const count = new Map();
  for (const r of results || []) {
    for (const m of String(r.ai_overview || '').matchAll(/\*\*([^*]{2,40})\*\*/g)) {
      const n = m[1].replace(/[:.]$/, '').trim();
      const q = squash(n);
      if (!q || q === own || (stem && (q.includes(stem) || stem.includes(q)))) continue;
      if (/competitor|alternative|platform|software|tool|email|marketing|developer|ai\b|advisors|agencies|consultan|firms|freelanc|providers|services|solutions|options|focused|pricing|features|best|key|why|[()]/i.test(n) || n.split(/\s+/).length > 4 || (/\s/.test(n) && n === n.toLowerCase())) continue; // multi-word lowercase = a phrase, not a brand
      const k = q;
      const e = count.get(k) || { name: n, n: 0 };
      e.n += 1; count.set(k, e);
    }
  }
  return [...count.values()].sort((a, b) => b.n - a.n).map((e) => e.name);
}

function testAllowed(email) {
  const allow = (process.env.SEND_TEST_ONLY || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!allow.length) return true;
  const e = email.toLowerCase().trim().replace(/\+[^@]*@/, '@');
  return allow.some((a) => (a.startsWith('@') ? e.endsWith(a) : e === a));
}

const ADDON_MSG = 'Sending from your own address needs Outreach switched on. Jeff Deutsch turns it on for workshop attendees: email him (contact below). Nothing was queued and nothing counted against your 100 cold sends.';
const findId = (o) => o?.result?.lead?.id ?? o?.result?.lead_id ?? o?.result?.id ?? o?.lead?.id ?? o?.id ?? null;

export async function callTool(u, name, args = {}) {
  const out = await callToolInner(u, name, args);
  return out?.isError ? withContact(u, out) : out;
}

async function callToolInner(u, name, args = {}) {
  const deadline = Date.now() + Number(process.env.TOOL_BUDGET_MS || 50000);
  if (name === 'lobster_email_status') {
    const f = (await sql`SELECT email_verified_at, merged_into, intake, intake_searches, apify_token_enc FROM lobster_users WHERE id = ${u.id}`)[0] || {};
    const verified = !!(f.email_verified_at || f.merged_into);
    // Round 19: the wait card polls this too. Read-only (never rewrites the intake), so a poll cannot clobber an answer.
    // `done` lists the searches that have finished: s0 = Google's AI on the buyer, s1 = competitors, s2 = companies
    // that sell to the buyer, run = the LinkedIn search.
    const s = f.intake || {}; const d = f.intake_searches || {}; const done = [];
    if (s.s1 && (s.buyer_aio_done || (d.s0 && d.s0.id === `s0-${s.s1.id}`))) done.push('s0');
    if (s.s1 && d.s1 && d.s1.id === s.s1.id) done.push('s1');
    if (s.s2 && (s.search2_done || (d.s2 && d.s2.id === s.s2.id))) done.push('s2');
    if (s.l1 && s.l1.run_id && !s.l1.collected) {
      try { const rs = await runState({ ...u, apify_token_enc: f.apify_token_enc }, s.l1.run_id); if (!['READY', 'RUNNING', 'TIMING-OUT', 'ABORTING'].includes(rs)) done.push('run'); } catch { /* keep waiting */ }
    }
    for (const k of await inviteStatusKeys(u, s).catch(() => [])) done.push(k);
    for (const k of targetStatusKeys(s, d)) done.push(k);
    const status = { verified, step: nextStep({ companies: [], ...s }), done, handed: !!(s.aio_handed || (s.options && s.options.length)) };
    return { content: [{ type: 'text', text: JSON.stringify(status) }], structuredContent: status };
  }
  if (name === 'lobster_start' || name === 'lobster_answer') {
    if (args.no_cards === true && u.ui_ok) { await sql`UPDATE lobster_users SET ui_ok = false WHERE id = ${u.id}`; u.ui_ok = false; }
    const r = name === 'lobster_start' ? await intakeStart(u, args) : await intakeAnswer(u, args, deadline);
    const { ui, ...rest } = r;
    // Card clients: the model gets one plain line, never the card copy, so it has nothing to repeat
    // (Jeff, 15 Dec: Claude was restating each card in prose). Text-only clients get the full say.
    // Card mode: one line says which question the card asks and how to answer it, so a chat reply never gets lost.
    const asks = String((ui && ui.say) || r.say || '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\*\*/g, '').replace(/\s+/g, ' ').trim().slice(0, 220);
    const stepLine = `step: ${rest.step}; the card asks: "${asks}"; when the user replies in the chat, call lobster_answer {answer: "<the user's words>"}.`;
    const modelText = u.ui_ok && r.model_note ? `${stepLine} The card shows the current state; never describe what was or was not sent. Do not repeat, quote, list or summarize the card. Reply with nothing at all. ${r.model_note}`
      : u.ui_ok
      ? `${stepLine} The card shows the current state; never describe what happened before (codes, sends). The user sees this in a card with buttons. Do not repeat, quote, list, reformat or summarize anything in it. Reply with nothing at all. If the user says they see no card or buttons, call lobster_start with no_cards: true.`
      : JSON.stringify(rest);
    return { content: [{ type: 'text', text: modelText }], structuredContent: { step: r.step, ...(ui || {}), say: (ui && ui.say) || r.say } };
  }
  if (name === 'lobster_method') return text(METHOD);
  if (name === 'setup_lobster') {
    const r = await setupLobster(u, args);
    return r.ok === false ? { ...text(r), isError: false } : text(r);
  }
  if (name === 'whoami') return text(u.setup_done_at || u.first_send_at ? setupStatus(u) : await intakeStart(u, {}));
  if (name === 'connect_nitrosend' && !(u.ns_oauth_access_enc || u.ns_key_enc)) {
    return text({ nitrosend: 'not connected', connect_link: nsConnectLink(u), next_step: 'Tell the user: "Click this to connect your free Nitrosend account so future Fisher emails send from your address. If you just created your Nitrosend account and verified your email, click this again and Sign in." and show connect_link (valid 48 hours). If you can open URLs (browser tool, Chrome, CLI open), open it for them instead. Never ask for a Nitrosend password in chat.' });
  }
  if (name === 'connect_nitrosend' && u.status === 'rejected') return text({ nitrosend: 'already connected', next: 'Nothing to do.' });
  if (name === 'my_usage') {
    const f = await settleRuns(u, Date.now() + 25000);
    return text({
      email: f.email,
      apify: f.apify_token_enc ? 'using your own Apify token (not metered)' : `US$${Number(f.apify_spend_usd).toFixed(2)} of US$${Number(f.apify_cap_usd).toFixed(2)} free credit used`,
      cold_sends: f.unlimited ? `${f.cold_sends_count} queued (unlimited)` : `${f.cold_sends_count} of ${f.send_cap} used`,
      nitrosend_account: f.ns_account_id ? `${f.ns_account_name} (id ${f.ns_account_id})` : 'not connected',
      settings: accountUrl(f),
    });
  }
  const g = gate(u); if (g) return g;

  switch (name) {
    case 'find_fishers': {
      const list = [...(Array.isArray(args.companies) ? args.companies : []), ...(args.company ? [args.company] : [])].map((c) => companyRef(String(c || ''))).filter(Boolean);
      const companies = [...new Set(list)].slice(0, 5);
      if (!companies.length) return fail('Give at least one competitor (companies). Run find_competitors first if you are not sure who they are.');
      const steps = planSteps(companies, args.locations?.length ? args.locations : null).map((x) => (args.adjacent ? { ...x, adjacent: true } : x));
      const comp = [...new Set([...(args.competitors || []), ...(args.adjacent ? [] : companies)])];
      const hunt = (await sql`INSERT INTO lobster_hunts (user_id, competitors, titles, steps) VALUES (${u.id}, ${JSON.stringify(comp)}::jsonb, ${JSON.stringify(args.titles?.length ? args.titles : SALES_TITLES)}::jsonb, ${JSON.stringify(steps)}::jsonb) RETURNING *`)[0];
      return huntReply(u, hunt, deadline);
    }
    case 'find_adjacent_companies': {
      const icp = String(args.icp || u.icp || '').trim().slice(0, 120);
      if (args.icp) await sql`UPDATE lobster_users SET icp = ${icp} WHERE id = ${u.id}`;
      const brand = String(args.product || '').trim() || (u.setup_preview && u.setup_preview.brand) || (u.website ? await websiteBrand(u.website) : '');
      if (!icp && !brand) return text({ ask_next: 'Who buys from you? (buyer title, industry, company size)', next_step: 'Ask the user who buys from them, then call find_adjacent_companies with icp.' });
      const r = await findAdjacent({ ...u }, { icp, brand, exclude: u.competitor_input ? [u.competitor_input] : [] });
      return text({ ...r, next_step: r.companies.length ? `Call find_fishers with companies = up to 5 of: ${r.companies.slice(0, 5).join(', ')}. Set adjacent: true so they are labeled Adjacent (same buyers).` : (icp ? 'No clear adjacent companies in the overviews. Try a more specific icp.' : 'Ask the user who buys from them (buyer title, industry, company size), then call again with icp.') });
    }
    case 'build_email_footer': {
      const li = String(args.linkedin_url || '').trim();
      if (!/linkedin\.com\/in\//i.test(li)) return fail('linkedin_url must be a LinkedIn profile link (linkedin.com/in/...).');
      const website = String(args.website || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
      if (!website) return fail('website is required.');
      const f = await buildFooterForUser(u, { linkedinUrl: li, website, title: args.title, company: args.company }, deadline);
      if (f.capped) return fail(`Your free search credit is used up. First option: ask Jeff Deutsch to whitelist you for more (contact below). Second option: add your own Apify token: ${accountUrl(u)}`);
      if (f.error) return fail(f.error);
      await sql`UPDATE lobster_users SET footer_text = ${f.text} WHERE id = ${u.id}`;
      return text({ footer: f.text, product_brand: f.product, saved: true, next: 'Show the user the footer. It is saved: draft_lobster_email and queue_cold_send add it under every email. To change any line, call set_footer with the full new text.' });
    }
    case 'set_footer': {
      const raw = String(args.footer ?? '');
      if (/<[a-z][^>]*>/i.test(raw)) return fail('Plain text only. No HTML.');
      const f = raw.replace(/\r/g, '').split('\n').map((l) => l.trimEnd()).join('\n').replace(/^\s*--\s*\n/, '').trim().slice(0, 600);
      if (f.split('\n').length > 6) return fail('Keep the footer to 6 lines or fewer.');
      await sql`UPDATE lobster_users SET footer_text = ${f || null} WHERE id = ${u.id}`;
      await logEvent(u.id, 'set_footer', { lines: f ? f.split('\n').length : 0 });
      return text(f ? `Footer saved. Every email from draft_lobster_email and queue_cold_send now ends with:\n\n--\n${f}` : 'Footer removed.');
    }
    case 'find_competitors': {
      const brand = String(args.product || '').trim().slice(0, 80) || u.setup_preview?.brand || (u.website ? await websiteBrand(u.website) : '');
      if (!brand) return fail('product is required (no website saved yet).');
      const fresh = (await sql`SELECT apify_spend_usd, apify_cap_usd, apify_token_enc FROM lobster_users WHERE id = ${u.id}`)[0];
      if (!fresh.apify_token_enc && Number(fresh.apify_cap_usd) - Number(fresh.apify_spend_usd) < 0.02) return fail(`Your free search credit is used up. First option: ask Jeff Deutsch to whitelist you for more (contact below). Second option: add your own Apify token: ${accountUrl(u)}`);
      const cat = String(args.category || '').trim().slice(0, 80);
      const qs = [`${brand} alternatives`, `${brand} competitors`, cat ? `best ${cat}` : `${brand} vs`];
      const g = await googleWithAio(qs, String(args.location || 'United States'));
      await sql`UPDATE lobster_users SET apify_spend_usd = apify_spend_usd + ${g.cost} WHERE id = ${u.id}`;
      const competitors = aioCompetitors(g.results, brand, u.website);
      await logEvent(u.id, 'dfs_search', { qs, cost: g.cost, competitors: competitors.slice(0, 8) });
      return text({
        product: brand, searched: qs, cost_usd: g.cost,
        competitors: competitors.slice(0, 8),
        results: g.results,
        next_step: competitors.length
          ? `Show the user the top 3-5 competitors (from competitors; drop any that are not real companies selling a similar product) and ask: "Are these the right competitors? Add or remove any." When they confirm, call find_fishers with companies = up to 5 of them.`
          : 'No competitor names in the overviews. From the results, list the real competitors (companies, not review sites), ask the user "Are these the right competitors? Add or remove any.", then call find_fishers with up to 5 of them.',
      });
    }
    case 'find_lobsters': {
      const n = Math.min(25, Math.max(5, args.max_people || 25));
      const input = { profileScraperMode: 'Full', maxItems: n, takePages: 1, currentJobTitles: args.titles || [] };
      if (args.companies?.length) input.currentCompanies = args.companies.map(companyRef);
      if (args.locations?.length) input.locations = args.locations;
      if (!input.currentJobTitles.length) return fail('titles is required.');
      const r = await apifyGuard(u, 'lobsters', input, deadline); if (r.stop) return r.stop;
      return finish(u, r.run_id, 'lobster', null, null, 0, deadline);
    }
    case 'check_search':
      if (args.search_id) {
        const hunt = (await sql`SELECT * FROM lobster_hunts WHERE id = ${Number(args.search_id)} AND user_id = ${u.id}`)[0];
        if (!hunt) return fail('No search with that search_id on your account.');
        return huntReply(u, hunt, deadline);
      }
      return finish(u, String(args.run_id || ''), 'auto', null, args.competitors, 0, deadline);
    case 'score_people':
      return finish(u, String(args.run_id || ''), 'fisher', args.target_company, args.competitors, args.min_total || 0, deadline);
    case 'draft_lobster_email': {
      let ft = u.footer_text || '';
      if (!ft && u.linkedin_url && u.website) {
        const f = await buildFooterForUser(u, { linkedinUrl: u.linkedin_url, website: u.website, brand: u.setup_preview?.brand }, deadline).catch((e) => ({ error: e.message }));
        if (f && f.text) { ft = f.text; await sql`UPDATE lobster_users SET footer_text = ${ft} WHERE id = ${u.id}`; u.footer_text = ft; }
      }
      const sender = args.sender_name || (ft ? ft.split('\n')[0].trim() : '') || null;
      const e = lobsterEmail({ first: args.first_name, company: args.company, product: args.product_name || u.setup_preview?.brand, sender, senderLinkedin: args.sender_linkedin || u.linkedin_url, aboutProduct: args.about_product || u.proof_url || u.website });
      const connected = !!(u.ns_oauth_access_enc || u.ns_key_enc);
      const link = connected ? null : nsConnectLink(u);
      const next = connected
        ? 'Show the draft exactly as written. This is a preview; nothing was sent. When the user has the Fisher\'s personal email and wants to send, use queue_cold_send (subject "Paid advisory offer", body = the initial email from "Hi" down).'
        : `Show the draft exactly as written. This is a preview; nothing was sent. Then say: "To send it from your own address, connect your free Nitrosend account: ${link}" (link valid 48 hours). New to Nitrosend: sign up, verify the email, then click the same link again and Sign in. Never ask for a Nitrosend password in chat.`;
      await logEvent(u.id, 'draft_email', { company: args.company || null, connected });
      return text(`INITIAL EMAIL\n\n${withFooter(e.initial, ft)}\n\n---\nFOLLOW-UP (send if no reply after a few days)\n\n${withFooter(e.followUp, ft)}${ft ? '' : '\n\n(No footer saved. The user can say "change my footer to ..." and you call set_footer.)'}\n\nKeep the wording exactly as is; only the names and links change.\n\n${JSON.stringify({ preview_only: true, nitrosend: connected ? 'connected' : 'not connected', ...(link ? { nitrosend_connect_link: link } : {}), next_step: next }, null, 2)}`);
    }
    case 'screening_call_email':
      return text(screeningEmail({ first: args.first_name, sender: args.sender_name, slots: args.slots, timezone: args.their_timezone }) + '\n\n' + SCREENING_SCRIPT);
    case 'advisor_call_script':
      return text(ADVISOR_SCRIPT);
    case 'referral_ask':
      return text(referralAsk({ first: args.first_name, kind: args.kind, sender: args.sender_name }));
    case 'set_apify_token':
      return text(`Open this private link (valid 24 hours) to add your own Apify API token. It is stored encrypted and used only for your searches: ${accountUrl(u)}\nNo Apify account? Sign up at https://console.apify.com/sign-up (the free plan includes US$5 of usage a month), then Settings > API & Integrations > copy your token.`);
    case 'connect_nitrosend': {
      const key = await nsKey(u);
      if (!key) return text(`Nitrosend isn't connected yet. Open the "Connect Nitrosend to Lobster MCP" email we sent to ${u.email}, or use this link: ${BASE()}/ns/start?t=${accountLinkToken(u.id, 48)}`);
      const s = await nsCall(key, 'nitro_manage_outreach', { action: 'sending_status' });
      const r = s.result || s;
      return text({ nitrosend: 'already connected', nitrosend_account: `${u.ns_account_name || ''} (id ${u.ns_account_id})`, outreach: r.access?.state || r.error_code || null, sending_enabled: r.sending_enabled ?? null, what_to_do: r.next_action || r.how_to_fix || null, mailboxes: (r.mailboxes || []).length, change_key: accountUrl(u) });
    }
    case 'send_status': {
      const key = await nsKey(u); if (!key) return fail(`Connect Nitrosend first: ${BASE()}/ns/start?t=${accountLinkToken(u.id, 48)}`);
      const s = await nsCall(key, 'nitro_manage_outreach', { action: 'sending_status' });
      const r = s.result || s;
      if (r.access?.state === 'approved_needs_addon') return fail(ADDON_MSG);
      return text({ sending_enabled: r.sending_enabled, access: r.access?.state, next_action: r.next_action, mailboxes: r.mailboxes, sequences: r.sequences, open_outreach: 'https://app.nitrosend.com/my/outreach' });
    }
    case 'queue_cold_send': {
      const key = await nsKey(u); if (!key) return fail(`Connect Nitrosend first: ${BASE()}/ns/start?t=${accountLinkToken(u.id, 48)}`);
      const people = (args.people || []).filter((p) => p && /@/.test(p.email || ''));
      if (!people.length) return fail('Add at least one person with an email.');
      if (people.length > 25) return fail('25 people at most per call.');
      const blocked = people.filter((p) => !testAllowed(p.email));
      if (blocked.length) return fail(`Test mode: this server only sends to listed test addresses right now. Blocked: ${blocked.map((p) => p.email).join(', ')}`);
      if (/<[a-z][^>]*>/i.test(args.body || '')) return fail('Body must be plain text (Markdown links are fine). HTML is not accepted by Nitrosend Outreach.');
      const pre = await nsCall(key, 'nitro_manage_outreach', { action: 'sending_status' });
      if (JSON.stringify(pre).includes('approved_needs_addon')) { await logEvent(u.id, 'needs_addon', { tool: 'queue_cold_send' }); return fail(ADDON_MSG); }
      const n = people.length;
      const got = await sql`UPDATE lobster_users SET cold_sends_count = cold_sends_count + ${n}
        WHERE id = ${u.id} AND (unlimited OR cold_sends_count + ${n} <= send_cap) RETURNING cold_sends_count, send_cap`;
      if (!got[0]) {
        const left = Math.max(0, u.send_cap - u.cold_sends_count);
        return fail(`You've used ${u.cold_sends_count} of your ${u.send_cap} cold sends${left ? ` (${left} left, you asked for ${n})` : ''}. To keep going, ask Jeff Deutsch to lift your limit (contact below), or call request_unlimited.`);
      }
      const leadIds = [], problems = [];
      for (const p of people) {
        const r = await nsCall(key, 'nitro_manage_outreach', { action: 'add_lead', params: { email: p.email, first_name: p.first_name, last_name: p.last_name, company: p.company, title: p.title } });
        const id = findId(r);
        if (r.error || !id) problems.push({ email: p.email, why: r.how_to_fix || r.message || 'no lead id returned' });
        else leadIds.push(id);
      }
      let seq = null;
      if (leadIds.length) {
        seq = await nsCall(key, 'nitro_manage_outreach', { action: 'create_sequence', params: { name: String(args.name || 'Lobster outreach').slice(0, 200), steps: [{ type: 'email', subject: args.subject, body: withFooter(args.body, u.footer_text) }], add_people: { lead_ids: leadIds } } });
      }
      const seqId = seq && !seq.error ? (seq.result?.id ?? seq.result?.sequence?.id ?? seq.id ?? null) : null;
      const queued = seqId ? leadIds.length : 0;
      if (queued < n) await sql`UPDATE lobster_users SET cold_sends_count = GREATEST(0, cold_sends_count - ${n - queued}) WHERE id = ${u.id}`;
      for (const p of people.slice(0, queued)) await sql`INSERT INTO lobster_sends (user_id, ns_outreach_id, email) VALUES (${u.id}, ${seqId}, ${p.email})`;
      await logEvent(u.id, 'queue_cold_send', { n, queued, seqId, problems: problems.length, seqError: seq?.error ? seq.message || seq.error_code : null });
      if (!queued) return fail(JSON.stringify({ queued: 0, problems, nitrosend: seq ? (seq.message || seq.how_to_fix) : null, note: 'Nothing was counted against your cold send limit.' }, null, 2));
      const used = got[0].cold_sends_count - (n - queued);
      return text({ queued, outreach_id: seqId, problems, cold_sends_used: `${used} of ${u.unlimited ? 'unlimited' : got[0].send_cap}`, review_and_start: 'https://app.nitrosend.com/my/outreach', next: 'Open Nitrosend Outreach, pick your sending mailbox in Sending, check Review & start, then press Start sending. Review & start shows who is ready and why anyone is held (use its address check for unchecked people). Nitrosend stops follow-ups when someone replies.', nitrosend_next: seq?.result?.next_call || seq?.next_call || null });
    }
    case 'request_unlimited': {
      if (u.unlimited) return text('You already have unlimited cold sends.');
      if (u.unlimited_requested_at) return text({ result: `Already requested on ${new Date(u.unlimited_requested_at).toISOString().slice(0, 10)}. The Nitrosend team will get back to you.`, contact_jeff: contactJeff(u, 'sends') });
      const to = (process.env.UNLIMITED_TO || 'jeff@thatsheaps.com').split(',').map((s) => s.trim()).filter(Boolean);
      const body = `Hi George and Nick,\n\nA Lobster MCP user (from Jeff's AI for Growth workshop) has used ${u.cold_sends_count} of their ${u.send_cap} cold sends and asks for unlimited sends through Nitrosend Outreach.\n\nName: ${u.name || '-'}\nEmail: ${u.email}\nCompany: ${u.company || '-'}\nNitrosend account: ${u.ns_account_name || '-'} (id ${u.ns_account_id || '-'})\nWhat they're sending: ${args.reason || '-'}\n\nTo approve, reply to Jeff and he will switch it on.\n\nLobster MCP`;
      const key = process.env.NS_NOTIFY_KEY;
      if (!key) return fail('Request could not be sent (server not configured). Please tell Jeff.');
      const results = [];
      for (const addr of to) results.push(await nsSendEmail(key, { to: addr, subject: `Unlimited cold sends request: ${u.email}`, text: body, idempotencyKey: `lobster-unlimited-${u.id}-${addr}-${Date.now()}`, fromEmail: process.env.NS_NOTIFY_FROM || undefined, fromName: 'Lobster MCP' }));
      const ok = results.every((r) => r.ok);
      await logEvent(u.id, 'request_unlimited', { to, ok, results });
      if (!ok) return fail('The request could not be sent right now. Please tell Jeff Deutsch, or try again later.');
      await sql`UPDATE lobster_users SET unlimited_requested_at = now() WHERE id = ${u.id}`;
      return text({ result: 'Request sent to the Nitrosend team. You will hear back by email.', contact_jeff: contactJeff(u, 'sends') });
    }
    default:
      return fail(`Unknown tool: ${name}`);
  }
}
