// Plain-text email footer (Jeff, 8 Dec 13:08: the branded HTML signature is dropped).
// Name and title come from the user's LinkedIn profile; the brand comes from the product website.
import { sql, logEvent } from './db.js';
import { startRun, waitRun } from './apify.js';

export const squash = (x) => String(x || '').toLowerCase().replace(/&#x27;|&#39;|&rsquo;|’/g, "'").replace(/[^a-z0-9]/g, '');
const titleCase = (w) => w.charAt(0).toUpperCase() + w.slice(1);
const decode = (s) => String(s || '').replace(/&#x27;|&#39;|&rsquo;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
export const siteHost = (url) => String(url || '').trim().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
// "burtsbees.com.au" -> "burtsbees"
export const domainStem = (url) => siteHost(url).toLowerCase().split('.')[0] || '';

// The leading run of words in `text` whose letters spell the domain stem: "Burt's Bees Australia" -> "Burt's Bees".
function spellsStem(text, stem) {
  const words = decode(text).split(' ');
  for (let i = 0; i < words.length; i++) {
    if (!squash(words[i])) continue;
    let acc = '';
    for (let j = i; j < words.length && acc.length < stem.length; j++) {
      acc += squash(words[j]);
      if (acc === stem) return words.slice(i, j + 1).join(' ').replace(/[|:,–—-]+$/, '').trim();
    }
  }
  return null;
}

// The brand name of the product website: og:site_name or a <title> segment that spells the domain, else the domain.
export async function websiteBrand(website) {
  const stem = domainStem(website);
  const fallback = titleCase(stem || 'our product');
  if (!stem) return fallback;
  try {
    const url = /^https?:\/\//.test(website) ? website : `https://${website}`;
    const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; LobsterMCP/1.0)' }, redirect: 'follow', signal: AbortSignal.timeout(6000) });
    const h = (await r.text()).slice(0, 300000);
    const og = (h.match(/<meta[^>]+property=["']og:site_name["'][^>]*content=["']([^"']+)["']/i) || h.match(/<meta[^>]+content=["']([^"']+)["'][^>]*property=["']og:site_name["']/i) || [])[1];
    const title = (h.match(/<title[^>]*>([^<]*)/i) || [])[1];
    for (const t of [og, title]) {
      if (!t) continue;
      const hit = spellsStem(t, stem);
      if (hit) return hit;
    }
    if (og && squash(og).includes(stem)) return decode(og);
  } catch { /* fall back to the domain */ }
  return fallback;
}

// LinkedIn company when it is the same brand as the website, otherwise the website's brand (Jeff, 8 Dec 13:08).
export function sameBrand(company, website) {
  const c = squash(company), s = domainStem(website);
  return !!(c && s && (c === s || c.includes(s) || s.includes(c)));
}

export function footerText({ name, title, company, linkedinUrl, website }) {
  const lines = [name, [title, company].filter(Boolean).join(', '), linkedinUrl, siteHost(website)].filter(Boolean);
  return lines.join('\n');
}

// Scrapes the LinkedIn profile (harvestapi, about US$0.004, metered on the user's credit) and builds the plain-text footer.
// The company line names the product brand only when LinkedIn's company is that brand; otherwise it shows the title alone.
export async function buildFooterForUser(u, { linkedinUrl, website, title: titleIn, company: companyIn, brand: brandIn }, deadline) {
  website = siteHost(website);
  const r = await startRun(u, 'footer', { profileScraperMode: 'Profile details no email ($4 per 1k)', urls: [linkedinUrl] }, deadline, { actor: 'LpVuK3Zozwuipa5bp', minUsd: 0.01, maxUsd: 0.05 });
  if (r.capped) return { capped: true };
  if (r.busy || r.failed) return { error: r.message || 'Another search is running. Try again in a minute.' };
  const [w, brand] = await Promise.all([waitRun(u, r.run_id, deadline - 12000), brandIn ? Promise.resolve(brandIn) : websiteBrand(website)]);
  if (!w.done) return { error: `LinkedIn is slow right now (run ${r.run_id}). Try again in a minute.` };
  const p = w.items[0];
  if (!p) return { error: 'LinkedIn returned no profile for that URL. Check the link.' };
  const cur = (p.currentPosition || [])[0] || (p.experience || [])[0] || {};
  const exp = (p.experience || []).find((e) => e.companyName && e.companyName === cur.companyName) || {};
  const name = [p.firstName, p.lastName].map((x) => String(x || '').trim()).filter(Boolean).join(' ');
  const title = String(titleIn || cur.position || exp.position || p.headline || '').trim();
  const linkedinCompany = cur.companyName || '';
  const company = companyIn || (sameBrand(linkedinCompany, website) ? linkedinCompany : '');
  const product = sameBrand(linkedinCompany, website) ? linkedinCompany : brand;
  const text = footerText({ name, title, company, linkedinUrl, website });
  await sql`UPDATE lobster_users SET linkedin_url = ${linkedinUrl} WHERE id = ${u.id}`;
  await logEvent(u.id, 'footer_built', { run_id: r.run_id, linkedinCompany, brand, product });
  return { name, title, company, linkedinCompany, brand, product, website, text };
}
