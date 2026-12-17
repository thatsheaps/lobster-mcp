// Lobster ICP outreach stats email for Jeff's Nitrosend campaign (Jeff, 17 Dec 2026).
// Reads live numbers for lobster_users id 44 (sender mailbox id 2, jeff@nitrosend.com) and builds an
// email-safe HTML report plus a plain-text twin.
//
// Modes:
//   node scripts/outreach-report.mjs            dry run: writes report.html / report.txt to OUT_DIR (default $TMPDIR/lobster-outreach-report), sends nothing
//   node scripts/outreach-report.mjs --sample   sends ONE copy to jeff@thatsheaps.com only, subject starts "[SAMPLE for QA]", no Cc
//   node scripts/outreach-report.mjs --daily    the recurring send (To Jeff, Cc George + Edward). DISABLED: refuses unless
//                                               LOBSTER_REPORT_DAILY=1 is set. Nothing schedules it.
// Sends go through the Nitrosend API (thatsheaps account, ~/.claude-secrets/nitrosend.json), From jeff@thatsheaps.com,
// the same path as the OpenLot daily email's 17 Dec test sends. Layout follows that email (Jeff, 17 Dec: "make it more like that").
// Secrets: DATABASE_URL from ~/.claude-secrets/neon-nitrosend.json, ENC_KEY from ~/.claude-secrets/lobster-mcp.json.
import fs from 'fs';
import os from 'os';
import path from 'path';

const S = `${os.homedir()}/.claude-secrets`;
process.env.DATABASE_URL ||= JSON.parse(fs.readFileSync(`${S}/neon-nitrosend.json`, 'utf8')).DATABASE_URL;
process.env.ENC_KEY ||= JSON.parse(fs.readFileSync(`${S}/lobster-mcp.json`, 'utf8')).ENC_KEY;
const { sql, logEvent } = await import('../lib/db.js');
const { gmailMessageUrl } = await import('../lib/gmail.js');

const USER_ID = 44;
const MAILBOX_ID = 2;
const SENDER = 'jeff@nitrosend.com';
const TO = 'jeff@nitrosend.com'; // daily To (Cc George + Edward)
const SAMPLE_TO = 'jeff@thatsheaps.com'; // sample only, same inbox as the OpenLot test
const FROM = 'Jeff Deutsch <jeff@thatsheaps.com>';
const CC = ['george@nitrosend.com', 'edward@nitrosend.com']; // from the Notion board share list (RESULT 15 Dec)
const DAILY_ENABLED = process.env.LOBSTER_REPORT_DAILY === '1'; // off by default (Jeff, 17 Dec)
const GOLD = { open: 60, reply: 10, bounce: 1 };
const MATURE_H = 24; // judge rates only on invites at least a day old, as the drip throttle does
const MIN_JUDGE = 10; // and only once at least this many have matured
const BOARD = 'https://app.notion.com/p/437c52cac9b081d6b799cc3b08af20c4';
const BOOKED = ['Booked', 'Call done', 'Gift card sent'];

const args = new Set(process.argv.slice(2));
const MODE = args.has('--daily') ? 'daily' : args.has('--sample') ? 'sample' : 'dry';

// ---------- data ----------
async function load() {
  const u = (await sql`SELECT * FROM lobster_users WHERE id = ${USER_ID}`)[0];
  const m = (await sql`SELECT * FROM lobster_mailboxes WHERE id = ${MAILBOX_ID}`)[0];
  if (!u || !m) throw new Error('user 44 or mailbox 2 missing');
  if (m.email.toLowerCase() !== SENDER) throw new Error(`mailbox ${MAILBOX_ID} is ${m.email}, expected ${SENDER}`);
  const plan = (await sql`SELECT * FROM lobster_send_plans WHERE user_id = ${USER_ID}`)[0] || { tz: 'America/New_York', daily_limit: 20, state: 'active', window_start: 8, window_end: 17 };
  const rows = await sql`SELECT i.id AS invite_id, i.sent_at, i.gmail_thread_id, i.rfc_message_id, i.open_count AS invite_opens,
      p.id, p.name, p.title, p.company, p.linkedin, p.opened_at, p.open_count, p.replied_at, p.reply_snippet, p.positive, p.bounced_at,
      p.gift_card_sent_at, p.stage
    FROM lobster_invites i JOIN lobster_prospects p ON p.id = i.prospect_id
    WHERE i.user_id = ${USER_ID} AND i.live AND i.kind = 'initial' ORDER BY i.sent_at`;
  const queued = Number((await sql`SELECT count(*)::int AS n FROM lobster_prospects WHERE judged_by = ${USER_ID} AND send_queued_at IS NOT NULL`)[0].n);
  return { u, m, plan, rows, queued, goal: Number(u.calls_goal) || 6 };
}

