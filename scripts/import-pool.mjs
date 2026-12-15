// Loads the offline-verified Nitrosend prospect pool (JSON array) into lobster_prospects, campaign 'nitrosend'.
// Only rows with a NeverBounce-valid personal email; duplicates (email or LinkedIn) are skipped.
// Usage: node scripts/import-pool.mjs /path/pool.json
import fs from 'fs';
import os from 'os';
import { createRequire } from 'module';
const require = createRequire(new URL('../package.json', import.meta.url));
const { neon } = require('@neondatabase/serverless');
const sql = neon(JSON.parse(fs.readFileSync(`${os.homedir()}/.claude-secrets/neon-nitrosend.json`, 'utf8')).DATABASE_URL);
const rows = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
let added = 0, skipped = 0;
for (const p of rows) {
  if (p.nb_result !== 'valid' || !p.email || /@nitrosend\.com$/i.test(p.email)) { skipped++; continue; }
  const sent = await sql`SELECT 1 FROM lobster_sends WHERE lower(email) = lower(${p.email}) LIMIT 1`;
  if (sent.length) { skipped++; continue; }
  const li = String(p.linkedin || '').replace(/\/+$/, '');
  const r = await sql`INSERT INTO lobster_prospects (campaign, name, first_name, title, company, website, linkedin, location, email, email_status, est_revenue, est_volume, use_case, fit_score, fit_why)
    VALUES ('nitrosend', ${p.name}, ${p.first_name || String(p.name || '').split(' ')[0]}, ${p.title}, ${p.company}, ${p.company_website || p.website || null}, ${li || null}, ${p.location || null}, ${p.email}, 'valid',
            ${p.est_revenue || null}, ${p.est_monthly_email_volume || null}, ${p.use_case || null}, ${p.fit_score ?? null}, ${p.fit_why || null})
    ON CONFLICT DO NOTHING RETURNING id`;
  if (r.length) added++; else skipped++;
}
console.log(JSON.stringify({ input: rows.length, added, skipped }));
