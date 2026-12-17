// Open, reply and bounce tracking for Lobster invites, and the "my metrics" numbers against Jeff's gold standard.
import { sql, logEvent } from './db.js';
import { mailboxFor, gapi, gmailMessageUrl } from './gmail.js';
import { BASE } from './http.js';

export const GOLD = { open: 60, reply: 10, bounce: 1 };

const hdr = (msg, name) => (msg.payload?.headers || []).find((h) => h.name.toLowerCase() === name.toLowerCase())?.value || '';

// Checks the sender mailbox for replies and bounces on this user's live invites. At most once every 2 minutes.
export async function pollReplies(u, { force = false } = {}) {
  const m = await mailboxFor(u);
  if (!m) return { polled: false };
  const claimed = await sql`UPDATE lobster_mailboxes SET last_poll_at = now() WHERE id = ${m.id} AND (${force} OR last_poll_at IS NULL OR last_poll_at < now() - interval '2 minutes') RETURNING id`;
  if (!claimed.length) return { polled: false };
  const inv = await sql`SELECT i.*, p.replied_at, p.bounced_at FROM lobster_invites i JOIN lobster_prospects p ON p.id = i.prospect_id
    WHERE i.mailbox_id = ${m.id} AND i.live AND i.kind = 'initial' AND i.gmail_thread_id IS NOT NULL AND p.replied_at IS NULL AND p.bounced_at IS NULL AND i.sent_at > now() - interval '30 days'`;
  let replies = 0, bounces = 0;
  for (const i of inv) {
    try {
      const t = await gapi(m, `threads/${i.gmail_thread_id}?format=metadata&metadataHeaders=From&metadataHeaders=Date`);
      for (const msg of (t.messages || []).slice(1)) {
        const from = hdr(msg, 'From').toLowerCase();
        if (from.includes(m.email.toLowerCase())) continue;
        if (/mailer-daemon|postmaster/.test(from)) {
          await sql`UPDATE lobster_prospects SET bounced_at = now(), stage = 'Bounced', updated_at = now() WHERE id = ${i.prospect_id} AND bounced_at IS NULL`;
          bounces++;
        } else {
          await sql`UPDATE lobster_prospects SET replied_at = to_timestamp(${Number(msg.internalDate) / 1000}), reply_snippet = ${String(msg.snippet || '').slice(0, 300)},
            stage = CASE WHEN stage IN ('Invited', 'Opened') THEN 'Replied' ELSE stage END, updated_at = now() WHERE id = ${i.prospect_id} AND replied_at IS NULL`;
          replies++;
        }
        break;
      }
    } catch (e) { console.error('poll thread', i.id, e.message); }
  }
  // Bounces that arrive in their own thread name the failed address in X-Failed-Recipients.
  try {
    const l = await gapi(m, `messages?q=${encodeURIComponent('from:(mailer-daemon OR postmaster) newer_than:14d')}&maxResults=50`);
    for (const x of l.messages || []) {
      const msg = await gapi(m, `messages/${x.id}?format=metadata&metadataHeaders=X-Failed-Recipients`);
      const failed = hdr(msg, 'X-Failed-Recipients').toLowerCase().split(/[,\s]+/).filter(Boolean);
      for (const f of failed) {
        const r = await sql`UPDATE lobster_prospects p SET bounced_at = now(), stage = 'Bounced', updated_at = now()
          FROM lobster_invites i WHERE i.prospect_id = p.id AND i.live AND i.mailbox_id = ${m.id} AND lower(i.to_email) = ${f} AND p.bounced_at IS NULL RETURNING p.id`;
        bounces += r.length;
      }
    }
  } catch (e) { console.error('poll bounces', e.message); }
  if (replies || bounces) await logEvent(u.id, 'poll_replies', { replies, bounces });
  return { polled: true, replies, bounces };
}

const pct = (a, b) => (b ? Math.round((1000 * a) / b) / 10 : 0);

