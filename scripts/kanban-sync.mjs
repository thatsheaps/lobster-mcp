// Syncs Jeff's Nitrosend Lobster invites to the Notion kanban "Lobster outreach: Nitrosend".
// Runs on the mainframe every 5 minutes (launchd), so the Notion token never sits on Vercel.
// DB -> Notion for every field; Notion -> DB only for the stages a person sets by hand
// (Booked, Call done, Gift card sent, Not interested), so gift cards and calls are recorded on the board.
// Usage: node scripts/kanban-sync.mjs   (reads ~/.claude-secrets/neon-nitrosend.json and notion.env)
import fs from 'fs';
import os from 'os';
import { createRequire } from 'module';

const require = createRequire(new URL('../package.json', import.meta.url));
const { neon } = require('@neondatabase/serverless');
const S = `${os.homedir()}/.claude-secrets`;
const sql = neon(JSON.parse(fs.readFileSync(`${S}/neon-nitrosend.json`, 'utf8')).DATABASE_URL);
const env = Object.fromEntries(fs.readFileSync(`${S}/notion.env`, 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim().replace(/^"|"$/g, '')]));
const DB = '437c52cac9b081d6b799cc3b08af20c4';
const H = { Authorization: `Bearer ${env.NOTION_TOKEN}`, 'Notion-Version': '2022-06-28', 'Content-Type': 'application/json' };
const MANUAL = ['Booked', 'Call done', 'Gift card sent', 'Not interested'];

async function notion(method, path, body) {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(`https://api.notion.com/v1/${path}`, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
    if (r.status === 429) { await new Promise((ok) => setTimeout(ok, 1500 * (i + 1))); continue; }
    const j = await r.json();
    if (!r.ok) throw new Error(`Notion ${path} ${r.status}: ${j.message}`);
    return j;
  }
  throw new Error('Notion rate limit');
}

const txt = (s) => ({ rich_text: s ? [{ text: { content: String(s).slice(0, 1900) } }] : [] });
const url = (s) => ({ url: s ? (/^https?:/.test(s) ? s : `https://${s}`) : null });

function props(p) {
  return {
    Name: { title: [{ text: { content: p.name || '(no name)' } }] },
    Stage: { select: { name: p.stage } },
    Title: txt(p.title), Company: txt(p.company), LinkedIn: url(p.linkedin), Website: url(p.website),
    'Est. revenue': txt(p.est_revenue), 'Est. monthly email volume': txt(p.est_volume), 'Use case': txt(p.use_case),
    'Fit score': { number: p.fit_score ?? null },
    'Email (personal, verified)': { email: p.email || null },
    'Sent at': { date: p.sent_at ? { start: new Date(p.sent_at).toISOString() } : null },
    'Gmail link': url(p.gmail_url),
    Opened: { checkbox: !!(p.opened_at || p.replied_at) }, Replied: { checkbox: !!p.replied_at }, Positive: { checkbox: !!p.positive },
    'Gift card sent': { checkbox: !!p.gift_card_sent_at || p.stage === 'Gift card sent' },
    'Lobster ID': { number: p.id },
  };
}

// Read replies and bounces from the sending Gmail first, so the board moves without anyone opening the metrics card.
process.env.DATABASE_URL ||= JSON.parse(fs.readFileSync(`${S}/neon-nitrosend.json`, 'utf8')).DATABASE_URL;
process.env.ENC_KEY ||= JSON.parse(fs.readFileSync(`${S}/lobster-mcp.json`, 'utf8')).ENC_KEY;
try {
  const { pollReplies } = await import('../lib/metrics.js');
  for (const u of await sql`SELECT DISTINCT u.* FROM lobster_users u JOIN lobster_invites i ON i.user_id = u.id AND i.live`) await pollReplies(u);
} catch (e) { console.error('poll', e.message); }

const rows = await sql`SELECT * FROM lobster_prospects WHERE campaign = 'nitrosend' AND stage NOT IN ('Found', 'Not a fit')
  AND COALESCE(email, '') NOT ILIKE 'jeff+%@thatsheaps.com' ORDER BY id`;
let created = 0, updated = 0, pulled = 0;
for (const p of rows) {
  if (p.notion_page_id) {
    const pg = await notion('GET', `pages/${p.notion_page_id}`);
    const ns = pg.properties?.Stage?.select?.name;
    const gift = pg.properties?.['Gift card sent']?.checkbox;
    if ((ns && ns !== p.stage && MANUAL.includes(ns)) || (gift && !p.gift_card_sent_at)) {
      const stage = gift && !MANUAL.includes(ns) ? 'Gift card sent' : ns;
      await sql`UPDATE lobster_prospects SET stage = ${stage}, gift_card_sent_at = CASE WHEN ${!!gift || stage === 'Gift card sent'} THEN COALESCE(gift_card_sent_at, now()) ELSE gift_card_sent_at END, updated_at = now() WHERE id = ${p.id}`;
      p.stage = stage; if (gift || stage === 'Gift card sent') p.gift_card_sent_at = p.gift_card_sent_at || new Date();
      pulled++;
    }
    if (p.notion_synced_at && new Date(p.updated_at) <= new Date(p.notion_synced_at)) continue;
    await notion('PATCH', `pages/${p.notion_page_id}`, { properties: props(p) });
    updated++;
  } else {
    const pg = await notion('POST', 'pages', { parent: { database_id: DB }, properties: props(p) });
    await sql`UPDATE lobster_prospects SET notion_page_id = ${pg.id} WHERE id = ${p.id}`;
    created++;
  }
  await sql`UPDATE lobster_prospects SET notion_synced_at = now() WHERE id = ${p.id}`;
}
const giftCards = Number((await sql`SELECT count(*)::int AS n FROM lobster_prospects WHERE campaign = 'nitrosend' AND gift_card_sent_at IS NOT NULL`)[0].n);
console.log(JSON.stringify({ at: new Date().toISOString(), rows: rows.length, created, updated, pulled, gift_cards: giftCards, budget_note: giftCards >= 6 ? 'A$1k Tremendous budget is about used up (6-7 cards)' : null }));
