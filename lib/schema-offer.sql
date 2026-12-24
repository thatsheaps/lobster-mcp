-- Gift card amount per invite, and the $150 test (24 Dec 2026). See lib/offer.js.
ALTER TABLE lobster_invites ADD COLUMN IF NOT EXISTS offer_usd integer;
ALTER TABLE lobster_invites ADD COLUMN IF NOT EXISTS offer_slot integer;
CREATE UNIQUE INDEX IF NOT EXISTS lobster_invites_offer_slot_uq ON lobster_invites (user_id, offer_slot) WHERE offer_slot IS NOT NULL;
ALTER TABLE lobster_send_plans ADD COLUMN IF NOT EXISTS offer_test_usd integer;
ALTER TABLE lobster_send_plans ADD COLUMN IF NOT EXISTS offer_test_size integer;
UPDATE lobster_invites SET offer_usd = substring(body from '\$([0-9]+) gift card')::int WHERE offer_usd IS NULL AND kind = 'initial';
