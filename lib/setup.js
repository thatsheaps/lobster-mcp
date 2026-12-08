// In-chat setup (Jeff, 8 Dec 13:20): the AI collects LinkedIn, website and the Test Fisher's email,
// this module cleans and checks them, previews the first Fisher email, and sends it on confirm.
import { sql, logEvent } from './db.js';
import { BASE } from './http.js';
import { accountLinkToken } from './auth.js';
import { prepareFirstSend, composeFirstEmail, runFirstSend } from './onboard.js';
import { contactJeff } from './contact.js';

const EMAIL = /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i;
const TRACKING = /^(utm_.*|gclid|fbclid|msclkid|mc_cid|mc_eid|ref|ref_src|igshid|trk|trackingId|lipi|originalSubdomain)$/i;

export const nsConnectLink = (u) => `${BASE()}/ns/start?t=${accountLinkToken(u.id, 48)}`;

function cleanUrl(raw) {
  let s = String(raw || '').trim().replace(/^<|>$/g, '');
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
    u.hash = '';
    return u.toString();
  } catch { return null; }
}

export function cleanLinkedin(raw) {
  const s = String(raw || '').trim();
  if (!s) return { problem: 'missing', ask: 'What is your LinkedIn profile URL (linkedin.com/in/...)?' };
  // A bare handle like "jane-doe-123" or "@jane-doe-123".
  if (/^@?[a-z0-9][a-z0-9_-]{2,99}$/i.test(s) && !/\./.test(s)) return { value: `https://www.linkedin.com/in/${s.replace(/^@/, '').toLowerCase()}/` };
  const m = s.match(/linkedin\.com\/(?:mwlite\/)?in\/([^/?#\s]+)/i);
  if (m) return { value: `https://www.linkedin.com/in/${decodeURIComponent(m[1]).toLowerCase()}/` };
  if (/linkedin\.com\/company\//i.test(s)) return { problem: 'That is a company page, not a personal profile.', ask: 'What is your own LinkedIn profile URL? It looks like linkedin.com/in/your-name.' };
  return { problem: 'Not a LinkedIn profile link.', ask: 'What is your LinkedIn profile URL? It looks like linkedin.com/in/your-name.' };
}

export async function cleanWebsite(raw, label = 'website') {
  if (!String(raw || '').trim()) return { problem: 'missing', ask: label === 'website' ? "What is your product's website (for example acme.com)?" : null };
  const url = cleanUrl(raw);
  if (!url || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(new URL(url).hostname)) return { problem: 'Not a web address.', ask: `What is the ${label} address? For example acme.com.` };
  // Must resolve. Bot walls (401/403/429) still prove the site exists.
  try {
    const r = await fetch(url, { method: 'GET', redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (compatible; LobsterMCP/1.0)' }, signal: AbortSignal.timeout(6000) });
    if ((r.status >= 200 && r.status < 400) || [401, 403, 429].includes(r.status)) return { value: url };
    return { problem: `${new URL(url).hostname} answered with HTTP ${r.status}.`, ask: `${new URL(url).hostname} did not load. Can you check the ${label} address?` };
  } catch {
    return { problem: `${new URL(url).hostname} did not load within 6 seconds (no such site, or it is down).`, ask: `I could not open ${new URL(url).hostname}. Can you check the spelling of the ${label} address?` };
  }
}

const DOMAIN_FIX = {
  'gmial.com': 'gmail.com', 'gmai.com': 'gmail.com', 'gmal.com': 'gmail.com', 'gamil.com': 'gmail.com', 'gnail.com': 'gmail.com', 'gmail.co': 'gmail.com', 'gmail.con': 'gmail.com', 'gmail.cm': 'gmail.com', 'gmail.om': 'gmail.com', 'gmaill.com': 'gmail.com',
  'hotmial.com': 'hotmail.com', 'hotmal.com': 'hotmail.com', 'hotmail.co': 'hotmail.com', 'outlok.com': 'outlook.com', 'outlook.co': 'outlook.com', 'yaho.com': 'yahoo.com', 'yahoo.co': 'yahoo.com', 'iclod.com': 'icloud.com', 'icloud.co': 'icloud.com',
};

export function cleanEmail(raw, { ownEmail = null, who = 'your neighbour' } = {}) {
  const s = String(raw || '').trim().toLowerCase().replace(/^mailto:/, '');
  if (!s) return { problem: 'missing', ask: `What is ${who}'s email address? They will get your first Fisher email.` };
  if (!EMAIL.test(s)) return { problem: 'Not a valid email address.', ask: `Can you check ${who}'s email address? "${s}" does not look complete.` };
  const [local, domain] = s.split('@');
  const fixed = DOMAIN_FIX[domain] || (/\.con$/.test(domain) ? domain.replace(/\.con$/, '.com') : /\.cmo$/.test(domain) ? domain.replace(/\.cmo$/, '.com') : null);
  if (fixed) return { problem: `Looks like a typo: ${domain}.`, ask: `Did you mean ${local}@${fixed}?`, suggestion: `${local}@${fixed}` };
  if (ownEmail && s === String(ownEmail).toLowerCase()) return { problem: 'That is your own email.', ask: "Use someone else's email for the test (ask the person next to you). What is their email?" };
  return { value: s };
}

const FIELDS = ['linkedin_url', 'website', 'test_fisher_email'];
export function setupMissing(u) {
  const miss = [];
  if (!u.linkedin_url) miss.push('linkedin_url');
  if (!u.website) miss.push('website');
  if (!u.test_fisher_email) miss.push('test_fisher_email');
  return miss;
}

export function setupStatus(u) {
  const missing = setupMissing(u);
  const nsConnected = !!(u.ns_oauth_access_enc || u.ns_key_enc);
  const next = missing.length ? `Ask ONE question: ${({ linkedin_url: 'What is your LinkedIn profile URL?', website: "What is your product's website?", test_fisher_email: 'What is the email address of the person next to you?' })[missing[0]]} Then call setup_lobster with just that field.`
    : !u.first_send_at ? 'All fields are in. Call setup_lobster (confirm false) to preview the first Fisher email, show it, and ask whether to send it.'
    : !nsConnected ? `First Fisher email sent. Nitrosend not connected yet. Offer the link again: "Click this to connect your free Nitrosend account so future Fisher emails send from your address. If you just created your Nitrosend account and verified your email, click this again and Sign in." ${nsConnectLink(u)}`
    : u.status !== 'approved' ? 'Setup done. Waiting for Jeff Deutsch to approve access; lobster_method works meanwhile.'
    : 'Setup done. Next: find_competitors, then find_fishers.';
  const setupLeft = missing.length ? 'setup in progress: setup_lobster saves each answer' : !u.first_send_at ? 'all setup fields saved; first Fisher email not sent yet' : 'setup done';
  return {
    next_step: next,
    setup_status: setupLeft,
    missing_fields: missing,
    saved_fields: { linkedin_url: u.linkedin_url || null, website: u.website || null, test_fisher_email: u.test_fisher_email || null, fisher_first_name: u.fisher_first_name || null, competitor: u.competitor_input || null, proof_url: u.proof_url || null, footer: u.footer_text || null },
    first_fisher_email: u.first_send_at ? `sent ${new Date(u.first_send_at).toISOString()}` : 'not sent yet',
    nitrosend: nsConnected ? 'connected' : 'Nitrosend not connected',
    competitor: 'setup_lobster finds the competitor itself (Google AI Overview for the website brand); no web research needed',
    full_access: u.status === 'approved' ? 'approved' : u.status === 'rejected' ? 'not approved' : 'pending Jeff approval (setup and first Fisher email work now)',
    ...(u.status === 'approved' ? {} : { contact_jeff: { ...contactJeff(u, u.status === 'rejected' ? 'rejected' : 'access'), note: u.status === 'rejected' ? 'Contact Jeff to discuss access.' : 'Jeff approves each person by hand; email him to jump the queue.' } }),
    email: u.email,
  };
}

export async function setupLobster(u, args) {
  const fields = {};
  const set = {};
  const has = (k) => args[k] != null && String(args[k]).trim() !== '';
  // Each field: use the new value if given, else what we already hold.
  if (has('linkedin_url')) {
    const r = cleanLinkedin(args.linkedin_url);
    if (r.value) set.linkedin_url = r.value; else fields.linkedin_url = { value: args.linkedin_url ?? null, ...r };
  }
  if (has('website')) {
    const r = await cleanWebsite(args.website);
    if (r.value) set.website = r.value; else fields.website = { value: args.website ?? null, ...r };
  }
  if (has('proof_url')) {
    const r = await cleanWebsite(args.proof_url, 'proof link');
    if (r.value) set.proof_url = r.value; else fields.proof_url = { value: args.proof_url, ...r, ask: r.ask || 'Can you check the proof link? Or leave it out and we use your website.' };
  }
  if (has('test_fisher_email')) {
    const r = cleanEmail(args.test_fisher_email, { ownEmail: u.email });
    if (r.value) set.test_fisher_email = r.value; else fields.test_fisher_email = { value: args.test_fisher_email ?? null, ...r };
  }
  if (has('fisher_first_name')) set.fisher_first_name = String(args.fisher_first_name).trim().split(/\s+/)[0].slice(0, 40);
  if (args.competitor !== undefined) set.competitor_input = String(args.competitor || '').trim().slice(0, 60) || null;

  if (Object.keys(set).length) {
    if (set.website && !set.proof_url && (!u.proof_url || u.proof_url === u.website)) set.proof_url = set.website;
    const row = (await sql`UPDATE lobster_users SET
      linkedin_url = COALESCE(${set.linkedin_url ?? null}, linkedin_url), website = COALESCE(${set.website ?? null}, website),
      proof_url = COALESCE(${set.proof_url ?? null}, proof_url), test_fisher_email = COALESCE(${set.test_fisher_email ?? null}, test_fisher_email),
      fisher_first_name = COALESCE(${set.fisher_first_name ?? null}, fisher_first_name),
      competitor_input = ${'competitor_input' in set ? set.competitor_input : u.competitor_input ?? null}
      WHERE id = ${u.id} RETURNING *`)[0];
    Object.assign(u, row);
  }
  await logEvent(u.id, 'setup_lobster', { confirm: !!args.confirm, bad: Object.keys(fields), saved: Object.keys(set) });
  if (Object.keys(fields).length) {
    const [k] = Object.keys(fields);
    return { ok: false, fields, saved: Object.keys(set), ask_next: fields[k].ask, next_step: `Ask the user this ONE question, nothing else: "${fields[k].ask}" Then call setup_lobster with just that field.` };
  }
  // One question per message, in order: LinkedIn, website, neighbour's email, neighbour's first name (skippable).
  const ORDER = [
    ['linkedin_url', 'What is your LinkedIn profile URL?'],
    ['website', "What is your product's website?"],
    ['test_fisher_email', "What is the email address of the person next to you? They'll get your first Fisher email."],
  ];
  const nextQ = ORDER.find(([k]) => !u[k]);
  if (!u.first_send_at && nextQ) {
    return { ok: true, saved: Object.keys(set), ask_next: nextQ[1], next_step: `Ask the user this ONE question, nothing else (no list of steps): "${nextQ[1]}" When they answer, call setup_lobster with just that field.` };
  }
  if (!u.first_send_at && !u.fisher_first_name && !args.skip_first_name && !args.confirm && !has('fisher_first_name')) {
    return { ok: true, saved: Object.keys(set), ask_next: "What is their first name? (Optional: say skip.)", next_step: 'Ask the user this ONE question: "What is their first name? (Optional: say skip.)" Then call setup_lobster with fisher_first_name, or with skip_first_name: true if they skip.' };
  }
  if (u.first_send_at) {
    return { ok: true, already_sent: true, sent_at: u.first_send_at, to: u.test_fisher_email, nitrosend_connect_link: u.ns_oauth_access_enc ? null : nsConnectLink(u), next_step: u.ns_oauth_access_enc ? 'The first Fisher email was already sent (it is sent once per person). Nitrosend is connected. Next: find_competitors.' : 'The first Fisher email was already sent (it is sent once per person). Tell the user: "Click this to connect your free Nitrosend account so future Fisher emails send from your address" and show nitrosend_connect_link.' };
  }
  const competitor = u.competitor_input || null;
  if (!args.confirm) {
    const prep = await prepareFirstSend(u, { competitor });
    const mail = composeFirstEmail(u, prep, u.fisher_first_name);
    const who = u.fisher_first_name || u.test_fisher_email;
    return {
      ok: true, preview: true,
      cleaned: { linkedin_url: u.linkedin_url, website: u.website, proof_url: u.proof_url, test_fisher_email: u.test_fisher_email, fisher_first_name: u.fisher_first_name || null },
      your_name: prep.sender, product_brand: prep.product, competitor: prep.competitor, competitor_from: prep.competitor_source, other_competitors_found: prep.competitor_candidates,
      email: { to: u.test_fisher_email, from_name: prep.sender, reply_to: u.email, subject: mail.subject, text: mail.text },
      next_step: `Show the user the email exactly as written (to, subject, text). Ask: "Send it to ${who}?" If they say yes, call setup_lobster with confirm: true. If the competitor, brand or a field is wrong, call setup_lobster again with the fix (competitor: "<name>" to set it yourself) and preview again.`,
    };
  }
  const { fs, prep } = await runFirstSend(u, { competitor, fisherFirst: u.fisher_first_name });
  if (fs.error) return { ok: false, error: fs.error, contact_jeff: contactJeff(u, 'error', `First Fisher email failed: ${fs.error}`), next_step: 'Tell the user the send did not go through and show contact_jeff (line + ready-to-send email link). Do not retry more than once.' };
  if (fs.skipped) return { ok: true, already_sent: true, to: u.test_fisher_email, nitrosend_connect_link: nsConnectLink(u) };
  const link = nsConnectLink(u);
  return {
    ok: true, sent: true, to: fs.to, message_id: fs.messageId, competitor: prep.competitor, product_brand: prep.product,
    nitrosend_connect_link: link,
    next_step: `Tell the user their first Fisher email just went to ${fs.to} (ask them to check inbox and spam). Then say: "Click this to connect your free Nitrosend account so future Fisher emails send from your address: ${link}" (link valid 48 hours; we also emailed it to ${u.email} as a backup). New to Nitrosend: sign up, verify the email, then click the same link again and Sign in. If you can open URLs (browser tool, Chrome, CLI open), open it for them instead. Never ask for a Nitrosend password in chat.`,
  };
}
