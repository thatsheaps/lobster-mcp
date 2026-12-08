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

// Sign-up no longer sends anything (Jeff, 8 Dec 18:48). Old rows keep first_send_at / test_fisher_email, readable only.
// First competitor named in Google's AI Overview for "<product> competitors" (bolded names in the overview),
// skipping the user's own name. Runs through the DataForSEO proxy; cost goes on the user's search credit.
// Always the WEBSITE's brand (Jeff, 8 Dec 13:08), never the LinkedIn company.
export async function topCompetitor(user, brand) {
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

const EMAIL = /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i;
const normUrl = (s) => { s = String(s || '').trim(); if (!s) return ''; return /^https?:\/\//i.test(s) ? s : `https://${s}`; };
const hiddenFields = (h) => Object.entries(h).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('');

function startForm({ action, hidden, error, v = {} }) {
  return `<h1>Lobster MCP</h1>
<p>Jeff Deutsch's Lobster Method inside your AI (Claude, ChatGPT or any MCP client): find people who used to sell for your competitors and get your first Fisher list in minutes.</p>
${error ? `<div class="card warn">${esc(error)}</div>` : ''}
<form method="post" action="${esc(action)}">${hiddenFields(hidden)}<input type="hidden" name="step" value="start">
<label for="email">Your email</label><input id="email" name="email" type="email" required value="${esc(v.email)}" autocomplete="email">
<label for="linkedin_url">Your LinkedIn URL</label><input id="linkedin_url" name="linkedin_url" required placeholder="https://www.linkedin.com/in/..." value="${esc(v.linkedin_url)}">
<small>Your name and title for your email footer come from here.</small>
<label for="website">Your product's website</label><input id="website" name="website" required placeholder="acme.com" value="${esc(v.website)}">
<label for="icp">Who buys from you? (optional)</label><input id="icp" name="icp" placeholder="For example: heads of growth at B2B SaaS startups" value="${esc(v.icp)}" autocomplete="off">
<label for="proof_url">Proof link (optional)</label><input id="proof_url" name="proof_url" placeholder="Press, funding news or G2 page. Defaults to your website" value="${esc(v.proof_url)}">
<br><button type="submit">Continue</button>
</form>
<p><small>Nothing is emailed to anyone during setup. You connect your own free Nitrosend account later, when you want to send.</small></p>`;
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

export async function notifyJeff(user, brand = null) {
  const key = process.env.ADMIN_NOTIFY_KEY || process.env.NS_NOTIFY_KEY, to = process.env.ADMIN_NOTIFY_TO;
  if (!key || !to || !process.env.ADMIN_TOKEN) return;
  try {
    const adm = `${BASE()}/admin?token=${process.env.ADMIN_TOKEN}`;
    await nsSendEmail(key, {
      to, subject: `New Lobster user: ${user.email} (${brand || user.setup_preview?.brand || domainName(user.website)})`, idempotencyKey: `lobster-signup-${user.id}`, fromName: 'Lobster MCP',
      text: `${user.email} signed up. LinkedIn ${user.linkedin_url || '-'} · website ${user.website || '-'} · Nitrosend account ${user.ns_account_id || '-'}.\n\nAdmin: ${adm}`,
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
      proof_url: String(p.proof_url || '').trim(), icp: String(p.icp || '').trim().slice(0, 120),
    };
    const err = !EMAIL.test(v.email) ? 'Please enter a valid email.'
      : !/linkedin\.com\/in\//i.test(v.linkedin_url) ? 'Your LinkedIn URL should look like linkedin.com/in/your-name.'
      : !/\.[a-z]{2,}/i.test(v.website) ? 'Please enter your product website, for example acme.com.' : null;
    if (err) return page(res, title, startForm({ action, hidden, error: err, v }), 400);
    const website = normUrl(v.website), proof = normUrl(v.proof_url) || website;
    let user = (await sql`SELECT * FROM lobster_users WHERE lower(email) = ${v.email} ORDER BY id DESC LIMIT 1`)[0];
    if (user) {
      user = (await sql`UPDATE lobster_users SET linkedin_url = ${v.linkedin_url}, website = ${website}, proof_url = ${proof}, icp = COALESCE(${v.icp || null}, icp) WHERE id = ${user.id} RETURNING *`)[0];
    } else {
      user = (await sql`INSERT INTO lobster_users (email, linkedin_url, website, proof_url, icp) VALUES (${v.email}, ${v.linkedin_url}, ${website}, ${proof}, ${v.icp || null}) RETURNING *`)[0];
      await logEvent(user.id, 'signup_started', {});
    }
    if (process.env.HEADLESS_NS !== '1') {
      // No send at sign-up (Jeff, 8 Dec 18:48). Setup is done; the AI goes straight to the first Fisher list.
      const brand = await websiteBrand(website);
      user = (await sql`UPDATE lobster_users SET setup_done_at = COALESCE(setup_done_at, now()),
        setup_preview = COALESCE(setup_preview, '{}'::jsonb) || ${JSON.stringify({ brand, website, linkedin_url: v.linkedin_url })}::jsonb WHERE id = ${user.id} RETURNING *`)[0];
      if (!user.notified_at) { await sql`UPDATE lobster_users SET notified_at = now() WHERE id = ${user.id}`; await notifyJeff(user, brand); }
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
