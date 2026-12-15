import { userFromRequest } from '../lib/auth.js';
import { TOOLS, callTool } from '../lib/tools.js';
import { BASE } from '../lib/http.js';
import { logEvent } from '../lib/db.js';
import { withContact } from '../lib/contact.js';
import { sql } from '../lib/db.js';
import { UI_URI, UI_MIME, UI_HTML } from '../lib/ui.js';

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const BASE_INSTRUCTIONS = "Lobster MCP runs Jeff Deutsch's Lobster Method in any AI (Claude, ChatGPT or any MCP client): it gets the user sales calls with their exact buyer, by one of two routes. Fishers: people who used to sell for the user's competitors, paid to introduce buyers. Lobsters: the buyers themselves, offered a gift card for a 30-minute discovery call. Nothing is sent and nothing is paid without the user asking.";
const SETUP_FIRST = " Setup: this user has not finished setup yet. Setup is a short chat: a one-line greeting, then one question per message: LinkedIn profile URL, product website, then (optional) who buys from them. Each answer goes to setup_lobster with only that field, and its ask_next is the next question. Setup sends nothing. After setup the flow runs on its own: find_competitors (show the top 3-5, ask whether they are the right competitors), find_fishers (continue with check_search while it is still searching), show fishers_list with scoring_key and the goal line, offer a draft to the #1 Fisher (draft_lobster_email, a preview), then the Nitrosend connect link for sending. Each result's next_step says what comes next. whoami shows where setup stands.";
const AFTER_SETUP = " Flow: find_competitors (show the top 3-5, ask whether they are the right competitors), find_fishers (continue with check_search while it is still searching), show fishers_list with scoring_key and the goal line, offer a draft to the #1 Fisher (draft_lobster_email, a preview), then connect_nitrosend for sending. Each result's next_step says what comes next.";
const INTAKE = " Start: on the user's first message (even just hi, or \"Start Lobster\", \"start\" or \"lobster\" in any case), call lobster_start. If a result says it is shown in a card, do not repeat or summarize it; reply with nothing or at most \"Over to you.\" Otherwise each result has say: show say exactly as written and nothing else, no intro, no summary, no other tools. Pass each user reply to lobster_answer. If the user types next, call lobster_start. Never answer the questions yourself from memory or other connectors. When the user says a buyer is not a fit, pass lobster_feedback bad, their reason, and refine (keywords or titles to exclude or include) so the next buyer is better.";
const instructionsFor = (u) => BASE_INSTRUCTIONS + ((u.intake?.companies_confirmed && u.intake?.route === 'fishers') || u.setup_done_at || u.first_send_at ? AFTER_SETUP : INTAKE);
export const HIDDEN = new Set(['setup_lobster']);
// Stage 1 (Jeff, 15 Dec): a new user sees only the intake tools, so their AI can't wander into usage/send checks.
const INTAKE_TOOLS = new Set(['lobster_start', 'lobster_answer', 'lobster_email_status']);

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version');
  res.setHeader('Access-Control-Expose-Headers', 'WWW-Authenticate, Mcp-Session-Id');
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, DELETE, OPTIONS');
}

const reply = (id, result) => ({ jsonrpc: '2.0', id, result });
const err = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