const pct = (a, b) => (b ? Math.round((1000 * a) / b) / 10 : 0);
const fmtPct = (x) => `${Number.isInteger(x) ? x : x.toFixed(1)}%`;
const opened = (r) => !!(r.opened_at || r.replied_at);
const booked = (r) => BOOKED.includes(r.stage);
const gift = (r) => !!r.gift_card_sent_at || r.stage === 'Gift card sent';

function localDate(tz, d) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' }).formatToParts(d).map((x) => [x.type, x.value]));
  const g = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'short' }).formatToParts(d).map((x) => [x.type, x.value]));
  return { key: `${p.year}-${p.month}-${p.day}`, label: `${p.weekday} ${g.day} ${g.month}` };
}
const stamp = (tz, d) => new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(d);

function compute({ plan, rows, queued, goal, m }) {
  const now = Date.now();
  const n = rows.length;
  const mature = rows.filter((r) => now - new Date(r.sent_at).getTime() >= MATURE_H * 3600e3);
  const s = {
    sent: n,
    opened: rows.filter(opened).length,
    replied: rows.filter((r) => r.replied_at).length,
    positive: rows.filter((r) => r.positive).length,
    bounced: rows.filter((r) => r.bounced_at).length,
    booked: rows.filter(booked).length,
    gifts: rows.filter(gift).length,
    queued,
    goal,
    mature: mature.length,
  };
  s.open_pct = pct(s.opened, n); s.reply_pct = pct(s.replied, n); s.positive_pct = pct(s.positive, n); s.bounce_pct = pct(s.bounced, n);
  const mm = mature.length;
  const judge = mm >= MIN_JUDGE;
  const mo = pct(mature.filter(opened).length, mm), mr = pct(mature.filter((r) => r.replied_at).length, mm);
  // Status per metric against the gold standard. Bounces arrive within minutes, so they are judged on everything sent.
  s.status = {
    open: !judge ? 'early' : mo >= GOLD.open ? 'good' : 'below',
    reply: !judge ? 'early' : mr >= GOLD.reply ? 'good' : 'below',
    bounce: n < MIN_JUDGE ? 'early' : s.bounce_pct < GOLD.bounce ? 'good' : 'below',
  };
  s.judged = { open: mo, reply: mr, n: mm };

  // Verdict: one plain sentence (two at most).
  const parts = [];
  if (!n) parts.push('Nothing has gone out yet.');
  else if (!judge) parts.push(`Too early to judge replies: ${mm ? `only ${mm} of ${n}` : `none of the ${n}`} invites ${mm === 1 ? 'is' : 'are'} a full day old yet.`);
  else {
    const good = [], bad = [];
    (s.status.open === 'good' ? good : bad).push(`opens ${fmtPct(mo)}`);
    (s.status.reply === 'good' ? good : bad).push(`replies ${fmtPct(mr)}`);
    parts.push(bad.length ? `Below the gold standard on ${bad.join(' and ')}${good.length ? `; ${good.join(' and ')} on target` : ''}.` : `At the gold standard: ${good.join(', ')}.`);
  }
  if (n) parts.push(s.bounced ? `${s.bounced} bounced (${fmtPct(s.bounce_pct)}${s.bounce_pct >= GOLD.bounce ? ', over the 1% limit' : ''}).` : 'No bounces so far.');
  if (n) parts.push(`${s.booked} of ${goal} calls booked.`);
  s.verdict = parts.join(' ');

  // Per day in the sending time zone.
  const byDay = new Map();
  for (const r of rows) {
    const d = localDate(plan.tz, new Date(r.sent_at));
    if (!byDay.has(d.key)) byDay.set(d.key, { label: d.label, rs: [] });
    byDay.get(d.key).rs.push(r);
  }
  const agg = (label, rs) => ({ label, sent: rs.length, opened: rs.filter(opened).length, replied: rs.filter((r) => r.replied_at).length,
    positive: rs.filter((r) => r.positive).length, bounced: rs.filter((r) => r.bounced_at).length, booked: rs.filter(booked).length });
  s.days = [...byDay.keys()].sort().map((k) => agg(byDay.get(k).label, byDay.get(k).rs));
  s.total = agg('Total', rows);

  const thread = (r) => (r.gmail_thread_id ? gmailMessageUrl(m.email, r.rfc_message_id, r.gmail_thread_id) : null);
  const li = (r) => (r.linkedin ? (/^https?:/.test(r.linkedin) ? r.linkedin : `https://${r.linkedin}`) : null);
  const person = (r) => ({ name: r.name || '(no name)', title: r.title || '', company: r.company || '', gmail: thread(r), linkedin: li(r),
    opens: Number(r.open_count || r.invite_opens || 0), snippet: r.reply_snippet || '', positive: !!r.positive, stage: r.stage, sent_at: r.sent_at, replied_at: r.replied_at });
  s.repliers = rows.filter((r) => r.replied_at || booked(r)).sort((a, b) => new Date(b.replied_at || 0) - new Date(a.replied_at || 0)).map(person);
  s.openers = rows.filter((r) => opened(r) && !r.replied_at && !booked(r)).sort((a, b) => (b.open_count || 0) - (a.open_count || 0)).map(person);

  // Queue left: working days at the current daily limit.
  s.daily_limit = plan.daily_limit;
  s.days_left = plan.daily_limit ? Math.ceil(queued / plan.daily_limit) : null;
  s.plan_line = plan.state === 'paused' ? `Sending is paused: ${plan.reason || 'no reason recorded'}.`
    : plan.state === 'held' ? `Holding at ${plan.daily_limit} a day until the numbers improve.`
    : `Sending up to ${plan.daily_limit} a day, weekdays ${plan.window_start}am to ${plan.window_end - 12}pm US Eastern.`;
  s.read_at = new Date();
  s.tz = plan.tz;
  return s;
}

