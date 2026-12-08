import { sql, logEvent } from '../lib/db.js';
import { body } from '../lib/http.js';
import { safeEqual, decrypt } from '../lib/crypto.js';
import { nsCall } from '../lib/nitrosend.js';
import { nsAuth } from '../lib/nsoauth.js';

// JSON admin API for the live sign-up console, which runs as a bookmarklet on https://api.nitrosend.com/adm.
const ORIGINS = ['https://api.nitrosend.com'];

export default async function handler(req, res) {
  const origin = req.headers.origin;
  if (ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Lobster-Admin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Max-Age', '600');
  }
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (!process.env.ADMIN_TOKEN || !safeEqual(req.headers['x-lobster-admin'], process.env.ADMIN_TOKEN)) return res.status(403).json({ error: 'forbidden' });

  if (req.method === 'GET') {
    const rows = await sql`SELECT id, email, name, company, status, ns_account_id, ns_account_name, created_at, approved_at, outreach_whitelisted_at
      FROM lobster_users WHERE status IN ('pending', 'approved') ORDER BY created_at DESC`;
    return res.status(200).json({ now: new Date().toISOString(), users: rows.map((u) => ({ ...u, outreach_whitelisted: !!u.outreach_whitelisted_at })) });
  }
  if (req.method !== 'POST') return res.status(405).end();
  const b = body(req);
  const id = Number(b.id);
  if (!id) return res.status(400).json({ error: 'id required' });
  let row;
  if (b.action === 'approve') {
    row = (await sql`UPDATE lobster_users SET status = 'approved', approved_at = COALESCE(approved_at, now()) WHERE id = ${id} RETURNING id, status`)[0];
  } else if (b.action === 'whitelisted') {
    row = (await sql`UPDATE lobster_users SET outreach_whitelisted_at = now() WHERE id = ${id} RETURNING id, outreach_whitelisted_at`)[0];
  } else if (b.action === 'outreach_status') {
    // Reads the person's own Outreach state with their Nitrosend key (approved / needs add-on / enabled).
    const u = (await sql`SELECT * FROM lobster_users WHERE id = ${id}`)[0];
    const auth = u ? await nsAuth(u) : null;
    if (!auth) return res.status(200).json({ id, state: 'Nitrosend not connected yet' });
    const s = await nsCall(auth, 'nitro_manage_outreach', { action: 'sending_status' });
    const r = s.result || s;
    return res.status(200).json({ id, state: r.access?.state || r.outreach?.state || r.error_code || null, sending_enabled: r.sending_enabled ?? null, mailboxes: (r.mailboxes || []).length, remedy: r.access?.remedy || r.how_to_fix || null });
  } else return res.status(400).json({ error: 'unknown action' });
  if (!row) return res.status(404).json({ error: 'not found' });
  await logEvent(id, 'console_' + b.action, {});
  return res.status(200).json({ ok: true, ...row });
}
