// After a Good fit (Jeff, 15 Dec 2026: "it just keeps asking me to find 1 more again and again. the best thing
// would be getting them 100 ideal buyers to email"). The steps after the first good buyer:
//   invite_preview  the email Lobster would send, OK to send, with why this email works
//   invite_sent     link to the sent email in Gmail, what Lobster tracks
//   metrics         (any time) opens, replies, positive replies, bounces vs Jeff's 60-10-1 gold standard
//   more_wait       finding 10 more like the good one, each with a personal email (teaching wait card)
//   more_pick       the user crosses out who is not a fit; revenue + email use case on each row
//   more_done       the picked ones are invited
//   billing         free contacts used up: Stripe packs (lib/billing.js, nitrosend-lobsterbilling)
// Send, metrics and the 10-more search belong to nitrosend-lobster100 (lib/sendmail.js, lib/metrics.js,
// lib/batch.js). This file only draws the cards and calls them. Every module loads dynamically, so master keeps
// working before theirs land: without lib/sendmail.js these steps stay off and Good fit behaves as before.
import { sql, logEvent } from './db.js';

const mods = {};
async function mod(name) {
  if (name in mods) return mods[name];
  try { mods[name] = await import(`./${name}.js`); } catch { mods[name] = null; }
  return mods[name];
}
// Tests inject fake modules here (harness r20/walk.mjs); never used in production.
export function _setMods(m) { Object.assign(mods, m); }
export async function inviteLive() { const m = await mod('sendmail'); return !!(m && m.draftInvite && m.sendInvite); }

export const INVITE_STEPS = new Set(['topic', 'proof_link', 'calls_goal', 'invite_preview', 'invite_sent', 'metrics', 'more_wait', 'more_pick', 'more_done', 'billing']);
const GOLD = { open: 60, reply: 10, bounce: 1 };
const FREE_CONTACTS = 10;
// Drip pace quoted on the calls card (lobster100 owns the sending pace).
const DRIP_PER_DAY = 20;
// What to expect from each round (Jeff's numbers, JEFF-VOICE-METHOD.md: 1 in 20 paid calls -> customer; easier after ~25 calls).
const CALLS_EXPECT = {
  5: 'Jeff\'s rule: keep booking calls while each one gives you more than a page of notes.',
  10: 'The first calls feel hard. Jeff says they get much easier after about 25.',
  20: 'Jeff estimates about 1 in 20 paid calls turns into a customer, so plan on about 1 customer.',
};
const RRR_URL = 'https://winningbydesign.com/how-to-write-killer-sales-emails-at-scale/';

// Which invite step comes next. Only called once a buyer was marked a good fit and sending is live.
export function inviteStep(s) {
  const inv = s.inv || {};
  // The topic every invite names (Jeff, 15 Dec 14:41: the product's job, never a word from the recipient's title).
  if (!s.email_topic_ok && !inv.sent) return 'topic';
  // A third-party link for the email's last line (Jeff, 15 Dec: "More about {product}: <url>"), asked once.
  if (!s.proof_url && !s.proof_skipped && !inv.sent) return 'proof_link';
  // The gift-card budget, chosen in the app before the first send (Jeff, 15 Dec 15:0x).
  if (!s.calls_goal && !inv.sent) return 'calls_goal';
  // Jeff (15 Dec 14:36): no send without seeing WHO. The preview OKs the email; the list card OKs the people.
  if (!inv.sent && !inv.ok && !(s.more && s.more.direct)) return 'invite_preview';
  if (s.billing_needed) return 'billing';
  if (!s.more) return 'invite_sent';
  if (s.more.status !== 'done') return 'more_wait';
  if (!s.more.marked) return 'more_pick';
  return 'more_done';
}

