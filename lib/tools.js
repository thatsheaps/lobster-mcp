import { sql, logEvent } from './db.js';
import { decrypt } from './crypto.js';
import { BASE } from './http.js';
import { accountLinkToken } from './auth.js';
import { startRun, waitRun, settleRuns } from './apify.js';
import { scoreFisher, scoreLobster } from './score.js';
import { nsCall, nsSendEmail } from './nitrosend.js';
import { METHOD, lobsterEmail, screeningEmail, ADVISOR_SCRIPT, SCREENING_SCRIPT, referralAsk } from './method.js';

const SALES_TITLES = ['Account Executive', 'Sales Development Representative', 'Business Development Representative', 'Account Manager', 'Partnerships Manager', 'Sales Manager', 'Head of Sales', 'VP Sales'];
const str = (d) => ({ type: 'string', description: d });
const arr = (d) => ({ type: 'array', items: { type: 'string' }, description: d });

export const TOOLS = [
  { name: 'lobster_method', description: "Jeff Deutsch's Lobster Method: the 7 steps, Fisher criteria, 60-10-1 rule, senpai principle and funnel math. Read this first.", inputSchema: { type: 'object', properties: {} } },
  { name: 'find_fishers', description: 'Find Fishers: people who used to SELL at a company that sells to your buyer (for example ex-Klaviyo account executives if you sell to ecommerce brands). Returns up to 25 people scored on the 4 Fisher criteria. Costs Apify credit (about US$0.20 per search).', inputSchema: { type: 'object', required: ['company'], properties: { company: str('Company they used to sell for: a name or LinkedIn company URL'), competitors: arr('Your competitors. People who now work at one are flagged.'), titles: arr('Past sales titles to match (default: AE, SDR, BDR, AM, partnerships, sales leaders)'), locations: arr('Locations, for example "United States" or "Australia"'), max_people: { type: 'integer', minimum: 5, maximum: 25, description: 'Default 25' } } } },
  { name: 'find_lobsters', description: 'Find Lobsters: your buyers themselves (current title at target companies). Costs Apify credit.', inputSchema: { type: 'object', required: ['titles'], properties: { titles: arr('Current job titles of your buyer, for example "Head of Growth"'), companies: arr('Target companies (names or LinkedIn URLs). Optional.'), locations: arr('Locations'), max_people: { type: 'integer', minimum: 5, maximum: 25 } } } },
  { name: 'check_search', description: 'Get the results of a find_fishers or find_lobsters search that was still running.', inputSchema: { type: 'object', required: ['run_id'], properties: { run_id: str('From find_fishers or find_lobsters'), competitors: arr('Your competitors (for Fisher scoring)') } } },
  { name: 'score_people', description: 'Re-score the people from a finished search on the 4 Fisher criteria (long career at the target, left recently, book of business, not at a competitor now). Free.', inputSchema: { type: 'object', required: ['run_id', 'target_company'], properties: { run_id: str('Search run id'), target_company: str('The company they used to sell for'), competitors: arr('Your competitors'), min_total: { type: 'integer', description: 'Only return people scoring at least this (0-12)' } } } },
  { name: 'draft_lobster_email', description: 'Draft the "Paid consulting offer" email for one person (Relevance, Request, Reward). Send it to their PERSONAL email.', inputSchema: { type: 'object', properties: { first_name: str('Their first name'), handled: str('What they handled, for example "mid-market ecommerce accounts"'), company: str('Where they handled it'), industry: str('The buyers you want to learn about'), sender_name: str('Your name'), sender_linkedin: str('Your LinkedIn URL'), about_company: str('Third-party proof about your company (press, G2, accelerator page)') } } },
  { name: 'connect_nitrosend', description: 'Check your Nitrosend connection and Outreach status, or get the link to add or change your Nitrosend API key.', inputSchema: { type: 'object', properties: {} } },
  { name: 'queue_cold_send', description: 'Queue cold emails through YOUR Nitrosend Outreach: adds each person as a lead and creates a draft outreach with your email. Nothing sends until you press Start sending in Nitrosend. Counts against your 100 cold sends.', inputSchema: { type: 'object', required: ['name', 'subject', 'body', 'people'], properties: { name: str('Name for this outreach, for example "Ex-Klaviyo Fishers Dec"'), subject: str('Subject, for example "Paid consulting offer"'), body: str('Plain text. Liquid merge fields work: {{ contact.first_name | default: "there" }}'), people: { type: 'array', maxItems: 25, items: { type: 'object', required: ['email'], properties: { email: str('Personal email'), first_name: str(''), last_name: str(''), company: str('Company they handled (shown as {{ outreach.company }})'), title: str('') } } } } } },
  { name: 'send_status', description: 'Your Nitrosend Outreach status: whether sending is on, connected mailboxes, warm-up, and your outreaches.', inputSchema: { type: 'object', properties: {} } },
  { name: 'screening_call_email', description: 'Reply to a Fisher who said yes: a 15-minute chat with times offered in THEIR timezone. No Calendly link (senpai principle). Also returns the screening call questions.', inputSchema: { type: 'object', properties: { first_name: str(''), sender_name: str(''), slots: arr('Two windows in their timezone, for example "Tue 9 Dec between 8-10am"'), their_timezone: str('For example "ET" or "AEDT"') } } },
  { name: 'advisor_call_script', description: 'Agenda for the paid 1-hour advisor call and the "page of notes" rule.', inputSchema: { type: 'object', properties: {} } },
  { name: 'referral_ask', description: 'Referral ask after a call. kind = great_fit (ask for intros) or not_fit (ask who else sold to your buyer).', inputSchema: { type: 'object', properties: { first_name: str(''), kind: { type: 'string', enum: ['great_fit', 'not_fit'] }, sender_name: str('') } } },
  { name: 'my_usage', description: 'Your access status, Apify credit used (of US$1 free), and cold sends used (of 100).', inputSchema: { type: 'object', properties: {} } },
  { name: 'set_apify_token', description: 'Get the private link to add your own Apify API token, used after your free US$1 runs out. Never paste tokens into chat.', inputSchema: { type: 'object', properties: {} } },
  { name: 'request_unlimited', description: 'Ask Nitrosend to lift your 100 cold send limit. Sends one request to the Nitrosend team.', inputSchema: { type: 'object', properties: { reason: str('What you are sending and to whom, in one or two sentences') } } },
];

