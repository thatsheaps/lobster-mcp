import { BASE } from '../lib/http.js';

export default function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const b = BASE();
  if (req.query.kind === 'resource') {
    return res.status(200).json({ resource: `${b}/mcp`, authorization_servers: [b], bearer_methods_supported: ['header'], scopes_supported: ['lobster'], resource_name: 'Lobster MCP' });
  }
  return res.status(200).json({
    issuer: b,
    authorization_endpoint: `${b}/authorize`,
    token_endpoint: `${b}/token`,
    registration_endpoint: `${b}/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['lobster'],
  });
}
