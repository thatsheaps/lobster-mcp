// Iterating Fisher search (Jeff, 8 Dec 15:28-15:30). One find_fishers call keeps searching (next page, next
// competitor, then anywhere) until 25 good matches (score 60+) or the free credit runs out; if time runs out first
// it returns what it has and a search_id that check_search continues. Every scored Fisher is kept per user
// (deduped by LinkedIn URL) toward the long-run goal of 100 Fishers at 60+.
import { sql, logEvent } from './db.js';
import { waitRun, settleNow, budgetFor } from './apify.js';
import { scoreFisher, SCORING_KEY } from './score.js';

export const GOOD = 60, PER_CALL = 25, GOAL = 100, PAGES = 4;

export function planSteps(companies, locations) {
  const locs = locations?.length ? [locations, null] : [null];
  const steps = [];
  for (const loc of locs) for (let page = 1; page <= PAGES; page++) for (const c of companies) steps.push({ company: c, locations: loc, page });
  return steps.slice(0, 24);
}

function line(p, i) {
  const left = p.reasons?.recent && !/^still/.test(p.reasons.recent) ? ` (${p.reasons.recent})` : p.still_there ? ' (still there)' : '';
  const role = `${p.role_at_target || 'role unknown'} @ ${p.competitor_sold_for}${left}`;
  const now = p.current_employer ? `now at ${p.current_employer.split(',')[0].trim()}` : 'current employer unknown';
  return `${i + 1}. ${p.band} ${p.score}  ${p.name}, ${role}, ${now}  ·  ${p.ratings}  ·  ${p.linkedin || 'no LinkedIn link'}${p.gate ? `  ·  ${p.gate}` : ''}`;
}
export const fishersList = (people) => people.map(line).join('\n');

async function tally(u) {
  const r = (await sql`SELECT count(*) FILTER (WHERE score >= ${GOOD})::int AS good, count(*)::int AS all FROM lobster_fishers WHERE user_id = ${u.id}`)[0];
  return r;
}

// Runs the hunt until done, out of credit, or out of time. `start(input)` starts one Apify run (apifyGuard).
export async function runHunt(u, hunt, { start, deadline, accountUrl, contact }) {
  let stopNote = null;
  let people = hunt.people || [];
  const seen = new Set(people.map((p) => p.linkedin).filter(Boolean));
  const good = () => people.filter((p) => p.score >= GOOD).length;
  while (good() < PER_CALL && hunt.step < hunt.steps.length) {
    if (hunt.run_id) {
      const w = await waitRun(u, hunt.run_id, deadline);
      if (w.running || w.notFound) break;
      const st = hunt.steps[hunt.step];
      for (const item of w.items) {
        const p = { ...scoreFisher(item, st.company, hunt.competitors), competitor_sold_for: st.company };
        if (!p.score || !p.linkedin || seen.has(p.linkedin)) continue; // no selling role at the target, or a repeat
        seen.add(p.linkedin);
        people.push(p);
        await sql`INSERT INTO lobster_fishers (user_id, linkedin, score, person) VALUES (${u.id}, ${p.linkedin}, ${p.score}, ${JSON.stringify(p)}::jsonb)
          ON CONFLICT (user_id, linkedin) DO UPDATE SET score = GREATEST(lobster_fishers.score, EXCLUDED.score), person = EXCLUDED.person`;
      }
      u = await settleNow(u, hunt.run_id, w.usd || 0);
      hunt.spent = Number(hunt.spent) + Number(w.usd || 0);
      hunt.run_id = null;
      hunt.step += 1;
      await sql`UPDATE lobster_hunts SET step = ${hunt.step}, run_id = NULL, people = ${JSON.stringify(people)}::jsonb, spent = ${hunt.spent} WHERE id = ${hunt.id}`;
      continue;
    }
    if (Date.now() + 22000 > deadline) break; // not enough time for another page in this call
    const b = budgetFor(u);
    if (!b.own && b.maxUsd < 0.2) { stopNote = 'credit'; break; }
    const st = hunt.steps[hunt.step];
    const input = { profileScraperMode: 'Full', maxItems: 25, takePages: 1, startPage: st.page, pastCompanies: [st.company], excludeCurrentCompanies: [st.company], pastJobTitles: hunt.titles };
    if (st.locations?.length) input.locations = st.locations;
    const r = await start(input);
    if (r.stop) { stopNote = r.stop.content?.[0]?.text || 'stopped'; break; }
    hunt.run_id = r.run_id;
    await sql`UPDATE lobster_hunts SET run_id = ${r.run_id} WHERE id = ${hunt.id}`;
  }
  people.sort((a, b) => b.score - a.score);
  const g = good();
  const finished = g >= PER_CALL || hunt.step >= hunt.steps.length || stopNote;
  if (finished && !hunt.run_id) await sql`UPDATE lobster_hunts SET status = 'done' WHERE id = ${hunt.id}`;
  const t = await tally(u);
  const fresh = (await sql`SELECT apify_spend_usd, apify_cap_usd, apify_token_enc IS NOT NULL AS own FROM lobster_users WHERE id = ${u.id}`)[0];
  const credit = fresh.own ? 'using your own Apify token' : `spent US$${Number(fresh.apify_spend_usd).toFixed(2)} of US$${Number(fresh.apify_cap_usd).toFixed(2)}`;
  const outOfCredit = stopNote === 'credit' || /credit is used up/i.test(String(stopNote || ''));
  const running = !!hunt.run_id || (!finished && hunt.step < hunt.steps.length);
  const goalLine = `You have ${t.good} of ${GOAL} Fishers at ${GOOD}+.`;
  let next_step;
  if (running) next_step = `Search still going. Call check_search with search_id ${hunt.id} to continue. ${goalLine}`;
  else if (outOfCredit && t.good < GOAL) next_step = `${goalLine} The free search credit is used up. To keep going: add your own Apify token (${accountUrl}) or WhatsApp or email Jeff Deutsch to top up (contact_jeff).`;
  else if (t.good >= GOAL) next_step = `${goalLine} Goal reached. Pick the top people, find their personal emails, then draft_lobster_email.`;
  else next_step = `${goalLine} Run the search again (next competitor / wider location) to keep going. Then pick the top people and draft_lobster_email.`;
  await logEvent(u.id, 'fisher_hunt', { id: hunt.id, step: hunt.step, good: g, shown: people.length, spent: hunt.spent, stop: stopNote ? String(stopNote).slice(0, 80) : null });
  return {
    search_id: hunt.id,
    status: running ? 'still_searching' : 'done',
    summary: `found ${g} good of ${PER_CALL}, ${credit}`,
    goal: goalLine,
    searched: hunt.steps.slice(0, hunt.step).map((s) => `${s.company} p${s.page}${s.locations ? ` (${s.locations.join(', ')})` : ' (anywhere)'}`),
    legend: 'Weights: Recent 30 · Book 30 · Career 25 · Non-compete 15. Colours: 🟩 80-100 · 🟨 60-79 · 🟧 40-59 · 🟥 0-39 (still at the target or at a competitor = capped at 39).',
    scoring_key: SCORING_KEY,
    fishers_list: fishersList(people),
    people,
    ...(outOfCredit ? { contact_jeff: contact } : {}),
    next_step,
  };
}