const text = (t) => ({ content: [{ type: 'text', text: typeof t === 'string' ? t : JSON.stringify(t, null, 2) }] });
const fail = (t) => ({ content: [{ type: 'text', text: t }], isError: true });
const accountUrl = (u) => `${BASE()}/account?t=${accountLinkToken(u.id)}`;

function gate(u) {
  if (u.status === 'approved') return null;
  if (u.status === 'rejected') return fail('Your Lobster MCP access was not approved. Contact Jeff Deutsch if you think this is a mistake.');
  return fail(`You're on the list, waiting for Jeff Deutsch to approve your access (usually within a few hours). Signed up as ${u.email}. Meanwhile, the lobster_method tool works.`);
}

function companyRef(c) { return c.trim(); }

async function apifyGuard(u, kind, input, deadline) {
  const r = await startRun(u, kind, input, deadline);
  if (r.failed) return { stop: fail(`Search could not start: ${r.message}`) };
  if (r.capped) {
    const cap = Number(u.apify_cap_usd);
    return { stop: fail(`Your free search credit is used up (US$${(cap - Number(r.remaining || 0)).toFixed(2)} of US$${cap.toFixed(2)} used; a search needs about US$0.20). Add your own Apify API token to keep searching: ${accountUrl(u)}\nApify's free plan includes US$5 of usage a month: https://console.apify.com/sign-up, then Settings > API & Integrations.`) };
  }
  if (r.busy) return { stop: fail(r.run_id ? `You already have a search running (run_id ${r.run_id}). Call check_search with that run_id first.` : 'Another of your searches is starting. Wait a few seconds, then try again.') };
  return r;
}

