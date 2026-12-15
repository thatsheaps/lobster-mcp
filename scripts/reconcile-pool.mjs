// After the full Mailshake dedupe rebuilds pool.json, retire any not-yet-invited Nitrosend prospect that dropped out
// of the pool (already in a Mailshake campaign), so it is never offered or sent.
// Usage: node scripts/reconcile-pool.mjs /path/pool.json
import fs from 'fs';
import os from 'os';
import { createRequire } from 'module';
const require = createRequire(new URL('../package.json', import.meta.url));
const { neon } = require('@neondatabase/serverless');
const sql = neon(JSON.parse(fs.readFileSync(`${os.homedir()}/.claude-secrets/neon-nitrosend.json`, 'utf8')).DATABASE_URL);
const keep = new Set(JSON.parse(fs.readFileSync(process.argv[2], 'utf8')).map((p) => String(p.email).toLowerCase()));
const rows = await sql`SELECT id, email, stage, sent_at FROM lobster_prospects WHERE campaign = 'nitrosend' AND email IS NOT NULL AND email NOT ILIKE 'jeff+%@thatsheaps.com'`;
const gone = rows.filter((r) => !keep.has(String(r.email).toLowerCase()));
let retired = 0; const alreadySent = [];
for (const r of gone) {
  if (r.sent_at) { alreadySent.push(r.id); continue; }
  await sql`UPDATE lobster_prospects SET stage = 'Not a fit', not_fit_reason = 'Already in a Mailshake campaign', shown_to = COALESCE(shown_to, -1), send_queued_at = NULL, updated_at = now() WHERE id = ${r.id}`;
  retired++;
}
console.log(JSON.stringify({ pool: keep.size, db: rows.length, dropped: gone.length, retired, already_sent: alreadySent }));
