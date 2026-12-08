// Nitrosend REST (headless signup and transactional send), per docs.nitrosend.com/agent-onboarding.
const API = 'https://api.nitrosend.com';

export async function nsRest(method, path, { auth, body, headers = {} } = {}) {
  const r = await fetch(API + path, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(auth ? { Authorization: auth.startsWith('Bearer ') ? auth : `Bearer ${auth}` } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(25000),
  });
  const t = await r.text();
  let json = null; try { json = JSON.parse(t); } catch {}
  return { status: r.status, json, text: t.slice(0, 600), authHeader: r.headers.get('authorization') };
}

export const nsMessage = (j) => j?.message || j?.error_description || j?.error_code || (typeof j?.error === 'string' ? j.error : null);

// The verification email carries a one-use token in a link; accept the link or the bare token.
export function extractToken(pasted) {
  const s = String(pasted || '').trim();
  try {
    const u = new URL(s);
    for (const k of ['token', 'verification_token', 'confirmation_token', 't']) if (u.searchParams.get(k)) return u.searchParams.get(k);
    const h = new URLSearchParams(u.hash.replace(/^#\/?/, '').split('?').pop());
    for (const k of ['token', 'verification_token', 'confirmation_token']) if (h.get(k)) return h.get(k);
    return u.pathname.split('/').filter(Boolean).pop();
  } catch { return s; }
}

export function subdomainFrom(website) {
  const host = String(website || '').toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '');
  return (host.split('.')[0] || 'lobster').replace(/[^a-z0-9-]/g, '').slice(0, 30) || 'lobster';
}