async function finish(u, runId, mode, target, competitors, minTotal = 0, deadline) {
  const w = await waitRun(u, runId, deadline);
  if (w.notFound) return fail('No search with that run_id on your account.');
  if (w.running) return text({ status: 'still_running', run_id: runId, next: 'Call check_search with this run_id in about 30 seconds.' });
  let people;
  if (mode === 'fisher' || (mode === 'auto' && w.run.kind === 'fishers')) {
    const tgt = target || w.run.input?.pastCompanies?.[0] || '';
    people = w.items.map((p) => scoreFisher(p, tgt, competitors || [])).filter((p) => p.total >= minTotal).sort((a, b) => b.total - a.total);
  } else {
    people = w.items.map(scoreLobster);
  }
  const fresh = (await sql`SELECT apify_spend_usd, apify_cap_usd, apify_token_enc IS NOT NULL AS own FROM lobster_users WHERE id = ${u.id}`)[0];
  const pending = (await sql`SELECT counted FROM lobster_apify_runs WHERE run_id = ${runId}`)[0];
  if (pending && !pending.counted && !fresh.own) fresh.apify_spend_usd = Number(fresh.apify_spend_usd) + w.usd;
  return text({
    run_id: runId,
    status: w.status,
    search_cost_usd: w.usd,
    ...(w.items.length ? {} : { apify_message: w.statusMessage || null }),
    credit: fresh.own ? 'using your own Apify token' : `US$${Number(fresh.apify_spend_usd).toFixed(2)} of US$${Number(fresh.apify_cap_usd).toFixed(2)} free credit used`,
    found: people.length,
    people,
    next: mode === 'lobster' ? 'Pick the people to contact. Their emails are not included.' : 'Pick the 4/4-criteria people (scores 0-3 each, max 12). Check each current employer live on LinkedIn. You need their PERSONAL email (not included); then draft_lobster_email and queue_cold_send.',
  });
}

function nsKey(u) { return u.ns_key_enc ? decrypt(u.ns_key_enc) : null; }

function testAllowed(email) {
  const allow = (process.env.SEND_TEST_ONLY || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!allow.length) return true;
  const e = email.toLowerCase().trim().replace(/\+[^@]*@/, '@');
  return allow.some((a) => (a.startsWith('@') ? e.endsWith(a) : e === a));
}

const findId = (o) => o?.result?.lead?.id ?? o?.result?.lead_id ?? o?.result?.id ?? o?.lead?.id ?? o?.id ?? null;

