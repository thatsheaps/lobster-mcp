// In-chat setup (Jeff, 8 Dec 18:48: "get your first Fisher list"). The AI asks three things, one per message:
// LinkedIn URL, product website, and (optional) who buys from them. Nothing is sent during setup. When setup is
// done the next step is find_competitors -> find_fishers -> draft_lobster_email (preview) -> connect Nitrosend.
// Old users who went through the earlier test-send setup keep their fields (test_fisher_email etc. stay readable).
import { sql, logEvent } from './db.js';
import { BASE } from './http.js';
import { accountLinkToken } from './auth.js';
import { notifyJeff } from './onboard.js';
import { websiteBrand } from './footer.js';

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

export const isSetupDone = (u) => !!(u.setup_done_at || u.first_send_at);

export function setupMissing(u) {
  const miss = [];
  if (!u.linkedin_url) miss.push('linkedin_url');
  if (!u.website) miss.push('website');
  if (!isSetupDone(u) && !u.icp && miss.length === 0) miss.push('icp (optional)');
  return miss;
}

const Q = {
  linkedin_url: 'What is your LinkedIn profile URL?',
  website: "What is your product's website?",
  icp: 'Who buys from you? (for example "heads of growth at B2B SaaS startups"; optional, say skip and I will work it out from your website)',
};
const AFTER_SETUP = 'Setup is done. Next, without waiting to be asked: call find_competitors (no arguments needed; it uses the website brand), show the top 3-5 competitors and ask "Are these the right competitors? Add or remove any."';

export function setupStatus(u) {
  const missing = setupMissing(u);
  const done = isSetupDone(u);
  const nsConnected = !!(u.ns_oauth_access_enc || u.ns_key_enc);
  const firstQ = !u.linkedin_url ? Q.linkedin_url : !u.website ? Q.website : Q.icp;
  const next = !done ? `Ask ONE question: "${firstQ}" Then call setup_lobster with just that answer (skip_icp: true if they skip the buyer question).`
    : `${AFTER_SETUP} Then find_fishers with the confirmed competitors.${nsConnected ? '' : ' Nitrosend is not connected yet; that comes after the first Fisher list and email draft (connect_nitrosend).'}`;
  return {
    next_step: next,
    setup_status: done ? 'setup done' : 'setup in progress: setup_lobster saves each answer',
    missing_fields: done ? [] : missing,
    saved_fields: { linkedin_url: u.linkedin_url || null, website: u.website || null, icp: u.icp || null, proof_url: u.proof_url || null, footer: u.footer_text || null },
    nitrosend: nsConnected ? 'connected' : 'Nitrosend not connected',
    email: u.email,
  };
}

export async function setupLobster(u, args) {
  const fields = {};
  const set = {};
  const has = (k) => args[k] != null && String(args[k]).trim() !== '';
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
  const skipIcp = args.skip_icp === true || (has('icp') && /^(skip|no|none|n\/a|-|pass)\.?$/i.test(String(args.icp).trim()));
  if (has('icp') && !skipIcp) set.icp = String(args.icp).trim().slice(0, 120);

  if (Object.keys(set).length) {
    if (set.website && !set.proof_url && (!u.proof_url || u.proof_url === u.website)) set.proof_url = set.website;
    const row = (await sql`UPDATE lobster_users SET
      linkedin_url = COALESCE(${set.linkedin_url ?? null}, linkedin_url), website = COALESCE(${set.website ?? null}, website),
      proof_url = COALESCE(${set.proof_url ?? null}, proof_url), icp = COALESCE(${set.icp ?? null}, icp)
      WHERE id = ${u.id} RETURNING *`)[0];
    Object.assign(u, row);
  }
  await logEvent(u.id, 'setup_lobster', { bad: Object.keys(fields), saved: Object.keys(set), skip_icp: skipIcp });
  if (Object.keys(fields).length) {
    const [k] = Object.keys(fields);
    return { ok: false, fields, saved: Object.keys(set), ask_next: fields[k].ask, next_step: `Ask the user this ONE question, nothing else: "${fields[k].ask}" Then call setup_lobster with just that field.` };
  }
  // One question per message, in order: LinkedIn, website, who buys (skippable).
  if (!u.linkedin_url) return { ok: true, saved: Object.keys(set), ask_next: Q.linkedin_url, next_step: `Ask the user this ONE question, nothing else (no list of steps): "${Q.linkedin_url}" When they answer, call setup_lobster with just that field.` };
  if (!u.website) return { ok: true, saved: Object.keys(set), ask_next: Q.website, next_step: `Ask the user this ONE question, nothing else: "${Q.website}" When they answer, call setup_lobster with just that field.` };
  if (!isSetupDone(u) && !u.icp && !skipIcp) return { ok: true, saved: Object.keys(set), ask_next: Q.icp, next_step: `Ask the user this ONE question, nothing else: "${Q.icp}" When they answer, call setup_lobster with icp, or with skip_icp: true if they skip.` };

  // Setup complete: work out the brand from the website (no search credit) and tell Jeff about the new user.
  const brand = await websiteBrand(u.website);
  const first = !isSetupDone(u);
  const row = (await sql`UPDATE lobster_users SET setup_done_at = COALESCE(setup_done_at, now()),
    setup_preview = COALESCE(setup_preview, '{}'::jsonb) || ${JSON.stringify({ brand, website: u.website, linkedin_url: u.linkedin_url })}::jsonb
    WHERE id = ${u.id} RETURNING *`)[0];
  Object.assign(u, row);
  if (first) {
    await logEvent(u.id, 'setup_done', { brand, icp: u.icp || null });
    if (!u.notified_at) { await sql`UPDATE lobster_users SET notified_at = now() WHERE id = ${u.id}`; await notifyJeff(u, brand); }
  }
  return {
    ok: true, setup_done: true,
    saved: { linkedin_url: u.linkedin_url, website: u.website, product_brand: brand, icp: u.icp || '(skipped: inferred from the website)' },
    next_step: AFTER_SETUP,
  };
}
