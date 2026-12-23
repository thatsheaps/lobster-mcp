// node --test test/*.mjs   (no network, no database)
import test from 'node:test';
import assert from 'node:assert/strict';
process.env.ENC_KEY = 'unit-test-key-unit-test-key-unit-test-key';
process.env.BASE_URL = 'https://example.test';
const R = await import('../lib/report.js');
const { summarise } = await import('../lib/drip.js');

const jeff = { id: 44, email: 'jeff+v10@nitrosend.com' };
const other = { id: 40, email: 'someone@example.com' };

test('token: only the same person and plan pass', () => {
  const t = R.unsubToken(44, 'edward@nitrosend.com');
  assert.ok(R.unsubTokenOk(44, 'edward@nitrosend.com', t));
  assert.ok(R.unsubTokenOk(44, ' Edward@Nitrosend.com ', t));
  assert.ok(!R.unsubTokenOk(44, 'george@nitrosend.com', t));
  assert.ok(!R.unsubTokenOk(40, 'edward@nitrosend.com', t));
  assert.ok(!R.unsubTokenOk(44, 'edward@nitrosend.com', t.slice(0, -1) + (t.endsWith('A') ? 'B' : 'A')));
  assert.ok(!R.unsubTokenOk(44, 'edward@nitrosend.com', ''));
  assert.ok(!R.unsubTokenOk(0, '', undefined));
  const q = new URL(R.unsubUrl(44, 'jeff+v10@nitrosend.com')).searchParams;
  assert.ok(R.unsubTokenOk(Number(q.get('u')), q.get('e'), q.get('t')));
});

test('recipients: Ed and George for plan 44 only', () => {
  assert.deepEqual(R.recipientsFor(jeff), ['jeff+v10@nitrosend.com', 'edward@nitrosend.com', 'george@nitrosend.com']);
  assert.deepEqual(R.recipientsFor(other), ['someone@example.com']);
  assert.deepEqual(R.recipientsFor({ id: 45, email: 'jeff@nitrosend.com' }), ['jeff@nitrosend.com']);
});

test('opt-out stops only that person, checked at send time', async () => {
  const sent = [];
  const deps = (off) => ({ optouts: async () => off, log: async () => {}, send: async (u, r, to) => { sent.push(to); return { ok: true }; } });
  await R.sendReport(jeff, {}, '2026-12-24', deps(['Edward@nitrosend.com']));
  assert.deepEqual(sent.splice(0), ['jeff+v10@nitrosend.com', 'george@nitrosend.com']);
  await R.sendReport(jeff, {}, '2026-12-24', deps([]));
  assert.equal(sent.splice(0).length, 3);
  await assert.rejects(R.sendReport(jeff, {}, '2026-12-24', { ...deps([]), optouts: async () => { throw new Error('db down'); } }));
  assert.equal(sent.length, 0);
});

test('one failed send does not stop the others', async () => {
  const out = await R.sendReport(jeff, {}, 'd', { optouts: async () => [], log: async () => {}, send: async (u, r, to) => { if (to.startsWith('jeff')) throw new Error('x'); return { ok: true }; } });
  assert.deepEqual(out.map((x) => x.ok), [false, true, true]);
});

const row = (sent_at, x = {}) => ({ sent_at, token: 'tok', sender_email: 's@example.com', name: 'A', company: 'B', stage: 'Invited', positive: null, ...x });
const plan = { tz: 'America/New_York', state: 'held', daily_limit: 100, reason: 'STALE 2.9% on 35', window_start: 8, window_end: 17 };
const rows = [
  row('2026-12-16T14:00:00Z', { positive: true, replied_at: '2026-12-16T15:00:00Z', stage: 'Gift card sent', gift_card_sent_at: '2026-12-23T10:09:00Z', name: 'Old Yes' }),
  row('2026-12-23T14:00:00Z', { bounced_at: '2026-12-23T15:00:00Z' }),
  row('2026-12-23T21:52:00Z', { replied_at: '2026-12-23T22:00:00Z', name: '<b>Unsure</b>' }),
];
test('numbers: window, overall and a yes older than the window', () => {
  const r = summarise(rows, plan, { goal: 6, booked: 1, reached: false }, 7, new Date('2026-12-24T12:00:00Z'));
  assert.equal(r.overall.sent, 3); assert.equal(r.total.sent, 2);
  assert.deepEqual(r.latest, { date: '2026-12-23', sent: 2, opened: 1, replied: 1, yes: 0, booked: 0, bounced: 1 });
  assert.equal(r.positives[0].status, 'Call booked, gift card sent Wed 23 Dec');
  assert.equal(r.unsorted.length, 1);
  assert.equal(r.sending, 'Sending continues at up to 100 a weekday.');
});

test('email: no stale reason, no branding for others, Gmail link for the owner only', () => {
  const r = summarise(rows, plan, { goal: 6, booked: 1, reached: false }, 7, new Date('2026-12-24T12:00:00Z'));
  const ed = R.buildReport(r, { brand: 'nitrosend', to: 'edward@nitrosend.com', unsubscribe: 'https://example.test/u' });
  const plain = R.buildReport(r, { to: 'someone@example.com', owner: true, unsubscribe: 'https://example.test/u' });
  for (const m of [ed, plain]) { assert.ok(!/STALE|Held|\u2014|\u2013|undefined|NaN|<b>Unsure/.test(m.html + m.subject)); assert.ok(m.html.includes('https://example.test/u') && m.text.includes('https://example.test/u')); }
  assert.ok(!/nitrosend/i.test(plain.html + plain.text));
  assert.ok(plain.html.includes('/t/g/tok') && !ed.html.includes('/t/g/tok') && !ed.text.includes('/t/g/tok'));
});
