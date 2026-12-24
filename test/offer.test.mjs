// node --test test/*.mjs   (no network, no database)
import test from 'node:test';
import assert from 'node:assert/strict';
process.env.BASE_URL = 'https://example.test';
const { withOffer } = await import('../lib/offer.js');
const { render, DEFAULT_TEMPLATE } = await import('../lib/sendmail.js');
const u = { id: 44, email: 'jeff+v10@nitrosend.com', email_verified_at: '2026-12-15', email_topic: 'email marketing' };
const p = { name: 'Ada Lee', first_name: 'Ada', company: 'Save $100 Club' };

test('$150 invite: only the reward changes', () => {
  const a = render(DEFAULT_TEMPLATE, p, u), b = render(DEFAULT_TEMPLATE, p, u, null, 150);
  assert.equal(b.subject, 'Paid advisory offer'); assert.equal(a.subject, b.subject);
  for (const k of ['text', 'html_body']) {
    assert.ok(a[k].includes('Happy to send you a $100 gift card as thanks for your time.'));
    assert.equal(b[k], a[k].replace('$100 gift card', '$150 gift card'));
    assert.ok(b[k].includes('Save $100 Club')); // their company name is not ours to change
  }
  assert.deepEqual(render(DEFAULT_TEMPLATE, p, u, null, 100), a);
});

test('withOffer: $100 only, never $1000, $1,000 or $100.50', () => {
  assert.equal(withOffer('$100, $1000, $1,000, $100.50, $100.', 150), '$150, $1000, $1,000, $100.50, $150.');
  assert.equal(withOffer('$100', undefined), '$100'); assert.equal(withOffer('$100', 100), '$100');
  assert.equal(withOffer('$100', '150'), '$150');
});
