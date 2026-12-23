// The daily report email: who gets it, the unsubscribe link, and the HTML + plain-text layout (Jeff, 24 Dec 2026).
// Layout follows the OpenLot daily email: result box first, key numbers with a verdict, one table, notes last.
// 600px, inline CSS, colour only on verdict cells and always with words.
import crypto from 'node:crypto';
import { sql, logEvent } from './db.js';
import { BASE, esc } from './http.js';
import { safeEqual } from './crypto.js';
import { mailboxFor, gmailSend } from './gmail.js';
import { nsSendEmail } from './nitrosend.js';

// Plans whose report also goes to other people. Everyone else's report goes to its own user only, without branding.
// Gmail route: Nitrosend refuses List-Unsubscribe headers on transactional email (reserved, 422), so a plan that
// needs them sends from its connected mailbox.
export const REPORT_PLANS = {
  44: { extra: ['edward@nitrosend.com', 'george@nitrosend.com'], brand: 'nitrosend', viaMailbox: true, what: 'Invites to a paid customer research call' },
};
const norm = (e) => String(e || '').trim().toLowerCase();

// ---------- recipients and opt-outs ----------
export function recipientsFor(user, optedOut = []) {
  const off = new Set(optedOut.map(norm));
  const all = [user.email, ...(REPORT_PLANS[user.id]?.extra || [])].map(norm).filter(Boolean);
  return [...new Set(all)].filter((e) => !off.has(e));
}
export const optedOutOf = async (userId) =>
  (await sql`SELECT email FROM lobster_report_optouts WHERE user_id = ${userId} AND opted_out`).map((r) => r.email);
export async function setOptOut(userId, email, off) {
  await sql`INSERT INTO lobster_report_optouts (user_id, email, opted_out) VALUES (${userId}, ${norm(email)}, ${off})
    ON CONFLICT (user_id, email) DO UPDATE SET opted_out = EXCLUDED.opted_out, updated_at = now()`;
  await logEvent(userId, off ? 'report_unsubscribed' : 'report_resubscribed', { email: norm(email) });
}

export function unsubToken(userId, email) {
  if (!process.env.ENC_KEY) throw new Error('ENC_KEY missing');
  return crypto.createHmac('sha256', process.env.ENC_KEY).update(`daily-report-unsubscribe:v1:${Number(userId)}:${norm(email)}`).digest('base64url');
}
export const unsubTokenOk = (userId, email, token) => !!userId && !!norm(email) && safeEqual(unsubToken(userId, email), token);
export const unsubUrl = (userId, email) => `${BASE()}/report/unsubscribe?${new URLSearchParams({ u: String(userId), e: norm(email), t: unsubToken(userId, email) })}`;

// ---------- layout ----------
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function niceDay(iso) {
  const d = new Date(`${iso}T00:00:00Z`);
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}
const num = (n) => Number(n).toLocaleString('en-US');
const pc = (a, b) => `${b ? +((100 * a) / b).toFixed(1) : 0}%`;
const rate = (a, b) => (b ? (100 * a) / b : 0);

const INK = '#111111', MUTED = '#5f5f5f', RULE = '#e5e5e5';
const GOOD = 'background:#dafbe1;color:#1a7f37', BAD = 'background:#ffebe9;color:#b42318';
const FONT = "Inter,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

export function reportSubject(r) {
  const d = r.latest;
  if (!d) return 'Lobster daily report: nothing sent yet';
  return `Lobster daily report, ${niceDay(d.date)}: ${num(d.sent)} sent, ${num(d.opened)} opened, ${num(d.replied)} replied, ${num(d.yes)} said yes`;
}

