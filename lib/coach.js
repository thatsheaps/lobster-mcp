// Live coaching on each step. Voice (Jeff, 15 Dec 2026): the user is the hero, Lobster does the finding, and
// Jeff is named in the third person as the guide whose numbers back it up. Encourage, but be honest it is hard work.
// Numbers are Jeff's own estimates from Project MRRch and his ContactOut experience; keep them as his.
import { sizeRange } from './lobster1.js';

export const EST = {
  fisherClose: '20%', fisherCost: '$500', paidClose: '5%', paidCost: '$100',
  smbClose: '1-3 months', entClose: '12-18 months',
};

const JUNIOR = /\b(manager|coordinator|specialist|associate|executive assistant|analyst|intern)\b/i;

export function sizeTake(sizeText) {
  const [, hi] = sizeRange(sizeText);
  if (hi <= 100) return 'Jeff closed deals with companies this size in 1 to 3 months, but the deals were smaller.';
  if (hi <= 500) return 'Jeff closed deals with companies this size in 1 to 3 months, with more people on each call.';
  return 'Jeff\'s deals with companies over 500 people were much bigger but took 12 to 18 months to close.';
}
export const isEnterprise = (sizeText) => sizeRange(sizeText)[1] > 500;

// One line said before the question on this step, reacting to what they just told us.
export function coach(step, s, extra = {}) {
  if (extra.marketJustSet && s.market === 'b2c' && step === 'website') return 'For a consumer product, real people trying it for free teach you more than sales calls.';
  if (extra.routeJustSet && step === 'website') {
    return s.route === 'lobsters'
      ? 'Jeff estimates 1 in 20 paid calls turns into a customer, so plan on about 20 calls.'
      : 'Jeff\'s warm introductions cost about $500 each, and about 1 in 5 became customers.';
  }
  if (step === 'buyer_company' && s.buyer_title) {
    const parts = s.buyer_title.split(/,|\/|\bor\b|\band\b/i).filter((x) => x.trim());
    if (parts.length > 1) return 'You named more than one job title, so Lobster will search for all of them.';
    if (JUNIOR.test(s.buyer_title)) return 'Make sure this person can approve paying for your product; if not, name their boss.';
  }
  if (step === 'confirm_buyer' && s.buyer_size) return sizeTake(s.buyer_size);
  // Reactions to the two follow-ups: the $100 call should end in a trial.
  if (extra.fuJust === 'fu_try') return s.fu_try === 'no' ? `Then Lobster should look for the person who would use ${s.brand || 'the product'} every day.` : s.fu_try === 'yes' ? `Good: a buyer who tries ${s.brand || 'the product'} alone can start a free trial the same day.` : '';
  if (extra.fuJust === 'fu_pay') return s.fu_pay === 'yes' ? `Good: a buyer who pays for a similar tool already has a budget for ${s.brand || 'it'}.` : s.fu_pay === 'no' ? `That is harder: a buyer with no similar tool has no budget for ${s.brand || 'the product'} yet.` : '';
  // Empathy after several no's (Jeff: 'it really is terrible in the beginning').
  if ((step === 'lobster' || step === 'lobster_search') && (s.lobster_feedback || []).filter((x) => x.verdict !== 'good').length === 3) return `${extra.reason ? `Got it: ${extra.reason.replace(/[.\s]+$/, '')}. ` : ''}Three wrong people in a row is normal. Lobster gets closer each time.`;
  // A not-a-fit reason is always played back, even when the next screen is a fresh search; empathy at the tough moment.
  const why = extra.reason ? extra.reason.replace(/[.\s]+$/, '') : '';
  if (step === 'lobster_search' && extra.feedback === 'bad') return why ? `Got it: ${why}. Lobster will skip people like this.` : 'Got it. Lobster will skip people like this.';
  if (step === 'lobster' && extra.feedback === 'bad') return why ? `Got it: ${why}. Lobster will skip people like this.` : 'Got it. Lobster will skip people like this.';
  if (step === 'lobster' && extra.feedback === 'another') return "Here's another.";
  if (step === 'lobster_good') return 'Saved. Lobster will look for more people like this one.';
  return '';
}

// Why this person could buy, in one line.
export function personTake(p, s) {
  const t = String(p.title || '');
  const [, hi] = sizeRange(s.buyer_size);
  const tenure = (p.why || [])[1] || '';
  // Tenure already shows in the person block, so the take never repeats it.
  // Honest when the search returned a loose title match (15 Dec: "Head of User Experience" for "Head of Research").
  const GENERIC = /^(head|chief|director|manager|lead|leader|senior|global|vice|president|officer|of|the|and|for|founder|ceo|owner)$/i;
  const keys = String(s.buyer_title || '').toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 2 && !GENERIC.test(w));
  if (keys.length && !keys.some((k) => t.toLowerCase().includes(k))) return 'This job title does not match yours exactly; tap Not right if this person is wrong.';
  if (/founder|ceo|owner|managing director/i.test(t) && hi <= 100) return 'Founders of small companies approve purchases themselves.';
  if (/new in the role/.test(tenure)) return 'People new to a job often buy new tools in their first months.';
  if (/^(head|vp|director|chief)|cmo|cro|coo/i.test(t)) return 'This person controls a budget but may need the CEO to approve.';
  return '';
}
