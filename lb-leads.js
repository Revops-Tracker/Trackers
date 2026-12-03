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
  const LD = {rows:null, err:"", lastRun:null, src:"first", by:"src", pick:"", q:"", all:false, sort:"n"};
  try{ Object.assign(LD, JSON.parse(localStorage.getItem("l10-leads")||"{}"), {rows:null, err:"", pick:"", q:"", all:false}); }catch(e){}
  const save = () => { try{ localStorage.setItem("l10-leads", JSON.stringify({src:LD.src, by:LD.by, sort:LD.sort})); }catch(e){} };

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
    </div></div>
    <div class="ib-tiles" id="ldTiles"></div>
    <div class="bn-t" id="ldTblT"></div>
    <div id="ldTbl"></div>
    <div class="bn-t ld-gap">Since Jan 1, by month</div>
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
      <p><b>Partial</b> leads (Meta lead form, stopped before the last question) are in the Meta sheet only, never reached GHL or HubSpot and can't be booked. They are counted under "Started a Meta form, didn't finish".</p>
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
    .ld-list td,.ld-list th{vertical-align:top;text-align:left}
    .ld-list td small{display:block;color:var(--muted);font-size:12px}
    .ld-tag{display:inline-block;font-size:11px;padding:1px 6px;border-radius:6px;background:var(--chip);color:var(--muted);margin:2px 4px 0 0}
    .ld-tag.bad{background:color-mix(in srgb,#d64545 16%,transparent);color:#b33}
    .ld-more{margin-top:8px}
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
    const real = rows.filter(r => !r.meta_only);
    const booked = real.filter(r => r.deal_id), w = booked.filter(won);
    return {rows, real, partial:rows.filter(r => r.meta_only), msp:real.filter(isMsp), rq:real.filter(r => r.rev_q===true),
      booked, won:w, mrr:w.reduce((a, r) => a + (r.deal_amount||0), 0), missed:real.filter(missed)};
  }
  const inP = (r, p) => r.lead_date >= p.start && r.lead_date <= p.end;
  const filtered = () => { const f = BY[LD.by].f; return LD.pick ? LD.rows.filter(r => f(r)===LD.pick) : LD.rows; };

  function renderLeads(){
    if(!document.getElementById("ldSec") || document.getElementById("ldSec").hidden) return;
    LISTS.clear(); lid = 0;
    $("ldBy").value = LD.by;
    $("ldSrc").closest(".cl-f").hidden = LD.by!=="src";
    $("ldSrc").querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", b.dataset.s===LD.src));
    if(LD.rows===null){ $("ldTiles").innerHTML = `<p class="sc-note">Loading leads…</p>`; ["ldTbl","ldMonths","ldList"].forEach(i => $(i).innerHTML = ""); return; }
    if(LD.err){ $("ldTiles").innerHTML = `<p class="sc-note">${esc(LD.err)}</p>`; return; }
    const lr = LD.lastRun; $("ldRun").textContent = lr ? "Synced "+new Date(lr.ran_at).toLocaleString("en-US", {month:"short", day:"numeric", hour:"numeric", minute:"2-digit"}) : "";
    const p = gP(), pv = gPrev(), f = BY[LD.by].f;
    // "Only" picker: values seen in the period, biggest first
    const cnt = new Map(); LD.rows.filter(r => inP(r, p)).forEach(r => cnt.set(f(r), (cnt.get(f(r))||0) + 1));
    if(LD.pick && !cnt.has(LD.pick)) cnt.set(LD.pick, 0);
    $("ldPick").innerHTML = `<option value="">All ${esc(BY[LD.by].label.toLowerCase())}s</option>` + [...cnt].sort((a, b) => b[1]-a[1]).map(([k, n]) => `<option value="${esc(k)}" ${k===LD.pick?"selected":""}>${esc(k)} (${n})</option>`).join("");
    const rows = filtered(), cur = stats(rows.filter(r => inP(r, p))), prev = pv ? stats(rows.filter(r => inP(r, pv))) : null;
    const D = k => prev ? dl(typeof cur[k]==="number" ? cur[k] : cur[k].length, typeof prev[k]==="number" ? prev[k] : prev[k].length, k==="missed" ? {lower:true} : k==="mrr" ? {money:true} : undefined) : "";
    const R = (a, b) => b ? pctS(a/b) : "–";
    const tile = (k, v, s, d) => `<div class="ib-tile"><div class="k">${k}</div><div class="v">${v}</div>${d||""}<div class="s">${s}</div></div>`;
    const pre = p.end < ROUTED_FROM;
    $("ldTiles").innerHTML =
      tile("Inbound leads", num(cur.real, "Inbound leads"), cur.partial.length ? num(cur.partial, "Started a Meta form, didn't finish", "+"+cur.partial.length+" started a Meta form, didn't finish") : "submitted a form", D("real")) +
      tile("Confirmed MSP", pre ? "–" : num(cur.msp, "Confirmed MSP"), pre ? "MSP check starts in August" : R(cur.msp.length, cur.real.length)+" of leads", pre ? "" : D("msp")) +
      tile("Revenue qualified", num(cur.rq, "Revenue qualified ($750k+)"), "$750k+ self-claimed · "+R(cur.rq.length, cur.real.length), D("rq")) +
      tile("Booked a call", num(cur.booked, "Booked a call"), R(cur.booked.length, cur.real.length)+" of leads", D("booked")) +
      tile("Won", num(cur.won, "Won"), money(cur.mrr)+" MRR · "+R(cur.won.length, cur.booked.length)+" of booked", D("won")) +
      tile("Missed (no BDR sent)", pre ? "–" : num(cur.missed, "Missed: no Hot Leads record and no call booked"), pre ? "tracked from August" : "no Hot Leads record, no call", pre ? "" : D("missed"));
    // breakdown table for the period
    const groups = new Map(); rows.filter(r => inP(r, p)).forEach(r => { const k = f(r); (groups.get(k) || groups.set(k, []).get(k)).push(r); });
    const pgroups = new Map(); if(pv) rows.filter(r => inP(r, pv)).forEach(r => { const k = f(r); pgroups.set(k, (pgroups.get(k)||0) + (r.meta_only?0:1)); });
    const COLS = [
      {k:"n", l:"Leads", v:s => s.real.length, h:s => num(s.real, "Leads")},
      {k:"sh", l:"% of leads", v:s => s.real.length/(cur.real.length||1), h:s => R(s.real.length, cur.real.length)},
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

  // month x group: the year so far, the 6 biggest groups + the rest
  function renderMonths(){
    const f = BY[LD.by].f, rows = filtered().filter(r => !r.meta_only), y = gYest();
    const tot = new Map(); rows.forEach(r => tot.set(f(r), (tot.get(f(r))||0) + 1));
    const top = [...tot].sort((a, b) => b[1]-a[1]).slice(0, 6).map(x => x[0]), rest = [...tot.keys()].filter(k => !top.includes(k));
    const months = []; for(let d = new Date(DATA_FROM+"T12:00:00"); ymd(d) <= y; d.setMonth(d.getMonth()+1)) months.push(ymd(d).slice(0, 7));
    const one = top.length===1 && !rest.length;   // filtered to one value: no separate Total column
    const cell = (rs, title) => `<td>${num(rs, title)}<small>${rs.length ? fmt(rs.filter(r => r.deal_id).length)+" booked" : ""}</small></td>`;
    $("ldMonths").innerHTML = `<div class="table-wrap"><table class="ib-tbl cl-tbl"><thead><tr><th>Month</th>${top.map(k => `<th>${esc(k)}</th>`).join("")}${rest.length?"<th>Everything else</th>":""}${one?"":"<th>Total</th>"}</tr></thead><tbody>${
      months.map(m => { const ms = rows.filter(r => r.lead_date.slice(0, 7)===m), lab = MON[+m.slice(5)-1]+" "+m.slice(0, 4);
        return `<tr><td>${lab}${m===y.slice(0, 7) ? " <small>so far</small>" : ""}</td>${top.map(k => cell(ms.filter(r => f(r)===k), lab+": "+k)).join("")}${rest.length ? cell(ms.filter(r => rest.includes(f(r))), lab+": everything else") : ""}${one ? "" : cell(ms, lab+": all leads")}</tr>`; }).join("")}</tbody></table></div>`;
  }

  function leadRow(r){
    const hs = r.hs_id ? `<a href="https://app.hubspot.com/contacts/1905790/record/0-1/${encodeURIComponent(r.hs_id)}" target="_blank" rel="noopener">HubSpot</a>` : "";
    const gl = r.ghl_id ? `<a href="https://app.gohighlevel.com/v2/location/7y5W6fGX5DefexubGZSC/contacts/detail/${encodeURIComponent(r.ghl_id)}" target="_blank" rel="noopener">GHL</a>` : "";
    const dealA = r.deal_id ? `<a href="https://app.hubspot.com/contacts/1905790/record/0-3/${encodeURIComponent(r.deal_id)}" target="_blank" rel="noopener">${esc(r.deal_stage || "Deal")}</a>` : "";
    const tags = [r.prior_deal ? `<span class="ld-tag">had a deal before</span>` : "", missed(r) ? `<span class="ld-tag bad">missed</span>` : "",
      r.meta_only ? `<span class="ld-tag">didn't finish the Meta form</span>` : "", r.sheet_appended ? `<span class="ld-tag" title="The MSP Lead Tracker sheet didn't have this lead; the sync added it">added to sheet</span>` : ""].join("");
    const d = new Date(r.lead_date+"T12:00:00");
    return `<tr><td>${MON[d.getMonth()]} ${d.getDate()}${r.lead_at ? `<small>${new Date(r.lead_at).toLocaleTimeString("en-US", {hour:"numeric", minute:"2-digit", timeZone:"America/New_York"})} ET</small>` : ""}</td>
      <td>${esc(r.name || "(no name)")}<small>${esc(r.email || r.phone || "")}</small>${tags}</td>
      <td>${esc(clean(r.channel_first) || "Unknown")}${r.channel_last && r.channel_last!==r.channel_first ? `<small>last: ${esc(clean(r.channel_last))}</small>` : ""}</td>
      <td>${esc(r.form || "")}<small>${esc(r.form_detail || "")}</small>${r.ad_name ? `<small>Ad: ${esc(r.ad_name)}</small>` : ""}${r.campaign ? `<small>${esc(r.campaign)}</small>` : ""}</td>
      <td>${esc(r.msp_check || "–")}<small>${esc(r.arr || "")}</small></td>
      <td>${dealA || "–"}<small>${esc([r.booked_by, r.ae].filter(Boolean).join(" → "))}${r.deal_won && r.deal_amount ? " · "+money(r.deal_amount)+" MRR" : ""}</small></td>
      <td>${[hs, gl].filter(Boolean).join(" · ")}</td></tr>`;
  }
  const HEAD = `<thead><tr><th>Date</th><th>Lead</th><th>Traffic source</th><th>Form / ad</th><th>MSP / revenue</th><th>Call booked</th><th></th></tr></thead>`;
  function renderList(){
    if(!LD.rows || LD.err) return;
    const p = gP(), q = LD.q.trim().toLowerCase();
    let rows = filtered().filter(r => inP(r, p));
    if(q) rows = rows.filter(r => [r.name, r.email, r.phone, r.domain].some(v => String(v||"").toLowerCase().includes(q)));
    rows = [...rows].sort((a, b) => (b.lead_at || b.lead_date).localeCompare(a.lead_at || a.lead_date));
    $("ldListT").textContent = "The leads ("+rows.length+")"+(LD.pick ? ": "+LD.pick : "");
    const show = LD.all ? rows : rows.slice(0, 50);
    $("ldList").innerHTML = `<div class="table-wrap"><table class="ib-tbl cl-tbl ld-list">${HEAD}<tbody>${show.length ? show.map(leadRow).join("") : `<tr><td class="empty" colspan="7">No leads.</td></tr>`}</tbody></table></div>`
      + (rows.length > show.length ? `<button class="btn ghost ld-more" type="button" data-more="1">Show all ${rows.length}</button>` : "");
  }

  function openLeads(title, rows){
    rows = [...rows].sort((a, b) => (b.lead_at || b.lead_date).localeCompare(a.lead_at || a.lead_date));
    $("dlgTitle").textContent = title+" ("+rows.length+")";
    $("dlgSub").textContent = gP().label+(LD.pick ? " · "+LD.pick : "");
    $("dlgList").innerHTML = `<div class="table-wrap ld-sec"><table class="ib-tbl cl-tbl ld-list">${HEAD}<tbody>${rows.map(leadRow).join("")}</tbody></table></div>`;
    const d = $("dlg"); if(!d.open) d.showModal();
  }

  loadLeads();
  setInterval(() => { if(!document.hidden) loadLeads(); }, 15*60e3);
})();