// ---------- render ----------
// Layout matches the OpenLot daily email Jeff liked (17 Dec 2026, ~/clients/openlot/tools/daily-report/render.py):
// white page, 600px, inline CSS only, verdict box first, plain h2 sections with a muted intro line, tables of at most
// 4 columns, colour only on verdict cells and always with an arrow + word, numbered notes and a numbered links list.
const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const FONT = "-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const INK = '#1f2328', MUTED = '#57606a', RULE = '#d0d7de', LINK = '#0969da';
const GOOD = 'background:#dafbe1;color:#1a7f37', BAD = 'background:#ffebe9;color:#cf222e';

const dayLabel = (tz, d) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short' }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.day} ${p.month}`;
};
const clock = (tz, d) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }).format(d).replace(/\s?([ap])m$/i, '$1m');

class Notes { constructor() { this.items = []; } ref(t) { if (!this.items.includes(t)) this.items.push(t); return this.items.indexOf(t) + 1; } }

const h2 = (t) => `<tr><td style="padding:28px 0 4px;font-size:18px;line-height:24px;font-weight:600;color:${INK}">${esc(t)}</td></tr>`;
const intro = (t, sup) => `<tr><td style="font-size:14px;line-height:20px;color:${MUTED};padding:0 0 8px">${esc(t)}${sup ? `<sup>${sup}</sup>` : ''}</td></tr>`;
const para = (t, size = 15) => `<tr><td style="font-size:${size}px;line-height:22px;padding:4px 0">${t}</td></tr>`;
const rule = () => `<tr><td style="padding:24px 0 0;border-bottom:1px solid ${RULE}"></td></tr>`;
const a = (href, text) => `<a href="${esc(href)}" style="color:${LINK}">${esc(text)}</a>`;
const proof = (pairs) => para('Proof: ' + pairs.map(([l, u]) => a(u, l)).join(' · '), 14);

