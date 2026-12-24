// Drip sending that copies how Mailshake sends, plus an automatic throttle and a daily report (Jeff, 15 Dec 2026).
// Sending (Mailshake behaviour):
// - from the user's own mailbox; plain text when open tracking is off; one email at a time, the day's cap spread
//   across the window with jitter and never closer than a random 60-180 s; only inside the sending window (weekdays, 8am-5pm in the sender's time zone by default,
//   editable) and under the daily cap. Follow-ups go in the same Gmail thread and stop when the person replies
//   or bounces. Any reply stops the sequence (an unsubscribe or "not interested" reply included).
// Throttle: start 20/day. OVERALL bounce (all bounced / all live invites ever sent) above 2% pauses everything (Jeff,
// 23 Dec 2026; was a 72-hour window at >= 2%). The rest is checked on invites 24-72 hours old: opens < 40%
// (approx: Apple privacy loads every pixel) or replies < 5% holds the volume. Opens >= 60%, replies >= 10% and
// bounce < 1% ramps +10/day, up to 50. Spam complaints are not visible through the Gmail API (said, not faked).
// Calls goal: once calls_goal people said yes or booked, nothing more sends.
// Every change: a card line (planNotices) + a one-line email to the user's own inbox. Each morning: daily report.
import { sql, logEvent } from './db.js';
import { isJeff, mailboxFor, gapi } from './gmail.js';
import { sendInvite, sendFollowup, callsGoal } from './sendmail.js';
import { pollReplies } from './metrics.js';
import { nsSendEmail } from './nitrosend.js';
import { niceDay, sendReport } from './report.js';
import { BASE } from './http.js';
import { BOOKED_STAGES as BOOKED, GIFT_STAGES } from './stages.js';

export const START = 20, STEP = 10, MAX = 50;
export const GOLD = { open: 60, reply: 10, bounce: 1 };
const MAX_BOUNCE = 2; // % of all live invites; above this the plan pauses
const TICK_BUDGET_MS = 8 * 60 * 1000; // the cron runs every 10 minutes; one run sends for up to 8