export async function callTool(u, name, args = {}) {
  const deadline = Date.now() + Number(process.env.TOOL_BUDGET_MS || 50000);
  if (name === 'lobster_method') return text(METHOD);
  if (name === 'my_usage') {
    const f = u.status === 'approved' ? await settleRuns(u, Date.now() + 25000) : u;
    return text({
      email: f.email, access: f.status,
      apify: f.apify_token_enc ? 'using your own Apify token (not metered)' : `US$${Number(f.apify_spend_usd).toFixed(2)} of US$${Number(f.apify_cap_usd).toFixed(2)} free credit used`,
      cold_sends: f.unlimited ? `${f.cold_sends_count} queued (unlimited)` : `${f.cold_sends_count} of ${f.send_cap} used`,
      nitrosend_account: f.ns_account_id ? `${f.ns_account_name} (id ${f.ns_account_id})` : 'not connected',
      settings: accountUrl(f),
    });
  }
  const g = gate(u); if (g) return g;

  switch (name) {
    case 'find_fishers': {
      const company = companyRef(String(args.company || ''));
      if (!company) return fail('company is required.');
      const n = Math.min(25, Math.max(5, args.max_people || 25));
      const input = { profileScraperMode: 'Full', maxItems: n, takePages: 1, pastCompanies: [company], excludeCurrentCompanies: [company], pastJobTitles: args.titles?.length ? args.titles : SALES_TITLES };
      if (args.locations?.length) input.locations = args.locations;
      const r = await apifyGuard(u, 'fishers', input, deadline); if (r.stop) return r.stop;
      return finish(u, r.run_id, 'fisher', company, args.competitors, 0, deadline);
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
      return finish(u, String(args.run_id || ''), 'auto', null, args.competitors, 0, deadline);
    case 'score_people':
      return finish(u, String(args.run_id || ''), 'fisher', args.target_company, args.competitors, args.min_total || 0, deadline);
    case 'draft_lobster_email':
      return text(lobsterEmail({ first: args.first_name, handled: args.handled, company: args.company, industry: args.industry, sender: args.sender_name, senderLinkedin: args.sender_linkedin, aboutCompany: args.about_company }) + '\n\nSend it to their personal email. Keep it this short.');
    case 'screening_call_email':
      return text(screeningEmail({ first: args.first_name, sender: args.sender_name, slots: args.slots, timezone: args.their_timezone }) + '\n\n' + SCREENING_SCRIPT);
    case 'advisor_call_script':
      return text(ADVISOR_SCRIPT);
    case 'referral_ask':
      return text(referralAsk({ first: args.first_name, kind: args.kind, sender: args.sender_name }));
    case 'set_apify_token':
      return text(`Open this private link (valid 24 hours) to add your own Apify API token. It is stored encrypted and used only for your searches: ${accountUrl(u)}\nNo Apify account? Sign up at https://console.apify.com/sign-up (the free plan includes US$5 of usage a month), then Settings > API & Integrations > copy your token.`);
    case 'connect_nitrosend': {
      const key = nsKey(u);
      if (!key) return text(`No Nitrosend API key yet. Add one here (private link, 24 hours): ${accountUrl(u)}`);
      const s = await nsCall(key, 'nitro_manage_outreach', { action: 'sending_status' });
      const r = s.result || s;
      return text({ nitrosend_account: `${u.ns_account_name} (id ${u.ns_account_id})`, outreach: r.access?.state || r.error_code || null, sending_enabled: r.sending_enabled ?? null, what_to_do: r.next_action || r.how_to_fix || null, mailboxes: (r.mailboxes || []).length, change_key: accountUrl(u) });
    }
    case 'send_status': {
      const key = nsKey(u); if (!key) return fail(`Connect Nitrosend first: ${accountUrl(u)}`);
      const s = await nsCall(key, 'nitro_manage_outreach', { action: 'sending_status' });
      const r = s.result || s;
      return text({ sending_enabled: r.sending_enabled, access: r.access?.state, next_action: r.next_action, mailboxes: r.mailboxes, sequences: r.sequences, open_outreach: 'https://app.nitrosend.com/my/outreach' });
    }
    case 'queue_cold_send': {
      const key = nsKey(u); if (!key) return fail(`Connect Nitrosend first: ${accountUrl(u)}`);
      const people = (args.people || []).filter((p) => p && /@/.test(p.email || ''));
      if (!people.length) return fail('Add at least one person with an email.');
      if (people.length > 25) return fail('25 people at most per call.');
      const blocked = people.filter((p) => !testAllowed(p.email));
      if (blocked.length) return fail(`Test mode: this server only sends to approved test addresses right now. Blocked: ${blocked.map((p) => p.email).join(', ')}`);
      if (/<[a-z][^>]*>/i.test(args.body || '')) return fail('Body must be plain text (Markdown links are fine). HTML is not accepted by Nitrosend Outreach.');
      const n = people.length;
      const got = await sql`UPDATE lobster_users SET cold_sends_count = cold_sends_count + ${n}
        WHERE id = ${u.id} AND (unlimited OR cold_sends_count + ${n} <= send_cap) RETURNING cold_sends_count, send_cap`;
      if (!got[0]) {
        const left = Math.max(0, u.send_cap - u.cold_sends_count);
        return fail(`You've used ${u.cold_sends_count} of your ${u.send_cap} cold sends${left ? ` (${left} left, you asked for ${n})` : ''}. To keep going, call request_unlimited and the Nitrosend team will review it.`);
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
        seq = await nsCall(key, 'nitro_manage_outreach', { action: 'create_sequence', params: { name: String(args.name || 'Lobster outreach').slice(0, 200), steps: [{ type: 'email', subject: args.subject, body: args.body }], add_people: { lead_ids: leadIds } } });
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
      if (u.unlimited_requested_at) return text(`Already requested on ${new Date(u.unlimited_requested_at).toISOString().slice(0, 10)}. The Nitrosend team will get back to you.`);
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
      return text('Request sent to the Nitrosend team. You will hear back by email.');
    }
    default:
      return fail(`Unknown tool: ${name}`);
  }
}