// cells: string, or [text, style], or {html} for pre-built markup
function table(head, rows) {
  const th = head.map((h, i) => `<th align="${i ? 'right' : 'left'}" style="padding:8px 6px;font-size:13px;font-weight:600;color:${MUTED};border-bottom:1px solid ${RULE}">${esc(h)}</th>`).join('');
  const tb = rows.map((r) => `<tr>${r.map((c, i) => {
    const [t, st] = Array.isArray(c) ? c : [c, ''];
    const inner = t && typeof t === 'object' ? t.html : esc(t);
    return `<td align="${i ? 'right' : 'left'}" valign="top" style="padding:8px 6px;font-size:15px;line-height:21px;border-bottom:1px solid #eaeef2;${st}">${inner}</td>`;
  }).join('')}</tr>`).join('');
  return `<tr><td><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%"><tr>${th}</tr>${tb}</table></td></tr>`;
}
const cellText = (c) => (Array.isArray(c) ? c[0] : c && typeof c === 'object' ? c.text : c);

// Verdict cell against the gold standard: arrow + word, coloured only once there is enough to judge.
function goldCell(status, aboveIsGood) {
  if (status === 'early') return 'Too early';
  if (status === 'good') return [`${aboveIsGood ? '▲' : '▼'} on target`, GOOD];
  return [`${aboveIsGood ? '▼' : '▲'} off target`, BAD];
}
const n_of = (a, b) => `${fmtPct(pct(a, b))} (${a} of ${b})`;

function subjectFor(s, mode) {
  const d = dayLabel(s.tz, s.read_at);
  const judge = s.status.open === 'early' ? 'too early to judge' : s.status.open === 'good' && s.status.reply === 'good' ? 'at gold standard' : 'below gold standard';
  const base = `Lobster outreach ${d}: ${s.booked} of ${s.goal} calls booked, ${s.sent} sent, ${judge}`;
  return mode === 'sample' ? `[SAMPLE for QA] ${base}` : base;
}

