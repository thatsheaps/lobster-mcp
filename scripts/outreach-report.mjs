// Lobster ICP outreach stats email for Jeff's Nitrosend campaign (Jeff, 17 Dec 2026).
// Reads live numbers for lobster_users id 44 (sender mailbox id 2, jeff@nitrosend.com) and builds an
// email-safe HTML report plus a plain-text twin.
//
// Modes:
//   node scripts/outreach-report.mjs            dry run: writes report.html / report.txt to OUT_DIR (default $TMPDIR/lobster-outreach-report), sends nothing
//   node scripts/outreach-report.mjs --sample   sends ONE copy to jeff@nitrosend.com only, subject starts "[SAMPLE for QA]", no Cc
//   node scripts/outreach-report.mjs --daily    the recurring send (To Jeff, Cc George + Edward). DISABLED: refuses unless
//                                               LOBSTER_REPORT_DAILY=1 is set. Nothing schedules it.
// Secrets: DATABASE_URL from ~/.claude-secrets/neon-nitrosend.json, ENC_KEY from ~/.claude-secrets/lobster-mcp.json.
import fs from 'fs';
import os from 'os';
import path from 'path';

const S = `${os.homedir()}/.claude-secrets`;
process.env.DATABASE_URL ||= JSON.parse(fs.readFileSync(`${S}/neon-nitrosend.json`, 'utf8')).DATABASE_URL;
process.env.ENC_KEY ||= JSON.parse(fs.readFileSync(`${S}/lobster-mcp.json`, 'utf8')).ENC_KEY;
const { sql, logEvent } = await import('../lib/db.js');
const { gapi, gmailMessageUrl } = await import('../lib/gmail.js');

const USER_ID = 44;
const MAILBOX_ID = 2;
const SENDER = 'jeff@nitrosend.com';
const TO = 'jeff@nitrosend.com';
const CC = ['george@nitrosend.com', 'edward@nitrosend.com']; // from the Notion board share list (RESULT 15 Dec)
const DAILY_ENABLED = process.env.LOBSTER_REPORT_DAILY === '1'; // off by default (Jeff, 17 Dec)
const GOLD = { open: 60, reply: 10, bounce: 1 };
const MATURE_H = 24; // judge rates only on invites at least a day old, as the drip throttle does
const MIN_JUDGE = 10; // and only once at least this many have matured
const BOARD = 'https://app.notion.com/p/437c52cac9b081d6b799cc3b08af20c4';
const ACCENT = '#ff4d00';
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
  return { key: `${p.year}-${p.month}-${p.day}`, label: `${p.weekday} ${new Intl.DateTimeFormat('en-US', { timeZone: tz, month: 'short', day: 'numeric' }).format(d)}` };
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
const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const INK = '#1a1a1a', MUTED = '#6b6b6b', LINE = '#ececec', BG = '#f6f5f3';
const PILL = { good: ['#e7f6ec', '#1f7a3d', 'On target'], below: ['#fff1e8', '#b23c00', 'Below gold'], early: ['#f0f0f0', '#6b6b6b', 'Too early'], none: ['#f0f0f0', '#6b6b6b', ''] };

function pill(kind, text) {
  const [bg, fg, def] = PILL[kind] || PILL.none;
  const t = text || def;
  if (!t) return '';
  return `<span style="display:inline-block;padding:2px 8px;border-radius:10px;background:${bg};color:${fg};font-size:11px;font-weight:600;line-height:16px;">${esc(t)}</span>`;
}

function tile(value, label, note, status, statusText) {
  return `<td class="tile" width="50%" valign="top" style="padding:6px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid ${LINE};border-radius:8px;background:#ffffff;">
    <tr><td style="padding:14px 16px;font-family:${FONT};">
      <div style="font-size:12px;color:${MUTED};text-transform:uppercase;letter-spacing:.5px;font-weight:600;">${esc(label)}</div>
      <div style="font-size:30px;line-height:36px;font-weight:700;color:${INK};padding:4px 0 2px;">${esc(value)}</div>
      <div style="font-size:12px;line-height:17px;color:${MUTED};padding-bottom:6px;">${esc(note)}</div>
      ${pill(status, statusText)}
    </td></tr>
  </table>
</td>`;
}

