import { sql, logEvent } from './db.js';
import { decrypt } from './crypto.js';

export const ACTOR = 'M2FMdjRVeF1HPGFcc'; // harvestapi/linkedin-profile-search
const API = 'https://api.apify.com/v2';
const SETTLE_AFTER_MS = 20000;
const MIN_RUN_USD = 0.2; // one search page (US$0.10) + 25 full profiles (US$0.004 each)
const PRICES = { 'search-page': 0.1, 'full-profile': 0.004, 'full-profile-with-email': 0.01, profile: 0.004, profile_with_email: 0.01 };

// Apify's usageTotalUsd can lag a few seconds behind a finished run, so take the larger of it and the charged events.
export function runCost(d) {
  const ev = d.chargedEventCounts || {};
  const est = Object.entries(ev).reduce((a, [k, n]) => a + (PRICES[k] ?? 0.01) * Number(n || 0), 0);
  return Math.round(Math.max(Number(d.usageTotalUsd || 0), est) * 10000) / 10000;
}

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
export async function settleRuns(user, waitUntil = 0) {
  const open = await sql`SELECT * FROM lobster_apify_runs WHERE user_id = ${user.id} AND counted = false`;
  for (const run of open) {
    const token = run.own_token ? decrypt(user.apify_token_enc) : process.env.APIFY_TOKEN;
    if (!token) continue;
    let d;
    try { d = (await call(token, `/actor-runs/${run.run_id}`)).data; } catch { continue; }
    if (['READY', 'RUNNING', 'TIMING-OUT', 'ABORTING'].includes(d.status)) continue;
    // Apify's charge counters lag a few seconds after a run ends: settle only once they are final.
    const age = Date.now() - new Date(d.finishedAt || 0).getTime();
    if (age < SETTLE_AFTER_MS) {
      if (Date.now() + (SETTLE_AFTER_MS - age) > waitUntil) continue;
      await new Promise((r) => setTimeout(r, SETTLE_AFTER_MS - age));
      try { d = (await call(token, `/actor-runs/${run.run_id}`)).data; } catch { continue; }
    }
    const usd = runCost(d);
    const claimed = await sql`UPDATE lobster_apify_runs SET counted = true, status = ${d.status}, usd = ${usd}
      WHERE run_id = ${run.run_id} AND counted = false RETURNING own_token`;
    if (claimed[0] && !claimed[0].own_token) {
      await sql`UPDATE lobster_users SET apify_spend_usd = apify_spend_usd + ${usd}, search_lock_until = NULL WHERE id = ${user.id}`;
    }
  }
  return (await sql`SELECT * FROM lobster_users WHERE id = ${user.id}`)[0];
}

export async function startRun(user, kind, input, deadline, opts = {}) {
  const actor = opts.actor || ACTOR, minUsd = opts.minUsd ?? MIN_RUN_USD;
  let b = budgetFor(user);
  if (!b.token) throw new Error('No Apify token configured on the server.');
  if (!b.own) {
    user = await settleRuns(user, deadline - 30000);
    b = budgetFor(user);
    const live = await sql`SELECT run_id FROM lobster_apify_runs WHERE user_id = ${user.id} AND counted = false AND own_token = false`;
    if (live.length) return { busy: true, run_id: live[0].run_id };
    if (b.maxUsd < minUsd) return { capped: true, remaining: b.remaining };
    // One metered search at a time per person, claimed atomically, so parallel tool calls cannot overspend the cap.
    const slot = await sql`UPDATE lobster_users SET search_lock_until = now() + interval '5 minutes'
      WHERE id = ${user.id} AND (search_lock_until IS NULL OR search_lock_until < now()) RETURNING id`;
    if (!slot[0]) return { busy: true, run_id: null };
  }
  let d;
  try {
    d = (await call(b.token, `/acts/${actor}/runs?maxTotalChargeUsd=${Math.min(b.maxUsd, opts.maxUsd ?? b.maxUsd)}`, { method: 'POST', body: JSON.stringify(input) })).data;
  } catch (e) {
    if (!b.own) await sql`UPDATE lobster_users SET search_lock_until = NULL WHERE id = ${user.id}`;
    await logEvent(user.id, 'apify_start_failed', { message: e.message, own: b.own });
    return { failed: true, message: e.status === 402 || e.status === 429 ? 'The search service is busy right now. Try again in a minute.' : e.message };
  }
  await sql`INSERT INTO lobster_apify_runs (run_id, user_id, kind, own_token, status, input)
    VALUES (${d.id}, ${user.id}, ${kind}, ${b.own}, ${d.status}, ${JSON.stringify(input)})`;
  await logEvent(user.id, 'apify_start', { run_id: d.id, kind, own: b.own, maxUsd: b.maxUsd });
  return { run_id: d.id, own: b.own, maxUsd: b.maxUsd };
}

// One status read for the wait card (round 19): is this user's run still going? No items, no spend.
export async function runState(user, runId) {
  const run = (await sql`SELECT own_token FROM lobster_apify_runs WHERE run_id = ${runId} AND user_id = ${user.id}`)[0];
  if (!run) return 'MISSING';
  const token = run.own_token ? decrypt(user.apify_token_enc) : process.env.APIFY_TOKEN;
  return (await call(token, `/actor-runs/${runId}`)).data.status;
}

// Wait up to waitMs for the run, then return its items if done.
export async function waitRun(user, runId, deadline) {
  const run = (await sql`SELECT * FROM lobster_apify_runs WHERE run_id = ${runId} AND user_id = ${user.id}`)[0];
  if (!run) return { notFound: true };
  const token = run.own_token ? decrypt(user.apify_token_enc) : process.env.APIFY_TOKEN;
  let d;
  for (;;) {
    d = (await call(token, `/actor-runs/${runId}`)).data;
    if (!['READY', 'RUNNING', 'TIMING-OUT', 'ABORTING'].includes(d.status)) break;
    if (Date.now() + 4000 > deadline) return { running: true, status: d.status, run };
    await new Promise((r) => setTimeout(r, 4000));
  }
  const items = await call(token, `/datasets/${d.defaultDatasetId}/items?clean=1&format=json`);
  await sql`UPDATE lobster_apify_runs SET items = ${Array.isArray(items) ? items.length : 0} WHERE run_id = ${runId}`;
  return { done: true, status: d.status, usd: runCost(d), statusMessage: d.statusMessage, items: Array.isArray(items) ? items : [], run };
}

// Count a finished run's cost right away (from its charged events), so the next page of a Fisher hunt can start
// without waiting for Apify's counters to settle. Releases the user's search lock.
export async function settleNow(user, runId, usd) {
  const claimed = await sql`UPDATE lobster_apify_runs SET counted = true, usd = ${usd} WHERE run_id = ${runId} AND counted = false RETURNING own_token`;
  if (claimed[0] && !claimed[0].own_token) await sql`UPDATE lobster_users SET apify_spend_usd = apify_spend_usd + ${usd}, search_lock_until = NULL WHERE id = ${user.id}`;
  return (await sql`SELECT * FROM lobster_users WHERE id = ${user.id}`)[0];
}