function build(s, { sample, to, cc }) {
  const N = new Notes(), links = [];
  const L = (label, url) => { links.push([label, url]); return links.length; };
  const H = [], T = [];
  const d = dayLabel(s.tz, s.read_at);
  const nJudge = N.ref(`Gold standard: 60% open, 10% reply, under 1% bounce. Opens and replies are judged only on invites at least a day old, and only once ${MIN_JUDGE} of them are; until then the verdict says "Too early". Bounces arrive within minutes, so they are judged on everything sent once ${MIN_JUDGE} have gone.`);
  const nOpen = N.ref('Opens are approximate. Apple Mail loads every tracking image (so some "opens" are not people), and some apps block the image (so some real opens are missed). Replies and bounces are exact: they are read from the sending Gmail.');
  const nGmail = () => N.ref('Gmail links open in the jeff@nitrosend.com mailbox that sent the invites.');

  // ---- top line (sample only) + date line + verdict box ----
  if (sample) {
    const t = `SAMPLE for QA. Only you got this. Will go to: Jeff, cc ${cc.join(', ')}.`;
    H.push(`<tr><td style="font-size:14px;line-height:20px;color:${INK};padding:0 0 12px"><b>SAMPLE for QA.</b> Only you got this. Will go to: Jeff, cc ${cc.map(esc).join(', ')}.</td></tr>`);
    T.push(t, '');
  }
  H.push(`<tr><td style="font-size:13px;color:${MUTED};padding:0 0 8px">${esc(d)} · Nitrosend Lobster ICP outreach</td></tr>`);
  T.push(`${d} · Nitrosend Lobster ICP outreach`, '');
  const v1 = `Lobster outreach: ${s.booked} of ${s.goal} calls booked.`;
  const v2 = s.verdict.replace(/\s*\d+ of \d+ calls booked\.$/, '');
  const v3 = `${s.sent} invites sent, ${s.opened} opened, ${s.replied} ${s.replied === 1 ? 'reply' : 'replies'}, ${s.bounced} bounced. ${s.gifts} of ${s.goal} gift cards sent. ${s.queued} people left in the queue${s.days_left ? `, about ${s.days_left} more working ${s.days_left === 1 ? 'day' : 'days'}` : ''}.`;
  H.push(`<tr><td style="background:#f6f8fa;border:1px solid ${RULE};padding:14px 16px;font-size:16px;line-height:24px;color:${INK}">`
    + `<p style="margin:0 0 8px"><b>${esc(v1)}</b></p><p style="margin:0 0 8px">${esc(v2)}<sup>${nJudge}</sup></p><p style="margin:0 0 8px">${esc(v3)}</p>`
    + `<p style="margin:0;font-size:14px">Proof: ${a(BOARD, 'Notion board')}</p></td></tr>`);
  const kB = L('Notion board (every person and stage)', BOARD);
  T.push(v1, `${v2} [${nJudge}]`, v3, `Proof: Notion board [S${kB}]`, '');

  // ---- gold standard ----
  H.push(h2('How the invites are doing against the gold standard')); T.push('HOW THE INVITES ARE DOING AGAINST THE GOLD STANDARD');
  const it = `All ${s.sent} invites sent so far. ${s.judged.n} of them are a day old.`;
  H.push(intro(it, nJudge)); T.push(`  ${it} [${nJudge}]`);
  const gRows = [
    [{ html: `Opened (approx.)<sup>${nOpen}</sup>`, text: 'Opened (approx.)' }, n_of(s.opened, s.sent), '60% or more', goldCell(s.status.open, true)],
    ['Replied', n_of(s.replied, s.sent), '10% or more', goldCell(s.status.reply, true)],
    ['Said yes to a call', n_of(s.positive, s.sent), '', ''],
    ['Bounced', n_of(s.bounced, s.sent), 'under 1%', goldCell(s.status.bounce, false)],
  ];
  H.push(table(['Invites', 'Now', 'Gold standard', 'Verdict'], gRows));
  for (const r of gRows) T.push(`  ${cellText(r[0])}: ${r[1]}${r[2] ? `, gold ${r[2]}, ${cellText(r[3]).replace(/^[▲▼] /, '')}` : ''}`);
  T.push('');

  // ---- calls, gift cards, queue ----
  H.push(h2('Calls, gift cards and the queue')); T.push('CALLS, GIFT CARDS AND THE QUEUE');
  H.push(intro(`Goal: ${s.goal} calls, each paid with a gift card after the call (the A$1k budget).`));
  T.push(`  Goal: ${s.goal} calls, each paid with a gift card after the call (the A$1k budget).`);
  const cRows = [
    ['Calls booked', String(s.booked), String(s.goal), s.booked >= s.goal ? ['▲ goal met', GOOD] : `${s.goal - s.booked} to go`],
    ['Gift cards sent', String(s.gifts), String(s.goal), s.gifts >= s.goal ? ['▲ goal met', GOOD] : `${s.goal - s.gifts} to go`],
    ['People left in the queue', String(s.queued), '', s.days_left ? `about ${s.days_left} working ${s.days_left === 1 ? 'day' : 'days'}` : 'queue empty'],
  ];
  H.push(table(['', 'Done', 'Goal', 'Left'], cRows));
  for (const r of cRows) T.push(`  ${r[0]}: ${r[1]}${r[2] ? ` of ${r[2]}` : ''}, ${cellText(r[3]).replace(/^▲ /, '')}`);
  H.push(para(esc(s.plan_line), 14)); T.push('  ' + s.plan_line, '');

  // ---- by day (two 4-column tables) ----
  H.push(h2('By day')); T.push('BY DAY');
  if (s.days.length) {
    H.push(intro("US Eastern days. Percentages are of that day's invites.", nOpen));
    T.push(`  US Eastern days. Percentages are of that day's invites. [${nOpen}]`);
    const days = [...s.days, ...(s.days.length > 1 ? [s.total] : [])];
    const pc = (x, n) => (n ? `${x} (${fmtPct(pct(x, n))})` : String(x));
    const bold = (r, i) => (i === s.days.length ? r.map((c) => [cellText(c), 'font-weight:600']) : r);
    H.push(table(['Day', 'Sent', 'Opened', 'Replied'], days.map((x, i) => bold([x.label, String(x.sent), pc(x.opened, x.sent), pc(x.replied, x.sent)], i))));
    H.push(table(['Day', 'Said yes', 'Bounced', 'Calls booked'], days.map((x, i) => bold([x.label, String(x.positive), pc(x.bounced, x.sent), String(x.booked)], i))));
    T.push('  Day: sent / opened / replied / said yes / bounced / calls booked');
    for (const x of days) T.push(`  ${x.label}: ${x.sent} / ${x.opened} / ${x.replied} / ${x.positive} / ${x.bounced} / ${x.booked}`);
  } else { H.push(para('Nothing sent yet.')); T.push('  Nothing sent yet.'); }
  T.push('');

  // ---- people ----
  const who = (p) => ({ html: `<b>${esc(p.name)}</b>${[p.title, p.company].filter(Boolean).length ? `<br><span style="font-size:13px;color:${MUTED}">${esc([p.title, p.company].filter(Boolean).join(', '))}</span>` : ''}`
    + (p.snippet ? `<br><span style="font-size:13px;color:${INK}"><i>"${esc(p.snippet.slice(0, 160))}${p.snippet.length > 160 ? '...' : ''}"</i></span>` : ''), text: p.name });
  const lk = (p) => ({ html: [p.gmail && a(p.gmail, 'Gmail'), p.linkedin && a(p.linkedin, 'LinkedIn')].filter(Boolean).join('<br>') || 'n/a', text: '' });
  const pText = (p, st) => [`  - ${p.name}${[p.title, p.company].filter(Boolean).length ? `, ${[p.title, p.company].filter(Boolean).join(', ')}` : ''}: ${st}`,
    p.snippet ? `    "${p.snippet.slice(0, 160)}"` : '', p.gmail ? `    Gmail: ${p.gmail}` : '', p.linkedin ? `    LinkedIn: ${p.linkedin}` : ''].filter(Boolean).join('\n');

  H.push(h2(`Who replied or booked (${s.repliers.length})`)); T.push(`WHO REPLIED OR BOOKED (${s.repliers.length})`);
  if (s.repliers.length) {
    const g = nGmail(); H.push(intro('Newest reply first.', g)); T.push(`  Newest reply first. [${g}]`);
    const st = (p) => (BOOKED.includes(p.stage) ? [p.stage, GOOD] : p.positive ? ['Said yes', GOOD] : 'Replied');
    H.push(table(['Person', 'Status', 'Links'], s.repliers.map((p) => [who(p), st(p), lk(p)])));
    for (const p of s.repliers) T.push(pText(p, cellText(st(p))));
  } else { H.push(para('No replies yet.')); T.push('  No replies yet.'); }
  T.push('');

  H.push(h2(`Who opened, no reply yet (${s.openers.length})`)); T.push(`WHO OPENED, NO REPLY YET (${s.openers.length})`);
  if (s.openers.length) {
    const g = nGmail(); H.push(intro('Most opens first. Opens are approximate.', `${nOpen},${g}`)); T.push(`  Most opens first. Opens are approximate. [${nOpen}, ${g}]`);
    const op = (p) => (p.opens > 1 ? `${p.opens} times` : 'once');
    H.push(table(['Person', 'Opened', 'Links'], s.openers.map((p) => [who(p), op(p), lk(p)])));
    for (const p of s.openers) T.push(pText(p, `opened ${op(p)}`));
  } else { H.push(para('No opens yet.')); T.push('  No opens yet.'); }
  T.push('');
  H.push(rule());

  // ---- notes + links ----
  N.ref(`Read ${clock('Australia/Sydney', s.read_at)} Sydney (${clock(s.tz, s.read_at)} US Eastern). Invites go from jeff@nitrosend.com.`);
  H.push(h2('Notes'));
  H.push(para(`<ol style="margin:0;padding-left:20px;font-size:13px;line-height:19px;color:${MUTED}">${N.items.map((x) => `<li style="margin:0 0 6px">${esc(x)}</li>`).join('')}</ol>`));
  T.push('NOTES', ...N.items.map((x, i) => `  [${i + 1}] ${x}`), '');
  H.push(h2('Links'));
  H.push(para(`<ol style="margin:0;padding-left:20px;font-size:13px;line-height:19px">${links.map(([l, u]) => `<li style="margin:0 0 4px">${a(u, l)}</li>`).join('')}</ol>`));
  T.push('LINKS', ...links.map(([l, u], i) => `  [S${i + 1}] ${l}: ${u}`));

  const pre = `${v1} ${s.sent} sent, ${s.opened} opened, ${s.replied} ${s.replied === 1 ? 'reply' : 'replies'}, ${s.bounced} bounced.`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>`
    + `<body style="margin:0;padding:0;background:#ffffff"><div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${esc(pre)}${'&#8204;&nbsp;'.repeat(40)}</div>`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:16px">`
    + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;font-family:${FONT};color:${INK}">`
    + H.join('') + '</table></td></tr></table></body></html>';
  return { html, text: T.join('\n') + '\n' };
}

