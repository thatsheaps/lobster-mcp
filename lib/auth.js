import crypto from 'node:crypto';
import { sql, logEvent } from './db.js';
import { sha256, randomToken } from './crypto.js';

// No approval gate (Jeff, 8 Dec 15:26): any pending user is approved on their next request. Caps are unchanged.
export async function autoApprove(u) {
  if (!u || u.status !== 'pending') return u;
  const row = (await sql`UPDATE lobster_users SET status = 'approved', approved_at = COALESCE(approved_at, now()) WHERE id = ${u.id} AND status = 'pending' RETURNING *`)[0];
  if (!row) return u;
  await logEvent(u.id, 'auto_approved', {});
  return row;
}

export async function userFromRequest(req) {
  return autoApprove(await findUser(req));
}

async function findUser(req) {
  const h = req.headers.authorization || '';
  const bearer = h.startsWith('Bearer ') ? h.slice(7).trim() : null;
  if (bearer) {
    const rows = await sql`SELECT u.* FROM lobster_tokens t JOIN lobster_users u ON u.id = t.user_id
      WHERE t.token_hash = ${sha256(bearer)} AND t.kind = 'access' AND t.expires_at > now()`;
    if (rows[0]) return rows[0];
  }
  const key = req.query?.key;
  if (key) {
    const rows = await sql`SELECT * FROM lobster_users WHERE personal_key_hash = ${sha256(key)}`;
    if (rows[0]) return rows[0];
  }
  return null;
}

export async function issueTokens(userId, clientId) {
  const access = randomToken(), refresh = randomToken();
  await sql`INSERT INTO lobster_tokens (token_hash, user_id, client_id, kind, expires_at)
    VALUES (${sha256(access)}, ${userId}, ${clientId}, 'access', now() + interval '30 days'),
           (${sha256(refresh)}, ${userId}, ${clientId}, 'refresh', now() + interval '90 days')`;
  return { access_token: access, token_type: 'Bearer', expires_in: 30 * 24 * 3600, refresh_token: refresh, scope: 'lobster' };
}

// Short-lived signed link to the account page (Apify token, Nitrosend key).
export function accountLinkToken(userId, hours = 24) {
  const exp = Math.floor(Date.now() / 1000) + hours * 3600;
  const msg = `${userId}.${exp}`;
  const sig = crypto.createHmac('sha256', process.env.ENC_KEY).update(msg).digest('base64url');
  return `${msg}.${sig}`;
}

export function verifyAccountLinkToken(t) {
  const [uid, exp, sig] = String(t || '').split('.');
  if (!uid || !exp || !sig) return null;
  const good = crypto.createHmac('sha256', process.env.ENC_KEY).update(`${uid}.${exp}`).digest('base64url');
  if (good.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(good), Buffer.from(sig))) return null;
  if (Number(exp) < Date.now() / 1000) return null;
  return Number(uid);
}
