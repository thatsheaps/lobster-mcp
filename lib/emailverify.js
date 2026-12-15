// In-chat email sign-up (Jeff, 15 Dec 2026): connecting needs no form; the first card asks for an
// email, we send a 6-digit code plus a confirm link from Nitrosend (Jeff's account, jeff@thatsheaps.com),
// and the user continues once it is confirmed. A confirmed email that already has an account takes it over.
import crypto from 'node:crypto';
import { sql, logEvent } from './db.js';
import { sha256 } from './crypto.js';
import { nsSendEmail } from './nitrosend.js';
import { BASE } from './http.js';

export const PENDING = 'pending@lobster-mcp.invalid';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const CODE_MIN = 30;

export const needsEmail = (u) => !u.email_verified_at && (!u.email || u.email === PENDING);

const sign = (msg) => crypto.createHmac('sha256', process.env.ENC_KEY).update(msg).digest('base64url');
export const confirmLink = (uid, code) => { const m = `${uid}.${code}`; return `${BASE()}/verify?t=${m}.${sign(m)}`; };

export const EMAIL_WHY = 'Lobster saves your progress to this email. Call bookings and gift card receipts go there too. The 6-digit code expires in 30 minutes and proves the email is yours.';

export function emailScreen(u, extra = {}) {
  const why = extra.explain ? `${EMAIL_WHY} [More: The Lobster Method](https://thatsheaps.com/lobster/)` : '';
  const explain = why ? `${why}\n\n` : '';
  const EXPLAIN = { label: u.email_pending ? 'Why?' : 'Why my email?', kind: 'explain', send: 'Explain this step and show proof it works' };
  const toggle = why ? {} : { why: `${EMAIL_WHY} [More: The Lobster Method](https://thatsheaps.com/lobster/)` };
  const lead = extra.problem ? `${extra.problem} ` : '';
  if (!u.email_pending) {
    const q = `${lead}Lobster gets you sales calls with the people who buy your product. What is your email address?`;
    return { say: `${explain}${q}`, step: 'email', ui: { say: q, ...(why ? { explain: why } : toggle), input: { placeholder: 'you@company.com', button: 'Send code', field: 'email' }, buttons: [EXPLAIN], next: 'Next: Lobster emails you a 6-digit code.' } };
  }
  const q = `${lead}Lobster sent a 6-digit code to ${u.email_pending}. Type it here, or tap the link in that email.`;
  return {
    say: `${explain}${q}`,
    step: 'verify',
    ui: { say: q, ...(why ? { explain: why } : toggle), next: 'Next: one question about who you sell to.', input: { placeholder: '6-digit code', button: 'Confirm', field: 'code' }, buttons: [{ label: 'Find code in my inbox', send: `Use my email connector (Gmail or Outlook) to find the newest "Your Lobster MCP code" email sent TO ${u.email_pending} (Gmail search: to:${u.email_pending} subject:"Lobster MCP code" newer_than:1h). Enter that code for me. If my connector cannot see the inbox of ${u.email_pending}, say so in one line and do not use a code sent to any other address.`, primary: true }, { label: 'I tapped the link', send: 'I confirmed my email', args: { confirmed_link: true } }, { label: 'Resend', send: 'Resend the code', args: { resend: true } }, { label: 'Change email', send: 'Change my email', args: { change_email: true } }, EXPLAIN] },
  };
}

export async function sendCode(u, email) {
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  await sql`UPDATE lobster_users SET email_pending = ${email}, email_code_hash = ${sha256(`${u.id}.${code}`)}, email_code_expires = now() + make_interval(mins => ${CODE_MIN}) WHERE id = ${u.id}`;
  const text = `Your Lobster MCP code is ${code}\n\nOr confirm here: ${confirmLink(u.id, code)}\n\nIt expires in 30 minutes. If you didn't ask for this, ignore this email.\n\nJeff`;
  const r = await nsSendEmail(process.env.ADMIN_NOTIFY_KEY, { to: email, subject: `Your Lobster MCP code: ${code}`, text, idempotencyKey: `lobster-code-${u.id}-${Date.now()}`, fromName: 'Jeff Deutsch' });
  await logEvent(u.id, 'email_code_sent', { to: email, status: r.status, ok: r.ok });
  return r.ok;
}

