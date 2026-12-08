// Rule-based facts and 0-3 scores on the 4 Fisher criteria. The calling Claude makes the final judgment.
const MON = Object.fromEntries('Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ').map((m, i) => [m, i + 1]));
const SELL = /account exec|\bae\b|sales|business development|\bbdr\b|\bsdr\b|account manag|partnership|partner manag|channel|revenue|\bgtm\b|strategic account|commercial|enterprise exec|growth exec/i;
const NOT = /recruit|talent|engineer|solutions? consult|marketing|customer success|success manager|sales op|revenue op|gtm op|operations|enablement|support|analyst|intern\b|product|design|strategy|data|legal|finance|compensation/i;
const BOOK = /(president'?s? ?club|presidents? circle|club winner|chairman'?s? club|\b\d{2,3}\s?%\s*(of\s*)?(quota|target|plan|attain)|\b(quota|target|plan|attainment)\b[^.\n]{0,40}\b\d{2,3}\s?%|\$\s?\d[\d.,]*\s?(m|mm|k|million)\b[^.\n]{0,50}(arr|acv|tcv|revenue|closed|book|pipeline|bookings|new logo)|(closed|arr|acv|tcv|bookings|book of)[^.\n]{0,40}\$\s?\d[\d.,]*\s?(m|mm|k|million)\b|#1 |rep of the (year|quarter)|top \d+ ?(%|rep|ae|seller|performer)|top (performer|seller|rep|ae)\b)/i;

function now() { const d = new Date(); return [d.getUTCFullYear(), d.getUTCMonth() + 1]; }
function ym(d, end = false) {
  if (!d || typeof d !== 'object') return null;
  if (String(d.text || '').toLowerCase().startsWith('present')) return now();
  let y = d.year;
  if (!y) { const m = String(d.text || '').match(/(19|20)\d\d/); y = m ? Number(m[0]) : null; }
  if (!y) return null;
  return [Number(y), MON[String(d.month || '').slice(0, 3)] || (end ? 12 : 1)];
}
const months = (a, b) => (b[0] - a[0]) * 12 + (b[1] - a[1]);
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function matches(exp, target) {
  const t = norm(target).replace(/ (inc|ltd|llc|pty|corp|co)$/, '');
  if (!t) return false;
  const c = ` ${norm(exp.companyName)} ${norm(exp.companyUniversalName)} ${norm(exp.companyLinkedinUrl)} `;
  return c.includes(` ${t} `) || c.includes(` ${t.replace(/ /g, '')} `) || c.includes(t.replace(/ /g, '-'));
}

export function compact(p) {
  return {
    name: [p.firstName, p.lastName].filter(Boolean).join(' '),
    first_name: p.firstName || null,
    linkedin: p.linkedinUrl || null,
    headline: p.headline || null,
    location: p.location?.linkedinText || null,
    now_at: (p.currentPosition || []).map((x) => `${x.position || ''} @ ${x.companyName || ''}`.trim()).slice(0, 2),
  };
}

export function scoreFisher(p, target, competitors = []) {
  const exps = (p.experience || []).filter((e) => matches(e, target));
  const sell = exps.filter((e) => SELL.test(e.position || '') && !NOT.test(e.position || ''));
  const base = compact(p);
  if (!exps.length) return { ...base, total: 0, note: `No role at ${target} found on the profile.` };
  const use = sell.length ? sell : exps;
  let tenure = 0, lastEnd = null, still = false, title = null;
  for (const e of use) {
    const a = ym(e.startDate), b = ym(e.endDate, true);
    if (String(e.endDate?.text || '').toLowerCase().startsWith('present')) still = true;
    if (a && b) tenure += Math.max(0, months(a, b) + 1);
    if (b && (!lastEnd || months(lastEnd, b) > 0)) { lastEnd = b; title = e.position; }
  }
  const since = still || !lastEnd ? 0 : Math.max(0, months(lastEnd, now()));
  const text = use.map((e) => `${e.position || ''} ${e.description || ''}`).join(' \n ') + ' ' + (p.about || '');
  const book = text.match(BOOK);
  const current = (p.currentPosition || []).map((x) => x.companyName || '').join(', ');
  const competing = competitors.find((c) => c && norm(current).includes(norm(c)));
  const s = {
    long_career: !sell.length ? 0 : tenure >= 36 ? 3 : tenure >= 24 ? 2 : tenure >= 12 ? 1 : 0,
    left_recently: still ? 0 : since <= 12 ? 3 : since <= 24 ? 2 : since <= 36 ? 1 : 0,
    book_of_business: !sell.length ? 0 : book ? 3 : 1,
    non_competing_now: still ? 0 : competing ? 0 : current ? 3 : 1,
  };
  return {
    ...base,
    role_at_target: title,
    sales_role: sell.length > 0,
    months_at_target: tenure,
    still_there: still,
    months_since_left: still ? null : since,
    current_employer: current || null,
    book_evidence: book ? book[0] : null,
    competing_employer: competing || null,
    scores: s,
    total: Object.values(s).reduce((a, b) => a + b, 0),
    ...weighted({ sell: sell.length > 0, tenure, still, since, lastEnd, book: book ? book[0] : null, current, competing, target }),
    note: !sell.length ? `Worked at ${target} but not in a selling role. Probably not a Fisher.` : still ? `Still at ${target}: not a Fisher yet.` : competing ? `Now at ${competing}, a competitor. Skip.` : 'Check the current employer live before emailing: LinkedIn data can be months old.',
  };
}

// Weighted 0-100 Fisher score (Jeff, 8 Dec 15:30): Recent 30, Book 30, Career 25, Non-compete 15.
// Gate: still at the target or now at a listed competitor caps the total at 39 (red).
export const band = (n) => (n >= 80 ? '🟩' : n >= 60 ? '🟨' : n >= 40 ? '🟧' : '🟥');
export const SCORING_KEY = 'Fisher score 0-100, weighted by importance: Recent 30 (left the target within 12 months = 30, 13-24 = 15, 25-36 = 8, still there = 0) · Book 30 (evidence of quota, deal size or club = 30, selling role without evidence = 10) · Career 25 (selling role at the target 36+ months = 25, 24-35 = 17, 12-23 = 8) · Non-compete 15 (now at a non-competing employer = 15, current employer unknown = 8). Gate: still at the target or now at a listed competitor caps the score at 39. Colours: 🟩 80-100 · 🟨 60-79 · 🟧 40-59 · 🟥 0-39. Rule-based from LinkedIn data; the calling AI makes the final judgment.';
const MONTHS = ' Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const dur = (m) => (m >= 12 ? `${Math.floor(m / 12)} yr${m >= 24 ? 's' : ''}${m % 12 ? ` ${m % 12} mo` : ''}` : `${m} mo`);
export function weighted({ sell, tenure, still, since, lastEnd, book, current, competing, target }) {
  const recent = still ? 0 : since <= 12 ? 30 : since <= 24 ? 15 : since <= 36 ? 8 : 0;
  const bookPts = !sell ? 0 : book ? 30 : 10;
  const career = !sell ? 0 : tenure >= 36 ? 25 : tenure >= 24 ? 17 : tenure >= 12 ? 8 : 0;
  const nonc = still || competing ? 0 : current ? 15 : 8;
  const why = {
    recent: still ? `still at ${target}` : lastEnd ? `left ${MONTHS[lastEnd[1]]} ${lastEnd[0]}` : 'leave date unknown',
    book: !sell ? 'not a selling role' : book ? String(book).trim().slice(0, 40) : 'no quota or deal evidence on profile',
    career: !sell ? 'not a selling role' : `${dur(tenure)} selling at ${target}`,
    non_compete: still ? `still at ${target}` : competing ? `now at ${competing} (competitor)` : current ? `now at ${current.split(',')[0].trim()}` : 'current employer unknown',
  };
  // No selling role at the target: not a Fisher, so the score is 0 and the person is dropped from lists.
  const raw = sell ? recent + bookPts + career + nonc : 0;
  const gate = still ? `Capped at 39: still at ${target}.` : competing ? `Capped at 39: now at ${competing}, a competitor.` : null;
  const score = gate ? Math.min(raw, 39) : raw;
  const ratings = `Recent ${recent}/30 · Book ${bookPts}/30 · Career ${career}/25 · Non-compete ${nonc}/15`;
  return { score, band: band(score), ratings, points: { recent, book: bookPts, career, non_compete: nonc }, reasons: why, gate };
}

const cell = (x) => String(x ?? '').replace(/\|/g, '/').replace(/\s+/g, ' ').trim() || '-';
export function fishersTable(people) {
  const rows = people.map((p) => {
    const pt = p.points || {}, r = p.reasons || {};
    const c = (k, max) => (p.points ? `${pt[k]}/${max} ${cell(r[k])}` : '-');
    const li = p.linkedin ? `[profile](${p.linkedin})` : '-';
    return `| ${p.band || band(0)} ${p.score ?? 0}${p.gate ? ' (capped)' : ''} | ${cell(p.name)} | ${c('recent', 30)} | ${c('book', 30)} | ${c('career', 25)} | ${c('non_compete', 15)} | ${cell(p.current_employer)} | ${li} |`;
  });
  return ['| Score | Name | Recent | Book | Career | Non-compete | Now at | LinkedIn |', '|---|---|---|---|---|---|---|---|', ...rows].join('\n');
}

export function scoreLobster(p) {
  const base = compact(p);
  const cur = (p.currentPosition || [])[0] || {};
  const a = ym(cur.startDate);
  return { ...base, title: cur.position || null, company: cur.companyName || null, months_in_role: a ? months(a, now()) : null };
}
