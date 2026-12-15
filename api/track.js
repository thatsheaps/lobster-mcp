// Invite tracking: /t/o/<token>.gif (open pixel) and /t/g/<token> (sender's "see it in Gmail" link).
import { recordOpen, senderView } from '../lib/metrics.js';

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
  return res.status(404).send('Not found');
}
