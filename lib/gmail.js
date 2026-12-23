// Gmail sending for Lobster invites: the user's own mailbox (or, for Jeff's campaign, the campaign mailbox),
// sent through the Gmail API so the sent email has a real Gmail link, with an open pixel and reply/bounce polling.
import { sql } from './db.js';
import { decrypt } from './crypto.js';

// Jeff's own Lobster accounts (verified email only). These may use the Nitrosend campaign mailbox and pool.
export const isJeff = (u) => /^jeff(\.deutsch)?(\+[a-z0-9._-]+)?@(thatsheaps|nitrosend)\.com$/i.test(String(u?.email || '')) && !!u?.email_verified_at;
export const CAMPAIGN = 'nitrosend';

export async function mailboxFor(u) {
  const own = (await sql`SELECT * FROM lobster_mailboxes WHERE user_id = ${u.id} ORDER BY id DESC LIMIT 1`)[0];
  if (own) return own;
  if (isJeff(u)) return (await sql`SELECT * FROM lobster_mailboxes WHERE user_id IS NULL AND campaign = ${CAMPAIGN} ORDER BY id DESC LIMIT 1`)[0] || null;
  return null;
}

export async function gmailStatus(u) {
  const m = await mailboxFor(u);
  return m ? { connected: true, email: m.email } : { connected: false, email: null };
}

// Self-serve Gmail connect for other users needs a Google OAuth client with Google-verified Gmail scopes.
// Not built yet (15 Dec 2026): returns null so the card can say "coming soon".
export function gmailConnectUrl() { return null; }

const tokenCache = new Map();
async function accessToken(m) {
  const c = tokenCache.get(m.id);
  if (c && c.exp > Date.now() + 60000) return c.token;
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: decrypt(m.client_id_enc), client_secret: decrypt(m.client_secret_enc), refresh_token: decrypt(m.refresh_enc), grant_type: 'refresh_token' }),
    signal: AbortSignal.timeout(15000),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error(`Gmail token refresh failed: ${j.error || r.status}`);
  tokenCache.set(m.id, { token: j.access_token, exp: Date.now() + (j.expires_in || 3000) * 1000 });
  return j.access_token;
}

export async function gapi(m, path, { method = 'GET', body } = {}) {
  const t = await accessToken(m);
  const r = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, {
    method,
    headers: { Authorization: `Bearer ${t}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Gmail ${path.split('?')[0]} ${r.status}: ${j.error?.message || ''}`);
  return j;
}

const b64url = (s) => Buffer.from(s, 'utf8').toString('base64url');
const encWord = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);

// Sends one plain email with an HTML twin (for the open pixel). Returns { id, threadId }.
export async function gmailSend(m, { to, subject, text, html, threadId, inReplyTo, headers = {} }) {
  const boundary = 'lob' + Math.random().toString(36).slice(2);
  const from = m.from_name ? `${encWord(m.from_name)} <${m.email}>` : m.email;
  const head = [`From: ${from}`, `To: ${to}`, `Subject: ${encWord(subject)}`, 'MIME-Version: 1.0', ...(inReplyTo ? [`In-Reply-To: ${inReplyTo}`, `References: ${inReplyTo}`] : []),
    ...Object.entries(headers).map(([k, v]) => `${k}: ${String(v).replace(/[\r\n]+/g, ' ')}`)];
  // Plain text only when open tracking is off (how Mailshake sends without tracking).
  const raw = !html ? [...head, 'Content-Type: text/plain; charset="UTF-8"', 'Content-Transfer-Encoding: base64', '', Buffer.from(text, 'utf8').toString('base64'), ''].join('\r\n') : [
    ...head,
    `Content-Type: multipart/alternative; boundary="${boundary}"`, '',
    `--${boundary}`, 'Content-Type: text/plain; charset="UTF-8"', 'Content-Transfer-Encoding: base64', '', Buffer.from(text, 'utf8').toString('base64'),
    `--${boundary}`, 'Content-Type: text/html; charset="UTF-8"', 'Content-Transfer-Encoding: base64', '', Buffer.from(html, 'utf8').toString('base64'),
    `--${boundary}--`, '',
  ].join('\r\n');
  return gapi(m, 'messages/send', { method: 'POST', body: { raw: b64url(raw), ...(threadId ? { threadId } : {}) } });
}

// Jeff 17 Dec: /mail/u/<email>/#all/<threadId> gave Gmail 'Temporary Error (404)'. authuser= picks (or asks for) the right
// Google account, and an rfc822msgid search finds the exact email whatever Gmail's internal thread id format is.
export const gmailMessageUrl = (email, rfcMessageId, threadId) => {
  const base = `https://mail.google.com/mail/?authuser=${encodeURIComponent(email || '')}`;
  const id = String(rfcMessageId || '').replace(/^<|>$/g, '');
  return id ? `${base}#search/${encodeURIComponent(`rfc822msgid:${id}`)}` : `${base}#all/${threadId}`;
};
export const gmailThreadUrl = (m, threadId, rfcMessageId) => gmailMessageUrl(m.email, rfcMessageId, threadId);

// The sender's standard Gmail signature (users.settings.sendAs), as { text, html }, or null when they have none.
export async function gmailSignature(m) {
  if (!m) return null;
  // Jeff 17 Dec: a stored signature (lobster_mailboxes.signature_html) wins when Gmail settings have none
  // (the Gmail grant cannot read or set sendAs signatures for every mailbox).
  const stored = String(m.signature_html || '').trim();
  try {
    const s = await gapi(m, 'settings/sendAs');
    const a = (s.sendAs || []).find((x) => x.sendAsEmail?.toLowerCase() === m.email.toLowerCase()) || (s.sendAs || []).find((x) => x.isDefault);
    const html = String(a?.signature || '').trim() || stored;
    if (!html) return null;
    const text = html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(div|p|tr)>/gi, '\n').replace(/<a [^>]*href="([^"]+)"[^>]*>([^<]*)<\/a>/gi, (_, h, t) => (t && t !== h ? `${t} (${h})` : h))
      .replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"')
      .split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
    return { text, html };
  } catch { return stored ? { text: '', html: stored } : null; }
}
