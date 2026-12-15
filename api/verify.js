import crypto from 'node:crypto';
import { page, esc } from '../lib/http.js';
import { confirmEmail } from '../lib/emailverify.js';
import { sql } from '../lib/db.js';

// Confirm link from the code email: /verify?t=<uid>.<code>.<sig>
export default async function handler(req, res) {
  const [uid, code, sig] = String(req.query.t || '').split('.');
  const good = uid && code ? crypto.createHmac('sha256', process.env.ENC_KEY).update(`${uid}.${code}`).digest('base64url') : '';
  if (!sig || good.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(good), Buffer.from(sig))) return page(res, 'Lobster MCP', '<h1>Link not valid</h1><p>Use the code from the email in your chat instead.</p>', 400);
  const r = await confirmEmail(Number(uid), code);
  if (!r.ok) return page(res, 'Lobster MCP', `<h1>Not confirmed</h1><p>${esc(r.why)} Use the code in your chat instead.</p>`, 400);
  // Back to the chat app this account connected from (Claude, ChatGPT...). The card in the chat carries on by itself.
  const t = (await sql`SELECT c.redirect_uris FROM lobster_tokens k JOIN lobster_oauth_clients c ON c.client_id = k.client_id WHERE k.user_id = ${r.user.id} ORDER BY k.created_at DESC LIMIT 1`)[0];
  const ru = String((t && t.redirect_uris && t.redirect_uris[0]) || '');
  const app = /chatgpt|openai/.test(ru) ? ['ChatGPT', 'https://chatgpt.com/'] : /claude/.test(ru) ? ['Claude', 'https://claude.ai/recents'] : null;
  return page(res, 'Lobster MCP', `<h1>Email confirmed</h1><p>Close this tab and go back to your chat. It carries on by itself.</p>${app ? `<p><a class="btn" href="${app[1]}">Back to ${app[0]}</a></p>` : ''}<script>setTimeout(()=>{try{window.close()}catch(e){}},1500)</script>`);
}