function link(href, text) {
  return href ? `<a href="${esc(href)}" style="color:${ACCENT};text-decoration:none;font-weight:600;">${esc(text)}</a>` : '';
}

function personRow(p, extra) {
  const meta = [p.title, p.company].filter(Boolean).join(', ');
  const links = [link(p.gmail, 'Gmail thread'), link(p.linkedin, 'LinkedIn')].filter(Boolean).join(' &nbsp;·&nbsp; ');
  return `<tr><td style="padding:10px 0;border-top:1px solid ${LINE};font-family:${FONT};">
  <div style="font-size:14px;line-height:20px;color:${INK};font-weight:600;">${esc(p.name)} ${extra || ''}</div>
  ${meta ? `<div style="font-size:13px;line-height:18px;color:${MUTED};">${esc(meta)}</div>` : ''}
  ${p.snippet ? `<div style="font-size:13px;line-height:18px;color:${INK};padding-top:4px;font-style:italic;">"${esc(p.snippet.slice(0, 160))}${p.snippet.length > 160 ? '...' : ''}"</div>` : ''}
  ${links ? `<div style="font-size:12px;line-height:18px;padding-top:4px;">${links}</div>` : ''}
</td></tr>`;
}

function section(title, inner, sub) {
  return `<tr><td style="padding:24px 24px 0;font-family:${FONT};">
  <div style="font-size:16px;line-height:22px;font-weight:700;color:${INK};">${esc(title)}</div>
  ${sub ? `<div style="font-size:12px;line-height:17px;color:${MUTED};padding-top:2px;">${esc(sub)}</div>` : ''}
  <div style="padding-top:8px;">${inner}</div>
</td></tr>`;
}

const none = (t) => `<div style="font-family:${FONT};font-size:13px;line-height:18px;color:${MUTED};padding:10px 0;border-top:1px solid ${LINE};">${esc(t)}</div>`;

function subjectFor(s, mode) {
  const d = new Intl.DateTimeFormat('en-US', { timeZone: s.tz, month: 'short', day: 'numeric' }).format(s.read_at);
  const base = `Lobster ICP outreach: ${d}: ${s.sent} sent, ${Math.round(s.open_pct)}% open, ${s.replied} ${s.replied === 1 ? 'reply' : 'replies'}`;
  return mode === 'sample' ? `[SAMPLE for QA] ${base}` : base;
}