// buildReport(r, { brand, what, to, owner, unsubscribe }) -> { subject, html, text }. r comes from dailyReport().
// owner = the plan's own user: only they can open the Gmail link.
export function buildReport(r, { brand = null, what: about = 'Your invites', to, owner = false, unsubscribe }) {
  const ns = brand === 'nitrosend';
  const o = r.overall, d = r.latest;
  const result = d
    ? `${niceDay(d.date)}: ${num(d.sent)} ${d.sent === 1 ? 'invite' : 'invites'} sent, ${num(d.opened)} opened, ${num(d.replied)} replied, ${num(d.yes)} said yes, ${num(d.booked)} ${d.booked === 1 ? 'call' : 'calls'} booked, ${num(d.bounced)} bounced.`
    : 'No invites sent yet.';
  const what = `${about}${r.sender ? `, sent from ${r.sender}` : ''}.`;
  const verdict = (ok) => (!o.sent ? ['', ''] : ok ? ['On target', GOOD] : ['Below target', BAD]);
  const keys = [
    ['Invites sent', num(o.sent), '', ['', '']],
    ['Opened (approx.)', `${num(o.opened)} (${pc(o.opened, o.sent)})`, `${r.gold.open}%+`, verdict(rate(o.opened, o.sent) >= r.gold.open)],
    ['Replied', `${num(o.replied)} (${pc(o.replied, o.sent)})`, `${r.gold.reply}%+`, verdict(rate(o.replied, o.sent) >= r.gold.reply)],
    ['Bounced', `${num(o.bounced)} (${pc(o.bounced, o.sent)})`, `Under ${r.gold.bounce}%`, !o.sent ? ['', ''] : rate(o.bounced, o.sent) < r.gold.bounce ? ['On target', GOOD] : ['Above target', BAD]],
    ['Said yes', `${num(o.yes)} (${pc(o.yes, o.sent)})`, '', ['', '']],
    ['Calls booked', num(o.booked), r.calls_goal ? `${num(r.calls_goal)} calls` : '', !r.calls_goal ? ['', ''] : o.booked >= r.calls_goal ? ['Goal met', GOOD] : [`${num(r.calls_goal - o.booked)} to go`, '']],
  ];
  const cohortNote = 'Each row shows what has happened so far to the invites sent that day, so recent days can still rise.';
  const tzNote = `Days are in ${r.tz_label} time.`;
  const opensNote = 'Opens are approximate: Apple Mail counts every email as opened, and some email apps hide opens.';
  const why = `This daily report goes to ${to}.`;
  const link = (p) => [p.linkedin ? ['LinkedIn', p.linkedin] : null, owner && p.gmail_url ? ['Their reply in Gmail', p.gmail_url] : null].filter(Boolean);
  const unsorted = r.unsorted.length
    ? `${r.unsorted.length === 1 ? '1 more reply has' : `${r.unsorted.length} more replies have`} not been marked yes or no yet: ${r.unsorted.map((p) => p.name + (p.company ? ` (${p.company})` : '')).join(', ')}.` : '';

  // ----- plain text -----
  const T = ['Lobster daily report', what, '', result, r.sending, '', 'KEY NUMBERS, ALL INVITES SO FAR',
    ...keys.map(([k, v, g, [w]]) => `  ${k}: ${v}${g ? ` | gold target: ${g.toLowerCase()}` : ''}${w ? ` | ${w.toLowerCase()}` : ''}`), ''];
  if (r.days.length) {
    T.push('DAY BY DAY, LAST 7 DAYS');
    const row = (label, x) => `  ${label}: ${num(x.sent)} sent, ${num(x.opened)} opened (${pc(x.opened, x.sent)}), ${num(x.replied)} replied (${pc(x.replied, x.sent)}), ${num(x.yes)} said yes, ${num(x.booked)} booked, ${num(x.bounced)} bounced (${pc(x.bounced, x.sent)})`;
    T.push(...r.days.map((x) => row(niceDay(x.date), x)), row('Total', r.total), `  ${cohortNote} ${tzNote}`, '');
  }
  T.push('SAID YES');
  if (r.positives.length) for (const p of r.positives) { T.push(`  ${p.name}${p.company ? `, ${p.company}` : ''}: ${p.status}`); for (const [w, u] of link(p)) T.push(`    ${w}: ${u}`); }
  else T.push('  Nobody yet.');
  if (unsorted) T.push(`  ${unsorted}`);
  T.push('', opensNote, '', `${why} Unsubscribe: ${unsubscribe}`);

  // ----- HTML -----
  const h2 = (t) => `<tr><td class="t" style="padding:28px 0 6px;font-size:18px;line-height:24px;font-weight:700;color:${INK}">${esc(t)}</td></tr>`;
  const note = (t) => `<tr><td class="m" style="padding:8px 0 0;font-size:13px;line-height:19px;color:${MUTED}">${esc(t)}</td></tr>`;
  const th = (t, i, px = 6) => `<th class="m l" align="${i ? 'right' : 'left'}" style="padding:8px ${i ? px : 0}px 8px ${i ? 0 : 0}px;font-size:12px;line-height:16px;font-weight:600;color:${MUTED};border-bottom:1px solid ${RULE};vertical-align:bottom">${t}</th>`;
  const kcell = (t, i, st = '') => `<td class="${st ? 'l' : 't l'}" align="${i ? 'right' : 'left'}" style="padding:9px ${i ? 6 : 0}px 9px ${i ? 4 : 0}px;font-size:14px;line-height:19px;color:${INK};border-bottom:1px solid ${RULE};${i ? 'white-space:nowrap;' : ''}${i === 1 ? 'font-weight:600;' : ''}${st}">${t}</td>`;
  const keyTable = `<tr><td><table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%"><tr>${['', 'So far', 'Gold target', 'Result'].map((t, i) => th(t, i)).join('')}</tr>${
    keys.map(([k, v, g, [w, st]]) => `<tr>${[[k], [v], [g], [w, st]].map(([t, s], i) => kcell(esc(t), i, s)).join('')}</tr>`).join('')}</table></td></tr>`;
  // Seven columns inside 343px: count on top, rate small underneath.
  const dcell = (n, p, bold) => `<td class="t l" align="right" style="padding:8px 2px;font-size:14px;line-height:18px;color:${INK};border-bottom:1px solid ${RULE};${bold ? 'font-weight:700;' : ''}">${num(n)}${p === null ? '' : `<br><span class="m" style="font-size:11px;line-height:14px;font-weight:400;color:${MUTED}">${p}</span>`}</td>`;
  const drow = (label, x, bold) => `<tr><td class="t l" align="left" style="padding:8px 2px 8px 0;font-size:13px;line-height:18px;white-space:nowrap;color:${INK};border-bottom:1px solid ${RULE};vertical-align:top;${bold ? 'font-weight:700;' : ''}">${esc(label)}</td>${
    [[x.sent, null], [x.opened, pc(x.opened, x.sent)], [x.replied, pc(x.replied, x.sent)], [x.yes, null], [x.booked, null], [x.bounced, pc(x.bounced, x.sent)]].map(([n, p]) => dcell(n, p, bold)).join('').replaceAll('<td ', '<td valign="top" ')}</tr>`;
  const heads = ['Day', 'Sent', 'Opened', 'Replied', 'Yes', 'Calls', 'Bounced'];
  const dayTable = `<tr><td><table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%"><tr>${heads.map((t, i) => th(t, i, 2).replace('font-size:12px', 'font-size:11px')).join('')}</tr>${
    r.days.map((x) => drow(niceDay(x.date), x)).join('')}${drow('Total', r.total, true)}<tr>${['Gold target', '', `${r.gold.open}%+`, `${r.gold.reply}%+`, '', '', `under ${r.gold.bounce}%`].map((t, i) => `<td class="m" align="${i ? 'right' : 'left'}" valign="top" style="padding:8px 2px 0 0;font-size:11px;line-height:15px;color:${MUTED}">${t}</td>`).join('')}</tr></table></td></tr>`;
  const yes = r.positives.map((p) => `<tr><td class="t l" style="padding:10px 0;font-size:15px;line-height:21px;color:${INK};border-bottom:1px solid ${RULE}"><b>${esc(p.name)}</b>${p.company ? `, ${esc(p.company)}` : ''}<br><span class="m" style="font-size:13px;color:${MUTED}">${esc(p.status)}</span>${
    link(p).length ? `<br><span style="font-size:13px">${link(p).map(([w, u]) => `<a class="a" href="${esc(u)}" style="color:#c23b00;text-decoration:underline">${w}</a>`).join(' &nbsp; ')}</span>` : ''}</td></tr>`).join('');
  const box = ns ? 'background:#fff3ed;border:1px solid #ffd9c7' : 'background:#f5f5f5;border:1px solid #e5e5e5';
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>Lobster daily report</title>
<style>@media (prefers-color-scheme:dark){.b{background:#161616!important}.t{color:#f2f2f2!important}.m{color:#b3b3b3!important}.l{border-color:#3a3a3a!important}.a{color:#ff9466!important}.x{background:#2a1f1a!important;border-color:#5a3a2b!important}}</style></head>
<body class="b" style="margin:0;padding:0;background:#ffffff"><div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${esc(r.sending)} ${esc(`${num(o.booked)} ${o.booked === 1 ? 'call' : 'calls'} booked so far.`)}${'&#8204;&nbsp;'.repeat(40)}</div>
<table role="presentation" class="b" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff"><tr><td align="center" style="padding:16px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;text-align:left;font-family:${FONT};color:${INK}">
${ns ? `<tr><td style="padding:0 0 14px"><img src="${BASE()}/email/nitrosend-wordmark.png" width="180" height="41" alt="Nitrosend" style="display:block;border:0;width:180px;height:41px;margin-left:-12px;border-radius:4px"></td></tr>` : ''}
<tr><td class="t" style="font-size:22px;line-height:28px;font-weight:700;color:${INK};padding:0 0 2px">Lobster daily report</td></tr>
<tr><td class="m" style="font-size:14px;line-height:20px;color:${MUTED};padding:0 0 12px">${esc(what)}</td></tr>
<tr><td class="x t" style="${box};padding:14px 16px;font-size:16px;line-height:24px;color:${INK}"><p style="margin:0 0 8px"><b>${esc(result)}</b></p><p style="margin:0">${esc(r.sending)}</p></td></tr>
${h2('Key numbers, all invites so far')}${keyTable}
${r.days.length ? `${h2('Day by day, last 7 days')}${dayTable}${note(`${cohortNote} ${tzNote}`)}` : ''}
${h2('Said yes')}${yes || note('Nobody yet.')}${unsorted ? note(unsorted) : ''}
<tr><td class="m l" style="padding:20px 0 0;font-size:13px;line-height:19px;color:${MUTED}">${esc(opensNote)}</td></tr>
<tr><td class="m" style="padding:16px 0 8px;font-size:12px;line-height:18px;color:${MUTED}">${esc(why)} <a class="m" href="${esc(unsubscribe)}" style="color:${MUTED};text-decoration:underline">Unsubscribe</a></td></tr>
</table></td></tr></table></body></html>`;
  return { subject: reportSubject(r), html, text: T.join('\n') };
}

// ---------- sending ----------
// One email to one person. Returns { ok, via, id | error }.
export async function sendReportTo(u, r, to, { day, test = false } = {}) {
  const plan = REPORT_PLANS[u.id] || {};
  const unsubscribe = unsubUrl(u.id, to);
  const m = buildReport(r, { brand: plan.brand, what: plan.what, to, owner: norm(to) === norm(u.email), unsubscribe });
  const subject = test ? `[Test] ${m.subject}` : m.subject;
  if (plan.viaMailbox) {
    try {
      const mb = await mailboxFor(u);
      if (!mb) throw new Error('Gmail: no mailbox 404');
      const g = await gmailSend({ ...mb, from_name: 'Lobster MCP' }, { to, subject, text: m.text, html: m.html,
        headers: { 'List-Unsubscribe': `<${unsubscribe}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } });
      return { ok: true, via: 'gmail', id: g.id };
    } catch (e) {
      // Only a clear refusal falls through to Nitrosend; after a timeout the email may already have gone.
      if (test || !/^Gmail(: no mailbox| token| .* 4\d\d:)/.test(e.message)) return { ok: false, via: 'gmail', error: e.message };
      await logEvent(u.id, 'report_gmail_refused', { to, error: e.message });
    }
  }
  if (!process.env.ADMIN_NOTIFY_KEY) return { ok: false, via: 'nitrosend', error: 'ADMIN_NOTIFY_KEY missing' };
  const s = await nsSendEmail(process.env.ADMIN_NOTIFY_KEY, { to, subject, text: m.text, html: m.html, fromName: 'Lobster MCP',
    idempotencyKey: `lobster-report-${u.id}-${day}-${norm(to)}${test ? `-test-${Date.now()}` : ''}` });
  return s.ok ? { ok: true, via: 'nitrosend' } : { ok: false, via: 'nitrosend', error: `${s.status} ${s.body}` };
}

// Everyone on the plan's list who has not unsubscribed, one email each. Opt-outs are read right before sending;
// if they cannot be read, nothing goes out.
export async function sendReport(u, r, day, { send = sendReportTo, optouts = optedOutOf, log = logEvent } = {}) {
  const out = [];
  for (const to of recipientsFor(u, await optouts(u.id))) {
    let s;
    try { s = await send(u, r, to, { day }); } catch (e) { s = { ok: false, error: e.message }; }
    if (!s.ok) console.error('lobster report', to, s.error);
    await log(u.id, s.ok ? 'report_sent' : 'report_failed', { to, day, ...s });
    out.push({ to, ...s });
  }
  return out;
}
