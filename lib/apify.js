import { sql, logEvent } from './db.js';
import { decrypt } from './crypto.js';

export const ACTOR = 'M2FMdjRVeF1HPGFcc'; // harvestapi/linkedin-profile-search
const API = 'https://api.apify.com/v2';
const MIN_RUN_USD = 0.1;

async function call(token, path, opts = {}) {
  const r = await fetch(API + path, {
    ...opts,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  const t = await r.text();
  let d; try { d = JSON.parse(t); } catch { d = { raw: t }; }
  if (!r.ok) {
    const msg = d?.error?.message || d?.error?.description || t.slice(0, 300);
    const e = new Error(`Apify ${r.status}: ${msg}`); e.status = r.status; throw e;
  }
  return d;
}

// Which token pays for this user's next run, and how much may it spend?
export function budgetFor(user) {
  const own = user.apify_token_enc ? decrypt(user.apify_token_enc) : null;
  if (own) return { token: own, own: true, maxUsd: Number(process.env.OWN_TOKEN_RUN_CAP_USD || 2) };
  const remaining = Number(user.apify_cap_usd) - Number(user.apify_spend_usd);
  return { token: process.env.APIFY_TOKEN, own: false, maxUsd: Math.round(remaining * 100) / 100, remaining };
}

// Settle any of this user's finished runs that have not been added to their spend yet.
export async function settleRuns(user) {
  const open = await sql`SELECT * FROM lobster_apify_runs WHERE user_id = ${user.id} AND counted = false`;
  for (const run of open) {
    const token = run.own_token ? decrypt(user.apify_token_enc) : process.env.APIFY_TOKEN;
    if (!token) continue;
    let d;
    try { d = (await call(token, `/actor-runs/${run.run_id}`)).data; } catch { continue; }
    if (['READY', 'RUNNING', 'TIMING-OUT', 'ABORTING'].includes(d.status)) continue;
    const usd = Number(d.usageTotalUsd || 0);
    const claimed = await sql`UPDATE lobster_apify_runs SET counted = true, status = ${d.status}, usd = ${usd}
      WHERE run_id = ${run.run_id} AND counted = false RETURNING own_token`;
    if (claimed[0] && !claimed[0].own_token) {
      await sql`UPDATE lobster_users SET apify_spend_usd = apify_spend_usd + ${usd} WHERE id = ${user.id}`;
    }
  }
  return (await sql`SELECT * FROM lobster_users WHERE id = ${user.id}`)[0];
}

export async function startRun(user, kind, input) {
  const b = budgetFor(user);
  if (!b.token) throw new Error('No Apify token configured on the server.');
  if (!b.own) {
    const live = await sql`SELECT run_id FROM lobster_apify_runs WHERE user_id = ${user.id} AND counted = false AND own_token = false`;
    if (live.length) return { busy: true, run_id: live[0].run_id };
    if (b.maxUsd < MIN_RUN_USD) return { capped: true, remaining: b.remaining };
  }
  const d = (await call(b.token, `/acts/${ACTOR}/runs?maxTotalChargeUsd=${b.maxUsd}`, { method: 'POST', body: JSON.stringify(input) })).data;
  await sql`INSERT INTO lobster_apify_runs (run_id, user_id, kind, own_token, status, input)
    VALUES (${d.id}, ${user.id}, ${kind}, ${b.own}, ${d.status}, ${JSON.stringify(input)})`;
  await logEvent(user.id, 'apify_start', { run_id: d.id, kind, own: b.own, maxUsd: b.maxUsd });
  return { run_id: d.id, own: b.own, maxUsd: b.maxUsd };
}

// Wait up to waitMs for the run, then return its items if done.
export async function waitRun(user, runId, waitMs = 45000) {
  const run = (await sql`SELECT * FROM lobster_apify_runs WHERE run_id = ${runId} AND user_id = ${user.id}`)[0];
  if (!run) return { notFound: true };
  const token = run.own_token ? decrypt(user.apify_token_enc) : process.env.APIFY_TOKEN;
  const deadline = Date.now() + waitMs;
  let d;
  for (;;) {
    d = (await call(token, `/actor-runs/${runId}`)).data;
    if (!['READY', 'RUNNING', 'TIMING-OUT', 'ABORTING'].includes(d.status)) break;
    if (Date.now() > deadline) return { running: true, status: d.status, run };
    await new Promise((r) => setTimeout(r, 4000));
  }
  await settleRuns(user);
  const items = await call(token, `/datasets/${d.defaultDatasetId}/items?clean=1&format=json`);
  await sql`UPDATE lobster_apify_runs SET items = ${Array.isArray(items) ? items.length : 0} WHERE run_id = ${runId}`;
  return { done: true, status: d.status, usd: Number(d.usageTotalUsd || 0), items: Array.isArray(items) ? items : [], run };
}
