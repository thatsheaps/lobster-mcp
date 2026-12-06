import { body, page, esc, BASE } from '../lib/http.js';
import { signupForm, upsertUser, newPersonalKey } from '../lib/signup.js';

// Fallback for clients without OAuth: sign up here and get a personal MCP URL.
export default async function handler(req, res) {
  if (req.method !== 'POST') return page(res, 'Lobster MCP sign-up', signupForm({ action: '/signup', intro: 'Sign up to get your personal Lobster MCP link. (In Claude.ai you can also just add the connector URL; it signs you in the same way.)' }));
  const p = body(req);
  const r = await upsertUser(p);
  if (r.error) return page(res, 'Lobster MCP sign-up', signupForm({ action: '/signup', error: r.error, values: p }), 400);
  const k = await newPersonalKey(r.user.id);
  const url = `${BASE()}/mcp?key=${k}`;
  return page(res, 'Your Lobster MCP link', `<h1>You're in the queue</h1>
<p>Jeff approves each person. Your personal connector URL is below. Treat it like a password: anyone with it can use your account. Signing up again makes a new one and the old one stops working.</p>
<div class="card"><code id="u">${esc(url)}</code><br><button class="secondary" onclick="navigator.clipboard.writeText(document.getElementById('u').textContent);this.textContent='Copied'">Copy</button></div>
<p>In Claude: Settings &gt; Connectors &gt; Add custom connector &gt; paste the URL.</p>`);
}
