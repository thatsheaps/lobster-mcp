// MCP Apps view (io.modelcontextprotocol/ui, spec 2026-01-26): renders each onboarding step as a card
// with buttons. A click sends the choice into the chat as the user's message (ui/message), so the
// conversation stays the source of truth and clients without UI still work from the text.
import crypto from 'node:crypto';
// URI carries a hash of the page, so clients that cache the card pick up every new version.
export let UI_URI;
export const UI_MIME = 'text/html;profile=mcp-app';

export const UI_HTML = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
:root{--fg:#1a1a1a;--mut:#6b6b6b;--bd:#e2e2e2;--bg:#fff;--chip:#f4f4f2;--acc:#d9480f}
@media (prefers-color-scheme:dark){:root{--fg:#f2f2f2;--mut:#a0a0a0;--bd:#3a3a3a;--bg:#1f1f1f;--chip:#2a2a2a;--acc:#ff8a4c}}
*{box-sizing:border-box}body{margin:0;font:15px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:var(--fg);background:transparent}
.card{border:1px solid var(--bd);border-radius:12px;padding:14px;background:var(--bg)}
.say{margin:0 0 10px}.say b{font-weight:600}.conf{color:var(--mut);font-size:12px;margin-top:8px}
.row{display:flex;flex-wrap:wrap;gap:8px}
button{font:inherit;border:1px solid var(--bd);background:var(--chip);color:var(--fg);border-radius:999px;padding:7px 14px;cursor:pointer}
button:hover{border-color:var(--acc)}button.primary{background:var(--acc);border-color:var(--acc);color:#fff}
button.off{opacity:.45;text-decoration:line-through}
form{display:flex;gap:8px;margin-top:8px}input{flex:1;font:inherit;padding:7px 10px;border:1px solid var(--bd);border-radius:8px;background:var(--bg);color:var(--fg)}
.co{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 10px;border:1px solid var(--bd);border-radius:8px;margin-bottom:6px;cursor:pointer}
.co.off{opacity:.45}.co.off .n{text-decoration:line-through}.pct{color:var(--mut);font-size:13px;white-space:nowrap}
.hint a,.say a,.co a,.rows a{color:var(--acc);text-decoration:none}.co a:hover,.rows a:hover{text-decoration:underline}
.bar{display:inline-block;width:60px;height:6px;border-radius:3px;background:var(--bd);vertical-align:middle;overflow:hidden}.bar i{display:block;height:100%;background:var(--acc)}
.next{color:var(--mut);font-size:13px;margin-top:10px;border-top:1px solid var(--bd);padding-top:8px}
.sent{color:var(--mut);font-size:13px;margin-top:8px}
.ab{display:block;color:var(--mut);font-size:13px;font-weight:400}.chatnote{margin:8px 0 0;padding:8px 10px;border:1px dashed var(--bd);border-radius:8px;font-size:14px}.hint{color:var(--mut);font-size:12px;margin:0 0 6px}.chips{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 10px}.chip{border:1px solid var(--bd);border-radius:999px;padding:4px 10px;font-size:14px;cursor:pointer}.chip.off{opacity:.45;text-decoration:line-through}.opt:hover,.opt.picked{border-color:var(--acc)}.why{background:var(--chip);border-radius:8px;padding:8px 10px;margin:0 0 10px;font-size:14px}.why a{color:var(--acc);text-decoration:none}
.rows{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;padding:8px 10px;border:1px solid var(--bd);border-radius:8px;margin-bottom:10px}.rows .k{color:var(--mut);font-size:13px}
button.sec{background:var(--chip);border-color:var(--bd);color:var(--fg)}input.need::placeholder{color:var(--acc)}
.ticks{list-style:none;margin:0 0 10px;padding:0}.ticks li{display:flex;gap:8px;align-items:flex-start;padding:3px 0;font-size:14px;color:var(--mut)}.ticks li.done{color:var(--fg)}.ticks li.now{color:var(--fg);font-weight:600}.ticks .m{flex:0 0 16px;text-align:center}.ticks li.done .m{color:var(--acc)}.spin{display:inline-block;width:10px;height:10px;border:2px solid var(--bd);border-top-color:var(--acc);border-radius:50%;animation:sp 0.9s linear infinite;margin-top:3px}@keyframes sp{to{transform:rotate(360deg)}}.tip{font-size:13px;color:var(--mut);margin:0 0 8px}button.busy{opacity:.7;cursor:progress}button.busy::after{content:'';display:inline-block;width:9px;height:9px;margin-left:7px;border:2px solid currentColor;border-top-color:transparent;border-radius:50%;animation:sp .8s linear infinite;vertical-align:-1px}.sent.warn{color:var(--acc)}
.mail{border:1px solid var(--bd);border-radius:8px;margin:0 0 10px;font-size:14px}.mail .h{padding:6px 10px;border-bottom:1px solid var(--bd);color:var(--mut)}.mail .h b{color:var(--fg);font-weight:600}.mail .b{padding:8px 10px;white-space:pre-wrap;max-height:260px;overflow:auto}
.pick{margin:0 0 10px;font-size:14px}.pick .chip.on{border-color:var(--acc);color:var(--acc);font-weight:600}
table.t{border-collapse:collapse;width:100%;margin:0 0 10px;font-size:14px}table.t th,table.t td{text-align:left;padding:5px 8px;border-bottom:1px solid var(--bd)}table.t th{color:var(--mut);font-weight:400;font-size:13px}
.pk{display:flex;justify-content:space-between;align-items:center;padding:8px 10px;border:1px solid var(--bd);border-radius:8px;margin-bottom:6px;cursor:pointer}.pk:hover{border-color:var(--acc)}.pk b{color:var(--acc)}
.co .drop{flex:0 0 auto;padding:4px 10px;font-size:13px}.co.off .drop{opacity:1}
.rp{border:1px solid var(--bd);border-radius:8px;padding:8px 10px;margin-bottom:6px;font-size:14px}.rp .row{margin-top:6px}
</style></head><body><div class="card" id="c"><p class="say">Loading…</p></div>
<script>
let id=0;const pending={};
function rpc(method,params,ms){return new Promise((res,rej)=>{const i=++id;pending[i]={res,rej};parent.postMessage({jsonrpc:'2.0',id:i,method,params},'*');setTimeout(()=>{if(pending[i]){delete pending[i];rej(new Error('timeout'))}},ms||8000)})}
function note(method,params){parent.postMessage({jsonrpc:'2.0',method,params},'*')}
function size(){const c=document.getElementById('c');note('ui/notifications/size-changed',{width:document.body.scrollWidth,height:Math.ceil(c.getBoundingClientRect().height)+2})}
window.addEventListener('message',(e)=>{const m=e.data;if(!m||m.jsonrpc!=='2.0')return;
 if(m.id!=null&&pending[m.id]&&(m.result!==undefined||m.error)){const p=pending[m.id];delete pending[m.id];m.error?p.rej(m.error):p.res(m.result);return}
 if(m.method==='ui/notifications/tool-result')render(m.params||{});
 if(m.method==='ui/resource-teardown'&&m.id!=null)parent.postMessage({jsonrpc:'2.0',id:m.id,result:{}},'*');});
const esc=(s)=>String(s??'').replace(/[&<>"]/g,(c)=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const md=(s)=>esc(s).replace(/\\[([^\\]]+)\\]\\((https?:[^)\\s]+)\\)/g,'<a href="#" data-href="$2">$1</a>').replace(/\\*\\*([^*]+)\\*\\*/g,'<b>$1</b>').replace(/_\\(([^)]*)\\)_/g,'').replace(/\\n/g,'<br>');
let done=false;
// claude.ai stops answering after several app-sent messages in a row (Jeff, 15 Dec), so this card sends at most
// one; after that, or if the host refuses it, the card asks the user to type in the chat (a human message).
let appMsgs=0;
function typeNext(s,text){s.textContent="That didn't go through. Type next in the chat.";s.className='sent warn';size()}
async function send(text){if(done)return;done=true;
 document.querySelectorAll('button,input').forEach((b)=>b.disabled=true);
 const c=document.getElementById('c');const s=document.createElement('div');s.className='sent';s.textContent='Sent: '+text;c.appendChild(s);size();
 if(appMsgs>=1){typeNext(s,text);return}appMsgs++;
 try{await rpc('ui/message',{role:'user',content:[{type:'text',text}]})}catch(e){try{await rpc('ui/message',{role:'user',content:{type:'text',text}})}catch(e2){typeNext(s,text)}}}
// Answers with a known field go straight to the server (tools/call) and the card redraws in place, so no
// chat message is posted and Claude has nothing to narrate (Jeff, 15 Dec). Falls back to a chat message.
async function act(args,text){if(done)return;done=true;
 document.querySelectorAll('button,input').forEach((b)=>b.disabled=true);
 const c=document.getElementById('c');const s=document.createElement('div');s.className='sent';s.textContent=text+'…';c.appendChild(s);size();
 let r=null;try{r=await rpc('tools/call',{name:'lobster_answer',arguments:args},90000)}catch(e){}
 if(r&&!r.isError&&r.structuredContent&&r.structuredContent.say){
  try{rpc('ui/update-model-context',{content:[{type:'text',text:'Lobster card: the user tapped "'+text+'" in the card. The card now shows step '+r.structuredContent.step+': "'+String(r.structuredContent.say||'').slice(0,200)+'". This is the current state; do not contradict it or restate it. No reply needed. If the user types next, call lobster_start.'}]}).catch(()=>{})}catch(e){}
  done=false;render(r);return}
 done=false;if(r&&r.isError){done=true;typeNext(s,text);return}send(text)}
let poll=null;
// Verify step: check every 3 s whether the email link was tapped; when it was, carry on in the chat by itself.
function watchEmail(){if(poll)return;let n=0;poll=setInterval(async()=>{if(done||++n>200){clearInterval(poll);return}
 try{const r=await rpc('tools/call',{name:'lobster_email_status',arguments:{}});const v=(r&&(r.structuredContent||{}).verified)||/"verified":true/.test(JSON.stringify(r||{}));
  if(v){clearInterval(poll);const c=document.getElementById('c');const ok=document.createElement('div');ok.className='next';ok.textContent='Email confirmed. Carrying on...';c.appendChild(ok);act({confirmed_link:true},'I confirmed my email')}}catch(e){clearInterval(poll)}},3000)}
// Wait cards (round 19): the tool call returned at once; this card shows what Lobster is doing, ticks parts off
// as the status poll reports them, then either redraws with the results or (when the user's AI must take over)
// posts one chat message. A card older than 3 minutes (a reloaded chat) never polls or posts.
let wgen=0;
function stuck(){const c=document.getElementById('c');if(!c||document.getElementById('stuck'))return;const x=document.createElement('div');x.className='sent';x.id='stuck';x.textContent="Type 'next' in the chat to keep going.";c.appendChild(x);size()}
function tickHtml(w,doneKeys){let cur=false;return '<ul class="ticks" id="ticks">'+w.ticks.map((t)=>{const ok=t.done||doneKeys.has(t.k);let cls='',m='&middot;';if(ok){cls='done';m='&#10003;'}else if(!cur){cur=true;cls='now';m='<span class="spin"></span>'}return '<li class="'+cls+'"><span class="m">'+m+'</span><span>'+esc(t.label)+'</span></li>'}).join('')+'</ul>'}
function watchWait(d){const g=++wgen;const w=d.wait;if(d.wait.kick&&!d.wait.kicked){d.wait.kicked=true;const g0=g;rpc('tools/call',{name:'lobster_answer',arguments:{}},30000).then((r)=>{if(g0!==wgen)return;if(r&&r.structuredContent&&r.structuredContent.say&&!(r.structuredContent.wait&&r.structuredContent.wait.kick))render(r);else{const c=document.getElementById('c');const x=document.createElement('div');x.className='sent warn';x.textContent="That didn't go through. Type next in the chat.";c.appendChild(x);size()}}).catch(()=>{if(g0!==wgen)return;const c=document.getElementById('c');const x=document.createElement('div');x.className='sent warn';x.textContent="That didn't go through. Type next in the chat.";c.appendChild(x);size()});}
const t0=w.started_at||Date.now();const keys=new Set();let n=0,fails=0;
 if(Date.now()-t0>180000)return;
 const clock=setInterval(()=>{const el=document.getElementById('el');if(g!==wgen||!el){clearInterval(clock);return}const sec=Math.max(0,Math.round((Date.now()-t0)/1000));el.textContent=sec+' seconds so far'+(sec>w.eta+20?'. Slower than usual; Lobster keeps trying.':'.')},1000);
 const redrawTicks=()=>{const el=document.getElementById('ticks');if(el){el.outerHTML=tickHtml(w,keys);size()}};
 const finish=async()=>{clearInterval(clock);if(g!==wgen)return;
  if(w.wake){keys.add('s0');redrawTicks();
   try{await rpc('ui/message',{role:'user',content:[{type:'text',text:w.wake}]});const c=document.getElementById('c');const x=document.createElement('div');x.className='sent';x.textContent='Sent: '+w.wake;c.appendChild(x);size();return}catch(e){}
   const r=await rpc('tools/call',{name:'lobster_answer',arguments:{}},30000).catch(()=>null);if(g!==wgen)return;if(r&&r.structuredContent)render(r);stuck();return}
  const r=await rpc('tools/call',{name:'lobster_answer',arguments:{}},30000).catch(()=>null);if(g!==wgen)return;if(r&&r.structuredContent&&r.structuredContent.say)render(r);else stuck()};
 const loop=async()=>{if(g!==wgen||done){clearInterval(clock);return}
  if(++n>90){clearInterval(clock);stuck();return}
  let st=null;if(fails<3){try{const r=await rpc('tools/call',{name:'lobster_email_status',arguments:{}},10000);st=r&&r.structuredContent;if(!st||!Array.isArray(st.done))throw 0}catch(e){fails++;st=null}}
  if(g!==wgen)return;
  if(st){st.done.forEach((k)=>keys.add(k));redrawTicks();
   if(w.wake&&st.handed){clearInterval(clock);return}
   if(w.wake&&st.step!==d.step){clearInterval(clock);return}
   const ready=w.ready.every((k)=>keys.has(k))||st.step!==d.step||Date.now()-t0>80000;
   if(ready){finish();return}}
  else if(fails>=3){// no status tool (old cached tool list): ask the server for the step itself
   const r=await rpc('tools/call',{name:'lobster_answer',arguments:{}},30000).catch(()=>null);if(g!==wgen)return;
   if(!r||!r.structuredContent){if(++fails>5){clearInterval(clock);stuck();return}}
   if(r&&r.structuredContent&&!r.structuredContent.wait){if(w.wake){finish();return}render(r);return}
   if(r&&r.structuredContent&&r.structuredContent.wait){(r.structuredContent.wait.ticks||[]).forEach((t)=>{if(t.done)keys.add(t.k)});redrawTicks()}}
  setTimeout(loop,2500)};
 setTimeout(loop,2000)}
document.addEventListener('click',(e)=>{const b=e.target.closest&&e.target.closest('button');if(b&&!b.disabled&&!b.classList.contains('drop')&&!/^(Hide|Why|What|Which)/.test(b.textContent))b.classList.add('busy')},true);
function render(r){const d=r.structuredContent||{};wgen++;const c=document.getElementById('c');if(d.step==='verify')setTimeout(watchEmail,1500);
 if(!d.say){c.innerHTML='<p class="say">'+md((r.content||[]).map((x)=>x.text||'').join(' ').slice(0,300))+'</p>';size();return}
 const wx=d.explain||d.why;let h=(d.steps?'<div class="hint">'+d.steps.map((x,i)=>(i+1===d.step_n?'<b>'+esc(x)+'</b>':esc(x))).join(' &rsaquo; ')+'</div>':'')+(wx?'<div class="why" id="why"'+(d.explain?'':' hidden')+'>'+md(wx)+'</div>':'')+'<p class="say">'+md(d.say)+'</p>';const nx=d.next?'<div class="next">'+esc(d.next)+'</div>':'';
 if(d.wait){const w=d.wait;h+=tickHtml(w,new Set())+'<div class="conf" id="el" style="margin:0 0 10px"></div>'+(w.teach?'<div class="why">'+md(w.teach)+'</div>':'')+(w.tip?'<p class="tip">'+md(w.tip)+'</p>':'')}
 if(d.chips&&d.chips.items&&d.chips.items.length)h+=(d.chips.hint?'<div class="hint">'+esc(d.chips.hint)+'</div>':'')+'<div class="chips">'+d.chips.items.map((x,i)=>'<span class="chip" data-c="'+i+'">'+esc(x)+'</span>').join('')+'</div>';
 if(d.options&&d.options.length)h+='<div id="opts">'+d.options.map((o,i)=>'<div class="co opt" data-o="'+i+'"><span class="n"><b>'+esc(o.segment)+'</b>'+(o.line?'<span class="ab" style="color:var(--fg)">'+esc(o.line)+'</span>':'')+(o.why?'<span class="ab">'+esc(o.why)+'</span>':'')+(o.li?'<span class="ab"><a href="#" data-href="'+esc(o.li)+'">See these people on LinkedIn</a></span>':'')+'</span></div>').join('')+'</div>';
 if(d.not_for&&d.not_for.length)h+='<div class="hint">Not for:<ul style="margin:2px 0 8px 18px;padding:0">'+d.not_for.map((x)=>'<li>'+esc(x)+'</li>').join('')+'</ul></div>';
 if(d.rows&&d.rows.length)h+='<div class="rows">'+d.rows.map((r)=>'<span class="k">'+esc(r[0])+'</span><span>'+esc(r[1])+'</span>').join('')+'</div>';
 if(d.sender)h+='<div class="hint">Sends from: <b>'+esc(d.sender)+'</b></div>';
 if(d.topic)h+='<div class="hint">Topic in every email: <b>'+esc(d.topic)+'</b></div>';
 if(d.email){const m=d.email;h+=(d.email_label?'<div class="hint">'+esc(d.email_label)+'</div>':'')+'<div class="mail"><div class="h">To: <b>'+esc(m.to)+'</b><br>Subject: <b>'+esc(m.subject)+'</b></div><div class="b">'+esc(m.text)+'</div></div>'}
 if(d.table&&d.table.length)h+='<table class="t"><tr>'+d.table[0].map((x)=>'<th>'+esc(x)+'</th>').join('')+'</tr>'+d.table.slice(1).map((r)=>'<tr>'+r.map((x,i)=>i?'<td>'+esc(x)+'</td>':'<th>'+esc(x)+'</th>').join('')+'</tr>').join('')+'</table>';
 if(d.replies&&d.replies.length)h+='<div class="hint">Was this a yes?</div>'+d.replies.map((x,i)=>'<div class="rp"><b>'+(x.gmail_url?'<a href="#" data-href="'+esc(x.gmail_url)+'">'+esc(x.name)+'</a>':esc(x.name))+'</b><div class="ab">'+esc(x.snippet)+'</div><div class="row"><button data-ry="'+i+'">Yes</button><button data-rn="'+i+'">No</button></div></div>').join('');
 if(d.people&&d.people.length)h+=(d.hint?'<div class="hint">'+esc(d.hint)+'</div>':'')+'<div id="ppl">'+d.people.map((x,i)=>'<div class="co" data-p="'+i+'"><span class="n"><b>'+esc(x.name)+'</b><span class="ab" style="color:var(--fg)">'+esc(x.line)+'</span><span class="ab">'+(x.linkedin?'<a href="#" data-href="'+esc(x.linkedin)+'">LinkedIn</a>':'')+(x.url?(x.linkedin?' · ':'')+'<a href="#" data-href="'+esc(x.url)+'">Website</a>':'')+'</span>'+(x.facts?'<span class="ab">'+esc(x.facts)+'</span>':'')+(x.use?'<span class="ab">'+esc(x.use)+'</span>':'')+'</span><button class="sec drop" data-d="'+i+'">Drop</button></div>').join('')+'</div>';
 if(d.packs&&d.packs.length)h+=d.packs.map((x,i)=>'<div class="pk" data-k="'+i+'"><span><b>'+esc(x.label)+'</b> <span class="ab" style="display:inline">'+esc(x.each)+'</span></span><b>'+esc(x.price)+'</b></div>').join('');
 if(d.sent&&d.sent.length)h+='<div class="rows" style="display:block">'+d.sent.map((x)=>'<div style="display:flex;justify-content:space-between;gap:8px;padding:2px 0"><span>'+esc(x.name)+(x.live===false?' <span class="pct">(test copy)</span>':'')+'</span>'+(x.url?'<a href="#" data-href="'+esc(x.url)+'">Open in Gmail</a>':'')+'</div>').join('')+'</div>';
 if(d.hint&&!d.companies&&!d.people)h+='<div class="hint">'+esc(d.hint)+'</div>';
 if(d.settings&&d.settings.length)h+='<div class="hint">Change: '+d.settings.map((x,i)=>'<a href="#" data-s="'+i+'">'+esc(x.label)+'</a>').join(' · ')+'</div>';
 if(d.pick)h+='<div class="pick">'+esc(d.pick.label)+'<div class="chips" style="margin:6px 0 0">'+d.pick.options.map((x)=>'<span class="chip'+(x==d.pick.value?' on':'')+'" data-v="'+esc(x)+'">'+esc(x)+'</span>').join('')+'</div>'+(d.pick.hint?'<div class="hint" style="margin:4px 0 0">'+esc(d.pick.hint)+'</div>':'')+'</div>';
 if(d.person){const p=d.person;const a=(u,t)=>u?'<a href="#" data-href="'+esc(u)+'">'+t+'</a>':t;
  h+='<div class="rows" style="display:block"><b>'+a(p.linkedin,esc(p.name))+'</b><div>'+esc(p.title||'')+(p.company?' at '+a(p.company_linkedin||p.company_search,esc(p.company)):'')+'</div><div class="pct">'+[p.location,p.why&&p.why[1]].filter(Boolean).map(esc).join(' · ')+'</div></div>'}
 if(d.links&&d.links.length)h+='<div class="hint">'+d.links.map((l)=>'<a href="#" data-href="'+esc(l.url)+'">'+esc(l.label)+'</a>').join(' · ')+'</div>';
 if(d.note)h+='<div class="conf" style="margin:0 0 8px">'+esc(d.note)+'</div>';
 if(d.companies&&d.companies.length){h+=(d.hint?'<div class="hint">'+esc(d.hint)+'</div>':'')+'<div id="cos">'+d.companies.map((x,i)=>'<div class="co" data-i="'+i+'"><span class="n"><b>'+(x.url?'<a href="#" data-href="'+esc(x.url)+'">'+esc(x.name)+'</a>':esc(x.name))+'</b>'+(x.about?'<span class="ab">'+esc(x.about)+'</span>':'')+'</span><span class="pct">'+x.pct+'%</span></div>').join('')+'</div>'}
 const nP=d.people?d.people.length:0;if(d.buttons&&d.buttons.length)h+='<div class="row">'+d.buttons.map((b,i)=>'<button data-b="'+i+'" class="'+(b.primary?'primary':'')+'">'+esc(String(b.label).replace('{n}',nP))+'</button>').join('')+'</div>';
 if(d.chat)h+='<div class="chatnote">'+esc(d.chat)+'</div>';
 if(d.input)h+='<form id="f"><input id="t" placeholder="'+esc(d.input.placeholder||'')+'" autocomplete="off"><button class="'+(d.input.secondary?'sec':'primary')+'" type="submit">'+esc(d.input.button||'Send')+'</button></form>';
 if(d.confidence!=null)h+='<div class="conf">Buyer confidence <span class="bar"><i style="width:'+d.confidence+'%"></i></span> '+d.confidence+'%</div>';
 c.innerHTML=h+nx;
 const off=new Set();const coff=new Set();
 document.querySelectorAll('[data-o]').forEach((el)=>el.onclick=()=>{const o=d.options[+el.dataset.o];el.classList.add('picked');if(o.args)act(o.args,o.send||o.segment);else send(o.send||o.segment)});
 document.querySelectorAll('[data-c]').forEach((el)=>el.onclick=()=>{const i=+el.dataset.c;coff.has(i)?coff.delete(i):coff.add(i);el.classList.toggle('off')});
 document.querySelectorAll('#cos .co').forEach((el)=>el.onclick=()=>{const i=+el.dataset.i;off.has(i)?off.delete(i):off.add(i);el.classList.toggle('off')});
 let pv=d.pick?d.pick.value:null;const poff=new Set();
 document.querySelectorAll('[data-v]').forEach((el)=>el.onclick=()=>{pv=isNaN(+el.dataset.v)?el.dataset.v:+el.dataset.v;document.querySelectorAll('[data-v]').forEach((x)=>x.classList.toggle('on',x===el))});
 document.querySelectorAll('[data-s]').forEach((el)=>el.onclick=(e)=>{e.preventDefault();const x=d.settings[+el.dataset.s];act(x.args,x.label)});
 document.querySelectorAll('[data-d]').forEach((el)=>el.onclick=(e)=>{e.preventDefault();e.stopPropagation();const i=+el.dataset.d;const row=el.closest('.co');poff.has(i)?poff.delete(i):poff.add(i);row.classList.toggle('off',poff.has(i));el.textContent=poff.has(i)?'Undo':'Drop';const k=d.people.length-poff.size;document.querySelectorAll('[data-b]').forEach((x)=>{const b=d.buttons[+x.dataset.b];if(b.kind==='people'){x.textContent=String(b.label).replace(/[0-9]+/,k).replace('{n}',k);x.disabled=!k}})});
 document.querySelectorAll('[data-k]').forEach((el)=>el.onclick=()=>{const u=d.packs[+el.dataset.k].url;rpc('ui/open-link',{url:u}).catch(()=>window.open(u,'_blank'))});
 document.querySelectorAll('[data-ry],[data-rn]').forEach((el)=>el.onclick=()=>{const yes=el.dataset.ry!=null;const x=d.replies[+(el.dataset.ry??el.dataset.rn)];act({reply_id:x.id,positive:yes},(yes?'Yes: ':'Not a yes: ')+x.name)});
 document.querySelectorAll('[data-b]').forEach((el)=>el.onclick=()=>{const b=d.buttons[+el.dataset.b];
  if(b.url){rpc('ui/open-link',{url:b.url}).catch(()=>window.open(b.url,'_blank'));return}
  if(b.kind==='targets'){const drop=[...poff].sort((x,y)=>x-y);const add=((document.getElementById('t')||{}).value||'').trim();act({...(b.args||{}),targets_drop:drop,...(add?{targets_add:add}:{})},(b.label)+(drop.length?' ('+drop.length+' dropped)':''));return}
  if(b.kind==='people'){const fit=d.people.filter((x,i)=>!poff.has(i)).map((x)=>x.id);const not=d.people.filter((x,i)=>poff.has(i)).map((x)=>x.id);act({...(b.args||{}),...(d.pick&&pv!=null?{[d.pick.field]:pv}:{}),fit_ids:fit,not_fit_ids:not,confirm_send:true},'Sending to '+fit.length+(poff.size?' ('+poff.size+' dropped)':''));return}
  if(b.args&&d.pick&&pv!=null&&b.primary){act({...b.args,[d.pick.field]:pv},(b.send||b.label)+' ('+pv+')');return}
  if(b.kind==='companies'){act(coArgs(true),coEdits(true));return}
  if(b.args){let a=b.args,t=b.send||b.label;if(d.chips&&coff.size){const k=d.chips.items.filter((x,i)=>!coff.has(i));if(k.length){a={...a,[d.chips.field]:k.join(', ')};t+=' (only '+k.join(', ')+')'}}act(a,t);return}
  // Explain this is a card-only toggle (Jeff, 15 Dec): no chat message, so Claude has nothing to narrate.
  if(b.kind==='explain'){const w=document.getElementById('why');if(w){w.hidden=!w.hidden;el.textContent=w.hidden?b.label:'Hide';size();return}}
  if(b.kind==='focus'){const t=document.getElementById('t');if(t){t.focus();return}}
  send(b.send||b.label)});
 const f=document.getElementById('f');if(f)f.onsubmit=(e)=>{e.preventDefault();const v=document.getElementById('t').value.trim();if(!v)return;
  if(d.input&&d.input.kind==='add'){act(coArgs(false),coEdits(false));return}
  if(d.input&&d.input.field){act({...(d.input.fixed||{}),[d.input.field]:v},(d.input.prefix||'')+v);return}
  send((d.input&&d.input.prefix||'')+v)};
 if(f&&d.input&&d.input.required)f.onsubmit=(e)=>{e.preventDefault();const t=document.getElementById('t');const v=t.value.trim();if(!v){t.value='';t.placeholder=d.input.required;t.classList.add('need');t.focus();return}if(d.input.field){act({...(d.input.fixed||{}),[d.input.field]:v},d.input.prefix+v);return}send(d.input.prefix+v)};
 function coArgs(confirm){const rm=d.companies?d.companies.filter((x,i)=>off.has(i)).map((x)=>x.name):[];const add=((document.getElementById('t')||{}).value||'').trim();
  return {remove_companies:rm,add_companies:add?[add]:[],confirm_companies:!!confirm}}
 function coEdits(confirm){const rm=(d.companies||[]).filter((x,i)=>off.has(i)).map((x)=>x.name);const add=((document.getElementById('t')||{}).value||'').trim();
  return (rm.length?'Remove '+rm.join(', ')+'. ':'')+(add?'Add '+add+'. ':'')+(confirm?'Looks right.':'Show me the list again.')}
 document.querySelectorAll('[data-href]').forEach((el)=>el.onclick=(e)=>{e.preventDefault();e.stopPropagation();const u=el.dataset.href;rpc('ui/open-link',{url:u}).catch(()=>window.open(u,'_blank'))});
 if(d.wait&&d.wait.ticks)watchWait(d);
 size();}
(async()=>{try{await rpc('ui/initialize',{protocolVersion:'2026-01-26',appInfo:{name:'lobster-mcp',version:'1'},clientInfo:{name:'lobster-mcp',version:'1'},appCapabilities:{}})}catch(e){try{await rpc('initialize',{protocolVersion:'2026-01-26',capabilities:{},clientInfo:{name:'lobster-mcp',version:'1'}})}catch(e2){}}
 note('ui/notifications/initialized',{});size()})();
new ResizeObserver(size).observe(document.body);
</script></body></html>`;
UI_URI = `ui://lobster/step-${crypto.createHash('sha256').update(UI_HTML).digest('hex').slice(0, 10)}.html`;
