/* ---------- Sales L10: Leads tab (2026-12-03) ----------
   Every inbound lead, one row per person + submission, since Jan 1 2026. Replaces reading the MSP Lead Tracker Google Sheet
   (both run side by side for now; the sync also adds rows the sheet missed).
   Data: Supabase edge fn inbound-leads GET /state (jf-sso token, admin or "reporting" access) = table inbound_leads,
   filled hourly by n8n "Inbound Leads Sync" sDrhaZFPDUpyE1r4: GHL inbound contacts (every form lands there first)
   + HubSpot inbound_lead_date (Hot Leads) + the Meta lead form bridge sheet, matched to HubSpot contacts and their first deal.
   Loaded only on the Sales L10 (reporting.html), after lb-l10.js and before lb-nav.js (which owns the tab button). Follows the time bar (gP / gPrev). */
(() => {
  const LD_API = "https://ottvswkgqohurzilfafu.supabase.co/functions/v1/inbound-leads";
  const ROUTED_FROM = "2026-08-01";   // HubSpot inbound_lead_date / MSP check only exist from August
  const LD = {rows:null, err:"", lastRun:null, src:"first", by:"src", pick:"", q:"", all:false, sort:"n", part:"with"};
  try{ Object.assign(LD, JSON.parse(localStorage.getItem("l10-leads")||"{}"), {rows:null, err:"", pick:"", q:"", all:false}); }catch(e){}
  const save = () => { try{ localStorage.setItem("l10-leads", JSON.stringify({src:LD.src, by:LD.by, sort:LD.sort, part:LD.part})); }catch(e){} };

  const clean = s => String(s||"").replace(/^Inbound\s*-\s*/i, "").trim();
  const BY = {
    src:   {label:"Traffic source", f:r => clean(LD.src==="last" ? r.channel_last : r.channel_first) || "Unknown"},
    form:  {label:"Form", f:r => r.form || "Unknown"},
    page:  {label:"Form page (ROASForm)", f:r => (r.form_detail||"").split(" · ")[0] || (r.form==="ROASForm" ? "Page not tagged" : "Not a ROASForm lead")},
    msrc:  {label:"Meta audience", f:r => r.meta_source || (r.in_meta ? "Meta" : "Not from a Meta lead form")},
    camp:  {label:"Meta campaign", f:r => r.campaign || "Not from a Meta lead form"},
    ad:    {label:"Meta ad", f:r => r.ad_name || "Not from a Meta lead form"},
    msp:   {label:"MSP check", f:r => r.msp_check || (r.lead_date < ROUTED_FROM ? "Not checked (before Aug)" : "Not checked")},
    bk:    {label:"Booked by", f:r => r.deal_id ? (r.booked_by || "Booked, not credited") : "Not booked"},
  };
  // partial = started a form, stopped before the end: Meta lead form (sheet only, never reached GHL) or ROASForm "stopped early" (in GHL, can still book)
  const metaPartial = r => !!r.meta_only, roasPartial = r => /partial \(stopped early\)/.test(r.form_detail||"");
  const isPartial = r => metaPartial(r) || roasPartial(r);
  const PART = {with:"With partials", without:"Without partials", only:"Only partials"};
  const keepPart = r => LD.part==="without" ? !isPartial(r) : LD.part==="only" ? isPartial(r) : true;
  const isMsp = r => r.msp_check==="Confirmed MSP";
  const missed = r => !r.routed && !r.meta_only && r.lead_date >= ROUTED_FROM;
  const won = r => !!r.deal_won;
  const money = v => "$"+Math.round(v||0).toLocaleString();

  async function loadLeads(){
    try{
      let j;
      if(window.JF_DEMO){ j = await (await fetch("demo-leads.json")).json(); }
      else{
        const res = await fetch(LD_API+"/state?since="+DATA_FROM, {headers:{Authorization:"Bearer "+token()}, cache:"no-store"});
        j = await res.json().catch(()=>({}));
        if(!res.ok || j.ok===false) throw new Error(j.error || ("HTTP "+res.status));
      }
      const c = j.cols;
      LD.rows = (j.rows||[]).map(a => Object.fromEntries(c.map((k, i) => [k, a[i]])));
      LD.lastRun = j.lastRun; LD.err = "";
    }catch(e){ LD.rows = []; LD.err = "Could not load leads: "+e.message; }
    renderLeads();
  }

  document.getElementById("clSec").insertAdjacentHTML("afterend", `
  <section id="ldSec" class="l10-sec ld-sec" data-tab="ld" hidden>
    <div class="sec-head"><h2>Inbound leads</h2><span class="ld-run" id="ldRun"></span></div>
    <div class="cl-panel"><div class="cl-row">
      <label class="cl-f"><span>Group by</span><select id="ldBy">${Object.entries(BY).map(([k, b])=>`<option value="${k}">${b.label}</option>`).join("")}</select></label>
      <div class="cl-f"><span>Traffic source</span><div class="seg" id="ldSrc" role="group" aria-label="Which traffic source">
        <button data-s="first" aria-pressed="true">First touch</button><button data-s="last" aria-pressed="false">Last touch</button></div></div>
      <label class="cl-f"><span>Only</span><select id="ldPick"></select></label>
      <div class="cl-f"><span>Partials (didn't finish the form)</span><div class="seg" id="ldPart" role="group" aria-label="Partial leads">
        ${Object.entries(PART).map(([k, l]) => `<button data-p="${k}" aria-pressed="false">${l}</button>`).join("")}</div></div>
    </div></div>
    <div class="ib-tiles" id="ldTiles"></div>
    <div class="bn-t" id="ldTblT"></div>
    <div id="ldTbl"></div>
    <div class="bn-t ld-gap" id="ldMonT">Since Jan 1, by month</div>
    <div class="ld-chart" id="ldChart"></div><div class="ld-key" id="ldKey"></div>
    <div id="ldMonths"></div>
    <div class="ld-listhead"><div class="bn-t" id="ldListT"></div><input type="search" id="ldQ" placeholder="Search name, email, company" aria-label="Search leads"></div>
    <div id="ldList"></div>
    <details class="how"><summary>How this is counted</summary><div>
      <p><b>One lead</b> = one person filling in a form. The same person again within 14 days is the same lead; later than that is a new lead. Internal (@jumpfactor) entries are left out.</p>
      <p><b>Where the leads come from</b>: every inbound form (ROASForm, VSL funnel, website forms, chat) creates the contact in GHL first, so GHL is the full list. We add the Hot Leads record in HubSpot and the Meta lead form sheet (for the ad, ad set and campaign), and match each lead to its HubSpot contact and deal. The sync runs every hour at :25.</p>
      <p><b>Traffic source</b>: <i>first touch</i> = how they first found us (the UTM first touch, never changes). <i>Last touch</i> = the latest one, which can turn into a BDR call after the lead came in, so first touch is the default.</p>
      <p><b>MSP</b> = MSP check says Confirmed MSP. <b>Revenue qualified</b> = self-claimed revenue $750k or more. Both only exist from August (when the MSP check started).</p>
      <p><b>Booked</b> = a deal was created from 1 day before the lead onwards (their first one after the lead). <b>Won</b> = that deal is Closed Won; MRR = its amount. <b>Had a deal before</b> leads are counted too, marked in the list.</p>
      <p><b>Missed</b> = from August, a lead with no Hot Leads record and no call booked: no BDR was sent it. New ones are DM'd to Vianney within the hour.</p>
      <p><b>Partial</b> = started a form and stopped before the end. Two kinds: the <i>Meta lead form</i> (stopped before the last question: only in the Meta sheet, never reached GHL or HubSpot, can't be booked) and <i>ROASForm stopped early</i> (gave their details, so they are in GHL and can still be booked). The Partials switch counts them in, leaves them out, or shows only them, everywhere on this tab: tiles, table, chart and list.</p>
    </div></details>
  </section>`);
  document.head.insertAdjacentHTML("beforeend", `<style>
    .ld-run{font-size:12px;color:var(--muted)}
    .ld-gap{margin-top:22px}
    .ld-listhead{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:flex-end;justify-content:space-between;margin-top:22px}
    .ld-listhead input{border:1px solid var(--line);background:var(--panel);color:var(--ink);border-radius:8px;padding:7px 10px;font:inherit;font-size:14px;min-width:240px}
    .ld-sec button.ld-n{all:unset;cursor:pointer;text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:3px}
    .ld-sec button.ld-n:hover{text-decoration-color:currentColor}
    .ld-sec button.ld-n:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
    .ld-sec tr.ld-row{cursor:pointer}
    .ld-cards{list-style:none;margin:10px 0 0;padding:0;display:grid;gap:10px}
    .ld-card{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:12px 16px;line-height:1.4}
    .ld-card.is-missed{border-left:4px solid #d64545}
    .ld-card.is-part{border-style:dashed}
    .ld-tag.part{background:color-mix(in srgb,#c98a1a 18%,transparent);color:#9a6510}
    .ld-chart{margin-top:8px}
    .ld-chart svg{display:block;width:100%;height:auto;overflow:visible}
    .ld-chart text{font-size:11px;fill:var(--muted)}
    .ld-chart text.val{fill:var(--ink);font-weight:600}
    .ld-chart line.grid{stroke:var(--line)}
    .ld-chart rect[data-ld]{cursor:pointer}
    .ld-chart rect[data-ld]:hover{opacity:.8}
    .ld-chart rect.pt{fill-opacity:.38}
    .ld-key{display:flex;flex-wrap:wrap;gap:4px 14px;font-size:12px;color:var(--muted);margin:6px 0 10px}
    .ld-key i{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:5px;vertical-align:-1px}
    .ld-key i.pt{opacity:.38;outline:1px dashed var(--muted)}
    .ld-top{display:flex;flex-wrap:wrap;justify-content:space-between;gap:4px 16px;align-items:baseline}
    .ld-who b{font-size:16px;font-weight:600;margin-right:10px}
    .ld-who span{color:var(--muted);font-size:13px;word-break:break-word}
    .ld-when{color:var(--muted);font-size:13px;white-space:nowrap}
    .ld-tags{margin-top:4px}
    .ld-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:8px 20px;margin:10px 0 0}
    .ld-f dt{font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);margin:0 0 2px}
    .ld-f dd{margin:0;font-size:14px;word-break:break-word}
    .ld-f dd span{display:block;color:var(--muted);font-size:12.5px}
    .ld-links{margin-top:10px;display:flex;flex-wrap:wrap;gap:6px 14px;font-size:13px}
    .ld-tag{display:inline-block;font-size:12px;padding:2px 8px;border-radius:999px;background:var(--chip);color:var(--muted);margin:2px 6px 0 0}
    .ld-tag.bad{background:color-mix(in srgb,#d64545 16%,transparent);color:#b33}
    .ld-tag.won{background:color-mix(in srgb,#2e9e5b 18%,transparent);color:#1f7a44}
    dialog.ld-wide{width:min(980px,calc(100vw - 24px))}
    .ld-in-dlg .ld-cards{margin:0}
    .ld-in-dlg .ld-card{background:transparent}
    .ld-more{margin-top:8px}
    .ld-sw{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:5px}
    @media (max-width:640px){.ld-listhead input{min-width:0;width:100%}}
  </style>`);

  // the tab button itself lives in lb-nav.js TABS (loaded right after this file)
  if(typeof G_HINT==="object") G_HINT.ld = "Leads: every inbound lead whose form came in during the chosen period.";
  const baseTab = l10Tab;
  l10Tab = function(t){ baseTab(t); if(t==="ld") renderLeads(); };
  const baseRender = render;
  render = function(){ baseRender.apply(this, arguments); if(!document.getElementById("ldSec").hidden) renderLeads(); };

  const $ = id => document.getElementById(id);
  $("ldBy").onchange = e => { LD.by = e.target.value; LD.pick = ""; save(); renderLeads(); };
  $("ldPick").onchange = e => { LD.pick = e.target.value; renderLeads(); };
  $("ldSrc").querySelectorAll("button").forEach(b => b.onclick = () => { LD.src = b.dataset.s; LD.pick = ""; save(); renderLeads(); });
  $("ldQ").oninput = e => { LD.q = e.target.value; renderList(); };
  $("ldPart").querySelectorAll("button").forEach(b => b.onclick = () => { LD.part = b.dataset.p; LD.pick = ""; save(); renderLeads(); });
  let ldResize; window.addEventListener("resize", () => { clearTimeout(ldResize); ldResize = setTimeout(() => { if(LD.rows && !$("ldSec").hidden) renderMonths(); }, 150); });

  // numbers open the leads behind them
  const LISTS = new Map(); let lid = 0;
  const num = (rows, title, txt) => { if(!rows.length) return txt ?? "0"; const id = "l"+(++lid); LISTS.set(id, {rows, title}); return `<button class="ld-n" type="button" data-ld="${id}">${txt ?? fmt(rows.length)}</button>`; };
  document.getElementById("ldSec").addEventListener("click", e => {
    const b = e.target.closest("[data-ld]");
    if(b){ const x = LISTS.get(b.dataset.ld); if(x) openLeads(x.title, x.rows); return; }
    const s = e.target.closest("[data-sort]");
    if(s){ LD.sort = s.dataset.sort; save(); renderLeads(); return; }
    const m = e.target.closest("[data-more]");
    if(m){ LD.all = true; renderList(); }
  });

  function stats(rows){
    const real = rows;   // rows already follow the Partials switch
    const booked = real.filter(r => r.deal_id), w = booked.filter(won);
    return {rows, real, partial:rows.filter(isPartial), msp:real.filter(isMsp), rq:real.filter(r => r.rev_q===true),
      booked, won:w, mrr:w.reduce((a, r) => a + (r.deal_amount||0), 0), missed:real.filter(missed)};
  }
  const inP = (r, p) => r.lead_date >= p.start && r.lead_date <= p.end;
  const kept = () => LD.rows.filter(keepPart);
  const filtered = () => { const f = BY[LD.by].f; return LD.pick ? kept().filter(r => f(r)===LD.pick) : kept(); };

  function renderLeads(){
    if(!document.getElementById("ldSec") || document.getElementById("ldSec").hidden) return;
    LISTS.clear(); lid = 0;
    $("ldBy").value = LD.by;
    $("ldSrc").closest(".cl-f").hidden = LD.by!=="src";
    $("ldSrc").querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", b.dataset.s===LD.src));
    $("ldPart").querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", b.dataset.p===LD.part));
    if(LD.rows===null){ $("ldTiles").innerHTML = `<p class="sc-note">Loading leads…</p>`; ["ldTbl","ldChart","ldKey","ldMonths","ldList"].forEach(i => $(i).innerHTML = ""); return; }
    if(LD.err){ $("ldTiles").innerHTML = `<p class="sc-note">${esc(LD.err)}</p>`; return; }
    const lr = LD.lastRun; $("ldRun").textContent = lr ? "Synced "+new Date(lr.ran_at).toLocaleString("en-US", {month:"short", day:"numeric", hour:"numeric", minute:"2-digit"}) : "";
    const p = gP(), pv = gPrev(), f = BY[LD.by].f;
    // "Only" picker: values seen in the period, biggest first
    const cnt = new Map(); kept().filter(r => inP(r, p)).forEach(r => cnt.set(f(r), (cnt.get(f(r))||0) + 1));
    if(LD.pick && !cnt.has(LD.pick)) cnt.set(LD.pick, 0);
    $("ldPick").innerHTML = `<option value="">All ${esc(BY[LD.by].label.toLowerCase())}s</option>` + [...cnt].sort((a, b) => b[1]-a[1]).map(([k, n]) => `<option value="${esc(k)}" ${k===LD.pick?"selected":""}>${esc(k)} (${n})</option>`).join("");
    const rows = filtered(), cur = stats(rows.filter(r => inP(r, p))), prev = pv ? stats(rows.filter(r => inP(r, pv))) : null;
    const D = k => prev ? dl(typeof cur[k]==="number" ? cur[k] : cur[k].length, typeof prev[k]==="number" ? prev[k] : prev[k].length, k==="missed" ? {lower:true} : k==="mrr" ? {money:true} : undefined) : "";
    const R = (a, b) => b ? pctS(a/b) : "–";
    const tile = (k, v, s, d) => `<div class="ib-tile"><div class="k">${k}</div><div class="v">${v}</div>${d||""}<div class="s">${s}</div></div>`;
    const pre = p.end < ROUTED_FROM;
    $("ldTiles").innerHTML =
      tile(LD.part==="only" ? "Partial leads" : "Inbound leads", num(cur.real, LD.part==="only" ? "Partial leads" : "Inbound leads"),
        LD.part==="with" ? (cur.partial.length ? "incl. "+num(cur.partial, "Partial leads (didn't finish the form)", cur.partial.length+" partial")+" · "+(cur.real.length-cur.partial.length)+" finished" : "all finished the form")
        : LD.part==="without" ? "finished the form · partials left out" : "started a form, didn't finish", D("real")) +
      tile("Confirmed MSP", pre ? "–" : num(cur.msp, "Confirmed MSP"), pre ? "MSP check starts in August" : R(cur.msp.length, cur.real.length)+" of leads", pre ? "" : D("msp")) +
      tile("Revenue qualified", num(cur.rq, "Revenue qualified ($750k+)"), "$750k+ self-claimed · "+R(cur.rq.length, cur.real.length), D("rq")) +
      tile("Booked a call", num(cur.booked, "Booked a call"), R(cur.booked.length, cur.real.length)+" of leads", D("booked")) +
      tile("Won", num(cur.won, "Won"), money(cur.mrr)+" MRR · "+R(cur.won.length, cur.booked.length)+" of booked", D("won")) +
      tile("Missed (no BDR sent)", pre ? "–" : num(cur.missed, "Missed: no Hot Leads record and no call booked"), pre ? "tracked from August" : "no Hot Leads record, no call", pre ? "" : D("missed"));
    // breakdown table for the period
    const groups = new Map(); rows.filter(r => inP(r, p)).forEach(r => { const k = f(r); (groups.get(k) || groups.set(k, []).get(k)).push(r); });
    const pgroups = new Map(); if(pv) rows.filter(r => inP(r, pv)).forEach(r => { const k = f(r); pgroups.set(k, (pgroups.get(k)||0) + 1); });
    const COLS = [
      {k:"n", l:"Leads", v:s => s.real.length, h:s => num(s.real, "Leads")},
      {k:"sh", l:"% of leads", v:s => s.real.length/(cur.real.length||1), h:s => R(s.real.length, cur.real.length)},
      ...(LD.part==="with" ? [{k:"pt", l:"Partial", v:s => s.partial.length, h:s => num(s.partial, "Partial leads")}] : []),
      {k:"msp", l:"MSP", v:s => s.msp.length, h:s => num(s.msp, "Confirmed MSP")},
      {k:"rq", l:"Rev. qualified", v:s => s.rq.length, h:s => num(s.rq, "Revenue qualified")},
      {k:"bk", l:"Booked", v:s => s.booked.length, h:s => num(s.booked, "Booked a call")},
      {k:"br", l:"Book rate", v:s => s.real.length ? s.booked.length/s.real.length : -1, h:s => R(s.booked.length, s.real.length)},
      {k:"won", l:"Won", v:s => s.won.length, h:s => num(s.won, "Won")},
      {k:"mrr", l:"MRR won", v:s => s.mrr, h:s => s.mrr ? money(s.mrr) : "–"},
      {k:"mi", l:"Missed", v:s => s.missed.length, h:s => num(s.missed, "Missed")},
    ];
    const sc = COLS.find(c => c.k===LD.sort) || COLS[0];
    const list = [...groups].map(([k, rs]) => ({k, s:stats(rs)})).sort((a, b) => sc.v(b.s) - sc.v(a.s) || b.s.real.length - a.s.real.length);
    const th = c => `<th class="sortable ${c.k===sc.k?"on":""}"><button type="button" data-sort="${c.k}">${c.l} <span class="sort-ar">▼</span></button></th>`;
    $("ldTblT").textContent = "By "+BY[LD.by].label.toLowerCase()+(LD.by==="src" ? " ("+(LD.src==="last"?"last":"first")+" touch)" : "")+", "+p.label;
    $("ldTbl").innerHTML = `<div class="table-wrap"><table class="ib-tbl cl-tbl"><thead><tr><th class="cl-seg">${esc(BY[LD.by].label)}</th>${COLS.map(th).join("")}</tr></thead><tbody>${
      list.length ? list.map(({k, s}) => `<tr class="ld-row ${k===LD.pick?"sel":""}" data-pick="${esc(k)}"><td class="cl-seg">${esc(k)}${pv && gCmpOn() ? `<small>before: ${fmt(pgroups.get(k)||0)}</small>` : ""}</td>${COLS.map(c => `<td>${c.h(s)}</td>`).join("")}</tr>`).join("")
        + `<tr class="tot"><td class="cl-seg">Total</td>${COLS.map(c => `<td>${c.h(cur)}</td>`).join("")}</tr>`
      : `<tr><td class="empty" colspan="${COLS.length+1}">No leads in this period.</td></tr>`}</tbody></table></div>`;
    $("ldTbl").querySelectorAll("tr[data-pick]").forEach(tr => tr.onclick = e => { if(e.target.closest("[data-ld]")) return; LD.pick = LD.pick===tr.dataset.pick ? "" : tr.dataset.pick; renderLeads(); });
    renderMonths();
    renderList();
  }

  // month x group since Jan 1: the 6 biggest groups + the rest, as stacked bars (partials lighter) and as a table
  const LD_COL = ["#3b6fd8", "#e0873a", "#2e9e5b", "#9a5bd1", "#1fa3a8", "#c2a12b", "#8a8f98"];
  function renderMonths(){
    const f = BY[LD.by].f, rows = filtered(), y = gYest();
    const tot = new Map(); rows.forEach(r => tot.set(f(r), (tot.get(f(r))||0) + 1));
    const top = [...tot].sort((a, b) => b[1]-a[1]).slice(0, 6).map(x => x[0]), rest = [...tot.keys()].filter(k => !top.includes(k));
    const months = []; for(let d = new Date(DATA_FROM+"T12:00:00"); ymd(d) <= y; d.setMonth(d.getMonth()+1)) months.push(ymd(d).slice(0, 7));
    const label = m => MON[+m.slice(5)-1]+" "+m.slice(0, 4);
    const groups = top.map((k, i) => ({k, name:k, c:LD_COL[i], in:r => f(r)===k})).concat(rest.length ? [{k:"_rest", name:"Everything else", c:LD_COL[6], in:r => rest.includes(f(r))}] : []);
    $("ldMonT").textContent = "Since Jan 1, by month · "+BY[LD.by].label.toLowerCase()+(LD.by==="src" ? " ("+LD.src+" touch)" : "")+" · "+PART[LD.part].toLowerCase();
    // chart
    const el = $("ldChart"), W = Math.max(320, el.clientWidth || 800), H = 260, L = 40, Rm = 8, T = 18, Bm = 26, w = W-L-Rm, h = H-T-Bm;
    const byM = months.map(m => rows.filter(r => r.lead_date.slice(0, 7)===m));
    const max = Math.max(1, ...byM.map(x => x.length)), step = niceStep(max/4) || 1, top_ = step*Math.ceil(max/step);
    const bw = w/months.length, gap = Math.min(10, bw*.25), yv = v => T + h - v/top_*h;
    let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Leads per month by ${esc(BY[LD.by].label.toLowerCase())}">`;
    for(let v = 0; v <= top_; v += step) svg += `<line class="grid" x1="${L}" x2="${L+w}" y1="${yv(v)}" y2="${yv(v)}"/><text x="${L-6}" y="${yv(v)+4}" text-anchor="end">${v}</text>`;
    months.forEach((m, i) => {
      const x = L + i*bw + gap/2, ms = byM[i]; let acc = 0;
      groups.forEach(g => {
        const gr = ms.filter(g.in); if(!gr.length) return;
        const parts = LD.part==="with" ? [[gr.filter(r => !isPartial(r)), ""], [gr.filter(isPartial), "pt"]] : [[gr, LD.part==="only" ? "pt" : ""]];
        parts.forEach(([rs, cls]) => { if(!rs.length) return;
          const id = "l"+(++lid); LISTS.set(id, {rows:rs, title:label(m)+": "+g.name+(cls ? " (partial)" : "")});
          svg += `<rect class="${cls}" data-ld="${id}" x="${x}" y="${yv(acc+rs.length)}" width="${bw-gap}" height="${Math.max(0, yv(acc)-yv(acc+rs.length))}" fill="${g.c}"><title>${esc(label(m))} · ${esc(g.name)}${cls ? " · partial" : ""}: ${rs.length}</title></rect>`;
          acc += rs.length; });
      });
      if(ms.length) svg += `<text class="val" x="${x+(bw-gap)/2}" y="${yv(ms.length)-5}" text-anchor="middle">${ms.length}</text>`;
      svg += `<text x="${x+(bw-gap)/2}" y="${H-8}" text-anchor="middle">${MON[+m.slice(5)-1]}${m===y.slice(0, 7) ? "*" : ""}</text>`;
    });
    el.innerHTML = svg+"</svg>";
    $("ldKey").innerHTML = groups.map(g => `<span><i style="background:${g.c}"></i>${esc(g.name)}</span>`).join("")
      + (LD.part==="with" ? `<span><i class="pt" style="background:var(--muted)"></i>lighter = partial</span>` : "") + `<span>* = month so far · click a bar to see the leads</span>`;
    // table
    const one = groups.length===1;   // filtered to one value: no separate Total column
    const cell = (rs, title) => { const pt = rs.filter(isPartial).length, bk = rs.filter(r => r.deal_id).length;
      return `<td>${num(rs, title)}<small>${rs.length ? [fmt(bk)+" booked", LD.part==="with" && pt ? pt+" partial" : ""].filter(Boolean).join(" · ") : ""}</small></td>`; };
    $("ldMonths").innerHTML = `<div class="table-wrap"><table class="ib-tbl cl-tbl"><thead><tr><th>Month</th>${groups.map(g => `<th><i class="ld-sw" style="background:${g.c}"></i>${esc(g.name)}</th>`).join("")}${one?"":"<th>Total</th>"}</tr></thead><tbody>${
      months.map((m, i) => { const ms = byM[i], lab = label(m);
        return `<tr><td>${lab}${m===y.slice(0, 7) ? " <small>so far</small>" : ""}</td>${groups.map(g => cell(ms.filter(g.in), lab+": "+g.name)).join("")}${one ? "" : cell(ms, lab+": all leads")}</tr>`; }).join("")
      }<tr class="tot"><td>Since Jan 1</td>${groups.map(g => cell(rows.filter(g.in), "Since Jan 1: "+g.name)).join("")}${one ? "" : cell(rows, "Since Jan 1: all leads")}</tr></tbody></table></div>`;
  }

  // one lead = one card: name + when on top, labelled fields underneath that wrap (readable at any width, popup included)
  function leadCard(r){
    const link = (u, t) => `<a href="${u}" target="_blank" rel="noopener">${t}</a>`;
    const links = [r.hs_id ? link("https://app.hubspot.com/contacts/1905790/record/0-1/"+encodeURIComponent(r.hs_id), "HubSpot contact") : "",
      r.deal_id ? link("https://app.hubspot.com/contacts/1905790/record/0-3/"+encodeURIComponent(r.deal_id), "Deal") : "",
      r.ghl_id ? link("https://app.gohighlevel.com/v2/location/7y5W6fGX5DefexubGZSC/contacts/detail/"+encodeURIComponent(r.ghl_id), "GHL") : ""].filter(Boolean).join("");
    const tags = [r.prior_deal ? `<span class="ld-tag">had a deal before</span>` : "", missed(r) ? `<span class="ld-tag bad">missed: no BDR sent</span>` : "",
      metaPartial(r) ? `<span class="ld-tag part" title="Stopped before the last question of the Meta lead form: only in the Meta sheet, not in GHL or HubSpot">partial: didn't finish the Meta form</span>` : "",
      roasPartial(r) ? `<span class="ld-tag part" title="Stopped before the end of the ROASForm; their details reached GHL">partial: stopped the ROASForm early</span>` : "", r.sheet_appended ? `<span class="ld-tag" title="The MSP Lead Tracker sheet didn't have this lead; the sync added it">added to sheet</span>` : "",
      r.deal_won ? `<span class="ld-tag won">won${r.deal_amount ? " · "+money(r.deal_amount)+" MRR" : ""}</span>` : ""].join("");
    const d = new Date(r.lead_date+"T12:00:00");
    const when = MON[d.getMonth()]+" "+d.getDate()+(r.lead_at ? ", "+new Date(r.lead_at).toLocaleTimeString("en-US", {hour:"numeric", minute:"2-digit", timeZone:"America/New_York"})+" ET" : "");
    const f = (label, main, sub) => `<div class="ld-f"><dt>${label}</dt><dd>${main || "–"}${sub ? `<span>${sub}</span>` : ""}</dd></div>`;
    const contact = [r.email, r.phone].filter(Boolean).map(esc).join(" · ");
    return `<li class="ld-card${missed(r) ? " is-missed" : ""}${isPartial(r) ? " is-part" : ""}">
      <div class="ld-top"><div class="ld-who"><b>${esc(r.name || "(no name)")}</b>${contact ? `<span>${contact}</span>` : ""}</div><div class="ld-when">${when}</div></div>
      ${tags ? `<div class="ld-tags">${tags}</div>` : ""}
      <dl class="ld-fields">
        ${f("Traffic source", esc(clean(r.channel_first) || "Unknown"), r.channel_last && r.channel_last!==r.channel_first ? "Last touch: "+esc(clean(r.channel_last)) : "")}
        ${f("Form", esc(r.form || ""), esc(r.form_detail || ""))}
        ${r.ad_name || r.campaign ? f("Meta ad", esc(r.ad_name || ""), esc(r.campaign || "")) : ""}
        ${f("MSP / revenue", esc(r.msp_check || ""), esc(r.arr || ""))}
        ${f("Call booked", r.deal_id ? esc(r.deal_stage || "Deal") : "Not booked", esc([r.booked_by && "Booked by "+r.booked_by, r.ae && "AE "+r.ae].filter(Boolean).join(" · ")))}
      </dl>
      ${links ? `<div class="ld-links">${links}</div>` : ""}
    </li>`;
  }
  const cards = rows => rows.length ? `<ul class="ld-cards">${rows.map(leadCard).join("")}</ul>` : `<p class="sc-note">No leads.</p>`;
  function renderList(){
    if(!LD.rows || LD.err) return;
    const p = gP(), q = LD.q.trim().toLowerCase();
    let rows = filtered().filter(r => inP(r, p));
    if(q) rows = rows.filter(r => [r.name, r.email, r.phone, r.domain].some(v => String(v||"").toLowerCase().includes(q)));
    rows = [...rows].sort((a, b) => (b.lead_at || b.lead_date).localeCompare(a.lead_at || a.lead_date));
    $("ldListT").textContent = "The leads ("+rows.length+")"+(LD.pick ? ": "+LD.pick : "");
    const show = LD.all ? rows : rows.slice(0, 30);
    $("ldList").innerHTML = cards(show) + (rows.length > show.length ? `<button class="btn ghost ld-more" type="button" data-more="1">Show all ${rows.length}</button>` : "");
  }

  // the shared popup is 520px wide; leads get a wide version, back to normal when it closes
  function openLeads(title, rows){
    rows = [...rows].sort((a, b) => (b.lead_at || b.lead_date).localeCompare(a.lead_at || a.lead_date));
    $("dlgTitle").textContent = title+" ("+rows.length+")";
    $("dlgSub").textContent = gP().label+(LD.pick ? " · "+LD.pick : "");
    $("dlgList").innerHTML = `<div class="ld-sec ld-in-dlg">${cards(rows)}</div>`;
    const d = $("dlg"); d.classList.add("ld-wide");
    if(!d.dataset.ldHook){ d.dataset.ldHook = "1"; d.addEventListener("close", () => d.classList.remove("ld-wide")); }
    if(!d.open) d.showModal();
  }

  loadLeads();
  setInterval(() => { if(!document.hidden) loadLeads(); }, 15*60e3);
})();
