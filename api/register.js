import { sql } from '../lib/db.js';
import { body, randomToken } from '../lib/register-helpers.js';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).end();
  const b = body(req);
  const uris = Array.isArray(b.redirect_uris) ? b.redirect_uris.filter((u) => /^https:\/\/|^http:\/\/(localhost|127\.0\.0\.1)/.test(u)) : [];
  if (!uris.length) return res.status(400).json({ error: 'invalid_redirect_uri', error_description: 'redirect_uris required (https)' });
  const clientId = 'lc_' + randomToken(18);
  await sql`INSERT INTO lobster_oauth_clients (client_id, client_name, redirect_uris) VALUES (${clientId}, ${String(b.client_name || '').slice(0, 200)}, ${JSON.stringify(uris)})`;
  return res.status(201).json({ client_id: clientId, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: b.client_name, redirect_uris: uris, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' });
}
