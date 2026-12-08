import { sql, logEvent } from '../lib/db.js';
import { body, page, esc } from '../lib/http.js';
import { safeEqual } from '../lib/crypto.js';

const WHITELISTER = 'https://claude.ai/artifact/HJEGWViKzfGW7DHTpzc4vr';

export default async function handler(req, res) {
  const p = req.method === 'POST' ? body(req) : req.query;
  if (!process.env.ADMIN_TOKEN || !safeEqual(p.token, process.env.ADMIN_TOKEN)) return page(res, 'Lobster MCP admin', '<h1>Not allowed</h1>', 403);
  const tok = esc(p.token);
  if (p.do === 'approve_all') {
    // GET only shows a confirm button, so email link scanners cannot approve anyone. The POST does the work.
    if (req.method !== 'POST') {
      const pending = await sql`SELECT email, name, company FROM lobster_users WHERE status = 'pending' ORDER BY created_at`;
      return page(res, 'Approve all pending', `<h1>Approve ${pending.length} pending ${pending.length === 1 ? 'person' : 'people'}?</h1>
${pending.length ? `<div class="card">${pending.map((u) => `<div>${esc(u.name || '')} &lt;${esc(u.email)}&gt;${u.company ? ` · ${esc(u.company)}` : ''}</div>`).join('')}</div>
<form method="post" action="/admin"><input type="hidden" name="token" value="${tok}"><input type="hidden" name="do" value="approve_all"><button>Approve all ${pending.length}</button></form>` : '<p>Nobody is waiting.</p>'}
<p><a href="/admin?token=${encodeURIComponent(p.token)}">Open the admin page</a></p>`);
    }
    const done = await sql`UPDATE lobster_users SET status = 'approved', approved_at = COALESCE(approved_at, now()) WHERE status = 'pending' RETURNING id, email, name`;
    await logEvent(null, 'admin_approve_all', { ids: done.map((u) => u.id) });
    const emails = done.map((u) => u.email).join(', ');
    return page(res, 'Approved', `<h1>Approved ${done.length} ${done.length === 1 ? 'person' : 'people'}</h1>
${done.length ? `<div class="card">${done.map((u) => `<div>${esc(u.name || '')} &lt;${esc(u.email)}&gt;</div>`).join('')}</div>
<p>Paste these emails into the Outreach whitelister to switch on Nitrosend Outreach for them:</p>
<div class="card"><code id="em">${esc(emails)}</code></div>
<button class="secondary" onclick="navigator.clipboard.writeText(document.getElementById('em').textContent).then(()=>this.textContent='Copied',()=>this.textContent='Select and copy')">Copy emails</button>
<a class="btn secondary" href="https://claude.ai/artifact/HJEGWViKzfGW7DHTpzc4vr" target="_blank" rel="noopener">Open whitelister</a>` : '<p>Nobody was waiting.</p>'}
<p><a href="/admin?token=${encodeURIComponent(p.token)}">Open the admin page</a> to mark them "Outreach on" once the whitelister has run.</p>`);
  }
  if (req.method === 'POST') {
    const id = Number(p.id);
    if (p.do === 'approve') await sql`UPDATE lobster_users SET status = 'approved', approved_at = now() WHERE id = ${id}`;
    if (p.do === 'reject') await sql`UPDATE lobster_users SET status = 'rejected' WHERE id = ${id}`;
    if (p.do === 'pending') await sql`UPDATE lobster_users SET status = 'pending' WHERE id = ${id}`;
    if (p.do === 'unlimited') await sql`UPDATE lobster_users SET unlimited = true WHERE id = ${id}`;
    if (p.do === 'limited') await sql`UPDATE lobster_users SET unlimited = false WHERE id = ${id}`;
    if (p.do === 'caps') await sql`UPDATE lobster_users SET apify_cap_usd = ${Number(p.apify_cap)}, send_cap = ${Number(p.send_cap)} WHERE id = ${id}`;
    if (p.do === 'whitelisted') await sql`UPDATE lobster_users SET outreach_whitelisted_at = now() WHERE status = 'approved' AND outreach_whitelisted_at IS NULL`;
    await logEvent(id || null, 'admin_' + p.do, {});
    res.setHeader('Location', `/admin?token=${encodeURIComponent(p.token)}`);
    return res.status(303).end();
  }
  const users = await sql`SELECT * FROM lobster_users ORDER BY (status = 'pending') DESC, created_at DESC`;
  const need = users.filter((u) => u.status === 'approved' && !u.outreach_whitelisted_at).map((u) => u.email);
  const f = (id, d, label, cls = '') => `<form method="post" style="display:inline"><input type="hidden" name="token" value="${tok}"><input type="hidden" name="id" value="${id}"><input type="hidden" name="do" value="${d}"><button class="${cls}" style="margin:2px 0;padding:6px 10px">${label}</button></form>`;
  const rows = users.map((u) => `<tr><td><b>${esc(u.name || '')}</b><br>${esc(u.email)}<br><small>${esc(u.company || '')} · NS ${esc(u.ns_account_name || '-')} #${esc(u.ns_account_id || '-')} · ${new Date(u.created_at).toISOString().slice(0, 16).replace('T', ' ')} UTC</small></td>
<td>${esc(u.status)}${u.outreach_whitelisted_at ? '<br><small class="ok">Outreach on</small>' : ''}</td>
<td><small>Apify US$${Number(u.apify_spend_usd).toFixed(2)}/${Number(u.apify_cap_usd).toFixed(2)}${u.apify_token_enc ? ' (own token)' : ''}<br>Sends ${u.cold_sends_count}/${u.unlimited ? '∞' : u.send_cap}${u.unlimited_requested_at ? ' · asked unlimited' : ''}</small></td>
<td>${u.status !== 'approved' ? f(u.id, 'approve', 'Approve') : f(u.id, 'pending', 'Unapprove', 'secondary')} ${u.status !== 'rejected' ? f(u.id, 'reject', 'Reject', 'secondary') : ''} ${u.unlimited ? f(u.id, 'limited', 'Limit sends', 'secondary') : f(u.id, 'unlimited', 'Unlimited', 'secondary')}
<form method="post" style="margin-top:4px"><input type="hidden" name="token" value="${tok}"><input type="hidden" name="id" value="${u.id}"><input type="hidden" name="do" value="caps"><small>Apify cap <input name="apify_cap" value="${Number(u.apify_cap_usd)}" style="width:60px;padding:2px"> sends <input name="send_cap" value="${u.send_cap}" style="width:60px;padding:2px"></small> <button class="secondary" style="margin:0;padding:4px 8px">Set</button></form></td></tr>`).join('');
  return page(res, 'Lobster MCP admin', `<h1>Lobster MCP: approvals</h1><p>${users.length} sign-ups · ${users.filter((u) => u.status === 'pending').length} waiting</p>
${need.length ? `<div class="card"><b>Switch on Nitrosend Outreach for ${need.length} approved ${need.length === 1 ? 'person' : 'people'}</b><br><small>The whitelister needs your Nitrosend admin session, so it runs in your browser. Copy the emails, open the whitelister, paste, run. Then mark them done.</small>
<div style="margin:8px 0"><code id="em">${esc(need.join(', '))}</code></div>
<button class="secondary" onclick="navigator.clipboard.writeText(document.getElementById('em').textContent);this.textContent='Copied'">Copy emails</button> <a class="btn secondary" href="${WHITELISTER}" target="_blank" rel="noopener">Open whitelister</a>
<form method="post" style="display:inline"><input type="hidden" name="token" value="${tok}"><input type="hidden" name="do" value="whitelisted"><button>Mark Outreach on</button></form></div>` : ''}
<div style="overflow-x:auto"><table><tr><th>Person</th><th>Status</th><th>Usage</th><th></th></tr>${rows}</table></div>`);
}