// Jeff 17 Dec: total cold outbound from one mailbox stays under its cap (lobster_mailboxes.daily_cap, e.g. 150 for
// jeff@nitrosend.com), counting EVERYTHING sent from that Gmail today (other tools too), not just Lobster.
// Day = the plan's time zone; Gmail's after:/before: take epoch seconds. Internal domains are not counted.
export async function mailboxSentToday(m, tz) {
  const n = local(tz);
  // Offset of tz at that midnight, from Intl parts (no dependence on the machine's own time zone).
  const startUtc = Date.parse(`${n.date}T00:00:00Z`);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new Date(startUtc)).map((x) => [x.type, x.value]));
  const asUtc = Date.parse(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}Z`);
  const after = Math.floor((startUtc + (startUtc - asUtc)) / 1000);
  const q = `in:sent after:${after} -to:nitrosend.com -to:thatsheaps.com`;
  let count = 0, pt = '';
  do {
    const r = await gapi(m, `messages?maxResults=500&q=${encodeURIComponent(q)}${pt ? `&pageToken=${pt}` : ''}`);
    count += (r.messages || []).length; pt = r.nextPageToken;
  } while (pt && count < 2000);
  return count;
}

function local(tz, at = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: 'numeric', hour12: false, weekday: 'short' }).formatToParts(at).map((x) => [x.type, x.value]));
  return { hour: Number(p.hour) % 24, weekday: p.weekday, date: `${p.year}-${p.month}-${p.day}` };
}
// Default sender time zone. Jeff's buyers are in the US, so his plan defaults to US Eastern (editable).
const defaultTz = (u) => (isJeff(u) ? 'America/New_York' : 'America/New_York');
export function inWindow(plan, at = new Date()) {
  const n = local(plan.tz, at);
  return !['Sat', 'Sun'].includes(n.weekday) && n.hour >= plan.window_start && n.hour < plan.window_end;
}

async function getPlan(u) {
  let p = (await sql`SELECT * FROM lobster_send_plans WHERE user_id = ${u.id}`)[0];
  if (!p) p = (await sql`INSERT INTO lobster_send_plans (user_id, daily_limit, state, tz) VALUES (${u.id}, ${START}, 'active', ${defaultTz(u)})
    ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id RETURNING *`)[0];
  if (!p.tz) { p.tz = defaultTz(u); await sql`UPDATE lobster_send_plans SET tz = ${p.tz} WHERE user_id = ${u.id}`; }
  return p;
}

// Emails sent today in the sender's time zone (initial + follow-ups count toward the cap, as in Mailshake).
async function sentToday(u, plan) {
  const today = local(plan.tz).date;
  const rows = await sql`SELECT sent_at FROM lobster_invites WHERE user_id = ${u.id} AND live AND sent_at > now() - interval '30 hours'`;
  return rows.filter((r) => local(plan.tz, new Date(r.sent_at)).date === today).length;
}

// planFor(u) -> everything the card needs to say how sending works right now.
export async function planFor(u) {
  const p = await getPlan(u);
  const queued = Number((await sql`SELECT count(*)::int AS n FROM lobster_prospects WHERE judged_by = ${u.id} AND send_queued_at IS NOT NULL`)[0].n);
  const today = await sentToday(u, p);
  const g = await callsGoal(u);
  const hours = `${fmtH(p.window_start)}-${fmtH(p.window_end)}`;
  const line = g.reached ? `Your goal is met: ${g.booked} of ${g.goal} calls. Lobster stopped sending.`
    : p.state === 'paused' ? `Sending is paused: ${p.reason || 'see the last notice'}.`
    : `Sending up to ${p.daily_limit} a day, one at a time, weekdays ${hours} (${p.tz.replace('_', ' ')}).${p.state === 'held' ? ' Holding at this volume until the numbers improve.' : ' Rises by 10 a day (up to 50) when opens, replies and bounces hit Jeff\'s gold standard.'}`;
  return { daily_limit: p.daily_limit, state: p.state, reason: p.reason, tz: p.tz, window_start: p.window_start, window_end: p.window_end, track_opens: p.track_opens,
    queued, sent_today: today, calls_goal: g.goal, booked: g.booked, goal_reached: g.reached, line,
    spam_note: 'Spam complaints are not visible through the Gmail API. Lobster pauses on bounces; Google Postmaster Tools shows spam rates for your domain.' };
}
const fmtH = (h) => (h === 0 || h === 24 ? '12am' : h < 12 ? `${h}am` : h === 12 ? '12pm' : `${h - 12}pm`);

// setPlan(u, { tz, window_start, window_end, track_opens }) -> planFor(u). The user edits the window.
export async function setPlan(u, a = {}) {
  const p = await getPlan(u);
  let tz = p.tz;
  if (a.tz) { try { new Intl.DateTimeFormat('en-US', { timeZone: a.tz }); tz = a.tz; } catch { /* unknown zone: keep */ } }
  const ws = Number.isInteger(a.window_start) ? Math.max(0, Math.min(23, a.window_start)) : p.window_start;
  const we = Number.isInteger(a.window_end) ? Math.max(ws + 1, Math.min(24, a.window_end)) : p.window_end;
  const to = typeof a.track_opens === 'boolean' ? a.track_opens : p.track_opens;
  await sql`UPDATE lobster_send_plans SET tz = ${tz}, window_start = ${ws}, window_end = ${we}, track_opens = ${to}, updated_at = now() WHERE user_id = ${u.id}`;
  return planFor(u);
}

export async function planNotices(u) {
  const rows = await sql`UPDATE lobster_plan_events SET seen_at = now() WHERE user_id = ${u.id} AND seen_at IS NULL RETURNING message, created_at`;
  return rows.sort((a, b) => new Date(a.created_at) - new Date(b.created_at)).map((r) => r.message);
}

async function emailUser(u, subject, text, key) {
  if (!process.env.ADMIN_NOTIFY_KEY || !u.email) return;
  try { await nsSendEmail(process.env.ADMIN_NOTIFY_KEY, { to: u.email, subject, text, idempotencyKey: key, fromName: 'Lobster MCP' }); } catch (e) { console.error('lobster email', e.message); }
}

async function announce(u, kind, message) {
  await sql`INSERT INTO lobster_plan_events (user_id, kind, message) VALUES (${u.id}, ${kind}, ${message})`;
  await logEvent(u.id, 'plan_change', { kind, message });
  await emailUser(u, `Lobster: ${message.split(':')[0].split('.')[0]}`, `${message}\n\nAsk your AI "how are my invites doing?" to see the numbers.`, `lobster-plan-${u.id}-${kind}-${Date.now()}`);
}

const pct = (a, b) => (b ? (100 * a) / b : 0);

async function evaluate(u, plan) {
  const b = (await sql`SELECT count(*)::int AS sent, count(p.bounced_at)::int AS bounced FROM lobster_invites i JOIN lobster_prospects p ON p.id = i.prospect_id
    WHERE i.user_id = ${u.id} AND i.live AND i.kind = 'initial'`)[0];
  if (plan.state !== 'paused' && pct(b.bounced, b.sent) > MAX_BOUNCE) {
    const reason = `${b.bounced} of ${b.sent} invites overall bounced (${pct(b.bounced, b.sent).toFixed(1)}%; the limit is ${MAX_BOUNCE}%)`;
    await sql`UPDATE lobster_send_plans SET state = 'paused', reason = ${reason}, updated_at = now() WHERE user_id = ${u.id}`;
    await announce(u, 'paused', `Lobster paused your invites: ${reason}. Nothing sends until you resume.`);
    return;
  }
  if (plan.state === 'paused') return;
  if (plan.last_eval_at && new Date(plan.last_eval_at) > new Date(Date.now() - 23 * 3600e3)) return;
  const w = (await sql`SELECT count(*)::int AS sent, count(COALESCE(p.opened_at, p.replied_at))::int AS opened, count(p.replied_at)::int AS replied, count(p.bounced_at)::int AS bounced
    FROM lobster_invites i JOIN lobster_prospects p ON p.id = i.prospect_id
    WHERE i.user_id = ${u.id} AND i.live AND i.kind = 'initial' AND i.sent_at BETWEEN now() - interval '72 hours' AND now() - interval '24 hours'`)[0];
  if (!w.sent) return;
  await sql`UPDATE lobster_send_plans SET last_eval_at = now() WHERE user_id = ${u.id}`;
  const open = pct(w.opened, w.sent), reply = pct(w.replied, w.sent), bounce = pct(w.bounced, w.sent);
  const nums = `opens about ${open.toFixed(0)}%, replies ${reply.toFixed(0)}%, bounces ${bounce.toFixed(1)}% on ${w.sent} invites`;
  if (open < 40 || reply < 5) {
    if (plan.state !== 'held') {
      await sql`UPDATE lobster_send_plans SET state = 'held', reason = ${nums}, updated_at = now() WHERE user_id = ${u.id}`;
      await announce(u, 'held', `Lobster is holding your invites at ${plan.daily_limit} a day: ${nums}. It ramps again at 60% opens, 10% replies and under 1% bounces.`);
    }
    return;
  }
  if (open >= GOLD.open && reply >= GOLD.reply && bounce < GOLD.bounce && plan.daily_limit < MAX) {
    const next = Math.min(MAX, plan.daily_limit + STEP);
    await sql`UPDATE lobster_send_plans SET daily_limit = ${next}, state = 'active', reason = ${nums}, updated_at = now() WHERE user_id = ${u.id}`;
    await announce(u, 'ramp', `Lobster raised your invites to ${next} a day: ${nums}, at Jeff's gold standard.`);
    return;
  }
  if (plan.state === 'held') {
    await sql`UPDATE lobster_send_plans SET state = 'active', reason = ${nums}, updated_at = now() WHERE user_id = ${u.id}`;
    await announce(u, 'active', `Lobster resumed normal sending at ${plan.daily_limit} a day: ${nums}.`);
  }
}

