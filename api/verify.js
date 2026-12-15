import crypto from 'node:crypto';
import { page, esc } from '../lib/http.js';
import { confirmEmail } from '../lib/emailverify.js';

// Confirm link from the code email: /verify?t=<uid>.<code>.<sig>
export default async function handler(req, res) {
  const [uid, code, sig] = String(req.query.t || '').split('.');
  const good = uid && code ? crypto.createHmac('sha256', process.env.ENC_KEY).update(`${uid}.${code}`).digest('base64url') : '';
  if (!sig || good.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(good), Buffer.from(sig))) return page(res, 'Lobster MCP', '<h1>Link not valid</h1><p>Use the code from the email in your chat instead.</p>', 400);
  const r = await confirmEmail(Number(uid), code);
  if (!r.ok) return page(res, 'Lobster MCP', `<h1>Not confirmed</h1><p>${esc(r.why)} Use the code in your chat instead.</p>`, 400);
  return page(res, 'Lobster MCP', '<h1>Email confirmed</h1><p>Go back to your chat and tap <b>I tapped the link</b>.</p>');
}
