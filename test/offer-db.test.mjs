// The $150 test against a real, EMPTY local Postgres, with a fake Gmail. Nothing leaves this machine.
// Skipped unless both are set:  TEST_PG_URL=postgres://...@127.0.0.1:PORT/db  TEST_PG_MODULE=/path/to/node_modules/pg/lib/index.js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const URL_ = process.env.TEST_PG_URL, PG = process.env.TEST_PG_MODULE;
const skip = !URL_ || !PG;
if (!skip && !['127.0.0.1', 'localhost'].includes(new URL(URL_).hostname)) throw new Error('local database only');
process.env.ENC_KEY = 'unit-test-key-unit-test-key-unit-test-key';
process.env.BASE_URL = 'https://example.test';
process.env.DATABASE_URL = 'postgresql://u:p@db.example.test/db';

const mails = []; let gmailDown = () => false, pool, S, O, sql;
const J = (x, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'Content-Type': 'application/json' } });
const setup = async () => {
  if (pool) return;
  const pg = (await import(PG)).default;
  pool = new pg.Pool({ connectionString: URL_, max: 30 });
  const { neonConfig } = await import('@neondatabase/serverless');
  neonConfig.fetchFunction = async (_, o) => {
    const { query, params } = JSON.parse(o.body);
    try {
      const r = await pool.query({ text: query, values: params, rowMode: 'array', types: { getTypeParser: () => (v) => v } });
      return J({ command: r.command, rowCount: r.rowCount, fields: r.fields.map((f) => ({ name: f.name, dataTypeID: f.dataTypeID })), rows: r.rows });
    } catch (e) { return J({ message: e.message, code: e.code }, 400); }
  };
  globalThis.fetch = async (url, o = {}) => {
    if (String(url).startsWith('https://oauth2.googleapis.com/')) return J({ access_token: 't', expires_in: 3000 });
    if (!String(url).startsWith('https://gmail.googleapis.com/')) throw new Error(`no network in tests: ${url}`);
    if (!String(url).endsWith('/messages/send')) return J({});
    await new Promise((r) => setTimeout(r, Math.random() * 15));
    if (gmailDown()) return J({ error: { message: 'down' } }, 503);
    const raw = Buffer.from(JSON.parse(o.body).raw, 'base64url').toString();
    const parts = [...raw.matchAll(/base64\r\n\r\n([A-Za-z0-9+/=]+)/g)].map((m) => Buffer.from(m[1], 'base64').toString());
    mails.push({ to: raw.match(/^To: (.*)\r$/m)[1], subject: raw.match(/^Subject: (.*)\r$/m)[1], parts });
    return J({ id: `m${mails.length}`, threadId: `t${mails.length}` });
  };
  const { encrypt } = await import('../lib/crypto.js');
  await pool.query(`CREATE TABLE lobster_users (id int PRIMARY KEY, email text, email_verified_at timestamptz, email_topic text, calls_goal int, name text, linkedin_url text, proof_url text, intake jsonb, setup_preview jsonb);
    CREATE TABLE lobster_events (id serial, user_id int, kind text, detail jsonb)`);
  const f = (n) => fs.readFileSync(new URL(`../lib/${n}`, import.meta.url), 'utf8');
  await pool.query(f('schema-send.sql').replace(/CREATE UNIQUE INDEX IF NOT EXISTS lobster_invites_live_once.*/, ''));
  await pool.query(f('schema-drip.sql'));
  await pool.query('ALTER TABLE lobster_copy ADD COLUMN IF NOT EXISTS superseded_at timestamptz; ALTER TABLE lobster_prospects ADD COLUMN IF NOT EXISTS ps_function text, ADD COLUMN IF NOT EXISTS send_queued_at timestamptz, ADD COLUMN IF NOT EXISTS send_error text; ALTER TABLE lobster_mailboxes ADD COLUMN IF NOT EXISTS signature_html text');
  await pool.query(`INSERT INTO lobster_users (id, email, email_verified_at, email_topic, send_live) VALUES (44, 'jeff+v10@nitrosend.com', now(), 'email marketing', true), (45, 'jeff@thatsheaps.com', now(), 'email marketing', true)`);
  for (const id of [44, 45]) await pool.query(`INSERT INTO lobster_mailboxes (user_id, email, client_id_enc, client_secret_enc, refresh_enc) VALUES ($1, 'sender@example.test', $2, $2, $2)`, [id, encrypt('x')]);
  await pool.query(`INSERT INTO lobster_copy (user_id, copy_hash, subject, body, cap, followup_body) SELECT x, 'h', 'Paid advisory offer', 'b', 5000, 'Hi {{first_name}}, still happy to send the $100 gift card for 30 minutes.' FROM unnest(ARRAY[44,45]) x;
    INSERT INTO lobster_send_plans (user_id, daily_limit, tz) VALUES (44, 100, 'America/New_York'), (45, 100, 'America/New_York');
    INSERT INTO lobster_prospects (id, campaign, name, first_name, company, email, email_status, stage, judged_by) SELECT n, 'nitrosend', 'Ada ' || n, 'Ada', 'Co', 'p' || n || '@example.test', 'valid', 'Approved', CASE WHEN n > 900 THEN 45 ELSE 44 END FROM generate_series(1, 1000) n;
    INSERT INTO lobster_invites (prospect_id, user_id, live, to_email, body, token, gmail_thread_id, kind) VALUES (800, 44, true, 'p800@example.test', 'Happy to send you a $100 gift card as thanks', 'old', 'told', 'initial');
    UPDATE lobster_prospects SET stage = 'Invited' WHERE id = 800;`);
  await pool.query(f('schema-offer.sql')); await pool.query(f('schema-offer.sql')); // safe to run twice
  S = await import('../lib/sendmail.js'); O = await import('../lib/offer.js'); ({ sql } = await import('../lib/db.js'));
};
const U = { id: 44, email: 'jeff+v10@nitrosend.com', email_verified_at: 'x', email_topic: 'email marketing', send_live: true };
const amt = (m) => m.parts.map((x) => x.match(/\$(\d+) gift card/)[1]).join('/');
const count = async (usd) => Number((await pool.query('SELECT count(*) n FROM lobster_invites WHERE user_id = 44 AND live AND kind = $1 AND offer_usd = $2 AND gmail_msg_id IS NOT NULL', ['initial', usd])).rows[0].n);
const ids = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