// metricsFor(u) -> { sent, opened, replied, positive, bounced, *_pct, gold, replies: [{id, name, company, snippet, positive}] }
export async function metricsFor(u, { poll = true } = {}) {
  if (poll) { try { await pollReplies(u); } catch (e) { console.error('pollReplies', e.message); } }
  const live = !!(await sql`SELECT 1 FROM lobster_invites WHERE user_id = ${u.id} AND live AND kind = 'initial' LIMIT 1`).length;
  if (!live) {
    // Test mode (nothing sent to a real person yet): count the test sends to the user's own address.
    const t = await sql`SELECT * FROM lobster_invites WHERE user_id = ${u.id} AND NOT live AND kind = 'initial'`;
    const o = t.filter((i) => i.first_open_at).length;
    return { mode: 'test', sent: t.length, opened: o, replied: 0, positive: 0, bounced: 0, open_pct: pct(o, t.length), reply_pct: 0, positive_pct: 0, bounce_pct: 0, gold: GOLD,
      note: 'Test sends only: these went to your own address. Real numbers start with your first real send.', replies: [] };
  }
  const rows = await sql`SELECT p.*, i.token FROM lobster_prospects p JOIN lobster_invites i ON i.prospect_id = p.id AND i.live AND i.kind = 'initial' WHERE i.user_id = ${u.id}`;
  const sent = rows.length;
  const opened = rows.filter((p) => p.opened_at || p.replied_at).length;
  const replied = rows.filter((p) => p.replied_at).length;
  const positive = rows.filter((p) => p.positive).length;
  const bounced = rows.filter((p) => p.bounced_at).length;
  return {
    mode: 'live', sent, opened, replied, positive, bounced,
    open_pct: pct(opened, sent), reply_pct: pct(replied, sent), positive_pct: pct(positive, sent), bounce_pct: pct(bounced, sent),
    gold: GOLD,
    note: 'Opens are a lower bound: some mail apps block tracking images. Replies and bounces are read from the sending Gmail.',
    replies: rows.filter((p) => p.replied_at).sort((a, b) => new Date(b.replied_at) - new Date(a.replied_at)).slice(0, 20)
      .map((p) => ({ id: p.id, name: p.name, company: p.company, snippet: p.reply_snippet, positive: p.positive, gmail_url: `${BASE()}/t/g/${p.token}` })),
  };
}

// Open pixel hit. Ignored within 60 s of sending and within 10 minutes of the sender opening their own sent copy
// through the Lobster Gmail link (Gmail loads images in the sender's Sent view too).
export async function recordOpen(token) {
  const i = (await sql`SELECT * FROM lobster_invites WHERE token = ${token}`)[0];
  if (!i) return;
  const now = Date.now();
  if (now - new Date(i.sent_at).getTime() < 60000) return;
  if (i.sender_view_at && now - new Date(i.sender_view_at).getTime() < 600000) return;
  await sql`UPDATE lobster_invites SET open_count = open_count + 1, first_open_at = COALESCE(first_open_at, now()) WHERE id = ${i.id}`;
  if (i.live) await sql`UPDATE lobster_prospects SET opened_at = COALESCE(opened_at, now()), open_count = open_count + 1,
    stage = CASE WHEN stage = 'Invited' THEN 'Opened' ELSE stage END, updated_at = now() WHERE id = ${i.prospect_id}`;
}

// Sender opens the "see it in Gmail" link: stamp it so their own view does not count as an open, then redirect.
export async function senderView(token) {
  const i = (await sql`UPDATE lobster_invites SET sender_view_at = now() WHERE token = ${token} RETURNING *`)[0];
  if (!i) return null;
  const m = (await sql`SELECT email FROM lobster_mailboxes WHERE id = ${i.mailbox_id}`)[0];
  return gmailMessageUrl(m?.email || i.sender_email, i.rfc_message_id, i.gmail_thread_id);
}
