// The gift card amount an invite offers. Every invite stores its own (lobster_invites.offer_usd), and everything that
// mentions or pays the reward later must use that person's amount, never a fixed $100.
// $150 test (Jeff, 24 Dec 2026): a plan can offer a second amount to its next N live first invites
// (lobster_send_plans.offer_test_usd and offer_test_size), then goes back to $100 by itself. Each test invite holds one
// numbered slot (lobster_invites.offer_slot, unique per user): a failed send deletes its row, which frees the slot, and
// two runs can never take the same one, so the test never passes N. One test per user; a second needs its own slots.
import { sql } from './db.js';

export const OFFER_USD = 100;

// withOffer(text, usd) -> the template with its $100 reward changed to this person's amount.
export const withOffer = (text, usd) => (usd && Number(usd) !== OFFER_USD ? String(text).replace(/\$100(?![\d,.]*\d)/g, () => `$${Number(usd)}`) : text);

// offerTest(userId) -> { usd, size, used, left } or null when the plan has no test.
export async function offerTest(userId) {
  const r = (await sql`SELECT p.offer_test_usd AS usd, p.offer_test_size AS size, (SELECT count(*)::int FROM lobster_invites i WHERE i.user_id = p.user_id AND i.offer_slot IS NOT NULL) AS used
    FROM lobster_send_plans p WHERE p.user_id = ${userId}`)[0];
  return r?.usd && r.size ? { usd: r.usd, size: r.size, used: r.used, left: Math.max(0, r.size - r.used) } : null;
}

// insertInvite(row, bodyFor, test) -> the new first-invite row; its offer_usd says which body it got. In one statement
// it takes the lowest free test slot, or none when the test is over. bodyFor(usd) -> the plain-text body.
export async function insertInvite(v, bodyFor, test = null) {
  const size = v.live && test ? test.size : 0;
  const usd = size ? test.usd : OFFER_USD;
  const base = bodyFor(OFFER_USD), alt = size ? bodyFor(usd) : base;
  for (let i = 0; ; i++) {
    try {
      return (await sql`WITH slot AS (SELECT min(s) AS n FROM generate_series(1, ${size}::int) s
          WHERE NOT EXISTS (SELECT 1 FROM lobster_invites x WHERE x.user_id = ${v.user_id}::int AND x.offer_slot = s))
        INSERT INTO lobster_invites (prospect_id, user_id, mailbox_id, live, to_email, subject, body, copy_hash, token, offer_usd, offer_slot)
        SELECT ${v.prospect_id}::int, ${v.user_id}::int, ${v.mailbox_id}::int, ${v.live}::boolean, ${v.to_email}::text, ${v.subject}::text,
          CASE WHEN n IS NULL THEN ${base}::text ELSE ${alt}::text END, ${v.copy_hash}::text, ${v.token}::text, CASE WHEN n IS NULL THEN ${OFFER_USD}::int ELSE ${usd}::int END, n FROM slot
        RETURNING *`)[0];
    } catch (e) {
      // Another run took that slot first: look again. Each clash means a slot was filled, so this ends.
      if (!/lobster_invites_offer_slot_uq/.test(e.message) || i > size) throw e;
    }
  }
}