test('$150 test end to end', { skip }, async (t) => {
  await setup();
  t.after(() => pool.end());
  await t.test('old invites are backfilled; without a test everyone gets $100', async () => {
    assert.equal((await sql`SELECT offer_usd FROM lobster_invites WHERE prospect_id = 800`)[0].offer_usd, 100);
    assert.equal(await O.offerTest(44), null);
    assert.ok((await S.sendInvite(U, 1)).ok); assert.equal(amt(mails.at(-1)), '100/100');
  });
  await t.test('one at a time: 48 sends at $150, failed sends use nothing up', async () => {
    await sql`UPDATE lobster_send_plans SET offer_test_usd = 150, offer_test_size = 50 WHERE user_id = 44`;
    assert.deepEqual(await O.offerTest(44), { usd: 150, size: 50, used: 0, left: 50 });
    assert.match((await S.draftInvite(U, 2)).text, /\$150 gift card/);
    gmailDown = () => true;
    for (const id of ids(2, 4)) assert.match((await S.sendInvite(U, id)).reason, /^Gmail did not send it/);
    gmailDown = () => false;
    assert.equal((await O.offerTest(44)).left, 50);
    for (const id of ids(2, 49)) assert.ok((await S.sendInvite(U, id)).ok);
    assert.ok(mails.slice(-48).every((m) => amt(m) === '150/150' && m.subject === 'Paid advisory offer'));
    assert.equal((await O.offerTest(44)).left, 2);
  });
  await t.test('boundary: 49th and 50th are $150, then $100 by itself', async () => {
    for (const id of ids(50, 53)) await S.sendInvite(U, id);
    assert.deepEqual(mails.slice(-4).map(amt), ['150/150', '150/150', '100/100', '100/100']);
    assert.equal((await O.offerTest(44)).left, 0);
    assert.match((await S.draftInvite(U, 60)).text, /\$100 gift card/);
    assert.match((await S.draftInvite(U, 50)).text, /\$150 gift card/); // their own amount
  });
  await t.test('80 at once, a third failing: never more than 50, and later sends fill the gaps', async () => {
    await pool.query("DELETE FROM lobster_invites WHERE user_id = 44; UPDATE lobster_prospects SET stage = 'Approved' WHERE judged_by = 44"); mails.length = 0;
    gmailDown = () => Math.random() < 0.33;
    const r = await Promise.all(ids(100, 179).map((id) => S.sendInvite(U, id)));
    gmailDown = () => false;
    assert.ok(r.some((x) => !x.ok) && r.every((x) => x.ok || /^Gmail did not send it/.test(x.reason)));
    assert.ok(mails.filter((m) => amt(m) === '150/150').length <= 50);
    await Promise.all(ids(180, 259).map((id) => S.sendInvite(U, id)));
    assert.equal(await count(150), 50); assert.equal(mails.filter((m) => amt(m) === '150/150').length, 50);
    const rows = await sql`SELECT to_email, offer_usd, body FROM lobster_invites WHERE user_id = 44`;
    for (const x of rows) assert.equal(amt(mails.find((m) => m.to === x.to_email)), `${x.offer_usd}/${x.offer_usd}`);
    assert.ok(rows.every((x) => x.body.includes(`$${x.offer_usd} gift card`)));
  });
  await t.test('the same person twice at once: one email', async () => {
    const n = mails.length; await Promise.all([S.sendInvite(U, 300), S.sendInvite(U, 300)]); assert.equal(mails.length, n + 1);
  });
  await t.test('follow-up repeats the amount that person got', async () => {
    for (const usd of [150, 100]) {
      const x = (await sql`SELECT prospect_id FROM lobster_invites WHERE user_id = 44 AND kind = 'initial' AND offer_usd = ${usd} LIMIT 1`)[0];
      assert.ok((await S.sendFollowup(U, x.prospect_id)).ok); assert.equal(amt(mails.at(-1)), String(usd));
    }
    assert.equal(await count(150), 50);
  });
  await t.test('other plans stay at $100', async () => {
    assert.ok((await S.sendInvite({ id: 45 }, 950)).ok); assert.equal(amt(mails.at(-1)), '100/100');
  });
});
