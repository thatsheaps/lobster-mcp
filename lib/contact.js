// How to reach Jeff (workshop, 8 Dec 15:10): every blocking message ends with this, plus a prefilled email.
const SUBJECTS = {
  access: 'Lobster MCP access',
  credit: 'More Lobster MCP search credit',
  sends: 'More Lobster MCP cold sends',
  rejected: 'Lobster MCP access',
  error: 'Lobster MCP problem',
  addon: 'Turn on Lobster Outreach',
};
const ASKS = {
  access: (e) => `Hi Jeff,\n\nI signed up for Lobster MCP as ${e} and I'm waiting for access. Could you approve me?\n\nThanks`,
  credit: (e) => `Hi Jeff,\n\nI've used up my free Lobster MCP search credit (${e}). Could you whitelist me for more?\n\nThanks`,
  sends: (e) => `Hi Jeff,\n\nI've reached my 100 cold sends on Lobster MCP (${e}). Could you lift my limit?\n\nThanks`,
  rejected: (e) => `Hi Jeff,\n\nMy Lobster MCP access (${e}) was not approved. Could you take another look?\n\nThanks`,
  addon: (e) => `Hi Jeff,\n\nI'm at your AI for Growth workshop and signed up to Lobster MCP as ${e}. Could you switch on Nitrosend Outreach for me so I can send from my own address?\n\nThanks`,
  error: (e, what) => `Hi Jeff,\n\nI hit a problem in Lobster MCP (${e}):\n${what || '-'}\n\nThanks`,
};

// WhatsApp first (Jeff, 8 Dec 15:31): short prefilled message per case.
const WA = {
  access: 'please give me access to Lobster MCP',
  credit: 'please top up my Lobster search credit',
  sends: 'please lift my Lobster cold send limit',
  rejected: 'could you take another look at my Lobster access',
  addon: 'please turn on Outreach for my Lobster account',
  error: 'I hit a problem in Lobster MCP',
};

export function contactJeff(u, kind = 'error', what = '') {
  const email = u?.email || 'my email';
  const subject = `${SUBJECTS[kind] || SUBJECTS.error} for ${email}`;
  const body = (ASKS[kind] || ASKS.error)(email, String(what).slice(0, 300));
  const mailto = `mailto:jeff@thatsheaps.com?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  const waText = `Hi Jeff, Lobster workshop: ${WA[kind] || WA.error}${kind === 'error' && what ? ` (${String(what).slice(0, 120)})` : ''}. My Lobster email: ${email}`;
  const whatsapp = `https://wa.me/61401850748?text=${encodeURIComponent(waText)}`;
  return {
    whatsapp,
    line: `WhatsApp Jeff Deutsch: ${whatsapp} · Email: jeff@thatsheaps.com (${mailto}) · LinkedIn: https://www.linkedin.com/in/jgdeutsch`,
    email_jeff_link: mailto,
    linkedin: 'https://www.linkedin.com/in/jgdeutsch',
  };
}

// Which kind of block a failure message is.
export function blockKind(msg) {
  const m = String(msg);
  if (/needs Outreach switched on/i.test(m)) return 'addon';
  if (/not approved/i.test(m)) return 'rejected';
  if (/waiting for Jeff|approve your access/i.test(m)) return 'access';
  if (/search credit|Apify/i.test(m)) return 'credit';
  if (/cold sends|send limit/i.test(m)) return 'sends';
  return 'error';
}

export function withContact(u, result, kind) {
  const t = result?.content?.[0]?.text || '';
  const k = kind || blockKind(t);
  const c = contactJeff(u, k, t);
  const lead = k === 'access' ? 'Jeff approves each person by hand; email him to jump the queue. ' : '';
  const extra = `\n\n${lead}${c.line}`;
  return { ...result, content: [{ type: 'text', text: t + extra }, { type: 'text', text: JSON.stringify({ contact_jeff: c }) }] };
}