// Marks the email confirmed. If a confirmed account already uses that email, this connection's
// tokens move to it (same person, new connection) and that account is returned.
export async function confirmEmail(uid, code) {
  const u = (await sql`SELECT * FROM lobster_users WHERE id = ${uid}`)[0];
  if (!u || !u.email_pending || !u.email_code_hash) return { ok: false, why: 'No code waiting. Send a new one.' };
  if (new Date(u.email_code_expires) < new Date()) return { ok: false, why: 'That code expired. Tap Resend.' };
  const a = Buffer.from(sha256(`${uid}.${String(code).replace(/\D/g, '')}`)), b = Buffer.from(u.email_code_hash);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false, why: 'That code is wrong.' };
  const email = u.email_pending;
  const other = (await sql`SELECT * FROM lobster_users WHERE lower(email) = ${email.toLowerCase()} AND email_verified_at IS NOT NULL AND id <> ${uid} ORDER BY id LIMIT 1`)[0];
  if (other) {
    await sql`UPDATE lobster_tokens SET user_id = ${other.id} WHERE user_id = ${uid}`;
    await sql`UPDATE lobster_users SET email_pending = NULL, email_code_hash = NULL, status = 'merged', merged_into = ${other.id} WHERE id = ${uid}`;
    await logEvent(other.id, 'email_merged', { from_user: uid });
    return { ok: true, user: other, merged: true };
  }
  const row = (await sql`UPDATE lobster_users SET email = ${email}, email_verified_at = now(), email_pending = NULL, email_code_hash = NULL WHERE id = ${uid} RETURNING *`)[0];
  await logEvent(uid, 'email_verified', { email });
  return { ok: true, user: row };
}

// Handles the email and verify steps. Returns null once the email is confirmed (intake carries on).
export async function emailStep(u, a = {}) {
  if (!needsEmail(u)) return null;
  const extra = { explain: a.explain === true };
  if (a.change_email) { await sql`UPDATE lobster_users SET email_pending = NULL, email_code_hash = NULL WHERE id = ${u.id}`; u.email_pending = null; return emailScreen(u, extra); }
  if (a.email) {
    const e = String(a.email).trim().toLowerCase();
    if (!EMAIL.test(e)) return emailScreen({ ...u, email_pending: null }, { ...extra, problem: "That doesn't look like an email." });
    const recent = await sql`SELECT count(*)::int AS n FROM lobster_events WHERE user_id = ${u.id} AND kind = 'email_code_sent' AND created_at > now() - interval '1 hour'`;
    if (recent[0].n >= 5) return emailScreen(u, { ...extra, problem: 'Too many codes. Try again in an hour.' });
    const sent = await sendCode(u, e);
    u.email_pending = e;
    return emailScreen(u, { ...extra, problem: sent ? '' : 'The email did not send. Tap Resend.' });
  }
  if (a.resend && u.email_pending) { await sendCode(u, u.email_pending); return emailScreen(u, extra); }
  if (a.code) {
    const r = await confirmEmail(u.id, a.code);
    if (!r.ok) return emailScreen(u, { ...extra, problem: r.why });
    Object.assign(u, r.user);
    return null;
  }
  // "I tapped the link": re-read the row.
  const fresh = (await sql`SELECT * FROM lobster_users WHERE id = ${u.id}`)[0];
  if (fresh && fresh.merged_into) {
    const t = (await sql`SELECT * FROM lobster_users WHERE id = ${fresh.merged_into}`)[0];
    if (t) { Object.assign(u, t); return null; }
  }
  if (fresh && !needsEmail(fresh)) { Object.assign(u, fresh); return null; }
  return emailScreen(fresh || u, { ...extra, problem: a.confirmed_link ? 'Not confirmed yet.' : '' });
}
