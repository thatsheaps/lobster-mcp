import { sql, logEvent } from '../lib/db.js';
import { page, esc } from '../lib/http.js';
import { verifyAccountLinkToken } from '../lib/auth.js';
import { authorizeUrl, exchangeCode, nsAuth } from '../lib/nsoauth.js';
import { nsCall } from '../lib/nitrosend.js';

// /ns/start?t=... (signed link from the activation email) -> Nitrosend authorize; /ns/callback -> store tokens.
export default async function handler(req, res) {
  const step = req.query.step;
  // /ns/start shows a holding page (kept open in this tab) whose button opens Nitrosend in a new tab.
  // New users sign up and verify their email in Nitrosend, which drops the OAuth flow; they come back
  // to this tab and press the button again to sign in. The link token is also kept in a cookie.
  if (step === 'start' || step === 'go') {
    const cookieT = (String(req.headers.cookie || '').match(/(?:^|;\s*)lobster_ns_t=([^;]+)/) || [])[1];
    const t = req.query.t || (cookieT ? decodeURIComponent(cookieT) : '');
    const uid = verifyAccountLinkToken(t);
    if (!uid) return page(res, 'Lobster MCP', '<h1>Link expired</h1><p>Ask your AI for a new link: "connect Nitrosend". Or open the newest "Connect Nitrosend to Lobster MCP" email.</p>', 400);
    const u = (await sql`SELECT * FROM lobster_users WHERE id = ${uid}`)[0];
    if (!u) return page(res, 'Lobster MCP', '<h1>Not found</h1>', 404);
    res.setHeader('Set-Cookie', `lobster_ns_t=${encodeURIComponent(t)}; Path=/ns; Max-Age=172800; HttpOnly; Secure; SameSite=Lax`);
    if (step === 'go') {
      await logEvent(u.id, 'ns_connect_click', {});
      res.setHeader('Location', await authorizeUrl(u));
      return res.status(302).end();
    }
    if (u.ns_oauth_access_enc) return page(res, 'Nitrosend connected', `<h1>Nitrosend is connected</h1><p>${esc(u.email)} is already linked. Go back to your AI and carry on.</p>`);
    const go = `/ns/go?t=${encodeURIComponent(t)}`;
    return page(res, 'Connect Nitrosend', `<h1>Connect your free Nitrosend account</h1>
<p>So your Fisher emails send from your own address.</p>
<p><a class="btn" href="${esc(go)}" target="_blank" rel="noopener">Connect Nitrosend</a></p>
<div class="card"><b>New to Nitrosend?</b> Choose Sign up on the Nitrosend page, then verify your email. Verifying opens Nitrosend on its own, so come back to <b>this tab</b> and press <b>Connect Nitrosend</b> again, then Sign in.</div>
<p><small>Keep this tab open until it says connected.</small></p>`);
  }
  if (step === 'callback') {
    if (req.query.error) return page(res, 'Lobster MCP', `<h1>Not connected</h1><p>Nitrosend said: ${esc(req.query.error_description || req.query.error)}. <a href=\"/ns/start\">Try again</a>.</p>`, 400);
    const r = await exchangeCode(String(req.query.code || ''), String(req.query.state || ''));
    if (r.error) return page(res, 'Lobster MCP', `<h1>Not connected</h1><p>${esc(r.error)} <a href="/ns/start">Try again</a>.</p>`, 400);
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
