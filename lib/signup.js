import { sql, logEvent } from './db.js';
import { encrypt, sha256, randomToken } from './crypto.js';
import { esc, BASE } from './http.js';
import { nsWhoAmI, nsSendEmail } from './nitrosend.js';

export function signupForm({ action, hidden = {}, error, values = {}, intro }) {
  const h = Object.entries(hidden).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join('');
  return `<h1>Lobster MCP</h1>
<p>${intro || "Jeff Deutsch's Lobster Method inside your AI (Claude, ChatGPT or any MCP client): find the people who used to sell to your buyer, pay them for advice, and send your first cold email through Nitrosend."}</p>
${error ? `<div class="card warn">${esc(error)}</div>` : ''}
<form method="post" action="${esc(action)}">${h}
<label for="email">Your email</label><input id="email" name="email" type="email" required value="${esc(values.email)}" autocomplete="email">
<label for="name">Your name</label><input id="name" name="name" required value="${esc(values.name)}" autocomplete="name">
<label for="company">Your company</label><input id="company" name="company" value="${esc(values.company)}" autocomplete="organization">
<label for="ns_key">Nitrosend API key</label><input id="ns_key" name="ns_key" required placeholder="nskey_live_..." autocomplete="off">
<small>No Nitrosend account? <a href="https://app.nitrosend.com/join?redirect_to=%2Fmy%2Foutreach%3Fenable%3D1" target="_blank" rel="noopener">Create one free</a>, then <a href="https://app.nitrosend.com/my/settings/api-keys/new" target="_blank" rel="noopener">create an API key</a>. Use the same email here. Your key is stored encrypted and only used to queue emails you ask for.</small>
<br><button type="submit">Continue</button>
</form>
<p><small>Jeff approves each person before the tools switch on. You get US$1 of free search credit and 100 cold sends.</small></p>`;
}

// Creates or updates the user for this Nitrosend account. Returns { user } or { error }.
export async function upsertUser({ email, name, company, ns_key }) {
  email = String(email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(email)) return { error: 'Please enter a valid email.' };
  const key = String(ns_key || '').trim();
  if (!/^nskey_/.test(key)) return { error: 'That does not look like a Nitrosend API key (it starts with nskey_).' };
  const who = await nsWhoAmI(key);
  if (!who.ok) return { error: `Nitrosend did not accept that key: ${who.message}` };
  const enc = encrypt(key);
  const existing = (await sql`SELECT * FROM lobster_users WHERE ns_account_id = ${who.accountId}`)[0];
  let user, isNew = false;
  if (existing) {
    user = (await sql`UPDATE lobster_users SET email = ${email}, name = ${name || existing.name}, company = ${company || existing.company}, ns_key_enc = ${enc}, ns_account_name = ${who.accountName}
      WHERE id = ${existing.id} RETURNING *`)[0];
  } else {
    isNew = true;
    user = (await sql`INSERT INTO lobster_users (email, name, company, ns_key_enc, ns_account_id, ns_account_name)
      VALUES (${email}, ${name || null}, ${company || null}, ${enc}, ${who.accountId}, ${who.accountName}) RETURNING *`)[0];
  }
  await logEvent(user.id, isNew ? 'signup' : 'signin', { email, ns_account_id: who.accountId });
  if (isNew) await notifyJeff(user);
  return { user, isNew };
}

export async function newPersonalKey(userId) {
  const k = 'lk_' + randomToken(24);
  await sql`UPDATE lobster_users SET personal_key_hash = ${sha256(k)} WHERE id = ${userId}`;
  return k;
}

async function notifyJeff(user) {
  const key = process.env.ADMIN_NOTIFY_KEY || process.env.NS_NOTIFY_KEY, to = process.env.ADMIN_NOTIFY_TO;
  if (!key || !to || !process.env.ADMIN_TOKEN) return;
  try {
    await nsSendEmail(key, {
      to, subject: `Lobster MCP signup: ${user.email}`, idempotencyKey: `lobster-signup-${user.id}`, fromName: 'Lobster MCP',
      text: `${user.name || ''} <${user.email}> (${user.company || 'no company'}) signed up. Nitrosend account ${user.ns_account_name} id ${user.ns_account_id}.\n\nApprove: ${BASE()}/admin?token=${process.env.ADMIN_TOKEN}\n\nApprove all pending: ${BASE()}/admin?token=${process.env.ADMIN_TOKEN}&do=approve_all`,
    });
  } catch (e) { console.error('notifyJeff', e.message); }
}