function renderHtml(s, { banner } = {}) {
  const th = (t, align = 'right') => `<th style="padding:8px 4px;font-family:${FONT};font-size:11px;line-height:14px;color:${MUTED};text-transform:uppercase;letter-spacing:.3px;font-weight:600;text-align:${align};border-bottom:1px solid ${LINE};">${t}</th>`;
  const td = (v, n, bold, align = 'right') => `<td style="padding:8px 4px;font-family:${FONT};font-size:13px;line-height:17px;color:${INK};text-align:${align};${bold ? 'font-weight:700;' : ''}border-bottom:1px solid ${LINE};">${esc(v)}${n != null ? `<br><span style="font-size:11px;color:${MUTED};font-weight:400;">${fmtPct(n)}</span>` : ''}</td>`;
  const dayRow = (d, bold) => `<tr>${td(d.label, null, bold, 'left')}${td(d.sent, null, bold)}${td(d.opened, pct(d.opened, d.sent), bold)}${td(d.replied, pct(d.replied, d.sent), bold)}${td(d.positive, null, bold)}${td(d.bounced, pct(d.bounced, d.sent), bold)}${td(d.booked, null, bold)}</tr>`;
  const table = s.days.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">
  <tr>${th('Day', 'left')}${th('Sent')}${th('Opened')}${th('Replied')}${th('Yes')}${th('Bounced')}${th('Booked')}</tr>
  ${s.days.map((d) => dayRow(d)).join('')}${s.days.length > 1 ? dayRow(s.total, true) : ''}
</table>` : none('Nothing sent yet.');

  const replied = s.repliers.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${s.repliers.map((p) => personRow(p,
    BOOKED.includes(p.stage) ? pill('good', p.stage) : p.positive ? pill('good', 'Said yes') : pill('none', 'Replied'))).join('')}</table>` : none('No replies yet.');
  const openers = s.openers.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${s.openers.map((p) => personRow(p,
    `<span style="font-size:12px;color:${MUTED};font-weight:400;">${p.opens > 1 ? `opened ${p.opens} times` : 'opened'}</span>`)).join('')}</table>` : none('No opens yet.');

  const tOpen = s.status.open === 'early' ? 'Too early' : s.status.open === 'good' ? 'On target' : 'Below gold';
  const tiles = [
    [tile(s.sent, 'Sent', `${s.queued} still in the queue`, 'none'), tile(fmtPct(s.open_pct), 'Opened (approx.)', `${s.opened} people. Gold standard 60%`, s.status.open, tOpen)],
    [tile(fmtPct(s.reply_pct), 'Replied', `${s.replied} people. Gold standard 10%`, s.status.reply), tile(fmtPct(s.positive_pct), 'Positive replies', `${s.positive} said yes to a call`, 'none')],
    [tile(fmtPct(s.bounce_pct), 'Bounced', `${s.bounced} people. Gold standard under 1%`, s.status.bounce), tile(`${s.booked} of ${s.goal}`, 'Calls booked', `Goal: ${s.goal} calls (the A$1k gift card budget)`, s.booked >= s.goal ? 'good' : 'none', s.booked >= s.goal ? 'Goal met' : '')],
    [tile(`${s.gifts} of ${s.goal}`, 'Gift cards sent', 'Sent after each call is done', 'none'), tile(s.queued, 'Queue left', s.days_left ? `About ${s.days_left} more working ${s.days_left === 1 ? 'day' : 'days'} at ${s.daily_limit} a day` : 'Queue is empty', 'none')],
  ].map((r) => `<tr>${r.join('')}</tr>`).join('');

  const readEt = stamp(s.tz, s.read_at), readSyd = stamp('Australia/Sydney', s.read_at);
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="x-apple-disable-message-reformatting">
<title>Lobster ICP outreach</title>
<style>@media only screen and (max-width:620px){.wrap{width:100% !important}.tile{display:block !important;width:100% !important;box-sizing:border-box}}</style>
</head>
<body style="margin:0;padding:0;background:${BG};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${BG};"><tr><td align="center" style="padding:16px 8px;">
<table role="presentation" class="wrap" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:10px;overflow:hidden;">
  <tr><td style="height:4px;line-height:4px;font-size:0;background:${ACCENT};">&nbsp;</td></tr>
  ${banner ? `<tr><td style="padding:12px 24px;background:#fff6ec;border-bottom:1px solid #ffd9bf;font-family:${FONT};font-size:13px;line-height:19px;color:#7a2e00;">${banner}</td></tr>` : ''}
  <tr><td style="padding:22px 24px 4px;font-family:${FONT};">
    <div style="font-size:12px;letter-spacing:1px;text-transform:uppercase;color:${ACCENT};font-weight:700;">Nitrosend · Lobster ICP outreach</div>
    <div style="font-size:22px;line-height:28px;font-weight:700;color:${INK};padding-top:6px;">Paid customer-research calls with our exact buyer</div>
    <div style="font-size:13px;line-height:19px;color:${MUTED};padding-top:6px;">Status as of ${esc(readEt)} (${esc(readSyd)}). Sent from jeff@nitrosend.com.</div>
  </td></tr>
  <tr><td style="padding:14px 24px 6px;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
      <td style="border-left:3px solid ${ACCENT};padding:10px 14px;background:#fafafa;font-family:${FONT};font-size:15px;line-height:22px;color:${INK};">${esc(s.verdict)}</td>
    </tr></table>
  </td></tr>
  <tr><td style="padding:8px 18px 0;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${tiles}</table>
  </td></tr>
  <tr><td style="padding:6px 24px 0;font-family:${FONT};font-size:12px;line-height:17px;color:${MUTED};">Gold standard: 60% open, 10% reply, under 1% bounce. Opens and replies are judged only on invites at least a day old. ${esc(s.plan_line)}</td></tr>
  ${section('By day', table, 'US Eastern days. Percentages are of that day\'s sends.')}
  ${section(`Replied or booked (${s.repliers.length})`, replied)}
  ${section(`Opened, no reply yet (${s.openers.length})`, openers)}
  <tr><td style="padding:24px 24px 4px;" align="left">
    <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td style="border-radius:6px;background:${ACCENT};">
      <a href="${BOARD}" style="display:inline-block;padding:11px 20px;font-family:${FONT};font-size:14px;font-weight:700;color:#ffffff;text-decoration:none;">Open the Notion board</a>
    </td></tr></table>
  </td></tr>
  <tr><td style="padding:16px 24px 22px;font-family:${FONT};font-size:11px;line-height:16px;color:#9a9a9a;">Opens are approximate: Apple Mail loads every tracking image, and some apps block it. Replies and bounces are read from the sending Gmail. Gmail thread links open in jeff@nitrosend.com.</td></tr>
</table>
</td></tr></table>
</body></html>`;
}

