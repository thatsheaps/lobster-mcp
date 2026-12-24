// Pipeline stages after a yes, in order: Times offered > Booked > Gift card sent > Gift card confirmed > Call done.
// "Gift card confirmed" (Jeff, 24 Dec 2026): the person told us the card arrived AND they could redeem it. Someone reads
// their reply and moves the card on the Notion board by hand; no code moves anyone there.
export const GIFT_STAGES = ['Gift card sent', 'Gift card confirmed'];
export const BOOKED_STAGES = ['Booked', ...GIFT_STAGES, 'Call done'];

// stageAfterReply(stage, positive) -> the stage once a reply is labelled yes or no. A label never moves someone back:
// a yes keeps every later stage, and either label keeps a gift card stage or a finished call.
export function stageAfterReply(stage, positive) {
  if (GIFT_STAGES.includes(stage) || stage === 'Call done') return stage;
  if (!positive) return 'Not interested';
  return stage === 'Times offered' || stage === 'Booked' ? stage : 'Replied';
}