// Names lose emoji and symbols everywhere (Jeff, 15 Dec: 'Bilal 🚀').
export const cleanName = (n) => String(n || '').replace(/[^\p{L}\p{M}\s'.,-]/gu, '').replace(/\s+/g, ' ').trim();
const first = (n) => cleanName(n).split(/\s+/)[0] || 'them';
const firstTitle = (t) => String(t || '').split(/\s*(?:,|;|\/|\bor\b)\s*/i)[0].trim();
const money = (v) => {
  if (v == null || v === '') return '';
  if (typeof v === 'string') return v.replace(/^~/, 'about ');
  if (v >= 1e9) return `$${(v / 1e9).toFixed(1).replace(/\.0$/, '')}B`;
  if (v >= 1e6) return `$${Math.round(v / 1e6)}M`;
  if (v >= 1e3) return `$${Math.round(v / 1e3)}K`;
  return `$${v}`;
};
const vol = (v) => (v == null || v === '' ? '' : typeof v === 'string' ? v : v >= 1e6 ? `${(v / 1e6).toFixed(1).replace(/\.0$/, '')}M emails a month` : v >= 1e3 ? `${Math.round(v / 1e3)}K emails a month` : `${v} emails a month`);
const EXPLAIN = (label) => ({ label, kind: 'explain', send: 'Explain this step and show proof it works' });

// Load what the next card needs, and apply the user's answer. Mutates s. Returns extra flags for the card.
export async function inviteAdvance(u, s, a) {
  const out = {};
  const [sm, mt, bt, bl] = await Promise.all([mod('sendmail'), mod('metrics'), mod('batch'), mod('billing')]);
  s.inv = s.inv || {};
  const p = s.lobster_good;
  // The person's row in lobster_prospects (lobster100): addProspect also starts the personal-email lookup
  // (ContactOut + NeverBounce) in the background. sendInvite refuses until email_status is 'valid'.
  if (p && !s.inv.pid && bt && bt.addProspect) {
    try {
      const r = await bt.addProspect(u, p);
      if (r && r.id) {
        s.inv.pid = r.id; s.inv.email_status = r.email_status || 'pending'; s.inv.started_at = Date.now();
        // The good-fit tap is the user's judgment: mark it so sendInvite accepts this person.
        if (bt.markFit) await bt.markFit(u, { fit: [r.id], not: [] }).catch(() => null);
      } else s.inv.no_email = (r && r.reason) || 'none';
    }
    catch (e) { s.inv.error = e.message; }
  }
  if (s.inv.pid && s.inv.email_status === 'pending') {
    const read = (bt && bt.prospectStatus) || (sm && sm.prospectStatus);
    if (read) { try { const r = await read(u, s.inv.pid); if (r && r.email_status) { s.inv.email_status = r.email_status; if (r.email || r.email_masked) s.inv.email = r.email || r.email_masked; } } catch { /* keep waiting */ } }
  }
  if (s.inv.email_status && !['pending', 'valid'].includes(s.inv.email_status)) s.inv.no_email = s.inv.email_status;
  // Gmail: the invite goes out from the user's own mailbox (lib/gmail.js).
  const gm = await mod('gmail');
  if (gm && gm.gmailStatus && !s.inv.sent && s.inv.pid) {
    try { const g = await gm.gmailStatus(u); s.inv.gmail = !!(g && g.connected); s.inv.gmail_email = (g && g.email) || null; s.sender = s.inv.gmail_email; } catch { /* unknown: let send try */ }
    if (s.inv.gmail === false && gm.gmailConnectUrl) { try { s.inv.connect_url = await gm.gmailConnectUrl(u); } catch { /* no link */ } }
  }
  if (a.metrics === true) out.view = 'metrics';
  if (u.send_live === false) out.testMode = true;
  if (u.proof_url && !s.proof_url && a.proof_change !== true) s.proof_url = u.proof_url;
  if (u.calls_goal && !s.calls_goal && a.calls_change !== true) s.calls_goal = u.calls_goal;
  // Third-party link: typed or pasted (via the user's AI), picked from the AI's web search, or skipped.
  if (Array.isArray(a.proof_options) && a.proof_options.length) {
    s.proof_options = a.proof_options.slice(0, 3).map((o) => ({ url: String(o.url || '').trim().slice(0, 300), title: String(o.title || '').slice(0, 100), source: String(o.source || '').slice(0, 40) })).filter((o) => /^https?:\/\//.test(o.url));
  }
  if (a.proof_pick != null && s.proof_options && s.proof_options[Number(a.proof_pick)]) a.proof_url = s.proof_options[Number(a.proof_pick)].url;
  if (a.proof_url) {
    const url = String(a.proof_url).trim().replace(/^(?!https?:\/\/)/, 'https://');
    let host = ''; try { host = new URL(url).hostname.replace(/^www\./, ''); } catch { /* bad url */ }
    const own = String(s.website || '').replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
    if (!host || !host.includes('.')) out.problem = 'That does not look like a link. Paste the full address, for example a YouTube video.';
    else if (own && (host === own || host.endsWith(`.${own}`))) out.problem = `That link is on ${own}. A link from someone else, like a review, a video or a news story, is what makes a stranger trust the email.`;
    else { await sql`UPDATE lobster_users SET proof_url = ${url} WHERE id = ${u.id}`; u.proof_url = url; s.proof_url = url; s.proof_skipped = false; s.proof_options = null; if (s.inv) s.inv.draft = null; out.lead = 'Link saved.'; await logEvent(u.id, 'proof_url', { host }); }
  }
  if (a.proof_skip === true) { s.proof_skipped = true; if (s.inv) s.inv.draft = null; }
  if (a.topic_change === true || a.topic_confirm === true || a.email_topic) { if (s.inv) s.inv.draft = null; }
  if (a.calls_goal != null) { const n = Math.max(1, Math.min(100, parseInt(a.calls_goal, 10) || 0)); if (n) { s.calls_goal = n; await sql`UPDATE lobster_users SET calls_goal = ${n} WHERE id = ${u.id}`; await logEvent(u.id, 'calls_goal', { n }); out.lead = `Saved: ${n} calls.`; } }
  if (a.calls_change === true) s.calls_goal = null;
  if (a.sender_change === true) out.view = 'sender';
  if (a.sender_request) { s.sender_request = String(a.sender_request).slice(0, 120); await logEvent(u.id, 'sender_request', { want: s.sender_request }); out.lead = `Saved: Jeff will connect ${s.sender_request}.`; }
  if (a.proof_change === true) { await sql`UPDATE lobster_users SET proof_url = NULL WHERE id = ${u.id}`; u.proof_url = null; s.proof_url = null; s.proof_skipped = false; s.proof_options = null; if (s.inv) s.inv.draft = null; }
  if (a.notify_me === true && !s.notify_requested) { s.notify_requested = new Date().toISOString(); await logEvent(u.id, 'notify_request', { what: s.inv && s.inv.gmail === false ? 'gmail_send' : 'find_more' }); out.lead = 'Done. Lobster will tell you here when it is ready.'; }
  if (a.topup_request === true && !s.topup_requested) { s.topup_requested = new Date().toISOString(); await logEvent(u.id, 'topup_request', { credits: s.credits ?? null }); }
  if (a.billing_check === true) out.billingCheck = true;
  // Edits come from the user's AI after the user types a change in the chat.
  if (a.invite_subject || a.invite_text) {
    const tpl = { subject: String(a.invite_subject || (s.inv.tpl && s.inv.tpl.subject) || '').slice(0, 140), body: String(a.invite_text || (s.inv.tpl && s.inv.tpl.body) || '').slice(0, 4000) };
    if (!/\{\{\s*first_name\s*\}\}/.test(tpl.body)) { out.problem = 'Lobster kept the old email: the new one must still start with {{first_name}}, so each person gets their own name.'; out.templateRejected = true; return out; }
    s.inv.tpl = tpl;
    const r = sm && sm.render ? sm.render(tpl, { name: p && p.name, title: p && p.title, company: p && p.company }, u) : { subject: tpl.subject, text: tpl.body };
    s.inv.draft = { ...(s.inv.draft || {}), subject: r.subject, text: r.text };
    s.inv.edited = true; out.lead = 'Updated.';
  }
  if (a.invite_change) out.changeAsked = String(a.invite_change).slice(0, 300);
  // Draft once per person.
  // Re-draft on every view until the user edits it, so template fixes reach cards already open.
  if (s.inv.pid && (!s.inv.draft || !s.inv.edited) && !s.inv.sent && sm && (s.proof_url || s.proof_skipped)) {
    try {
      const d = await sm.draftInvite(u, s.inv.pid);
      if (d && d.ok === false && d.reason === 'no_topic') s.email_topic_ok = false;
      if (d && (d.text || d.subject)) { s.inv.draft = { subject: d.subject, text: d.text, why: d.why || null }; s.inv.tpl = d.template ? { subject: d.template.subject, body: d.template.body } : null; }
    } catch (e) { s.inv.error = e.message; }
  }
  if (a.invite_send === true && a.confirm_send === true && s.inv.draft && !s.inv.sent && sm) {
    try {
      // The user approves this exact copy and how many $100 calls they can pay for (lobster100: approveCopy).
      const cap = Math.max(1, Math.min(50, Number(a.cap) || s.inv.cap || 10)); s.inv.cap = cap;
      // Approve the TEMPLATE (merge fields intact), so the 10 more each get their own name, not this person's.
      const approve = (bt && bt.approveCopy) || sm.approveCopy;
      const ap = approve ? await approve(u, { subject: s.inv.tpl && s.inv.tpl.subject, text: s.inv.tpl && s.inv.tpl.body, cap }) : { ok: true };
      if (ap && ap.ok === false) throw new Error(ap.reason || 'not approved');
      s.inv.copy_hash = ap && ap.copy_hash;
      const r = await sm.sendInvite(u, s.inv.pid);
      if (r && r.ok) { s.inv.sent = { gmail_url: r.gmail_url || null, send_id: r.send_id || null, live: !!r.live, at: new Date().toISOString() }; await logEvent(u.id, 'invite_sent_card', { pid: s.inv.pid }); }
      else if (r && /connect gmail/i.test(r.reason || '')) { s.inv.gmail = false; }
      else out.problem = `The invite did not send: ${(r && r.reason) || 'unknown reason'}. Nothing went out.`;
    } catch (e) { out.problem = `The invite did not send: ${e.message}. Nothing went out.`; }
  }
  // OK on the preview: show the list of who gets it (the good fit first, then up to 9 more like them).
  if (a.invite_ok === true && s.inv.draft && !s.inv.sent) { s.inv.ok = true; a.find_more = true; s.more_direct = false; }
  if (s.inv.ok && s.inv.pid && !s.inv.good_row && bt && bt.prospectRow) { try { s.inv.good_row = await bt.prospectRow(u, s.inv.pid); } catch { /* card uses the LinkedIn person */ } }
  // 10 more like the good one.
  const credits = bl && bl.getCredits ? await bl.getCredits(u.id).catch(() => null) : null;
  if (credits) s.credits = credits.balance;
  if (a.find_more === true || out.billingCheck) {
    if (credits && credits.balance <= 0) { s.billing_needed = true; if (out.billingCheck) out.problem = 'Lobster does not see a payment yet. It can take a minute.'; }
    else if (bt && bt.findMore) {
      s.billing_needed = false;
      try { const r = await bt.findMore(u, s.inv.ok && s.inv.pid && !s.inv.sent ? 9 : 10); const filling = r.status === 'done' && !(r.rows || []).length && r.left === 0 && s.inv.ok; s.more = { direct: !!(s.more_direct && !s.lobster_good), filling, status: r.status === 'none' ? 'done' : filling ? 'running' : r.status || 'running', none: r.status === 'none', note: r.note || '', left: r.left, rows: r.rows || [], started_at: Date.now(), marked: false }; }
      catch (e) { out.problem = `The search did not start: ${e.message}.`; }
    }
  }
  if (s.more && s.more.status !== 'done' && bt && bt.findMore) {
    try { const r = await bt.findMore(u, s.inv.ok && s.inv.pid && !s.inv.sent ? 9 : 10); const still = s.more.filling && r.status === 'done' && !(r.rows || []).length; s.more.status = still ? 'running' : (r.status === 'none' ? 'done' : r.status || s.more.status); s.more.rows = r.rows || s.more.rows; if (!still) s.more.filling = false; } catch { /* keep waiting */ }
  }
  // Before the user picks from the 10: is an email approved, and does the approved cap cover the picks?
  // (Advisor 15 Dec: without this, the direct 'find 10 more' path judged rows, then sendBatch skipped them all.)
  const rows0 = (s.more && s.more.status === 'done' && s.more.rows) || [];
  if (rows0.length && !s.more.marked && sm && sm.draftInvite) {
    try {
      const d = await sm.draftInvite(u, rows0[0].id);
      if (d && d.ok !== false) { s.more.approved_copy = !!d.approved; s.more.tpl = d.template || s.inv.tpl || null; s.more.sample = { subject: d.subject, text: d.text, to: rows0[0].name }; }
      const b = bt && bt.budgetFor ? await bt.budgetFor(u) : null;
      s.more.invites_ok = b ? b.invites_ok : null; s.more.live_sent = b ? b.sent : 0;
    } catch { /* card falls back to the approve box */ }
  }
  const sendPicked = async (ids) => {
    const q = await bt.sendBatch(u, ids);
    s.more.queued = (s.more.queued || 0) + (q && Array.isArray(q.queued) ? q.queued.length : 0);
    if (q && typeof q.live === 'boolean') s.more.live = q.live;
    s.more.drip = !!(q && q.drip);
    s.more.skipped = (q && q.skipped) || [];
    if (!(q && typeof q.live === 'boolean')) s.more.live = !!(q && Array.isArray(q.queued) && q.queued.some((x) => x && x.live));
  };
  const approveTpl = async (tpl, cap) => {
    const approve = (bt && bt.approveCopy) || (sm && sm.approveCopy);
    const ap = approve ? await approve(u, { subject: tpl && tpl.subject, text: tpl && tpl.body, cap }) : { ok: false, reason: 'Approving is not available.' };
    if (ap && ap.ok === false) throw new Error(ap.reason || 'not approved');
    s.inv.copy_hash = ap && ap.copy_hash; s.inv.cap = cap;
    return ap;
  };
  if (a.send_now === true && a.confirm_send === true && s.more && s.more.status !== 'done' && s.inv.ok && s.inv.pid) { s.more.status = 'done'; s.more.filling = false; s.more.rows = []; a.fit_ids = [Number(s.inv.pid)]; a.not_fit_ids = []; }
  // The user's picks from the 10.
  // SAFETY (Jeff 14:49): only the card's Send button sends (confirm_send). Typed text never sends; the AI cannot send for the user.
  if ((Array.isArray(a.fit_ids) || Array.isArray(a.not_fit_ids)) && a.confirm_send !== true) { out.problem = 'Nothing was sent. To send, tap Send in the card.'; a.fit_ids = undefined; a.not_fit_ids = undefined; }
  if (s.more && s.more.status === 'done' && !s.more.marked && (Array.isArray(a.fit_ids) || Array.isArray(a.not_fit_ids)) && bt && bt.markFit) {
    const fit = (a.fit_ids || []).map(Number); const not = (a.not_fit_ids || []).map((id) => ({ id: Number(id), reason: '' }));
    let ok = true;
    if (a.approve === true || s.inv.ok) {
      const cap = Math.min(100, fit.length + (s.more.live_sent || 0));
      try { await approveTpl((s.inv.ok && s.inv.tpl) || s.more.tpl || s.inv.tpl, cap); s.more.approved_copy = true; } catch (e) { ok = false; out.problem = `The email was not approved: ${e.message}.`; }
    } else if (!s.more.approved_copy) { ok = false; out.problem = 'Approve the email first, so Lobster knows what to send.'; }
    if (ok) {
      try { const r = await bt.markFit(u, { fit, not }); s.more.marked = true; s.more.approved = (r && r.approved) ?? fit.length; } catch (e) { out.problem = e.message; }
      if (s.more.marked && fit.length && bt.sendBatch) { try { await sendPicked(fit); s.more.fit = fit; if (s.inv.ok && s.inv.pid && fit.includes(Number(s.inv.pid))) s.inv.sent = { batch: true, at: new Date().toISOString() }; } catch (e) { s.more.send_error = e.message; } }
    }
  }
  // Send the ones skipped for a cap or approval reason, after approving again with a higher cap.
  if (a.resend_skipped === true && a.confirm_send === true && s.more && (s.more.skipped || []).length && bt && bt.sendBatch) {
    const ids = s.more.skipped.map((x) => x.id);
    try {
      const b = bt.budgetFor ? await bt.budgetFor(u) : { sent: 0 };
      await approveTpl(s.more.tpl || s.inv.tpl, Math.min(100, (b.sent || 0) + ids.length + Math.max(0, Number(a.cap) || 0)));
      await sendPicked(ids);
    } catch (e) { out.problem = `Not sent: ${e.message}.`; }
    s.more.resent = true;
  }
  if (a.find_another === true) { s.inv = {}; }
  if (a.reply_id != null && a.positive != null && bt && bt.markReply) { try { await bt.markReply(u, Number(a.reply_id), a.positive === true || a.positive === 'true'); out.lead = 'Saved.'; out.view = 'metrics'; } catch (e) { out.problem = e.message; } }
  // After a send: which emails went out, each with a direct Gmail link (Jeff 14:48), and whether more are still sending.
  if (inviteStep(s) === 'more_done' && (sm && sm.batchStatus || bt && bt.batchStatus)) {
    try { out.batch = await (bt.batchStatus || sm.batchStatus)(u); } catch { /* card shows the count only */ }
  }
  if (out.view === 'metrics') {
    if (mt && mt.metricsFor) { try { out.metrics = await mt.metricsFor(u); } catch { /* card says no numbers yet */ } }
  }
  if (inviteStep(s) === 'billing' && bl && bl.checkoutUrl) {
    const packs = (bl.PACKS || []);
    out.packs = await Promise.all(packs.map(async (pk) => ({ ...pk, url: await bl.checkoutUrl(u, pk.id).catch(() => null) })));
  }
  return out;
}

// Metrics as card rows: counts next to percentages ("0% open" on 1 send reads as a failure).
function metricRows(m) {
  const sent = m.sent || 0;
  const line = (n, pct) => (sent ? `${pct ?? Math.round((100 * (n || 0)) / sent)}% (${n || 0} of ${sent})` : 'none yet');
  return [
    ['', 'You', 'Lobster gold standard'],
    ['Sent', String(sent), ''],
    ['Opened', line(m.opened, m.open_pct), `${GOLD.open}% or more`],
    ['Replied', line(m.replied, m.reply_pct), `${GOLD.reply}% or more`],
    ['Positive replies', line(m.positive, m.positive_pct), ''],
    ['Bounced', line(m.bounced, m.bounce_pct), `under ${GOLD.bounce}%`],
  ];
}
const metricsMd = (rows) => `| ${rows[0].join(' | ')} |\n|---|---|---|\n${rows.slice(1).map((r) => `| ${r.join(' | ')} |`).join('\n')}`;

const WHY = {
  invite_preview: (d) => `Jeff tried many kinds of cold email. This one gets at least 1 reply in 10, about 10 times the usual rate, because it offers to pay the person for their time. It follows the [Relevance, Request, Reward method from Winning by Design](${(d && d.why && d.why.rrr_url) || RRR_URL}): why them, what you ask, what they get. This is the only cold email format that has worked for Jeff.`,
  invite_sent: 'Jeff\'s rule for cold email: at least 60% of people open it, at least 10% reply, and under 1% bounce. Below that, email providers start sending your mail to spam. Jeff\'s paid-call invites stay far above it, so they protect your sender reputation instead of hurting it.',
  metrics: 'Jeff\'s rule for cold email: at least 60% opens, at least 10% replies, under 1% bounces. Most cold email gets about 1 reply in 100. Some mail apps block the open count, so opens are a low estimate.',
  more_wait: 'Lobster only keeps people with a personal email. Jeff never emails buyers at work: an offer to pay them reads like a job offer at their work address.',
  more_pick: 'Each person you keep gets the same invite you approved. A person you cross out is skipped, and Lobster skips people like them next time.',
  more_done: 'Jeff estimates about 1 in 20 paid calls turns into a customer. The first calls feel hard; after about 25 they get much easier.',
  billing: 'A contact is used only when Lobster finds the person and a personal email that will not bounce. People Lobster cannot reach cost nothing.',
};

// The card for an invite step. Returns { say, ui, model_note? } in the same shape intake's reply() builds.
export function inviteCard(step, s, extra = {}) {
  const r = inviteCard0(step, s, extra);
  if (extra.problem && r.ui) { r.ui.say = `${extra.problem} ${r.ui.say || ''}`.trim(); r.say = `${extra.problem}\n\n${r.say}`; }
  return r;
}
function inviteCard0(step, s, extra = {}) {
  const p = { ...(s.lobster_good || {}) }; if (p.name) p.name = cleanName(p.name);
  const inv = s.inv || {};
  const name = first(p.name);
  const like = p.name ? `like ${name}` : 'who match your buyer';
  const ui = {};
  let say; let note = '';
  if (extra.view === 'sender') {
    ui.say = s.sender ? `Invites send from ${s.sender}, the Gmail connected to Lobster.` : 'No Gmail is connected to Lobster yet.';
    ui.note = 'To send from a different address, that Gmail has to be connected to Lobster. Jeff connects mailboxes by hand for now. Type the address you want in the box, and Jeff gets the request.';
    ui.input = { placeholder: 'For example: you@yourcompany.com', button: 'Request it', field: 'sender_request', secondary: true };
    ui.buttons = [{ label: 'Keep this address', args: {}, primary: true }];
    say = `${ui.say}\n\n${ui.note}`;
    return { say, ui, step: 'sender' };
  }
  const view = extra.view === 'metrics' ? 'metrics' : step;
  if (view === 'metrics') {
    const m = extra.metrics || { sent: 0 };
    ui.table = metricRows(m);
    ui.say = m.sent ? (m.mode === 'test' ? 'Your test sends so far (these went to your own inbox):' : 'How your invites are doing:') : 'No invites have gone out yet, so there are no numbers yet.';
    if (m.note && m.sent) ui.hint = m.note;
    if (Array.isArray(m.replies) && m.replies.length) ui.replies = m.replies.filter((x) => x.positive == null).slice(0, 5).map((x) => ({ id: x.id, name: x.name, snippet: String(x.snippet || '').slice(0, 140), gmail_url: x.gmail_url || null }));
    if (ui.replies && !ui.replies.length) delete ui.replies;
    ui.buttons = [{ label: 'Back', args: {}, primary: true }, EXPLAIN('What do these mean?')];
    ui.next = 'Ask "how are my invites doing?" any time to see this again.';
    say = `${ui.say}\n\n${metricsMd(ui.table)}`;
    ui.why = WHY.metrics;
    return { say, ui, step: 'metrics' };
  }
  if (step === 'calls_goal') {
    const opt = (n) => {
      const inv = n * 10; const days = Math.ceil(inv / DRIP_PER_DAY);
      return { segment: `${n} calls`, line: `$${(n * 100).toLocaleString('en-US')} in gift cards · about ${inv} invites · about ${days} day${days === 1 ? '' : 's'} of sending`, why: CALLS_EXPECT[n], args: { calls_goal: n } };
    };
    ui.say = 'How many calls do you want in your first round?';
    ui.options = [opt(5), opt(10), opt(20)];
    ui.note = `Jeff's invites get about 1 reply in 10, so Lobster plans about 10 invites for each call. Pace: up to ${DRIP_PER_DAY} a day to start, spread over weekdays 8am to 5pm. It goes up by 10 a day (up to 50) only while opens stay at 60% or more, replies at 10% or more and bounces under 1%. Once this many people say yes, Lobster stops offering the gift card and stops sending.`;
    ui.buttons = [EXPLAIN('How do I choose?')];
    ui.why = 'Each call costs $100, paid to the person before the call. Jeff estimates about 1 in 20 of these calls turns into a customer. The first calls feel hard; after about 25 they get much easier. Jeff\'s rule: keep booking calls while each one gives you more than a page of notes.';
    ui.next = 'Next: the email Lobster will send, for you to check.';
    say = `${ui.say}\n\n${ui.options.map((o) => `- **${o.segment}**: ${o.line}. ${o.why}`).join('\n')}\n\n${ui.note}\n\n${ui.next}`;
    return { say, ui, step, model_note: 'If the user types a number of calls, call lobster_answer {calls_goal: <number>}.' };
  }
  if (step === 'topic') {
    const brand = s.brand || s.website || 'your product';
    const t = s.email_topic;
    ui.say = t
      ? `Every invite asks how the person runs ${t} today. Is "${t}" the job ${brand} does?`
      : `In 2 to 4 words, what job does ${brand} do for people? Every invite asks how the person runs it today.`;
    ui.buttons = t ? [{ label: `Yes, use "${t}"`, args: { topic_confirm: true }, primary: true }, EXPLAIN('Why ask?')] : [EXPLAIN('Why ask?')];
    ui.input = { placeholder: t ? 'Or type a better one' : 'For example: email marketing', button: t ? 'Use this' : 'Save', field: 'email_topic', fixed: { topic_confirm: true }, secondary: !!t };
    ui.why = `The email says "how you run ${t || 'email marketing'} today". It must name the job ${brand} does, the same for everyone, not words from each person's job title. A title like "Head of Growth" would make the email ask about growth instead of your product.`;
    ui.next = 'Next: a link that shows your product is real, then the email.';
    say = `${ui.say}\n\n${ui.next}`;
    return { say, ui, step, model_note: `If the user types a topic, call lobster_answer {email_topic: "<2-4 lowercase words>", topic_confirm: true}.` };
  }
  if (step === 'proof_link') {
    const brand = s.brand || s.website || 'your product';
    if (s.proof_options && s.proof_options.length) {
      ui.say = `Which link should the email end with? It reads "More about ${brand}: <link>".`;
      ui.options = s.proof_options.map((o, i) => ({ segment: o.title || o.url, line: o.source || '', why: o.url, args: { proof_pick: i }, send: `Use ${o.url}` }));
      ui.buttons = [{ label: 'Skip the link', args: { proof_skip: true } }, EXPLAIN('Why a link?')];
      ui.chat = 'None of these? Paste your own link in the chat box below.';
    } else {
      ui.say = `Do you have a go-to link that shows ${brand} is real, like a video, a review or a news story? It goes at the end of the email: "More about ${brand}: <link>".`;
      ui.buttons = [{ label: 'Find one', send: `Find 2 or 3 links from other websites that show ${brand} is real (a video, a review or a news story), not ${s.website || 'our own site'}. Then show them in the Lobster card.`, primary: true }, { label: 'Skip the link', args: { proof_skip: true } }, EXPLAIN('Why a link?')];
      ui.chat = 'Have one? Paste it in the chat box below.';
    }
    ui.why = `A stranger checks who you are before replying. A link from someone else, like Jeff's YouTube interview about Nitrosend, shows the product is real. Your own website does not do that.`;
    ui.next = 'Next: the email Lobster will send, for you to check.';
    say = `${ui.say}${ui.options ? `\n\n${s.proof_options.map((o, i) => `${i + 1}. [${o.title || o.url}](${o.url})${o.source ? ` (${o.source})` : ''}`).join('\n')}` : ''}\n\n${ui.next}`;
    note = `If the user pastes or types a link, call lobster_answer {proof_url: "<the link>"}. If the user asks you to find one: web-search for 2 or 3 pages on OTHER websites about ${brand} (a YouTube video, a review, a news story; never ${s.website || 'their own site'}), then call lobster_answer {proof_options: [{url, title, source}]}. Do not list the links in the chat; the card shows them.`;
    return { say, ui, step, model_note: note };
  }
  if (step === 'invite_preview') {
    if (inv.no_email && !inv.draft) {
      ui.say = `Lobster could not find a personal email for ${p.name || 'this person'}. Lobster only emails buyers at a personal address.`;
      ui.buttons = [{ label: 'Find 10 more with personal emails', args: { find_more: true }, primary: true }, { label: 'Show me another one', args: { find_another: true } }, EXPLAIN('Why personal email?')];
      ui.why = WHY.more_wait;
      ui.next = 'Next: Lobster finds 10 people like this one who have a personal email.';
      say = `${ui.say}\n\n${ui.next}`;
      return { say, ui, step };
    }
    const d = inv.draft || {};
    const to = inv.email ? `${p.name} <${inv.email}>` : p.name;
    ui.say = `${extra.lead ? `${extra.lead} ` : ''}Here is the email Lobster will send to ${name}. Does it look right?`;
    ui.email = { to, subject: d.subject || '', text: d.text || '' };
    if (inv.email_status === 'pending') {
      // The personal-email lookup is still running: show the email now, and the Send button once the address is in.
      ui.say = `${extra.lead ? `${extra.lead} ` : ''}Here is the email Lobster will send to ${name}. Lobster is still finding ${name}'s personal email.`;
      ui.wait = { started_at: inv.started_at || Date.now(), eta: 20, ready: ['email'], ticks: [
        { k: 'email', label: `Look up ${name}'s personal email` },
        { k: 'email', label: 'Check the email will not bounce' },
      ] };
      ui.buttons = [{ label: 'Show me another one', args: { find_another: true } }, EXPLAIN('Why this email?')];
    } else if (inv.gmail === false && inv.connect_url) {
      ui.say = `${extra.lead ? `${extra.lead} ` : ''}Here is the email Lobster will send to ${name}. Connect your Gmail so it comes from you.`;
      ui.buttons = [{ label: 'Connect Gmail', url: inv.connect_url, primary: true }, { label: 'I connected it', args: { gmail_check: true } }, EXPLAIN('Why this email?')];
    } else if (inv.gmail === false) {
      // Self-serve Gmail connect is not built yet (lobster100, 15 Dec): say so plainly, never a dead button.
      ui.say = `${extra.lead ? `${extra.lead} ` : ''}Here is the email Lobster will send to ${name}. Sending from your own Gmail is coming soon: Jeff is testing it on his own account first.`;
      ui.buttons = s.notify_requested ? [{ label: 'Show me another one', args: { find_another: true } }, EXPLAIN('Why this email?')]
        : [{ label: 'Tell me when it is ready', args: { notify_me: true }, primary: true }, { label: 'Show me another one', args: { find_another: true } }, EXPLAIN('Why this email?')];
    } else {
      ui.buttons = [{ label: 'Looks good: show who gets it', args: { invite_ok: true }, primary: true }, { label: 'Show me another one', args: { find_another: true } }, EXPLAIN('Why this email?')];
    }
    if (extra.testMode) ui.hint = `Test mode: this goes to your own email first, marked [TEST].`;
    // Settings for every email, shown as one line of small links under the email (not more big buttons).
    ui.settings = [s.email_topic && { label: `Topic: ${s.email_topic}`, args: { topic_change: true } }, s.calls_goal && { label: `Calls: ${s.calls_goal}`, args: { calls_change: true } }, s.proof_url && { label: 'Link: change', args: { proof_change: true } }].filter(Boolean);
    if (s.email_topic) ui.topic = s.email_topic;
    if (s.sender) { ui.sender = s.sender; ui.settings.unshift({ label: `From: ${s.sender}`, args: { sender_change: true } }); }
    if (s.proof_url) { ui.links = [{ label: `Link in the email: ${s.proof_url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 50)}`, url: s.proof_url }]; }
    ui.why = WHY.invite_preview(d);
    ui.next = `Next: you see the list of people who get this email, ${name} first. Nothing sends until you tap Send.`;
    say = `${ui.say}\n\n**Subject:** ${d.subject || ''}\n\n${d.text || ''}\n\n${ui.next}`;
    // Wording is locked to Jeff's RRR template (lobster100 3e7afe1); only topic, link, sender and calls change.
    note = extra.changeAsked
      ? `The user asked: "${extra.changeAsked}". The email wording is fixed to Jeff's tested template and cannot be edited. Tell the user in one short line that the topic, the link, the sender and the number of calls can be changed with the Change links in the card. Do not show the email.`
      : 'The email wording is fixed to Jeff\'s tested template. If the user asks to change it, say in one short line that the Change links in the card set the topic, link, sender and number of calls.';
    return { say, ui, step, model_note: note };
  }
  if (step === 'invite_sent') {
    const url = inv.sent && inv.sent.gmail_url;
    ui.say = inv.sent && inv.sent.live === false
      ? `Test sent. It went to your own inbox, marked [TEST to ${name}'s address], so you can see exactly what ${name} would get.${url ? ` [Open it in Gmail](${url})` : ''}`
      : `Sent to ${p.name || 'your buyer'}.${url ? ` [Open the sent email in Gmail](${url})` : ''}`;
    ui.note = 'Lobster tracks how many people open your invites, reply, and reply yes. Ask "how are my invites doing?" any time to see your numbers next to Jeff\'s gold standard.';
    ui.buttons = [{ label: `Find 10 more like ${name}`, args: { find_more: true }, primary: true }, { label: 'See my numbers', args: { metrics: true } }, EXPLAIN('Why track this?')];
    ui.why = WHY.invite_sent;
    ui.next = `Next: Lobster finds 10 more people like ${name} who have a personal email. You pick who fits.`;
    say = `${ui.say}\n\n${ui.note}\n\n${ui.next}`;
    return { say, ui, step };
  }
  if (step === 'more_wait') {
    const t = firstTitle(s.buyer_title);
    ui.say = s.more && s.more.filling
      ? `Lobster is still finding more people ${like} who have a personal email that works. The list fills in here as they are found.`
      : `Lobster is finding 10 more people ${like}. This takes about a minute.`;
    ui.wait = {
      say: ui.say, started_at: (s.more && s.more.started_at) || Date.now(), eta: 60, ready: ['more'],
      ticks: [
        { k: 'more', label: `Search LinkedIn for more ${t} at ${String(s.buyer_company || 'companies like this').slice(0, 50)}` },
        { k: 'more', label: 'Find a personal email for each person' },
        { k: 'more', label: 'Check each email will not bounce' },
        { k: 'more', label: 'Estimate each company\'s revenue and how much email it sends' },
      ],
      teach: `Why: ${WHY.more_wait}`,
      tip: 'Jeff\'s rule: 1 in 100 is the magic number. For 1 advisor, send 100 invites. For 5, send 500.',
    };
    ui.buttons = s.more && s.more.filling && s.inv && s.inv.pid ? [{ label: `Send to ${name} now`, args: { send_now: true, confirm_send: true } }, EXPLAIN('Why personal email?')] : [EXPLAIN('Why personal email?')];
    if (s.more && s.more.filling) { ui.wait.eta = 600; ui.wait.started_at = Date.now(); }
    ui.next = 'Next: you see the full list and drop anyone who is not a fit. Nothing sends until you tap Send.';
    say = `${ui.say}\n\n${ui.next}`;
    return { say, ui, step };
  }
  if (step === 'more_pick') {
    const rows0 = (s.more && s.more.rows) || [];
    const good = s.inv && s.inv.ok && s.inv.pid && s.inv.good_row ? [{ ...s.inv.good_row, id: s.inv.pid, good: true }] : s.inv && s.inv.ok && s.inv.pid && s.lobster_good ? [{ id: s.inv.pid, name: s.lobster_good.name, title: s.lobster_good.title, company: s.lobster_good.company, linkedin: s.lobster_good.linkedin, website: s.lobster_good.website, good: true, email_status: s.inv.email_status }] : [];
    const rows = [...good, ...rows0.filter((r) => !good.some((g) => Number(g.id) === Number(r.id)))];
    if (!rows.length && s.more && s.more.none) {
      ui.say = `Finding 10 more people ${like} for your own buyer is coming soon. Jeff is testing it on his own campaign first.`;
      ui.buttons = [...(s.notify_requested ? [] : [{ label: 'Tell me when it is ready', args: { notify_me: true }, primary: true }]), { label: 'See my numbers', args: { metrics: true } }];
      say = ui.say;
      return { say, ui, step };
    }
    if (!rows.length) {
      ui.say = s.more && s.more.left === 0 ? `Lobster's list of checked buyers ${like} is empty right now. New people are added as their emails are checked. Try again in a few minutes.` : `Lobster did not find anyone new with a personal email this time. Lobster can search again.`;
      ui.buttons = [{ label: 'Search again', args: { find_more: true }, primary: true }, { label: 'See my numbers', args: { metrics: true } }];
      say = ui.say;
      return { say, ui, step };
    }
    ui.say = s.inv && s.inv.ok
      ? (rows.length === 1 ? `${first(rows[0].name)} will get this email. Nothing sends until you tap Send.` : `These ${rows.length} people will get this email. Drop anyone who is not a fit. Nothing sends until you tap Send.`)
      : `Lobster found ${rows.length} people ${like}, each with a personal email. Tap anyone who is not a fit.`;
    if (s.more && s.more.none && good.length) ui.note = `Finding more people ${like} for your own buyer is coming soon, so this list has ${name} only.`;
    ui.people = rows.map((r) => ({ id: r.id, name: cleanName(r.name) + (r.good ? ' (your pick)' : ''), linkedin: r.linkedin, line: `${r.title || ''}${r.company ? ` at ${r.company}` : ''}`, url: r.website ? (/^https?:/.test(r.website) ? r.website : `https://${r.website}`) : null, facts: [money(r.est_revenue) && `Revenue ${money(r.est_revenue)}`, vol(r.est_monthly_volume)].filter(Boolean).join(' · ') || 'Revenue and email volume: not estimated yet', use: r.use_case || '' }));
    delete ui.hint;
    if (s.sender) ui.sender = s.sender;
    const m = s.more || {};
    const needApprove = !(s.inv && s.inv.ok) && (!m.approved_copy || (m.live_sent > 0 && m.invites_ok != null && m.invites_ok < rows.length));
    if (needApprove && m.sample) {
      // No approved email yet (or the approved number is used up): show the email and ask once, in the same tap.
      ui.email = { to: m.sample.to, subject: m.sample.subject || '', text: m.sample.text || '' };
      ui.email_label = `The email each person gets (shown for ${first(m.sample.to)}):`;
      delete ui.pick;
      ui.buttons = [{ label: `Approve email and send to ${rows.length}`, kind: 'people', args: { approve: true }, primary: true }, EXPLAIN('Why this email?')];
      ui.why = WHY.invite_preview(null);
    } else ui.buttons = [{ label: `Send to ${rows.length}`, kind: 'people', primary: true }, EXPLAIN('Why these people?')];
    ui.why = WHY.more_pick;
    ui.next = 'Next: each person on the list gets the email from your Gmail, with their own first name.';
    say = `${ui.say}\n\n${rows.map((r, i) => `${i + 1}. **${r.name}**, ${r.title || ''}${r.company ? ` at ${r.company}` : ''}${money(r.est_revenue) ? `. Revenue ${money(r.est_revenue)}` : ''}${r.use_case ? `. ${r.use_case}` : ''}`).join('\n')}\n\nReply with the numbers that are not a fit, or "all fit".\n\n${ui.next}`;
    return { say, ui, step, model_note: 'Never send for the user: only the Send button in the card sends. If the user types a change (who sends it, the wording, who is on the list), call lobster_answer {answer: "<their words>"}.' };
  }
  if (step === 'more_done') {
    const n = (s.more && (s.more.queued ?? s.more.approved)) || 0;
    const sk = (s.more && s.more.skipped) || [];
    ui.say = !n ? (sk.length ? `Nothing was sent: ${sk[0].reason}` : 'Nobody was picked, so nothing was sent.')
      : s.more.live === false ? `${n} test invite${n === 1 ? '' : 's'} going to your own inbox now, marked [TEST], so you can check each one.`
      : s.more.drip ? `${n} invite${n === 1 ? '' : 's'} queued. Lobster sends them from your Gmail at up to ${DRIP_PER_DAY} a day, weekdays 8am to 5pm.` : `${n} invite${n === 1 ? '' : 's'} going out from your Gmail now.`;
    if (n && sk.length) ui.hint = `${sk.length} not sent: ${sk[0].reason}`;
    const b = extra.batch;
    if (b) {
      const fit = new Set(((s.more && s.more.fit) || []).map(Number));
      const mine = (b.last || []).filter((x) => !fit.size || fit.has(Number(x.id)));
      if (mine.length) ui.sent = mine.map((x) => ({ name: cleanName(x.name), url: x.thread_url || x.gmail_url, live: x.live }));
      const still = Math.max(0, fit.size - mine.length - ((b.skipped || []).filter((x) => fit.has(Number(x.id))).length));
      if (b.sending && still) {
        ui.wait = { started_at: Date.now(), eta: 20 * still, ready: ['sent'], ticks: [{ k: 'sent', label: `Send ${still} more from your Gmail, one at a time` }] };
        ui.say = `${ui.say} ${still} still sending.`;
      }
    }
    ui.note = 'Lobster tracks opens, replies and yes replies. Ask "how are my invites doing?" any time.';
    ui.buttons = sk.length && !(s.more && s.more.resent)
      ? [{ label: `Approve and send the ${sk.length} skipped`, args: { resend_skipped: true, confirm_send: true }, primary: true }, { label: 'Find 10 more', args: { find_more: true } }, EXPLAIN('What happens next?')]
      : [{ label: 'Find 10 more', args: { find_more: true }, primary: true }, { label: 'See my numbers', args: { metrics: true } }, EXPLAIN('What happens next?')];
    ui.why = WHY.more_done;
    ui.next = 'Next: when someone replies yes, offer two times in their time zone. Jeff never sends a booking link.';
    say = `${ui.say}\n\n${ui.note}\n\n${ui.next}`;
    return { say, ui, step };
  }
  if (step === 'billing') {
    const packs = (extra.packs || []).filter((pk) => pk.url);
    ui.say = `You have no contacts left. Add more to keep inviting people ${like}.`;
    if (packs.length) {
      ui.packs = packs.map((pk) => ({ label: `${pk.contacts} contacts`, price: `$${pk.usd}`, each: `$${(pk.usd / pk.contacts).toFixed(2)} each`, url: pk.url }));
      ui.buttons = [{ label: 'I paid', args: { billing_check: true }, primary: true }, EXPLAIN('What counts as a contact?')];
      ui.next = 'Next: once you pay, Lobster finds your next 10 people.';
      say = `${ui.say}\n\n${ui.packs.map((pk) => `- [${pk.label} for ${pk.price}](${pk.url}) (${pk.each})`).join('\n')}\n\n${ui.next}`;
    } else {
      ui.say = `You have used your ${FREE_CONTACTS} free contacts. Jeff is adding paid packs now; until then he tops up accounts by hand.`;
      if (s.topup_requested) ui.say = `You have used your ${FREE_CONTACTS} free contacts. Jeff has your request for more and tops up accounts by hand. Tap Check again once he does.`;
      ui.buttons = s.topup_requested ? [{ label: 'Check again', args: { billing_check: true }, primary: true }, { label: 'See my numbers', args: { metrics: true } }]
        : [{ label: 'Ask Jeff for more', args: { topup_request: true }, primary: true }, { label: 'See my numbers', args: { metrics: true } }];
      say = ui.say;
    }
    ui.why = WHY.billing;
    return { say, ui, step };
  }
  return { say: '', ui, step };
}

// Free text typed in the chat, mapped to an invite step's fields (cached tool schemas send only `answer`).
export function mapInviteAnswer(step, t, yn) {
  if (/how are my|my numbers|metrics|open rate|reply rate|stats/i.test(t)) return { metrics: true };
  if (step === 'calls_goal') { const n = Number((t.match(/\d+/) || [])[0]); return n ? { calls_goal: n } : {}; }
  if (step === 'proof_link') {
    const m = t.match(/https?:\/\/\S+|\b[\w-]+(\.[\w-]+)+\/\S*/);
    if (m) return { proof_url: m[0].replace(/[).,]+$/, '') };
    if (/skip|no link|don'?t have|none/i.test(t)) return { proof_skip: true };
    const n = Number((t.match(/^\s*(\d)\b/) || [])[1]);
    if (n >= 1 && n <= 3) return { proof_pick: n - 1 };
    return {};
  }
  if (/^\s*(continue|next|go on|go|ok continue)\s*[.!]?\s*$/i.test(t)) return {};
  if (step === 'more_pick' || step === 'more_done' && !/more|another|next/i.test(t)) return /\bfrom\b.*@|send from|sender/i.test(t) ? { sender_change: true } : {};
  if (step === 'invite_preview') {
    if (/\bfrom\b.*@|send from|sender/i.test(t)) return { invite_change: t };
    if (yn === 'yes' || /looks good|show who/i.test(t)) return { invite_ok: true };
    if (yn === 'yes' || /^send/i.test(t)) return { invite_send: true };
    if (/another|someone else|skip/i.test(t)) return { find_another: true };
    if (/10 more|ten more|more like/i.test(t)) return { find_more: true };
    return { invite_change: t };
  }
  if (step === 'invite_sent' || step === 'more_done') {
    if (/more|another|next|yes/i.test(t)) return { find_more: true };
  }
  if (step === 'billing' && /paid|done|bought/i.test(t)) return { billing_check: true };
  return {};
}

// Status keys for the card's poll (lobster_email_status): 'email' = the personal-email lookup finished,
// 'more' = the 10-more search finished. Read-only.
export async function inviteStatusKeys(u, s) {
  const keys = [];
  if (!s.lobster_good) return keys;
  const bt = await mod('batch');
  const inv = s.inv || {};
  if (inv.pid && inv.email_status === 'pending' && bt && bt.prospectStatus) {
    try { const r = await bt.prospectStatus(u, inv.pid); if (r && r.email_status && r.email_status !== 'pending') keys.push('email'); } catch { /* keep waiting */ }
  }
  if (s.more && s.more.status !== 'done' && bt && bt.findMore) {
    try { const r = await bt.findMore(u, 10); if (r && r.status === 'done' && (!s.more.filling || (r.rows || []).length)) keys.push('more'); } catch { /* keep waiting */ }
  }
  if (s.more && s.more.marked && bt && bt.batchStatus) {
    try { const r = await bt.batchStatus(u); if (!r.sending) keys.push('sent'); } catch { /* keep waiting */ }
  }
  return keys;
}
