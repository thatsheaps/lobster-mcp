// Prospects for Lobster invites: batches of 10 to judge, single adds with a personal-email lookup, fit marks.
// Jeff's Nitrosend pool (campaign 'nitrosend') is found and verified offline (ContactOut personal email +
// NeverBounce valid only) and loaded into lobster_prospects; only Jeff's own accounts can see it.
import { sql, logEvent } from './db.js';
import { isJeff, CAMPAIGN } from './gmail.js';
import { cleanName } from './sendmail.js';
import { stageAfterReply } from './stages.js';

const ROW = (p) => ({
  id: p.id, name: cleanName(p.name), title: p.title, company: p.company, linkedin: p.linkedin, website: p.website,
  est_revenue: p.est_revenue, est_monthly_volume: p.est_volume, use_case: p.use_case, fit_score: p.fit_score, fit_why: p.fit_why,
  email_ok: p.email_status === 'valid', stage: p.stage,
});

async function waitUntil(promise) {
  try { const m = await import('@vercel/functions'); m.waitUntil(promise); } catch { await promise; }
}

// findMore(u, n=10) -> { status, rows }. Idempotent: while this user has shown-but-unjudged rows, returns those.
export async function findMore(u, n = 10) {
  if (!isJeff(u)) return { status: 'none', rows: [], note: 'Batch search for your own buyers is not built yet.' };
  const open = await sql`SELECT * FROM lobster_prospects WHERE campaign = ${CAMPAIGN} AND shown_to = ${u.id} AND judged_at IS NULL ORDER BY fit_score DESC NULLS LAST, id LIMIT ${n}`;
  if (open.length) return { status: 'done', rows: open.map(ROW) };
  const rows = await sql`UPDATE lobster_prospects SET shown_to = ${u.id}, shown_at = now(), updated_at = now()
    WHERE id IN (SELECT id FROM lobster_prospects WHERE campaign = ${CAMPAIGN} AND stage = 'Found' AND shown_to IS NULL AND email_status = 'valid'
                 ORDER BY fit_score DESC NULLS LAST, id LIMIT ${n} FOR UPDATE SKIP LOCKED)
    RETURNING *`;
  const left = Number((await sql`SELECT count(*)::int AS n FROM lobster_prospects WHERE campaign = ${CAMPAIGN} AND stage = 'Found' AND shown_to IS NULL AND email_status = 'valid'`)[0].n);
  await logEvent(u.id, 'batch_shown', { ids: rows.map((r) => r.id), left });
  return { status: 'done', rows: rows.sort((a, b) => (b.fit_score || 0) - (a.fit_score || 0)).map(ROW), left };
}

// markFit(u, { fit: [ids], not: [{ id, reason }] }) -> { approved, remaining }
export async function markFit(u, { fit = [], not = [] } = {}) {
  const ok = async (id) => {
    const p = (await sql`SELECT * FROM lobster_prospects WHERE id = ${Number(id)}`)[0];
    return p && (p.owner_user_id === u.id || (p.campaign && isJeff(u))) ? p : null;
  };
  let approved = 0;
  for (const id of fit) {
    if (!(await ok(id))) continue;
    await sql`UPDATE lobster_prospects SET stage = 'Approved', judged_by = ${u.id}, judged_at = now(), updated_at = now() WHERE id = ${Number(id)} AND stage = 'Found'`;
    approved++;
  }
  for (const x of not) {
    const id = typeof x === 'object' ? x.id : x;
    if (!(await ok(id))) continue;
    await sql`UPDATE lobster_prospects SET stage = 'Not a fit', judged_by = ${u.id}, judged_at = now(), not_fit_reason = ${String(x.reason || '').slice(0, 300) || null}, updated_at = now() WHERE id = ${Number(id)} AND stage = 'Found'`;
  }
  await logEvent(u.id, 'batch_judged', { fit: fit.map(Number), not: not.map((x) => Number(x.id ?? x)) });
  const remaining = Number((await sql`SELECT count(*)::int AS n FROM lobster_prospects WHERE judged_by = ${u.id} AND stage = 'Approved'`)[0].n);
  return { approved, remaining };
}

async function enrich(id, linkedin, userId) {
  let email = null, status = 'none';
  try {
    const r = await fetch(`https://api.contactout.com/v1/people/linkedin?profile=${encodeURIComponent(linkedin)}&include_phone=false`, { headers: { token: process.env.CONTACTOUT_KEY }, signal: AbortSignal.timeout(20000) });
    const j = await r.json().catch(() => ({}));
    const personal = (j.profile?.personal_email || []).filter((e) => !/@nitrosend\.com$/i.test(e));
    for (const e of personal) {
      const v = await fetch(`https://api.neverbounce.com/v4/single/check?key=${encodeURIComponent(process.env.NEVERBOUNCE_KEY)}&email=${encodeURIComponent(e)}`, { signal: AbortSignal.timeout(20000) }).then((x) => x.json()).catch(() => ({}));
      if (v.status !== 'success') { status = 'error'; continue; }
      if (v.result === 'valid') { email = e; status = 'valid'; break; }
      status = 'invalid';
    }
  } catch (e) { status = 'error'; }
  try {
    await sql`UPDATE lobster_prospects SET email = ${email}, email_status = ${status}, updated_at = now() WHERE id = ${id}`;
  } catch (e) {
    // Same email already on another prospect (someone else found them first): never email twice.
    await sql`UPDATE lobster_prospects SET email_status = 'duplicate', updated_at = now() WHERE id = ${id}`;
    status = 'duplicate';
  }
  if (status === 'valid') {
    try { const b = await import('./billing.js'); if (typeof b.spendCredit === 'function') await b.spendCredit(userId, linkedin); } catch {}
  }
  await logEvent(userId, 'prospect_enriched', { id, status });
}