// Which place a time zone is, in words people use ("New York").
const tzLabel = (tz) => String(tz).split('/').pop().replaceAll('_', ' ');

// dailyReport(u, days=7) -> the numbers behind the daily email (layout: lib/report.js). Counts, never stored reasons:
// plan.reason is frozen at the last state change. Yes and booked people come from all invites, not just the window.
export async function dailyReport(u, days = 7) {
  const plan = await getPlan(u);
  const rows = await sql`SELECT i.sent_at, i.token, i.sender_email, p.id, p.name, p.company, p.linkedin, p.opened_at, p.replied_at, p.bounced_at, p.positive, p.positive_suggested, p.stage, p.gift_card_sent_at
    FROM lobster_invites i JOIN lobster_prospects p ON p.id = i.prospect_id
    WHERE i.user_id = ${u.id} AND i.live AND i.kind = 'initial' ORDER BY i.sent_at`;
  return summarise(rows, plan, await callsGoal(u), days);
}

// Pure part of dailyReport, for tests.
export function summarise(rows, plan, g, days = 7, now = new Date()) {
  const saidYes = (r) => !!r.positive || BOOKED.includes(r.stage); // same count as callsGoal
  const agg = (rs) => ({ sent: rs.length, opened: rs.filter((r) => r.opened_at || r.replied_at).length, replied: rs.filter((r) => r.replied_at).length,
    yes: rs.filter(saidYes).length, booked: rs.filter((r) => BOOKED.includes(r.stage)).length, bounced: rs.filter((r) => r.bounced_at).length });
  const dayOf = (t) => local(plan.tz, new Date(t)).date;
  const byDay = {};
  for (const r of rows) (byDay[dayOf(r.sent_at)] ||= []).push(r);
  const all = Object.keys(byDay).sort();
  const from = new Date(Date.parse(`${local(plan.tz, now).date}T00:00:00Z`) - days * 864e5).toISOString().slice(0, 10);
  const shown = all.filter((d) => d >= from);
  const last = all[all.length - 1];
  const overall = agg(rows);
  const sending = g.reached ? `The goal of ${g.goal} calls is met, so sending has stopped.`
    : plan.state === 'paused' ? (pct(overall.bounced, overall.sent) > MAX_BOUNCE
      ? `Sending is paused: ${overall.bounced} of ${overall.sent} invites bounced (${pct(overall.bounced, overall.sent).toFixed(1)}%), and the limit is ${MAX_BOUNCE}%.` : 'Sending is paused until it is resumed.')
    : `Sending continues at up to ${plan.daily_limit} a weekday.`;
  const status = (r) => {
    const gift = r.gift_card_sent_at ? `, gift card sent ${niceDay(dayOf(r.gift_card_sent_at))}` : GIFT_STAGES.includes(r.stage) ? ', gift card sent' : '';
    const got = r.stage === 'Gift card confirmed' ? ', received and redeemed' : '';
    return `${r.stage === 'Call done' ? 'Call done' : BOOKED.includes(r.stage) ? 'Call booked' : 'Said yes, call not booked yet'}${gift}${got}`;
  };
  return { days: shown.map((d) => ({ date: d, ...agg(byDay[d]) })), total: agg(shown.flatMap((d) => byDay[d])), latest: last ? { date: last, ...agg(byDay[last]) } : null,
    overall, gold: GOLD, sending, calls_goal: g.goal, tz_label: tzLabel(plan.tz), sender: rows.length ? rows[rows.length - 1].sender_email || null : null,
    positives: rows.filter(saidYes).reverse().map((r) => ({ id: r.id, name: r.name, company: r.company, linkedin: r.linkedin, status: status(r), gmail_url: `${BASE()}/t/g/${r.token}` })),
    unsorted: rows.filter((r) => r.replied_at && r.positive == null && r.positive_suggested !== false && !BOOKED.includes(r.stage) && r.stage !== 'Not interested').map((r) => ({ name: r.name, company: r.company })) };
}

