// Thin client for the Nitrosend MCP (https://api.nitrosend.com/mcp), called with the user's own API key.
const NS_MCP = 'https://api.nitrosend.com/mcp';

export async function nsCall(apiKey, name, args = {}) {
  const r = await fetch(NS_MCP, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const text = await r.text();
  if (r.status === 401 || r.status === 403) return { error: true, http: r.status, message: 'Nitrosend rejected this API key.' };
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return { error: true, http: r.status, message: text.slice(0, 300) };
  let d;
  try { d = JSON.parse(m[0]); } catch { return { error: true, http: r.status, message: text.slice(0, 300) }; }
  if (d.error) return { error: true, message: d.error.message || JSON.stringify(d.error) };
  const c = (d.result?.content || []).map((x) => x.text || '').join('');
  try { return JSON.parse(c); } catch { return { raw: c }; }
}

// Returns { ok, accountId, accountName, brand, outreach } or { ok:false, message }
export async function nsWhoAmI(apiKey) {
  const s = await nsCall(apiKey, 'nitro_get_status', {});
  const r = s.result || s;
  if (s.error || !r.account) return { ok: false, message: s.message || 'Could not read the Nitrosend account for this key.' };
  return { ok: true, accountId: r.account.id, accountName: r.account.name, tier: r.account.tier, brand: r.current_brand?.name };
}

// Plain transactional email from a Nitrosend account (used for request_unlimited).
export async function nsSendEmail(apiKey, { to, subject, text, html, idempotencyKey, fromEmail, fromName, replyTo }) {
  const payload = { idempotency_key: idempotencyKey, channel: 'email', to, subject, body: text };
  if (fromEmail) payload.from_email = fromEmail;
  if (fromName) payload.from_name = fromName;
  if (replyTo) payload.reply_to = replyTo;
  if (html) payload.html = html;
  const r = await fetch('https://api.nitrosend.com/v1/my/messages', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const t = await r.text();
  return { ok: r.status >= 200 && r.status < 300, status: r.status, body: t.slice(0, 500) };
}
