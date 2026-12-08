// Sign-up flow (Jeff's final spec, 8 Dec 2026): five fields, then Lobster creates the person's Nitrosend
// account headlessly. Nitrosend emails them a verification link; they paste it here and choose a password.
// Lobster then mints an API key (stored encrypted) and reserves their <name>.nitrosend.net sender.
import { sql, logEvent } from './db.js';
import { encrypt } from './crypto.js';
import { esc, page, BASE } from './http.js';
import { accountLinkToken, verifyAccountLinkToken } from './auth.js';
import { nsRest, nsMessage, extractToken, subdomainFrom } from './nsrest.js';
import { nsSendEmail } from './nitrosend.js';
import { lobsterEmail } from './method.js';
import { buildFooterForUser, websiteBrand, domainStem, squash, footerText } from './footer.js';
import { googleWithAio } from './dfs.js';

const FREEMAIL = /^(gmail|googlemail|outlook|hotmail|live|yahoo|icloud|me|aol|proton|protonmail|gmx|fastmail|hey)\./i;
const titleCase = (w) => w.charAt(0).toUpperCase() + w.slice(1);
const domainName = (url) => titleCase(String(url || '').toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[./]/)[0] || 'our product');
const nameFromEmail = (e) => String(e).split('@')[0].split('+')[0].split(/[._-]+/).filter(Boolean).map(titleCase).join(' ');

// Quick cut (Jeff, 8 Dec 13:00): on sign-up, send Ed's exact Fisher email to the Test Fisher through the
// thatsheaps Nitrosend account, Reply-To the user. One send per sign-up email and a global cap.
// First competitor named in Google's AI Overview for "<product> competitors" (bolded names in the overview),
// skipping the user's own name. Runs through the DataForSEO proxy; cost goes on the user's search credit.
// Always the WEBSITE's brand (Jeff, 8 Dec 13:08), never the LinkedIn company.
async function topCompetitor(user, brand) {
  const own = brand || domainName(user.website);
  const stem = domainStem(user.website);
  const isOwn = (n) => { const q = squash(n); return q === squash(own) || (stem && (q.includes(stem) || stem.includes(q))); };
  const g = await googleWithAio([`${own} competitor`]);
  await sql`UPDATE lobster_users SET apify_spend_usd = apify_spend_usd + ${g.cost} WHERE id = ${user.id}`;
  const aio = g.results[0]?.ai_overview || '';
  const names = [...aio.matchAll(/\*\*([^*]{2,40})\*\*/g)].map((m) => m[1].replace(/[:.]$/, '').trim())
    .filter((n) => !/competitor|alternative|platform|software|tool|email|marketing|developer|ai\b|advisors|agencies|consultan|firms|freelanc|providers|services|solutions|options|focused|[()]/i.test(n) && n.split(/\s+/).length <= 4 && !isOwn(n));
  await logEvent(user.id, 'competitor_lookup', { cost: g.cost, picked: names[0] || null, candidates: names.slice(0, 5) });
  return { name: names[0] || null, candidates: names };
}

// Everything the first Fisher email needs, without sending: website brand, LinkedIn footer, competitor.
// Saved on the user as setup_preview so a confirm right after a preview does not search again.
export async function prepareFirstSend(user, { competitor = null } = {}) {
  const brand = await websiteBrand(user.website);
  const [f, c] = await Promise.all([
    buildFooterForUser(user, { linkedinUrl: user.linkedin_url, website: user.website, brand }, Date.now() + 25000).catch((e) => ({ error: e.message })),
    competitor ? null : topCompetitor(user, brand).catch((e) => ({ error: e.message })),
  ]);
  const footer = f && !f.error && !f.capped ? f : null;
  if (!footer) await logEvent(user.id, 'footer_skipped', { error: f?.error || (f?.capped ? 'capped' : 'none') });
  if (c?.error) await logEvent(user.id, 'competitor_lookup_failed', { error: c.error });
  if (footer && !user.footer_text) { await sql`UPDATE lobster_users SET footer_text = ${footer.text} WHERE id = ${user.id}`; user.footer_text = footer.text; }
  const sender = footer?.name || nameFromEmail(user.email) || 'A Lobster MCP user';
  const prep = {
    linkedin_url: user.linkedin_url, website: user.website, competitor_input: competitor || null,
    brand, product: footer?.product || brand || domainName(user.website), sender, title: footer?.title || null,
    competitor: competitor || c?.name || null, competitor_source: competitor ? 'you' : c?.name ? `Google AI Overview for "${brand} competitor"` : 'none found',
    competitor_candidates: c?.candidates?.slice(0, 5) || [],
    footer_text: user.footer_text || footer?.text || footerText({ name: sender, linkedinUrl: user.linkedin_url, website: user.website }),
  };
  await sql`UPDATE lobster_users SET setup_preview = ${JSON.stringify(prep)}::jsonb WHERE id = ${user.id}`;
  return prep;
}