function renderText(s, { banner } = {}) {
  const L = [];
  if (banner) L.push(banner, '');
  L.push('NITROSEND: LOBSTER ICP OUTREACH', `Status as of ${stamp(s.tz, s.read_at)} (${stamp('Australia/Sydney', s.read_at)})`, '', s.verdict, '');
  const st = (k) => ({ good: 'on target', below: 'below gold', early: 'too early to judge' }[k]);
  L.push(`Sent: ${s.sent}`,
    `Opened (approx.): ${fmtPct(s.open_pct)} (${s.opened}). Gold 60%: ${st(s.status.open)}`,
    `Replied: ${fmtPct(s.reply_pct)} (${s.replied}). Gold 10%: ${st(s.status.reply)}`,
    `Positive replies: ${fmtPct(s.positive_pct)} (${s.positive})`,
    `Bounced: ${fmtPct(s.bounce_pct)} (${s.bounced}). Gold under 1%: ${st(s.status.bounce)}`,
    `Calls booked: ${s.booked} of ${s.goal}`,
    `Gift cards sent: ${s.gifts} of ${s.goal}`,
    `Queue left: ${s.queued}${s.days_left ? ` (about ${s.days_left} more working days at ${s.daily_limit} a day)` : ''}`,
    s.plan_line, '');
  L.push('BY DAY (US Eastern): sent / opened / replied / yes / bounced / booked');
  for (const d of [...s.days, ...(s.days.length > 1 ? [s.total] : [])]) L.push(`${d.label}: ${d.sent} / ${d.opened} / ${d.replied} / ${d.positive} / ${d.bounced} / ${d.booked}`);
  const ppl = (p) => [`- ${p.name}${[p.title, p.company].filter(Boolean).length ? `, ${[p.title, p.company].filter(Boolean).join(', ')}` : ''}`,
    p.gmail ? `  Gmail: ${p.gmail}` : '', p.linkedin ? `  LinkedIn: ${p.linkedin}` : ''].filter(Boolean).join('\n');
  L.push('', `REPLIED OR BOOKED (${s.repliers.length})`, s.repliers.length ? s.repliers.map(ppl).join('\n') : 'No replies yet.');
  L.push('', `OPENED, NO REPLY YET (${s.openers.length})`, s.openers.length ? s.openers.map(ppl).join('\n') : 'No opens yet.');
  L.push('', `Notion board: ${BOARD}`, '', 'Opens are approximate: Apple Mail loads every tracking image, and some apps block it.');
  return L.join('\n');
}

