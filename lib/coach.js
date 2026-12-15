// Jeff's voice, live-coaching each step (Jeff, 15 Dec 2026: "as if it was me live helping them").
// Numbers are Jeff's own estimates from Project MRRch and his ContactOut experience; keep them as his.
import { sizeRange } from './lobster1.js';

export const EST = {
  fisherClose: '20%', fisherCost: '$500', paidClose: '5%', paidCost: '$100',
  smbClose: '1-3 months', entClose: '12-18 months',
};

const JUNIOR = /\b(manager|coordinator|specialist|associate|executive assistant|analyst|intern)\b/i;

export function sizeTake(sizeText) {
  const [, hi] = sizeRange(sizeText);
  if (hi <= 100) return `Sweet spot. In my experience SMB and mid-market close in ${EST.smbClose}, just smaller deals.`;
  if (hi <= 500) return 'Mid-market: still closes in a few months, bigger deals, more people in the room.';
  return `Heads up: enterprise is huge deals but ${EST.entClose} to close in my experience. If you need revenue this quarter, go smaller.`;
}
export const isEnterprise = (sizeText) => sizeRange(sizeText)[1] > 500;

// One line said before the question on this step, reacting to what they just told us.
export function coach(step, s, extra = {}) {
  if (extra.marketJustSet && s.market === 'b2c' && step === 'website') return "Consumer product: skip sales calls. I'd get real people using it and telling you what's broken first.";
  if (extra.routeJustSet && step === 'website') {
    return s.route === 'lobsters'
      ? `Good call if you're still nailing who buys. My estimate: about ${EST.paidClose} of paid calls close, so budget roughly 20 calls per customer.`
      : `Best close rate I've seen: about ${EST.fisherClose} of intros close, but each costs around ${EST.fisherCost} and the first calls take 2-3 weeks.`;
  }
  if (step === 'buyer_company' && s.buyer_title) {
    const parts = s.buyer_title.split(/,|\/|\bor\b|\band\b/i).filter((x) => x.trim());
    if (parts.length > 1) return 'Pick one person who signs if you can. Mixed titles make for messy calls, but I will start with all of them.';
    if (JUNIOR.test(s.buyer_title)) return 'Do they sign the cheque? If not, aim one level up.';
  }
  if (step === 'confirm_buyer' && s.buyer_size) return sizeTake(s.buyer_size);
  // A not-a-fit reason is always played back, even when the next screen is a fresh search (Jeff: learn from answers).
  if (step === 'lobster_search' && extra.feedback === 'bad') return extra.reason ? `Got it: ${extra.reason.replace(/[.\s]+$/, '')}. I've tightened the search.` : "Got it. I've tightened the search.";
  if (step === 'lobster' && extra.feedback === 'bad') return extra.reason ? `Got it: ${extra.reason.replace(/[.\s]+$/, '')}. Here's the next one.` : "Got it. Here's the next one.";
  if (step === 'lobster' && extra.feedback === 'another') return "Here's another.";
  if (step === 'lobster_good') return "Nice, that's the profile. I'll find more like them.";
  return '';
}

// Jeff's take on the person shown: why they could buy, in one line.
export function personTake(p, s) {
  const t = String(p.title || '');
  const [, hi] = sizeRange(s.buyer_size);
  const tenure = (p.why || [])[1] || '';
  // Tenure already shows in the person block, so the take never repeats it.
  if (/founder|ceo|owner|managing director/i.test(t) && hi <= 100) return 'My take: founder at a small company, so they sign the cheque themselves.';
  if (/new in the role/.test(tenure)) return 'My take: new in the seat, and new leaders shop for tools in their first months.';
  if (/^(head|vp|director|chief)|cmo|cro|coo/i.test(t)) return 'My take: owns the budget, may need the CEO to sign off.';
  return '';
}
