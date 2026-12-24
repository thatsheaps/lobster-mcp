// node --test test/*.mjs   (no network, no database)
import test from 'node:test';
import assert from 'node:assert/strict';
process.env.ENC_KEY = 'unit-test-key-unit-test-key-unit-test-key';
process.env.BASE_URL = 'https://example.test';
const { stageAfterReply, BOOKED_STAGES, GIFT_STAGES } = await import('../lib/stages.js');
const { summarise } = await import('../lib/drip.js');

test('order: booked, card sent, card confirmed, call done', () => {
  assert.deepEqual(BOOKED_STAGES, ['Booked', 'Gift card sent', 'Gift card confirmed', 'Call done']);
  assert.deepEqual(GIFT_STAGES, ['Gift card sent', 'Gift card confirmed']);
});

test('a reply label never moves anyone out of a gift card stage', () => {
  for (const s of ['Gift card sent', 'Gift card confirmed']) for (const yes of [true, false]) assert.equal(stageAfterReply(s, yes), s);
});

test('a yes keeps later stages; early stages work as before', () => {
  for (const s of ['Times offered', 'Booked', 'Call done']) assert.equal(stageAfterReply(s, true), s);
  for (const s of ['Invited', 'Opened', 'Replied', 'Not interested', null]) assert.equal(stageAfterReply(s, true), 'Replied');
  for (const s of ['Invited', 'Opened', 'Replied', 'Times offered', 'Booked']) assert.equal(stageAfterReply(s, false), 'Not interested');
});

test('daily report: both gift card stages count as booked, only confirmed says redeemed', () => {
  const row = (name, stage) => ({ sent_at: '2026-12-16T14:00:00Z', token: 't', sender_email: 's@example.com', name, company: 'B', stage, positive: null, replied_at: '2026-12-16T15:00:00Z', gift_card_sent_at: '2026-12-23T10:09:00Z' });
  const plan = { tz: 'America/New_York', state: 'held', daily_limit: 100 };
  const r = summarise([row('Sent', 'Gift card sent'), row('Confirmed', 'Gift card confirmed')], plan, { goal: 6, booked: 2, reached: false }, 7, new Date('2026-12-24T12:00:00Z'));
  assert.equal(r.overall.booked, 2); assert.equal(r.overall.yes, 2); assert.equal(r.unsorted.length, 0);
  const st = Object.fromEntries(r.positives.map((p) => [p.name, p.status]));
  assert.equal(st.Sent, 'Call booked, gift card sent Wed 23 Dec');
  assert.equal(st.Confirmed, 'Call booked, gift card sent Wed 23 Dec, received and redeemed');
});
