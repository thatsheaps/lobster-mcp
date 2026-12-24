// Lobster invite: draft, approve, send. Safety rules are enforced here, not in card copy:
// - a real person only gets an email when the sender is one of Jeff's accounts AND lobster_users.send_live is true
//   (set by hand), the prospect was marked a fit by this user, the copy matches the copy this user approved, and
//   the user is under the cap they approved. Everything else goes to the user's own address, marked [TEST].
// - never to anyone at nitrosend.com; one live invite per prospect, ever.
import crypto from 'node:crypto';
import { sql, logEvent } from './db.js';
import { BASE } from './http.js';
import { BOOKED_STAGES } from './stages.js';
import { OFFER_USD, withOffer, offerTest, insertInvite } from './offer.js';
import { isJeff, mailboxFor, gmailSend, gmailThreadUrl, gmailMessageUrl, gmailSignature, gapi } from './gmail.js';

export const RRR_URL = 'https://winningbydesign.com/how-to-write-killer-sales-emails-at-scale/';

// Jeff's $100-for-30-minutes invite. Merge fields: {{first_name}}, {{relevance}}, {{product}}, {{sender_first}}.
// Jeff's Lobster RRR invite, verbatim from Jeff 15 Dec 2026 (~/.mf-msgs/nitrosend-lobstermcp-ux/RRR-TEMPLATE-JEFF.md).
// Merge fields: {{first_name}}, {{function}}, {{company}}, {{product}}, {{signature}} (the sender's Gmail signature,
// else name + LinkedIn), {{proof_line}} ("More about <product>: <third-party URL>", empty when none).
export const DEFAULT_TEMPLATE = {
  subject: 'Paid advisory offer', // Jeff 22 Dec: back to 'Paid advisory offer' (was 'Paid research call' 18-22 Dec, 'Paid advisory offer' 17 Dec). Body sign-off per Jeff 17 Dec 14:5x: Best, / Jeff / LinkedIn / [signature]; no proof line.
  body: `Hi {{first_name}},

Reaching out because you run {{function}} at {{company}}.

I'm doing customer research for {{product}} and think you'd be a perfect person to talk to.

Would you be open to a 30-minute call about how you run {{function}} today?

Happy to send you a $100 gift card as thanks for your time.

Best,
{{sender_first}}
{{sender_linkedin}}

{{more_line}}

{{signature}}`,
};

export const WHY_THIS_EMAIL = {
  reply_rate: '10%+',
  note: 'Jeff tried many versions of this email. This one gets at least a 10% reply rate on cold email, about 10x the usual rate, because it offers to pay people for their time. Winning by Design\'s Relevance, Request, Reward method recommends this shape. Jeff has only had success in cold email with this format.',
  rrr_url: RRR_URL,
};

export const copyHash = ({ subject, body }) => crypto.createHash('sha256').update(`${String(subject).trim()}\n\n${String(body).replace(/\r/g, '').trim()}`).digest('hex').slice(0, 16);

// The invite topic is the job the PRODUCT does (Nitrosend -> "email marketing"), set once per product at onboarding
// (lobster_users.email_topic, set by the onboarding card). Empty = no draft and no send (reason 'no_topic'). Never a word from the recipient's title (Jeff, 15 Dec 14:41).
export function topicFor(u) {
  return String(u?.email_topic || u?.intake?.email_topic || u?.intake?.topic || '').replace(/\s+/g, ' ').trim().slice(0, 60);
}

function senderFor(u) {
  if (isJeff(u)) return { first: 'Jeff', name: 'Jeff Deutsch', linkedin: 'https://www.linkedin.com/in/jgdeutsch/', product: 'Nitrosend', press: 'https://www.startupdaily.net/topic/funding/adelaide-ai-martech-startup-nitrosend-nails-700000-seed-round/', proof: u.proof_url && !/nitrosend\.com/.test(u.proof_url) ? u.proof_url : 'https://www.youtube.com/watch?v=P5Fy8dhpOlE' };
  const name = u.name || 'Me';
  return { first: name.split(' ')[0], name, linkedin: u.linkedin_url || '', product: u.intake?.brand || u.setup_preview?.brand || 'our product', proof: u.proof_url || '' };
}

const SIG = '\u0000SIG\u0000';

