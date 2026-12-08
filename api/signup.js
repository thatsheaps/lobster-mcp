import { body, page, esc, BASE } from '../lib/http.js';
import { onboard } from '../lib/onboard.js';
import { newPersonalKey } from '../lib/signup.js';

// Sign up outside Claude's connector flow and get a personal connector URL.
export default async function handler(req, res) {
  if (req.method === 'POST') req.body = body(req);
  return onboard(req, res, {
    action: '/signup',
    finish: async (user) => {
      const k = await newPersonalKey(user.id);
      const url = `${BASE()}/mcp?key=${k}`;
      return page(res, 'Your Lobster MCP link', `<h1>You're in</h1>
<p>The tools in your AI (Claude, ChatGPT or any MCP client) work right away.</p>
<p>Your personal connector URL is below. Treat it like a password.</p>
<div class="card"><code id="u">${esc(url)}</code><br><button class="secondary" onclick="navigator.clipboard.writeText(document.getElementById('u').textContent);this.textContent='Copied'">Copy</button></div>
<p>Add it to your AI as a custom connector (ChatGPT, Claude, Gemini and others): paste the URL where your AI lets you add an MCP server or connector. Then say "find my first Fishers".</p>`);
    },
  });
}
