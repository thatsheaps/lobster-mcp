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
    non_competing_now: still ? 0 : competing ? 0 : current ? 2 : 1,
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
    note: !sell.length ? `Worked at ${target} but not in a selling role. Probably not a Fisher.` : still ? `Still at ${target}: not a Fisher yet.` : competing ? `Now at ${competing}, a competitor. Skip.` : 'Check the current employer live before emailing: LinkedIn data can be months old.',
  };
}

export function scoreLobster(p) {
  const base = compact(p);
  const cur = (p.currentPosition || [])[0] || {};
  const a = ym(cur.startDate);
  return { ...base, title: cur.position || null, company: cur.companyName || null, months_in_role: a ? months(a, now()) : null };
}