// Once a day per plan: true only for the first caller on that date. (report_sent_on comes back from the driver as a
// Date object, so the old string comparison never matched and only the email's idempotency key stopped repeats.)
async function claimReportDay(u, date) {
  return (await sql`UPDATE lobster_send_plans SET report_sent_on = ${date}::date WHERE user_id = ${u.id} AND report_sent_on IS DISTINCT FROM ${date}::date RETURNING user_id`).length === 1;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One user's share of a tick: replies/bounces, health check, morning report, then the drip.
async function tickUser(u, deadline) {
  await getPlan(u); // the lock below needs the plan row to exist
  const locked = await sql`UPDATE lobster_send_plans SET tick_lock_until = now() + interval '9 minutes' WHERE user_id = ${u.id} AND (tick_lock_until IS NULL OR tick_lock_until < now()) RETURNING *`;
  if (!locked.length) return { user: u.id, skipped: 'locked' };
  try {
    try { await pollReplies(u, { force: true }); } catch (e) { console.error('poll', e.message); }
    let plan = await getPlan(u);
    await evaluate(u, plan);
    plan = await getPlan(u);
    // Morning report: the first tick at or after 7am sender time, once a day, when anything was ever sent.
    const n = local(plan.tz);
    try {
      if (n.hour >= 7 && (await sql`SELECT 1 FROM lobster_send_plans WHERE user_id = ${u.id} AND report_sent_on IS DISTINCT FROM ${n.date}::date`).length) {
        const r = await dailyReport(u); // numbers first: if they cannot be read, the next tick tries again
        if (await claimReportDay(u, n.date) && r.overall.sent) await sendReport(u, r, n.date);
      }
    } catch (e) { console.error('lobster report', e.message); await logEvent(u.id, 'report_failed', { day: n.date, error: e.message }); } // never blocks sending
    if (plan.state === 'paused' || !inWindow(plan)) return { user: u.id, sent: 0, state: plan.state, in_window: inWindow(plan) };
    if ((await callsGoal(u)).reached) {
      await sql`UPDATE lobster_prospects SET send_queued_at = NULL, send_error = 'goal_reached', updated_at = now() WHERE judged_by = ${u.id} AND send_queued_at IS NOT NULL`;
      return { user: u.id, sent: 0, goal_reached: true };
    }
    let sent = 0;
    while (Date.now() < deadline) {
      if ((await sentToday(u, plan)) >= plan.daily_limit) break;
      const mb = await mailboxFor(u);
      if (mb?.daily_cap) {
        let total = null;
        try { total = await mailboxSentToday(mb, plan.tz); } catch (e) { await logEvent(u.id, 'mailbox_cap_check_failed', { message: e.message }); break; }
        if (total >= mb.daily_cap) { await logEvent(u.id, 'mailbox_cap_reached', { mailbox: mb.email, total, cap: mb.daily_cap }); break; }
      }
      // Spread the day's cap across the window (Mailshake-style), never closer than a random 60-180 s.
      const windowMs = (plan.window_end - plan.window_start) * 3600e3;
      const need = Math.max((60 + Math.random() * 120) * 1000, (windowMs / plan.daily_limit) * (0.75 + Math.random() * 0.5));
      const last = (await sql`SELECT max(sent_at) AS t FROM lobster_invites WHERE user_id = ${u.id} AND live`)[0].t;
      const wait = last ? new Date(last).getTime() + need - Date.now() : 0;
      if (wait > 0) { if (Date.now() + wait > deadline) break; await sleep(wait); }
      if (!inWindow(plan)) break;
      // Follow-ups due first (as Mailshake balances them inside the cap), then new invites.
      const ac = (await sql`SELECT followup_body, followup_days FROM lobster_copy WHERE user_id = ${u.id} AND superseded_at IS NULL ORDER BY id DESC LIMIT 1`)[0];
      let r = null;
      if (ac?.followup_body) {
        const due = (await sql`SELECT p.id FROM lobster_prospects p JOIN lobster_invites i ON i.prospect_id = p.id AND i.live AND i.kind = 'initial'
          WHERE p.judged_by = ${u.id} AND p.followup_sent_at IS NULL AND p.replied_at IS NULL AND p.bounced_at IS NULL AND p.stage IN ('Invited', 'Opened')
            AND i.sent_at < now() - make_interval(days => ${ac.followup_days || 3}) ORDER BY i.sent_at LIMIT 1`)[0];
        if (due) r = await sendFollowup(u, due.id);
      }
      if (!r) {
        const next = (await sql`SELECT id FROM lobster_prospects WHERE judged_by = ${u.id} AND send_queued_at IS NOT NULL ORDER BY send_queued_at, fit_score DESC NULLS LAST, id LIMIT 1`)[0];
        if (!next) break;
        r = await sendInvite(u, next.id);
        // A failure that is not about this one person (Gmail down, cap reached, copy not approved, goal met) stops the
        // run and keeps the person queued, so one error can never drain the whole queue.
        const systemic = !r.ok && /^(gmail did not send|you approved|approve the email|goal_reached|connect gmail|no_topic)/i.test(r.reason || '');
        if (systemic) {
          await sql`UPDATE lobster_prospects SET send_error = ${r.reason}, updated_at = now() WHERE id = ${next.id}`;
          await logEvent(u.id, 'drip_stopped', { prospect: next.id, reason: r.reason });
          break;
        }
        await sql`UPDATE lobster_prospects SET send_queued_at = NULL, send_error = ${r.ok ? null : r.reason}, updated_at = now() WHERE id = ${next.id}`;
      }
      if (r.ok) sent++;
    }
    return { user: u.id, sent };
  } finally {
    await sql`UPDATE lobster_send_plans SET tick_lock_until = NULL WHERE user_id = ${u.id}`;
  }
}

// Cron entry: live users with a queue, recent live sends, or a plan. Users run side by side.
export async function tick() {
  const deadline = Date.now() + TICK_BUDGET_MS;
  const users = await sql`SELECT * FROM lobster_users WHERE send_live AND id IN (
      SELECT judged_by FROM lobster_prospects WHERE send_queued_at IS NOT NULL
      UNION SELECT user_id FROM lobster_invites WHERE live AND sent_at > now() - interval '8 days')`;
  return Promise.all(users.map((u) => tickUser(u, deadline).catch((e) => ({ user: u.id, error: e.message }))));
}

export async function resumePlan(u) {
  await sql`UPDATE lobster_send_plans SET state = 'active', reason = NULL, updated_at = now() WHERE user_id = ${u.id}`;
  await logEvent(u.id, 'plan_resumed', {});
  return planFor(u);
}
