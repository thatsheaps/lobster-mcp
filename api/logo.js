import { sql } from '../lib/db.js';

export default async function handler(req, res) {
  const id = Number(String(req.query.id || '').replace(/\.png$/, ''));
  if (!id) return res.status(404).end();
  const u = (await sql`SELECT logo_b64 FROM lobster_users WHERE id = ${id}`)[0];
  if (!u?.logo_b64) return res.status(404).end();
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  return res.status(200).send(Buffer.from(u.logo_b64, 'base64'));
}
