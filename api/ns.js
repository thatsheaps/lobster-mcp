import { sql, logEvent } from '../lib/db.js';
import { page, esc } from '../lib/http.js';
import { verifyAccountLinkToken } from '../lib/auth.js';
import { authorizeUrl, exchangeCode, nsAuth } from '../lib/nsoauth.js';
import { nsCall } from '../lib/nitrosend.js';

// /ns/start?t=... (signed link from the activation email) -> Nitrosend authorize; /ns/callback -> store tokens.
export default async function handler(req, res) {
  const step = req.query.step;
  if (step === 'start') {
    const uid = verifyAccountLinkToken(req.query.t);
    if (!uid) return page(res, 'Lobster MCP', '<h1>Link expired</h1><p>Ask Jeff for a new activation link, or sign up again at <a href="/signup">lobster-mcp.vercel.app/signup</a>.</p>', 400);
    const u = (await sql`SELECT * FROM lobster_users WHERE id = ${uid}`)[0];
    if (!u) return page(res, 'Lobster MCP', '<h1>Not found</h1>', 404);
    res.setHeader('Location', await authorizeUrl(u));
    return res.status(302).end();
  }
  if (step === 'callback') {
    if (req.query.error) return page(res, 'Lobster MCP', `<h1>Not connected</h1><p>Nitrosend said: ${esc(req.query.error_description || req.query.error)}. Open the link in your activation email to try again.</p>`, 400);
    const r = await exchangeCode(String(req.query.code || ''), String(req.query.state || ''));
    if (r.error) return page(res, 'Lobster MCP', `<h1>Not connected</h1><p>${esc(r.error)}</p>`, 400);
    let u = (await sql`SELECT * FROM lobster_users WHERE id = ${r.userId}`)[0];
    const s = await nsCall(await nsAuth(u), 'nitro_get_status', {});
    const acct = (s.result || s).account;
    if (acct?.id) {
      await sql`UPDATE lobster_users SET ns_account_id = NULL WHERE ns_account_id = ${acct.id} AND id <> ${u.id}`;
      await sql`UPDATE lobster_users SET ns_account_id = ${acct.id}, ns_account_name = ${acct.name || null} WHERE id = ${u.id}`;
    }
    await logEvent(u.id, 'ns_account_linked', { account: acct?.id || null });
    return page(res, 'Nitrosend connected', `<h1>Nitrosend connected</h1><p>Your Nitrosend account${acct?.name ? ` (${esc(acct.name)})` : ''} is linked to Lobster MCP. Go back to your AI and ask: "Find Fishers for my product".</p>`);
  }
  return res.status(404).end();
}