// ---------- send ----------
const encWord = (v) => (/^[\x20-\x7e]*$/.test(v) ? v : `=?UTF-8?B?${Buffer.from(v, 'utf8').toString('base64')}?=`);
function mime({ from, to, cc, subject, text, html }) {
  const b = 'rep' + Math.random().toString(36).slice(2);
  const head = [`From: ${from}`, `To: ${to}`, ...(cc?.length ? [`Cc: ${cc.join(', ')}`] : []), `Subject: ${encWord(subject)}`, 'MIME-Version: 1.0'];
  return [...head, `Content-Type: multipart/alternative; boundary="${b}"`, '',
    `--${b}`, 'Content-Type: text/plain; charset="UTF-8"', 'Content-Transfer-Encoding: base64', '', Buffer.from(text, 'utf8').toString('base64'),
    `--${b}`, 'Content-Type: text/html; charset="UTF-8"', 'Content-Transfer-Encoding: base64', '', Buffer.from(html, 'utf8').toString('base64'),
    `--${b}--`, ''].join('\r\n');
}

async function send(m, { to, cc, subject, text, html }) {
  const from = `${encWord(m.from_name || 'Jeff Deutsch')} <${m.email}>`;
  const raw = mime({ from, to, cc, subject, text, html });
  const headers = raw.split('\r\n\r\n')[0];
  if (MODE === 'sample') {
    // Hard guard: the sample goes to Jeff only.
    if (to !== TO || cc?.length || /^cc:/im.test(headers) || /^bcc:/im.test(headers) || /george@|edward@/i.test(headers)) throw new Error('sample guard: refusing, recipients are not Jeff only');
  }
  const r = await gapi(m, 'messages/send', { method: 'POST', body: { raw: Buffer.from(raw, 'utf8').toString('base64url') } });
  const check = await gapi(m, `messages/${r.id}?format=metadata&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Subject`);
  return { id: r.id, threadId: r.threadId, headers: check.payload?.headers || [] };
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

const banner = MODE === 'sample'
  ? `<b>SAMPLE for QA.</b> Only you got this. Will go to: Jeff, cc george@nitrosend.com, edward@nitrosend.com.`
  : null;
const bannerText = MODE === 'sample' ? 'SAMPLE for QA. Only you got this. Will go to: Jeff, cc george@nitrosend.com, edward@nitrosend.com.' : null;
const html = renderHtml(s, { banner });
const text = renderText(s, { banner: bannerText });
const subject = subjectFor(s, MODE);
fs.writeFileSync(path.join(out, 'report.html'), html);
fs.writeFileSync(path.join(out, 'report.txt'), `Subject: ${subject}\n\n${text}`);
console.log(JSON.stringify({ mode: MODE, subject, sent: s.sent, open_pct: s.open_pct, replied: s.replied, mature: s.mature, status: s.status, out }, null, 1));

if (MODE === 'sample') {
  const r = await send(d.m, { to: TO, cc: [], subject, text, html });
  await logEvent(USER_ID, 'outreach_report', { mode: 'sample', to: TO, gmail_id: r.id, thread: r.threadId });
  console.log(JSON.stringify({ sent: true, id: r.id, threadId: r.threadId, url: gmailMessageUrl(SENDER, null, r.threadId), headers: r.headers }, null, 1));
} else if (MODE === 'daily') {
  const today = localDate(s.tz, s.read_at).key;
  const dup = await sql`SELECT 1 FROM lobster_events WHERE user_id = ${USER_ID} AND kind = 'outreach_report' AND detail->>'mode' = 'daily' AND detail->>'date' = ${today} LIMIT 1`;
  if (dup.length) { console.log(`Already sent for ${today}.`); process.exit(0); }
  const r = await send(d.m, { to: TO, cc: CC, subject, text, html });
  await logEvent(USER_ID, 'outreach_report', { mode: 'daily', date: today, to: TO, cc: CC, gmail_id: r.id, thread: r.threadId });
  console.log(JSON.stringify({ sent: true, id: r.id, threadId: r.threadId }, null, 1));
}
