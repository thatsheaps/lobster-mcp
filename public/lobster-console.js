// Lobster live sign-up console: run on https://api.nitrosend.com/adm while logged in as a Nitrosend admin.
// Polls Lobster MCP every 10 s for sign-ups, beeps and notifies on each new one, and gives each person one
// button: approve them in Lobster, tick "Outreach" on their Nitrosend account (other capabilities kept),
// re-read the account to confirm, then mark them whitelisted in Lobster.
(async () => {
  if (location.host !== 'api.nitrosend.com' || !location.pathname.startsWith('/adm')) {
    alert('Open https://api.nitrosend.com/adm (logged in as admin), then click this again.');
    return;
  }
  const API = 'https://lobster-mcp.vercel.app/admin/api';
  const TK = 'lobsterAdminToken', SEEN = 'lobsterSeenIds';
  let token = localStorage.getItem(TK);
  if (!token) {
    token = (prompt('Lobster admin token (asked once, kept in this browser):') || '').trim();
    if (!token) return;
    localStorage.setItem(TK, token);
  }
  if (window.__lobsterTimer) clearInterval(window.__lobsterTimer);
  const old = document.getElementById('lob-c'); if (old) old.remove();

  let audio; try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) {}
  const beep = () => {
    if (!audio) return;
    [0, 0.18].forEach((t) => {
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = 880; o.connect(g); g.connect(audio.destination);
      g.gain.setValueAtTime(0.25, audio.currentTime + t); g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + t + 0.15);
      o.start(audio.currentTime + t); o.stop(audio.currentTime + t + 0.16);
    });
  };
  try { if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission(); } catch (e) {}

  const box = document.createElement('div');
  box.id = 'lob-c';
  box.style.cssText = 'position:fixed;top:16px;right:16px;width:460px;max-height:88vh;overflow:auto;z-index:99999;background:#fff;color:#111;border:2px solid #ff492c;border-radius:10px;padding:14px;font:14px/1.4 -apple-system,sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.25)';
  box.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:center"><b style="font-size:16px">Lobster sign-ups</b><span><span id="lob-st" style="color:#666;font-size:12px;margin-right:10px"></span><span id="lob-x" style="cursor:pointer">✕</span></span></div><div id="lob-list" style="margin-top:8px">Loading…</div><div style="margin-top:10px;font-size:12px;color:#666">Polls every 10 s. <a href="#" id="lob-tok">Change token</a></div>';
  document.body.appendChild(box);
  document.getElementById('lob-x').onclick = () => { clearInterval(window.__lobsterTimer); box.remove(); };
  document.getElementById('lob-tok').onclick = (e) => { e.preventDefault(); localStorage.removeItem(TK); alert('Token cleared. Click the bookmark again.'); };

  const api = async (method, payload) => {
    const r = await fetch(API, { method, headers: { 'X-Lobster-Admin': token, ...(payload ? { 'Content-Type': 'application/json' } : {}) }, body: payload ? JSON.stringify(payload) : undefined });
    if (r.status === 403) throw new Error('Lobster refused the token (Change token below)');
    if (!r.ok) throw new Error('Lobster ' + r.status);
    return r.json();
  };
  const get = async (u) => (await fetch(u, { credentials: 'same-origin', headers: { Accept: 'text/html' } })).text();
  // Reads the account's capabilities form with a real HTML parser. Returns null unless the checkboxes are found,
  // so a page we cannot read never leads to a save that would drop the account's other capabilities.
  const capsOf = (h) => {
    const d = new DOMParser().parseFromString(h, 'text/html');
    const form = d.querySelector('form.account-capabilities-form, form#account-capabilities-form') || d.querySelector('[class*="account-capabilities-form"]')?.closest('form');
    if (!form) return null;
    const boxes = [...form.querySelectorAll('input[type="checkbox"][name="capabilities[]"]')];
    if (!boxes.length) return null;
    const tok = form.querySelector('input[name="authenticity_token"]')?.value;
    return { token: tok, action: form.getAttribute('action'), caps: boxes.filter((b) => b.checked).map((b) => b.value), all: boxes.map((b) => b.value) };
  };
  // Ticks Outreach on one account, keeping every other capability. Returns a status line.
  const switchOn = async (acc) => {
    const c = capsOf(await get('/adm/accounts/' + acc));
    if (!c || !c.token || !c.action) return { ok: false, msg: 'account ' + acc + ': could not read the capabilities form' };
    if (c.caps.includes('outreach')) return { ok: true, msg: 'account ' + acc + ': Outreach was already on' };
    const body = new URLSearchParams();
    body.append('_method', 'put'); body.append('authenticity_token', c.token); body.append('capabilities[]', '');
    [...c.caps, 'outreach'].forEach((v) => body.append('capabilities[]', v));
    await fetch(c.action, { method: 'POST', credentials: 'same-origin', body });
    const after = capsOf(await get('/adm/accounts/' + acc));
    const on = !!(after && after.caps.includes('outreach'));
    const lost = after ? c.caps.filter((x) => !after.caps.includes(x)) : [];
    if (lost.length) return { ok: false, msg: 'account ' + acc + ': WARNING, these capabilities went off: ' + lost.join(', ') + '. Re-tick them on the account page.' };
    return { ok: on, msg: 'account ' + acc + (on ? ': Outreach switched on (confirmed)' : ': save did not stick, check the account page') };
  };
  const accountsFor = async (u) => {
    if (u.ns_account_id) return [String(u.ns_account_id)];
    const users = await (await fetch('/adm/users.json?q[email_eq]=' + encodeURIComponent(u.email), { credentials: 'same-origin' })).json();
    const ids = new Set();
    for (const nu of users) for (const m of (await get('/adm/users/' + nu.id)).matchAll(/\/adm\/accounts\/(\d+)"/g)) ids.add(m[1]);
    return [...ids];
  };

  const status = {}; // id -> latest status text
  const addon = {};  // id -> outreach state from Lobster
  let seen; try { seen = new Set(JSON.parse(localStorage.getItem(SEEN) || '[]')); } catch (e) { seen = new Set(); }
  const el = (tag, css, text) => { const n = document.createElement(tag); if (css) n.style.cssText = css; if (text != null) n.textContent = text; return n; };

  const approveAndSwitch = async (u, btn) => {
    btn.disabled = true; btn.textContent = 'Working…';
    try {
      status[u.id] = 'Approving in Lobster…'; render(last);
      await api('POST', { id: u.id, action: 'approve' });
      const accs = await accountsFor(u);
      if (!accs.length) { status[u.id] = '✅ approved in Lobster. ❌ no Nitrosend account found to switch on.'; return refresh(); }
      const lines = [];
      let allOn = true;
      for (const a of accs) { const r = await switchOn(a); lines.push(r.msg); allOn = allOn && r.ok; }
      if (allOn) await api('POST', { id: u.id, action: 'whitelisted' });
      status[u.id] = (allOn ? '✅ approved + Outreach on. ' : '⚠️ approved, Outreach not confirmed. ') + lines.join('; ');
      delete addon[u.id];
    } catch (e) { status[u.id] = '❌ ' + e.message; }
    refresh();
  };

  let last = [];
  const render = (users) => {
    const list = document.getElementById('lob-list'); if (!list) return;
    list.textContent = '';
    const todo = users.filter((u) => u.status === 'pending' || !u.outreach_whitelisted);
    const done = users.filter((u) => u.status === 'approved' && u.outreach_whitelisted);
    if (!users.length) list.textContent = 'No sign-ups yet.';
    for (const u of [...todo, ...done]) {
      const row = el('div', 'padding:8px 0;border-top:1px solid #eee');
      const top = el('div', 'display:flex;justify-content:space-between;gap:8px;align-items:flex-start');
      const who = el('div', '');
      who.appendChild(el('b', '', u.name || '(no name)'));
      who.appendChild(el('div', 'font-size:12px;color:#444', u.email + (u.company ? ' · ' + u.company : '')));
      who.appendChild(el('div', 'font-size:12px;color:#888', 'NS account ' + (u.ns_account_id || '-') + ' · ' + new Date(u.created_at).toLocaleTimeString()));
      top.appendChild(who);
      const ready = u.status === 'approved' && u.outreach_whitelisted;
      if (ready) top.appendChild(el('span', 'color:#15803d;font-weight:600;white-space:nowrap', '✓ Approved + Outreach on'));
      else {
        const b = el('button', 'padding:7px 10px;background:#ff492c;color:#fff;border:0;border-radius:6px;cursor:pointer;white-space:nowrap;font:600 13px -apple-system,sans-serif', u.status === 'approved' ? 'Switch on Outreach' : 'Approve + switch on Outreach');
        b.onclick = () => approveAndSwitch(u, b);
        top.appendChild(b);
      }
      row.appendChild(top);
      if (status[u.id]) row.appendChild(el('div', 'font-size:12px;margin-top:4px', status[u.id]));
      if (addon[u.id]) row.appendChild(el('div', 'font-size:12px;color:#666;margin-top:2px', 'Nitrosend Outreach state: ' + addon[u.id]));
      list.appendChild(row);
    }
  };

  const loadAddon = async (u) => {
    if (addon[u.id] !== undefined) return;
    addon[u.id] = '…';
    try { const s = await api('POST', { id: u.id, action: 'outreach_status' }); addon[u.id] = (s.state || 'unknown') + (s.sending_enabled ? ', sending on' : '') + (s.mailboxes ? ', ' + s.mailboxes + ' mailbox(es)' : ', no mailbox'); }
    catch (e) { addon[u.id] = 'unreadable'; }
    render(last);
  };

  const refresh = async () => {
    try {
      const d = await api('GET');
      last = d.users;
      const fresh = last.filter((u) => u.status === 'pending' && !seen.has(u.id));
      if (fresh.length) {
        beep();
        for (const u of fresh) {
          seen.add(u.id);
          try { if ('Notification' in window && Notification.permission === 'granted') new Notification('Lobster sign-up', { body: (u.name || '') + ' <' + u.email + '>' }); } catch (e) {}
        }
        try { localStorage.setItem(SEEN, JSON.stringify([...seen])); } catch (e) {}
      }
      render(last);
      last.forEach(loadAddon);
      const st = document.getElementById('lob-st'); if (st) st.textContent = 'updated ' + new Date().toLocaleTimeString();
    } catch (e) {
      const st = document.getElementById('lob-st'); if (st) st.textContent = '⚠️ ' + e.message;
    }
  };
  await refresh();
  window.__lobsterTimer = setInterval(refresh, 10000);
})();
