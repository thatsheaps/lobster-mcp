// Invite tracking: /t/o/<token>.gif (open pixel), /t/g/<token> (sender's "see it in Gmail" link), the drip cron (?k=tick),
// and the daily report's unsubscribe page (/report/unsubscribe).
import { recordOpen, senderView } from '../lib/metrics.js';
import { tick } from '../lib/drip.js';
import { unsubTokenOk, optedOutOf, setOptOut } from '../lib/report.js';
import { page, esc, body } from '../lib/http.js';

const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

export default async function handler(req, res) {
  const kind = req.query?.k;
  const token = String(req.query?.t || '').replace(/\.gif$/, '').slice(0, 64);
  if (kind === 'o') {
    try { if (token) await recordOpen(token); } catch (e) { console.error('open', e.message); }
    res.setHeader('Content-Type', 'image/gif');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    return res.status(200).send(GIF);
  }
  if (kind === 'g') {
    const url = token ? await senderView(token).catch(() => null) : null;
    if (!url) return res.status(404).send('Not found');
    res.setHeader('Cache-Control', 'no-store');
    return res.redirect(302, url);
  }
  if (kind === 'tick') {
    // Vercel cron (every 10 minutes) sends Authorization: Bearer <CRON_SECRET>.
    if (!process.env.CRON_SECRET || req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) return res.status(401).send('No');
    const out = await tick();
    return res.status(200).json({ ok: true, out });
  }
  if (kind === 'unsub') return unsubscribePage(req, res);
  return res.status(404).send('Not found');
}

// GET only shows the page (mail scanners open links). POST changes it: the button, or a mail app's one-click
// List-Unsubscribe-Post, which sends no action and always means unsubscribe.
async function unsubscribePage(req, res) {
  const one = (v) => String((Array.isArray(v) ? v[0] : v) || '');
  const u = Number(one(req.query.u)) || 0, e = one(req.query.e).trim().toLowerCase();
  res.setHeader('X-Robots-Tag', 'noindex');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const title = 'Lobster daily report';
  if (!unsubTokenOk(u, e, one(req.query.t))) return page(res, title, '<h1>This link is not valid</h1><p>Please use the unsubscribe link in your latest Lobster daily report.</p>', 400);
  const form = (action, label, cls) => `<form method="post"><input type="hidden" name="action" value="${action}"><button type="submit"${cls ? ` class="${cls}"` : ''}>${label}</button></form>`;
  try {
    if (req.method === 'POST') {
      let action = ''; try { action = one(body(req).action); } catch { /* one-click bodies we cannot read mean unsubscribe */ }
      await setOptOut(u, e, action !== 'resubscribe');
      if (action === 'resubscribe') return page(res, title, `<h1>You are subscribed again</h1><p>${esc(e)} will get the next Lobster daily report.</p>${form('unsubscribe', 'Unsubscribe', 'secondary')}`);
    }
    if ((await optedOutOf(u)).includes(e)) return page(res, title, `<h1>You are unsubscribed</h1><p>${esc(e)} will not get the Lobster daily report any more. Nothing else changes.</p>${form('resubscribe', 'Subscribe again', 'secondary')}`);
    return page(res, title, `<h1>Stop the Lobster daily report?</h1><p>This stops the daily report for ${esc(e)} only. Nothing else changes.</p>${form('unsubscribe', 'Unsubscribe')}`);
  } catch (err) {
    console.error('unsubscribe', err.message);
    return page(res, title, '<h1>That did not work</h1><p>Please try again in a minute.</p>', 500);
  }
}
