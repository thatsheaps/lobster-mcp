// Jeff Deutsch's Lobster Method, as plain content the user's Claude works from.
export const METHOD = `# The Lobster Method (Jeff Deutsch)

The two hardest problems in early sales: not knowing who to reach out to, and not knowing what to say.
The fix: hire the people who already know. Pay them for advice.

- Fishers: people who used to SELL to your buyer (ex-salespeople at a company that sold to the same customers).
- Lobsters: your buyers themselves.

Warm intros from advisors close at about 30%, against about 10% for cold.

No big competitor? Fish where your buyers are bought from: ex-salespeople at ADJACENT companies that sell a different product to the same buyers (same persona, industry and company size) know your buyers just as well (find_adjacent_companies, then find_fishers).

## The 7 steps
1. Find contacts (find_fishers / find_lobsters, then score_people).
2. The outreach message: "Paid advisory offer" (draft_lobster_email), to Fishers who sold for your competitors.
3. The scheduled sync: reply with times in THEIR timezone (screening_call_email).
4. The screening call: 15 minutes. Did they really sell to these buyers? Were they good?
5. The Lobster call: 1 hour, paid (advisor_call_script).
6. The referral ask (referral_ask).
7. The partner pitch: advisors who keep giving you a page of notes become partners, then hires.

## Fisher criteria (all four = gold)
1. Long career at the target company (deep knowledge).
2. Left recently, within about a year (knowledge is fresh).
3. Large book of business (they can introduce you).
4. Now in a vertical that does not compete with you. Check their CURRENT employer live.

## Email rules
- Personal email, never work email: a consulting offer at work feels like a conflict of interest, and people don't mind a personal email when you're offering them money.
- 60-10-1: at least 60% opens, at least 10% replies, under 1% bounces. Below that, deliverability falls.
- Relevance, Request, Reward (Winning by Design): "you handled X at Y", "would you be up for some paid advisory chats?", paid and valued as an expert.

## The senpai principle
No Calendly link. You offer times in THEIR timezone: they are the senpai, you are the learner.
"Treat me like I'm your employee." Give them tasks. They put "Advisor to [Company]" on LinkedIn, which makes intros natural.

## The funnel
500 emails -> 10% reply = 50 replies -> about 25 good fits -> about 12 interested -> about 6 really good (deep advisor calls) -> about 3 actively introducing deals (1-2 a month) + about 3 who introduce now and then.
A mini sales team from 500 cold emails.

## Advisor calls
More than a page of notes -> book again next week. A page or more for about 6 weeks -> try to hire them. Start with small paid projects (pitch deck, screening salespeople, BDR motions).`;

// Ed Hartley's Fisher email, verbatim (Mailshake campaign 1564035, 11 Nov 2026). Only the product name,
// {{company}} (the Fisher's ex-employer, a competitor), sender name, About-me LinkedIn and About-<product> link change.
export function lobsterEmail({ first, company, product, sender, senderLinkedin, aboutProduct }) {
  const p = product || '[Your product]';
  const f = first || '{{first}}';
  const c = company || '{{company}}';
  const name = sender || '[Your name]';
  const initial = `Subject: Paid advisory offer

Hi ${f},

Reaching out because you ran sales for ${c}.

I'm looking for a paid advisor to help us build the GTM strategy for ${p}. Given your experience in outbound sales for top tech companies, I think you'd be perfect.

Would you be up for some paid advisory chats?

All the best,
${name}

About me: ${senderLinkedin || '[Your LinkedIn URL]'}
About ${p}: ${aboutProduct || '[third-party proof link: press, funding news, G2]'}`;
  const followUp = `Hi ${f},

Just following up on my earlier note. I'm still keen to have you as a paid advisor on our GTM strategy, given your experience in outbound sales at ${c}.

Would you be up for a quick 15-minute intro call in the next week or so? Happy to work around your time zone.

All the best,
${String(name).split(' ')[0]}`;
  return { initial, followUp };
}

export function screeningEmail({ first, sender, slots, timezone }) {
  const s = (slots && slots.length ? slots : ['[Date] between [Time]-[Time]', '[Date] between [Time]-[Time]']).join(' and ');
  return `Hi ${first || '{{first}}'},

Thanks so much for your response. I really appreciate it.

I'd love to have a quick 15-minute chat to see if this advisory role is a good mutual fit and to better explain the kind of strategic intelligence I'm looking for.

If you're up for a quick chat, I'm free on
${s} ${timezone || '[THEIR timezone]'}.

Also, if you could send over your phone number just in case we need to reach you another way, that'd be great.

Let me know what works best for you!

${sender || '[Your name]'}`;
}

export const ADVISOR_SCRIPT = `# 1-hour advisor (Lobster) call

Before: send a short agenda the day before. Pay them; agree the rate up front.

0-5 min: thank them. "Treat me like I'm your employee: give me tasks, tell me when I'm wrong."
5-20 min: their world. Who buys, who signs, what the buying process looks like, what budget it comes from, what kills deals.
20-40 min: your pitch, torn apart. Show your one-liner and pricing. Ask: "Who would say yes to this tomorrow? Who would never?"
40-50 min: the names. "Which 5 companies would you call first? Who there?" Write every name down.
50-60 min: homework both ways. One task for you, one small paid task for them. Book the next call now.

After: count your notes. More than a page -> book again next week. A page or more for about 6 weeks -> offer a small paid project, then consider hiring them.
Ask them to add "Advisor to [Company]" on LinkedIn: it gives them skin in the game and makes intros natural.`;

export const SCREENING_SCRIPT = `# 15-minute screening call
1. Did you actually sell to [buyer]? Which accounts? For how long?
2. Were you good at it? (Quota attainment, club, biggest deal.)
3. Who did you sell to: titles, team size, how they bought.
Not a fit -> thank them, pay if promised, ask for referrals (referral_ask).
Great fit -> book a paid 1-hour advisor call this week.`;

export function referralAsk({ first, kind, sender }) {
  if (kind === 'great_fit') {
    return `Hi ${first || '{{first}}'},

That was genuinely one of the most useful hours I've had. Thank you.

You mentioned a few people who'd want to see what we're building. Would you be comfortable introducing me to one or two of them? Happy to write a short blurb you can forward, so it takes you 30 seconds.

${sender || '[Your name]'}`;
  }
  return `Hi ${first || '{{first}}'},

Thanks again for your time today. From our chat, I don't think I'd be making the best use of your experience on this one.

Do you know anyone who sold to [BUYER] in the last year or two who might be a fit? I'd pay them for their time too.

${sender || '[Your name]'}`;
}
