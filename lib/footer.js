// Email footer in the HubSpot signature-generator layout Ed Hartley uses (lib/footer-template.html),
// filled from the user's LinkedIn profile: name, current title, current company and the company logo.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { esc, BASE } from './http.js';
import { sql, logEvent } from './db.js';
import { startRun, waitRun } from './apify.js';

const TEMPLATE = fs.readFileSync(path.join(process.cwd(), 'lib', 'footer-template.html'), 'utf8');

export function footerHtml({ logoUrl, name, title, company, color, email, website }) {
  const site = String(website || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
  const vals = {
    LOGO: esc(logoUrl), NAME: esc(name), TITLE: esc(title), COMPANY: esc(company), COLOR: esc(color),
    EMAIL: esc(email), WEBSITE: esc(site), WEBSITE_HREF: esc(site ? `https://${site}` : ''),
  };
  return TEMPLATE.replace(/\{\{([A-Z_]+)\}\}/g, (_, k) => vals[k] ?? '');
}

// Dominant non-white, non-black, non-grey colour of an image; null if the logo is monochrome.
export async function dominantColor(buf) {
  const { data, info } = await sharp(buf).flatten({ background: '#ffffff' }).resize(48, 48, { fit: 'inside' }).raw().toBuffer({ resolveWithObject: true });
  const buckets = new Map();
  let total = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    total++;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const v = max / 255, s = max ? (max - min) / max : 0;
    if (s < 0.3 || v < 0.2 || v > 0.98 && s < 0.4) continue;
    let h;
    if (max === r) h = ((g - b) / (max - min) + 6) % 6; else if (max === g) h = (b - r) / (max - min) + 2; else h = (r - g) / (max - min) + 4;
    const k = Math.floor(h * 2); // 12 hue buckets
    const e = buckets.get(k) || { n: 0, r: 0, g: 0, b: 0 };
    e.n++; e.r += r; e.g += g; e.b += b; buckets.set(k, e);
  }
  const best = [...buckets.values()].sort((a, b) => b.n - a.n)[0];
  if (!best || best.n < total * 0.03) return null;
  const hex = (x) => Math.round(x / best.n).toString(16).padStart(2, '0');
  return `#${hex(best.r)}${hex(best.g)}${hex(best.b)}`;
}

export async function themeColor(website) {
  if (!website) return null;
  try {
    const url = /^https?:\/\//.test(website) ? website : `https://${website}`;
    const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; LobsterMCP/1.0)' }, signal: AbortSignal.timeout(8000) });
    const h = (await r.text()).slice(0, 200000);
    const m = h.match(/<meta[^>]+name=["']theme-color["'][^>]*>/i);
    const c = m && (m[0].match(/content=["'](#[0-9a-f]{3,8})["']/i) || [])[1];
    return c && !/^#(fff|ffffff|000|000000)$/i.test(c) ? c.toLowerCase() : null;
  } catch { return null; }
}

// Fetches a logo and returns a 260px-wide PNG (base64) we can host ourselves: LinkedIn image links expire.
export async function fetchLogo(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`logo HTTP ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  const png = await sharp(buf).resize(260, 260, { fit: 'inside', withoutEnlargement: false }).png().toBuffer();
  return { buf, png64: png.toString('base64') };
}

export const logoUrlFor = (userId, png64) => `${BASE()}/logo/${userId}.png?v=${crypto.createHash('sha256').update(png64).digest('hex').slice(0, 10)}`;

// Scrapes the LinkedIn profile (harvestapi, about US$0.004, metered on the user's credit) and builds the footer.
export async function buildFooterForUser(u, { linkedinUrl, website, email, title: titleIn, company: companyIn }, deadline) {
  website = String(website || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  const r = await startRun(u, 'footer', { profileScraperMode: 'Profile details no email ($4 per 1k)', urls: [linkedinUrl] }, deadline, { actor: 'LpVuK3Zozwuipa5bp', minUsd: 0.01, maxUsd: 0.05 });
  if (r.capped) return { capped: true };
  if (r.busy || r.failed) return { error: r.message || 'Another search is running. Try again in a minute.' };
  const w = await waitRun(u, r.run_id, deadline - 12000);
  if (!w.done) return { error: `LinkedIn is slow right now (run ${r.run_id}). Try again in a minute.` };
  const p = w.items[0];
  if (!p) return { error: 'LinkedIn returned no profile for that URL. Check the link.' };
  const cur = (p.currentPosition || [])[0] || (p.experience || [])[0] || {};
  const exp = (p.experience || []).find((e) => e.companyName && e.companyName === cur.companyName) || {};
  const name = [p.firstName, p.lastName].filter(Boolean).join(' ');
  const title = titleIn || cur.position || exp.position || p.headline || '';
  const company = companyIn || cur.companyName || '';
  const logoSrc = cur.companyLogo?.url || exp.companyLogo?.url || exp.companyLogo?.sizes?.[0]?.url || null;
  let png64 = null, color = null, colorFrom = null;
  if (logoSrc) {
    try { const l = await fetchLogo(logoSrc); png64 = l.png64; color = await dominantColor(l.buf); if (color) colorFrom = 'logo'; } catch { /* no logo */ }
  }
  if (!color) { color = await themeColor(website); if (color) colorFrom = 'website theme-color'; }
  if (!color) { color = '#000000'; colorFrom = 'default (logo is monochrome and the site has no theme-color)'; }
  email = email || u.email;
  const logoUrl = png64 ? logoUrlFor(u.id, png64) : '';
  const html = footerHtml({ logoUrl, name, title, company, color, email, website });
  await sql`UPDATE lobster_users SET linkedin_url = ${linkedinUrl}, brand_color = ${color}, logo_b64 = ${png64}, footer_html = ${html} WHERE id = ${u.id}`;
  await logEvent(u.id, 'footer_built', { run_id: r.run_id, colorFrom, logo: !!png64 });
  return { name, title, company, email, website, color, colorFrom, png64, logoUrl, html };
}