// ---------- send (Nitrosend, same path as the OpenLot daily email) ----------
// POST https://api.nitrosend.com/v1/my/messages with the thatsheaps account secret key from ~/.claude-secrets/nitrosend.json,
// From Jeff Deutsch <jeff@thatsheaps.com>, html + plain-text body. Then polls GET /v1/my/messages/{id} for the status.
const NS = JSON.parse(fs.readFileSync(`${S}/nitrosend.json`, 'utf8'));
async function nsFetch(p, opts = {}) {
  const r = await fetch(NS.base_url + p, { ...opts, headers: { Authorization: `Bearer ${NS.secret_key}`, 'Content-Type': 'application/json' } });
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch { j = { raw: t.slice(0, 400) }; }
  if (!r.ok) throw new Error(`Nitrosend ${r.status}: ${t.slice(0, 400)}`);
  return j;
}

async function send({ to, cc, subject, text, html, key }) {
  const payload = { channel: 'email', to, subject, body: text, html, from: FROM, idempotency_key: key };
  if (cc?.length) payload.cc = cc;
  if (MODE === 'sample') {
    // Hard guard: the sample goes to Jeff only (checked on the payload fields, not the body text, which names George and Edward).
    if (payload.to !== SAMPLE_TO || 'cc' in payload || 'bcc' in payload) throw new Error('sample guard: refusing, recipients are not Jeff only');
  }
  const r = await nsFetch('/v1/my/messages', { method: 'POST', body: JSON.stringify(payload) });
  const id = r.id ?? r.data?.id ?? r.message?.id;
  let st = r;
  for (let i = 0; i < 12 && id; i++) {
    st = await nsFetch(`/v1/my/messages/${id}`);
    const status = st.status ?? st.data?.status ?? st.message?.status;
    if (status && !['queued', 'pending', 'accepted', 'processing', 'sending'].includes(status)) break;
    await new Promise((res) => setTimeout(res, 5000));
  }
  return { id, status: st.status ?? st.data?.status ?? st.message?.status, raw: st };
}

