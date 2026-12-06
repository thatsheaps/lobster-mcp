import { userFromRequest } from '../lib/auth.js';
import { TOOLS, callTool } from '../lib/tools.js';
import { BASE } from '../lib/http.js';
import { logEvent } from '../lib/db.js';

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const INSTRUCTIONS = "Lobster MCP runs Jeff Deutsch's Lobster Method: find Fishers (ex-salespeople who sold to your buyer) and Lobsters (your buyers), score them, draft the 'Paid consulting offer' email and queue it through your own Nitrosend Outreach. Start with lobster_method, then find_fishers. Never send without the user's go-ahead.";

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
      return reply(id, { protocolVersion: v, capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'lobster-mcp', title: 'Lobster MCP', version: '0.1.0' }, instructions: INSTRUCTIONS });
    }
    case 'ping': return reply(id, {});
    case 'tools/list': return reply(id, { tools: TOOLS });
    case 'tools/call': {
      try {
        const out = await callTool(u, params?.name, params?.arguments || {});
        return reply(id, out);
      } catch (e) {
        console.error('tool error', params?.name, e);
        await logEvent(u.id, 'tool_error', { tool: params?.name, message: e.message });
        return reply(id, { content: [{ type: 'text', text: `Something went wrong: ${e.message}` }], isError: true });
      }
    }
    case 'resources/list': return reply(id, { resources: [] });
    case 'prompts/list': return reply(id, { prompts: [] });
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