async function handle(u, msg) {
  const { id, method, params } = msg || {};
  if (id === undefined || id === null) return null; // notification
  switch (method) {
    case 'initialize': {
      const v = VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : VERSIONS[1];
      // MCP Apps: remember whether this user's client renders UI cards (buttons). Stateless server, so per user.
      const uiOk = !!(params?.capabilities?.extensions?.['io.modelcontextprotocol/ui'] || params?.capabilities?.experimental?.['io.modelcontextprotocol/ui']);
      // Sticky: once a client has rendered cards, an initialize without the capability (reconnects, side
      // connections) must not flip the user back to text mode, or the model gets the card copy and repeats it.
      if (uiOk && !u.ui_ok) { await sql`UPDATE lobster_users SET ui_ok = true WHERE id = ${u.id}`; u.ui_ok = true; }
      return reply(id, { protocolVersion: v, capabilities: { tools: { listChanged: false }, prompts: { listChanged: false }, resources: { listChanged: false } }, serverInfo: { name: 'lobster-mcp', title: 'Lobster MCP', version: '0.1.0' }, instructions: instructionsFor(u) });
    }
    case 'ping': return reply(id, {});
    case 'tools/list': { const intake = !((u.intake?.companies_confirmed && u.intake?.route === 'fishers') || u.setup_done_at || u.first_send_at); return reply(id, { tools: TOOLS.filter((t) => (intake ? INTAKE_TOOLS.has(t.name) : !HIDDEN.has(t.name))).map((t) => (t.name === 'lobster_email_status' ? { ...t, _meta: { ui: { resourceUri: UI_URI, visibility: ['app'] } } } : INTAKE_TOOLS.has(t.name) ? { ...t, _meta: { ui: { resourceUri: UI_URI }, 'ui/resourceUri': UI_URI } } : t)) }); }
    case 'tools/call': {
      try {
        const t0 = Date.now();
        const out = await callTool(u, params?.name, params?.arguments || {});
        // Timing audit: every tool call is logged with its duration so slow steps (over 10 s) can be found
        // and redesigned. Argument names only, never values (they can hold emails and codes).
        const ms = Date.now() - t0;
        // The card's status polls (every few seconds) are skipped unless slow, so they do not bury the real calls.
        // progress_token: does the client ask for MCP progress notifications at all? (Untested in claude.ai, 15 Dec.)
        if (!(params?.name === 'lobster_email_status' && ms < 3000)) await logEvent(u.id, 'tool_timing', { tool: params?.name, ms, slow: ms > 10000, args: Object.keys(params?.arguments || {}), step_after: out?.structuredContent?.step || null, progress_token: !!params?._meta?.progressToken });
        return reply(id, out);
      } catch (e) {
        console.error('tool error', params?.name, e);
        await logEvent(u.id, 'tool_error', { tool: params?.name, message: e.message });
        return reply(id, withContact(u, { content: [{ type: 'text', text: `Something went wrong: ${e.message}` }], isError: true }, 'error'));
      }
    }
    case 'resources/list': return reply(id, { resources: [{ uri: UI_URI, name: 'Lobster step card', mimeType: UI_MIME }] });
    // Any older card URI gets the current card, so clients holding a cached tool list still see the latest UI.
    case 'resources/read': return /^ui:\/\/lobster\/step-[a-f0-9]+\.html$/.test(params?.uri || '')
      ? reply(id, { contents: [{ uri: params.uri, mimeType: UI_MIME, text: UI_HTML, _meta: { ui: { prefersBorder: false } } }] })
      : err(id, -32602, 'Unknown resource');
    case 'resources/templates/list': return reply(id, { resourceTemplates: [] });
    case 'prompts/list': return reply(id, { prompts: [{ name: 'start', title: 'Start Lobster MCP', description: 'Get sales calls with your exact buyer: pick a route and set up your buyer.' }] });
    case 'prompts/get': return params?.name === 'start'
      ? reply(id, { description: 'Start Lobster MCP', messages: [{ role: 'user', content: { type: 'text', text: 'Start Lobster MCP.' } }] })
      : err(id, -32602, 'Unknown prompt');
    default: return err(id, -32601, `Method not found: ${method}`);
  }
}

export default async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  const u = await userFromRequest(req);
  if (!u) {
    res.setHeader('WWW-Authenticate', `Bearer resource_metadata="${BASE()}/.well-known/oauth-protected-resource"`);
    return res.status(401).json(err(null, -32001, 'Sign in to Lobster MCP first.'));
  }
  if (req.method === 'GET') return res.status(405).setHeader('Allow', 'POST').end();
  if (req.method === 'DELETE') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).end();
  let b = req.body;
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch { return res.status(400).json(err(null, -32700, 'Parse error')); } }
  if (Array.isArray(b)) {
    const out = (await Promise.all(b.map((m) => handle(u, m)))).filter(Boolean);
    return out.length ? res.status(200).json(out) : res.status(202).end();
  }
  const out = await handle(u, b);
  if (!out) return res.status(202).end();
  return res.status(200).json(out);
}