// addProspect(u, person) -> { id, email_status }. person: { name, title, company, linkedin, website, location }.
export async function addProspect(u, person = {}) {
  const linkedin = String(person.linkedin || '').trim().replace(/\/+$/, '').replace(/^http:/, 'https:');
  if (!/linkedin\.com\/in\//i.test(linkedin)) return { ok: false, reason: 'A LinkedIn profile URL is needed.' };
  const existing = (await sql`SELECT * FROM lobster_prospects WHERE owner_user_id = ${u.id} AND lower(linkedin) = lower(${linkedin})`)[0];
  if (existing) return { id: existing.id, email_status: existing.email_status };
  const name = cleanName(person.name).slice(0, 120);
  const t = (x, n = 300) => (x == null || x === '' ? null : String(x).slice(0, n));
  const p = (await sql`INSERT INTO lobster_prospects (owner_user_id, name, first_name, title, company, website, linkedin, location, email_status, est_revenue, est_volume, use_case, fit_score, fit_why)
    VALUES (${u.id}, ${name}, ${name.split(' ')[0] || null}, ${person.title || null}, ${person.company || null}, ${person.website || null}, ${linkedin}, ${person.location || null}, 'pending',
            ${t(person.est_revenue, 60)}, ${t(person.est_monthly_volume, 60)}, ${t(person.use_case)}, ${Number.isFinite(Number(person.fit_score)) && person.fit_score !== null && person.fit_score !== '' ? Math.round(Number(person.fit_score)) : null}, ${t(person.fit_why)}) RETURNING id`)[0];
  await waitUntil(enrich(p.id, linkedin, u.id));
  return { id: p.id, email_status: 'pending' };
}

const mask = (e) => (e ? e.replace(/^(.)(.*)(@.*)$/, (_, a, b, c) => a + '*'.repeat(Math.min(6, b.length)) + c) : null);

// prospectRow(u, id) -> the same row shape findMore returns (for the good-fit person in the review list), or null.
export async function prospectRow(u, id) {
  const p = (await sql`SELECT * FROM lobster_prospects WHERE id = ${Number(id)}`)[0];
  if (!p || !(p.owner_user_id === u.id || (p.campaign && isJeff(u)))) return null;
  return ROW(p);
}

// setProspectEstimates(u, id, { est_revenue, est_monthly_volume, use_case, fit_score, fit_why }) -> row.
// The server runs no model: the user's AI estimates these for a person it found and passes them here.
export async function setProspectEstimates(u, id, e = {}) {
  const p = (await sql`SELECT * FROM lobster_prospects WHERE id = ${Number(id)} AND owner_user_id = ${u.id}`)[0];
  if (!p) return null;
  const t = (x, n = 300) => (x == null || x === '' ? null : String(x).slice(0, n));
  const fs = Number.isFinite(Number(e.fit_score)) && e.fit_score !== '' && e.fit_score != null ? Math.max(0, Math.min(100, Math.round(Number(e.fit_score)))) : null;
  await sql`UPDATE lobster_prospects SET est_revenue = COALESCE(${t(e.est_revenue, 60)}, est_revenue), est_volume = COALESCE(${t(e.est_monthly_volume, 60)}, est_volume),
    use_case = COALESCE(${t(e.use_case)}, use_case), fit_score = COALESCE(${fs}, fit_score), fit_why = COALESCE(${t(e.fit_why)}, fit_why), updated_at = now() WHERE id = ${p.id}`;
  return prospectRow(u, p.id);
}

// prospectStatus(u, id) -> { email_status, email_masked }
export async function prospectStatus(u, id) {
  const p = (await sql`SELECT * FROM lobster_prospects WHERE id = ${Number(id)}`)[0];
  if (!p || !(p.owner_user_id === u.id || (p.campaign && isJeff(u)))) return { email_status: 'unknown', email_masked: null };
  return { email_status: p.email_status, email_masked: mask(p.email), stage: p.stage };
}

// markReply(u, id, positive) -> { ok }. If the stage changed since it was read, the newer stage stays.
export async function markReply(u, id, positive) {
  const p = (await sql`SELECT * FROM lobster_prospects WHERE id = ${Number(id)} AND judged_by = ${u.id}`)[0];
  if (!p) return { ok: false };
  await sql`UPDATE lobster_prospects SET positive = ${!!positive}, stage = CASE WHEN stage IS NOT DISTINCT FROM ${p.stage} THEN ${stageAfterReply(p.stage, !!positive)} ELSE stage END, updated_at = now() WHERE id = ${p.id}`;
  await logEvent(u.id, 'reply_labelled', { id: p.id, positive: !!positive });
  return { ok: true };
}

// budgetFor(u) -> { calls_funded, cap, sent, invites_ok }
export async function budgetFor(u) {
  const ac = (await sql`SELECT cap FROM lobster_copy WHERE user_id = ${u.id} AND superseded_at IS NULL ORDER BY id DESC LIMIT 1`)[0];
  const sent = Number((await sql`SELECT count(*)::int AS n FROM lobster_invites WHERE user_id = ${u.id} AND live AND kind = 'initial'`)[0].n);
  const positive = Number((await sql`SELECT count(*)::int AS n FROM lobster_prospects WHERE judged_by = ${u.id} AND positive`)[0].n);
  // Jeff's Tremendous holds A$1k: about 6-7 gift cards of US$100 (15 Dec 2026).
  const funded = isJeff(u) ? 6 : null;
  return { calls_funded: funded, cap: ac?.cap ?? null, sent, positive, invites_ok: ac ? Math.max(0, ac.cap - sent) : 0, over_budget: funded != null && positive >= funded };
}

// lobsterux imports these from batch.js too.
export { approveCopy, sendBatch, batchStatus } from './sendmail.js';
