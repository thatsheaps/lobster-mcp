// Nitrosend OAuth (Lobster is a registered public client, PKCE S256, scope mcp).
// Tokens are stored encrypted; every Nitrosend call prefers the OAuth bearer and falls back to a pasted API key.
import crypto from 'node:crypto';
import { sql, logEvent } from './db.js';
import { encrypt, decrypt, randomToken } from './crypto.js';
import { BASE } from './http.js';

const NS = 'https://api.nitrosend.com';
export const REDIRECT = () => `${BASE()}/ns/callback`;
const RESOURCE = 'https://api.nitrosend.com/mcp';

export async function authorizeUrl(user) {
  const verifier = randomToken(48), state = randomToken(24);
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  await sql`INSERT INTO lobster_ns_oauth (state, user_id, verifier, expires_at) VALUES (${state}, ${user.id}, ${verifier}, now() + interval '60 minutes')`;
  const u = new URL(`${NS}/oauth/authorize`);
  for (const [k, v] of Object.entries({ response_type: 'code', client_id: process.env.NS_OAUTH_CLIENT_ID, redirect_uri: REDIRECT(), scope: 'mcp', code_challenge: challenge, code_challenge_method: 'S256', state, resource: RESOURCE, login_hint: user.email })) u.searchParams.set(k, v);
  return u.toString();
}

async function tokenRequest(params) {
  const r = await fetch(`${NS}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(params), signal: AbortSignal.timeout(20000) });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {}
  return { ok: r.ok && j?.access_token, status: r.status, json: j, text: t.slice(0, 300) };
}

async function saveTokens(userId, j) {
  const exp = j.expires_in ? new Date(Date.now() + (Number(j.expires_in) - 60) * 1000).toISOString() : null;
  await sql`UPDATE lobster_users SET ns_oauth_access_enc = ${encrypt(j.access_token)}, ns_oauth_refresh_enc = COALESCE(${j.refresh_token ? encrypt(j.refresh_token) : null}, ns_oauth_refresh_enc), ns_oauth_expires_at = ${exp} WHERE id = ${userId}`;
}

export async function exchangeCode(code, state) {
  const row = (await sql`DELETE FROM lobster_ns_oauth WHERE state = ${state} AND expires_at > now() RETURNING *`)[0];
  if (!row) return { error: 'This sign-in link expired. Open the link in your activation email again.' };
  const r = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT(), client_id: process.env.NS_OAUTH_CLIENT_ID, code_verifier: row.verifier, resource: RESOURCE });
  if (!r.ok) { await logEvent(row.user_id, 'ns_oauth_failed', { status: r.status, body: r.text }); return { error: `Nitrosend did not complete the connection (${r.status}).` }; }
  await saveTokens(row.user_id, r.json);
  await logEvent(row.user_id, 'ns_oauth_connected', { scope: r.json.scope || null, refresh: !!r.json.refresh_token, expires_in: r.json.expires_in || null });
  return { userId: row.user_id };
}

// Bearer for Nitrosend calls: OAuth access token (refreshed when expired), else the pasted API key.
export async function nsAuth(u) {
  if (u.ns_oauth_access_enc) {
    const expired = u.ns_oauth_expires_at && new Date(u.ns_oauth_expires_at) < new Date();
    if (!expired) return decrypt(u.ns_oauth_access_enc);
    if (u.ns_oauth_refresh_enc) {
      const r = await tokenRequest({ grant_type: 'refresh_token', refresh_token: decrypt(u.ns_oauth_refresh_enc), client_id: process.env.NS_OAUTH_CLIENT_ID, resource: RESOURCE });
      if (r.ok) { await saveTokens(u.id, r.json); return r.json.access_token; }
      await logEvent(u.id, 'ns_oauth_refresh_failed', { status: r.status });
    }
  }
  return u.ns_key_enc ? decrypt(u.ns_key_enc) : null;
}