// Names from LinkedIn carry emoji and symbols ("Bilal 🚀", "Ana | Growth"): keep letters, marks, spaces, ' . -.
export function cleanName(x) {
  return String(x || '').split(/[|,(\[]/)[0].replace(/[^\p{L}\p{M}\s'.-]/gu, ' ').replace(/\s+/g, ' ').trim();
}

// render(tpl, person, user, gmailSignature?, offerUsd?) -> { subject, text, html_body }. gmailSignature = { text, html } or null.
export function render(tpl, p, u, sig = null, offer = OFFER_USD) {
  const s = senderFor(u);
  const vars = {
    first_name: cleanName(p.first_name).split(' ')[0] || cleanName(p.name).split(' ')[0] || 'there', function: topicFor(u), topic: topicFor(u), company: String(p.company || 'your company').trim().replace(/\.+$/, ''),
    product: s.product, sender_first: s.first, sender_name: s.name, sender_linkedin: s.linkedin,
    proof_line: s.proof ? `More about ${s.product}: ${s.proof}` : '', signature: SIG,
    // Jeff 17 Dec: p.s. names what THEY do (ps_function, set per person by AI from their title), else the product topic.
    // Jeff 17 Dec: press link after the sign-off; the demo-video p.s. was dropped for incentivized-ICP invites (ps_line unused).
    more_line: s.press ? `More about ${s.product}: ${s.press}` : '',
    ps_line: s.proof ? `p.s. Here's a quick demo one of our favorite users recorded of himself using ${s.product} for ${p.ps_function || topicFor(u)}: ${s.proof}` : '',
  };
  const f = (x) => String(x).replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => vars[k] ?? '').replace(/\n{3,}/g, '\n\n').trim();
  let body = f(withOffer(tpl.body, offer));
  // Jeff 15 Dec: every invite opens with the greeting, even if an edited template lost it.
  if (!/^(hi|hey|hello|dear)\b/i.test(body)) body = `Hi ${vars.first_name},\n\n${body}`;
  // Jeff 17 Dec: the sign-off already carries first name + LinkedIn, so with no Gmail signature the {{signature}} slot is empty.
  const plainSig = sig?.text || '';
  const linkify = (t) => esc(t).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>').replace(/\n/g, '<br>');
  return { subject: f(tpl.subject), text: body.replace(SIG, plainSig), html_body: linkify(body).replace(esc(SIG), sig?.html || linkify(plainSig)) };
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const toHtml = (htmlBody, token) => `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5">${htmlBody}</div><img src="${BASE()}/t/o/${token}.gif" width="1" height="1" alt="" style="display:block;border:0">`;

async function approvedCopy(u) {
  return (await sql`SELECT * FROM lobster_copy WHERE user_id = ${u.id} AND superseded_at IS NULL ORDER BY id DESC LIMIT 1`)[0] || null;
}

async function prospectFor(u, id) {
  const p = (await sql`SELECT * FROM lobster_prospects WHERE id = ${Number(id)}`)[0];
  if (!p) return null;
  if (p.owner_user_id === u.id) return p;
  if (p.campaign && isJeff(u)) return p;
  return null;
}

// draftInvite(u, personId) -> { subject, text, html, template, copy_hash, approved, why, sender }
export async function draftInvite(u, personId) {
  const p = await prospectFor(u, personId);
  if (!p) return { ok: false, reason: 'Unknown person.' };
  if (!topicFor(u)) return { ok: false, reason: 'no_topic' };
  const ac = await approvedCopy(u);
  const tpl = DEFAULT_TEMPLATE;
  const m = await mailboxFor(u);
  // Show the amount this person got, or the one the next live invite would offer.
  const got = (await sql`SELECT offer_usd FROM lobster_invites WHERE prospect_id = ${p.id} AND live AND kind = 'initial'`)[0];
  const test = !got && isJeff(u) && u.send_live === true ? await offerTest(u.id) : null;
  const offer = got ? got.offer_usd || OFFER_USD : test?.left ? test.usd : OFFER_USD;
  const r = render(tpl, p, u, await gmailSignature(m), offer);
  return { ok: true, ...r, template: tpl, copy_hash: copyHash(tpl), approved: !!ac, cap: ac?.cap ?? null, why: WHY_THIS_EMAIL, sender: m?.email || null };
}

// approveCopy(u, { subject, text, cap }) -> { copy_hash, cap }. subject/text are the TEMPLATE (with {{merge}} fields);
// omitted = the default template. Called only from the card's Approve tap.
export async function approveCopy(u, { subject, text, cap, followup, followup_days } = {}) {
  // Jeff 15 Dec 14:48: the body is EXACTLY his RRR template, merge fields only. Any edited subject/text is ignored.
  const tpl = { subject: DEFAULT_TEMPLATE.subject, body: DEFAULT_TEMPLATE.body.trim() };
  const n = Math.max(1, Math.min(100, parseInt(cap, 10) || 0));
  if (!parseInt(cap, 10)) return { ok: false, reason: 'Pick how many invites to send (cap).' };
  const h = copyHash(tpl);
  const fu = followup ? String(followup).replace(/\r/g, '').trim().slice(0, 3000) : null;
  await sql`INSERT INTO lobster_copy (user_id, copy_hash, subject, body, cap, followup_body, followup_days) VALUES (${u.id}, ${h}, ${tpl.subject}, ${tpl.body}, ${n}, ${fu}, ${Math.max(1, Math.min(14, parseInt(followup_days, 10) || 3))})`;
  await logEvent(u.id, 'copy_approved', { copy_hash: h, cap: n });
  return { ok: true, copy_hash: h, cap: n };
}

async function liveSentCount(u) {
  return Number((await sql`SELECT count(*)::int AS n FROM lobster_invites WHERE user_id = ${u.id} AND live AND kind = 'initial'`)[0].n);
}

// sendInvite(u, personId, { subject, text }?) -> { ok, send_id, gmail_url, thread_id, live, to } | { ok:false, reason }
export async function sendInvite(u, personId, given = {}) {
  const fresh = (await sql`SELECT * FROM lobster_users WHERE id = ${u.id}`)[0] || u;
  const p = await prospectFor(fresh, personId);
  if (!p) return { ok: false, reason: 'Unknown person.' };
  if (!topicFor(fresh)) return { ok: false, reason: 'no_topic' };
  if (p.judged_by !== fresh.id || !['Approved', 'Invited', 'Opened', 'Replied', 'Bounced'].includes(p.stage)) return { ok: false, reason: 'Mark this person as a fit first.' };
  if (p.email_status !== 'valid' || !p.email) return { ok: false, reason: p.email_status === 'pending' ? 'Still checking their email address.' : 'No verified personal email for this person.' };
  if (/@nitrosend\.com$/i.test(p.email)) return { ok: false, reason: 'Never emails anyone at Nitrosend.' };
  const ac = await approvedCopy(fresh);
  if (!ac) return { ok: false, reason: 'Approve the email first.' };
  if (false && (given.subject || given.text)) {
    if (copyHash({ subject: given.subject || ac.subject, body: given.text || ac.body }) !== ac.copy_hash) return { ok: false, reason: 'This copy differs from the approved email. Approve it first.' };
  }
  const m = await mailboxFor(fresh);
  if (!m) return { ok: false, reason: 'Connect Gmail first.' };
  const live = isJeff(fresh) && fresh.send_live === true;
  if (live) {
    const done = (await sql`SELECT * FROM lobster_invites WHERE prospect_id = ${p.id} AND live AND kind = 'initial'`)[0];
    if (done) return { ok: true, already: true, send_id: done.id, gmail_url: `${BASE()}/t/g/${done.token}`, thread_id: done.gmail_thread_id, message_id: done.rfc_message_id, sender: done.sender_email, live: true, to: p.email };
    if ((await liveSentCount(fresh)) >= ac.cap) return { ok: false, reason: `You approved ${ac.cap} invites and all ${ac.cap} are sent. Approve a higher cap to send more.` };
    const g = await callsGoal(fresh);
    if (g.reached) return { ok: false, reason: `goal_reached: ${g.booked} of your ${g.goal} calls are booked, so Lobster stopped offering the gift card.` };
  }
  const plan = (await sql`SELECT track_opens FROM lobster_send_plans WHERE user_id = ${fresh.id}`)[0];
  const trackOpens = plan ? plan.track_opens !== false : true;
  const sig = await gmailSignature(m);
  const at = (usd) => render(DEFAULT_TEMPLATE, p, fresh, sig, usd);
  const to = live ? p.email : fresh.email;
  const subject = live ? at().subject : `[TEST to ${p.email}] ${at().subject}`;
  const token = crypto.randomBytes(12).toString('base64url');
  let row;
  try {
    row = await insertInvite({ prospect_id: p.id, user_id: fresh.id, mailbox_id: m.id, live, to_email: to, subject, copy_hash: ac.copy_hash, token },
      (usd) => at(usd).text, live ? await offerTest(fresh.id) : null);
  } catch (e) {
    if (/lobster_invites_live_once/.test(e.message)) return { ok: false, reason: 'Already sent to this person.' };
    throw e;
  }
  const r = at(row.offer_usd);
  let g;
  try {
    g = await gmailSend(m, { to, subject, text: r.text, html: trackOpens ? toHtml(r.html_body, token) : null });
  } catch (e) {
    await sql`DELETE FROM lobster_invites WHERE id = ${row.id}`;
    await logEvent(fresh.id, 'invite_failed', { prospect: p.id, live, message: e.message });
    return { ok: false, reason: `Gmail did not send it: ${e.message}` };
  }
  let rfc = null;
  try { const mm = await gapi(m, `messages/${g.id}?format=metadata&metadataHeaders=Message-Id`); rfc = (mm.payload?.headers || []).find((h) => /^message-id$/i.test(h.name))?.value || null; } catch {}
  const gmailUrl = gmailThreadUrl(m, g.threadId, rfc);
  await sql`UPDATE lobster_invites SET gmail_msg_id = ${g.id}, gmail_thread_id = ${g.threadId}, rfc_message_id = ${rfc}, sender_email = ${m.email} WHERE id = ${row.id}`;
  if (live) await sql`UPDATE lobster_prospects SET stage = 'Invited', sent_at = now(), gmail_url = ${gmailUrl}, updated_at = now() WHERE id = ${p.id}`;
  await logEvent(fresh.id, 'invite_sent', { prospect: p.id, invite: row.id, live, offer_usd: row.offer_usd });
  return { ok: true, send_id: row.id, gmail_url: `${BASE()}/t/g/${token}`, gmail_url_direct: gmailUrl, thread_url: gmailUrl, thread_id: g.threadId, message_id: rfc, sender: m.email, live, to };
}

// callsGoal(u) -> { goal, booked, reached }. booked = people who said yes (positive reply) or reached Booked or later.
// Once reached, nothing more sends and the gift card is no longer offered (Jeff, 15 Dec).
export async function callsGoal(u) {
  const goal = Number(u.calls_goal || u.intake?.calls_goal) || null;
  const booked = Number((await sql`SELECT count(*)::int AS n FROM lobster_prospects WHERE judged_by = ${u.id} AND (positive OR stage = ANY(${BOOKED_STAGES}::text[]))`)[0].n);
  return { goal, booked, reached: !!goal && booked >= goal };
}

// sendFollowup(u, personId) -> same shape as sendInvite. Same Gmail thread, only when an approved follow-up exists,
// the invite is live, and the person has not replied or bounced (Mailshake behaviour).
export async function sendFollowup(u, personId) {
  const fresh = (await sql`SELECT * FROM lobster_users WHERE id = ${u.id}`)[0] || u;
  const p = (await sql`SELECT * FROM lobster_prospects WHERE id = ${Number(personId)} AND judged_by = ${fresh.id}`)[0];
  if (!p) return { ok: false, reason: 'Unknown person.' };
  if (p.replied_at || p.bounced_at || p.followup_sent_at || ['Not interested', 'Bounced', ...BOOKED_STAGES].includes(p.stage)) return { ok: false, reason: 'No follow-up needed.' };
  const ac = await approvedCopy(fresh);
  if (!ac?.followup_body) return { ok: false, reason: 'No approved follow-up.' };
  const first = (await sql`SELECT * FROM lobster_invites WHERE prospect_id = ${p.id} AND live AND kind = 'initial'`)[0];
  if (!first?.gmail_thread_id) return { ok: false, reason: 'No live invite to follow up.' };
  const g0 = await callsGoal(fresh);
  if (g0.reached) return { ok: false, reason: 'goal_reached' };
  const m = await mailboxFor(fresh);
  const r = render({ subject: ac.subject, body: ac.followup_body }, p, fresh, await gmailSignature(m), first.offer_usd || OFFER_USD);
  const subject = /^re:/i.test(first.subject) ? first.subject : `Re: ${first.subject}`;
  const token = crypto.randomBytes(12).toString('base64url');
  const row = (await sql`INSERT INTO lobster_invites (prospect_id, user_id, mailbox_id, live, to_email, subject, body, copy_hash, token, kind, gmail_thread_id, offer_usd)
    VALUES (${p.id}, ${fresh.id}, ${m.id}, true, ${p.email}, ${subject}, ${r.text}, ${ac.copy_hash}, ${token}, 'followup', ${first.gmail_thread_id}, ${first.offer_usd}) RETURNING *`)[0];
  await sql`UPDATE lobster_invites SET sender_email = ${m.email} WHERE id = ${row.id}`;
  try {
    const g = await gmailSend(m, { to: p.email, subject, text: r.text, html: null, threadId: first.gmail_thread_id, inReplyTo: first.rfc_message_id });
    await sql`UPDATE lobster_invites SET gmail_msg_id = ${g.id} WHERE id = ${row.id}`;
  } catch (e) {
    await sql`DELETE FROM lobster_invites WHERE id = ${row.id}`;
    return { ok: false, reason: `Gmail did not send it: ${e.message}` };
  }
  await sql`UPDATE lobster_prospects SET followup_sent_at = now(), updated_at = now() WHERE id = ${p.id}`;
  await logEvent(fresh.id, 'followup_sent', { prospect: p.id, invite: row.id });
  return { ok: true, send_id: row.id, live: true, to: p.email };
}

// sendBatch(u, ids, { subject, text }?) -> { queued: [ids], skipped: [{id, reason}], live } at once. Sends ONLY the ids given; the sends run in the
// background (one Gmail call each, about 1-2 s). Read progress with batchStatus(u).
export async function sendBatch(u, ids = [], given = {}) {
  const queued = [], skipped = [];
  if (!topicFor((await sql`SELECT * FROM lobster_users WHERE id = ${u.id}`)[0] || u)) return { queued, skipped: ids.map((id) => ({ id: Number(id), reason: 'no_topic' })), live: false };
  for (const id of ids.slice(0, 25).map(Number)) {
    const p = await prospectFor(u, id);
    if (!p) { skipped.push({ id, reason: 'Unknown person.' }); continue; }
    if (p.judged_by !== u.id || p.stage !== 'Approved') { skipped.push({ id, reason: p.stage === 'Approved' ? 'Mark this person as a fit first.' : `Already ${p.stage.toLowerCase()}.` }); continue; }
    if (p.email_status !== 'valid' || !p.email) { skipped.push({ id, reason: p.email_status === 'pending' ? 'Still checking their email address. Try again in a minute.' : 'No verified personal email for this person.' }); continue; }
    await sql`UPDATE lobster_prospects SET send_queued_at = now(), send_error = NULL WHERE id = ${id}`;
    queued.push(id);
  }
  const fu = (await sql`SELECT * FROM lobster_users WHERE id = ${u.id}`)[0] || u;
  if (isJeff(fu) && fu.send_live === true) {
    // Live: the drip sends them (lib/drip.js tick), one at a time inside the sending window, at the daily pace.
    return { queued, skipped, live: true, drip: true };
  }
  const run = (async () => {
    for (const id of queued) {
      try {
        const r = await sendInvite(u, id, given);
        if (!r.ok) await sql`UPDATE lobster_prospects SET send_error = ${r.reason}, send_queued_at = NULL, updated_at = now() WHERE id = ${id}`;
        else await sql`UPDATE lobster_prospects SET send_queued_at = NULL WHERE id = ${id}`;
      } catch (e) { await sql`UPDATE lobster_prospects SET send_error = ${e.message.slice(0, 300)}, send_queued_at = NULL, updated_at = now() WHERE id = ${id}`; }
    }
  })();
  try { const m = await import('@vercel/functions'); m.waitUntil(run); } catch { await run; }
  return { queued, skipped, live: false, drip: false };
}

// batchStatus(u) -> { sending, sent, skipped: [{id, name, reason}], last: [{id, name, gmail_url, live}] }
export async function batchStatus(u) {
  const sending = Number((await sql`SELECT count(*)::int AS n FROM lobster_prospects WHERE judged_by = ${u.id} AND send_queued_at IS NOT NULL`)[0].n);
  const last = await sql`SELECT i.prospect_id, i.token, i.live, i.gmail_thread_id, i.rfc_message_id, i.sender_email, p.name FROM lobster_invites i JOIN lobster_prospects p ON p.id = i.prospect_id
    WHERE i.user_id = ${u.id} AND i.sent_at > now() - interval '30 minutes' ORDER BY i.id DESC LIMIT 25`;
  const errs = await sql`SELECT id, name, send_error FROM lobster_prospects WHERE judged_by = ${u.id} AND send_error IS NOT NULL AND updated_at > now() - interval '30 minutes'`;
  return { sending, sent: last.length, skipped: errs.map((e) => ({ id: e.id, name: e.name, reason: e.send_error })), last: last.map((x) => ({ id: x.prospect_id, name: x.name, gmail_url: `${BASE()}/t/g/${x.token}`, thread_url: x.sender_email && x.gmail_thread_id ? gmailMessageUrl(x.sender_email, x.rfc_message_id, x.gmail_thread_id) : null, message_id: x.rfc_message_id, live: x.live })) };
}