// The exact first email: Ed's "Paid advisory offer" + the plain-text footer.
export function composeFirstEmail(user, prep, fisherFirst = '') {
  const { initial } = lobsterEmail({ first: fisherFirst || 'there', company: prep.competitor || 'one of our competitors', product: prep.product, sender: prep.sender, senderLinkedin: user.linkedin_url, aboutProduct: user.proof_url || user.website });
  const [subjectLine, ...rest] = initial.split('\n');
  const sig = user.footer_text || prep.footer_text;
  return { subject: subjectLine.replace(/^Subject:\s*/, ''), text: rest.join('\n').trim() + `\n\n--\n${sig}` };
}

export async function sendFirstFisherEmail(user, prep, { fisherFirst = '' } = {}) {
  if (user.first_send_at) return { skipped: 'already sent', at: user.first_send_at };
  const cap = Number(process.env.FIRST_SEND_CAP || 150);
  const n = Number((await sql`SELECT count(*)::int AS n FROM lobster_events WHERE kind = 'first_send_ok'`)[0].n);
  if (n >= cap) return { error: 'The workshop send limit is reached. Tell Jeff.' };
  const claimed = await sql`UPDATE lobster_users SET first_send_at = now() WHERE id = ${user.id} AND first_send_at IS NULL RETURNING id`;
  if (!claimed[0]) return { skipped: 'already sent' };
  const { subject, text } = composeFirstEmail(user, prep, fisherFirst);
  const r = await nsSendEmail(process.env.ADMIN_NOTIFY_KEY, { to: user.test_fisher_email, subject, text, idempotencyKey: `lobster-first-${user.id}`, fromName: prep.sender, replyTo: user.email });
  await logEvent(user.id, r.ok ? 'first_send_ok' : 'first_send_failed', { to: user.test_fisher_email, status: r.status, competitor: prep.competitor, product: prep.product, body: r.body.slice(0, 300) });
  if (!r.ok) { await sql`UPDATE lobster_users SET first_send_at = NULL WHERE id = ${user.id}`; return { error: `Nitrosend refused the send (${r.status}).` }; }
  await sql`UPDATE lobster_users SET cold_sends_count = cold_sends_count + 1 WHERE id = ${user.id}`;
  let id = null; try { id = JSON.parse(r.body).id; } catch {}
  return { ok: true, messageId: id, to: user.test_fisher_email };
}

// The whole first-send pipeline, shared by the web form and the setup_lobster tool.
// Reuses a fresh preview (same LinkedIn, website and competitor input) instead of searching again.
export async function runFirstSend(user, { competitor = null, fisherFirst = '' } = {}) {
  if (user.first_send_at) return { fs: { skipped: 'already sent', at: user.first_send_at }, prep: user.setup_preview || null };
  const pv = user.setup_preview;
  const fresh = pv && pv.linkedin_url === user.linkedin_url && pv.website === user.website && (pv.competitor_input || null) === (competitor || null);
  const prep = fresh ? pv : await prepareFirstSend(user, { competitor });
  const fs = await sendFirstFisherEmail(user, prep, { fisherFirst });
  if (fs.ok) {
    if (!user.notified_at) { await sql`UPDATE lobster_users SET notified_at = now() WHERE id = ${user.id}`; await notifyJeff(user, prep.brand); }
    if (!user.activation_sent_at && !user.ns_oauth_access_enc) await sendActivationEmail(user);
  }
  return { fs, prep };
}


