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
  if (hi <= 100) return `Sweet spot. In Jeff's experience SMB and mid-market close in ${EST.smbClose}, just smaller deals.`;
  if (hi <= 500) return `Mid-market: in Jeff's experience still ${EST.smbClose} to close, with more people in the room.`;
  return `Heads up: enterprise brings huge deals but takes ${EST.entClose} to close in Jeff's experience. If you need revenue this quarter, go smaller.`;
}
export const isEnterprise = (sizeText) => sizeRange(sizeText)[1] > 500;

// One line said before the question on this step, reacting to what they just told us.
export function coach(step, s, extra = {}) {
  if (extra.marketJustSet && s.market === 'b2c' && step === 'website') return "Consumer product: skip sales calls and get real people using it and telling you what's broken first.";
  if (extra.routeJustSet && step === 'website') {
    return s.route === 'lobsters'
      ? `Good call if you're still learning who buys; be ready for a grind, at about ${EST.paidClose} it's roughly 20 calls per customer.`
      : `The best close rate Jeff has seen, about ${EST.fisherClose}, but each intro costs about ${EST.fisherCost} and first calls take 2-3 weeks, so be patient.`;
  }
  if (step === 'buyer_company' && s.buyer_title) {
    const parts = s.buyer_title.split(/,|\/|\bor\b|\band\b/i).filter((x) => x.trim());
    if (parts.length > 1) return 'Pick one person who signs if you can; mixed titles make messy calls, but Lobster starts with all of them.';
    if (JUNIOR.test(s.buyer_title)) return 'Do they sign the cheque? If not, aim one level up.';
  }
  if (step === 'confirm_buyer' && s.buyer_size) return sizeTake(s.buyer_size);
  // A not-a-fit reason is always played back, even when the next screen is a fresh search; empathy at the tough moment.
  const why = extra.reason ? extra.reason.replace(/[.\s]+$/, '') : '';
  if (step === 'lobster_search' && extra.feedback === 'bad') return why ? `Fair: ${why}. Every no makes the next search sharper.` : 'Fair. Every no makes the next search sharper.';
  if (step === 'lobster' && extra.feedback === 'bad') return why ? `Fair: ${why}. Every no makes the next one sharper.` : 'Fair. Every no makes the next one sharper.';
  if (step === 'lobster' && extra.feedback === 'another') return "Here's another.";
  if (step === 'lobster_good') return "Nice, that's your profile. Lobster finds more like them.";
  return '';
}

// Why this person could buy, in one line.
export function personTake(p, s) {
  const t = String(p.title || '');
  const [, hi] = sizeRange(s.buyer_size);
  const tenure = (p.why || [])[1] || '';
  // Tenure already shows in the person block, so the take never repeats it.
  if (/founder|ceo|owner|managing director/i.test(t) && hi <= 100) return 'Why them: founder at a small company, so they sign the cheque themselves.';
  if (/new in the role/.test(tenure)) return 'Why them: new in the seat, and new leaders shop for tools in their first months.';
  if (/^(head|vp|director|chief)|cmo|cro|coo/i.test(t)) return 'Why them: owns the budget, may need the CEO to sign off.';
  return '';
}
