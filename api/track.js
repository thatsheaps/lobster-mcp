// Invite tracking: /t/o/<token>.gif (open pixel), /t/g/<token> (sender's "see it in Gmail" link), and the drip cron (?k=tick).
import { recordOpen, senderView } from '../lib/metrics.js';
import { tick } from '../lib/drip.js';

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
  return res.status(404).send('Not found');
}
