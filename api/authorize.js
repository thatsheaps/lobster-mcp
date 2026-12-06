import { sql } from '../lib/db.js';
import { body, page } from '../lib/http.js';
import { sha256, randomToken } from '../lib/crypto.js';
import { signupForm, upsertUser } from '../lib/signup.js';

const KEYS = ['client_id', 'redirect_uri', 'response_type', 'state', 'code_challenge', 'code_challenge_method', 'scope', 'resource'];

export default async function handler(req, res) {
  const p = req.method === 'POST' ? body(req) : req.query;
  const oauth = Object.fromEntries(KEYS.filter((k) => p[k] != null).map((k) => [k, String(p[k])]));
  const client = oauth.client_id ? (await sql`SELECT * FROM lobster_oauth_clients WHERE client_id = ${oauth.client_id}`)[0] : null;
  if (!client) return page(res, 'Lobster MCP', '<h1>Unknown app</h1><p>This sign-in link is not from a registered app. Add Lobster MCP again from Claude.</p>', 400);
  if (!client.redirect_uris.includes(oauth.redirect_uri)) return page(res, 'Lobster MCP', '<h1>Bad redirect</h1><p>The redirect address does not match this app.</p>', 400);
  if (oauth.response_type !== 'code') return page(res, 'Lobster MCP', '<h1>Unsupported request</h1>', 400);
  if (oauth.code_challenge && oauth.code_challenge_method && oauth.code_challenge_method !== 'S256') return page(res, 'Lobster MCP', '<h1>PKCE S256 required</h1>', 400);

  if (req.method !== 'POST') return page(res, 'Connect Lobster MCP', signupForm({ action: '/authorize', hidden: oauth }));

  const r = await upsertUser(p);
  if (r.error) return page(res, 'Connect Lobster MCP', signupForm({ action: '/authorize', hidden: oauth, error: r.error, values: p }), 400);
  const code = randomToken();
  await sql`INSERT INTO lobster_oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, expires_at)
    VALUES (${sha256(code)}, ${client.client_id}, ${r.user.id}, ${oauth.redirect_uri}, ${oauth.code_challenge || null}, now() + interval '10 minutes')`;
  const u = new URL(oauth.redirect_uri);
  u.searchParams.set('code', code);
  if (oauth.state) u.searchParams.set('state', oauth.state);
  res.setHeader('Location', u.toString());
  return res.status(302).end();
}
