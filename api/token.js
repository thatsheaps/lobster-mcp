import { sql } from '../lib/db.js';
import { body } from '../lib/http.js';
import { sha256, pkceOk } from '../lib/crypto.js';
import { issueTokens } from '../lib/auth.js';

const bad = (res, e, d) => res.status(400).json({ error: e, error_description: d });

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).end();
  const b = body(req);
  if (b.grant_type === 'authorization_code') {
    const row = (await sql`UPDATE lobster_oauth_codes SET used = true WHERE code_hash = ${sha256(b.code || '')} AND used = false AND expires_at > now() RETURNING *`)[0];
    if (!row) return bad(res, 'invalid_grant', 'Code is invalid or expired');
    if (b.client_id && b.client_id !== row.client_id) return bad(res, 'invalid_grant', 'client mismatch');
    if (b.redirect_uri && b.redirect_uri !== row.redirect_uri) return bad(res, 'invalid_grant', 'redirect mismatch');
    if (!pkceOk(b.code_verifier, row.code_challenge)) return bad(res, 'invalid_grant', 'PKCE check failed');
    return res.status(200).json(await issueTokens(row.user_id, row.client_id));
  }
  if (b.grant_type === 'refresh_token') {
    const row = (await sql`DELETE FROM lobster_tokens WHERE token_hash = ${sha256(b.refresh_token || '')} AND kind = 'refresh' AND expires_at > now() RETURNING *`)[0];
    if (!row) return bad(res, 'invalid_grant', 'Refresh token is invalid or expired');
    return res.status(200).json(await issueTokens(row.user_id, row.client_id));
  }
  return bad(res, 'unsupported_grant_type', 'Use authorization_code or refresh_token');
}