// ---------- main ----------
const d = await load();
const s = compute(d);
const out = process.env.OUT_DIR || path.join(os.tmpdir(), 'lobster-outreach-report');
fs.mkdirSync(out, { recursive: true });

if (MODE === 'daily' && !DAILY_ENABLED) {
  console.log('Daily send is disabled. Set LOBSTER_REPORT_DAILY=1 to enable it (Jeff decides). Nothing sent.');
  process.exit(0);
}

const sample = MODE === 'sample';
const { html, text } = build(s, { sample, to: sample ? SAMPLE_TO : TO, cc: CC });
const subject = subjectFor(s, MODE);
fs.writeFileSync(path.join(out, 'report.html'), html);
fs.writeFileSync(path.join(out, 'report.txt'), `Subject: ${subject}\n\n${text}`);
console.log(JSON.stringify({ mode: MODE, subject, sent: s.sent, open_pct: s.open_pct, replied: s.replied, mature: s.mature, status: s.status, out }, null, 1));

if (MODE === 'sample') {
  const r = await send({ to: SAMPLE_TO, subject, text, html, key: `lobster-outreach-report-sample-${Date.now()}` });
  await logEvent(USER_ID, 'outreach_report', { mode: 'sample', to: SAMPLE_TO, via: 'nitrosend', ns_id: r.id, status: r.status });
  console.log(JSON.stringify({ sent: true, nitrosend_id: r.id, status: r.status }, null, 1));
} else if (MODE === 'daily') {
  const today = localDate(s.tz, s.read_at).key;
  const dup = await sql`SELECT 1 FROM lobster_events WHERE user_id = ${USER_ID} AND kind = 'outreach_report' AND detail->>'mode' = 'daily' AND detail->>'date' = ${today} LIMIT 1`;
  if (dup.length) { console.log(`Already sent for ${today}.`); process.exit(0); }
  const r = await send({ to: TO, cc: CC, subject, text, html, key: `lobster-outreach-report-daily-${today}` });
  await logEvent(USER_ID, 'outreach_report', { mode: 'daily', date: today, to: TO, cc: CC, via: 'nitrosend', ns_id: r.id, status: r.status });
  console.log(JSON.stringify({ sent: true, nitrosend_id: r.id, status: r.status }, null, 1));
}
