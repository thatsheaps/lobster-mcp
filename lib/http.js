export const BASE = () => (process.env.BASE_URL || 'https://lobster-mcp.vercel.app').replace(/\/$/, '');

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function body(req) {
  const b = req.body;
  if (!b) return {};
  if (typeof b === 'string') {
    try { return JSON.parse(b); } catch { return Object.fromEntries(new URLSearchParams(b)); }
  }
  return b;
}

export function page(res, title, inner, status = 200) {
  res.status(status).setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>
:root{--bg:#fbfaf7;--fg:#1c1b19;--muted:#6b675f;--line:#e4e0d6;--accent:#c2410c;--card:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#161514;--fg:#eeebe4;--muted:#a39e93;--line:#34312c;--accent:#fb923c;--card:#1f1d1b}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
main{max-width:640px;margin:0 auto;padding:40px 16px}h1{font-size:26px;margin:0 0 8px}p{color:var(--muted)}
label{display:block;font-weight:600;margin:16px 0 4px}input,textarea{width:100%;padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--fg);font:inherit}
button,.btn{display:inline-block;margin-top:18px;padding:10px 18px;border:0;border-radius:8px;background:var(--accent);color:#fff;font:600 15px/1.2 inherit;cursor:pointer;text-decoration:none}
.btn.secondary,button.secondary{background:transparent;color:var(--fg);border:1px solid var(--line)}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px;margin:16px 0}
code{background:var(--card);border:1px solid var(--line);border-radius:6px;padding:2px 6px;word-break:break-all}
table{width:100%;border-collapse:collapse;font-size:14px}td,th{text-align:left;padding:8px 6px;border-bottom:1px solid var(--line);vertical-align:top}
.ok{color:#15803d}.warn{color:var(--accent)}small{color:var(--muted)}
</style></head><body><main>${inner}</main></body></html>`);
}