const EMAIL = /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i;
const normUrl = (s) => { s = String(s || '').trim(); if (!s) return ''; return /^https?:\/\//i.test(s) ? s : `https://${s}`; };
const hiddenFields = (h) => Object.entries(h).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('');

function startForm({ action, hidden, error, v = {} }) {
  return `<h1>Lobster MCP</h1>
<p>Jeff Deutsch's Lobster Method inside your AI (Claude, ChatGPT or any MCP client): find people who used to sell for your competitors, pay them for advice, and send your first email tonight.</p>
${error ? `<div class="card warn">${esc(error)}</div>` : ''}
<form method="post" action="${esc(action)}">${hiddenFields(hidden)}<input type="hidden" name="step" value="start">
<label for="email">Your email</label><input id="email" name="email" type="email" required value="${esc(v.email)}" autocomplete="email">
<label for="linkedin_url">Your LinkedIn URL</label><input id="linkedin_url" name="linkedin_url" required placeholder="https://www.linkedin.com/in/..." value="${esc(v.linkedin_url)}">
<small>Your name and title for your email footer come from here.</small>
<label for="website">Your product's website</label><input id="website" name="website" required placeholder="acme.com" value="${esc(v.website)}">
<label for="proof_url">Proof link (optional)</label><input id="proof_url" name="proof_url" placeholder="Press, funding news or G2 page. Defaults to your website" value="${esc(v.proof_url)}">
<label for="test_fisher_email">Test Fisher email address</label><input id="test_fisher_email" name="test_fisher_email" type="email" required value="${esc(v.test_fisher_email)}">
<small>Ask your neighbour for their email: they'll be your first Fisher.</small>
<label for="fisher_first_name">Neighbour's first name (optional)</label><input id="fisher_first_name" name="fisher_first_name" value="${esc(v.fisher_first_name)}" autocomplete="off">
<label for="competitor">A competitor of yours (optional)</label><input id="competitor" name="competitor" placeholder="Leave blank and we'll look one up on Google" value="${esc(v.competitor)}" autocomplete="off">
<br><button type="submit">Continue</button>
</form>
<p><small>We create a free Nitrosend account for you so your emails send from your own address. Jeff approves each person before the tools switch on.</small></p>`;
}

function verifyForm({ action, hidden, email, t, error, login }) {
  if (login) {
    return `<h1>Welcome back</h1><p>${esc(email)} already has a Nitrosend account. Sign in with your Nitrosend password to connect it.</p>
${error ? `<div class="card warn">${esc(error)}</div>` : ''}
<form method="post" action="${esc(action)}">${hiddenFields(hidden)}<input type="hidden" name="step" value="login"><input type="hidden" name="t" value="${esc(t)}">
<label for="password">Nitrosend password</label><input id="password" name="password" type="password" required autocomplete="current-password">
<br><button type="submit">Connect</button></form>
<p><small>Forgot it? Reset it at <a href="https://app.nitrosend.com/login" target="_blank" rel="noopener">app.nitrosend.com</a>, then come back.</small></p>`;
  }
  return `<h1>Check your inbox</h1>
<p>Nitrosend just emailed <b>${esc(email)}</b> a verification link. Copy the link from that email (don't click it), paste it here and choose a password for your Nitrosend account.</p>
${error ? `<div class="card warn">${esc(error)}</div>` : ''}
<form method="post" action="${esc(action)}">${hiddenFields(hidden)}<input type="hidden" name="step" value="verify"><input type="hidden" name="t" value="${esc(t)}">
<label for="link">Verification link</label><input id="link" name="link" required placeholder="Paste the link from Nitrosend's email" autocomplete="off">
<label for="password">Choose a Nitrosend password</label><input id="password" name="password" type="password" minlength="8" required autocomplete="new-password">
<br><button type="submit">Create my account</button></form>
<form method="post" action="${esc(action)}">${hiddenFields(hidden)}<input type="hidden" name="step" value="resend"><input type="hidden" name="t" value="${esc(t)}"><button class="secondary">Send the email again</button></form>`;
}

// Activation email (Jeff, 8 Dec): from jeff@thatsheaps.com through the thatsheaps Nitrosend account, with a
// one-time signed link that starts Nitrosend's own sign-in or sign-up and connects it to Lobster.
export async function sendActivationEmail(user) {
  const link = `${BASE()}/ns/start?t=${accountLinkToken(user.id, 48)}`;
  const text = `Hi,\n\nThanks for trying Lobster MCP. One step left: connect your free Nitrosend account, so your Fisher emails go out from your own address.\n\n${link}\n\nThe link opens Nitrosend. Sign in, or sign up if you're new. After you verify your email, come back and click this link again, then sign in and approve Lobster MCP. The link expires in 48 hours.\n\nJeff`;
  const r = await nsSendEmail(process.env.ADMIN_NOTIFY_KEY, { to: user.email, subject: 'Connect Nitrosend to Lobster MCP', text, idempotencyKey: `lobster-activate-${user.id}`, fromName: 'Jeff Deutsch' });
  await logEvent(user.id, r.ok ? 'activation_sent' : 'activation_failed', { status: r.status, body: r.body.slice(0, 200) });
  if (r.ok) await sql`UPDATE lobster_users SET activation_sent_at = now() WHERE id = ${user.id}`;
  return r.ok;
}

async function notifyJeff(user, brand = null) {
  const key = process.env.ADMIN_NOTIFY_KEY || process.env.NS_NOTIFY_KEY, to = process.env.ADMIN_NOTIFY_TO;
  if (!key || !to || !process.env.ADMIN_TOKEN) return;
  try {
    const adm = `${BASE()}/admin?token=${process.env.ADMIN_TOKEN}`;
    await nsSendEmail(key, {
      to, subject: `Approve Lobster user: ${user.email} (${brand || user.setup_preview?.brand || domainName(user.website)})`, idempotencyKey: `lobster-signup-${user.id}`, fromName: 'Lobster MCP',
      text: `Approve: ${adm}\n\nApprove all pending: ${adm}&do=approve_all\n\n${user.email} signed up. LinkedIn ${user.linkedin_url || '-'} · website ${user.website || '-'} · Nitrosend account ${user.ns_account_id || '-'}.`,
    });
  } catch (e) { console.error('notifyJeff', e.message); }
}

// Finishes the Nitrosend side once we hold a JWT: API key, brand, reserved sender.
async function connectNitrosend(user, jwt, accountId) {
  const k = await nsRest('POST', '/v1/my/api_keys', { auth: jwt, body: { name: 'Lobster MCP' } });
  const secret = k.json?.secret_key || k.json?.api_key?.secret_key || k.json?.data?.secret_key;
  if (!secret) return { error: `Nitrosend did not return an API key (${k.status}: ${nsMessage(k.json) || k.text.slice(0, 120)})` };
  const b = await nsRest('GET', '/v1/my/brands', { auth: secret });
  const brands = Array.isArray(b.json) ? b.json : (b.json?.data || b.json?.brands || []);
  const brand = brands[0];
  let fromEmail = null;
  if (brand?.sid) {
    const base = subdomainFrom(user.website);
    for (const sub of [base, `${base}-hq`, `${base}-${String(user.id).padStart(3, '0')}`]) {
      const ps = await nsRest('POST', `/v1/my/brands/${brand.sid}/prepare_sending`, { auth: secret, body: { subdomain: sub } });
      if (ps.status < 300 && ps.json?.brand_subdomain?.from_email) { fromEmail = ps.json.brand_subdomain.from_email; break; }
      if (ps.json?.error_code !== 'subdomain_taken') { await logEvent(user.id, 'prepare_sending_failed', { status: ps.status, msg: nsMessage(ps.json) }); break; }
    }
  }
  const acct = accountId || k.json?.account_id || brand?.account_id || null;
  if (acct) await sql`UPDATE lobster_users SET ns_account_id = NULL WHERE ns_account_id = ${acct} AND id <> ${user.id}`;
  const row = (await sql`UPDATE lobster_users SET ns_key_enc = ${encrypt(secret)}, ns_account_id = ${acct}, ns_brand_sid = ${brand?.sid || null}, ns_from_email = ${fromEmail}
    WHERE id = ${user.id} RETURNING *`)[0];
  await logEvent(user.id, 'nitrosend_connected', { account: acct, fromEmail, brand: brand?.sid || null });
  return { user: row };
}

// OAuth sign-in for AI connectors (Jeff, 8 Dec 13:20): email only. Setup happens in the chat (setup_lobster).
export async function emailSignIn(req, res, { action, hidden = {}, finish }) {
  const p = req.method === 'POST' ? (typeof req.body === 'object' ? req.body : Object.fromEntries(new URLSearchParams(req.body || ''))) : {};
  const form = (error, email = '') => `<h1>Lobster MCP</h1>
<p>Jeff Deutsch's Lobster Method inside your AI (Claude, ChatGPT or any MCP client). Enter your email to connect; your AI sets up the rest in the chat.</p>
${error ? `<div class="card warn">${esc(error)}</div>` : ''}
<form method="post" action="${esc(action)}">${hiddenFields(hidden)}<input type="hidden" name="step" value="email">
<label for="email">Your email</label><input id="email" name="email" type="email" required value="${esc(email)}" autocomplete="email" autofocus>
<br><button type="submit">Continue</button></form>`;
  if (req.method !== 'POST' || p.step !== 'email') return page(res, 'Connect Lobster MCP', form());
  const email = String(p.email || '').trim().toLowerCase();
  if (!EMAIL.test(email)) return page(res, 'Connect Lobster MCP', form('Please enter a valid email.', email), 400);
  let user = (await sql`SELECT * FROM lobster_users WHERE lower(email) = ${email} ORDER BY id DESC LIMIT 1`)[0];
  if (!user) {
    user = (await sql`INSERT INTO lobster_users (email) VALUES (${email}) RETURNING *`)[0];
    await logEvent(user.id, 'signup_started', { via: 'oauth_email' });
  }
  return finish(user);
}

/**
 * Runs the sign-up flow. `finish(user)` is called once the account is connected (OAuth redirect or personal URL).
 */
export async function onboard(req, res, { action, hidden = {}, finish }) {
  const p = req.method === 'POST' ? (typeof req.body === 'object' ? req.body : Object.fromEntries(new URLSearchParams(req.body || ''))) : {};
  const title = 'Connect Lobster MCP';
  if (req.method !== 'POST' || !p.step) return page(res, title, startForm({ action, hidden }));

  if (p.step === 'start') {
    const v = {
      email: String(p.email || '').trim().toLowerCase(), linkedin_url: String(p.linkedin_url || '').trim(), website: String(p.website || '').trim(),
      proof_url: String(p.proof_url || '').trim(), test_fisher_email: String(p.test_fisher_email || '').trim().toLowerCase(),
      fisher_first_name: String(p.fisher_first_name || '').trim().slice(0, 40), competitor: String(p.competitor || '').trim().slice(0, 60),
    };
    const err = !EMAIL.test(v.email) ? 'Please enter a valid email.'
      : !/linkedin\.com\/in\//i.test(v.linkedin_url) ? 'Your LinkedIn URL should look like linkedin.com/in/your-name.'
      : !/\.[a-z]{2,}/i.test(v.website) ? 'Please enter your product website, for example acme.com.'
      : !EMAIL.test(v.test_fisher_email) ? 'Please enter your test Fisher email.'
      : v.test_fisher_email === v.email ? 'Use someone else\'s email as your test Fisher (ask your neighbour).' : null;
    if (err) return page(res, title, startForm({ action, hidden, error: err, v }), 400);
    const website = normUrl(v.website), proof = normUrl(v.proof_url) || website;
    let user = (await sql`SELECT * FROM lobster_users WHERE lower(email) = ${v.email} ORDER BY id DESC LIMIT 1`)[0];
    if (user) {
      user = (await sql`UPDATE lobster_users SET linkedin_url = ${v.linkedin_url}, website = ${website}, proof_url = ${proof}, test_fisher_email = ${v.test_fisher_email} WHERE id = ${user.id} RETURNING *`)[0];
    } else {
      user = (await sql`INSERT INTO lobster_users (email, linkedin_url, website, proof_url, test_fisher_email) VALUES (${v.email}, ${v.linkedin_url}, ${website}, ${proof}, ${v.test_fisher_email}) RETURNING *`)[0];
      await logEvent(user.id, 'signup_started', {});
    }
    if (process.env.HEADLESS_NS !== '1') {
      // Quick cut: no Nitrosend account yet. Send the first Fisher email now, then connect.
      const { fs } = await runFirstSend(user, { competitor: v.competitor || null, fisherFirst: v.fisher_first_name });
      if (fs.error) return page(res, title, startForm({ action, hidden, error: fs.error, v }), 502);
      user.first_send_result = fs;
      return finish(user);
    }
    const t = accountLinkToken(user.id, 2);
    if (user.ns_key_enc) return page(res, title, verifyForm({ action, hidden, email: user.email, t, login: true }));
    const s = await nsRest('POST', '/v1/signup', { body: { user: { email: user.email } } });
    const code = s.json?.error_code || s.json?.status;
    if (s.status === 429) return page(res, title, startForm({ action, hidden, error: 'Nitrosend is busy. Wait a minute and press Continue again.', v }), 429);
    if (!(s.status === 409 && code === 'verification_required') && s.status >= 300) {
      await logEvent(user.id, 'ns_signup_failed', { status: s.status, code });
      return page(res, title, startForm({ action, hidden, error: `Nitrosend could not start your sign-up: ${nsMessage(s.json) || s.status}`, v }), 400);
    }
    return page(res, title, verifyForm({ action, hidden, email: user.email, t }));
  }

  const uid = verifyAccountLinkToken(p.t);
  if (!uid) return page(res, title, startForm({ action, hidden, error: 'That step timed out. Start again.' }), 400);
  let user = (await sql`SELECT * FROM lobster_users WHERE id = ${uid}`)[0];
  if (!user) return page(res, title, startForm({ action, hidden, error: 'Start again.' }), 400);
  const t = accountLinkToken(user.id, 2);

  if (p.step === 'resend') {
    await nsRest('POST', '/v1/signup/resend', { body: { email: user.email } });
    return page(res, title, verifyForm({ action, hidden, email: user.email, t, error: 'Sent again. Check your inbox and spam folder.' }));
  }

  let jwt = null, accountId = null;
  if (p.step === 'verify') {
    const token = extractToken(p.link);
    const password = String(p.password || '');
    if (!token || password.length < 8) return page(res, title, verifyForm({ action, hidden, email: user.email, t, error: 'Paste the link and choose a password of at least 8 characters.' }), 400);
    const v = await nsRest('POST', '/v1/signup/verify', { body: { token, password } });
    if (v.status >= 300) {
      // Proof may already have committed on an earlier try: resume with the same password.
      const a = await nsRest('POST', '/v1/signup/activate', { body: { email: user.email, password } });
      if (a.status >= 300 || !a.authHeader) {
        await logEvent(user.id, 'ns_verify_failed', { status: v.status, code: v.json?.error_code });
        return page(res, title, verifyForm({ action, hidden, email: user.email, t, error: `Nitrosend did not accept that link: ${nsMessage(v.json) || v.status}. Copy the whole link from the newest email.` }), 400);
      }
      jwt = a.authHeader; accountId = a.json?.meta?.account_id;
    } else { jwt = v.authHeader; accountId = v.json?.meta?.account_id; }
  } else if (p.step === 'login') {
    const l = await nsRest('POST', '/v1/login', { body: { email: user.email, password: String(p.password || '') } });
    if (l.status >= 300 || !l.authHeader) return page(res, title, verifyForm({ action, hidden, email: user.email, t, login: true, error: 'That password did not work.' }), 400);
    jwt = l.authHeader; accountId = l.json?.meta?.account_id;
  } else return page(res, title, startForm({ action, hidden }), 400);

  if (!jwt) return page(res, title, verifyForm({ action, hidden, email: user.email, t, error: 'Nitrosend did not sign you in. Try again.' }), 400);
  const isNew = !user.ns_key_enc;
  const c = await connectNitrosend(user, jwt, accountId);
  if (c.error) return page(res, title, verifyForm({ action, hidden, email: user.email, t, error: c.error }), 502);
  if (isNew) await notifyJeff(c.user);
  return finish(c.user);
}
