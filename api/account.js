import { sql, logEvent } from '../lib/db.js';
import { body, page, esc } from '../lib/http.js';
import { encrypt } from '../lib/crypto.js';
import { verifyAccountLinkToken } from '../lib/auth.js';
import { nsWhoAmI } from '../lib/nitrosend.js';

async function apifyOk(token) {
  const r = await fetch('https://api.apify.com/v2/users/me', { headers: { Authorization: `Bearer ${token}` } });
  return r.ok;
}

function view(u, t, msg) {
  return `<h1>Your Lobster MCP settings</h1>
<p>${esc(u.email)} · access: <b>${esc(u.status)}</b></p>
${msg ? `<div class="card ${msg.ok ? 'ok' : 'warn'}">${esc(msg.text)}</div>` : ''}
<div class="card"><b>Search credit</b><br>${u.apify_token_enc ? 'Using your own Apify token (not metered).' : `US$${Number(u.apify_spend_usd).toFixed(2)} of US$${Number(u.apify_cap_usd).toFixed(2)} free credit used.`}
<form method="post"><input type="hidden" name="t" value="${esc(t)}"><input type="hidden" name="do" value="apify">
<label for="apify">Your Apify API token</label><input id="apify" name="apify_token" placeholder="apify_api_..." autocomplete="off" required>
<small><a href="https://console.apify.com/sign-up" target="_blank" rel="noopener">Apify sign-up</a> (US$5 free each month), then Settings &gt; API &amp; Integrations.</small><br><button>Save Apify token</button></form>
${u.apify_token_enc ? `<form method="post"><input type="hidden" name="t" value="${esc(t)}"><input type="hidden" name="do" value="apify_remove"><button class="secondary">Remove my Apify token</button></form>` : ''}</div>
<div class="card"><b>Nitrosend</b><br>Connected account: ${esc(u.ns_account_name || '-')} (id ${esc(u.ns_account_id || '-')}). Cold sends: ${u.cold_sends_count} of ${u.unlimited ? 'unlimited' : u.send_cap}.
<form method="post"><input type="hidden" name="t" value="${esc(t)}"><input type="hidden" name="do" value="ns">
<label for="ns">New Nitrosend API key (same Nitrosend account)</label><input id="ns" name="ns_key" placeholder="nskey_live_..." autocomplete="off" required><button>Replace key</button></form></div>`;
}

export default async function handler(req, res) {
  const p = req.method === 'POST' ? body(req) : req.query;
  const uid = verifyAccountLinkToken(p.t);
  if (!uid) return page(res, 'Lobster MCP', '<h1>Link expired</h1><p>Ask your AI for a fresh link: "Lobster MCP, give me my settings link" (the my_usage tool).</p>', 401);
  let u = (await sql`SELECT * FROM lobster_users WHERE id = ${uid}`)[0];
  if (!u) return page(res, 'Lobster MCP', '<h1>Not found</h1>', 404);
  let msg = null;
  if (req.method === 'POST') {
    if (p.do === 'apify') {
      const tok = String(p.apify_token || '').trim();
      if (await apifyOk(tok)) {
        await sql`UPDATE lobster_users SET apify_token_enc = ${encrypt(tok)} WHERE id = ${uid}`;
        await logEvent(uid, 'apify_token_set', {});
        msg = { ok: true, text: 'Saved. Your searches now run on your own Apify account.' };
      } else msg = { ok: false, text: 'Apify did not accept that token.' };
    } else if (p.do === 'apify_remove') {
      await sql`UPDATE lobster_users SET apify_token_enc = NULL WHERE id = ${uid}`;
      msg = { ok: true, text: 'Removed your Apify token.' };
    } else if (p.do === 'ns') {
      const key = String(p.ns_key || '').trim();
      const who = await nsWhoAmI(key);
      if (!who.ok) msg = { ok: false, text: `Nitrosend did not accept that key: ${who.message}` };
      else if (Number(who.accountId) !== Number(u.ns_account_id)) msg = { ok: false, text: `That key belongs to a different Nitrosend account (id ${who.accountId}). Use a key from account ${u.ns_account_id}, or sign up again with the new account.` };
      else { await sql`UPDATE lobster_users SET ns_key_enc = ${encrypt(key)} WHERE id = ${uid}`; msg = { ok: true, text: 'Nitrosend key replaced.' }; }
    }
    u = (await sql`SELECT * FROM lobster_users WHERE id = ${uid}`)[0];
  }
  return page(res, 'Lobster MCP settings', view(u, p.t, msg));
}
